import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { recordAuditLog } from '../db/audit.js';
import { createRequest, sql, withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import {
  generateStructuredClinicalReport,
  transcribeAudioChunk,
} from '../services/geminiService.js';
import {
  buildReadBackSummary,
  createDefaultDraftExam,
  createEmptyDraftPatient,
  createInitialVoiceState,
  DraftExam,
  DraftPatient,
  parseVoiceUtterance,
  VoiceState,
  WorkflowStage,
} from '../services/voiceParser.js';
import { generateNextCode } from '../utils/codes.js';
import { findPotentialDuplicatePatients } from './patients.js';

const router = Router();

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

interface SessionRow {
  Id: number;
  SessionToken: string;
  UserId: number;
  PatientId: number | null;
  ExaminationId: number | null;
  CurrentStage: WorkflowStage;
  ActiveField: string | null;
  DraftPatientJson: string | null;
  DraftExamJson: string | null;
  CommandHistoryJson: string;
  Status: string;
  StartedAt: Date;
  UpdatedAt: Date;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function getOrCreateActiveSession(userId: number): Promise<SessionRow> {
  const req = await createRequest();
  req.input('UserId', sql.Int, userId);
  const existing = await req.query<SessionRow>(`
    SELECT TOP 1 *
    FROM dbo.VoiceSessions
    WHERE UserId = @UserId AND Status IN ('Active', 'Paused')
    ORDER BY UpdatedAt DESC, Id DESC
  `);
  if (existing.recordset.length > 0) {
    return existing.recordset[0];
  }

  const insReq = await createRequest();
  insReq.input('UserId', sql.Int, userId);
  insReq.input('CurrentStage', sql.NVarChar(40), 'IDLE');
  insReq.input('ActiveField', sql.NVarChar(60), 'fullName');
  insReq.input('DraftPatientJson', sql.NVarChar(sql.MAX), JSON.stringify(createEmptyDraftPatient()));
  insReq.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(createDefaultDraftExam()));
  insReq.input('CommandHistoryJson', sql.NVarChar(sql.MAX), '[]');

  const created = await insReq.query<SessionRow>(`
    INSERT INTO dbo.VoiceSessions (UserId, CurrentStage, ActiveField, DraftPatientJson, DraftExamJson, CommandHistoryJson, Status)
    OUTPUT INSERTED.*
    VALUES (@UserId, @CurrentStage, @ActiveField, @DraftPatientJson, @DraftExamJson, @CommandHistoryJson, 'Active')
  `);
  return created.recordset[0];
}

async function loadSessionBundle(session: SessionRow) {
  let patient: Record<string, unknown> | null = null;
  let examination: Record<string, unknown> | null = null;
  let latestTranscript: Record<string, unknown> | null = null;
  let latestReport: Record<string, unknown> | null = null;

  if (session.PatientId) {
    const pReq = await createRequest();
    pReq.input('Id', sql.Int, session.PatientId);
    const pRes = await pReq.query('SELECT * FROM dbo.Patients WHERE Id = @Id');
    patient = pRes.recordset[0] || null;
  }
  if (session.ExaminationId) {
    const eReq = await createRequest();
    eReq.input('Id', sql.Int, session.ExaminationId);
    const eRes = await eReq.query('SELECT * FROM dbo.Examinations WHERE Id = @Id');
    examination = eRes.recordset[0] || null;

    const rReq = await createRequest();
    rReq.input('ExaminationId', sql.Int, session.ExaminationId);
    const rRes = await rReq.query('SELECT TOP 1 * FROM dbo.Reports WHERE ExaminationId = @ExaminationId ORDER BY CreatedAt DESC');
    latestReport = rRes.recordset[0] || null;
  }

  const tReq = await createRequest();
  tReq.input('VoiceSessionId', sql.Int, session.Id);
  const tRes = await tReq.query(`
    SELECT TOP 1 * FROM dbo.Transcripts
    WHERE VoiceSessionId = @VoiceSessionId
    ORDER BY Id DESC
  `);
  latestTranscript = tRes.recordset[0] || null;

  const recReq = await createRequest();
  recReq.input('VoiceSessionId', sql.Int, session.Id);
  const recRes = await recReq.query(`
    SELECT Id, ChunkIndex, Phase, MimeType, FileSizeBytes, TranscriptionStatus, ErrorMessage, CreatedAt
    FROM dbo.Recordings
    WHERE VoiceSessionId = @VoiceSessionId
    ORDER BY Id ASC
  `);

  return {
    session: {
      id: session.Id,
      sessionToken: session.SessionToken,
      patientId: session.PatientId,
      examinationId: session.ExaminationId,
      currentStage: session.CurrentStage,
      activeField: session.ActiveField,
      status: session.Status,
      draftPatient: safeParseJson<DraftPatient>(session.DraftPatientJson, createEmptyDraftPatient()),
      draftExam: safeParseJson<DraftExam>(session.DraftExamJson, createDefaultDraftExam()),
      commandHistory: safeParseJson(session.CommandHistoryJson, []),
    },
    patient,
    examination,
    transcript: latestTranscript,
    recordings: recRes.recordset,
    report: latestReport,
    isDemoMode: env.isDemoMode,
  };
}

function buildVoiceStateFromRow(row: SessionRow, patientCode: string | null, examCode: string | null, dictationText: string): VoiceState {
  return {
    stage: row.CurrentStage,
    activeField: (row.ActiveField as VoiceState['activeField']) || null,
    patientId: row.PatientId,
    patientCode,
    examinationId: row.ExaminationId,
    examCode,
    draftPatient: safeParseJson<DraftPatient>(row.DraftPatientJson, createEmptyDraftPatient()),
    draftExam: safeParseJson<DraftExam>(row.DraftExamJson, createDefaultDraftExam()),
    dictationText,
    commandHistory: safeParseJson(row.CommandHistoryJson, []),
  };
}

async function persistVoiceState(sessionId: number, state: VoiceState, tx?: sql.Transaction) {
  const req = await createRequest(tx);
  req.input('Id', sql.Int, sessionId);
  req.input('PatientId', sql.Int, state.patientId);
  req.input('ExaminationId', sql.Int, state.examinationId);
  req.input('CurrentStage', sql.NVarChar(40), state.stage);
  req.input('ActiveField', sql.NVarChar(60), state.activeField);
  req.input('DraftPatientJson', sql.NVarChar(sql.MAX), JSON.stringify(state.draftPatient));
  req.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(state.draftExam));
  req.input('CommandHistoryJson', sql.NVarChar(sql.MAX), JSON.stringify(state.commandHistory));
  await req.query(`
    UPDATE dbo.VoiceSessions
    SET PatientId = @PatientId,
        ExaminationId = @ExaminationId,
        CurrentStage = @CurrentStage,
        ActiveField = @ActiveField,
        DraftPatientJson = @DraftPatientJson,
        DraftExamJson = @DraftExamJson,
        CommandHistoryJson = @CommandHistoryJson,
        UpdatedAt = SYSUTCDATETIME()
    WHERE Id = @Id
  `);
}

