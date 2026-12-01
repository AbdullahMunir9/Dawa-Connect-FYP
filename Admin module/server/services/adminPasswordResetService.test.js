import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN_RESET_GENERIC_MESSAGE,
  assertAdminResetPassword,
  createAdminResetOtpHash,
  normalizeAdminResetEmail,
} from './adminPasswordResetCore.js';
import { createAdminPasswordResetService } from './adminPasswordResetService.js';

const TEST_PEPPER = 'admin-reset-test-pepper-that-is-longer-than-thirty-two-characters';

function makeRepository(records) {
  const admins = new Map(records.map((record) => [record.email, {
    tokenVersion: 0,
    resetOtpAttempts: 0,
    ...record,
  }]));
  const byId = (id) => [...admins.values()].find((admin) => String(admin._id) === String(id));
  return {
    admins,
    async findApprovedByEmail(email) {
      const admin = admins.get(email);
      return admin?.status === 'approved' ? { ...admin } : null;
    },
    async storeChallenge(id, challenge, cutoff) {
      const admin = byId(id);
      if (!admin) return false;
      if (admin.resetOtpCreatedAt && new Date(admin.resetOtpCreatedAt) > cutoff) return false;
      Object.assign(admin, challenge);
      return true;
    },
    async clearChallenge(id, otpHash) {
      const admin = byId(id);
      if (!admin || admin.resetOtpHash !== otpHash) return;
      delete admin.resetOtpHash;
      delete admin.resetOtpExpiresAt;
      delete admin.resetOtpCreatedAt;
      admin.resetOtpAttempts = 0;
    },
    async incrementAttempts(id, otpHash) {
      const admin = byId(id);
      if (admin?.resetOtpHash === otpHash) admin.resetOtpAttempts += 1;
    },
    async replacePassword(id, otpHash, passwordHash) {
      const admin = byId(id);
      if (!admin || admin.resetOtpHash !== otpHash) return false;
      admin.password = passwordHash;
      admin.tokenVersion += 1;
      delete admin.resetOtpHash;
      delete admin.resetOtpExpiresAt;
      delete admin.resetOtpCreatedAt;
      admin.resetOtpAttempts = 0;
      return true;
    },
  };
}

function fixture(overrides = {}) {
  let currentTime = new Date('2026-12-01T10:00:00.000Z');
  const sent = [];
  const repository = makeRepository([
    { _id: 'super-1', name: 'Super Admin', email: 'super@dawaconnect.store', role: 'superadmin', status: 'approved', password: 'old' },
    { _id: 'sub-1', name: 'Sub Admin', email: 'sub@dawaconnect.store', role: 'admin', status: 'approved', password: 'old' },
    { _id: 'pending-1', name: 'Pending Admin', email: 'pending@dawaconnect.store', role: 'admin', status: 'pending', password: 'old' },
  ]);
  const service = createAdminPasswordResetService({
    repository,
    sendEmail: async (message) => { sent.push(message); },
    hashPassword: async (password) => `hashed:${password}`,
    randomOtp: () => '246810',
    now: () => new Date(currentTime),
    pepper: () => TEST_PEPPER,
    ...overrides,
  });
  return {
    repository, service, sent,
    advance(milliseconds) { currentTime = new Date(currentTime.getTime() + milliseconds); },
  };
}

test('normalizes email and enforces the admin password policy', () => {
  assert.equal(normalizeAdminResetEmail('  ADMIN@Example.COM '), 'admin@example.com');
  assert.equal(assertAdminResetPassword('ValidPass!'), 'ValidPass!');
  assert.throws(() => assertAdminResetPassword('lowercase!'), /uppercase/);
});

test('OTP hashes are bound to the admin id and email', () => {
  const first = createAdminResetOtpHash({ adminId: 'a', email: 'one@example.com', otp: '123456', pepper: TEST_PEPPER });
  const second = createAdminResetOtpHash({ adminId: 'b', email: 'one@example.com', otp: '123456', pepper: TEST_PEPPER });
  assert.notEqual(first, second);
  assert.equal(first.length, 64);
});

for (const account of [
  { label: 'super admin', email: 'super@dawaconnect.store' },
  { label: 'sub-admin', email: 'sub@dawaconnect.store' },
]) {
  test(`${account.label} can independently request and complete a reset`, async () => {
    const context = fixture();
    const request = await context.service.request(account.email);
    assert.equal(request.message, ADMIN_RESET_GENERIC_MESSAGE);
    assert.equal(context.sent.length, 1);
    assert.equal(context.sent[0].otp, '246810');

    const result = await context.service.reset({ email: account.email, otp: '246810', newPassword: 'NewPassword!' });
    assert.equal(result.ok, true);
    const updated = context.repository.admins.get(account.email);
    assert.equal(updated.password, 'hashed:NewPassword!');
    assert.equal(updated.tokenVersion, 1, 'all JWTs issued with the previous version are invalidated');
    assert.equal(updated.resetOtpHash, undefined);
  });
}

test('unknown and pending accounts receive the generic response without email', async () => {
  const context = fixture();
  assert.equal((await context.service.request('missing@dawaconnect.store')).message, ADMIN_RESET_GENERIC_MESSAGE);
  assert.equal((await context.service.request('pending@dawaconnect.store')).message, ADMIN_RESET_GENERIC_MESSAGE);
  assert.equal(context.sent.length, 0);
});

test('request cooldown prevents another email for one minute', async () => {
  const context = fixture();
  await context.service.request('sub@dawaconnect.store');
  await context.service.request('sub@dawaconnect.store');
  assert.equal(context.sent.length, 1);
  context.advance(60_001);
  await context.service.request('sub@dawaconnect.store');
  assert.equal(context.sent.length, 2);
});

test('five incorrect OTP attempts lock the current challenge', async () => {
  const context = fixture();
  await context.service.request('sub@dawaconnect.store');
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await assert.rejects(
      context.service.reset({ email: 'sub@dawaconnect.store', otp: '111111', newPassword: 'NewPassword!' }),
      /invalid or expired/i,
    );
  }
  await assert.rejects(
    context.service.reset({ email: 'sub@dawaconnect.store', otp: '111111', newPassword: 'NewPassword!' }),
    (error) => error.status === 429 && /Too many attempts/.test(error.message),
  );
  await assert.rejects(
    context.service.reset({ email: 'sub@dawaconnect.store', otp: '246810', newPassword: 'NewPassword!' }),
    (error) => error.status === 429,
  );
});

test('a code expires after five minutes and is removed', async () => {
  const context = fixture();
  await context.service.request('super@dawaconnect.store');
  context.advance(5 * 60 * 1000 + 1);
  await assert.rejects(
    context.service.reset({ email: 'super@dawaconnect.store', otp: '246810', newPassword: 'NewPassword!' }),
    /invalid or expired/i,
  );
  assert.equal(context.repository.admins.get('super@dawaconnect.store').resetOtpHash, undefined);
});

test('email failure removes the unusable challenge', async () => {
  const context = fixture({ sendEmail: async () => { throw Object.assign(new Error('Email unavailable'), { status: 502 }); } });
  await assert.rejects(context.service.request('sub@dawaconnect.store'), /Email unavailable/);
  assert.equal(context.repository.admins.get('sub@dawaconnect.store').resetOtpHash, undefined);
});
