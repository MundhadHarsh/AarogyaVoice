import React, { useEffect, useState } from 'react';
import { Search, UserPlus } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { Badge, Button, Card, ModalDialog } from '@/components/ui';

interface PatientRow {
  Id: number;
  PatientCode: string;
  FullName: string;
  AgeYears: number | null;
  DateOfBirth: string | null;
  Sex: string | null;
  Phone: string | null;
  Address: string | null;
  ReferringDoctor: string | null;
  ClinicalHistory: string | null;
  UnknownFieldsJson: string;
  ExamCount: number;
  ReportCount: number;
  CreatedAt: string;
}

export function PatientsPage() {
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{
    patient: PatientRow;
    examinations: Array<Record<string, unknown>>;
    reports: Array<Record<string, unknown>>;
  } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    fullName: '',
    ageYears: '',
    sex: '',
    phone: '',
    address: '',
    referringDoctor: '',
    clinicalHistory: '',
  });
  const [error, setError] = useState<string | null>(null);

  const load = (q = query) => {
    apiFetch<{ patients: PatientRow[] }>(`/api/patients?q=${encodeURIComponent(q)}`)
      .then((d) => setPatients(d.patients))
      .catch((err) => setError(err.message));
  };

  useEffect(() => {
    load('');
  }, []);

  const openHistory = async (id: number) => {
    const data = await apiFetch<{
      patient: PatientRow;
      examinations: Array<Record<string, unknown>>;
      reports: Array<Record<string, unknown>>;
    }>(`/api/patients/${id}`);
    setSelected(data);
  };

  const handleCreate = async (e: React.FormEvent, forceCreate = false) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/patients', {
        method: 'POST',
        body: JSON.stringify({
          fullName: form.fullName,
          ageYears: form.ageYears ? Number(form.ageYears) : null,
          sex: form.sex || null,
          phone: form.phone || null,
          address: form.address || null,
          referringDoctor: form.referringDoctor || null,
          clinicalHistory: form.clinicalHistory || null,
          forceCreate,
        }),
      });
      setShowCreate(false);
      setForm({ fullName: '', ageYears: '', sex: '', phone: '', address: '', referringDoctor: '', clinicalHistory: '' });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create patient');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Patients Registry</h1>
          <p className="text-sm text-slate-600">
            Unique patient IDs with SQL NULL distinction for unknown fields and longitudinal history.
          </p>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <UserPlus className="h-4 w-4" /> Register Patient Manually
        </Button>
      </div>

      <search>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
          className="flex gap-2 max-w-md"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, ID, phone, or doctor..."
              aria-label="Search patients"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
      </search>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <Card className="overflow-hidden">
        <div tabIndex={0} role="region" aria-label="Patients table" className="clinical-table-wrapper">
          <table className="text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Patient ID</th>
                <th className="px-4 py-3">Full Name</th>
                <th className="px-4 py-3">Age / Sex</th>
                <th className="px-4 py-3">Referring Doctor</th>
                <th className="px-4 py-3">Exams / Reports</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {patients.map((p) => {
                const unknown = (() => {
                  try {
                    return JSON.parse(p.UnknownFieldsJson || '[]') as string[];
                  } catch {
                    return [];
                  }
                })();
                return (
                  <tr key={p.Id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-teal-800">{p.PatientCode}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{p.FullName}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {unknown.includes('ageYears') ? <Badge tone="amber">Age: NULL</Badge> : `${p.AgeYears ?? '—'} yrs`}
                      {' / '}
                      {unknown.includes('sex') ? <Badge tone="amber">Sex: NULL</Badge> : p.Sex ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {unknown.includes('referringDoctor') ? (
                        <Badge tone="amber">SQL NULL (Unknown)</Badge>
                      ) : (
                        p.ReferringDoctor || '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <Badge tone="blue">{p.ExamCount} Exams</Badge>{' '}
                      <Badge tone="teal">{p.ReportCount} Reports</Badge>
                    </td>
                    <td className="px-4 py-3">
                      <Button size="sm" variant="outline" onClick={() => void openHistory(p.Id)}>
                        History
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <ModalDialog open={Boolean(selected)} onClose={() => setSelected(null)} title="Patient Clinical History" maxWidth="max-w-2xl">
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
              <div className="font-bold text-slate-900">
                {selected.patient.FullName} ({selected.patient.PatientCode})
              </div>
              <div className="text-xs text-slate-600 mt-1">
                History: {selected.patient.ClinicalHistory || 'SQL NULL / Not Provided'}
              </div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase text-slate-500 mb-2">
                Examinations ({selected.examinations.length})
              </h3>
              <div className="space-y-1.5">
                {selected.examinations.map((ex) => (
                  <div key={String(ex.Id)} className="rounded border border-slate-200 p-2 text-xs">
                    <strong>{String(ex.ExamCode)}</strong> — {String(ex.Specialty)} / {String(ex.Modality)}: {String(ex.ExaminationType)} ({String(ex.BodyPartOrSpecimen)})
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase text-slate-500 mb-2">
                Reports ({selected.reports.length})
              </h3>
              <div className="space-y-1.5">
                {selected.reports.map((r) => (
                  <div key={String(r.Id)} className="flex items-center justify-between rounded border border-slate-200 p-2 text-xs">
                    <span>
                      <strong>{String(r.ReportCode)}</strong> — {String(r.ExaminationType)} (v{String(r.CurrentVersion)})
                    </span>
                    <Badge tone={r.Status === 'Approved' ? 'emerald' : 'amber'}>{String(r.Status)}</Badge>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </ModalDialog>

      <ModalDialog open={showCreate} onClose={() => setShowCreate(false)} title="Register New Patient">
        <form onSubmit={(e) => void handleCreate(e, false)} className="space-y-3 text-sm">
          <div>
            <label htmlFor="np-name" className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
            <input id="np-name" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="np-age" className="block text-xs font-medium text-slate-700 mb-1">Age (Years)</label>
              <input id="np-age" type="number" value={form.ageYears} onChange={(e) => setForm({ ...form, ageYears: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="np-sex" className="block text-xs font-medium text-slate-700 mb-1">Sex</label>
              <select id="np-sex" value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Unknown (NULL)</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="np-phone" className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
              <input id="np-phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="np-ref" className="block text-xs font-medium text-slate-700 mb-1">Referring Doctor</label>
              <input id="np-ref" value={form.referringDoctor} onChange={(e) => setForm({ ...form, referringDoctor: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          </div>
          <div>
            <label htmlFor="np-addr" className="block text-xs font-medium text-slate-700 mb-1">Address</label>
            <input id="np-addr" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label htmlFor="np-hist" className="block text-xs font-medium text-slate-700 mb-1">Clinical History</label>
            <textarea id="np-hist" rows={2} value={form.clinicalHistory} onChange={(e) => setForm({ ...form, clinicalHistory: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button type="submit">Save Patient</Button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