async function upsertSessionTranscript(params: {
  sessionId: number;
  recordingId: number | null;
  examinationId: number | null;
  appendOriginal: string;
  appendCorrected: string;
  commands: unknown[];
  modelUsed: string;
  isDemo: boolean;
  userId: number;
  tx?: sql.Transaction;
}) {
  const checkReq = await createRequest(params.tx);
  checkReq.input('VoiceSessionId', sql.Int, params.sessionId);
  const existing = await checkReq.query<{ Id: number; OriginalTranscript: string; CorrectedTranscript: string }>(`
    SELECT TOP 1 Id, OriginalTranscript, CorrectedTranscript
    FROM dbo.Transcripts
    WHERE VoiceSessionId = @VoiceSessionId
    ORDER BY Id DESC
  `);

  if (existing.recordset.length === 0) {
    const insReq = await createRequest(params.tx);
    insReq.input('VoiceSessionId', sql.Int, params.sessionId);
    insReq.input('RecordingId', sql.Int, params.recordingId);
    insReq.input('ExaminationId', sql.Int, params.examinationId);
    insReq.input('OriginalTranscript', sql.NVarChar(sql.MAX), params.appendOriginal);
    insReq.input('CorrectedTranscript', sql.NVarChar(sql.MAX), params.appendCorrected);
    insReq.input('DetectedCommandsJson', sql.NVarChar(sql.MAX), JSON.stringify(params.commands));
    insReq.input('ModelUsed', sql.NVarChar(100), params.modelUsed);
    insReq.input('IsDemo', sql.Bit, params.isDemo ? 1 : 0);
    insReq.input('CreatedByUserId', sql.Int, params.userId);
    const ins = await insReq.query(`
      INSERT INTO dbo.Transcripts (VoiceSessionId, RecordingId, ExaminationId, OriginalTranscript, CorrectedTranscript, DetectedCommandsJson, ModelUsed, IsDemo, CreatedByUserId)
      OUTPUT INSERTED.*
      VALUES (@VoiceSessionId, @RecordingId, @ExaminationId, @OriginalTranscript, @CorrectedTranscript, @DetectedCommandsJson, @ModelUsed, @IsDemo, @CreatedByUserId)
    `);
    return ins.recordset[0];
  }

  const row = existing.recordset[0];
  const nextOrig = row.OriginalTranscript
    ? `${row.OriginalTranscript}${params.appendOriginal ? `\n${params.appendOriginal}` : ''}`
    : params.appendOriginal;
  const nextCorr = row.CorrectedTranscript
    ? `${row.CorrectedTranscript}${params.appendCorrected ? ` ${params.appendCorrected}` : ''}`
    : params.appendCorrected;

  const updReq = await createRequest(params.tx);
  updReq.input('Id', sql.Int, row.Id);
  updReq.input('ExaminationId', sql.Int, params.examinationId);
  updReq.input('OriginalTranscript', sql.NVarChar(sql.MAX), nextOrig);
  updReq.input('CorrectedTranscript', sql.NVarChar(sql.MAX), nextCorr);
  updReq.input('DetectedCommandsJson', sql.NVarChar(sql.MAX), JSON.stringify(params.commands));
  const upd = await updReq.query(`
    UPDATE dbo.Transcripts
    SET ExaminationId = COALESCE(@ExaminationId, ExaminationId),
        OriginalTranscript = @OriginalTranscript,
        CorrectedTranscript = @CorrectedTranscript,
        DetectedCommandsJson = @DetectedCommandsJson,
        UpdatedAt = SYSUTCDATETIME()
    OUTPUT INSERTED.*
    WHERE Id = @Id
  `);
  return upd.recordset[0];
}

async function resetSessionForNewPatient(userId: number, ipAddress?: string) {
  return withTransaction(async (tx) => {
    const closeReq = new sql.Request(tx);
    closeReq.input('UserId', sql.Int, userId);
    await closeReq.query(`
      UPDATE dbo.VoiceSessions
      SET Status = 'Reset', EndedAt = SYSUTCDATETIME(), UpdatedAt = SYSUTCDATETIME()
      WHERE UserId = @UserId AND Status IN ('Active', 'Paused')
    `);

    const freshState = createInitialVoiceState();
    freshState.stage = 'PATIENT_REGISTRATION';
    freshState.commandHistory = [
      {
        timestamp: new Date().toISOString(),
        rawText: 'New Patient',
        commandType: 'NEW_PATIENT',
        accepted: true,
        message: 'Started fresh patient registration session.',
      },
    ];

    const insReq = new sql.Request(tx);
    insReq.input('UserId', sql.Int, userId);
    insReq.input('CurrentStage', sql.NVarChar(40), freshState.stage);
    insReq.input('ActiveField', sql.NVarChar(60), freshState.activeField);
    insReq.input('DraftPatientJson', sql.NVarChar(sql.MAX), JSON.stringify(freshState.draftPatient));
    insReq.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(freshState.draftExam));
    insReq.input('CommandHistoryJson', sql.NVarChar(sql.MAX), JSON.stringify(freshState.commandHistory));

    const ins = await insReq.query<SessionRow>(`
      INSERT INTO dbo.VoiceSessions (UserId, CurrentStage, ActiveField, DraftPatientJson, DraftExamJson, CommandHistoryJson, Status)
      OUTPUT INSERTED.*
      VALUES (@UserId, @CurrentStage, @ActiveField, @DraftPatientJson, @DraftExamJson, @CommandHistoryJson, 'Active')
    `);

    await recordAuditLog({
      tx,
      userId,
      action: 'VOICE_SESSION_NEW_PATIENT',
      entityType: 'VoiceSession',
      entityId: ins.recordset[0].Id,
      ipAddress,
    });

    return ins.recordset[0];
  });
}

