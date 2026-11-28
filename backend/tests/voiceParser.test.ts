import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialVoiceState,
  parseVoiceUtterance,
} from '../src/services/voiceParser.js';
import { validateClinicalReport } from '../src/services/geminiService.js';

test('VoiceParser: recognizes natural phrasing, colon commands, Don\'t Know -> NULL, and Change Patient commands', () => {
  let state = createInitialVoiceState();

  let res = parseVoiceUtterance(state, 'New Patient');
  assert.equal(res.actionRequested, 'NEW_PATIENT_RESET');
  state = res.nextState;
  assert.equal(state.stage, 'PATIENT_REGISTRATION');
  assert.equal(state.activeField, 'fullName');

  res = parseVoiceUtterance(state, 'patient name is Harsh Mundhada');
  state = res.nextState;
  assert.equal(state.draftPatient.fullName, 'Harsh Mundhada');
  assert.equal(state.activeField, 'ageYears');

  res = parseVoiceUtterance(state, 'age is 45 years');
  state = res.nextState;
  assert.equal(state.draftPatient.ageYears, 45);
  assert.equal(state.activeField, 'dateOfBirth');

  // "Don't Know" sets currently requested field (dateOfBirth) to SQL NULL and records it in unknownFields
  res = parseVoiceUtterance(state, "Don't Know");
  state = res.nextState;
  assert.equal(state.draftPatient.dateOfBirth, null);
  assert.ok(state.draftPatient.unknownFields.includes('dateOfBirth'));
  assert.equal(state.activeField, 'sex');

  res = parseVoiceUtterance(state, 'Patient Sex: Male');
  state = res.nextState;
  assert.equal(state.draftPatient.sex, 'Male');

  res = parseVoiceUtterance(state, 'Change Patient Age to 46');
  state = res.nextState;
  assert.equal(state.draftPatient.ageYears, 46);

  // First Save Patient triggers read-back confirmation
  res = parseVoiceUtterance(state, 'Save Patient');
  state = res.nextState;
  assert.equal(res.actionRequested, 'REQUEST_PATIENT_CONFIRMATION');
  assert.equal(state.stage, 'AWAITING_PATIENT_CONFIRMATION');
  assert.ok(res.readBackSummary?.includes('Harsh Mundhada'));
  assert.ok(res.readBackSummary?.includes('Unknown (NULL)'));

  // Confirming triggers SAVE_PATIENT
  res = parseVoiceUtterance(state, 'Confirm');
  assert.equal(res.actionRequested, 'SAVE_PATIENT');
});

test('VoiceParser: ordinary clinical dictation MUST NOT trigger registration commands during DICTATING_FINDINGS', () => {
  let state = createInitialVoiceState();
  state.patientId = 101;
  state.patientCode = 'VR-2026-0101';
  state.stage = 'PATIENT_REGISTRATION';

  let res = parseVoiceUtterance(state, 'Start Report CT Chest');
  state = res.nextState;
  assert.equal(res.actionRequested, 'START_REPORT');
  assert.equal(state.stage, 'DICTATING_FINDINGS');
  assert.equal(state.draftExam.specialty, 'Radiology');
  assert.equal(state.draftExam.modality, 'CT');

  // Dictate sentences containing phrases that look like registration keywords
  const clinicalSentence =
    "Patient age is consistent with degenerative spine changes. Referring doctor is concerned about infection. Clinical history: none. Don't know if prior scan exists.";
  res = parseVoiceUtterance(state, clinicalSentence);
  state = res.nextState;

  assert.equal(res.actionRequested, 'NONE');
  assert.equal(res.events.length, 0);
  assert.equal(state.draftPatient.ageYears, null);
  assert.equal(state.draftPatient.referringDoctor, null);
  assert.equal(state.draftPatient.clinicalHistory, null);
  assert.equal(state.dictationText, clinicalSentence);

  // Trailing Save Report finishes dictation and triggers report generation
  res = parseVoiceUtterance(state, 'No pleural effusion seen. Save Report');
  assert.equal(res.actionRequested, 'SAVE_REPORT');
  assert.equal(res.dictationAppended, 'No pleural effusion seen.');
});

test('Clinical Validator: detects laterality contradiction, missing sections, and uncertain terms', () => {
  const warnings = validateClinicalReport({
    specialty: 'Radiology',
    content: {
      technique: 'NCCT',
      clinicalIndication: 'Right flank pain',
      findings: 'Left renal calculus measuring 6 mm with mild hydronephrosis.',
      impression: 'Possibly left ureteric stone; cannot exclude passage.',
      recommendations: '',
    },
    bodyPartOrSpecimen: 'Right Kidney',
    clinicalIndication: 'Right flank pain',
    patientUnknownFields: ['referringDoctor'],
  });

  const codes = warnings.map((w) => w.code);
  assert.ok(codes.includes('LATERALITY_CONTRADICTION'));
  assert.ok(codes.includes('UNCERTAIN_TERMINOLOGY'));
  assert.ok(codes.includes('MISSING_RECOMMENDATIONS'));
  assert.ok(codes.includes('PATIENT_NULL_FIELDS'));
});
