import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql } from '../db/pool.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router();

const sigUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

router.get('/', requireAuth, requireRole('Admin'), async (_req, res) => {
  try {
    const req = await createRequest();
    const result = await req.query(`
      SELECT Id, Email, FullName, Role, RegistrationNo, Qualification, SignaturePath, IsActive, CreatedAt
      FROM dbo.Users
      ORDER BY CreatedAt DESC
    `);
    res.json({ users: result.recordset });
  } catch (err) {
    console.error('List users error:', err);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

router.post('/', requireAuth, requireRole('Admin'), async (req, res) => {
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(8),
    fullName: z.string().trim().min(2),
    role: z.enum(['Admin', 'Radiologist', 'Pathologist']),
    registrationNo: z.string().trim().nullable().optional(),
    qualification: z.string().trim().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user payload' });
    return;
  }

  const d = parsed.data;
  try {
    const hash = await bcrypt.hash(d.password, 10);
    const dbReq = await createRequest();
    dbReq.input('Email', sql.NVarChar(255), d.email.trim().toLowerCase());
    dbReq.input('PasswordHash', sql.NVarChar(255), hash);
    dbReq.input('FullName', sql.NVarChar(200), d.fullName);
    dbReq.input('Role', sql.NVarChar(30), d.role);
    dbReq.input('RegistrationNo', sql.NVarChar(100), d.registrationNo ?? null);
    dbReq.input('Qualification', sql.NVarChar(200), d.qualification ?? null);

    const ins = await dbReq.query(`
      INSERT INTO dbo.Users (Email, PasswordHash, FullName, Role, RegistrationNo, Qualification)
      OUTPUT INSERTED.Id, INSERTED.Email, INSERTED.FullName, INSERTED.Role, INSERTED.RegistrationNo, INSERTED.Qualification, INSERTED.IsActive, INSERTED.CreatedAt
      VALUES (@Email, @PasswordHash, @FullName, @Role, @RegistrationNo, @Qualification)
    `);

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_CREATED',
      entityType: 'User',
      entityId: ins.recordset[0].Id,
      details: { email: d.email, role: d.role },
      ipAddress: req.ip,
    });

    res.status(201).json({ user: ins.recordset[0] });
  } catch (err) {
    console.error('Create user error:', err);
    res.status(400).json({ error: 'Could not create user (email may already exist).' });
  }
});

router.patch('/:id', requireAuth, requireRole('Admin'), async (req, res) => {
  const id = Number(req.params.id);
  const schema = z.object({
    role: z.enum(['Admin', 'Radiologist', 'Pathologist']).optional(),
    isActive: z.boolean().optional(),
    registrationNo: z.string().trim().nullable().optional(),
    qualification: z.string().trim().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(id) || !parsed.success) {
    res.status(400).json({ error: 'Invalid user update payload.' });
    return;
  }

  try {
    const dbReq = await createRequest();
    dbReq.input('Id', sql.Int, id);
    dbReq.input('Role', sql.NVarChar(30), parsed.data.role ?? null);
    dbReq.input('IsActive', sql.Bit, parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : null);
    dbReq.input('RegistrationNo', sql.NVarChar(100), parsed.data.registrationNo ?? null);
    dbReq.input('Qualification', sql.NVarChar(200), parsed.data.qualification ?? null);

    const upd = await dbReq.query(`
      UPDATE dbo.Users
      SET Role = COALESCE(@Role, Role),
          IsActive = COALESCE(@IsActive, IsActive),
          RegistrationNo = COALESCE(@RegistrationNo, RegistrationNo),
          Qualification = COALESCE(@Qualification, Qualification),
          UpdatedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.Id, INSERTED.Email, INSERTED.FullName, INSERTED.Role, INSERTED.RegistrationNo, INSERTED.Qualification, INSERTED.IsActive
      WHERE Id = @Id
    `);
    if (upd.recordset.length === 0) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json({ user: upd.recordset[0] });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Failed to update user.' });
  }
});

router.post('/me/signature', requireAuth, sigUpload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Signature image file is required.' });
    return;
  }
  if (!['image/png', 'image/jpeg', 'image/jpg'].includes(req.file.mimetype)) {
    res.status(400).json({ error: 'Only PNG or JPEG images are supported.' });
    return;
  }

  try {
    const dir = path.join(env.uploadsDir, 'assets');
    await fs.mkdir(dir, { recursive: true });
    const ext = req.file.mimetype === 'image/png' ? 'png' : 'jpg';
    const fileName = `sig_user_${req.user!.id}_${Date.now()}.${ext}`;
    await fs.writeFile(path.join(dir, fileName), req.file.buffer);
    const relPath = `assets/${fileName}`;

    const dbReq = await createRequest();
    dbReq.input('Id', sql.Int, req.user!.id);
    dbReq.input('SignaturePath', sql.NVarChar(500), relPath);
    await dbReq.query('UPDATE dbo.Users SET SignaturePath = @SignaturePath, UpdatedAt = SYSUTCDATETIME() WHERE Id = @Id');

    res.json({ signaturePath: relPath, url: `/uploads/${relPath}` });
  } catch (err) {
    console.error('Signature upload error:', err);
    res.status(500).json({ error: 'Failed to upload specialist signature.' });
  }
});

router.get('/audit-logs', requireAuth, async (_req, res) => {
  try {
    const dbReq = await createRequest();
    const result = await dbReq.query(`
      SELECT TOP 100 a.*, u.FullName AS ActorName, u.Role AS ActorRole
      FROM dbo.AuditLogs a
      LEFT JOIN dbo.Users u ON u.Id = a.UserId
      ORDER BY a.CreatedAt DESC
    `);
    res.json({ logs: result.recordset });
  } catch (err) {
    console.error('Audit logs error:', err);
    res.status(500).json({ error: 'Failed to load audit logs.' });
  }
});

export default router;
