import { createHmac, timingSafeEqual } from 'node:crypto';

export const ADMIN_RESET_OTP_TTL_MS = 5 * 60 * 1000;
export const ADMIN_RESET_RESEND_COOLDOWN_MS = 60 * 1000;
export const ADMIN_RESET_MAX_ATTEMPTS = 5;
export const ADMIN_RESET_GENERIC_MESSAGE = 'If an approved admin account exists for this email, a reset code has been sent.';
export const ADMIN_RESET_INVALID_MESSAGE = 'The reset code is invalid or expired. Request a new code.';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordPattern = /^(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,}$/;

export function normalizeAdminResetEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function isValidAdminResetEmail(value) {
  return emailPattern.test(normalizeAdminResetEmail(value));
}

export function assertAdminResetPassword(value) {
  const password = String(value || '');
  if (!passwordPattern.test(password)) {
    throw Object.assign(new Error('Password must be at least 8 characters and include at least 1 uppercase letter and 1 special character.'), { status: 400 });
  }
  return password;
}

export function createAdminResetOtpHash({ adminId, email, otp, pepper }) {
  if (String(pepper || '').length < 32) {
    throw Object.assign(new Error('Admin password reset is not configured.'), { status: 503 });
  }
  return createHmac('sha256', pepper)
    .update(`${String(adminId)}:${normalizeAdminResetEmail(email)}:${String(otp)}`)
    .digest('hex');
}

export function adminResetOtpMatches(expectedHash, receivedHash) {
  const expected = Buffer.from(String(expectedHash || ''), 'utf8');
  const received = Buffer.from(String(receivedHash || ''), 'utf8');
  return expected.length > 0 && expected.length === received.length && timingSafeEqual(expected, received);
}