async function savePatientFromSession(params: {
  session: SessionRow;
  userId: number;
  forceCreate: boolean;
  ipAddress?: string;
}) {
  const draft = safeParseJson<DraftPatient>(params.session.DraftPatientJson, createEmptyDraftPatient());
  if (!draft.fullName || draft.fullName.trim().length < 2) {
    throw new Error('PATIENT_NAME_REQUIRED');
  }
  const verifiedFullName = draft.fullName.trim();

  return withTransaction(async (tx) => {
    if (params.session.PatientId) {
      const updReq = new sql.Request(tx);
      updReq.input('Id', sql.Int, params.session.PatientId);
      updReq.input('FullName', sql.NVarChar(200), verifiedFullName);
      updReq.input('AgeYears', sql.Int, draft.ageYears);
      updReq.input('DateOfBirth', sql.Date, draft.dateOfBirth);
      updReq.input('Sex', sql.NVarChar(20), draft.sex);
      updReq.input('Phone', sql.NVarChar(30), draft.phone);
      updReq.input('Address', sql.NVarChar(500), draft.address);
      updReq.input('ReferringDoctor', sql.NVarChar(200), draft.referringDoctor);
      updReq.input('ClinicalHistory', sql.NVarChar(sql.MAX), draft.clinicalHistory);
      updReq.input('UnknownFieldsJson', sql.NVarChar(sql.MAX), JSON.stringify(draft.unknownFields));
      const updated = await updReq.query(`
        UPDATE dbo.Patients
        SET FullName = @FullName, AgeYears = @AgeYears, DateOfBirth = @DateOfBirth,
            Sex = @Sex, Phone = @Phone, Address = @Address,
            ReferringDoctor = @ReferringDoctor, ClinicalHistory = @ClinicalHistory,
            UnknownFieldsJson = @UnknownFieldsJson, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);
      return { duplicateFound: false as const, patient: updated.recordset[0] };
    }

    if (!params.forceCreate) {
      const duplicates = await findPotentialDuplicatePatients({
        tx,
        fullName: verifiedFullName,
        ageYears: draft.ageYears,
        dateOfBirth: draft.dateOfBirth,
        phone: draft.phone,
      });
      if (duplicates.length > 0) {
        return { duplicateFound: true as const, duplicates };
      }
    }

    const patientCode = await generateNextCode(tx, 'Patients', 'VR');
    const insReq = new sql.Request(tx);
    insReq.input('PatientCode', sql.NVarChar(40), patientCode);
    insReq.input('FullName', sql.NVarChar(200), verifiedFullName);
    insReq.input('AgeYears', sql.Int, draft.ageYears);
    insReq.input('DateOfBirth', sql.Date, draft.dateOfBirth);
    insReq.input('Sex', sql.NVarChar(20), draft.sex);
    insReq.input('Phone', sql.NVarChar(30), draft.phone);
    insReq.input('Address', sql.NVarChar(500), draft.address);
    insReq.input('ReferringDoctor', sql.NVarChar(200), draft.referringDoctor);
    insReq.input('ClinicalHistory', sql.NVarChar(sql.MAX), draft.clinicalHistory);
    insReq.input('UnknownFieldsJson', sql.NVarChar(sql.MAX), JSON.stringify(draft.unknownFields));
    insReq.input('CreatedByUserId', sql.Int, params.userId);

    const ins = await insReq.query(`
      INSERT INTO dbo.Patients (PatientCode, FullName, AgeYears, DateOfBirth, Sex, Phone, Address, ReferringDoctor, ClinicalHistory, UnknownFieldsJson, CreatedByUserId)
      OUTPUT INSERTED.*
      VALUES (@PatientCode, @FullName, @AgeYears, @DateOfBirth, @Sex, @Phone, @Address, @ReferringDoctor, @ClinicalHistory, @UnknownFieldsJson, @CreatedByUserId)
    `);
    const patient = ins.recordset[0];

    const draftExam = safeParseJson<DraftExam>(params.session.DraftExamJson, createDefaultDraftExam());
    if (!draftExam.referringDoctor && patient.ReferringDoctor) {
      draftExam.referringDoctor = patient.ReferringDoctor;
    }
    if (!draftExam.clinicalIndication && patient.ClinicalHistory) {
      draftExam.clinicalIndication = patient.ClinicalHistory;
    }

    const sReq = new sql.Request(tx);
    sReq.input('Id', sql.Int, params.session.Id);
    sReq.input('PatientId', sql.Int, patient.Id);
    sReq.input('CurrentStage', sql.NVarChar(40), 'EXAMINATION_SETUP');
    sReq.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(draftExam));
    await sReq.query(`
      UPDATE dbo.VoiceSessions
      SET PatientId = @PatientId, CurrentStage = @CurrentStage, DraftExamJson = @DraftExamJson, UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @Id
    `);

    await recordAuditLog({
      tx,
      userId: params.userId,
      action: 'PATIENT_CREATED_VOICE',
      entityType: 'Patient',
      entityId: patient.Id,
      details: { patientCode, unknownFields: draft.unknownFields },
      ipAddress: params.ipAddress,
    });

    return { duplicateFound: false as const, patient };
  });
}

async function startExamAndDictation(params: {
  session: SessionRow;
  userId: number;
  overrideExam?: Partial<DraftExam>;
  ipAddress?: string;
}) {
  if (!params.session.PatientId) {
    throw new Error('PATIENT_REQUIRED_BEFORE_REPORT');
  }

  return withTransaction(async (tx) => {
    const baseExam = safeParseJson<DraftExam>(params.session.DraftExamJson, createDefaultDraftExam());
    const examData: DraftExam = { ...baseExam, ...params.overrideExam };

    if (params.session.ExaminationId) {
      const uReq = new sql.Request(tx);
      uReq.input('Id', sql.Int, params.session.ExaminationId);
      uReq.input('Specialty', sql.NVarChar(30), examData.specialty);
      uReq.input('ExaminationType', sql.NVarChar(200), examData.examinationType);
      uReq.input('Modality', sql.NVarChar(40), examData.modality);
      uReq.input('BodyPartOrSpecimen', sql.NVarChar(200), examData.bodyPartOrSpecimen);
      uReq.input('ReferringDoctor', sql.NVarChar(200), examData.referringDoctor);
      uReq.input('ClinicalIndication', sql.NVarChar(sql.MAX), examData.clinicalIndication);
      const upd = await uReq.query(`
        UPDATE dbo.Examinations
        SET Specialty = @Specialty, ExaminationType = @ExaminationType, Modality = @Modality,
            BodyPartOrSpecimen = @BodyPartOrSpecimen, ReferringDoctor = @ReferringDoctor,
            ClinicalIndication = @ClinicalIndication, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);

      const sReq = new sql.Request(tx);
      sReq.input('Id', sql.Int, params.session.Id);
      sReq.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(examData));
      await sReq.query(`
        UPDATE dbo.VoiceSessions
        SET CurrentStage = 'DICTATING_FINDINGS', DraftExamJson = @DraftExamJson, UpdatedAt = SYSUTCDATETIME()
        WHERE Id = @Id
      `);
      return upd.recordset[0];
    }

    const examCode = await generateNextCode(tx, 'Examinations', 'EX');
    const insReq = new sql.Request(tx);
    insReq.input('ExamCode', sql.NVarChar(40), examCode);
    insReq.input('PatientId', sql.Int, params.session.PatientId);
    insReq.input('Specialty', sql.NVarChar(30), examData.specialty);
    insReq.input('ExaminationType', sql.NVarChar(200), examData.examinationType);
    insReq.input('Modality', sql.NVarChar(40), examData.modality);
    insReq.input('BodyPartOrSpecimen', sql.NVarChar(200), examData.bodyPartOrSpecimen);
    insReq.input('ExaminationDate', sql.DateTime2, examData.examinationDate ? new Date(examData.examinationDate) : new Date());
    insReq.input('ReferringDoctor', sql.NVarChar(200), examData.referringDoctor);
    insReq.input('ClinicalIndication', sql.NVarChar(sql.MAX), examData.clinicalIndication);
    insReq.input('AssignedSpecialistId', sql.Int, params.userId);

    const ins = await insReq.query(`
      INSERT INTO dbo.Examinations (ExamCode, PatientId, Specialty, ExaminationType, Modality, BodyPartOrSpecimen, ExaminationDate, ReferringDoctor, ClinicalIndication, Status, AssignedSpecialistId)
      OUTPUT INSERTED.*
      VALUES (@ExamCode, @PatientId, @Specialty, @ExaminationType, @Modality, @BodyPartOrSpecimen, @ExaminationDate, @ReferringDoctor, @ClinicalIndication, 'InProgress', @AssignedSpecialistId)
    `);
    const exam = ins.recordset[0];

    const sReq = new sql.Request(tx);
    sReq.input('Id', sql.Int, params.session.Id);
    sReq.input('ExaminationId', sql.Int, exam.Id);
    sReq.input('DraftExamJson', sql.NVarChar(sql.MAX), JSON.stringify(examData));
    await sReq.query(`
      UPDATE dbo.VoiceSessions
      SET ExaminationId = @ExaminationId, CurrentStage = 'DICTATING_FINDINGS', DraftExamJson = @DraftExamJson, UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @Id
    `);

    await recordAuditLog({
      tx,
      userId: params.userId,
      action: 'EXAMINATION_STARTED_VOICE',
      entityType: 'Examination',
      entityId: exam.Id,
      details: { examCode, patientId: params.session.PatientId, modality: examData.modality },
      ipAddress: params.ipAddress,
    });

    return exam;
  });
}

