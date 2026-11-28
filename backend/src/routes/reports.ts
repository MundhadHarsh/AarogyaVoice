import { Router } from 'express';
import { z } from 'zod';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql, withTransaction } from '../db/pool.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validateClinicalReport } from '../services/geminiService.js';
import { buildClinicalReportPdf, PDFTemplateData } from '../services/pdfService.js';

const router = Router();

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const status = req.query.status ? String(req.query.status) : null;
    const specialty = req.query.specialty ? String(req.query.specialty) : null;

    const dbReq = await createRequest();
    dbReq.input('Q', sql.NVarChar(200), `%${q}%`);
    dbReq.input('Status', sql.NVarChar(30), status);
    dbReq.input('Specialty', sql.NVarChar(30), specialty);

    const result = await dbReq.query(`
      SELECT
        r.*,
        p.PatientCode, p.FullName AS PatientName, p.AgeYears, p.Sex,
        e.ExamCode, e.ExaminationType, e.Modality, e.BodyPartOrSpecimen, e.ExaminationDate,
        creator.FullName AS CreatedByName,
        approver.FullName AS ApprovedByName
      FROM dbo.Reports r
      INNER JOIN dbo.Patients p ON p.Id = r.PatientId
      INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
      LEFT JOIN dbo.Users creator ON creator.Id = r.CreatedByUserId
      LEFT JOIN dbo.Users approver ON approver.Id = r.ApprovedByUserId
      WHERE (@Q = '%%' OR r.ReportCode LIKE @Q OR p.FullName LIKE @Q OR p.PatientCode LIKE @Q OR e.ExaminationType LIKE @Q)
        AND (@Status IS NULL OR r.Status = @Status)
        AND (@Specialty IS NULL OR r.Specialty = @Specialty)
      ORDER BY r.UpdatedAt DESC, r.CreatedAt DESC
    `);

    res.json({ reports: result.recordset });
  } catch (err) {
    console.error('List reports error:', err);
    res.status(500).json({ error: 'Failed to load reports.' });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid report ID' });
    return;
  }

  try {
    const rReq = await createRequest();
    rReq.input('Id', sql.Int, id);
    const rRes = await rReq.query(`
      SELECT
        r.*,
        p.PatientCode, p.FullName AS PatientName, p.AgeYears, p.DateOfBirth, p.Sex, p.Phone, p.Address,
        p.ReferringDoctor AS PatientReferringDoctor, p.ClinicalHistory, p.UnknownFieldsJson,
        e.ExamCode, e.ExaminationType, e.Modality, e.BodyPartOrSpecimen, e.ExaminationDate, e.ClinicalIndication,
        t.OriginalTranscript, t.CorrectedTranscript, t.ModelUsed,
        creator.FullName AS CreatedByName, creator.Qualification AS CreatedByQualification, creator.RegistrationNo AS CreatedByRegNo,
        approver.FullName AS ApprovedByName, approver.Qualification AS ApprovedByQualification, approver.RegistrationNo AS ApprovedByRegNo
      FROM dbo.Reports r
      INNER JOIN dbo.Patients p ON p.Id = r.PatientId
      INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
      LEFT JOIN dbo.Transcripts t ON t.Id = r.TranscriptId
      LEFT JOIN dbo.Users creator ON creator.Id = r.CreatedByUserId
      LEFT JOIN dbo.Users approver ON approver.Id = r.ApprovedByUserId
      WHERE r.Id = @Id
    `);

    if (rRes.recordset.length === 0) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    const vReq = await createRequest();
    vReq.input('ReportId', sql.Int, id);
    const vRes = await vReq.query(`
      SELECT rv.*, u.FullName AS AuthorName
      FROM dbo.ReportVersions rv
      LEFT JOIN dbo.Users u ON u.Id = rv.CreatedByUserId
      WHERE rv.ReportId = @ReportId
      ORDER BY rv.VersionNumber DESC
    `);

    const aReq = await createRequest();
    aReq.input('EntityId', sql.NVarChar(100), String(id));
    const aRes = await aReq.query(`
      SELECT a.*, u.FullName AS ActorName, u.Role AS ActorRole
      FROM dbo.AuditLogs a
      LEFT JOIN dbo.Users u ON u.Id = a.UserId
      WHERE a.EntityType = 'Report' AND a.EntityId = @EntityId
      ORDER BY a.CreatedAt DESC
    `);

    res.json({
      report: rRes.recordset[0],
      versions: vRes.recordset,
      auditLogs: aRes.recordset,
    });
  } catch (err) {
    console.error('Get report error:', err);
    res.status(500).json({ error: 'Failed to load report details.' });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const schema = z.object({
    structuredContent: z.record(z.string()),
    status: z.enum(['Draft', 'PendingReview']).optional(),
    pdfTemplateId: z.number().int().positive().nullable().optional(),
    changeNote: z.string().trim().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(id) || !parsed.success) {
    res.status(400).json({ error: 'Invalid report update payload.' });
    return;
  }

  try {
    const updated = await withTransaction(async (tx) => {
      const gReq = new sql.Request(tx);
      gReq.input('Id', sql.Int, id);
      const gRes = await gReq.query(`
        SELECT r.*, p.UnknownFieldsJson, e.BodyPartOrSpecimen, e.ClinicalIndication
        FROM dbo.Reports r
        INNER JOIN dbo.Patients p ON p.Id = r.PatientId
        INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
        WHERE r.Id = @Id
      `);
      if (gRes.recordset.length === 0) return null;
      const existing = gRes.recordset[0];

      const warnings = validateClinicalReport({
        specialty: existing.Specialty,
        content: parsed.data.structuredContent,
        bodyPartOrSpecimen: existing.BodyPartOrSpecimen,
        clinicalIndication: existing.ClinicalIndication,
        patientUnknownFields: safeJson(existing.UnknownFieldsJson, []),
      });

      const nextVersion = existing.CurrentVersion + 1;
      const nextStatus = parsed.data.status || (existing.Status === 'Approved' ? 'PendingReview' : existing.Status);

      const uReq = new sql.Request(tx);
      uReq.input('Id', sql.Int, id);
      uReq.input('Status', sql.NVarChar(30), nextStatus);
      uReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(parsed.data.structuredContent));
      uReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(warnings));
      uReq.input('PDFTemplateId', sql.Int, parsed.data.pdfTemplateId ?? existing.PDFTemplateId);
      uReq.input('CurrentVersion', sql.Int, nextVersion);
      const upd = await uReq.query(`
        UPDATE dbo.Reports
        SET Status = @Status,
            StructuredContentJson = @StructuredContentJson,
            ValidationWarningsJson = @ValidationWarningsJson,
            PDFTemplateId = @PDFTemplateId,
            CurrentVersion = @CurrentVersion,
            ApprovedByUserId = CASE WHEN @Status <> 'Approved' THEN NULL ELSE ApprovedByUserId END,
            ApprovedAt = CASE WHEN @Status <> 'Approved' THEN NULL ELSE ApprovedAt END,
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);

      const vReq = new sql.Request(tx);
      vReq.input('ReportId', sql.Int, id);
      vReq.input('VersionNumber', sql.Int, nextVersion);
      vReq.input('StatusAtVersion', sql.NVarChar(30), nextStatus);
      vReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(parsed.data.structuredContent));
      vReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(warnings));
      vReq.input('ChangeNote', sql.NVarChar(500), parsed.data.changeNote || 'Manual specialist edit');
      vReq.input('CreatedByUserId', sql.Int, req.user!.id);
      await vReq.query(`
        INSERT INTO dbo.ReportVersions (ReportId, VersionNumber, StatusAtVersion, StructuredContentJson, ValidationWarningsJson, ChangeNote, CreatedByUserId)
        VALUES (@ReportId, @VersionNumber, @StatusAtVersion, @StructuredContentJson, @ValidationWarningsJson, @ChangeNote, @CreatedByUserId)
      `);

      await recordAuditLog({
        tx,
        userId: req.user!.id,
        action: 'REPORT_UPDATED',
        entityType: 'Report',
        entityId: id,
        details: { version: nextVersion, status: nextStatus, changeNote: parsed.data.changeNote },
        ipAddress: req.ip,
      });

      return upd.recordset[0];
    });

    if (!updated) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    res.json({ report: updated });
  } catch (err) {
    console.error('Update report error:', err);
    res.status(500).json({ error: 'Failed to update report.' });
  }
});

router.post(
  '/:id/approve',
  requireAuth,
  requireRole('Admin', 'Radiologist', 'Pathologist'),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid report ID' });
      return;
    }

    const confirmSchema = z.object({
      confirmedBySpecialist: z.literal(true, {
        errorMap: () => ({ message: 'Explicit specialist confirmation is required to approve a report.' }),
      }),
      changeNote: z.string().trim().max(500).optional(),
    });
    const parsed = confirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Confirmation required' });
      return;
    }

    try {
      const approved = await withTransaction(async (tx) => {
        const gReq = new sql.Request(tx);
        gReq.input('Id', sql.Int, id);
        const gRes = await gReq.query('SELECT * FROM dbo.Reports WHERE Id = @Id');
        if (gRes.recordset.length === 0) return null;
        const existing = gRes.recordset[0];

        const nextVer = existing.CurrentVersion + 1;
        const uReq = new sql.Request(tx);
        uReq.input('Id', sql.Int, id);
        uReq.input('ApprovedByUserId', sql.Int, req.user!.id);
        uReq.input('CurrentVersion', sql.Int, nextVer);
        const upd = await uReq.query(`
          UPDATE dbo.Reports
          SET Status = 'Approved',
              ApprovedByUserId = @ApprovedByUserId,
              ApprovedAt = SYSUTCDATETIME(),
              CurrentVersion = @CurrentVersion,
              UpdatedAt = SYSUTCDATETIME()
          OUTPUT INSERTED.*
          WHERE Id = @Id
        `);
        const report = upd.recordset[0];

        const exReq = new sql.Request(tx);
        exReq.input('ExamId', sql.Int, existing.ExaminationId);
        await exReq.query(`
          UPDATE dbo.Examinations
          SET Status = 'Completed', UpdatedAt = SYSUTCDATETIME()
          WHERE Id = @ExamId
        `);

        const vReq = new sql.Request(tx);
        vReq.input('ReportId', sql.Int, id);
        vReq.input('VersionNumber', sql.Int, nextVer);
        vReq.input('StatusAtVersion', sql.NVarChar(30), 'Approved');
        vReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), existing.StructuredContentJson);
        vReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), existing.ValidationWarningsJson);
        vReq.input('ChangeNote', sql.NVarChar(500), parsed.data.changeNote || 'Approved & digitally signed by specialist');
        vReq.input('CreatedByUserId', sql.Int, req.user!.id);
        await vReq.query(`
          INSERT INTO dbo.ReportVersions (ReportId, VersionNumber, StatusAtVersion, StructuredContentJson, ValidationWarningsJson, ChangeNote, CreatedByUserId)
          VALUES (@ReportId, @VersionNumber, @StatusAtVersion, @StructuredContentJson, @ValidationWarningsJson, @ChangeNote, @CreatedByUserId)
        `);

        // Also update any active voice session linked to this examination to APPROVED stage
        const vsReq = new sql.Request(tx);
        vsReq.input('ExamId', sql.Int, existing.ExaminationId);
        await vsReq.query(`
          UPDATE dbo.VoiceSessions
          SET CurrentStage = 'APPROVED', UpdatedAt = SYSUTCDATETIME()
          WHERE ExaminationId = @ExamId AND Status IN ('Active', 'Paused')
        `);

        await recordAuditLog({
          tx,
          userId: req.user!.id,
          action: 'REPORT_APPROVED',
          entityType: 'Report',
          entityId: id,
          details: { reportCode: existing.ReportCode, version: nextVer, approvedBy: req.user!.fullName },
          ipAddress: req.ip,
        });

        return report;
      });

      if (!approved) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }

      res.json({ report: approved });
    } catch (err) {
      console.error('Approve report error:', err);
      res.status(500).json({ error: 'Failed to approve report.' });
    }
  },
);

router.get('/:id/pdf', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const templateIdParam = req.query.templateId ? Number(req.query.templateId) : null;
  const isDownload = req.query.download === '1';

  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid report ID' });
    return;
  }

  try {
    const rReq = await createRequest();
    rReq.input('Id', sql.Int, id);
    const rRes = await rReq.query(`
      SELECT
        r.*,
        p.PatientCode, p.FullName AS PatientName, p.AgeYears, p.DateOfBirth, p.Sex, p.Phone, p.Address, p.ReferringDoctor, p.UnknownFieldsJson,
        e.ExamCode, e.ExaminationType, e.Modality, e.BodyPartOrSpecimen, e.ExaminationDate, e.ClinicalIndication,
        COALESCE(approver.FullName, creator.FullName) AS SpecialistName,
        COALESCE(approver.Qualification, creator.Qualification) AS SpecialistQualification,
        COALESCE(approver.RegistrationNo, creator.RegistrationNo) AS SpecialistRegNo,
        COALESCE(approver.SignaturePath, creator.SignaturePath) AS SpecialistSignaturePath
      FROM dbo.Reports r
      INNER JOIN dbo.Patients p ON p.Id = r.PatientId
      INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
      LEFT JOIN dbo.Users creator ON creator.Id = r.CreatedByUserId
      LEFT JOIN dbo.Users approver ON approver.Id = r.ApprovedByUserId
      WHERE r.Id = @Id
    `);

    if (rRes.recordset.length === 0) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    const r = rRes.recordset[0];
    const targetTemplateId = templateIdParam || r.PDFTemplateId;
    const tReq = await createRequest();
    tReq.input('Id', sql.Int, targetTemplateId);
    const tRes = await tReq.query<PDFTemplateData>(
      targetTemplateId
        ? 'SELECT TOP 1 * FROM dbo.PDFTemplates WHERE Id = @Id'
        : 'SELECT TOP 1 * FROM dbo.PDFTemplates ORDER BY IsDefault DESC, Id ASC',
    );
    const template: PDFTemplateData = tRes.recordset[0] || {
      Name: 'Default Standard A4',
      LayoutType: 'Standard',
      CentreName: 'Aarogya Diagnostics & Imaging Centre',
      CentreAddress: 'Bengaluru, India',
      CentrePhone: '+91 80 4123 8900',
      RegistrationDetails: null,
      HeaderText: 'DIAGNOSTIC REPORT',
      FooterText: 'Electronically generated clinical report.',
      LogoPath: null,
      SignatureLabel: 'Consultant Specialist',
      IncludeSectionsJson: '[]',
    };

    const pdfBuffer = await buildClinicalReportPdf({
      reportCode: r.ReportCode,
      specialty: r.Specialty,
      status: r.Status,
      currentVersion: r.CurrentVersion,
      createdAt: new Date(r.CreatedAt).toISOString(),
      approvedAt: r.ApprovedAt ? new Date(r.ApprovedAt).toISOString() : null,
      structuredContent: safeJson<Record<string, string>>(r.StructuredContentJson, {}),
      warnings: safeJson(r.ValidationWarningsJson, []),
      patient: {
        patientCode: r.PatientCode,
        fullName: r.PatientName,
        ageYears: r.AgeYears,
        dateOfBirth: r.DateOfBirth ? new Date(r.DateOfBirth).toISOString().slice(0, 10) : null,
        sex: r.Sex,
        phone: r.Phone,
        address: r.Address,
        referringDoctor: r.ReferringDoctor,
        unknownFields: safeJson(r.UnknownFieldsJson, []),
      },
      examination: {
        examCode: r.ExamCode,
        examinationType: r.ExaminationType,
        modality: r.Modality,
        bodyPartOrSpecimen: r.BodyPartOrSpecimen,
        examinationDate: new Date(r.ExaminationDate).toISOString(),
        clinicalIndication: r.ClinicalIndication,
      },
      specialist: {
        fullName: r.SpecialistName || 'Reporting Specialist',
        qualification: r.SpecialistQualification,
        registrationNo: r.SpecialistRegNo,
        signaturePath: r.SpecialistSignaturePath,
      },
      template,
    });

    await recordAuditLog({
      userId: req.user!.id,
      action: isDownload ? 'REPORT_PDF_DOWNLOADED' : 'REPORT_PDF_PREVIEWED',
      entityType: 'Report',
      entityId: id,
      details: { layoutType: template.LayoutType, templateName: template.Name },
      ipAddress: req.ip,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${r.ReportCode}-${r.PatientCode}.pdf"`,
    );
    res.send(pdfBuffer);
  } catch (err) {
    console.error('Generate PDF error:', err);
    res.status(500).json({ error: 'Failed to generate A4 PDF report.' });
  }
});

export default router;
