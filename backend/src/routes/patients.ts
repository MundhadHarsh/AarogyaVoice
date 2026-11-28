import { Router } from 'express';
import { z } from 'zod';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql, withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { generateNextCode } from '../utils/codes.js';

const router = Router();

const patientPayloadSchema = z.object({
  fullName: z.string().trim().min(2, 'Patient full name is required'),
  ageYears: z.number().int().min(0).max(130).nullable().optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  sex: z.enum(['Male', 'Female', 'Other']).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  referringDoctor: z.string().trim().max(200).nullable().optional(),
  clinicalHistory: z.string().trim().nullable().optional(),
  unknownFields: z.array(z.string()).optional().default([]),
  forceCreate: z.boolean().optional().default(false),
});

export async function findPotentialDuplicatePatients(params: {
  tx?: sql.Transaction;
  fullName: string;
  ageYears?: number | null;
  dateOfBirth?: string | null;
  phone?: string | null;
}) {
  const req = await createRequest(params.tx);
  req.input('FullName', sql.NVarChar(200), params.fullName.trim().toLowerCase());
  req.input('Phone', sql.NVarChar(30), params.phone ? params.phone.trim() : null);
  req.input('Dob', sql.Date, params.dateOfBirth || null);
  req.input('AgeYears', sql.Int, params.ageYears ?? null);

  const result = await req.query(`
    SELECT Id, PatientCode, FullName, AgeYears, DateOfBirth, Sex, Phone, Address, ReferringDoctor, CreatedAt
    FROM dbo.Patients
    WHERE (
      LOWER(LTRIM(RTRIM(FullName))) = @FullName
      AND (
        (@Phone IS NOT NULL AND Phone = @Phone)
        OR (@Dob IS NOT NULL AND DateOfBirth = @Dob)
        OR (@AgeYears IS NOT NULL AND AgeYears = @AgeYears)
        OR (@Phone IS NULL AND @Dob IS NULL AND @AgeYears IS NULL)
      )
    )
    OR (@Phone IS NOT NULL AND @Phone <> '' AND Phone = @Phone AND LOWER(LTRIM(RTRIM(FullName))) = @FullName)
  `);
  return result.recordset;
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const dbReq = await createRequest();
    dbReq.input('Q', sql.NVarChar(200), `%${q}%`);
    const result = await dbReq.query(`
      SELECT p.*, u.FullName AS CreatedByName,
        (SELECT COUNT(*) FROM dbo.Examinations e WHERE e.PatientId = p.Id) AS ExamCount,
        (SELECT COUNT(*) FROM dbo.Reports r WHERE r.PatientId = p.Id) AS ReportCount
      FROM dbo.Patients p
      LEFT JOIN dbo.Users u ON u.Id = p.CreatedByUserId
      WHERE (@Q = '%%' OR p.FullName LIKE @Q OR p.PatientCode LIKE @Q OR p.Phone LIKE @Q OR p.ReferringDoctor LIKE @Q)
      ORDER BY p.CreatedAt DESC
    `);
    res.json({ patients: result.recordset });
  } catch (err) {
    console.error('List patients error:', err);
    res.status(500).json({ error: 'Failed to load patients.' });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid patient ID' });
    return;
  }

  try {
    const dbReq = await createRequest();
    dbReq.input('Id', sql.Int, id);
    const pRes = await dbReq.query('SELECT * FROM dbo.Patients WHERE Id = @Id');
    if (pRes.recordset.length === 0) {
      res.status(404).json({ error: 'Patient not found' });
      return;
    }

    const eReq = await createRequest();
    eReq.input('PatientId', sql.Int, id);
    const eRes = await eReq.query(`
      SELECT e.*, u.FullName AS SpecialistName
      FROM dbo.Examinations e
      LEFT JOIN dbo.Users u ON u.Id = e.AssignedSpecialistId
      WHERE e.PatientId = @PatientId
      ORDER BY e.ExaminationDate DESC
    `);

    const rReq = await createRequest();
    rReq.input('PatientId', sql.Int, id);
    const rRes = await rReq.query(`
      SELECT r.*, e.ExamCode, e.Modality, e.ExaminationType
      FROM dbo.Reports r
      INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
      WHERE r.PatientId = @PatientId
      ORDER BY r.CreatedAt DESC
    `);

    res.json({
      patient: pRes.recordset[0],
      examinations: eRes.recordset,
      reports: rRes.recordset,
    });
  } catch (err) {
    console.error('Get patient error:', err);
    res.status(500).json({ error: 'Failed to load patient details.' });
  }
});

