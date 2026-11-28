import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Download,
  FileText,
  History,
  Printer,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { ClinicalWarning, PDFTemplate } from '@/types';
import { Badge, Button, Card, ModalDialog } from '@/components/ui';

interface ReportSummary {
  Id: number;
  ReportCode: string;
  Specialty: 'Radiology' | 'Pathology';
  Status: 'Draft' | 'PendingReview' | 'Approved';
  CurrentVersion: number;
  PatientCode: string;
  PatientName: string;
  Modality: string;
  ExaminationType: string;
  CreatedByName: string;
  ApprovedByName: string | null;
  UpdatedAt: string;
}

interface ReportDetail {
  report: {
    Id: number;
    ReportCode: string;
    Specialty: 'Radiology' | 'Pathology';
    Status: 'Draft' | 'PendingReview' | 'Approved';
    CurrentVersion: number;
    StructuredContentJson: string;
    ValidationWarningsJson: string;
    PDFTemplateId: number | null;
    PatientCode: string;
    PatientName: string;
    AgeYears: number | null;
    Sex: string | null;
    ExamCode: string;
    ExaminationType: string;
    Modality: string;
    BodyPartOrSpecimen: string;
    OriginalTranscript: string | null;
    CorrectedTranscript: string | null;
    ApprovedByName: string | null;
    ApprovedAt: string | null;
  };
  versions: Array<{
    Id: number;
    VersionNumber: number;
    StatusAtVersion: string;
    ChangeNote: string | null;
    AuthorName: string | null;
    CreatedAt: string;
  }>;
  auditLogs: Array<{
    Id: number;
    Action: string;
    ActorName: string | null;
    ActorRole: string | null;
    CreatedAt: string;
    DetailsJson: string | null;
  }>;
}

