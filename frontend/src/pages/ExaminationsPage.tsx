import React, { useEffect, useState } from 'react';
import { Stethoscope } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { Badge, Card } from '@/components/ui';

interface ExamRow {
  Id: number;
  ExamCode: string;
  PatientCode: string;
  PatientName: string;
  Specialty: string;
  ExaminationType: string;
  Modality: string;
  BodyPartOrSpecimen: string;
  ExaminationDate: string;
  Status: string;
  SpecialistName: string | null;
  ReportStatus: string | null;
}

export function ExaminationsPage() {
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [specialty, setSpecialty] = useState<string>('');

  useEffect(() => {
    const q = specialty ? `?specialty=${encodeURIComponent(specialty)}` : '';
    apiFetch<{ examinations: ExamRow[] }>(`/api/examinations${q}`).then((d) => setExams(d.examinations));
  }, [specialty]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Diagnostic Examinations</h1>
          <p className="text-sm text-slate-600">
            Radiology (CT, MRI, X-ray, Ultrasound) and Pathology (Histopathology, Cytology, Biopsy) studies linked to registered patients.
          </p>
        </div>
        <select
          aria-label="Filter by specialty"
          value={specialty}
          onChange={(e) => setSpecialty(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">All Specialties</option>
          <option value="Radiology">Radiology</option>
          <option value="Pathology">Pathology</option>
        </select>
      </div>

      <Card className="overflow-hidden">
        <div tabIndex={0} role="region" aria-label="Examinations table" className="clinical-table-wrapper">
          <table className="text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Exam ID</th>
                <th className="px-4 py-3">Patient</th>
                <th className="px-4 py-3">Specialty & Modality</th>
                <th className="px-4 py-3">Study / Specimen</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Report Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exams.map((ex) => (
                <tr key={ex.Id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs font-semibold text-teal-800">{ex.ExamCode}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{ex.PatientName}</div>
                    <div className="text-xs text-slate-500">{ex.PatientCode}</div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <div className="flex items-center gap-1.5 font-medium text-slate-800">
                      <Stethoscope className="h-3.5 w-3.5 text-teal-700" />
                      {ex.Specialty} • {ex.Modality}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    <div>{ex.ExaminationType}</div>
                    <div className="text-slate-500">{ex.BodyPartOrSpecimen}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{ex.ExaminationDate.slice(0, 10)}</td>
                  <td className="px-4 py-3">
                    <Badge tone={ex.ReportStatus === 'Approved' ? 'emerald' : ex.ReportStatus === 'PendingReview' ? 'amber' : 'slate'}>
                      {ex.ReportStatus || ex.Status}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
