import mongoose from 'mongoose';

const adminSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['superadmin', 'admin'], default: 'admin' },
  status: { type: String, enum: ['pending', 'approved'], default: 'pending' },
  permissions: {
    manageMedicineCatalog: { type: Boolean, default: false },
  },
  // Included in newly issued JWTs. Incrementing it invalidates every older
  // session for only this admin without signing other administrators out.
  tokenVersion: { type: Number, default: 0, select: false },
  // Password-reset codes are never stored in plain text and are never exposed
  // by ordinary admin queries.
  resetOtpHash: { type: String, default: '', select: false },
  resetOtpExpiresAt: { type: Date, default: null, select: false },
  resetOtpAttempts: { type: Number, default: 0, select: false },
  resetOtpCreatedAt: { type: Date, default: null, select: false },
}, { timestamps: true });

export default mongoose.model('Admin', adminSchema);
