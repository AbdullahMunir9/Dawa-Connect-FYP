import express from 'express';
import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
import { requireAuth, requireSuperadmin, signAdminToken, adminView } from '../middleware/auth.js';
import { recordAudit } from '../models/AuditLog.js';
import { normalizeAdminProfileName } from '../services/adminProfile.js';
import { adminPasswordResetService } from '../services/adminPasswordResetService.js';

const router = express.Router();
const strongPasswordRegex = /^(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,}$/;

// Signup: the very first admin becomes an approved superadmin; later admins wait for approval.
router.post('/signup', async (req, res) => {
  try {
    const name = normalizeAdminProfileName(req.body?.name);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
    if (!strongPasswordRegex.test(password)) {
      return res.status(400).json({ message: 'Password must be at least 8 characters and include at least 1 uppercase letter and 1 special character.' });
    }

    const existingAdmin = await Admin.findOne({ email });
    if (existingAdmin) return res.status(400).json({ message: 'Email already in use' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const adminCount = await Admin.countDocuments();
    const isFirst = adminCount === 0;

    await new Admin({ name, email, password: hashedPassword, role: isFirst ? 'superadmin' : 'admin', status: isFirst ? 'approved' : 'pending' }).save();
    res.status(201).json({
      message: isFirst
        ? 'Super admin account created. You can sign in now.'
        : 'Admin registered successfully. Waiting for Super Admin approval.',
    });
  } catch (error) {
    if (error?.status === 400) return res.status(400).json({ message: error.message });
    if (error?.code === 11000 && error?.keyPattern?.email) return res.status(400).json({ message: 'Email already in use' });
    res.status(500).json({ message: 'Registration failed. Please try again.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const admin = await Admin.findOne({ email }).select('+tokenVersion');
    // Same message for unknown email and wrong password.
    if (!admin) return res.status(400).json({ message: 'Invalid email or password' });
    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid email or password' });
    if (admin.status === 'pending') return res.status(403).json({ message: 'Your account is pending approval from the Super Admin.' });

    res.json({ token: signAdminToken(admin), admin: adminView(admin) });
  } catch (error) {
    res.status(500).json({ message: 'Sign in failed. Please try again.' });
  }
});

// Self-service reset is available to every approved admin. The request route
// intentionally returns the same message for unknown, pending and approved
// addresses so it cannot be used to discover administrator accounts.
router.post('/forgot-password', async (req, res) => {
  try {
    const result = await adminPasswordResetService.request(req.body?.email);
    res.json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    res.status(status).json({
      message: status >= 500 ? (error?.message || 'Password reset is temporarily unavailable.') : error.message,
    });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const result = await adminPasswordResetService.reset(req.body);
    await recordAudit({ admin: result.admin, ip: req.ip }, {
      action: 'admin.password_reset',
      targetType: 'admin',
      targetId: result.admin.id,
      targetLabel: result.admin.email,
      summary: `${result.admin.name} reset their own password`,
      meta: { selfService: true },
    });
    res.json({ ok: true, message: result.message });
  } catch (error) {
    const status = Number(error?.status) || 500;
    res.status(status).json({
      message: status >= 500 ? 'Password reset is temporarily unavailable. Please try again.' : error.message,
    });
  }
});

// Validates a stored token on app load.
router.get('/me', requireAuth, (req, res) => {
  const admin = { ...req.admin };
  delete admin._id;
  res.json({ admin });
});

// Every approved admin can update only their own display name.
router.patch('/profile', requireAuth, async (req, res) => {
  try {
    const name = normalizeAdminProfileName(req.body?.name);
    const previousName = req.admin.name;
    const admin = await Admin.findByIdAndUpdate(req.admin.id, { name }, { new: true }).select('-password');
    if (!admin) return res.status(404).json({ message: 'Admin not found.' });

    if (previousName !== name) {
      await recordAudit(req, {
        action: 'admin.profile_name_update',
        targetType: 'admin',
        targetId: admin._id,
        targetLabel: admin.email,
        summary: `Changed profile name from ${previousName} to ${name}`,
        meta: { previousName, name },
      });
    }
    res.json({ admin: adminView(admin) });
  } catch (error) {
    if (error?.status === 400) return res.status(400).json({ message: error.message });
    res.status(500).json({ message: 'Could not update your profile.' });
  }
});

router.get('/all-admins', requireAuth, requireSuperadmin, async (req, res) => {
  try {
    const admins = await Admin.find().select('-password').sort({ createdAt: -1 }).lean();
    res.json(admins.map(adminView));
  } catch (error) {
    res.status(500).json({ message: 'Could not load admins.' });
  }
});

router.put('/approve/:id', requireAuth, requireSuperadmin, async (req, res) => {
  try {
    const admin = await Admin.findByIdAndUpdate(req.params.id, { status: 'approved' }, { new: true }).select('-password');
    if (!admin) return res.status(404).json({ message: 'Admin not found' });
    await recordAudit(req, { action: 'admin.approve', targetType: 'admin', targetId: admin._id, targetLabel: admin.email, summary: `Approved admin ${admin.name}` });
    res.json(adminView(admin));
  } catch (error) {
    res.status(500).json({ message: 'Could not approve admin.' });
  }
});

router.patch('/permissions/:id/medicine-catalog', requireAuth, requireSuperadmin, async (req, res) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ message: 'The enabled field must be true or false.' });
    }

    const admin = await Admin.findById(req.params.id);
    if (!admin) return res.status(404).json({ message: 'Admin not found.' });
    if (admin.role === 'superadmin') {
      return res.status(400).json({ message: 'Super admins always have medicine catalogue access.' });
    }

    const enabled = req.body.enabled;
    const previous = admin.permissions?.manageMedicineCatalog === true;
    admin.set('permissions.manageMedicineCatalog', enabled);
    await admin.save();

    if (previous !== enabled) {
      await recordAudit(req, {
        action: enabled ? 'admin.permission.medicine_catalog_grant' : 'admin.permission.medicine_catalog_revoke',
        targetType: 'admin',
        targetId: admin._id,
        targetLabel: admin.email,
        summary: `${enabled ? 'Granted' : 'Revoked'} medicine catalogue management access for ${admin.name}`,
        meta: { permission: 'manageMedicineCatalog', enabled },
      });
    }

    res.json({ admin: adminView(admin) });
  } catch (error) {
    res.status(500).json({ message: 'Could not update medicine catalogue access.' });
  }
});

router.delete('/delete/:id', requireAuth, requireSuperadmin, async (req, res) => {
  try {
    if (String(req.params.id) === req.admin.id) return res.status(400).json({ message: 'You cannot delete your own account.' });
    const admin = await Admin.findById(req.params.id);
    if (!admin) return res.status(404).json({ message: 'Admin not found' });
    if (admin.role === 'superadmin') return res.status(400).json({ message: 'Super admin accounts cannot be deleted.' });
    await admin.deleteOne();
    await recordAudit(req, { action: 'admin.delete', targetType: 'admin', targetId: admin._id, targetLabel: admin.email, summary: `Removed admin ${admin.name}` });
    res.json({ message: 'Admin deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Could not delete admin.' });
  }
});

export default router;
