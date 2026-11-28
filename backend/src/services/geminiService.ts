import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.js';

export interface ClinicalWarning {
  severity: 'info' | 'warning' | 'critical';
  code: string;
  message: string;
  section?: string;
}

export interface RadiologyReportContent {
  technique: string;
  clinicalIndication: string;
  findings: string;
  impression: string;
  recommendations: string;
}

export interface PathologyReportContent {
  specimenDetails: string;
  grossExamination: string;
  microscopicExamination: string;
  diagnosis: string;
  comments: string;
}

export type StructuredReportContent = RadiologyReportContent | PathologyReportContent;

export interface TranscriptionResult {
  transcript: string;
  modelUsed: string;
  isDemo: boolean;
}

export interface ReportGenerationResult {
  structuredContent: StructuredReportContent;
  warnings: ClinicalWarning[];
  modelUsed: string;
  isDemo: boolean;
}

const CLINICAL_VOCABULARY = [
  'New Patient',
  'Patient Name',
  'Patient Age',
  'Patient DOB',
  'Patient Sex',
  'Patient Address',
  'Referring Doctor',
  'Clinical History',
  "Don't Know",
  'Save Patient',
  'Start Report',
  'Save Report',
  'HRCT',
  'NCCT',
  'CECT',
  'MRI',
  'BI-RADS',
  'TI-RADS',
  'FNAC',
  'histopathology',
  'parenchyma',
  'pleural effusion',
  'hepatomegaly',
  'splenomegaly',
  'lymphadenopathy',
  'fibroadenoma',
  'adenocarcinoma',
  'microscopic',
  'laterality',
  'bilateral',
];

function getClient(): GoogleGenAI | null {
  if (env.isDemoMode) return null;
  return new GoogleGenAI({
    apiKey: env.geminiApiKey,
    apiVersion: 'v1beta',
  });
}

/**
 * Transcribes an uploaded audio chunk using Gemini 3.5 Transcribe,
 * or returns a clearly labelled Demo Mode transcription when API credentials are unavailable.
 */
export async function transcribeAudioChunk(params: {
  buffer: Buffer;
  mimeType: string;
  phase: 'registration' | 'dictation' | 'command';
  demoUtterance?: string;
}): Promise<TranscriptionResult> {
  const client = getClient();

  if (!client) {
    if (params.demoUtterance && params.demoUtterance.trim().length > 0) {
      return {
        transcript: params.demoUtterance.trim(),
        modelUsed: 'demo-mode (gemini-3.5-transcribe simulated)',
        isDemo: true,
      };
    }

    const fallbackSample =
      params.phase === 'registration'
        ? 'Patient Name: Aarav Kulkarni, Patient Age: 45 years, Patient Sex: Male'
        : 'Non-contrast CT brain shows normal cerebral parenchyma with no acute intracranial haemorrhage or midline shift. Ventricular system is normal. Impression: Normal NCCT brain study.';

    return {
      transcript: `[DEMO AUDIO TRANSCRIPT - ${params.buffer.byteLength} bytes] ${fallbackSample}`,
      modelUsed: 'demo-mode (gemini-3.5-transcribe simulated)',
      isDemo: true,
    };
  }

  const normalizedMime = params.mimeType.split(';')[0].trim() || 'audio/webm';
  const base64Audio = params.buffer.toString('base64');

  const interaction = await client.interactions.create({
    model: env.geminiTranscribeModel as 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: base64Audio,
        mime_type: normalizedMime as 'audio/webm',
      },
    ],
    generation_config: {
      transcription_config: {
        mode: { type: 'smart' },
        custom_vocabulary: CLINICAL_VOCABULARY,
      },
    },
  });

  const text = (interaction.output_text || '').trim();
  console.log(
    `[GeminiTranscribe] model=${env.geminiTranscribeModel} mime=${normalizedMime} bytes=${params.buffer.byteLength} chars=${text.length}`,
  );
  return {
    transcript: text,
    modelUsed: env.geminiTranscribeModel,
    isDemo: false,
  };
}

/**
 * Runs deterministic clinical validation rules across generated report content,
 * patient demographics (including SQL NULL fields), and examination laterality.
 */