async function generateAndPersistPendingReport(params: {
  session: SessionRow;
  userId: number;
  correctedTranscriptOverride?: string;
  ipAddress?: string;
}) {
  if (!params.session.PatientId) {
    throw new Error('PATIENT_REQUIRED_BEFORE_REPORT');
  }

  let currentSession = params.session;
  if (!currentSession.ExaminationId) {
    const exam = await startExamAndDictation({
      session: currentSession,
      userId: params.userId,
      ipAddress: params.ipAddress,
    });
    currentSession = { ...currentSession, ExaminationId: exam.Id };
  }

  const pReq = await createRequest();
  pReq.input('Id', sql.Int, currentSession.PatientId);
  const pRes = await pReq.query('SELECT * FROM dbo.Patients WHERE Id = @Id');
  const patient = pRes.recordset[0];

  const eReq = await createRequest();
  eReq.input('Id', sql.Int, currentSession.ExaminationId);
  const eRes = await eReq.query('SELECT * FROM dbo.Examinations WHERE Id = @Id');
  const exam = eRes.recordset[0];

  const tReq = await createRequest();
  tReq.input('VoiceSessionId', sql.Int, currentSession.Id);
  const tRes = await tReq.query(`
    SELECT TOP 1 * FROM dbo.Transcripts
    WHERE VoiceSessionId = @VoiceSessionId
    ORDER BY Id DESC
  `);
  const transcriptRow = tRes.recordset[0];

  const correctedTranscript = (
    params.correctedTranscriptOverride ??
    transcriptRow?.CorrectedTranscript ??
    ''
  ).trim();

  const patientUnknownFields = safeParseJson<string[]>(patient?.UnknownFieldsJson, []);

  const generated = await generateStructuredClinicalReport({
    specialty: exam.Specialty,
    examinationType: exam.ExaminationType,
    modality: exam.Modality,
    bodyPartOrSpecimen: exam.BodyPartOrSpecimen,
    clinicalIndication: exam.ClinicalIndication,
    patientUnknownFields,
    correctedTranscript,
  });

  // Always save as PendingReview (NEVER auto-approve on voice command!)
  return withTransaction(async (tx) => {
    const defTmpl = await new sql.Request(tx).query<{ Id: number }>(
      'SELECT TOP 1 Id FROM dbo.PDFTemplates ORDER BY IsDefault DESC, Id ASC',
    );
    const defaultTemplateId = defTmpl.recordset[0]?.Id ?? null;

    const existingRptReq = new sql.Request(tx);
    existingRptReq.input('ExaminationId', sql.Int, exam.Id);
    const existingRpt = await existingRptReq.query<{ Id: number; CurrentVersion: number; ReportCode: string }>(
      'SELECT TOP 1 Id, CurrentVersion, ReportCode FROM dbo.Reports WHERE ExaminationId = @ExaminationId ORDER BY Id DESC',
    );

    let reportRecord: Record<string, unknown>;

    if (existingRpt.recordset.length > 0) {
      const rpt = existingRpt.recordset[0];
      const nextVer = rpt.CurrentVersion + 1;
      const updReq = new sql.Request(tx);
      updReq.input('Id', sql.Int, rpt.Id);
      updReq.input('TranscriptId', sql.Int, transcriptRow?.Id ?? null);
      updReq.input('Status', sql.NVarChar(30), 'PendingReview');
      updReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.structuredContent));
      updReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.warnings));
      updReq.input('CurrentVersion', sql.Int, nextVer);
      const upd = await updReq.query(`
        UPDATE dbo.Reports
        SET TranscriptId = COALESCE(@TranscriptId, TranscriptId),
            Status = @Status,
            StructuredContentJson = @StructuredContentJson,
            ValidationWarningsJson = @ValidationWarningsJson,
            CurrentVersion = @CurrentVersion,
            ApprovedByUserId = NULL,
            ApprovedAt = NULL,
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE Id = @Id
      `);
      reportRecord = upd.recordset[0];

      const vReq = new sql.Request(tx);
      vReq.input('ReportId', sql.Int, rpt.Id);
      vReq.input('VersionNumber', sql.Int, nextVer);
      vReq.input('StatusAtVersion', sql.NVarChar(30), 'PendingReview');
      vReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.structuredContent));
      vReq.input('CorrectedTranscript', sql.NVarChar(sql.MAX), correctedTranscript);
      vReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.warnings));
      vReq.input('ChangeNote', sql.NVarChar(500), 'Regenerated via Save Report command');
      vReq.input('CreatedByUserId', sql.Int, params.userId);
      await vReq.query(`
        INSERT INTO dbo.ReportVersions (ReportId, VersionNumber, StatusAtVersion, StructuredContentJson, CorrectedTranscript, ValidationWarningsJson, ChangeNote, CreatedByUserId)
        VALUES (@ReportId, @VersionNumber, @StatusAtVersion, @StructuredContentJson, @CorrectedTranscript, @ValidationWarningsJson, @ChangeNote, @CreatedByUserId)
      `);
    } else {
      const reportCode = await generateNextCode(tx, 'Reports', 'RPT');
      const insReq = new sql.Request(tx);
      insReq.input('ReportCode', sql.NVarChar(40), reportCode);
      insReq.input('PatientId', sql.Int, patient.Id);
      insReq.input('ExaminationId', sql.Int, exam.Id);
      insReq.input('TranscriptId', sql.Int, transcriptRow?.Id ?? null);
      insReq.input('PDFTemplateId', sql.Int, defaultTemplateId);
      insReq.input('Specialty', sql.NVarChar(30), exam.Specialty);
      insReq.input('Status', sql.NVarChar(30), 'PendingReview');
      insReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.structuredContent));
      insReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.warnings));
      insReq.input('CreatedByUserId', sql.Int, params.userId);

      const ins = await insReq.query(`
        INSERT INTO dbo.Reports (ReportCode, PatientId, ExaminationId, TranscriptId, PDFTemplateId, Specialty, Status, StructuredContentJson, ValidationWarningsJson, CurrentVersion, CreatedByUserId)
        OUTPUT INSERTED.*
        VALUES (@ReportCode, @PatientId, @ExaminationId, @TranscriptId, @PDFTemplateId, @Specialty, @Status, @StructuredContentJson, @ValidationWarningsJson, 1, @CreatedByUserId)
      `);
      reportRecord = ins.recordset[0];

      const vReq = new sql.Request(tx);
      vReq.input('ReportId', sql.Int, reportRecord.Id as number);
      vReq.input('VersionNumber', sql.Int, 1);
      vReq.input('StatusAtVersion', sql.NVarChar(30), 'PendingReview');
      vReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.structuredContent));
      vReq.input('CorrectedTranscript', sql.NVarChar(sql.MAX), correctedTranscript);
      vReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(generated.warnings));
      vReq.input('ChangeNote', sql.NVarChar(500), 'Generated from voice dictation awaiting specialist review');
      vReq.input('CreatedByUserId', sql.Int, params.userId);
      await vReq.query(`
        INSERT INTO dbo.ReportVersions (ReportId, VersionNumber, StatusAtVersion, StructuredContentJson, CorrectedTranscript, ValidationWarningsJson, ChangeNote, CreatedByUserId)
        VALUES (@ReportId, @VersionNumber, @StatusAtVersion, @StructuredContentJson, @CorrectedTranscript, @ValidationWarningsJson, @ChangeNote, @CreatedByUserId)
      `);
    }

    const sReq = new sql.Request(tx);
    sReq.input('Id', sql.Int, currentSession.Id);
    await sReq.query(`
      UPDATE dbo.VoiceSessions
      SET CurrentStage = 'REPORT_REVIEW', UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @Id
    `);

    await recordAuditLog({
      tx,
      userId: params.userId,
      action: 'REPORT_GENERATED_PENDING_REVIEW',
      entityType: 'Report',
      entityId: reportRecord.Id as number,
      details: {
        reportCode: reportRecord.ReportCode,
        modelUsed: generated.modelUsed,
        isDemo: generated.isDemo,
        warningCount: generated.warnings.length,
      },
      ipAddress: params.ipAddress,
    });

    return {
      report: reportRecord,
      warnings: generated.warnings,
      modelUsed: generated.modelUsed,
      isDemo: generated.isDemo,
    };
  });
}

