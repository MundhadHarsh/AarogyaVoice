import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql, withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const templateSchema = z.object({
  name: z.string().trim().min(2),
  layoutType: z.enum(['Standard', 'Detailed', 'Compact', 'Letterhead']),
  centreName: z.string().trim().min(2),
  centreAddress: z.string().trim().nullable().optional(),
  centrePhone: z.string().trim().nullable().optional(),
  registrationDetails: z.string().trim().nullable().optional(),
  headerText: z.string().trim().nullable().optional(),
  footerText: z.string().trim().nullable().optional(),
  logoPath: z.string().trim().nullable().optional(),
  signatureLabel: z.string().trim().nullable().optional(),
  includeSections: z.array(z.string()).default([]),
  isDefault: z.boolean().optional().default(false),
});

router.get('/', requireAuth, async (_req, res) => {
  try {
    const dbReq = await createRequest();
    const result = await dbReq.query('SELECT * FROM dbo.PDFTemplates ORDER BY IsDefault DESC, Id ASC');
    res.json({ templates: result.recordset });
  } catch (err) {
    console.error('List templates error:', err);
    res.status(500).json({ error: 'Failed to load PDF templates.' });
  }
});

router.post('/upload-logo', requireAuth, imageUpload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Image file is required.' });
    return;
  }
  if (!['image/png', 'image/jpeg', 'image/jpg'].includes(req.file.mimetype)) {
    res.status(400).json({ error: 'Only PNG or JPEG logos are supported for PDF embedding.' });
    return;
  }

  try {
    const dir = path.join(env.uploadsDir, 'assets');
    await fs.mkdir(dir, { recursive: true });
    const ext = req.file.mimetype === 'image/png' ? 'png' : 'jpg';
    const fileName = `logo_${Date.now()}.${ext}`;
    await fs.writeFile(path.join(dir, fileName), req.file.buffer);
    res.json({ path: `assets/${fileName}`, url: `/uploads/assets/${fileName}` });
  } catch (err) {
    console.error('Upload logo error:', err);
    res.status(500).json({ error: 'Failed to upload logo.' });
  }
});

router.post('/', requireAuth, async (req, res) => {
  const parsed = templateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid template payload' });
    return;
  }

  const d = parsed.data;
  try {
    const created = await withTransaction(async (tx) => {
      if (d.isDefault) {
        await new sql.Request(tx).query('UPDATE dbo.PDFTemplates SET IsDefault = 0');
      }
      const insReq = new sql.Request(tx);
      insReq.input('Name', sql.NVarChar(150), d.name);
      insReq.input('LayoutType', sql.NVarChar(30), d.layoutType);
      insReq.input('CentreName', sql.NVarChar(200), d.centreName);
      insReq.input('CentreAddress', sql.NVarChar(500), d.centreAddress ?? null);
      insReq.input('CentrePhone', sql.NVarChar(100), d.centrePhone ?? null);
      insReq.input('RegistrationDetails', sql.NVarChar(300), d.registrationDetails ?? null);
      insReq.input('HeaderText', sql.NVarChar(500), d.headerText ?? null);
      insReq.input('FooterText', sql.NVarChar(500), d.footerText ?? null);
      insReq.input('LogoPath', sql.NVarChar(500), d.logoPath ?? null);
      insReq.input('SignatureLabel', sql.NVarChar(200), d.signatureLabel ?? null);
      insReq.input('IncludeSectionsJson', sql.NVarChar(sql.MAX), JSON.stringify(d.includeSections));
      insReq.input('IsDefault', sql.Bit, d.isDefault ? 1 : 0);
      insReq.input('CreatedByUserId', sql.Int, req.user!.id);

      const ins = await insReq.query(`
        INSERT INTO dbo.PDFTemplates (Name, LayoutType, CentreName, CentreAddress, CentrePhone, RegistrationDetails, HeaderText, FooterText, LogoPath, SignatureLabel, IncludeSectionsJson, IsDefault, CreatedByUserId)
        OUTPUT INSERTED.*
        VALUES (@Name, @LayoutType, @CentreName, @CentreAddress, @CentrePhone, @RegistrationDetails, @HeaderText, @FooterText, @LogoPath, @SignatureLabel, @IncludeSectionsJson, @IsDefault, @CreatedByUserId)
      `);
      await recordAuditLog({
        tx,
        userId: req.user!.id,
        action: 'PDF_TEMPLATE_CREATED',
        entityType: 'PDFTemplate',
        entityId: ins.recordset[0].Id,
        details: { name: d.name, layoutType: d.layoutType },
        ipAddress: req.ip,
      });
      return ins.recordset[0];
    });
    res.status(201).json({ template: created });
  } catch (err) {
    console.error('Create template error:', err);
    res.status(500).json({ error: 'Failed to create PDF template.' });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const parsed = templateSchema.safeParse(req.body);
  if (!Number.isInteger(id) || !parsed.success) {
    res.status(400).json({ error: 'Invalid template update payload.' });
    return;
  }

  const d = parsed.data;
  try {
    const updated = await withTransaction(async (tx) => {
      if (d.isDefault) {
        await new sql.Request(tx).query('UPDATE dbo.PDFTemplates SET IsDefault = 0');
      }
      const uReq = new sql.Request(tx);
      uReq.input('Id', sql.Int, id);
      uReq.input('Name', sql.NVarChar(150), d.name);
      uReq.input('LayoutType', sql.NVarChar(30), d.layoutType);
      uReq.input('CentreName', sql.NVarChar(200), d.centreName);
      uReq.input('CentreAddress', sql.NVarChar(500), d.centreAddress ?? null);
      uReq.input('CentrePhone', sql.NVarChar(100), d.centrePhone ?? null);
      uReq.input('RegistrationDetails', sql.NVarChar(300), d.registrationDetails ?? null);
      uReq.input('HeaderText', sql.NVarChar(500), d.headerText ?? null);
      uReq.input('FooterText', sql.NVarChar(500), d.footerText ?? null);
      uReq.input('LogoPath', sql.NVarChar(500), d.logoPath ?? null);
      uReq.input('SignatureLabel', sql.NVarChar(200), d.signatureLabel ?? null);
      uReq.input('IncludeSectionsJson', sql.NVarChar(sql.MAX), JSON.stringify(d.includeSections));
      uReq.input('IsDefault', sql.Bit, d.isDefault ? 1 : 0);

      const upd = await uReq.query(`
        UPDATE dbo.PDFTemplates
        SET Name = @Name, LayoutType = @LayoutType, CentreName = @CentreName,
            CentreAddress = @CentreAddress, CentrePhone = @CentrePhone,
            RegistrationDetails = @RegistrationDetails, HeaderText = @HeaderText,
            FooterText = @FooterText, LogoPath = @LogoPath, SignatureLabel = @SignatureLabel,
            IncludeSectionsJson = @IncludeSectionsJson, IsDefault = @IsDefault, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);
      return upd.recordset[0] || null;
    });
    if (!updated) {
      res.status(404).json({ error: 'Template not found.' });
      return;
    }
    res.json({ template: updated });
  } catch (err) {
    console.error('Update template error:', err);
    res.status(500).json({ error: 'Failed to update PDF template.' });
  }
});

export default router;
