import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';

process.env.DEMO_MODE = 'true';

const { createApp } = await import('../src/index.js');
const { closePool, getPool } = await import('../src/db/pool.js');
const { runSeed } = await import('../src/db/seed.js');

let server: http.Server;
let baseUrl: string;
let cookieHeader = '';

async function reqJson<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const isForm = options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...(isForm ? {} : { 'Content-Type': 'application/json' }),
    ...((options.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    cookieHeader = setCookie.split(';')[0];
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json')
    ? ((await res.json()) as T)
    : ((await res.arrayBuffer()) as unknown as T);
  return { status: res.status, data, headers: res.headers };
}

test('End-to-End Clinical Workflow: Login -> Voice Reg -> SQL NULL -> Duplicate Block -> Chunks -> Report -> Approval -> PDF -> Reset', async () => {
  await getPool();
  await runSeed();

  const app = createApp();
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Login
    const loginRes = await reqJson<{ user: { role: string } }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'radiologist@aarogyadiagnostics.in',
        password: 'Password123!',
      }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.role, 'Radiologist');

    // 2. New Patient reset
    const newPatRes = await reqJson('/api/voice/session/new-patient', { method: 'POST' });
    assert.equal(newPatRes.status, 200);

    // 3. Voice registration + Don't Know -> SQL NULL + Change Patient Age
    const uniqueName = `E2E Test Patient ${Date.now()}`;
    await reqJson('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: `Patient Name: ${uniqueName}` }),
    });
    await reqJson('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'age is 45 years' }),
    });
    await reqJson('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: "Don't Know" }), // Sets dateOfBirth to SQL NULL
    });
    await reqJson('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'Patient Sex: Male' }),
    });
    await reqJson('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'Change Patient Age to 46' }),
    });

    // 4. Save Patient -> first triggers read-back confirmation
    const confirmRes = await reqJson<{ session: { currentStage: string }; readBackSummary: string }>(
      '/api/voice/command',
      {
        method: 'POST',
        body: JSON.stringify({ utterance: 'Save Patient' }),
      },
    );
    assert.equal(confirmRes.data.session.currentStage, 'AWAITING_PATIENT_CONFIRMATION');
    assert.ok(confirmRes.data.readBackSummary.includes('Unknown (NULL)'));

    // Confirm & Save Patient to SQL Server
    const savedRes = await reqJson<{
      patient: { Id: number; PatientCode: string; AgeYears: number; DateOfBirth: null; UnknownFieldsJson: string };
    }>('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'Confirm' }),
    });
    assert.ok(savedRes.data.patient.Id > 0);
    assert.equal(savedRes.data.patient.AgeYears, 46);
    assert.equal(savedRes.data.patient.DateOfBirth, null);
    assert.ok(savedRes.data.patient.UnknownFieldsJson.includes('dateOfBirth'));

    const firstPatientId = savedRes.data.patient.Id;

    // 5. Duplicate patient check (never create duplicates silently)
    const dupRes = await reqJson<{ error: string; duplicates: unknown[] }>('/api/patients', {
      method: 'POST',
      body: JSON.stringify({
        fullName: uniqueName,
        ageYears: 46,
        sex: 'Male',
      }),
    });
    assert.equal(dupRes.status, 409);
    assert.ok(dupRes.data.duplicates.length >= 1);

    // 6. Start Report
    const startRes = await reqJson<{
      session: { currentStage: string };
      examination: { Id: number; PatientId: number; Modality: string };
    }>('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'Start Report CT Thorax' }),
    });
    assert.equal(startRes.data.session.currentStage, 'DICTATING_FINDINGS');
    assert.equal(startRes.data.examination.PatientId, firstPatientId);

    // 7. Audio chunk upload + interrupted/failed transcription check
    const failForm = new FormData();
    failForm.append('audio', new Blob([Buffer.from('fake-webm-audio-bytes-12345')], { type: 'audio/webm' }), 'fail.webm');
    failForm.append('phase', 'dictation');
    failForm.append('chunkIndex', '0');
    failForm.append('simulateFailure', 'true');
    const failRes = await reqJson<{ error: string; recordingId: number }>('/api/voice/chunk', {
      method: 'POST',
      body: failForm,
    });
    assert.equal(failRes.status, 502);
    assert.ok(failRes.data.recordingId > 0);

    // Normal audio chunk upload
    const okForm = new FormData();
    okForm.append('audio', new Blob([Buffer.from('fake-webm-audio-bytes-99999')], { type: 'audio/webm' }), 'chunk1.webm');
    okForm.append('phase', 'dictation');
    okForm.append('chunkIndex', '1');
    okForm.append('demoUtterance', 'Both lung fields are clear. No pleural effusion. Impression: Normal CT thorax.');
    const chunkRes = await reqJson<{ transcript: { OriginalTranscript: string; CorrectedTranscript: string } }>(
      '/api/voice/chunk',
      { method: 'POST', body: okForm },
    );
    assert.equal(chunkRes.status, 200);
    assert.ok(chunkRes.data.transcript.CorrectedTranscript.includes('Normal CT thorax'));

    // 8. Save Report -> must generate PendingReview (NEVER auto-approved!)
    const genRes = await reqJson<{
      report: { Id: number; Status: string; CurrentVersion: number };
      warnings: unknown[];
    }>('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'Save Report' }),
    });
    assert.equal(genRes.status, 200);
    assert.equal(genRes.data.report.Status, 'PendingReview');
    const reportId = genRes.data.report.Id;

    // 9. Explicit Specialist Approval
    const appRes = await reqJson<{ report: { Status: string; CurrentVersion: number } }>(
      `/api/reports/${reportId}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ confirmedBySpecialist: true, changeNote: 'E2E verified approval' }),
      },
    );
    assert.equal(appRes.status, 200);
    assert.equal(appRes.data.report.Status, 'Approved');
    assert.equal(appRes.data.report.CurrentVersion, 2);

    // 10. Server-side A4 PDF Export
    const pdfRes = await reqJson<ArrayBuffer>(`/api/reports/${reportId}/pdf?download=1`);
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfHeader = Buffer.from(pdfRes.data).subarray(0, 5).toString('utf8');
    assert.equal(pdfHeader, '%PDF-');

    // 11. New Patient reset isolates previous patient data completely
    const resetRes = await reqJson<{
      patient: null;
      examination: null;
      report: null;
      session: { currentStage: string; draftPatient: { fullName: null } };
    }>('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ utterance: 'New Patient' }),
    });
    assert.equal(resetRes.data.patient, null);
    assert.equal(resetRes.data.examination, null);
    assert.equal(resetRes.data.report, null);
    assert.equal(resetRes.data.session.currentStage, 'PATIENT_REGISTRATION');
    assert.equal(resetRes.data.session.draftPatient.fullName, null);
  } finally {
    server.close();
    await closePool();
  }
});
