import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  FileText,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import {
  ClinicalWarning,
  CommandEvent,
  DraftExam,
  DraftPatient,
  PatientFieldKey,
  PDFTemplate,
  WorkflowStage,
} from '@/types';
import { Badge, Button, Card, ModalDialog } from '@/components/ui';

interface SessionBundle {
  session: {
    id: number;
    sessionToken: string;
    patientId: number | null;
    examinationId: number | null;
    currentStage: WorkflowStage;
    activeField: PatientFieldKey | null;
    status: string;
    draftPatient: DraftPatient;
    draftExam: DraftExam;
    commandHistory: CommandEvent[];
  };
  patient: Record<string, unknown> | null;
  examination: Record<string, unknown> | null;
  transcript: {
    Id: number;
    OriginalTranscript: string;
    CorrectedTranscript: string;
    ModelUsed: string;
    IsDemo: boolean;
  } | null;
  recordings: Array<{
    Id: number;
    ChunkIndex: number;
    Phase: string;
    MimeType: string;
    FileSizeBytes: number;
    TranscriptionStatus: string;
    ErrorMessage: string | null;
  }>;
  report: {
    Id: number;
    ReportCode: string;
    Specialty: 'Radiology' | 'Pathology';
    Status: 'Draft' | 'PendingReview' | 'Approved';
    StructuredContentJson: string;
    ValidationWarningsJson: string;
    CurrentVersion: number;
    ApprovedAt: string | null;
  } | null;
  isDemoMode: boolean;
  readBackSummary?: string;
  validationError?: string;
  duplicateConflict?: Array<Record<string, unknown>> | null;
  chunkTranscript?: string;
  modelUsed?: string;
  chunkBytes?: number;
}