router.get('/session', requireAuth, async (req, res) => {
  try {
    const session = await getOrCreateActiveSession(req.user!.id);
    const bundle = await loadSessionBundle(session);
    res.json(bundle);
  } catch (err) {
    console.error('Get voice session error:', err);
    res.status(500).json({ error: 'Failed to load active voice session.' });
  }
});

router.post('/session/new-patient', requireAuth, async (req, res) => {
  try {
    const session = await resetSessionForNewPatient(req.user!.id, req.ip);
    const bundle = await loadSessionBundle(session);
    res.json(bundle);
  } catch (err) {
    console.error('New patient reset error:', err);
    res.status(500).json({ error: 'Failed to reset session for new patient.' });
  }
});

router.patch('/session', requireAuth, async (req, res) => {
  const schema = z.object({
    draftPatient: z.record(z.unknown()).optional(),
    draftExam: z.record(z.unknown()).optional(),
    correctedTranscript: z.string().optional(),
    activeField: z.string().nullable().optional(),
    currentStage: z.string().optional(),
    status: z.enum(['Active', 'Paused']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session patch payload' });
    return;
  }

  try {
    const session = await getOrCreateActiveSession(req.user!.id);
    const updReq = await createRequest();
    updReq.input('Id', sql.Int, session.Id);
    updReq.input(
      'DraftPatientJson',
      sql.NVarChar(sql.MAX),
      parsed.data.draftPatient ? JSON.stringify(parsed.data.draftPatient) : session.DraftPatientJson,
    );
    updReq.input(
      'DraftExamJson',
      sql.NVarChar(sql.MAX),
      parsed.data.draftExam ? JSON.stringify(parsed.data.draftExam) : session.DraftExamJson,
    );
    updReq.input(
      'ActiveField',
      sql.NVarChar(60),
      parsed.data.activeField !== undefined ? parsed.data.activeField : session.ActiveField,
    );
    updReq.input(
      'CurrentStage',
      sql.NVarChar(40),
      parsed.data.currentStage || session.CurrentStage,
    );
    updReq.input('Status', sql.NVarChar(20), parsed.data.status || session.Status);

    await updReq.query(`
      UPDATE dbo.VoiceSessions
      SET DraftPatientJson = @DraftPatientJson,
          DraftExamJson = @DraftExamJson,
          ActiveField = @ActiveField,
          CurrentStage = @CurrentStage,
          Status = @Status,
          UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @Id
    `);

    if (parsed.data.correctedTranscript !== undefined) {
      const tReq = await createRequest();
      tReq.input('VoiceSessionId', sql.Int, session.Id);
      const tRes = await tReq.query<{ Id: number }>(
        'SELECT TOP 1 Id FROM dbo.Transcripts WHERE VoiceSessionId = @VoiceSessionId ORDER BY Id DESC',
      );
      if (tRes.recordset.length > 0) {
        const uT = await createRequest();
        uT.input('Id', sql.Int, tRes.recordset[0].Id);
        uT.input('CorrectedTranscript', sql.NVarChar(sql.MAX), parsed.data.correctedTranscript);
        await uT.query(`
          UPDATE dbo.Transcripts
          SET CorrectedTranscript = @CorrectedTranscript, UpdatedAt = SYSUTCDATETIME()
          WHERE Id = @Id
        `);
      } else {
        await upsertSessionTranscript({
          sessionId: session.Id,
          recordingId: null,
          examinationId: session.ExaminationId,
          appendOriginal: '',
          appendCorrected: parsed.data.correctedTranscript,
          commands: [],
          modelUsed: 'manual-edit',
          isDemo: env.isDemoMode,
          userId: req.user!.id,
        });
      }
    }

    const updated = await getOrCreateActiveSession(req.user!.id);
    res.json(await loadSessionBundle(updated));
  } catch (err) {
    console.error('Patch voice session error:', err);
    res.status(500).json({ error: 'Failed to update voice session.' });
  }
});

router.post('/chunk', requireAuth, audioUpload.single('audio'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Audio chunk file is required.' });
    return;
  }

  const phase = (['registration', 'dictation', 'command'].includes(String(req.body.phase))
    ? String(req.body.phase)
    : 'dictation') as 'registration' | 'dictation' | 'command';
  const chunkIndex = Number(req.body.chunkIndex || 0);
  const demoUtterance = req.body.demoUtterance ? String(req.body.demoUtterance) : undefined;
  const simulateFailure = req.body.simulateFailure === 'true';

  try {
    let session = await getOrCreateActiveSession(req.user!.id);
    const audioDir = path.join(env.uploadsDir, 'audio');
    await fs.mkdir(audioDir, { recursive: true });
    const ext = req.file.mimetype.includes('wav')
      ? 'wav'
      : req.file.mimetype.includes('mp3') || req.file.mimetype.includes('mpeg')
        ? 'mp3'
        : req.file.mimetype.includes('ogg')
          ? 'ogg'
          : 'webm';
    const fileName = `session_${session.Id}_chunk_${Date.now()}_${chunkIndex}.${ext}`;
    const absPath = path.join(audioDir, fileName);
    await fs.writeFile(absPath, req.file.buffer);
    const relPath = `audio/${fileName}`;

    // Insert Recording row first so original audio is always preserved
    const recReq = await createRequest();
    recReq.input('VoiceSessionId', sql.Int, session.Id);
    recReq.input('PatientId', sql.Int, session.PatientId);
    recReq.input('ExaminationId', sql.Int, session.ExaminationId);
    recReq.input('ChunkIndex', sql.Int, chunkIndex);
    recReq.input('Phase', sql.NVarChar(30), phase);
    recReq.input('FilePath', sql.NVarChar(500), relPath);
    recReq.input('MimeType', sql.NVarChar(100), req.file.mimetype || 'audio/webm');
    recReq.input('FileSizeBytes', sql.BigInt, req.file.size);
    recReq.input('TranscriptionStatus', sql.NVarChar(30), 'Pending');

    const recIns = await recReq.query<{ Id: number }>(`
      INSERT INTO dbo.Recordings (VoiceSessionId, PatientId, ExaminationId, ChunkIndex, Phase, FilePath, MimeType, FileSizeBytes, TranscriptionStatus)
      OUTPUT INSERTED.Id
      VALUES (@VoiceSessionId, @PatientId, @ExaminationId, @ChunkIndex, @Phase, @FilePath, @MimeType, @FileSizeBytes, @TranscriptionStatus)
    `);
    const recordingId = recIns.recordset[0].Id;

    if (simulateFailure) {
      const fReq = await createRequest();
      fReq.input('Id', sql.Int, recordingId);
      fReq.input('ErrorMessage', sql.NVarChar(sql.MAX), 'Simulated transcription service interruption. Original audio preserved.');
      await fReq.query(`
        UPDATE dbo.Recordings
        SET TranscriptionStatus = 'Failed', ErrorMessage = @ErrorMessage
        WHERE Id = @Id
      `);
      res.status(502).json({
        error: 'Transcription failed; original audio has been preserved. You can retry or enter text manually.',
        recordingId,
      });
      return;
    }

    let txResult;
    try {
      txResult = await transcribeAudioChunk({
        buffer: req.file.buffer,
        mimeType: req.file.mimetype || 'audio/webm',
        phase,
        demoUtterance,
      });
    } catch (txErr) {
      const msg = txErr instanceof Error ? txErr.message : 'Gemini transcription error';
      const fReq = await createRequest();
      fReq.input('Id', sql.Int, recordingId);
      fReq.input('ErrorMessage', sql.NVarChar(sql.MAX), msg);
      await fReq.query(`
        UPDATE dbo.Recordings
        SET TranscriptionStatus = 'Failed', ErrorMessage = @ErrorMessage
        WHERE Id = @Id
      `);
      res.status(502).json({
        error: `Audio transcription failed: ${msg}. Original audio saved (recording #${recordingId}).`,
        recordingId,
      });
      return;
    }

    const uRec = await createRequest();
    uRec.input('Id', sql.Int, recordingId);
    uRec.input('Status', sql.NVarChar(30), txResult.isDemo ? 'Demo' : 'Completed');
    await uRec.query('UPDATE dbo.Recordings SET TranscriptionStatus = @Status WHERE Id = @Id');

    console.log(
      `[VoiceChunk] session=${session.Id} recording=${recordingId} chunk=${chunkIndex} mime=${req.file.mimetype} bytes=${req.file.size} model=${txResult.modelUsed} text=${JSON.stringify(txResult.transcript)}`,
    );

    if (!txResult.transcript) {
      const bundle = await loadSessionBundle(session);
      res.json({
        ...bundle,
        chunkTranscript: '',
        modelUsed: txResult.modelUsed,
        chunkBytes: req.file.size,
      });
      return;
    }

    // Now process transcript through command parser / state machine
    const state = buildVoiceStateFromRow(session, null, null, '');
    const parsed = parseVoiceUtterance(state, txResult.transcript);

    if (parsed.actionRequested === 'NEW_PATIENT_RESET') {
      session = await resetSessionForNewPatient(req.user!.id, req.ip);
      const bundle = await loadSessionBundle(session);
      res.json({
        ...bundle,
        chunkTranscript: txResult.transcript,
        actionExecuted: 'NEW_PATIENT_RESET',
      });
      return;
    }

    await persistVoiceState(session.Id, parsed.nextState);
    await upsertSessionTranscript({
      sessionId: session.Id,
      recordingId,
      examinationId: session.ExaminationId,
      appendOriginal: txResult.transcript,
      appendCorrected:
        parsed.nextState.stage === 'DICTATING_FINDINGS' || parsed.dictationAppended
          ? parsed.dictationAppended || txResult.transcript
          : '',
      commands: parsed.events,
      modelUsed: txResult.modelUsed,
      isDemo: txResult.isDemo,
      userId: req.user!.id,
    });

    let actionResult: Record<string, unknown> = {};
    let duplicateConflict: unknown[] | null = null;

    if (parsed.actionRequested === 'SAVE_PATIENT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const saved = await savePatientFromSession({
        session: reloaded,
        userId: req.user!.id,
        forceCreate: false,
        ipAddress: req.ip,
      });
      if (saved.duplicateFound) {
        duplicateConflict = saved.duplicates;
      } else {
        actionResult = { savedPatient: saved.patient };
      }
    } else if (parsed.actionRequested === 'START_REPORT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const exam = await startExamAndDictation({
        session: reloaded,
        userId: req.user!.id,
        ipAddress: req.ip,
      });
      actionResult = { startedExamination: exam };
    } else if (parsed.actionRequested === 'SAVE_REPORT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const rptRes = await generateAndPersistPendingReport({
        session: reloaded,
        userId: req.user!.id,
        ipAddress: req.ip,
      });
      actionResult = { generatedReport: rptRes.report, warnings: rptRes.warnings };
    }

    const finalSession = await getOrCreateActiveSession(req.user!.id);
    const bundle = await loadSessionBundle(finalSession);
    res.json({
      ...bundle,
      chunkTranscript: txResult.transcript,
      modelUsed: txResult.modelUsed,
      chunkBytes: req.file.size,
      parsedEvents: parsed.events,
      readBackSummary: parsed.readBackSummary,
      validationError: parsed.validationError,
      duplicateConflict,
      ...actionResult,
    });
  } catch (err) {
    console.error('Voice chunk error:', err);
    res.status(500).json({ error: 'Failed to process voice chunk.' });
  }
});

