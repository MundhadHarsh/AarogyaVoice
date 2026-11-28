import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { env } from '../config/env.js';

export interface PDFTemplateData {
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
}

export interface ReportPDFPayload {
  reportCode: string;
  specialty: 'Radiology' | 'Pathology';
  status: string;
  currentVersion: number;
  createdAt: string;
  approvedAt: string | null;
  structuredContent: Record<string, string>;
  warnings: Array<{ severity: string; code: string; message: string }>;
  patient: {
    patientCode: string;
    fullName: string;
    ageYears: number | null;
    dateOfBirth: string | null;
    sex: string | null;
    phone: string | null;
    address: string | null;
    referringDoctor: string | null;
    unknownFields: string[];
  };
  examination: {
    examCode: string;
    examinationType: string;
    modality: string;
    bodyPartOrSpecimen: string;
    examinationDate: string;
    clinicalIndication: string | null;
  };
  specialist: {
    fullName: string;
    qualification: string | null;
    registrationNo: string | null;
    signaturePath: string | null;
  };
  template: PDFTemplateData;
}

const SECTION_LABELS: Record<string, string> = {
  technique: 'TECHNIQUE',
  clinicalIndication: 'CLINICAL INDICATION',
  findings: 'FINDINGS',
  impression: 'IMPRESSION',
  recommendations: 'RECOMMENDATIONS',
  specimenDetails: 'SPECIMEN DETAILS',
  grossExamination: 'GROSS EXAMINATION',
  microscopicExamination: 'MICROSCOPIC EXAMINATION',
  diagnosis: 'DIAGNOSIS',
  comments: 'COMMENTS',
};

function formatField(val: string | number | null | undefined, isUnknown: boolean): string {
  if (isUnknown) return 'Unknown (Not Recorded)';
  if (val === null || val === undefined || val === '') return '—';
  return String(val);
}

function resolveUploadPath(relOrAbs: string | null): string | null {
  if (!relOrAbs) return null;
  const candidate = path.isAbsolute(relOrAbs)
    ? relOrAbs
    : path.resolve(env.uploadsDir, relOrAbs.replace(/^\/?uploads[\\/]/, ''));
  return fs.existsSync(candidate) ? candidate : null;
}

/**
 * Generates an A4 diagnostic report PDF buffer using PDFKit across 4 layout templates:
 * Standard, Detailed, Compact, and Letterhead.
 */