router.post('/', requireAuth, async (req, res) => {
  const parsed = patientPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid patient payload' });
    return;
  }

  const data = parsed.data;
  try {
    const outcome = await withTransaction(async (tx) => {
      if (!data.forceCreate) {
        const duplicates = await findPotentialDuplicatePatients({
          tx,
          fullName: data.fullName,
          ageYears: data.ageYears ?? null,
          dateOfBirth: data.dateOfBirth ?? null,
          phone: data.phone ?? null,
        });
        if (duplicates.length > 0) {
          return { duplicateFound: true as const, duplicates };
        }
      }

      const patientCode = await generateNextCode(tx, 'Patients', 'VR');
      const insReq = new sql.Request(tx);
      insReq.input('PatientCode', sql.NVarChar(40), patientCode);
      insReq.input('FullName', sql.NVarChar(200), data.fullName);
      insReq.input('AgeYears', sql.Int, data.ageYears ?? null);
      insReq.input('DateOfBirth', sql.Date, data.dateOfBirth ?? null);
      insReq.input('Sex', sql.NVarChar(20), data.sex ?? null);
      insReq.input('Phone', sql.NVarChar(30), data.phone ?? null);
      insReq.input('Address', sql.NVarChar(500), data.address ?? null);
      insReq.input('ReferringDoctor', sql.NVarChar(200), data.referringDoctor ?? null);
      insReq.input('ClinicalHistory', sql.NVarChar(sql.MAX), data.clinicalHistory ?? null);
      insReq.input('UnknownFieldsJson', sql.NVarChar(sql.MAX), JSON.stringify(data.unknownFields));
      insReq.input('CreatedByUserId', sql.Int, req.user!.id);

      const ins = await insReq.query(`
        INSERT INTO dbo.Patients (PatientCode, FullName, AgeYears, DateOfBirth, Sex, Phone, Address, ReferringDoctor, ClinicalHistory, UnknownFieldsJson, CreatedByUserId)
        OUTPUT INSERTED.*
        VALUES (@PatientCode, @FullName, @AgeYears, @DateOfBirth, @Sex, @Phone, @Address, @ReferringDoctor, @ClinicalHistory, @UnknownFieldsJson, @CreatedByUserId)
      `);

      const created = ins.recordset[0];
      await recordAuditLog({
        tx,
        userId: req.user!.id,
        action: 'PATIENT_CREATED',
        entityType: 'Patient',
        entityId: created.Id,
        details: { patientCode, fullName: created.FullName, unknownFields: data.unknownFields },
        ipAddress: req.ip,
      });

      return { duplicateFound: false as const, patient: created };
    });

    if (outcome.duplicateFound) {
      res.status(409).json({
        error: 'Potential duplicate patient found. Confirm existing patient or explicitly override.',
        duplicates: outcome.duplicates,
      });
      return;
    }

    res.status(201).json({ patient: outcome.patient });
  } catch (err) {
    console.error('Create patient error:', err);
    res.status(500).json({ error: 'Failed to create patient.' });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const parsed = patientPayloadSchema.partial().safeParse(req.body);
  if (!Number.isInteger(id) || !parsed.success) {
    res.status(400).json({ error: 'Invalid patient update payload' });
    return;
  }
  const d = parsed.data;
  try {
    const updated = await withTransaction(async (tx) => {
      const uReq = new sql.Request(tx);
      uReq.input('Id', sql.Int, id);
      uReq.input('FullName', sql.NVarChar(200), d.fullName ?? null);
      uReq.input('AgeYears', sql.Int, d.ageYears === undefined ? null : d.ageYears);
      uReq.input('DateOfBirth', sql.Date, d.dateOfBirth === undefined ? null : d.dateOfBirth);
      uReq.input('Sex', sql.NVarChar(20), d.sex === undefined ? null : d.sex);
      uReq.input('Phone', sql.NVarChar(30), d.phone === undefined ? null : d.phone);
      uReq.input('Address', sql.NVarChar(500), d.address === undefined ? null : d.address);
      uReq.input('ReferringDoctor', sql.NVarChar(200), d.referringDoctor === undefined ? null : d.referringDoctor);
      uReq.input('ClinicalHistory', sql.NVarChar(sql.MAX), d.clinicalHistory === undefined ? null : d.clinicalHistory);
      uReq.input('UnknownFieldsJson', sql.NVarChar(sql.MAX), JSON.stringify(d.unknownFields ?? []));

      const r = await uReq.query(`
        UPDATE dbo.Patients
        SET
          FullName = COALESCE(@FullName, FullName),
          AgeYears = @AgeYears,
          DateOfBirth = @DateOfBirth,
          Sex = @Sex,
          Phone = @Phone,
          Address = @Address,
          ReferringDoctor = @ReferringDoctor,
          ClinicalHistory = @ClinicalHistory,
          UnknownFieldsJson = @UnknownFieldsJson,
          UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);
      if (r.recordset.length === 0) return null;

      await recordAuditLog({
        tx,
        userId: req.user!.id,
        action: 'PATIENT_UPDATED',
        entityType: 'Patient',
        entityId: id,
        details: { unknownFields: d.unknownFields ?? [] },
        ipAddress: req.ip,
      });
      return r.recordset[0];
    });

    if (!updated) {
      res.status(404).json({ error: 'Patient not found' });
      return;
    }
    res.json({ patient: updated });
  } catch (err) {
    console.error('Update patient error:', err);
    res.status(500).json({ error: 'Failed to update patient.' });
  }
});

export default router;