export function validateClinicalReport(params: {
  specialty: 'Radiology' | 'Pathology';
  content: Record<string, string>;
  bodyPartOrSpecimen: string;
  clinicalIndication: string | null;
  patientUnknownFields: string[];
}): ClinicalWarning[] {
  const warnings: ClinicalWarning[] = [];
  const { specialty, content, bodyPartOrSpecimen, clinicalIndication, patientUnknownFields } = params;

  const requiredSections =
    specialty === 'Radiology'
      ? ['technique', 'clinicalIndication', 'findings', 'impression', 'recommendations']
      : ['specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments'];

  for (const sec of requiredSections) {
    const val = (content[sec] || '').trim();
    if (!val || /^not documented/i.test(val) || /^not specified/i.test(val)) {
      warnings.push({
        severity: sec === 'findings' || sec === 'impression' || sec === 'diagnosis' ? 'critical' : 'warning',
        code: `MISSING_${sec.toUpperCase()}`,
        section: sec,
        message: `Section "${sec}" is missing or not documented in the dictation. Please review or complete before approval.`,
      });
    }
  }

  if (!clinicalIndication || !clinicalIndication.trim()) {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_CLINICAL_INDICATION',
      section: 'clinicalIndication',
      message: 'Clinical indication is empty or NULL; verify referral clinical history.',
    });
  }

  if (patientUnknownFields.length > 0) {
    warnings.push({
      severity: 'info',
      code: 'PATIENT_NULL_FIELDS',
      message: `Patient record contains SQL NULL (Unknown) field(s): ${patientUnknownFields.join(', ')}.`,
    });
  }

  const findingsText = (
    specialty === 'Radiology'
      ? `${content.findings || ''} ${content.impression || ''}`
      : `${content.specimenDetails || ''} ${content.grossExamination || ''} ${content.microscopicExamination || ''} ${content.diagnosis || ''}`
  ).toLowerCase();
  const combinedReport = Object.values(content).join(' ').toLowerCase();
  const examTarget = `${bodyPartOrSpecimen} ${clinicalIndication || ''}`.toLowerCase();

  // Laterality contradiction detection (compare target organ/indication against findings & impression/diagnosis)
  const examMentionsRight = /\bright\b/.test(examTarget) && !/\bleft\b/.test(examTarget);
  const examMentionsLeft = /\bleft\b/.test(examTarget) && !/\bright\b/.test(examTarget);
  const reportMentionsRight = /\bright\b/.test(findingsText);
  const reportMentionsLeft = /\bleft\b/.test(findingsText);
  const reportMentionsBilateral = /\bbilateral\b/.test(findingsText);

  if (examMentionsRight && reportMentionsLeft && !reportMentionsRight && !reportMentionsBilateral) {
    warnings.push({
      severity: 'critical',
      code: 'LATERALITY_CONTRADICTION',
      section: specialty === 'Radiology' ? 'findings' : 'specimenDetails',
      message: 'Laterality mismatch detected: examination/specimen specifies RIGHT side, but dictated report mentions LEFT without RIGHT or bilateral.',
    });
  } else if (examMentionsLeft && reportMentionsRight && !reportMentionsLeft && !reportMentionsBilateral) {
    warnings.push({
      severity: 'critical',
      code: 'LATERALITY_CONTRADICTION',
      section: specialty === 'Radiology' ? 'findings' : 'specimenDetails',
      message: 'Laterality mismatch detected: examination/specimen specifies LEFT side, but dictated report mentions RIGHT without LEFT or bilateral.',
    });
  }

  // Uncertain terminology check
  const uncertainMatches = combinedReport.match(
    /\b(possibly|probable|probably|cannot exclude|cannot rule out|rule out|equivocal|suspicious for|indeterminate|query|differential)\b/gi,
  );
  if (uncertainMatches && uncertainMatches.length > 0) {
    const uniqueTerms = [...new Set(uncertainMatches.map((m) => m.toLowerCase()))];
    warnings.push({
      severity: 'warning',
      code: 'UNCERTAIN_TERMINOLOGY',
      section: specialty === 'Radiology' ? 'impression' : 'diagnosis',
      message: `Uncertain/hedged terminology present (${uniqueTerms.join(', ')}). Specialist verification required before signing.`,
    });
  }

  // Focal lesion without measurement check
  if (/\b(lesion|nodule|mass|cyst|haematoma|hematoma|abscess|tumour|tumor)\b/i.test(combinedReport)) {
    if (!/\b\d+(?:\.\d+)?\s*(?:mm|cm|ml)\b/i.test(combinedReport)) {
      warnings.push({
        severity: 'info',
        code: 'MISSING_MEASUREMENT',
        section: specialty === 'Radiology' ? 'findings' : 'grossExamination',
        message: 'A focal lesion/mass/nodule is mentioned without explicit dimensions (mm/cm). Confirm whether measurement should be added.',
      });
    }
  }

  return warnings;
}

