export type WorkflowStage =
  | 'IDLE'
  | 'PATIENT_REGISTRATION'
  | 'AWAITING_PATIENT_CONFIRMATION'
  | 'EXAMINATION_SETUP'
  | 'DICTATING_FINDINGS'
  | 'REPORT_REVIEW'
  | 'APPROVED';

export type PatientFieldKey =
  | 'fullName'
  | 'ageYears'
  | 'dateOfBirth'
  | 'sex'
  | 'phone'
  | 'address'
  | 'referringDoctor'
  | 'clinicalHistory';

export interface DraftPatient {
  fullName: string | null;
  ageYears: number | null;
  dateOfBirth: string | null; // YYYY-MM-DD
  sex: 'Male' | 'Female' | 'Other' | null;
  phone: string | null;
  address: string | null;
  referringDoctor: string | null;
  clinicalHistory: string | null;
  unknownFields: PatientFieldKey[];
}

export interface DraftExam {
  specialty: 'Radiology' | 'Pathology';
  examinationType: string;
  modality: 'CT' | 'MRI' | 'X-ray' | 'Ultrasound' | 'Histopathology' | 'Cytology' | 'Biopsy';
  bodyPartOrSpecimen: string;
  examinationDate: string;
  referringDoctor: string | null;
  clinicalIndication: string | null;
}

export interface ParsedCommandEvent {
  timestamp: string;
  rawText: string;
  commandType: string;
  field?: string;
  value?: string | number | null;
  accepted: boolean;
  message: string;
}

export interface VoiceState {
  stage: WorkflowStage;
  activeField: PatientFieldKey | null;
  patientId: number | null;
  patientCode: string | null;
  examinationId: number | null;
  examCode: string | null;
  draftPatient: DraftPatient;
  draftExam: DraftExam;
  dictationText: string;
  commandHistory: ParsedCommandEvent[];
}

export interface ParseActionResult {
  nextState: VoiceState;
  events: ParsedCommandEvent[];
  actionRequested:
    | 'NONE'
    | 'NEW_PATIENT_RESET'
    | 'REQUEST_PATIENT_CONFIRMATION'
    | 'SAVE_PATIENT'
    | 'START_REPORT'
    | 'SAVE_REPORT';
  dictationAppended: string;
  readBackSummary?: string;
  validationError?: string;
}

export function createEmptyDraftPatient(): DraftPatient {
  return {
    fullName: null,
    ageYears: null,
    dateOfBirth: null,
    sex: null,
    phone: null,
    address: null,
    referringDoctor: null,
    clinicalHistory: null,
    unknownFields: [],
  };
}

export function createDefaultDraftExam(): DraftExam {
  return {
    specialty: 'Radiology',
    examinationType: 'Diagnostic Imaging',
    modality: 'CT',
    bodyPartOrSpecimen: 'Chest',
    examinationDate: new Date().toISOString().slice(0, 10),
    referringDoctor: null,
    clinicalIndication: null,
  };
}

export function createInitialVoiceState(): VoiceState {
  return {
    stage: 'IDLE',
    activeField: 'fullName',
    patientId: null,
    patientCode: null,
    examinationId: null,
    examCode: null,
    draftPatient: createEmptyDraftPatient(),
    draftExam: createDefaultDraftExam(),
    dictationText: '',
    commandHistory: [],
  };
}

const FIELD_ORDER: PatientFieldKey[] = [
  'fullName',
  'ageYears',
  'dateOfBirth',
  'sex',
  'address',
  'referringDoctor',
  'clinicalHistory',
];

function nextUnsetField(patient: DraftPatient, current: PatientFieldKey | null): PatientFieldKey | null {
  const startIdx = current ? FIELD_ORDER.indexOf(current) + 1 : 0;
  for (let i = startIdx; i < FIELD_ORDER.length; i += 1) {
    const k = FIELD_ORDER[i];
    if (patient[k] === null && !patient.unknownFields.includes(k)) {
      return k;
    }
  }
  for (const k of FIELD_ORDER) {
    if (patient[k] === null && !patient.unknownFields.includes(k)) {
      return k;
    }
  }
  return null;
}