export function ReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [templates, setTemplates] = useState<PDFTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | ''>('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [editableContent, setEditableContent] = useState<Record<string, string>>({});
  const [changeNote, setChangeNote] = useState('');
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadReports = async (q = query, status = statusFilter) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    const data = await apiFetch<{ reports: ReportSummary[] }>(`/api/reports?${params.toString()}`);
    setReports(data.reports);
  };

  const loadDetail = async (id: number) => {
    const data = await apiFetch<ReportDetail>(`/api/reports/${id}`);
    setDetail(data);
    try {
      setEditableContent(JSON.parse(data.report.StructuredContentJson));
    } catch {
      setEditableContent({});
    }
    if (data.report.PDFTemplateId) {
      setSelectedTemplateId(data.report.PDFTemplateId);
    }
  };

  useEffect(() => {
    void loadReports('', '');
    apiFetch<{ templates: PDFTemplate[] }>('/api/templates').then((d) => {
      setTemplates(d.templates);
      const def = d.templates.find((t) => t.IsDefault) || d.templates[0];
      if (def) setSelectedTemplateId(def.Id);
    });
    const idParam = Number(searchParams.get('id'));
    if (Number.isInteger(idParam) && idParam > 0) {
      void loadDetail(idParam);
    }
  }, []);

  const handleSaveChanges = async () => {
    if (!detail) return;
    setMsg(null);
    await apiFetch(`/api/reports/${detail.report.Id}`, {
      method: 'PUT',
      body: JSON.stringify({
        structuredContent: editableContent,
        pdfTemplateId: selectedTemplateId || null,
        changeNote: changeNote || 'Updated report content',
      }),
    });
    setChangeNote('');
    await Promise.all([loadDetail(detail.report.Id), loadReports()]);
    setMsg('Report saved as a new version.');
  };

  const handleApprove = async () => {
    if (!detail) return;
    await apiFetch(`/api/reports/${detail.report.Id}/approve`, {
      method: 'POST',
      body: JSON.stringify({
        confirmedBySpecialist: true,
        changeNote: 'Approved from Reports Management console',
      }),
    });
    setShowApproveModal(false);
    await Promise.all([loadDetail(detail.report.Id), loadReports()]);
    setMsg(`Report ${detail.report.ReportCode} approved and signed.`);
  };

  const warnings: ClinicalWarning[] = (() => {
    if (!detail) return [];
    try {
      return JSON.parse(detail.report.ValidationWarningsJson || '[]');
    } catch {
      return [];
    }
  })();

  const pdfUrl = detail
    ? `/api/reports/${detail.report.Id}/pdf?templateId=${selectedTemplateId}`
    : '';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Reports Management & Audit History</h1>
        <p className="text-sm text-slate-600">
          Search clinical reports, inspect original vs corrected transcripts, track versions, approve, and export A4 PDFs.
        </p>
      </div>

      <search>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadReports();
          }}
          className="flex flex-wrap gap-2"
        >
          <div className="relative flex-1 min-w-[240px] max-w-md">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search report code, patient name, or study..."
              aria-label="Search reports"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              void loadReports(query, e.target.value);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">All Statuses</option>
            <option value="Draft">Draft</option>
            <option value="PendingReview">Pending Review</option>
            <option value="Approved">Approved</option>
          </select>
          <Button type="submit" variant="outline">Search</Button>
        </form>
      </search>

      {msg && (
        <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900">
          {msg}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-5 overflow-hidden">
          <div tabIndex={0} role="region" aria-label="Reports list" className="clinical-table-wrapper">
            <table className="text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-3">Report</th>
                  <th className="px-3 py-3">Patient</th>
                  <th className="px-3 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reports.map((r) => (
                  <tr
                    key={r.Id}
                    onClick={() => {
                      setSearchParams({ id: String(r.Id) });
                      void loadDetail(r.Id);
                    }}
                    className={`cursor-pointer hover:bg-teal-50/50 ${
                      detail?.report.Id === r.Id ? 'bg-teal-50' : ''
                    }`}
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-semibold text-teal-800">{r.ReportCode}</div>
                      <div className="text-slate-500">{r.Modality} • v{r.CurrentVersion}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">{r.PatientName}</div>
                      <div className="text-slate-500">{r.PatientCode}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={r.Status === 'Approved' ? 'emerald' : r.Status === 'PendingReview' ? 'amber' : 'slate'}>
                        {r.Status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="lg:col-span-7">
          {!detail ? (
            <Card className="p-8 text-center text-sm text-slate-500">
              Select a report from the table to inspect sections, version history, audit logs, and export A4 PDF.
            </Card>
          ) : (
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {detail.report.ReportCode} — {detail.report.PatientName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {detail.report.PatientCode} • {detail.report.ExamCode} ({detail.report.Specialty} / {detail.report.Modality}: {detail.report.BodyPartOrSpecimen})
                  </p>
                </div>
                <Badge tone={detail.report.Status === 'Approved' ? 'emerald' : detail.report.Status === 'PendingReview' ? 'amber' : 'slate'}>
                  {detail.report.Status} • v{detail.report.CurrentVersion}
                </Badge>
              </div>

              {warnings.length > 0 && (
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-amber-800 flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5" /> Validation Warnings
                  </div>
                  {warnings.map((w, i) => (
                    <div key={i} className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                      [{w.severity.toUpperCase()}] {w.message}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-3">
                {Object.entries(editableContent).map(([k, val]) => (
                  <div key={k}>
                    <label htmlFor={`edit-${k}`} className="block text-[11px] font-bold uppercase tracking-wider text-teal-800 mb-1">
                      {k.replace(/([A-Z])/g, ' $1')}
                    </label>
                    <textarea
                      id={`edit-${k}`}
                      rows={k === 'findings' || k === 'microscopicExamination' ? 4 : 2}
                      value={val}
                      onChange={(e) => setEditableContent({ ...editableContent, [k]: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 p-2.5 text-xs"
                    />
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={changeNote}
                  onChange={(e) => setChangeNote(e.target.value)}
                  placeholder="Optional version change note..."
                  className="flex-1 min-w-[180px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
                <Button variant="outline" size="sm" onClick={handleSaveChanges}>
                  Save Edits (v{detail.report.CurrentVersion + 1})
                </Button>
                {detail.report.Status !== 'Approved' && (
                  <Button size="sm" onClick={() => setShowApproveModal(true)}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve & Sign
                  </Button>
                )}
              </div>

              {/* PDF Toolbar */}
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
                <select
                  aria-label="Select PDF Template"
                  value={selectedTemplateId}
                  onChange={(e) => setSelectedTemplateId(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  {templates.map((t) => (
                    <option key={t.Id} value={t.Id}>{t.Name} ({t.LayoutType})</option>
                  ))}
                </select>
                <Button variant="outline" size="sm" onClick={() => setShowPdfPreview(true)}>
                  <FileText className="h-3.5 w-3.5" /> Preview A4 PDF
                </Button>
                <a
                  href={`${pdfUrl}&download=1`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900"
                >
                  <Download className="h-3.5 w-3.5" /> Download A4 PDF
                </a>
                <a
                  href={pdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" /> Print View
                </a>
              </div>

              {/* Version History & Audit Logs */}
              <div className="grid gap-4 border-t border-slate-200 pt-3 sm:grid-cols-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-2">
                    <History className="h-3.5 w-3.5" /> Version History ({detail.versions.length})
                  </h3>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {detail.versions.map((v) => (
                      <div key={v.Id} className="rounded border border-slate-200 p-2 text-[11px]">
                        <div className="font-semibold">v{v.VersionNumber} — {v.StatusAtVersion}</div>
                        <div className="text-slate-600">{v.ChangeNote || 'Snapshot'}</div>
                        <div className="text-slate-400">{v.AuthorName} • {v.CreatedAt.slice(0, 16).replace('T', ' ')}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <h3 className="text-xs font-bold text-slate-700 mb-2">Audit Trail ({detail.auditLogs.length})</h3>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {detail.auditLogs.map((a) => (
                      <div key={a.Id} className="rounded border border-slate-200 p-2 text-[11px]">
                        <div className="font-semibold">{a.Action}</div>
                        <div className="text-slate-500">{a.ActorName} ({a.ActorRole})</div>
                        <div className="text-slate-400">{a.CreatedAt.slice(0, 16).replace('T', ' ')}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>

      <ModalDialog open={showApproveModal} onClose={() => setShowApproveModal(false)} title="Confirm Specialist Report Approval">
        <div className="space-y-4 text-sm text-slate-700">
          <p>Approve and digitally sign report <strong>{detail?.report.ReportCode}</strong>? This records your clinician ID, registration number, and timestamp.</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowApproveModal(false)}>Cancel</Button>
            <Button onClick={handleApprove}>Confirm & Approve</Button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog open={showPdfPreview} onClose={() => setShowPdfPreview(false)} title="A4 PDF Report Preview" maxWidth="max-w-4xl">
        {detail && (
          <div className="space-y-3">
            <iframe title="A4 PDF Preview" src={pdfUrl} className="h-[70vh] w-full rounded-lg border border-slate-300" />
            <div className="flex justify-end gap-2">
              <a
                href={`${pdfUrl}&download=1`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                <Download className="h-3.5 w-3.5" /> Download PDF
              </a>
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