function buildDemoStructuredReport(params: {
  specialty: 'Radiology' | 'Pathology';
  examinationType: string;
  modality: string;
  bodyPartOrSpecimen: string;
  clinicalIndication: string | null;
  correctedTranscript: string;
}): StructuredReportContent {
  const transcript = params.correctedTranscript.trim();

  if (params.specialty === 'Radiology') {
    const techniqueMatch = transcript.match(/technique[:\s-]+([^.]+\.(?:[^.]+\.)?)/i);
    const impressionMatch = transcript.match(/(?:impression|conclusion|summary)[:\s-]+(.+?)(?=(?:recommendations?|advice)[:\s-]|$)/i);
    const recMatch = transcript.match(/(?:recommendations?|advice|suggested)[:\s-]+(.+)$/i);

    let findings = transcript;
    if (impressionMatch) {
      findings = findings.replace(impressionMatch[0], '').trim();
    }
    if (recMatch) {
      findings = findings.replace(recMatch[0], '').trim();
    }
    if (techniqueMatch) {
      findings = findings.replace(techniqueMatch[0], '').trim();
    }

    return {
      technique:
        techniqueMatch?.[1]?.trim() ||
        `${params.modality} examination of ${params.bodyPartOrSpecimen} (${params.examinationType}) performed per standard diagnostic protocol.`,
      clinicalIndication:
        params.clinicalIndication?.trim() || 'Not documented in dictation.',
      findings: findings || 'Not documented in dictation.',
      impression:
        impressionMatch?.[1]?.trim() ||
        'Not documented in dictation — specialist impression required.',
      recommendations:
        recMatch?.[1]?.trim() || 'Correlate clinically with patient history and physical examination.',
    };
  }

  const specimenMatch = transcript.match(/specimen[:\s-]+([^.]+\.)/i);
  const grossMatch = transcript.match(/gross(?:\s+examination)?[:\s-]+(.+?)(?=microscopic|diagnosis|comments|$)/i);
  const microMatch = transcript.match(/microscopic(?:\s+examination)?[:\s-]+(.+?)(?=diagnosis|comments|$)/i);
  const diagMatch = transcript.match(/diagnosis[:\s-]+(.+?)(?=comments?|$)/i);
  const commMatch = transcript.match(/comments?[:\s-]+(.+)$/i);

  return {
    specimenDetails:
      specimenMatch?.[1]?.trim() ||
      `${params.modality} specimen: ${params.bodyPartOrSpecimen} (${params.examinationType}).`,
    grossExamination: grossMatch?.[1]?.trim() || 'Not documented in dictation.',
    microscopicExamination: microMatch?.[1]?.trim() || (grossMatch || diagMatch ? 'Not documented in dictation.' : transcript || 'Not documented in dictation.'),
    diagnosis: diagMatch?.[1]?.trim() || 'Not documented in dictation — pathologist diagnosis required.',
    comments: commMatch?.[1]?.trim() || 'Clinical and radiological correlation recommended.',
  };
}

/**
 * Generates a structured Radiology or Pathology report JSON from the corrected dictation
 * using Gemini API (gemini-4-hydrogen), preserving medical facts without inventing findings.
 */
