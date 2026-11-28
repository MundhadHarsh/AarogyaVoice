-- Seed default PDF Templates and sample clinical records (idempotent)
-- Note: Password hashes for demo users are seeded/updated by backend/src/db/seed.ts using bcryptjs,
-- or you can run this SQL file directly for standalone SQL seeding.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.PDFTemplates WHERE Name = 'Standard Clinical A4')
BEGIN
    INSERT INTO dbo.PDFTemplates (Name, LayoutType, CentreName, CentreAddress, CentrePhone, RegistrationDetails, HeaderText, FooterText, SignatureLabel, IncludeSectionsJson, IsDefault)
    VALUES
    (
        'Standard Clinical A4',
        'Standard',
        'Aarogya Diagnostics & Imaging Centre',
        '42, MG Road, Indiranagar, Bengaluru, Karnataka 560038',
        '+91 80 4123 8900',
        'Reg. No: KA/BLR/DIAG/2026/0841 | NABL Accredited | PCPNDT Reg: BLR-8821',
        'CONFIDENTIAL DIAGNOSTIC REPORT',
        'This report is electronically validated. Clinical correlation is advised.',
        'Consultant Specialist',
        '["technique","clinicalIndication","findings","impression","recommendations","specimenDetails","grossExamination","microscopicExamination","diagnosis","comments"]',
        1
    ),
    (
        'Detailed Academic & Audit A4',
        'Detailed',
        'Aarogya Diagnostics & Imaging Centre',
        '42, MG Road, Indiranagar, Bengaluru, Karnataka 560038',
        '+91 80 4123 8900',
        'Reg. No: KA/BLR/DIAG/2026/0841 | NABL Accredited | ISO 15189:2022',
        'COMPREHENSIVE CLINICAL DIAGNOSTIC REPORT (WITH VALIDATION & AUDIT METADATA)',
        'End of Report — Full version history and dictation audit preserved in LIS.',
        'Senior Consultant & Reporting Specialist',
        '["technique","clinicalIndication","findings","impression","recommendations","specimenDetails","grossExamination","microscopicExamination","diagnosis","comments"]',
        0
    ),
    (
        'Compact Summary A4',
        'Compact',
        'Aarogya Diagnostics & Imaging Centre',
        '42, MG Road, Indiranagar, Bengaluru, Karnataka 560038',
        '+91 80 4123 8900',
        'Reg. No: KA/BLR/DIAG/2026/0841',
        'DIAGNOSTIC SUMMARY',
        'Please correlate clinically.',
        'Authorized Signatory',
        '["clinicalIndication","findings","impression","diagnosis","comments"]',
        0
    ),
    (
        'Official Letterhead A4',
        'Letterhead',
        'Aarogya Diagnostics & Imaging Centre',
        '42, MG Road, Indiranagar, Bengaluru, Karnataka 560038',
        '+91 80 4123 8900',
        'Reg. No: KA/BLR/DIAG/2026/0841 | NABL & NABH Certified Centre',
        'Printed on Official Diagnostic Centre Letterhead',
        '24x7 Helpline: +91 80 4123 8999 | reports@aarogyadiagnostics.in',
        'Head of Department / Reporting Doctor',
        '["technique","clinicalIndication","findings","impression","recommendations","specimenDetails","grossExamination","microscopicExamination","diagnosis","comments"]',
        0
    );
END
GO