function normalizeSex(raw: string): 'Male' | 'Female' | 'Other' | null {
  const s = raw.trim().toLowerCase();
  if (/^(m|male|man|boy|gentleman)\b/.test(s)) return 'Male';
  if (/^(f|female|woman|girl|lady)\b/.test(s)) return 'Female';
  if (/^(o|other|non-binary|transgender)\b/.test(s)) return 'Other';
  return null;
}

function parseAge(raw: string): number | null {
  const m = raw.match(/\b(\d{1,3})\b/);
  if (!m) return null;
  const n = Number(m[1]);
  if (Number.isNaN(n) || n < 0 || n > 130) return null;
  return n;
}

function parseDateIso(raw: string): string | null {
  const trimmed = raw.trim();
  // YYYY-MM-DD
  const iso = trimmed.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) {
    const [, y, m, d] = iso;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  // DD/MM/YYYY or DD-MM-YYYY (Indian convention)
  const dmy = trimmed.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/);
  if (dmy) {
    const [, d, m, y] = dmy;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

function stripLeadingDelimiters(val: string): string {
  return val.replace(/^[\s:,\-–—]+/, '').replace(/[\s.]+$/, '').trim();
}

function inferExamFromUtterance(text: string, current: DraftExam): DraftExam {
  const lower = text.toLowerCase();
  const next = { ...current };

  if (/\b(histopathology|cytology|biopsy|fnac|pap smear|pathology|specimen)\b/i.test(lower)) {
    next.specialty = 'Pathology';
  } else if (/\b(ct|hrct|ncct|cect|mri|x-?ray|radiograph|ultrasound|usg|sonography|radiology)\b/i.test(lower)) {
    next.specialty = 'Radiology';
  }

  if (/\b(hrct|ncct|cect|ct)\b/i.test(lower)) next.modality = 'CT';
  else if (/\bmri\b/i.test(lower)) next.modality = 'MRI';
  else if (/\b(x-?ray|radiograph)\b/i.test(lower)) next.modality = 'X-ray';
  else if (/\b(ultrasound|usg|sonography|doppler)\b/i.test(lower)) next.modality = 'Ultrasound';
  else if (/\bhistopathology\b/i.test(lower)) next.modality = 'Histopathology';
  else if (/\b(cytology|fnac|pap)\b/i.test(lower)) next.modality = 'Cytology';
  else if (/\bbiopsy\b/i.test(lower)) next.modality = 'Biopsy';

  const afterStart = text.replace(/^(?:please\s+)?start\s+report[:\s-]*/i, '').trim();
  if (afterStart.length > 2) {
    next.examinationType = afterStart;
    // Try extracting body part after modality or "of"
    const ofMatch = afterStart.match(/\b(?:of|for)\s+([a-z0-9\s-]{2,50})$/i);
    if (ofMatch) {
      next.bodyPartOrSpecimen = ofMatch[1].trim();
    } else {
      next.bodyPartOrSpecimen = afterStart;
    }
  }
  return next;
}

export function buildReadBackSummary(patient: DraftPatient): string {
  const val = (k: PatientFieldKey, formatted?: string | number | null) => {
    if (patient.unknownFields.includes(k)) return 'Unknown (NULL)';
    if (formatted !== null && formatted !== undefined && formatted !== '') return String(formatted);
    return 'Not provided';
  };
  return [
    `Please confirm patient details before saving:`,
    `Name: ${val('fullName', patient.fullName)}`,
    `Age: ${val('ageYears', patient.ageYears !== null ? `${patient.ageYears} years` : null)}`,
    `DOB: ${val('dateOfBirth', patient.dateOfBirth)}`,
    `Sex: ${val('sex', patient.sex)}`,
    `Address: ${val('address', patient.address)}`,
    `Referring Doctor: ${val('referringDoctor', patient.referringDoctor)}`,
    `Clinical History: ${val('clinicalHistory', patient.clinicalHistory)}`,
    `Say "Save Patient" or "Confirm" to save, or "Change Patient <Field> to <Value>" to correct.`,
  ].join(' | ');
}

function setPatientField(
  patient: DraftPatient,
  field: PatientFieldKey,
  rawVal: string,
): { ok: boolean; displayValue: string | number | null; error?: string } {
  const clean = stripLeadingDelimiters(rawVal);

  // Check if the spoken value itself is "don't know" / "unknown"
  if (/^(don'?t\s+know|do\s+not\s+know|unknown|not\s+known|na|n\/a)$/i.test(clean)) {
    (patient as unknown as Record<string, unknown>)[field] = null;
    if (!patient.unknownFields.includes(field)) {
      patient.unknownFields = [...patient.unknownFields, field];
    }
    return { ok: true, displayValue: null };
  }

  // Remove from unknownFields if now provided
  patient.unknownFields = patient.unknownFields.filter((f) => f !== field);

  if (field === 'ageYears') {
    const age = parseAge(clean);
    if (age === null) return { ok: false, displayValue: null, error: `Could not parse age from "${clean}"` };
    patient.ageYears = age;
    return { ok: true, displayValue: age };
  }

  if (field === 'dateOfBirth') {
    const dob = parseDateIso(clean);
    if (!dob) return { ok: false, displayValue: null, error: `Could not parse date of birth from "${clean}"` };
    patient.dateOfBirth = dob;
    return { ok: true, displayValue: dob };
  }

  if (field === 'sex') {
    const sex = normalizeSex(clean);
    if (!sex) return { ok: false, displayValue: null, error: `Could not parse sex from "${clean}" (expected Male, Female, or Other)` };
    patient.sex = sex;
    return { ok: true, displayValue: sex };
  }

  if (!clean) {
    return { ok: false, displayValue: null, error: `Empty value for ${field}` };
  }

  (patient as unknown as Record<string, unknown>)[field] = clean;
  return { ok: true, displayValue: clean };
}

function mapSpokenFieldName(rawField: string): PatientFieldKey | null {
  const f = rawField.trim().toLowerCase();
  if (/^(?:patient\s+)?name$/.test(f)) return 'fullName';
  if (/^(?:patient\s+)?age$/.test(f)) return 'ageYears';
  if (/^(?:patient\s+)?(?:dob|date\s+of\s+birth|birth\s+date)$/.test(f)) return 'dateOfBirth';
  if (/^(?:patient\s+)?(?:sex|gender)$/.test(f)) return 'sex';
  if (/^(?:patient\s+)?(?:phone|mobile|contact)$/.test(f)) return 'phone';
  if (/^(?:patient\s+)?address$/.test(f)) return 'address';
  if (/^(?:referring\s+doctor|doctor|ref(?:erred)?\s*(?:by|doctor))$/.test(f)) return 'referringDoctor';
  if (/^(?:clinical\s+)?history$/.test(f)) return 'clinicalHistory';
  return null;
}

/**
 * Deterministic voice command parser and workflow state machine.
 * Prevents ordinary clinical dictation during DICTATING_FINDINGS from triggering registration fields.
 */
export function parseVoiceUtterance(state: VoiceState, utterance: string): ParseActionResult {
  const now = new Date().toISOString();
  const trimmed = utterance.trim();
  const nextState: VoiceState = {
    ...state,
    draftPatient: {
      ...state.draftPatient,
      unknownFields: [...state.draftPatient.unknownFields],
    },
    draftExam: { ...state.draftExam },
    commandHistory: [...state.commandHistory],
  };

  const events: ParsedCommandEvent[] = [];
  let actionRequested: ParseActionResult['actionRequested'] = 'NONE';
  let dictationAppended = '';
  let readBackSummary: string | undefined;
  let validationError: string | undefined;

  if (!trimmed) {
    return { nextState, events, actionRequested, dictationAppended };
  }

  // 1. Global command: "New Patient" (can close current workflow or start fresh)
  if (/^(?:please\s+)?new\s+patient\b/i.test(trimmed)) {
    const fresh = createInitialVoiceState();
    fresh.stage = 'PATIENT_REGISTRATION';
    fresh.activeField = 'fullName';
    const ev: ParsedCommandEvent = {
      timestamp: now,
      rawText: trimmed,
      commandType: 'NEW_PATIENT',
      accepted: true,
      message: 'Started new patient registration session (workspace cleared).',
    };
    fresh.commandHistory = [ev];
    return {
      nextState: fresh,
      events: [ev],
      actionRequested: 'NEW_PATIENT_RESET',
      dictationAppended: '',
    };
  }

  // 2. Global workflow command during dictation/setup: "Save Report"
  if (/^(?:please\s+)?(?:save\s+report|finalize\s+report|generate\s+report)\.?$/i.test(trimmed)) {
    if (!nextState.patientId) {
      const ev: ParsedCommandEvent = {
        timestamp: now,
        rawText: trimmed,
        commandType: 'SAVE_REPORT',
        accepted: false,
        message: 'Cannot save report: register and save a patient first.',
      };
      nextState.commandHistory.push(ev);
      return {
        nextState,
        events: [ev],
        actionRequested: 'NONE',
        dictationAppended: '',
        validationError: ev.message,
      };
    }
    const ev: ParsedCommandEvent = {
      timestamp: now,
      rawText: trimmed,
      commandType: 'SAVE_REPORT',
      accepted: true,
      message: 'Finalizing dictation, generating structured AI report, and running clinical validation.',
    };
    nextState.commandHistory.push(ev);
    return {
      nextState,
      events: [ev],
      actionRequested: 'SAVE_REPORT',
      dictationAppended: '',
    };
  }

  // 3. Guardrail: While in DICTATING_FINDINGS, ordinary clinical speech MUST NOT trigger registration commands!
  if (nextState.stage === 'DICTATING_FINDINGS') {
    // Allow explicit "Save Report" even at the end of a dictated sentence (e.g. "...normal study. Save Report")
    const trailingSave = trimmed.match(/^(.*?(?:\.)?)(?:\s+|[,;]+\s*)(?:save\s+report|finalize\s+report)\.?$/i);
    if (trailingSave) {
      const clinicalPart = trailingSave[1].trim();
      if (clinicalPart) {
        nextState.dictationText = nextState.dictationText
          ? `${nextState.dictationText} ${clinicalPart}`
          : clinicalPart;
        dictationAppended = clinicalPart;
      }
      const ev: ParsedCommandEvent = {
        timestamp: now,
        rawText: trimmed,
        commandType: 'SAVE_REPORT',
        accepted: true,
        message: 'Appended final dictation and triggered Save Report pipeline.',
      };
      nextState.commandHistory.push(ev);
      return {
        nextState,
        events: [ev],
        actionRequested: 'SAVE_REPORT',
        dictationAppended,
      };
    }

    nextState.dictationText = nextState.dictationText
      ? `${nextState.dictationText} ${trimmed}`
      : trimmed;
    dictationAppended = trimmed;
    return {
      nextState,
      events: [],
      actionRequested: 'NONE',
      dictationAppended,
    };
  }

  // 4. "Start Report" (allowed after patient is saved, or transitions from registration if saved)
  if (/^(?:please\s+)?start\s+report\b/i.test(trimmed)) {
    if (!nextState.patientId) {
      const ev: ParsedCommandEvent = {
        timestamp: now,
        rawText: trimmed,
        commandType: 'START_REPORT',
        accepted: false,
        message: 'Patient must be saved before starting a report. Say "Save Patient" first.',
      };
      nextState.commandHistory.push(ev);
      return {
        nextState,
        events: [ev],
        actionRequested: 'NONE',
        dictationAppended: '',
        validationError: ev.message,
      };
    }

    nextState.draftExam = inferExamFromUtterance(trimmed, nextState.draftExam);
    if (!nextState.draftExam.referringDoctor && nextState.draftPatient.referringDoctor) {
      nextState.draftExam.referringDoctor = nextState.draftPatient.referringDoctor;
    }
    if (!nextState.draftExam.clinicalIndication && nextState.draftPatient.clinicalHistory) {
      nextState.draftExam.clinicalIndication = nextState.draftPatient.clinicalHistory;
    }
    nextState.stage = 'DICTATING_FINDINGS';
    const ev: ParsedCommandEvent = {
      timestamp: now,
      rawText: trimmed,
      commandType: 'START_REPORT',
      accepted: true,
      message: `Started ${nextState.draftExam.specialty} (${nextState.draftExam.modality}) examination & dictation.`,
    };
    nextState.commandHistory.push(ev);
    return {
      nextState,
      events: [ev],
      actionRequested: 'START_REPORT',
      dictationAppended: '',
    };
  }

  // 5. Patient registration & confirmation stage parsing
  if (nextState.stage === 'IDLE') {
    nextState.stage = 'PATIENT_REGISTRATION';
  }

  // Split multi-clause utterances when separated by semicolon, newline, or comma followed by a known command keyword
  const clauses = trimmed
    .split(/(?:[;\n]+|,\s*(?=(?:patient\s+|referring\s+|clinical\s+|change\s+|save\s+|confirm\b|don'?t\s+know|unknown\b|age\s+is\b|sex\s+is\b|gender\s+is\b|dob\s+is\b|date\s+of\s+birth|address\s+is\b|phone\s+is\b|name\s+is\b)))/i)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    // 5a. "Don't Know" / "Unknown" -> sets currently activeField to SQL NULL
    if (/^(?:i\s+)?(?:don'?t\s+know|do\s+not\s+know|unknown|not\s+known)\.?$/i.test(clause)) {
      const target = nextState.activeField || 'clinicalHistory';
      if (target === 'fullName') {
        const ev: ParsedCommandEvent = {
          timestamp: now,
          rawText: clause,
          commandType: 'DONT_KNOW',
          field: target,
          accepted: false,
          message: 'Patient Name is required and cannot be set to NULL.',
        };
        events.push(ev);
        validationError = ev.message;
        continue;
      }
      (nextState.draftPatient as unknown as Record<string, unknown>)[target] = null;
      if (!nextState.draftPatient.unknownFields.includes(target)) {
        nextState.draftPatient.unknownFields.push(target);
      }
      const nextF = nextUnsetField(nextState.draftPatient, target);
      nextState.activeField = nextF;
      const ev: ParsedCommandEvent = {
        timestamp: now,
        rawText: clause,
        commandType: 'SET_NULL_UNKNOWN',
        field: target,
        value: null,
        accepted: true,
        message: `Marked ${target} as SQL NULL (Unknown).`,
      };
      events.push(ev);
      continue;
    }

    // 5b. "Change Patient [Field] to [Value]"
    const changeMatch = clause.match(
      /^(?:please\s+)?change\s+(?:patient\s+)?(name|age|dob|date\s+of\s+birth|sex|gender|phone|mobile|address|referring\s+doctor|doctor|clinical\s+history|history)\s+(?:to|as|=)\s+(.+)$/i,
    );
    if (changeMatch) {
      const fieldKey = mapSpokenFieldName(changeMatch[1]);
      if (fieldKey) {
        const res = setPatientField(nextState.draftPatient, fieldKey, changeMatch[2]);
        if (res.ok) {
          nextState.activeField = nextUnsetField(nextState.draftPatient, fieldKey);
          if (nextState.stage === 'AWAITING_PATIENT_CONFIRMATION') {
            readBackSummary = buildReadBackSummary(nextState.draftPatient);
          }
          events.push({
            timestamp: now,
            rawText: clause,
            commandType: 'CHANGE_FIELD',
            field: fieldKey,
            value: res.displayValue,
            accepted: true,
            message: `Updated ${fieldKey} to ${res.displayValue === null ? 'NULL (Unknown)' : res.displayValue}.`,
          });
        } else {
          validationError = res.error;
          events.push({
            timestamp: now,
            rawText: clause,
            commandType: 'CHANGE_FIELD',
            field: fieldKey,
            accepted: false,
            message: res.error || 'Invalid value',
          });
        }
        continue;
      }
    }

    // 5c. "Save Patient" / "Confirm Patient" / "Confirm Details"
    if (/^(?:please\s+)?(?:save\s+patient|confirm\s+patient|confirm\s+details|confirm|yes\s+save|yes\s+confirm)\.?$/i.test(clause)) {
      if (!nextState.draftPatient.fullName) {
        validationError = 'Patient Name is required before saving.';
        events.push({
          timestamp: now,
          rawText: clause,
          commandType: 'SAVE_PATIENT',
          accepted: false,
          message: validationError,
        });
        continue;
      }

      const isExplicitConfirm = /^(?:confirm|yes)/i.test(clause);
      if (nextState.stage !== 'AWAITING_PATIENT_CONFIRMATION' && !isExplicitConfirm) {
        nextState.stage = 'AWAITING_PATIENT_CONFIRMATION';
        readBackSummary = buildReadBackSummary(nextState.draftPatient);
        actionRequested = 'REQUEST_PATIENT_CONFIRMATION';
        events.push({
          timestamp: now,
          rawText: clause,
          commandType: 'REQUEST_CONFIRMATION',
          accepted: true,
          message: 'Patient details captured. Awaiting specialist confirmation.',
        });
      } else {
        actionRequested = 'SAVE_PATIENT';
        events.push({
          timestamp: now,
          rawText: clause,
          commandType: 'SAVE_PATIENT',
          accepted: true,
          message: 'Patient details confirmed. Saving patient record to SQL Server.',
        });
      }
      continue;
    }

    // 5d. Direct field commands (both colon format and natural phrasing)
    const fieldPatterns: Array<{ field: PatientFieldKey; regex: RegExp }> = [
      {
        field: 'fullName',
        regex: /^(?:patient\s+name\s*(?:is|:)|the\s+patient(?:'s)?\s+name\s+is|name\s*(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'ageYears',
        regex: /^(?:patient\s+age\s*(?:is|:)|age\s*(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'dateOfBirth',
        regex: /^(?:patient\s+(?:dob|date\s+of\s+birth)\s*(?:is|:)|(?:dob|date\s+of\s+birth)\s*(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'sex',
        regex: /^(?:patient\s+(?:sex|gender)\s*(?:is|:)|(?:sex|gender)\s*(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'phone',
        regex: /^(?:patient\s+(?:phone|mobile|contact)\s*(?:number\s*)?(?:is|:)|(?:phone|mobile)\s*(?:number\s*)?(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'address',
        regex: /^(?:patient\s+address\s*(?:is|:)|address\s*(?:is|:))\s*(.+)$/i,
      },
      {
        field: 'referringDoctor',
        regex: /^(?:referring\s+doctor\s*(?:is|:)|referred\s+by(?:\s+doctor)?\s*(?:is|:)?)\s*(.+)$/i,
      },
      {
        field: 'clinicalHistory',
        regex: /^(?:clinical\s+history\s*(?:is|:)|history\s*(?:is|:))\s*(.+)$/i,
      },
    ];

    let matched = false;
    for (const { field, regex } of fieldPatterns) {
      const m = clause.match(regex);
      if (m) {
        matched = true;
        const res = setPatientField(nextState.draftPatient, field, m[1]);
        if (res.ok) {
          nextState.activeField = nextUnsetField(nextState.draftPatient, field);
          events.push({
            timestamp: now,
            rawText: clause,
            commandType: `SET_${field.toUpperCase()}`,
            field,
            value: res.displayValue,
            accepted: true,
            message:
              res.displayValue === null
                ? `Set ${field} to SQL NULL (Unknown).`
                : `Captured ${field}: ${res.displayValue}`,
          });
        } else {
          validationError = res.error;
          events.push({
            timestamp: now,
            rawText: clause,
            commandType: `SET_${field.toUpperCase()}`,
            field,
            accepted: false,
            message: res.error || 'Invalid field value',
          });
        }
        break;
      }
    }

    if (!matched) {
      events.push({
        timestamp: now,
        rawText: clause,
        commandType: 'UNRECOGNIZED_IN_REGISTRATION',
        accepted: false,
        message: `Unrecognized registration command "${clause}". Say e.g. "Patient Name: ...", "Patient Age: 45", or "Don't Know".`,
      });
    }
  }

  nextState.commandHistory.push(...events);
  return {
    nextState,
    events,
    actionRequested,
    dictationAppended,
    readBackSummary,
    validationError,
  };
}
