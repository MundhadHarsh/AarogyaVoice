import { Router } from 'express';
import { env } from '../config/env.js';
import { createRequest } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

router.get('/', requireAuth, async (_req, res) => {
  try {
    const req1 = await createRequest();
    const countsRes = await req1.query<{
      TotalPatients: number;
      TotalExaminations: number;
      DraftReports: number;
      PendingReports: number;
      ApprovedReports: number;
      TotalReports: number;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM dbo.Patients) AS TotalPatients,
        (SELECT COUNT(*) FROM dbo.Examinations) AS TotalExaminations,
        (SELECT COUNT(*) FROM dbo.Reports WHERE Status = 'Draft') AS DraftReports,
        (SELECT COUNT(*) FROM dbo.Reports WHERE Status = 'PendingReview') AS PendingReports,
        (SELECT COUNT(*) FROM dbo.Reports WHERE Status = 'Approved') AS ApprovedReports,
        (SELECT COUNT(*) FROM dbo.Reports) AS TotalReports
    `);

    const req2 = await createRequest();
    const recentPatientsRes = await req2.query(`
      SELECT TOP 5 Id, PatientCode, FullName, AgeYears, Sex, ReferringDoctor, UnknownFieldsJson, CreatedAt
      FROM dbo.Patients
      ORDER BY CreatedAt DESC
    `);

    const req3 = await createRequest();
    const recentReportsRes = await req3.query(`
      SELECT TOP 5
        r.Id, r.ReportCode, r.Specialty, r.Status, r.CurrentVersion, r.CreatedAt, r.ApprovedAt,
        p.PatientCode, p.FullName AS PatientName,
        e.Modality, e.ExaminationType
      FROM dbo.Reports r
      INNER JOIN dbo.Patients p ON p.Id = r.PatientId
      INNER JOIN dbo.Examinations e ON e.Id = r.ExaminationId
      ORDER BY r.CreatedAt DESC
    `);

    const req4 = await createRequest();
    const recentActivityRes = await req4.query(`
      SELECT TOP 8
        a.Id, a.Action, a.EntityType, a.EntityId, a.DetailsJson, a.CreatedAt,
        u.FullName AS ActorName, u.Role AS ActorRole
      FROM dbo.AuditLogs a
      LEFT JOIN dbo.Users u ON u.Id = a.UserId
      ORDER BY a.CreatedAt DESC
    `);

    res.json({
      stats: countsRes.recordset[0],
      recentPatients: recentPatientsRes.recordset,
      recentReports: recentReportsRes.recordset,
      recentActivity: recentActivityRes.recordset,
      isDemoMode: env.isDemoMode,
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Failed to load dashboard statistics.' });
  }
});

export default router;