router.post('/command', requireAuth, async (req, res) => {
  const schema = z.object({
    utterance: z.string().trim().min(1),
    forceCreateDuplicate: z.boolean().optional().default(false),
  });
  const parsedBody = schema.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: 'Utterance text is required.' });
    return;
  }

  try {
    let session = await getOrCreateActiveSession(req.user!.id);
    const state = buildVoiceStateFromRow(session, null, null, '');
    const parsed = parseVoiceUtterance(state, parsedBody.data.utterance);

    if (parsed.actionRequested === 'NEW_PATIENT_RESET') {
      session = await resetSessionForNewPatient(req.user!.id, req.ip);
      const bundle = await loadSessionBundle(session);
      res.json({
        ...bundle,
        parsedEvents: parsed.events,
        actionExecuted: 'NEW_PATIENT_RESET',
      });
      return;
    }

    await persistVoiceState(session.Id, parsed.nextState);
    await upsertSessionTranscript({
      sessionId: session.Id,
      recordingId: null,
      examinationId: session.ExaminationId,
      appendOriginal: parsedBody.data.utterance,
      appendCorrected: parsed.dictationAppended,
      commands: parsed.events,
      modelUsed: env.isDemoMode ? 'demo-voice-command' : 'voice-command',
      isDemo: env.isDemoMode,
      userId: req.user!.id,
    });

    let duplicateConflict: unknown[] | null = null;
    let actionResult: Record<string, unknown> = {};

    if (parsed.actionRequested === 'SAVE_PATIENT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const saved = await savePatientFromSession({
        session: reloaded,
        userId: req.user!.id,
        forceCreate: parsedBody.data.forceCreateDuplicate,
        ipAddress: req.ip,
      });
      if (saved.duplicateFound) {
        duplicateConflict = saved.duplicates;
      } else {
        actionResult = { savedPatient: saved.patient };
      }
    } else if (parsed.actionRequested === 'START_REPORT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const exam = await startExamAndDictation({
        session: reloaded,
        userId: req.user!.id,
        ipAddress: req.ip,
      });
      actionResult = { startedExamination: exam };
    } else if (parsed.actionRequested === 'SAVE_REPORT') {
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      const rptRes = await generateAndPersistPendingReport({
        session: reloaded,
        userId: req.user!.id,
        ipAddress: req.ip,
      });
      actionResult = { generatedReport: rptRes.report, warnings: rptRes.warnings };
    }

    const finalSession = await getOrCreateActiveSession(req.user!.id);
    const bundle = await loadSessionBundle(finalSession);
    res.json({
      ...bundle,
      parsedEvents: parsed.events,
      readBackSummary: parsed.readBackSummary,
      validationError: parsed.validationError,
      duplicateConflict,
      ...actionResult,
    });
  } catch (err) {
    console.error('Voice command error:', err);
    res.status(500).json({ error: 'Failed to process voice command.' });
  }
});

