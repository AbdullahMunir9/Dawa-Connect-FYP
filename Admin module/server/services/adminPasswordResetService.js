import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
import {
  ADMIN_RESET_GENERIC_MESSAGE,
  ADMIN_RESET_INVALID_MESSAGE,
  ADMIN_RESET_MAX_ATTEMPTS,
  ADMIN_RESET_OTP_TTL_MS,
  ADMIN_RESET_RESEND_COOLDOWN_MS,
  adminResetOtpMatches,
  assertAdminResetPassword,
  createAdminResetOtpHash,
  isValidAdminResetEmail,
  normalizeAdminResetEmail,
} from './adminPasswordResetCore.js';

function serviceError(message, status) {
  return Object.assign(new Error(message), { status });
}

function adminOtpPepper() {
  const pepper = String(process.env.ADMIN_OTP_PEPPER || '');
  if (pepper.length < 32) throw serviceError('Admin password reset is not configured.', 503);
  return pepper;
}

function escapeHtml(value) {
  return String(value || '').replace(/[<>&"]/g, (character) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;',
  })[character]);
}

async function sendAdminResetEmail({ email, name, otp }) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.RESEND_FROM_EMAIL || 'DawaConnect <noreply@dawaconnect.store>').trim();
  if (!apiKey.startsWith('re_') || !from) throw serviceError('Admin password reset is not configured.', 503);

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [email],
      subject: 'Reset your DawaConnect admin password',
      text: `Your DawaConnect admin password reset code is ${otp}. It expires in 5 minutes.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f172a"><div style="padding:24px;border-radius:18px;background:#f0fdfa;border:1px solid #99f6e4"><h2 style="margin:0 0 12px;color:#0f766e">Reset your admin password</h2><p>Hello ${escapeHtml(name || 'Administrator')},</p><p>Enter this code in the DawaConnect Admin console:</p><div style="margin:24px 0;padding:18px;text-align:center;border-radius:12px;background:#fff;font-size:30px;font-weight:800;letter-spacing:8px">${otp}</div><p style="color:#475569">This code expires in 5 minutes. If you did not request this reset, you can safely ignore this email.</p></div></div>`,
      tags: [{ name: 'category', value: 'admin_password_reset' }],
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result?.id) throw serviceError('The password-reset email could not be sent.', 502);
  return result.id;
}

export const adminPasswordResetRepository = {
  async findApprovedByEmail(email) {
    return Admin.findOne({ email, status: 'approved' })
      .select('+tokenVersion +resetOtpHash +resetOtpExpiresAt +resetOtpAttempts +resetOtpCreatedAt')
      .lean();
  },
  async storeChallenge(adminId, challenge, cooldownCutoff) {
    const result = await Admin.updateOne({
      _id: adminId,
      $or: [
        { resetOtpCreatedAt: null },
        { resetOtpCreatedAt: { $exists: false } },
        { resetOtpCreatedAt: { $lte: cooldownCutoff } },
      ],
    }, { $set: challenge });
    return result.modifiedCount === 1;
  },
  async clearChallenge(adminId, otpHash) {
    await Admin.updateOne({ _id: adminId, resetOtpHash: otpHash }, { $unset: {
      resetOtpHash: '', resetOtpExpiresAt: '', resetOtpAttempts: '', resetOtpCreatedAt: '',
    } });
  },
  async incrementAttempts(adminId, otpHash) {
    await Admin.updateOne({ _id: adminId, resetOtpHash: otpHash }, { $inc: { resetOtpAttempts: 1 } });
  },
  async replacePassword(adminId, otpHash, passwordHash) {
    const result = await Admin.updateOne({ _id: adminId, resetOtpHash: otpHash }, {
      $set: { password: passwordHash },
      $inc: { tokenVersion: 1 },
      $unset: { resetOtpHash: '', resetOtpExpiresAt: '', resetOtpAttempts: '', resetOtpCreatedAt: '' },
    });
    return result.modifiedCount === 1;
  },
};