export async function buildClinicalReportPdf(payload: ReportPDFPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', // 595.28 x 841.89 pt
      margin: payload.template.LayoutType === 'Compact' ? 32 : 44,
      bufferPages: true,
      info: {
        Title: `${payload.reportCode} - ${payload.patient.fullName}`,
        Author: payload.specialist.fullName,
        Subject: `${payload.specialty} Diagnostic Report`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const layout = payload.template.LayoutType;
    const isCompact = layout === 'Compact';
    const isLetterhead = layout === 'Letterhead';
    const isDetailed = layout === 'Detailed';
    const pageWidth = doc.page.width;
    const margin = doc.page.margins.left;
    const contentWidth = pageWidth - margin * 2;

    // 1. Header / Letterhead
    if (isLetterhead) {
      // Leave clean top band for pre-printed letterhead or render subtle letterhead frame
      doc.rect(margin, 24, contentWidth, 4).fill('#0f766e');
      doc.y = 40;
      if (payload.template.HeaderText) {
        doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f766e').text(payload.template.HeaderText, { align: 'right' });
      }
      doc.moveDown(0.5);
    } else {
      const logoFile = resolveUploadPath(payload.template.LogoPath);
      const startY = doc.y;
      if (logoFile) {
        try {
          doc.image(logoFile, margin, startY, { fit: [54, 54] });
        } catch {
          // Ignore invalid image format gracefully
        }
      }
      const textX = logoFile ? margin + 66 : margin;
      const textWidth = logoFile ? contentWidth - 66 : contentWidth;

      doc
        .font('Helvetica-Bold')
        .fontSize(isCompact ? 13 : 16)
        .fillColor('#0f172a')
        .text(payload.template.CentreName, textX, startY, { width: textWidth });

      if (payload.template.CentreAddress) {
        doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(payload.template.CentreAddress, textX, doc.y + 2, { width: textWidth });
      }
      const contactLine = [payload.template.CentrePhone ? `Tel: ${payload.template.CentrePhone}` : null, payload.template.RegistrationDetails]
        .filter(Boolean)
        .join('  |  ');
      if (contactLine) {
        doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(contactLine, textX, doc.y + 2, { width: textWidth });
      }

      doc.y = Math.max(doc.y + 8, startY + (logoFile ? 58 : 38));
      doc.moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).lineWidth(1.5).stroke('#0f766e');
      doc.moveDown(0.5);
    }

    // Banner title + Status pill
    const titleY = doc.y;
    doc
      .font('Helvetica-Bold')
      .fontSize(isCompact ? 11 : 12)
      .fillColor('#0f766e')
      .text(
        payload.template.HeaderText && !isLetterhead
          ? payload.template.HeaderText
          : `${payload.specialty.toUpperCase()} DIAGNOSTIC REPORT`,
        margin,
        titleY,
      );

    const statusBadge = `${payload.status.toUpperCase()}  •  v${payload.currentVersion}`;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(payload.status === 'Approved' ? '#047857' : '#b45309').text(statusBadge, margin, titleY + 1, {
      align: 'right',
      width: contentWidth,
    });
    doc.moveDown(0.6);

    // 2. Patient & Examination Metadata Box
    const boxTop = doc.y;
    const boxHeight = isCompact ? 76 : 94;
    doc.roundedRect(margin, boxTop, contentWidth, boxHeight, 4).fillAndStroke('#f8fafc', '#cbd5e1');

    const col1X = margin + 10;
    const col2X = margin + contentWidth / 2 + 6;
    const colW = contentWidth / 2 - 16;
    const rowStep = isCompact ? 14 : 17;

    const unknownSet = new Set(payload.patient.unknownFields || []);
    const ageSex = `${formatField(payload.patient.ageYears !== null ? `${payload.patient.ageYears} Yrs` : null, unknownSet.has('ageYears'))} / ${formatField(payload.patient.sex, unknownSet.has('sex'))}`;

    const drawKV = (x: number, y: number, label: string, value: string) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#475569').text(`${label}:`, x, y, { continued: true, width: colW });
      doc.font('Helvetica').fontSize(8.5).fillColor('#0f172a').text(` ${value}`, { width: colW });
    };

    drawKV(col1X, boxTop + 8, 'Patient Name', payload.patient.fullName);
    drawKV(col1X, boxTop + 8 + rowStep, 'Patient ID', payload.patient.patientCode);
    drawKV(col1X, boxTop + 8 + rowStep * 2, 'Age / Sex', ageSex);
    drawKV(col1X, boxTop + 8 + rowStep * 3, 'Referring Dr', formatField(payload.patient.referringDoctor, unknownSet.has('referringDoctor')));
    if (!isCompact) {
      drawKV(col1X, boxTop + 8 + rowStep * 4, 'Phone / DOB', `${formatField(payload.patient.phone, unknownSet.has('phone'))} | ${formatField(payload.patient.dateOfBirth, unknownSet.has('dateOfBirth'))}`);
    }

    drawKV(col2X, boxTop + 8, 'Report ID', payload.reportCode);
    drawKV(col2X, boxTop + 8 + rowStep, 'Exam / Modality', `${payload.examination.examCode} (${payload.examination.modality})`);
    drawKV(col2X, boxTop + 8 + rowStep * 2, 'Study / Specimen', `${payload.examination.examinationType} — ${payload.examination.bodyPartOrSpecimen}`);
    drawKV(col2X, boxTop + 8 + rowStep * 3, 'Exam Date', payload.examination.examinationDate.slice(0, 10));
    if (!isCompact) {
      drawKV(col2X, boxTop + 8 + rowStep * 4, 'Approved At', payload.approvedAt ? payload.approvedAt.slice(0, 19).replace('T', ' ') + ' UTC' : 'Pending Specialist Approval');
    }

    doc.y = boxTop + boxHeight + (isCompact ? 10 : 14);

    // 3. Report Sections
    let includedSections: string[] = [];
    try {
      includedSections = JSON.parse(payload.template.IncludeSectionsJson || '[]');
    } catch {
      includedSections = [];
    }

    const orderedKeys =
      payload.specialty === 'Radiology'
        ? ['clinicalIndication', 'technique', 'findings', 'impression', 'recommendations']
        : ['specimenDetails', 'grossExamination', 'microscopicExamination', 'diagnosis', 'comments'];

    for (const key of orderedKeys) {
      if (includedSections.length > 0 && !includedSections.includes(key)) {
        continue;
      }
      const val = payload.structuredContent[key];
      if (!val) continue;

      if (doc.y > doc.page.height - 130) {
        doc.addPage();
      }

      doc
        .font('Helvetica-Bold')
        .fontSize(isCompact ? 9 : 10)
        .fillColor('#0f766e')
        .text(SECTION_LABELS[key] || key.toUpperCase(), margin, doc.y);
      doc.moveDown(0.2);

      const isHighlight = key === 'impression' || key === 'diagnosis';
      if (isHighlight) {
        doc.font('Helvetica-Bold').fontSize(isCompact ? 9.5 : 10).fillColor('#0f172a').text(val, margin, doc.y, {
          width: contentWidth,
          lineGap: isCompact ? 1.5 : 2.5,
        });
      } else {
        doc.font('Helvetica').fontSize(isCompact ? 9 : 9.8).fillColor('#1e293b').text(val, margin, doc.y, {
          width: contentWidth,
          lineGap: isCompact ? 1.5 : 2.5,
        });
      }
      doc.moveDown(isCompact ? 0.5 : 0.8);
    }

    // 4. Detailed Audit / Validation Metadata (only for Detailed layout)
    if (isDetailed) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.moveDown(0.3);
      doc.moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).lineWidth(0.5).stroke('#cbd5e1');
      doc.moveDown(0.4);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#334155').text('CLINICAL VALIDATION & VERSION METADATA', margin);
      doc.font('Helvetica').fontSize(8).fillColor('#475569').text(
        `Version: v${payload.currentVersion} | Status: ${payload.status} | Generated: ${payload.createdAt.slice(0, 19).replace('T', ' ')} UTC`,
      );
      if (payload.warnings.length === 0) {
        doc.text('Validation Flags: None detected.');
      } else {
        for (const w of payload.warnings) {
          doc.text(`• [${w.severity.toUpperCase()}] ${w.code}: ${w.message}`);
        }
      }
      doc.moveDown(0.6);
    }

    // 5. Specialist Signature Block
    if (doc.y > doc.page.height - 130) {
      doc.addPage();
    }
    doc.moveDown(1);
    const sigY = doc.y;
    const sigX = pageWidth - margin - 200;
    const sigFile = resolveUploadPath(payload.specialist.signaturePath);
    if (sigFile) {
      try {
        doc.image(sigFile, sigX, sigY, { fit: [130, 42] });
      } catch {
        // Ignore invalid signature image
      }
    }
    const textSigY = sigFile ? sigY + 46 : sigY + 18;
    doc.moveTo(sigX, textSigY).lineTo(pageWidth - margin, textSigY).lineWidth(0.8).stroke('#94a3b8');
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text(payload.specialist.fullName, sigX, textSigY + 4, { width: 200 });
    if (payload.specialist.qualification) {
      doc.font('Helvetica').fontSize(8).fillColor('#475569').text(payload.specialist.qualification, sigX, doc.y + 1, { width: 200 });
    }
    if (payload.specialist.registrationNo) {
      doc.font('Helvetica').fontSize(8).fillColor('#475569').text(`Reg. No: ${payload.specialist.registrationNo}`, sigX, doc.y + 1, { width: 200 });
    }
    if (payload.template.SignatureLabel) {
      doc.font('Helvetica-Oblique').fontSize(8).fillColor('#64748b').text(payload.template.SignatureLabel, sigX, doc.y + 1, { width: 200 });
    }

    // 6. Page Footers
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const footerY = doc.page.height - 34;
      doc.moveTo(margin, footerY - 6).lineTo(pageWidth - margin, footerY - 6).lineWidth(0.5).stroke('#e2e8f0');
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor('#64748b')
        .text(
          payload.template.FooterText || 'Confidential Medical Record',
          margin,
          footerY,
          { width: contentWidth - 80 },
        );
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor('#64748b')
        .text(`Page ${i + 1} of ${range.count}`, margin, footerY, {
          align: 'right',
          width: contentWidth,
        });
    }

    doc.end();
  });
}