router.post('/save-patient', requireAuth, async (req, res) => {
  const forceCreate = Boolean(req.body?.forceCreate);
  const confirmOnly = Boolean(req.body?.requestConfirmation);

  try {
    const session = await getOrCreateActiveSession(req.user!.id);
    const draft = safeParseJson<DraftPatient>(session.DraftPatientJson, createEmptyDraftPatient());
    if (!draft.fullName || draft.fullName.trim().length < 2) {
      res.status(400).json({ error: 'Patient Name is required before saving.' });
      return;
    }

    if (confirmOnly && session.CurrentStage !== 'AWAITING_PATIENT_CONFIRMATION') {
      const reqUpd = await createRequest();
      reqUpd.input('Id', sql.Int, session.Id);
      await reqUpd.query(
        "UPDATE dbo.VoiceSessions SET CurrentStage = 'AWAITING_PATIENT_CONFIRMATION', UpdatedAt = SYSUTCDATETIME() WHERE Id = @Id",
      );
      const reloaded = await getOrCreateActiveSession(req.user!.id);
      res.json({
        ...(await loadSessionBundle(reloaded)),
        readBackSummary: buildReadBackSummary(draft),
      });
      return;
    }

    const result = await savePatientFromSession({
      session,
      userId: req.user!.id,
      forceCreate,
      ipAddress: req.ip,
    });

    if (result.duplicateFound) {
      res.status(409).json({
        error: 'Duplicate patient detected. Confirm whether to link existing patient or create a new record.',
        duplicates: result.duplicates,
      });
      return;
    }

    const finalSession = await getOrCreateActiveSession(req.user!.id);
    res.json(await loadSessionBundle(finalSession));
  } catch (err) {
    console.error('Save voice patient error:', err);
    res.status(500).json({ error: 'Failed to save patient.' });
  }
});

