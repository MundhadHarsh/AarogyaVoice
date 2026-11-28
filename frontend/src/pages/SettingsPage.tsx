import React, { useEffect, useState } from 'react';
import { FileText, Plus, Save, Upload } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { PDFTemplate } from '@/types';
import { Badge, Button, Card } from '@/components/ui';

const ALL_SECTIONS = [
  { key: 'clinicalIndication', label: 'Clinical Indication' },
  { key: 'technique', label: 'Technique (Radiology)' },
  { key: 'findings', label: 'Findings (Radiology)' },
  { key: 'impression', label: 'Impression (Radiology)' },
  { key: 'recommendations', label: 'Recommendations (Radiology)' },
  { key: 'specimenDetails', label: 'Specimen Details (Pathology)' },
  { key: 'grossExamination', label: 'Gross Examination (Pathology)' },
  { key: 'microscopicExamination', label: 'Microscopic Examination (Pathology)' },
  { key: 'diagnosis', label: 'Diagnosis (Pathology)' },
  { key: 'comments', label: 'Comments (Pathology)' },
];

export function SettingsPage() {
  const [templates, setTemplates] = useState<PDFTemplate[]>([]);
  const [selectedId, setSelectedId] = useState<number | 'new'>('new');
  const [sampleReportId, setSampleReportId] = useState<number | null>(null);
  const [previewKey, setPreviewKey] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: 'Custom Centre Template',
    layoutType: 'Standard' as PDFTemplate['LayoutType'],
    centreName: 'Aarogya Diagnostics & Imaging Centre',
    centreAddress: '42, 100 Feet Road, Indiranagar, Bengaluru, Karnataka 560038',
    centrePhone: '+91 80 4123 8900',
    registrationDetails: 'Reg. No: KA/BLR/DIAG/2026/0841 | NABL Accredited',
    headerText: 'CONFIDENTIAL DIAGNOSTIC REPORT',
    footerText: 'Electronically validated clinical report.',
    logoPath: '' as string,
    signatureLabel: 'Consultant Specialist',
    includeSections: ALL_SECTIONS.map((s) => s.key),
    isDefault: false,
  });

  const load = async () => {
    const [tRes, rRes] = await Promise.all([
      apiFetch<{ templates: PDFTemplate[] }>('/api/templates'),
      apiFetch<{ reports: Array<{ Id: number }> }>('/api/reports'),
    ]);
    setTemplates(tRes.templates);
    if (rRes.reports.length > 0) setSampleReportId(rRes.reports[0].Id);
    if (tRes.templates.length > 0 && selectedId === 'new') {
      selectTemplate(tRes.templates[0]);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const selectTemplate = (t: PDFTemplate) => {
    setSelectedId(t.Id);
    let sections: string[] = [];
    try {
      sections = JSON.parse(t.IncludeSectionsJson || '[]');
    } catch {
      sections = ALL_SECTIONS.map((s) => s.key);
    }
    setForm({
      name: t.Name,
      layoutType: t.LayoutType,
      centreName: t.CentreName,
      centreAddress: t.CentreAddress || '',
      centrePhone: t.CentrePhone || '',
      registrationDetails: t.RegistrationDetails || '',
      headerText: t.HeaderText || '',
      footerText: t.FooterText || '',
      logoPath: t.LogoPath || '',
      signatureLabel: t.SignatureLabel || '',
      includeSections: sections,
      isDefault: t.IsDefault,
    });
    setPreviewKey((k) => k + 1);
  };

  const handleUploadLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiFetch<{ path: string }>('/api/templates/upload-logo', { method: 'POST', body: fd });
      setForm({ ...form, logoPath: res.path });
      setStatusMsg('Centre logo uploaded. Save template to apply.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logo upload failed');
    }
  };

  const handleUploadSignature = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      await apiFetch('/api/users/me/signature', { method: 'POST', body: fd });
      setStatusMsg('Your specialist signature image has been saved for PDF reports.');
      setPreviewKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signature upload failed');
    }
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    try {
      if (selectedId === 'new') {
        const res = await apiFetch<{ template: PDFTemplate }>('/api/templates', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        await load();
        selectTemplate(res.template);
        setStatusMsg('New reusable PDF template saved.');
      } else {
        const res = await apiFetch<{ template: PDFTemplate }>(`/api/templates/${selectedId}`, {
          method: 'PUT',
          body: JSON.stringify(form),
        });
        await load();
        selectTemplate(res.template);
        setStatusMsg('PDF template updated.');
      }
      setPreviewKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const toggleSection = (key: string) => {
    setForm((prev) => ({
      ...prev,
      includeSections: prev.includeSections.includes(key)
        ? prev.includeSections.filter((s) => s !== key)
        : [...prev.includeSections, key],
    }));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">PDF Designer & Diagnostic Centre Settings</h1>
          <p className="text-sm text-slate-600">
            Configure centre branding, A4 layouts (Standard, Detailed, Compact, Letterhead), logos, signatures, and included sections.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => {
            setSelectedId('new');
            setForm({ ...form, name: 'New Reusable Template', isDefault: false });
          }}
        >
          <Plus className="h-4 w-4" /> New Template
        </Button>
      </div>

      {statusMsg && <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900">{statusMsg}</div>}
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-6 space-y-4">
          <Card className="p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-2">Saved Reusable Templates</h2>
            <div className="flex flex-wrap gap-2">
              {templates.map((t) => (
                <button
                  key={t.Id}
                  type="button"
                  onClick={() => selectTemplate(t)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    selectedId === t.Id
                      ? 'border-teal-600 bg-teal-50 text-teal-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {t.Name} ({t.LayoutType}) {t.IsDefault ? '★' : ''}
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <form onSubmit={handleSaveTemplate} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="t-name" className="block font-medium text-slate-700 mb-1">Template Name *</label>
                  <input id="t-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label htmlFor="t-layout" className="block font-medium text-slate-700 mb-1">Layout Preset</label>
                  <select id="t-layout" value={form.layoutType} onChange={(e) => setForm({ ...form, layoutType: e.target.value as PDFTemplate['LayoutType'] })} className="w-full rounded border border-slate-300 px-2.5 py-1.5">
                    <option value="Standard">Standard</option>
                    <option value="Detailed">Detailed</option>
                    <option value="Compact">Compact</option>
                    <option value="Letterhead">Letterhead</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="t-centre" className="block font-medium text-slate-700 mb-1">Diagnostic Centre Name *</label>
                <input id="t-centre" required value={form.centreName} onChange={(e) => setForm({ ...form, centreName: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="t-phone" className="block font-medium text-slate-700 mb-1">Phone</label>
                  <input id="t-phone" value={form.centrePhone} onChange={(e) => setForm({ ...form, centrePhone: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label htmlFor="t-reg" className="block font-medium text-slate-700 mb-1">Registration / NABL Details</label>
                  <input id="t-reg" value={form.registrationDetails} onChange={(e) => setForm({ ...form, registrationDetails: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>

              <div>
                <label htmlFor="t-addr" className="block font-medium text-slate-700 mb-1">Centre Address</label>
                <input id="t-addr" value={form.centreAddress} onChange={(e) => setForm({ ...form, centreAddress: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="t-head" className="block font-medium text-slate-700 mb-1">Custom Header Text</label>
                  <input id="t-head" value={form.headerText} onChange={(e) => setForm({ ...form, headerText: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label htmlFor="t-sig" className="block font-medium text-slate-700 mb-1">Signature Block Title</label>
                  <input id="t-sig" value={form.signatureLabel} onChange={(e) => setForm({ ...form, signatureLabel: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>

              <div>
                <label htmlFor="t-foot" className="block font-medium text-slate-700 mb-1">Custom Footer Text</label>
                <input id="t-foot" value={form.footerText} onChange={(e) => setForm({ ...form, footerText: e.target.value })} className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label htmlFor="logo-upload" className="block font-medium text-slate-700 mb-1">Upload Centre Logo (PNG/JPG)</label>
                  <label className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-slate-50 px-3 py-1.5 cursor-pointer hover:bg-slate-100">
                    <Upload className="h-3.5 w-3.5" /> Choose Logo
                    <input id="logo-upload" type="file" accept="image/png,image/jpeg" className="sr-only" onChange={handleUploadLogo} />
                  </label>
                  {form.logoPath && <Badge tone="teal" className="ml-2">Uploaded</Badge>}
                </div>
                <div>
                  <label htmlFor="sig-upload" className="block font-medium text-slate-700 mb-1">Upload My Signature (PNG/JPG)</label>
                  <label className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-slate-50 px-3 py-1.5 cursor-pointer hover:bg-slate-100">
                    <Upload className="h-3.5 w-3.5" /> Choose Signature
                    <input id="sig-upload" type="file" accept="image/png,image/jpeg" className="sr-only" onChange={handleUploadSignature} />
                  </label>
                </div>
              </div>

              <fieldset className="rounded-lg border border-slate-200 p-3">
                <legend className="px-1 font-semibold text-slate-700">Report Sections Included in PDF</legend>
                <div className="grid grid-cols-2 gap-1.5 mt-1">
                  {ALL_SECTIONS.map((sec) => (
                    <label key={sec.key} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.includeSections.includes(sec.key)}
                        onChange={() => toggleSection(sec.key)}
                      />
                      <span>{sec.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.isDefault}
                  onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
                />
                <span className="font-medium text-slate-800">Set as default A4 PDF template</span>
              </label>

              <Button type="submit" className="w-full">
                <Save className="h-3.5 w-3.5" /> {selectedId === 'new' ? 'Create Template' : 'Save Template Changes'}
              </Button>
            </form>
          </Card>
        </div>

        <Card className="lg:col-span-6 p-4 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileText className="h-4 w-4 text-teal-700" /> Live A4 PDF Preview
            </h2>
            {sampleReportId && selectedId !== 'new' && (
              <a
                href={`/api/reports/${sampleReportId}/pdf?templateId=${selectedId}&download=1`}
                className="text-xs font-medium text-teal-700 hover:underline"
              >
                Download Sample A4
              </a>
            )}
          </div>
          {sampleReportId && selectedId !== 'new' ? (
            <iframe
              key={`${selectedId}-${previewKey}`}
              title="Template A4 PDF Preview"
              src={`/api/reports/${sampleReportId}/pdf?templateId=${selectedId}&v=${previewKey}`}
              className="flex-1 min-h-[650px] w-full rounded-lg border border-slate-300"
            />
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-slate-300 p-8 text-xs text-slate-500">
              Save the new template or select an existing template to preview A4 rendering.
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
