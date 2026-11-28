import { Router } from 'express';
import { z } from 'zod';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql, withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { generateNextCode } from '../utils/codes.js';

const router = Router();

const examSchema = z.object({
  patientId: z.number().int().positive(),
  specialty: z.enum(['Radiology', 'Pathology']),
  examinationType: z.string().trim().min(2),
  modality: z.enum(['CT', 'MRI', 'X-ray', 'Ultrasound', 'Histopathology', 'Cytology', 'Biopsy']),
  bodyPartOrSpecimen: z.string().trim().min(2),
  examinationDate: z.string().optional(),
  referringDoctor: z.string().trim().nullable().optional(),
  clinicalIndication: z.string().trim().nullable().optional(),
});

router.get('/', requireAuth, async (req, res) => {
  try {
    const patientId = req.query.patientId ? Number(req.query.patientId) : null;
    const specialty = req.query.specialty ? String(req.query.specialty) : null;

    const dbReq = await createRequest();
    dbReq.input('PatientId', sql.Int, patientId);
    dbReq.input('Specialty', sql.NVarChar(30), specialty);

    const result = await dbReq.query(`
      SELECT e.*, p.PatientCode, p.FullName AS PatientName, p.AgeYears, p.Sex,
        u.FullName AS SpecialistName,
        (SELECT TOP 1 r.Id FROM dbo.Reports r WHERE r.ExaminationId = e.Id ORDER BY r.CreatedAt DESC) AS ReportId,
        (SELECT TOP 1 r.Status FROM dbo.Reports r WHERE r.ExaminationId = e.Id ORDER BY r.CreatedAt DESC) AS ReportStatus
      FROM dbo.Examinations e
      INNER JOIN dbo.Patients p ON p.Id = e.PatientId
      LEFT JOIN dbo.Users u ON u.Id = e.AssignedSpecialistId
      WHERE (@PatientId IS NULL OR e.PatientId = @PatientId)
        AND (@Specialty IS NULL OR e.Specialty = @Specialty)
      ORDER BY e.ExaminationDate DESC, e.CreatedAt DESC
    `);

    res.json({ examinations: result.recordset });
  } catch (err) {
    console.error('List examinations error:', err);
    res.status(500).json({ error: 'Failed to load examinations.' });
  }
});

router.post('/', requireAuth, async (req, res) => {
  const parsed = examSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid examination payload' });
    return;
  }

  const d = parsed.data;
  try {
    const exam = await withTransaction(async (tx) => {
      const pCheck = new sql.Request(tx);
      pCheck.input('PatientId', sql.Int, d.patientId);
      const pRes = await pCheck.query('SELECT Id FROM dbo.Patients WHERE Id = @PatientId');
      if (pRes.recordset.length === 0) {
        throw new Error('PATIENT_NOT_FOUND');
      }

      const examCode = await generateNextCode(tx, 'Examinations', 'EX');
      const insReq = new sql.Request(tx);
      insReq.input('ExamCode', sql.NVarChar(40), examCode);
      insReq.input('PatientId', sql.Int, d.patientId);
      insReq.input('Specialty', sql.NVarChar(30), d.specialty);
      insReq.input('ExaminationType', sql.NVarChar(200), d.examinationType);
      insReq.input('Modality', sql.NVarChar(40), d.modality);
      insReq.input('BodyPartOrSpecimen', sql.NVarChar(200), d.bodyPartOrSpecimen);
      insReq.input('ExaminationDate', sql.DateTime2, d.examinationDate ? new Date(d.examinationDate) : new Date());
      insReq.input('ReferringDoctor', sql.NVarChar(200), d.referringDoctor ?? null);
      insReq.input('ClinicalIndication', sql.NVarChar(sql.MAX), d.clinicalIndication ?? null);
      insReq.input('AssignedSpecialistId', sql.Int, req.user!.id);

      const ins = await insReq.query(`
        INSERT INTO dbo.Examinations (ExamCode, PatientId, Specialty, ExaminationType, Modality, BodyPartOrSpecimen, ExaminationDate, ReferringDoctor, ClinicalIndication, Status, AssignedSpecialistId)
        OUTPUT INSERTED.*
        VALUES (@ExamCode, @PatientId, @Specialty, @ExaminationType, @Modality, @BodyPartOrSpecimen, @ExaminationDate, @ReferringDoctor, @ClinicalIndication, 'InProgress', @AssignedSpecialistId)
      `);

      const created = ins.recordset[0];
      await recordAuditLog({
        tx,
        userId: req.user!.id,
        action: 'EXAMINATION_CREATED',
        entityType: 'Examination',
        entityId: created.Id,
        details: { examCode, patientId: d.patientId, modality: d.modality },
        ipAddress: req.ip,
      });
      return created;
    });

    res.status(201).json({ examination: exam });
  } catch (err) {
    if ((err as Error).message === 'PATIENT_NOT_FOUND') {
      res.status(400).json({ error: 'Patient registration is required before creating an examination.' });
      return;
    }
    console.error('Create exam error:', err);
    res.status(500).json({ error: 'Failed to create examination.' });
  }
});

export default router;