export function createAdminPasswordResetService({
  repository = adminPasswordResetRepository,
  sendEmail = sendAdminResetEmail,
  hashPassword = (password) => bcrypt.hash(password, 12),
  randomOtp = () => String(randomInt(100000, 1000000)),
  now = () => new Date(),
  pepper = adminOtpPepper,
} = {}) {
  return {
    async request(emailValue) {
      const email = normalizeAdminResetEmail(emailValue);
      // Invalid and unknown addresses deliberately receive the same response.
      if (!isValidAdminResetEmail(email)) return { ok: true, message: ADMIN_RESET_GENERIC_MESSAGE };

      const secret = pepper();
      const admin = await repository.findApprovedByEmail(email);
      if (!admin) return { ok: true, message: ADMIN_RESET_GENERIC_MESSAGE };

      const currentTime = now();
      const lastSentAt = new Date(admin.resetOtpCreatedAt || 0).getTime();
      if (currentTime.getTime() - lastSentAt < ADMIN_RESET_RESEND_COOLDOWN_MS) {
        return { ok: true, message: ADMIN_RESET_GENERIC_MESSAGE };
      }

      const otp = randomOtp();
      const otpHash = createAdminResetOtpHash({ adminId: admin._id, email, otp, pepper: secret });
      const stored = await repository.storeChallenge(admin._id, {
        resetOtpHash: otpHash,
        resetOtpExpiresAt: new Date(currentTime.getTime() + ADMIN_RESET_OTP_TTL_MS),
        resetOtpAttempts: 0,
        resetOtpCreatedAt: currentTime,
      }, new Date(currentTime.getTime() - ADMIN_RESET_RESEND_COOLDOWN_MS));
      if (!stored) return { ok: true, message: ADMIN_RESET_GENERIC_MESSAGE };

      try {
        await sendEmail({ email, name: admin.name, otp });
      } catch (error) {
        await repository.clearChallenge(admin._id, otpHash);
        throw error;
      }
      return { ok: true, message: ADMIN_RESET_GENERIC_MESSAGE };
    },

    async reset({ email: emailValue, otp: otpValue, newPassword: passwordValue } = {}) {
      const email = normalizeAdminResetEmail(emailValue);
      const otp = String(otpValue || '').trim();
      const newPassword = assertAdminResetPassword(passwordValue);
      if (!isValidAdminResetEmail(email) || !/^\d{6}$/.test(otp)) {
        throw serviceError(ADMIN_RESET_INVALID_MESSAGE, 400);
      }

      const secret = pepper();
      const admin = await repository.findApprovedByEmail(email);
      if (!admin?.resetOtpHash || !admin?.resetOtpExpiresAt) {
        throw serviceError(ADMIN_RESET_INVALID_MESSAGE, 400);
      }
      if (Number(admin.resetOtpAttempts || 0) >= ADMIN_RESET_MAX_ATTEMPTS) {
        throw serviceError('Too many attempts. Request a new code.', 429);
      }
      if (new Date(admin.resetOtpExpiresAt).getTime() <= now().getTime()) {
        await repository.clearChallenge(admin._id, admin.resetOtpHash);
        throw serviceError(ADMIN_RESET_INVALID_MESSAGE, 400);
      }

      const receivedHash = createAdminResetOtpHash({ adminId: admin._id, email, otp, pepper: secret });
      if (!adminResetOtpMatches(admin.resetOtpHash, receivedHash)) {
        await repository.incrementAttempts(admin._id, admin.resetOtpHash);
        const attempts = Number(admin.resetOtpAttempts || 0) + 1;
        if (attempts >= ADMIN_RESET_MAX_ATTEMPTS) throw serviceError('Too many attempts. Request a new code.', 429);
        throw serviceError(ADMIN_RESET_INVALID_MESSAGE, 400);
      }

      const passwordHash = await hashPassword(newPassword);
      const updated = await repository.replacePassword(admin._id, admin.resetOtpHash, passwordHash);
      if (!updated) throw serviceError(ADMIN_RESET_INVALID_MESSAGE, 400);
      return {
        ok: true,
        message: 'Password reset successfully. Sign in with your new password.',
        admin: { id: String(admin._id), name: admin.name, email: admin.email, role: admin.role },
      };
    },
  };
}

export const adminPasswordResetService = createAdminPasswordResetService();
