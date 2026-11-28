import bcrypt from 'bcryptjs';
import { closePool, getPool, sql, withTransaction } from './pool.js';

/** Seeds default users, PDF templates, and realistic Indian diagnostic centre clinical records. */
export async function runSeed(): Promise<void> {
  await getPool();

  await withTransaction(async (tx) => {
    const usersToSeed = [
      {
        email: 'admin@aarogyadiagnostics.in',
        password: 'Password123!',
        fullName: 'Dr. Vikram Deshmukh',
        role: 'Admin',
        registrationNo: 'MMC-2010-04412',
        qualification: 'MD (Radiodiagnosis), Medical Director',
      },
      {
        email: 'radiologist@aarogyadiagnostics.in',
        password: 'Password123!',
        fullName: 'Dr. Ananya Kulkarni',
        role: 'Radiologist',
        registrationNo: 'KMC-2016-89124',
        qualification: 'MD, DNB (Radiodiagnosis)',
      },
      {
        email: 'pathologist@aarogyadiagnostics.in',
        password: 'Password123!',
        fullName: 'Dr. Rajeshwar Nair',
        role: 'Pathologist',
        registrationNo: 'KMC-2014-67210',
        qualification: 'MD (Pathology), FRCPath',
      },
    ];

    const userIds: Record<string, number> = {};

    for (const u of usersToSeed) {
      const hash = await bcrypt.hash(u.password, 10);
      const checkReq = new sql.Request(tx);
      checkReq.input('Email', sql.NVarChar(255), u.email);
      const existing = await checkReq.query<{ Id: number }>(
        'SELECT Id FROM dbo.Users WHERE Email = @Email',
      );
      if (existing.recordset.length > 0) {
        userIds[u.role] = existing.recordset[0].Id;
      } else {
        const insReq = new sql.Request(tx);
        insReq.input('Email', sql.NVarChar(255), u.email);
        insReq.input('PasswordHash', sql.NVarChar(255), hash);
        insReq.input('FullName', sql.NVarChar(200), u.fullName);
        insReq.input('Role', sql.NVarChar(30), u.role);
        insReq.input('RegistrationNo', sql.NVarChar(100), u.registrationNo);
        insReq.input('Qualification', sql.NVarChar(200), u.qualification);
        const inserted = await insReq.query<{ Id: number }>(`
          INSERT INTO dbo.Users (Email, PasswordHash, FullName, Role, RegistrationNo, Qualification)
          OUTPUT INSERTED.Id
          VALUES (@Email, @PasswordHash, @FullName, @Role, @RegistrationNo, @Qualification)
        `);
        userIds[u.role] = inserted.recordset[0].Id;
      }
    }

    const tmplCheck = await new sql.Request(tx).query<{ Cnt: number }>(
      'SELECT COUNT(*) AS Cnt FROM dbo.PDFTemplates',
    );
    let defaultTemplateId: number;
    if (tmplCheck.recordset[0].Cnt === 0) {
      const templates = [
        {
          name: 'Standard Clinical A4',
          layoutType: 'Standard',
          centreName: 'Aarogya Diagnostics & Imaging Centre',
          centreAddress: '42, 100 Feet Road, Indiranagar, Bengaluru, Karnataka 560038',
          centrePhone: '+91 80 4123 8900',
          regDetails: 'Reg. No: KA/BLR/DIAG/2026/0841 | NABL Accredited | PCPNDT: BLR-8821',
          headerText: 'CONFIDENTIAL CLINICAL DIAGNOSTIC REPORT',
          footerText: 'Electronically validated clinical report. Please correlate with clinical findings.',
          signatureLabel: 'Consultant Reporting Specialist',
          sections: [
            'technique', 'clinicalIndication', 'findings', 'impression', 'recommendations',
            'specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments',
          ],
          isDefault: true,
        },
        {
          name: 'Detailed Academic & Audit A4',
          layoutType: 'Detailed',
          centreName: 'Aarogya Diagnostics & Imaging Centre',
          centreAddress: '42, 100 Feet Road, Indiranagar, Bengaluru, Karnataka 560038',
          centrePhone: '+91 80 4123 8900',
          regDetails: 'Reg. No: KA/BLR/DIAG/2026/0841 | NABL ISO 15189:2022',
          headerText: 'COMPREHENSIVE DIAGNOSTIC REPORT WITH VALIDATION METADATA',
          footerText: 'Versioned clinical record archived in hospital LIS.',
          signatureLabel: 'Senior Consultant & Head of Department',
          sections: [
            'technique', 'clinicalIndication', 'findings', 'impression', 'recommendations',
            'specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments',
          ],
          isDefault: false,
        },
        {
          name: 'Compact Summary A4',
          layoutType: 'Compact',
          centreName: 'Aarogya Diagnostics & Imaging Centre',
          centreAddress: '42, 100 Feet Road, Indiranagar, Bengaluru, Karnataka 560038',
          centrePhone: '+91 80 4123 8900',
          regDetails: 'Reg. No: KA/BLR/DIAG/2026/0841',
          headerText: 'DIAGNOSTIC SUMMARY',
          footerText: 'Clinical correlation advised.',
          signatureLabel: 'Reporting Specialist',
          sections: ['clinicalIndication', 'findings', 'impression', 'diagnosis', 'comments'],
          isDefault: false,
        },
        {
          name: 'Official Letterhead A4',
          layoutType: 'Letterhead',
          centreName: 'Aarogya Diagnostics & Imaging Centre',
          centreAddress: '42, 100 Feet Road, Indiranagar, Bengaluru, Karnataka 560038',
          centrePhone: '+91 80 4123 8900',
          regDetails: 'NABL & NABH Certified Centre | Reg: KA/BLR/DIAG/2026/0841',
          headerText: 'Official Diagnostic Centre Letterhead',
          footerText: '24x7 Helpline: +91 80 4123 8999 | reports@aarogyadiagnostics.in',
          signatureLabel: 'Authorized Medical Signatory',
          sections: [
            'technique', 'clinicalIndication', 'findings', 'impression', 'recommendations',
            'specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments',
          ],
          isDefault: false,
        },
      ];

      let firstId = 1;
      for (const t of templates) {
        const tReq = new sql.Request(tx);
        tReq.input('Name', sql.NVarChar(150), t.name);
        tReq.input('LayoutType', sql.NVarChar(30), t.layoutType);
        tReq.input('CentreName', sql.NVarChar(200), t.centreName);
        tReq.input('CentreAddress', sql.NVarChar(500), t.centreAddress);
        tReq.input('CentrePhone', sql.NVarChar(100), t.centrePhone);
        tReq.input('RegistrationDetails', sql.NVarChar(300), t.regDetails);
        tReq.input('HeaderText', sql.NVarChar(500), t.headerText);
        tReq.input('FooterText', sql.NVarChar(500), t.footerText);
        tReq.input('SignatureLabel', sql.NVarChar(200), t.signatureLabel);
        tReq.input('IncludeSectionsJson', sql.NVarChar(sql.MAX), JSON.stringify(t.sections));
        tReq.input('IsDefault', sql.Bit, t.isDefault ? 1 : 0);
        tReq.input('CreatedByUserId', sql.Int, userIds.Admin);
        const ins = await tReq.query<{ Id: number }>(`
          INSERT INTO dbo.PDFTemplates (Name, LayoutType, CentreName, CentreAddress, CentrePhone, RegistrationDetails, HeaderText, FooterText, SignatureLabel, IncludeSectionsJson, IsDefault, CreatedByUserId)
          OUTPUT INSERTED.Id
          VALUES (@Name, @LayoutType, @CentreName, @CentreAddress, @CentrePhone, @RegistrationDetails, @HeaderText, @FooterText, @SignatureLabel, @IncludeSectionsJson, @IsDefault, @CreatedByUserId)
        `);
        if (t.isDefault) firstId = ins.recordset[0].Id;
      }
      defaultTemplateId = firstId;
    } else {
      const def = await new sql.Request(tx).query<{ Id: number }>(
        'SELECT TOP 1 Id FROM dbo.PDFTemplates ORDER BY IsDefault DESC, Id ASC',
      );
      defaultTemplateId = def.recordset[0].Id;
    }

    const patCount = await new sql.Request(tx).query<{ Cnt: number }>(
      'SELECT COUNT(*) AS Cnt FROM dbo.Patients',
    );

    if (patCount.recordset[0].Cnt === 0) {
      const samplePatients = [
        {
          code: 'VR-2026-0001',
          fullName: 'Ramesh Krishnamurthy',
          ageYears: 58,
          dob: '1968-03-14',
          sex: 'Male',
          phone: '+91 98450 22110',
          address: '18, Jayanagar 4th Block, Bengaluru',
          referringDoctor: 'Dr. Suresh Hegde',
          clinicalHistory: 'Persistent dry cough and mild exertional dyspnoea for 3 weeks. Non-smoker.',
          unknownFields: [] as string[],
        },
        {
          code: 'VR-2026-0002',
          fullName: 'Meenakshi Sundaram',
          ageYears: 44,
          dob: null,
          sex: 'Female',
          phone: '+91 99001 44552',
          address: 'Banjara Hills Road No 12, Hyderabad',
          referringDoctor: 'Dr. Kavitha Reddy',
          clinicalHistory: 'Palpable right breast lump noticed 2 months ago, firm and mobile.',
          unknownFields: ['dateOfBirth'],
        },
        {
          code: 'VR-2026-0003',
          fullName: 'Arvind Deshpande',
          ageYears: 36,
          dob: '1990-08-22',
          sex: 'Male',
          phone: null,
          address: 'Kothrud, Pune, Maharashtra',
          referringDoctor: null,
          clinicalHistory: 'Acute right-sided headache following minor fall.',
          unknownFields: ['referringDoctor'],
        },
      ];

      const patientIds: number[] = [];
      for (const p of samplePatients) {
        const pReq = new sql.Request(tx);
        pReq.input('PatientCode', sql.NVarChar(40), p.code);
        pReq.input('FullName', sql.NVarChar(200), p.fullName);
        pReq.input('AgeYears', sql.Int, p.ageYears);
        pReq.input('DateOfBirth', sql.Date, p.dob);
        pReq.input('Sex', sql.NVarChar(20), p.sex);
        pReq.input('Phone', sql.NVarChar(30), p.phone);
        pReq.input('Address', sql.NVarChar(500), p.address);
        pReq.input('ReferringDoctor', sql.NVarChar(200), p.referringDoctor);
        pReq.input('ClinicalHistory', sql.NVarChar(sql.MAX), p.clinicalHistory);
        pReq.input('UnknownFieldsJson', sql.NVarChar(sql.MAX), JSON.stringify(p.unknownFields));
        pReq.input('CreatedByUserId', sql.Int, userIds.Radiologist);
        const ins = await pReq.query<{ Id: number }>(`
          INSERT INTO dbo.Patients (PatientCode, FullName, AgeYears, DateOfBirth, Sex, Phone, Address, ReferringDoctor, ClinicalHistory, UnknownFieldsJson, CreatedByUserId)
          OUTPUT INSERTED.Id
          VALUES (@PatientCode, @FullName, @AgeYears, @DateOfBirth, @Sex, @Phone, @Address, @ReferringDoctor, @ClinicalHistory, @UnknownFieldsJson, @CreatedByUserId)
        `);
        patientIds.push(ins.recordset[0].Id);
      }

      // Seed 3 examinations + reports (Approved, PendingReview, Draft)
      const exams = [
        {
          examCode: 'EX-2026-0001',
          patientId: patientIds[0],
          specialty: 'Radiology',
          examType: 'HRCT Thorax Plain',
          modality: 'CT',
          bodyPart: 'Chest / Thorax',
          referringDoctor: 'Dr. Suresh Hegde',
          clinicalIndication: 'Persistent dry cough and mild exertional dyspnoea for 3 weeks.',
          status: 'Completed',
          specialistId: userIds.Radiologist,
          reportCode: 'RPT-2026-0001',
          reportStatus: 'Approved',
          approvedBy: userIds.Radiologist,
          content: {
            technique: 'Non-contrast high-resolution computed tomography (HRCT) of the thorax acquired in suspended full inspiration with 1 mm thin-slice reconstructions in lung and mediastinal windows.',
            clinicalIndication: '58-year-old male with persistent dry cough and mild exertional dyspnoea for 3 weeks.',
            findings: 'Both lung fields are clear. No focal consolidation, ground-glass opacity, cavitation, or pleural effusion. Tracheobronchial tree is patent. Heart size is normal. Mediastinal vascular structures are unremarkable without significant hilar or mediastinal lymphadenopathy. Visualized thoracic skeleton shows mild degenerative changes.',
            impression: 'Normal HRCT thorax study. No acute pulmonary parenchymal abnormality or pleural effusion.',
            recommendations: 'Correlate with pulmonary function tests and clinical evaluation.',
          },
          warnings: [],
        },
        {
          examCode: 'EX-2026-0002',
          patientId: patientIds[1],
          specialty: 'Pathology',
          examType: 'Tru-Cut Core Needle Biopsy',
          modality: 'Biopsy',
          bodyPart: 'Right Breast (Upper Outer Quadrant)',
          referringDoctor: 'Dr. Kavitha Reddy',
          clinicalIndication: 'Palpable firm mobile lump in right breast, BI-RADS IV on sonomammography.',
          status: 'InProgress',
          specialistId: userIds.Pathologist,
          reportCode: 'RPT-2026-0002',
          reportStatus: 'PendingReview',
          approvedBy: null,
          content: {
            specimenDetails: 'Received in 10% neutral buffered formalin: four greyish-white linear core needle biopsy tissue bits from right breast upper outer quadrant, measuring 1.2 cm to 1.6 cm in length.',
            grossExamination: 'Four linear pale-white cores submitted entirely in cassette A1.',
            microscopicExamination: 'Sections show benign breast lobules and ducts surrounded by proliferating cellular stroma compressing the ducts into slit-like spaces (intracanalicular and pericanalicular patterns). No cellular atypia, necrosis, or invasive malignancy seen.',
            diagnosis: 'Right breast core biopsy: Features consistent with Fibroadenoma. Negative for malignancy.',
            comments: 'Correlate with clinical and radiological (BIRADS) findings. If clinical suspicion persists, excision biopsy may be considered.',
          },
          warnings: [
            {
              severity: 'info',
              code: 'CLINICAL_CORRELATION',
              message: 'BI-RADS IV imaging discordance check recommended during specialist review before approval.',
            },
          ],
        },
        {
          examCode: 'EX-2026-0003',
          patientId: patientIds[2],
          specialty: 'Radiology',
          examType: 'NCCT Brain',
          modality: 'CT',
          bodyPart: 'Brain / Head',
          referringDoctor: null,
          clinicalIndication: 'Acute right-sided headache following minor fall.',
          status: 'InProgress',
          specialistId: userIds.Radiologist,
          reportCode: 'RPT-2026-0003',
          reportStatus: 'Draft',
          approvedBy: null,
          content: {
            technique: 'Non-contrast axial CT sections of the brain obtained from skull base to vertex.',
            clinicalIndication: 'Acute right-sided headache following minor fall.',
            findings: 'No acute intracranial haemorrhage, midline shift, or mass effect. Ventricular system is normal in calibre. Subtle scalp soft tissue swelling noted over the right parietal region. Underlying calvarium shows no displaced fracture.',
            impression: 'No acute intracranial haemorrhage or calvarial fracture. Mild right parietal scalp haematoma.',
            recommendations: 'Clinical observation for 24 hours; return if neurological symptoms develop.',
          },
          warnings: [
            {
              severity: 'warning',
              code: 'MISSING_REFERRER',
              message: 'Referring doctor is SQL NULL (Unknown). Verify if self-referred or update before approval.',
            },
          ],
        },
      ];

      for (const ex of exams) {
        const exReq = new sql.Request(tx);
        exReq.input('ExamCode', sql.NVarChar(40), ex.examCode);
        exReq.input('PatientId', sql.Int, ex.patientId);
        exReq.input('Specialty', sql.NVarChar(30), ex.specialty);
        exReq.input('ExaminationType', sql.NVarChar(200), ex.examType);
        exReq.input('Modality', sql.NVarChar(40), ex.modality);
        exReq.input('BodyPartOrSpecimen', sql.NVarChar(200), ex.bodyPart);
        exReq.input('ReferringDoctor', sql.NVarChar(200), ex.referringDoctor);
        exReq.input('ClinicalIndication', sql.NVarChar(sql.MAX), ex.clinicalIndication);
        exReq.input('Status', sql.NVarChar(30), ex.status);
        exReq.input('AssignedSpecialistId', sql.Int, ex.specialistId);
        const insEx = await exReq.query<{ Id: number }>(`
          INSERT INTO dbo.Examinations (ExamCode, PatientId, Specialty, ExaminationType, Modality, BodyPartOrSpecimen, ReferringDoctor, ClinicalIndication, Status, AssignedSpecialistId)
          OUTPUT INSERTED.Id
          VALUES (@ExamCode, @PatientId, @Specialty, @ExaminationType, @Modality, @BodyPartOrSpecimen, @ReferringDoctor, @ClinicalIndication, @Status, @AssignedSpecialistId)
        `);
        const examId = insEx.recordset[0].Id;

        const rReq = new sql.Request(tx);
        rReq.input('ReportCode', sql.NVarChar(40), ex.reportCode);
        rReq.input('PatientId', sql.Int, ex.patientId);
        rReq.input('ExaminationId', sql.Int, examId);
        rReq.input('PDFTemplateId', sql.Int, defaultTemplateId);
        rReq.input('Specialty', sql.NVarChar(30), ex.specialty);
        rReq.input('Status', sql.NVarChar(30), ex.reportStatus);
        rReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(ex.content));
        rReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(ex.warnings));
        rReq.input('CreatedByUserId', sql.Int, ex.specialistId);
        rReq.input('ApprovedByUserId', sql.Int, ex.approvedBy);
        rReq.input('ApprovedAt', sql.DateTime2, ex.approvedBy ? new Date() : null);

        const insRpt = await rReq.query<{ Id: number }>(`
          INSERT INTO dbo.Reports (ReportCode, PatientId, ExaminationId, PDFTemplateId, Specialty, Status, StructuredContentJson, ValidationWarningsJson, CurrentVersion, CreatedByUserId, ApprovedByUserId, ApprovedAt)
          OUTPUT INSERTED.Id
          VALUES (@ReportCode, @PatientId, @ExaminationId, @PDFTemplateId, @Specialty, @Status, @StructuredContentJson, @ValidationWarningsJson, 1, @CreatedByUserId, @ApprovedByUserId, @ApprovedAt)
        `);
        const reportId = insRpt.recordset[0].Id;

        const vReq = new sql.Request(tx);
        vReq.input('ReportId', sql.Int, reportId);
        vReq.input('VersionNumber', sql.Int, 1);
        vReq.input('StatusAtVersion', sql.NVarChar(30), ex.reportStatus);
        vReq.input('StructuredContentJson', sql.NVarChar(sql.MAX), JSON.stringify(ex.content));
        vReq.input('ValidationWarningsJson', sql.NVarChar(sql.MAX), JSON.stringify(ex.warnings));
        vReq.input('ChangeNote', sql.NVarChar(500), 'Initial seeded clinical report');
        vReq.input('CreatedByUserId', sql.Int, ex.specialistId);
        await vReq.query(`
          INSERT INTO dbo.ReportVersions (ReportId, VersionNumber, StatusAtVersion, StructuredContentJson, ValidationWarningsJson, ChangeNote, CreatedByUserId)
          VALUES (@ReportId, @VersionNumber, @StatusAtVersion, @StructuredContentJson, @ValidationWarningsJson, @ChangeNote, @CreatedByUserId)
        `);
      }

      const aReq = new sql.Request(tx);
      aReq.input('UserId', sql.Int, userIds.Admin);
      aReq.input('Action', sql.NVarChar(100), 'SYSTEM_SEED');
      aReq.input('EntityType', sql.NVarChar(60), 'System');
      aReq.input('DetailsJson', sql.NVarChar(sql.MAX), JSON.stringify({ seededPatients: 3, seededReports: 3 }));
      await aReq.query(`
        INSERT INTO dbo.AuditLogs (UserId, Action, EntityType, DetailsJson)
        VALUES (@UserId, @Action, @EntityType, @DetailsJson)
      `);
    }
  });
}

// Allow running directly via `tsx src/db/seed.ts`
const isDirectRun = process.argv[1]?.endsWith('seed.ts') || process.argv[1]?.endsWith('seed.js');
if (isDirectRun) {
  runSeed()
    .then(() => {
      console.log('Database seeded successfully.');
      return closePool();
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