function encodeWav16kMono(samples: Float32Array, sourceRate: number): Blob {
  const targetRate = 16000;
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const buffer = new ArrayBuffer(44 + outLength * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + outLength * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, outLength * 2, true);

  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = Math.min(samples.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, samples[srcIdx]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

const STAGE_ORDER: Array<{ key: WorkflowStage; label: string }> = [
  { key: 'PATIENT_REGISTRATION', label: '1. Registration' },
  { key: 'AWAITING_PATIENT_CONFIRMATION', label: '2. Confirm Patient' },
  { key: 'EXAMINATION_SETUP', label: '3. Exam Setup' },
  { key: 'DICTATING_FINDINGS', label: '4. Dictate Findings' },
  { key: 'REPORT_REVIEW', label: '5. Validate & Review' },
  { key: 'APPROVED', label: '6. Approved' },
];

const RADIOLOGY_MODALITIES = ['CT', 'MRI', 'X-ray', 'Ultrasound'] as const;
const PATHOLOGY_MODALITIES = ['Histopathology', 'Cytology', 'Biopsy'] as const;

const PATIENT_FIELDS: Array<{ key: PatientFieldKey; label: string; type?: string }> = [
  { key: 'fullName', label: 'Patient Name *' },
  { key: 'ageYears', label: 'Age (Years)', type: 'number' },
  { key: 'dateOfBirth', label: 'Date of Birth', type: 'date' },
  { key: 'sex', label: 'Sex' },
  { key: 'phone', label: 'Phone' },
  { key: 'address', label: 'Address' },
  { key: 'referringDoctor', label: 'Referring Doctor' },
  { key: 'clinicalHistory', label: 'Clinical History' },
];

export function VoiceWorkspacePage() {
  const [bundle, setBundle] = useState<SessionBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  // Audio recording state (standalone 16kHz WAV chunks -> Gemini 3.5 Transcribe)
  const [recState, setRecState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [uploadingChunk, setUploadingChunk] = useState(false);
  const [micAvailable, setMicAvailable] = useState(true);
  const [micLevel, setMicLevel] = useState(0);
  const [chunkTelemetry, setChunkTelemetry] = useState<{
    chunksSent: number;
    lastStatus: string;
  }>({ chunksSent: 0, lastStatus: 'No audio chunks sent yet.' });

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmBufferRef = useRef<Float32Array[]>([]);
  const chunkTimerRef = useRef<number | null>(null);
  const recStateRef = useRef<'idle' | 'recording' | 'paused'>('idle');
  const chunkCounterRef = useRef(0);
  const currentStageRef = useRef<WorkflowStage>('IDLE');

  // Editable local mirrors
  const [draftPatient, setDraftPatient] = useState<DraftPatient | null>(null);
  const [draftExam, setDraftExam] = useState<DraftExam | null>(null);
  const [correctedTranscript, setCorrectedTranscript] = useState('');
  const [utteranceInput, setUtteranceInput] = useState('');
  const [editableReport, setEditableReport] = useState<Record<string, string>>({});

  // Modals & Templates
  const [duplicates, setDuplicates] = useState<Array<Record<string, unknown>>>([]);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [approveNote, setApproveNote] = useState('Reviewed findings, measurements, and warnings. Approved for release.');
  const [templates, setTemplates] = useState<PDFTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | ''>('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const syncFromBundle = (data: SessionBundle) => {
    setBundle(data);
    currentStageRef.current = data.session.currentStage;
    setDraftPatient(data.session.draftPatient);
    setDraftExam(data.session.draftExam);
    setCorrectedTranscript(data.transcript?.CorrectedTranscript || '');
    if (data.report?.StructuredContentJson) {
      try {
        setEditableReport(JSON.parse(data.report.StructuredContentJson));
      } catch {
        setEditableReport({});
      }
    } else {
      setEditableReport({});
    }
    if (data.readBackSummary) {
      setBannerMsg(data.readBackSummary);
    }
    if (data.validationError) {
      setError(data.validationError);
    }
    if (data.duplicateConflict && data.duplicateConflict.length > 0) {
      setDuplicates(data.duplicateConflict);
      setShowDuplicateModal(true);
    }
  };

  useEffect(() => {
    Promise.all([
      apiFetch<SessionBundle>('/api/voice/session'),
      apiFetch<{ templates: PDFTemplate[] }>('/api/templates'),
    ])
      .then(([sessionData, tmplData]) => {
        syncFromBundle(sessionData);
        setTemplates(tmplData.templates);
        const def = tmplData.templates.find((t) => t.IsDefault) || tmplData.templates[0];
        if (def) setSelectedTemplateId(def.Id);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));

    return () => {
      if (chunkTimerRef.current) window.clearInterval(chunkTimerRef.current);
      processorRef.current?.disconnect();
      void audioCtxRef.current?.close();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const uploadAudioBlob = async (blob: Blob) => {
    if (blob.size < 200) return;
    setUploadingChunk(true);
    setError(null);
    const idx = chunkCounterRef.current++;
    try {
      const fd = new FormData();
      fd.append('audio', blob, `chunk-${idx}.wav`);
      fd.append('chunkIndex', String(idx));
      const phase =
        currentStageRef.current === 'DICTATING_FINDINGS'
          ? 'dictation'
          : 'registration';
      fd.append('phase', phase);
      const data = await apiFetch<SessionBundle>('/api/voice/chunk', {
        method: 'POST',
        body: fd,
      });
      syncFromBundle(data);
      const kb = Math.round((data.chunkBytes || blob.size) / 1024);
      const model = data.modelUsed || (data.isDemoMode ? 'demo-mode' : 'gemini-3.5-transcribe');
      const snippet = data.chunkTranscript
        ? `"${data.chunkTranscript.slice(0, 80)}${data.chunkTranscript.length > 80 ? '…' : ''}"`
        : '(no speech detected in chunk)';
      setChunkTelemetry((prev) => ({
        chunksSent: prev.chunksSent + 1,
        lastStatus: `Chunk #${idx} (${kb} KB WAV) → ${model}: ${snippet}`,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chunk transcription failed';
      setError(msg);
      setChunkTelemetry((prev) => ({
        chunksSent: prev.chunksSent + 1,
        lastStatus: `Chunk #${idx} failed: ${msg}`,
      }));
    } finally {
      setUploadingChunk(false);
    }
  };

  const flushPcmChunk = () => {
    const chunks = pcmBufferRef.current;
    if (chunks.length === 0) return;
    pcmBufferRef.current = [];

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    if (totalLen < 3200) return; // < ~0.07s
    const merged = new Float32Array(totalLen);
    let offset = 0;
    let peak = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      for (let i = 0; i < c.length; i += 1) {
        const a = Math.abs(c[i]);
        if (a > peak) peak = a;
      }
      offset += c.length;
    }

    if (peak < 0.004) {
      setChunkTelemetry((prev) => ({
        ...prev,
        lastStatus: 'Skipped silent 4s window (speak clearly into microphone).',
      }));
      return;
    }

    const sr = audioCtxRef.current?.sampleRate || 48000;
    const wavBlob = encodeWav16kMono(merged, sr);
    void uploadAudioBlob(wavBlob);
  };

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicAvailable(false);
      setError('Microphone capture is unavailable in this browser. Use the Voice Command Simulator below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (ev) => {
        if (recStateRef.current !== 'recording') return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        pcmBufferRef.current.push(copy);

        let sum = 0;
        for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i];
        const rms = Math.sqrt(sum / input.length);
        setMicLevel(Math.min(100, Math.round(rms * 400)));
      };

      source.connect(processor);
      processor.connect(ctx.destination);

      recStateRef.current = 'recording';
      setRecState('recording');
      chunkTimerRef.current = window.setInterval(flushPcmChunk, 4000);
    } catch {
      setMicAvailable(false);
      setError('Microphone permission denied or no audio device detected. You can still test/run workflows using the Voice Command / Dictation Simulator.');
    }
  };

  const pauseRecording = () => {
    if (recStateRef.current === 'recording') {
      flushPcmChunk();
      recStateRef.current = 'paused';
      setRecState('paused');
      setMicLevel(0);
    }
  };

  const resumeRecording = () => {
    if (recStateRef.current === 'paused') {
      recStateRef.current = 'recording';
      setRecState('recording');
    }
  };

  const stopRecording = () => {
    if (chunkTimerRef.current) {
      window.clearInterval(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
    flushPcmChunk();
    recStateRef.current = 'idle';
    setRecState('idle');
    setMicLevel(0);
    processorRef.current?.disconnect();
    processorRef.current = null;
    void audioCtxRef.current?.close();
    audioCtxRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const sendUtterance = async (text: string) => {
    if (!text.trim()) return;
    setError(null);
    setBannerMsg(null);
    setBusyAction('command');
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/command', {
        method: 'POST',
        body: JSON.stringify({ utterance: text }),
      });
      syncFromBundle(data);
      setUtteranceInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Command failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleNewPatientReset = async () => {
    stopRecording();
    setError(null);
    setBannerMsg(null);
    setBusyAction('new-patient');
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/session/new-patient', {
        method: 'POST',
      });
      syncFromBundle(data);
      setBannerMsg('Workspace reset cleanly for a new patient registration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualSync = async (
    nextPatient = draftPatient,
    nextExam = draftExam,
    nextTranscript = correctedTranscript,
  ) => {
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/session', {
        method: 'PATCH',
        body: JSON.stringify({
          draftPatient: nextPatient,
          draftExam: nextExam,
          correctedTranscript: nextTranscript,
        }),
      });
      syncFromBundle(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save draft edits');
    }
  };

  const handleFieldNullToggle = (field: PatientFieldKey) => {
    if (!draftPatient || field === 'fullName') return;
    const isCurrentlyNull = draftPatient.unknownFields.includes(field);
    const nextUnknown = isCurrentlyNull
      ? draftPatient.unknownFields.filter((f) => f !== field)
      : [...draftPatient.unknownFields, field];
    const nextPatient: DraftPatient = {
      ...draftPatient,
      [field]: null,
      unknownFields: nextUnknown,
    };
    setDraftPatient(nextPatient);
    void handleManualSync(nextPatient, draftExam, correctedTranscript);
  };

  const handleSavePatient = async (requestConfirmation: boolean, forceCreate = false) => {
    setError(null);
    setBusyAction('save-patient');
    try {
      await handleManualSync();
      const data = await apiFetch<SessionBundle>('/api/voice/save-patient', {
        method: 'POST',
        body: JSON.stringify({ requestConfirmation, forceCreate }),
      });
      setShowDuplicateModal(false);
      syncFromBundle(data);
    } catch (err) {
      const e = err as Error & { status?: number; data?: Record<string, unknown> };
      if (e.status === 409 && Array.isArray(e.data?.duplicates)) {
        setDuplicates(e.data.duplicates as Array<Record<string, unknown>>);
        setShowDuplicateModal(true);
      } else {
        setError(e.message);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleLinkDuplicatePatient = async (patientId: number) => {
    setBusyAction('link-patient');
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/link-existing-patient', {
        method: 'POST',
        body: JSON.stringify({ patientId }),
      });
      setShowDuplicateModal(false);
      syncFromBundle(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link patient');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartReport = async () => {
    setError(null);
    setBusyAction('start-report');
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/start-report', {
        method: 'POST',
        body: JSON.stringify({ exam: draftExam }),
      });
      syncFromBundle(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start report');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveReport = async () => {
    stopRecording();
    setError(null);
    setBusyAction('save-report');
    try {
      const data = await apiFetch<SessionBundle>('/api/voice/save-report', {
        method: 'POST',
        body: JSON.stringify({ correctedTranscript }),
      });
      syncFromBundle(data);
      setBannerMsg('Structured report generated and validated. Specialist review & explicit approval required.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate report');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateReportEdits = async () => {
    if (!bundle?.report) return;
    setBusyAction('update-report');
    setError(null);
    try {
      await apiFetch(`/api/reports/${bundle.report.Id}`, {
        method: 'PUT',
        body: JSON.stringify({
          structuredContent: editableReport,
          changeNote: 'Edited in Voice Workspace prior to approval',
        }),
      });
      const reloaded = await apiFetch<SessionBundle>('/api/voice/session');
      syncFromBundle(reloaded);
      setBannerMsg('Report edits saved as new version.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save report edits');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveReport = async () => {
    if (!bundle?.report) return;
    setBusyAction('approve-report');
    setError(null);
    try {
      await apiFetch(`/api/reports/${bundle.report.Id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          confirmedBySpecialist: true,
          changeNote: approveNote,
        }),
      });
      setShowApproveModal(false);
      const reloaded = await apiFetch<SessionBundle>('/api/voice/session');
      syncFromBundle(reloaded);
      setBannerMsg(`Report ${bundle.report.ReportCode} officially approved and signed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading || !bundle || !draftPatient || !draftExam) {
    return <div className="text-sm text-slate-500">Initializing persistent voice workspace...</div>;
  }

  const warnings: ClinicalWarning[] = (() => {
    try {
      return bundle.report ? JSON.parse(bundle.report.ValidationWarningsJson || '[]') : [];
    } catch {
      return [];
    }
  })();

  const modalityList = draftExam.specialty === 'Radiology' ? RADIOLOGY_MODALITIES : PATHOLOGY_MODALITIES;

  return (
    <div className="space-y-5">
      {/* Persistent Top Workspace Status & Controls */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div
              className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold border ${
                recState === 'recording'
                  ? 'border-red-300 bg-red-50 text-red-700 animate-pulse'
                  : recState === 'paused'
                    ? 'border-amber-300 bg-amber-50 text-amber-800'
                    : 'border-slate-200 bg-slate-100 text-slate-700'
              }`}
            >
              {recState === 'recording' ? (
                <Mic className="h-3.5 w-3.5 text-red-600" />
              ) : (
                <MicOff className="h-3.5 w-3.5 text-slate-500" />
              )}
              <span>
                {recState === 'recording'
                  ? 'MIC LIVE (Chunking every 4s -> Gemini 3.5 Transcribe)'
                  : recState === 'paused'
                    ? 'MIC PAUSED'
                    : micAvailable
                      ? 'MIC READY'
                      : 'MIC UNAVAILABLE (Simulator Active)'}
              </span>
            </div>

            {uploadingChunk && (
              <Badge tone="blue">
                <RefreshCw className="h-3 w-3 animate-spin" /> Transcribing audio chunk...
              </Badge>
            )}

            <Badge tone="teal">Stage: {bundle.session.currentStage.replace(/_/g, ' ')}</Badge>

            {bundle.patient ? (
              <Badge tone="emerald">
                <UserCheck className="h-3 w-3" />
                Active Patient: {String(bundle.patient.FullName)} ({String(bundle.patient.PatientCode)})
              </Badge>
            ) : (
              <Badge tone="slate">Unsaved Patient Draft</Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {recState === 'idle' && (
              <Button onClick={startRecording} variant="primary" size="sm">
                <Mic className="h-3.5 w-3.5" /> Start Recording
              </Button>
            )}
            {recState === 'recording' && (
              <Button onClick={pauseRecording} variant="outline" size="sm">
                <Pause className="h-3.5 w-3.5" /> Pause
              </Button>
            )}
            {recState === 'paused' && (
              <Button onClick={resumeRecording} variant="primary" size="sm">
                <Play className="h-3.5 w-3.5" /> Resume
              </Button>
            )}
            {recState !== 'idle' && (
              <Button onClick={stopRecording} variant="danger" size="sm">
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            )}
            <Button onClick={handleNewPatientReset} variant="secondary" size="sm" disabled={busyAction === 'new-patient'}>
              <RotateCcw className="h-3.5 w-3.5" /> New Patient
            </Button>
          </div>
        </div>

        {/* Live Audio Transport & Transcription Telemetry */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-slate-700 shrink-0">Audio Transport:</span>
            <span className="truncate text-slate-600">{chunkTelemetry.lastStatus}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-500">Mic Level</span>
              <div className="h-2 w-20 overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full bg-teal-600 transition-all duration-100"
                  style={{ width: `${micLevel}%` }}
                />
              </div>
            </div>
            <Badge tone={bundle.isDemoMode ? 'amber' : 'emerald'}>
              {bundle.isDemoMode ? 'Demo AI' : 'Live Gemini 3.5 Transcribe'} • {chunkTelemetry.chunksSent} chunks
            </Badge>
          </div>
        </div>

        {/* Workflow Stepper */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {STAGE_ORDER.map((st) => {
            const active = bundle.session.currentStage === st.key;
            return (
              <div
                key={st.key}
                className={`rounded-lg border px-2.5 py-1.5 text-center text-xs font-medium ${
                  active
                    ? 'border-teal-600 bg-teal-50 text-teal-900 font-semibold'
                    : 'border-slate-200 bg-slate-50 text-slate-500'
                }`}
              >
                {st.label}
              </div>
            );
          })}
        </div>
      </Card>

      {/* Voice Command / Dictation Simulator & Quick Voice Chips */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Voice Utterance / Command Input (Direct Speech Parser & Demo Simulator)
          </div>
          <span className="text-[11px] text-slate-500">
            Active Field Prompt: <strong>{bundle.session.activeField || 'None'}</strong>
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendUtterance(utteranceInput);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={utteranceInput}
            onChange={(e) => setUtteranceInput(e.target.value)}
            placeholder='Speak or simulate utterance e.g. "Patient Name: Harsh Mundhada, Patient Age: 45 years, Patient Sex: Male" or clinical dictation...'
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <Button type="submit" disabled={busyAction === 'command' || !utteranceInput.trim()}>
            <Send className="h-3.5 w-3.5" /> Process Utterance
          </Button>
        </form>

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {[
            'New Patient',
            'Patient Name: Priya Nair, Patient Age: 42 years, Patient Sex: Female',
            "Don't Know",
            'Change Patient Age to 43',
            'Save Patient',
            'Confirm',
            'Start Report CT Thorax',
            'Save Report',
          ].map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => void sendUtterance(cmd)}
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-400 hover:bg-teal-50 cursor-pointer"
            >
              {cmd}
            </button>
          ))}
        </div>
      </Card>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {bannerMsg && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 p-3.5 text-sm text-teal-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-teal-700" />
          <span>{bannerMsg}</span>
        </div>
      )}

      {/* Main 3-Column Clinical Workspace */}
      <div className="grid gap-5 xl:grid-cols-12">
        {/* Column 1: Patient Registration + Examination Context */}
        <div className="space-y-5 xl:col-span-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-teal-700" />
                Patient Registration
              </h2>
              {bundle.patient ? (
                <Badge tone="emerald">{String(bundle.patient.PatientCode)}</Badge>
              ) : (
                <Badge tone="amber">Not Saved Yet</Badge>
              )}
            </div>

            {bundle.session.currentStage === 'AWAITING_PATIENT_CONFIRMATION' && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                <div className="font-semibold">Read-Back Confirmation Required</div>
                <div>Verify all captured fields and NULL (Unknown) markers before persisting to SQL Server.</div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => handleSavePatient(false)}>
                    Confirm & Save Patient
                  </Button>
                </div>
              </div>
            )}

            <div className="space-y-2.5">
              {PATIENT_FIELDS.map((f) => {
                const isUnknown = draftPatient.unknownFields.includes(f.key);
                const rawVal = draftPatient[f.key];
                const isActive = bundle.session.activeField === f.key;
                return (
                  <div
                    key={f.key}
                    className={`rounded-lg border p-2.5 ${
                      isActive ? 'border-teal-400 bg-teal-50/30' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor={`pat-${f.key}`} className="text-xs font-medium text-slate-700">
                        {f.label}
                      </label>
                      <div className="flex items-center gap-1.5">
                        {isUnknown ? (
                          <Badge tone="amber">SQL NULL (Unknown)</Badge>
                        ) : rawVal === null || rawVal === '' ? (
                          <span className="text-[10px] text-slate-400">Empty</span>
                        ) : null}
                        {f.key !== 'fullName' && (
                          <button
                            type="button"
                            onClick={() => handleFieldNullToggle(f.key)}
                            className="text-[10px] font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            {isUnknown ? 'Clear NULL' : "Don't Know (NULL)"}
                          </button>
                        )}
                      </div>
                    </div>

                    {f.key === 'sex' ? (
                      <select
                        id={`pat-${f.key}`}
                        value={draftPatient.sex || ''}
                        disabled={isUnknown}
                        onChange={(e) => {
                          const val = (e.target.value || null) as DraftPatient['sex'];
                          const next = { ...draftPatient, sex: val };
                          setDraftPatient(next);
                        }}
                        onBlur={() => void handleManualSync()}
                        className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100"
                      >
                        <option value="">{isUnknown ? 'SQL NULL (Unknown)' : 'Select sex...'}</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    ) : f.key === 'clinicalHistory' ? (
                      <textarea
                        id={`pat-${f.key}`}
                        rows={2}
                        disabled={isUnknown}
                        value={draftPatient.clinicalHistory || ''}
                        placeholder={isUnknown ? 'SQL NULL (Unknown)' : 'Enter clinical history...'}
                        onChange={(e) =>
                          setDraftPatient({ ...draftPatient, clinicalHistory: e.target.value || null })
                        }
                        onBlur={() => void handleManualSync()}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs disabled:bg-slate-100"
                      />
                    ) : (
                      <input
                        id={`pat-${f.key}`}
                        type={f.type || 'text'}
                        disabled={isUnknown}
                        value={rawVal === null ? '' : String(rawVal)}
                        placeholder={isUnknown ? 'SQL NULL (Unknown)' : ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDraftPatient({
                            ...draftPatient,
                            [f.key]:
                              f.key === 'ageYears'
                                ? v === ''
                                  ? null
                                  : Number(v)
                                : v || null,
                          });
                        }}
                        onBlur={() => void handleManualSync()}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs disabled:bg-slate-100"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex gap-2 pt-1">
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => handleSavePatient(true)}
                disabled={busyAction === 'save-patient'}
              >
                Review & Confirm
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={() => handleSavePatient(false)}
                disabled={busyAction === 'save-patient'}
              >
                {bundle.patient ? 'Update Patient' : 'Save Patient'}
              </Button>
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Examination Setup</h2>
              {bundle.examination && <Badge tone="teal">{String(bundle.examination.ExamCode)}</Badge>}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="exam-specialty" className="block text-xs font-medium text-slate-700 mb-1">
                  Specialty
                </label>
                <select
                  id="exam-specialty"
                  value={draftExam.specialty}
                  onChange={(e) => {
                    const spec = e.target.value as 'Radiology' | 'Pathology';
                    const next: DraftExam = {
                      ...draftExam,
                      specialty: spec,
                      modality: spec === 'Radiology' ? 'CT' : 'Histopathology',
                    };
                    setDraftExam(next);
                    void handleManualSync(draftPatient, next, correctedTranscript);
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs"
                >
                  <option value="Radiology">Radiology</option>
                  <option value="Pathology">Pathology</option>
                </select>
              </div>

              <div>
                <label htmlFor="exam-modality" className="block text-xs font-medium text-slate-700 mb-1">
                  Modality
                </label>
                <select
                  id="exam-modality"
                  value={draftExam.modality}
                  onChange={(e) => {
                    const next = { ...draftExam, modality: e.target.value as DraftExam['modality'] };
                    setDraftExam(next);
                    void handleManualSync(draftPatient, next, correctedTranscript);
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs"
                >
                  {modalityList.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="exam-type" className="block text-xs font-medium text-slate-700 mb-1">
                Examination Type
              </label>
              <input
                id="exam-type"
                type="text"
                value={draftExam.examinationType}
                onChange={(e) => setDraftExam({ ...draftExam, examinationType: e.target.value })}
                onBlur={() => void handleManualSync()}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>

            <div>
              <label htmlFor="exam-body" className="block text-xs font-medium text-slate-700 mb-1">
                Body Part / Specimen
              </label>
              <input
                id="exam-body"
                type="text"
                value={draftExam.bodyPartOrSpecimen}
                onChange={(e) => setDraftExam({ ...draftExam, bodyPartOrSpecimen: e.target.value })}
                onBlur={() => void handleManualSync()}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>

            <div>
              <label htmlFor="exam-indication" className="block text-xs font-medium text-slate-700 mb-1">
                Clinical Indication
              </label>
              <textarea
                id="exam-indication"
                rows={2}
                value={draftExam.clinicalIndication || ''}
                onChange={(e) => setDraftExam({ ...draftExam, clinicalIndication: e.target.value || null })}
                onBlur={() => void handleManualSync()}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>

            <Button
              variant="primary"
              size="sm"
              className="w-full"
              disabled={!bundle.patient || busyAction === 'start-report'}
              onClick={handleStartReport}
            >
              Start Report & Begin Dictation
            </Button>
          </Card>
        </div>

        {/* Column 2: Dual Transcripts + Recognised Commands + Audio Chunks */}
        <div className="space-y-5 xl:col-span-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Live & Corrected Transcript</h2>
              {bundle.transcript?.ModelUsed && (
                <Badge tone={bundle.transcript.IsDemo ? 'amber' : 'teal'}>
                  {bundle.transcript.ModelUsed}
                </Badge>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-600 mb-1">
                Original Audio Transcript (Immutable Verbatim)
              </div>
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-700 whitespace-pre-wrap">
                {bundle.transcript?.OriginalTranscript || 'No audio or dictation captured yet.'}
              </div>
            </div>

            <div>
              <label htmlFor="corrected-transcript" className="block text-xs font-semibold text-slate-700 mb-1">
                Corrected Dictation Transcript (Editable)
              </label>
              <textarea
                id="corrected-transcript"
                rows={8}
                value={correctedTranscript}
                onChange={(e) => setCorrectedTranscript(e.target.value)}
                onBlur={() => void handleManualSync()}
                placeholder="Dictated clinical findings appear here automatically after Start Report. You can also correct medical terminology before Save Report..."
                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs leading-relaxed"
              />
            </div>

            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void handleManualSync()}>
                Save Transcript Edits
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                disabled={!bundle.patient || busyAction === 'save-report'}
                onClick={handleSaveReport}
              >
                Save Report (Generate & Validate)
              </Button>
            </div>
          </Card>

          <Card className="p-4 space-y-2.5">
            <h2 className="text-sm font-bold text-slate-900">Recognised Voice Commands</h2>
            <div className="max-h-56 overflow-y-auto space-y-2">
              {bundle.session.commandHistory.length === 0 ? (
                <div className="text-xs text-slate-400">No commands recognised yet in this session.</div>
              ) : (
                [...bundle.session.commandHistory].reverse().map((cmd, idx) => (
                  <div
                    key={`${cmd.timestamp}-${idx}`}
                    className={`rounded-lg border p-2 text-xs ${
                      cmd.accepted
                        ? 'border-slate-200 bg-slate-50'
                        : 'border-red-200 bg-red-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">{cmd.commandType}</span>
                      <Badge tone={cmd.accepted ? 'teal' : 'red'}>
                        {cmd.accepted ? 'Executed' : 'Blocked'}
                      </Badge>
                    </div>
                    <div className="mt-1 text-slate-600">"{cmd.rawText}"</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">{cmd.message}</div>
                  </div>
                ))
              )}
            </div>

            {bundle.recordings.length > 0 && (
              <div className="border-t border-slate-200 pt-2">
                <div className="text-xs font-semibold text-slate-600 mb-1">
                  Preserved Audio Chunks ({bundle.recordings.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {bundle.recordings.map((r) => (
                    <Badge
                      key={r.Id}
                      tone={r.TranscriptionStatus === 'Failed' ? 'red' : r.TranscriptionStatus === 'Demo' ? 'amber' : 'emerald'}
                    >
                      #{r.ChunkIndex} ({Math.round(r.FileSizeBytes / 1024)} KB) {r.TranscriptionStatus}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>

        {/* Column 3: Structured Report Preview, Validation Warnings & Specialist Approval */}
        <div className="space-y-5 xl:col-span-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileText className="h-4 w-4 text-teal-700" />
                Structured Report Preview
              </h2>
              {bundle.report && (
                <Badge
                  tone={
                    bundle.report.Status === 'Approved'
                      ? 'emerald'
                      : bundle.report.Status === 'PendingReview'
                        ? 'amber'
                        : 'slate'
                  }
                >
                  {bundle.report.ReportCode} • {bundle.report.Status} v{bundle.report.CurrentVersion}
                </Badge>
              )}
            </div>

            {/* Clinical Validation Warnings */}
            {warnings.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Clinical Validation Warnings ({warnings.length})
                </div>
                {warnings.map((w, i) => (
                  <div
                    key={`${w.code}-${i}`}
                    className={`rounded-lg border p-2 text-xs ${
                      w.severity === 'critical'
                        ? 'border-red-300 bg-red-50 text-red-900'
                        : w.severity === 'warning'
                          ? 'border-amber-300 bg-amber-50 text-amber-900'
                          : 'border-sky-200 bg-sky-50 text-sky-900'
                    }`}
                  >
                    <span className="font-semibold">[{w.severity.toUpperCase()}] {w.code}:</span> {w.message}
                  </div>
                ))}
              </div>
            )}

            {!bundle.report ? (
              <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                Register patient → Start Report → Dictate findings → Say <strong>"Save Report"</strong> (or click Save Report) to generate structured sections and run clinical validation.
              </div>
            ) : (
              <div className="space-y-3">
                {Object.entries(editableReport).map(([sectionKey, val]) => (
                  <div key={sectionKey}>
                    <label
                      htmlFor={`rep-${sectionKey}`}
                      className="block text-[11px] font-bold uppercase tracking-wider text-teal-800 mb-1"
                    >
                      {sectionKey.replace(/([A-Z])/g, ' $1')}
                    </label>
                    <textarea
                      id={`rep-${sectionKey}`}
                      rows={sectionKey === 'findings' || sectionKey === 'microscopicExamination' ? 4 : 2}
                      value={val}
                      onChange={(e) =>
                        setEditableReport({ ...editableReport, [sectionKey]: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-300 p-2 text-xs leading-relaxed"
                    />
                  </div>
                ))}

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleUpdateReportEdits}
                    disabled={busyAction === 'update-report'}
                  >
                    Save Manual Edits (New Version)
                  </Button>

                  {bundle.report.Status !== 'Approved' && (
                    <Button
                      variant="primary"
                      size="sm"
                      className="flex-1"
                      onClick={() => setShowApproveModal(true)}
                    >
                      <FileCheck2 className="h-3.5 w-3.5" /> Review & Approve Report
                    </Button>
                  )}
                </div>

                {/* PDF Preview & Download */}
                <div className="border-t border-slate-200 pt-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <label htmlFor="ws-pdf-tmpl" className="text-xs font-medium text-slate-700">
                      PDF Template:
                    </label>
                    <select
                      id="ws-pdf-tmpl"
                      value={selectedTemplateId}
                      onChange={(e) => setSelectedTemplateId(Number(e.target.value))}
                      className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                    >
                      {templates.map((t) => (
                        <option key={t.Id} value={t.Id}>
                          {t.Name} ({t.LayoutType})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <a
                      href={`/api/reports/${bundle.report.Id}/pdf?templateId=${selectedTemplateId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <FileText className="h-3.5 w-3.5" /> Preview A4 PDF
                    </a>
                    <a
                      href={`/api/reports/${bundle.report.Id}/pdf?templateId=${selectedTemplateId}&download=1`}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900"
                    >
                      <Download className="h-3.5 w-3.5" /> Download PDF
                    </a>
                  </div>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* Duplicate Patient Modal */}
      <ModalDialog
        open={showDuplicateModal}
        onClose={() => setShowDuplicateModal(false)}
        title="Potential Duplicate Patient Detected"
      >
        <div className="space-y-4 text-sm text-slate-700">
          <p>
            Matching patient record(s) already exist in SQL Server. To prevent silent duplicates, choose an existing patient to link or explicitly confirm creating a new patient ID.
          </p>
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {duplicates.map((d) => (
              <div
                key={String(d.Id)}
                className="flex items-center justify-between rounded-lg border border-slate-200 p-3"
              >
                <div>
                  <div className="font-semibold text-slate-900">
                    {String(d.FullName)} ({String(d.PatientCode)})
                  </div>
                  <div className="text-xs text-slate-500">
                    Age: {String(d.AgeYears ?? 'NULL')} • Sex: {String(d.Sex ?? 'NULL')} • Phone: {String(d.Phone ?? 'NULL')}
                  </div>
                </div>
                <Button size="sm" onClick={() => handleLinkDuplicatePatient(Number(d.Id))}>
                  Use Existing Patient
                </Button>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <Button variant="outline" onClick={() => setShowDuplicateModal(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => handleSavePatient(false, true)}>
              Create New Patient Anyway
            </Button>
          </div>
        </div>
      </ModalDialog>

      {/* Specialist Report Approval Confirmation Modal */}
      <ModalDialog
        open={showApproveModal}
        onClose={() => setShowApproveModal(false)}
        title="Specialist Report Confirmation & Sign-Off"
      >
        <div className="space-y-4 text-sm text-slate-700">
          <p>
            Clinical safety policy prohibits autonomous approval from voice commands alone. Confirm that you have reviewed all findings, measurements, and {warnings.length} validation warning(s).
          </p>
          {warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
              {warnings.map((w, i) => (
                <div key={i}>• [{w.severity.toUpperCase()}] {w.message}</div>
              ))}
            </div>
          )}
          <div>
            <label htmlFor="approve-note" className="block text-xs font-medium text-slate-700 mb-1">
              Approval / Version Sign-Off Note
            </label>
            <input
              id="approve-note"
              type="text"
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <Button variant="outline" onClick={() => setShowApproveModal(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busyAction === 'approve-report'}
              onClick={handleApproveReport}
            >
              <CheckCircle2 className="h-4 w-4" /> Confirm & Digitally Sign Report
            </Button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
