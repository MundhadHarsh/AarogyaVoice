export type UserRole = 'Admin' | 'Radiologist' | 'Pathologist';

export interface User {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  registrationNo: string | null;
  qualification?: string | null;
  signaturePath?: string | null;
}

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
  dateOfBirth: string | null;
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

export interface CommandEvent {
  timestamp: string;
  rawText: string;
  commandType: string;
  field?: string;
  value?: string | number | null;
  accepted: boolean;
  message: string;
}

export interface ClinicalWarning {
  severity: 'info' | 'warning' | 'critical';
  code: string;
  message: string;
  section?: string;
}

export interface PDFTemplate {
  Id: number;
  Name: string;
  LayoutType: 'Standard' | 'Detailed' | 'Compact' | 'Letterhead';
  CentreName: string;
  CentreAddress: string | null;
  CentrePhone: string | null;
  RegistrationDetails: string | null;
  HeaderText: string | null;
  FooterText: string | null;
  LogoPath: string | null;
  SignatureLabel: string | null;
  IncludeSectionsJson: string;
  IsDefault: boolean;
}
