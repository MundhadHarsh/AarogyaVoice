import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  FileText,
  LayoutDashboard,
  LogOut,
  Mic,
  Settings,
  ShieldCheck,
  Stethoscope,
  Users,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { Badge, Button, cn } from '@/components/ui';

export function Layout() {
  const { user, isDemoMode, logout } = useAuth();
  const navigate = useNavigate();

  const navItems = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/voice', label: 'Voice Workspace', icon: Mic },
    { to: '/patients', label: 'Patients', icon: Users },
    { to: '/examinations', label: 'Examinations', icon: Stethoscope },
    { to: '/reports', label: 'Reports', icon: FileText },
    { to: '/settings', label: 'Settings & PDF Designer', icon: Settings },
  ];

  if (user?.role === 'Admin') {
    navItems.push({ to: '/users', label: 'User Management', icon: ShieldCheck });
  }

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-700 text-white shadow-xs">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-slate-900">AarogyaVoice LIS</div>
            <div className="text-[11px] font-medium text-teal-700">Clinical Voice Reporting</div>
          </div>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                    isActive
                      ? 'bg-teal-50 text-teal-800 border border-teal-200/70'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-3">
          {isDemoMode && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <div className="font-semibold">Demo AI Mode Active</div>
              <div className="mt-0.5 text-[11px] text-amber-800">
                Add <code className="font-mono">GEMINI_API_KEY</code> in backend <code className="font-mono">.env</code> for live Gemini 3.5 Transcribe.
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-900">{user?.fullName}</div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <Badge tone="teal">{user?.role}</Badge>
              </div>
            </div>
            <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign out" aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {isDemoMode && (
          <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50/90 px-6 py-2 text-xs text-amber-900">
            <span>
              <strong>DEMO MODE:</strong> Running with SQL Server 2022 persistence and simulated Gemini 3.5 Transcribe / Report AI (no external API key configured).
            </span>
            <Badge tone="amber">DEMO MODE</Badge>
          </div>
        )}
        <main className="flex-1 p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