router.post('/link-existing-patient', requireAuth, async (req, res) => {
  const patientId = Number(req.body?.patientId);
  if (!Number.isInteger(patientId)) {
    res.status(400).json({ error: 'Valid patientId is required.' });
    return;
  }

  try {
    const pReq = await createRequest();
    pReq.input('Id', sql.Int, patientId);
    const pRes = await pReq.query('SELECT * FROM dbo.Patients WHERE Id = @Id');
    if (pRes.recordset.length === 0) {
      res.status(404).json({ error: 'Patient not found.' });
      return;
    }
    const p = pRes.recordset[0];
    const draftPatient: DraftPatient = {
      fullName: p.FullName,
      ageYears: p.AgeYears,
      dateOfBirth: p.DateOfBirth ? new Date(p.DateOfBirth).toISOString().slice(0, 10) : null,
      sex: p.Sex,
      phone: p.Phone,
      address: p.Address,
      referringDoctor: p.ReferringDoctor,
      clinicalHistory: p.ClinicalHistory,
      unknownFields: safeParseJson(p.UnknownFieldsJson, []),
    };

    const session = await getOrCreateActiveSession(req.user!.id);
    const sReq = await createRequest();
    sReq.input('Id', sql.Int, session.Id);
    sReq.input('PatientId', sql.Int, patientId);
    sReq.input('DraftPatientJson', sql.NVarChar(sql.MAX), JSON.stringify(draftPatient));
    await sReq.query(`
      UPDATE dbo.VoiceSessions
      SET PatientId = @PatientId,
          CurrentStage = 'EXAMINATION_SETUP',
          DraftPatientJson = @DraftPatientJson,
          UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @Id
    `);

    const reloaded = await getOrCreateActiveSession(req.user!.id);
    res.json(await loadSessionBundle(reloaded));
  } catch (err) {
    console.error('Link existing patient error:', err);
    res.status(500).json({ error: 'Failed to link existing patient.' });
  }
});

router.post('/start-report', requireAuth, async (req, res) => {
  try {
    const session = await getOrCreateActiveSession(req.user!.id);
    await startExamAndDictation({
      session,
      userId: req.user!.id,
      overrideExam: req.body?.exam,
      ipAddress: req.ip,
    });
    const finalSession = await getOrCreateActiveSession(req.user!.id);
    res.json(await loadSessionBundle(finalSession));
  } catch (err) {
    if ((err as Error).message === 'PATIENT_REQUIRED_BEFORE_REPORT') {
      res.status(400).json({ error: 'Patient registration must be saved before starting a report.' });
      return;
    }
    console.error('Start report error:', err);
    res.status(500).json({ error: 'Failed to start examination & report.' });
  }
});

router.post('/save-report', requireAuth, async (req, res) => {
  try {
    const session = await getOrCreateActiveSession(req.user!.id);
    const result = await generateAndPersistPendingReport({
      session,
      userId: req.user!.id,
      correctedTranscriptOverride: req.body?.correctedTranscript,
      ipAddress: req.ip,
    });
    const finalSession = await getOrCreateActiveSession(req.user!.id);
    res.json({
      ...(await loadSessionBundle(finalSession)),
      generatedReport: result.report,
      warnings: result.warnings,
      modelUsed: result.modelUsed,
    });
  } catch (err) {
    if ((err as Error).message === 'PATIENT_REQUIRED_BEFORE_REPORT') {
      res.status(400).json({ error: 'Register and save a patient before generating a report.' });
      return;
    }
    console.error('Save report error:', err);
    res.status(500).json({ error: 'Failed to generate and save report.' });
  }
});

export default router;