export async function generateStructuredClinicalReport(params: {
  specialty: 'Radiology' | 'Pathology';
  examinationType: string;
  modality: string;
  bodyPartOrSpecimen: string;
  clinicalIndication: string | null;
  patientUnknownFields: string[];
  correctedTranscript: string;
}): Promise<ReportGenerationResult> {
  const client = getClient();

  if (!client) {
    const structuredContent = buildDemoStructuredReport(params);
    const warnings = validateClinicalReport({
      specialty: params.specialty,
      content: structuredContent as unknown as Record<string, string>,
      bodyPartOrSpecimen: params.bodyPartOrSpecimen,
      clinicalIndication: params.clinicalIndication,
      patientUnknownFields: params.patientUnknownFields,
    });
    return {
      structuredContent,
      warnings,
      modelUsed: 'demo-mode (gemini-4-hydrogen simulated)',
      isDemo: true,
    };
  }

  const isRadiology = params.specialty === 'Radiology';
  const schema = isRadiology
    ? {
        type: 'object',
        properties: {
          technique: { type: 'string' },
          clinicalIndication: { type: 'string' },
          findings: { type: 'string' },
          impression: { type: 'string' },
          recommendations: { type: 'string' },
          aiWarnings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                severity: { type: 'string', enum: ['info', 'warning', 'critical'] },
                code: { type: 'string' },
                message: { type: 'string' },
                section: { type: 'string' },
              },
              required: ['severity', 'code', 'message'],
            },
          },
        },
        required: ['technique', 'clinicalIndication', 'findings', 'impression', 'recommendations', 'aiWarnings'],
      }
    : {
        type: 'object',
        properties: {
          specimenDetails: { type: 'string' },
          grossExamination: { type: 'string' },
          microscopicExamination: { type: 'string' },
          diagnosis: { type: 'string' },
          comments: { type: 'string' },
          aiWarnings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                severity: { type: 'string', enum: ['info', 'warning', 'critical'] },
                code: { type: 'string' },
                message: { type: 'string' },
                section: { type: 'string' },
              },
              required: ['severity', 'code', 'message'],
            },
          },
        },
        required: ['specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments', 'aiWarnings'],
      };

  const systemInstruction = [
    'You are a clinical documentation structuring assistant for an Indian diagnostic centre.',
    'STRICT CLINICAL SAFETY RULES:',
    '1. Extract and organize ONLY facts explicitly dictated in the transcript and provided examination context.',
    '2. NEVER invent, extrapolate, or assume clinical findings, measurements, laterality, or diagnoses.',
    '3. Preserve exact medical terminology, numeric measurements (mm/cm/mL), laterality (left/right/bilateral), anatomical locations, and explicit negative findings.',
    '4. If a required section was not dictated, set that field to "Not documented in dictation." and add a warning to aiWarnings.',
    '5. Identify any contradictions (e.g. laterality mismatch), missing clinical details, or uncertain language in aiWarnings.',
  ].join('\n');

  const prompt = JSON.stringify({
    specialty: params.specialty,
    examinationType: params.examinationType,
    modality: params.modality,
    bodyPartOrSpecimen: params.bodyPartOrSpecimen,
    clinicalIndication: params.clinicalIndication || 'Not provided',
    correctedDictationTranscript: params.correctedTranscript,
  });

  const candidateModels = [env.geminiReportModel, 'gemini-3.5-flash-lite'];
  let response: Awaited<ReturnType<typeof client.interactions.create>> | null = null;
  let usedModel = env.geminiReportModel;
  let lastErr: unknown;

  for (const modelName of candidateModels) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await client.interactions.create({
          model: modelName as 'gemini-4-hydrogen',
          system_instruction: systemInstruction,
          input: prompt,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema,
          },
        });
        usedModel = modelName;
        break;
      } catch (err) {
        lastErr = err;
        const status = (err as { status?: number })?.status;
        if (status === 503 || status === 429) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    if (response) break;
  }

  if (!response) {
    throw lastErr instanceof Error ? lastErr : new Error('Gemini report generation failed');
  }

  console.log(`[GeminiReport] model=${usedModel} chars=${(response.output_text || '').length}`);
  const parsed = JSON.parse(response.output_text || '{}') as Record<string, unknown>;
  const aiWarnings = Array.isArray(parsed.aiWarnings) ? (parsed.aiWarnings as ClinicalWarning[]) : [];
  delete parsed.aiWarnings;

  const content = parsed as unknown as StructuredReportContent;
  const ruleWarnings = validateClinicalReport({
    specialty: params.specialty,
    content: content as unknown as Record<string, string>,
    bodyPartOrSpecimen: params.bodyPartOrSpecimen,
    clinicalIndication: params.clinicalIndication,
    patientUnknownFields: params.patientUnknownFields,
  });

  const mergedWarnings = [...ruleWarnings];
  for (const w of aiWarnings) {
    if (!mergedWarnings.some((rw) => rw.message.toLowerCase() === w.message.toLowerCase())) {
      mergedWarnings.push(w);
    }
  }

  return {
    structuredContent: content,
    warnings: mergedWarnings,
    modelUsed: usedModel,
    isDemo: false,
  };
}
