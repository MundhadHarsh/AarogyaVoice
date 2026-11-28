import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env.js';
import { createRequest, sql } from '../db/pool.js';
import { recordAuditLog } from '../db/audit.js';
import { clearAuthCookie, requireAuth, setAuthCookie, signAuthToken, UserRole } from '../middleware/auth.js';

const router = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }

  try {
    const dbReq = await createRequest();
    dbReq.input('Email', sql.NVarChar(255), parsed.data.email.trim().toLowerCase());
    const result = await dbReq.query<{
      Id: number;
      Email: string;
      PasswordHash: string;
      FullName: string;
      Role: UserRole;
      RegistrationNo: string | null;
      Qualification: string | null;
      IsActive: boolean;
    }>(`
      SELECT Id, Email, PasswordHash, FullName, Role, RegistrationNo, Qualification, IsActive
      FROM dbo.Users
      WHERE LOWER(Email) = @Email
    `);

    const user = result.recordset[0];
    if (!user || !user.IsActive) {
      res.status(401).json({ error: 'Invalid credentials or inactive account.' });
      return;
    }

    const valid = await bcrypt.compare(parsed.data.password, user.PasswordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    const authUser = {
      id: user.Id,
      email: user.Email,
      fullName: user.FullName,
      role: user.Role,
      registrationNo: user.RegistrationNo,
    };

    const token = signAuthToken(authUser);
    setAuthCookie(res, token);

    await recordAuditLog({
      userId: user.Id,
      action: 'USER_LOGIN',
      entityType: 'User',
      entityId: user.Id,
      details: { email: user.Email, role: user.Role },
      ipAddress: req.ip,
    });

    res.json({
      user: {
        ...authUser,
        qualification: user.Qualification,
      },
      isDemoMode: env.isDemoMode,
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed due to server error.' });
  }
});

router.post('/logout', requireAuth, async (req, res) => {
  await recordAuditLog({
    userId: req.user?.id,
    action: 'USER_LOGOUT',
    entityType: 'User',
    entityId: req.user?.id,
    ipAddress: req.ip,
  });
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  try {
    const dbReq = await createRequest();
    dbReq.input('Id', sql.Int, req.user!.id);
    const result = await dbReq.query<{
      Id: number;
      Email: string;
      FullName: string;
      Role: UserRole;
      RegistrationNo: string | null;
      Qualification: string | null;
      SignaturePath: string | null;
      IsActive: boolean;
    }>(`
      SELECT Id, Email, FullName, Role, RegistrationNo, Qualification, SignaturePath, IsActive
      FROM dbo.Users
      WHERE Id = @Id
    `);
    const u = result.recordset[0];
    if (!u || !u.IsActive) {
      clearAuthCookie(res);
      res.status(401).json({ error: 'Account inactive' });
      return;
    }
    res.json({
      user: {
        id: u.Id,
        email: u.Email,
        fullName: u.FullName,
        role: u.Role,
        registrationNo: u.RegistrationNo,
        qualification: u.Qualification,
        signaturePath: u.SignaturePath,
      },
      isDemoMode: env.isDemoMode,
    });
  } catch (err) {
    console.error('Auth me error:', err);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

export default router;
