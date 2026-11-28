import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  CheckCircle2,
  Clock,
  FileEdit,
  FileText,
  Mic,
  Stethoscope,
  Users,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { Badge, Button, Card } from '@/components/ui';

interface DashboardData {
  stats: {
    TotalPatients: number;
    TotalExaminations: number;
    DraftReports: number;
    PendingReports: number;
    ApprovedReports: number;
    TotalReports: number;
  };
  recentPatients: Array<{
    Id: number;
    PatientCode: string;
    FullName: string;
    AgeYears: number | null;
    Sex: string | null;
    ReferringDoctor: string | null;
    CreatedAt: string;
  }>;
  recentReports: Array<{
    Id: number;
    ReportCode: string;
    Specialty: string;
    Status: string;
    CurrentVersion: number;
    PatientCode: string;
    PatientName: string;
    Modality: string;
    ExaminationType: string;
    CreatedAt: string;
  }>;
  recentActivity: Array<{
    Id: number;
    Action: string;
    EntityType: string;
    EntityId: string | null;
    ActorName: string | null;
    ActorRole: string | null;
    CreatedAt: string;
  }>;
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<DashboardData>('/api/dashboard')
      .then(setData)
      .catch((err) => setError(err.message));
  }, []);

  if (error) {
    return <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>;
  }

  if (!data) {
    return <div className="text-sm text-slate-500">Loading clinical dashboard from SQL Server...</div>;
  }

  const statCards = [
    { label: 'Total Patients', value: data.stats.TotalPatients, icon: Users, tone: 'text-teal-700 bg-teal-50' },
    { label: 'Examinations', value: data.stats.TotalExaminations, icon: Stethoscope, tone: 'text-sky-700 bg-sky-50' },
    { label: 'Draft Reports', value: data.stats.DraftReports, icon: FileEdit, tone: 'text-slate-700 bg-slate-100' },
    { label: 'Pending Review', value: data.stats.PendingReports, icon: Clock, tone: 'text-amber-700 bg-amber-50' },
    { label: 'Approved Reports', value: data.stats.ApprovedReports, icon: CheckCircle2, tone: 'text-emerald-700 bg-emerald-50' },
  ];

  const statusTone = (status: string) => {
    if (status === 'Approved') return 'emerald';
    if (status === 'PendingReview') return 'amber';
    return 'slate';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Clinical Command Dashboard</h1>
          <p className="text-sm text-slate-600">
            Live SQL Server metrics across patient registration, diagnostic examinations, and signed reports.
          </p>
        </div>
        <Link to="/voice">
          <Button size="lg">
            <Mic className="h-4 w-4" />
            Open Voice Reporting Workspace
          </Button>
        </Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {statCards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.label} className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">{c.label}</span>
                <span className={`rounded-lg p-2 ${c.tone}`}>
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900">{c.value}</div>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Patients</h2>
            <Link to="/patients" className="text-xs font-medium text-teal-700 hover:underline">
              View all
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentPatients.map((p) => (
              <div key={p.Id} className="flex items-center justify-between py-2.5 text-sm">
                <div>
                  <div className="font-medium text-slate-900">{p.FullName}</div>
                  <div className="text-xs text-slate-500">
                    {p.PatientCode} • {p.AgeYears ?? 'NULL'} yrs • {p.Sex ?? 'NULL'} • Ref: {p.ReferringDoctor ?? 'NULL'}
                  </div>
                </div>
                <span className="text-xs text-slate-400">{p.CreatedAt.slice(0, 10)}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Reports</h2>
            <Link to="/reports" className="text-xs font-medium text-teal-700 hover:underline">
              Manage reports
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentReports.map((r) => (
              <Link key={r.Id} to={`/reports?id=${r.Id}`} className="flex items-center justify-between py-2.5 text-sm hover:bg-slate-50 rounded px-1">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-medium text-slate-900">
                    <FileText className="h-3.5 w-3.5 text-teal-700" />
                    <span>{r.ReportCode}</span>
                    <span className="text-slate-400">—</span>
                    <span className="truncate">{r.PatientName}</span>
                  </div>
                  <div className="text-xs text-slate-500">
                    {r.Specialty} • {r.Modality} ({r.ExaminationType}) • v{r.CurrentVersion}
                  </div>
                </div>
                <Badge tone={statusTone(r.Status)}>{r.Status}</Badge>
              </Link>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex items-center gap-2">
          <Activity className="h-4 w-4 text-teal-700" />
          <h2 className="text-base font-semibold text-slate-900">Recent Clinical Activity & Audit Trail</h2>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {data.recentActivity.map((a) => (
            <div key={a.Id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
              <div className="font-semibold text-slate-800">{a.Action}</div>
              <div className="mt-1 text-slate-600">
                {a.EntityType} {a.EntityId ? `#${a.EntityId}` : ''}
              </div>
              <div className="mt-1 text-slate-500">
                By {a.ActorName || 'System'} ({a.ActorRole || 'SYS'})
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {a.CreatedAt.slice(0, 19).replace('T', ' ')}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
