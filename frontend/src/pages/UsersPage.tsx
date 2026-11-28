import React, { useEffect, useState } from 'react';
import { ShieldCheck, UserPlus } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { UserRole } from '@/types';
import { Badge, Button, Card, ModalDialog } from '@/components/ui';

interface UserRow {
  Id: number;
  Email: string;
  FullName: string;
  Role: UserRole;
  RegistrationNo: string | null;
  Qualification: string | null;
  IsActive: boolean;
  CreatedAt: string;
}

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: 'Password123!',
    role: 'Radiologist' as UserRole,
    registrationNo: '',
    qualification: '',
  });

  const load = () => {
    apiFetch<{ users: UserRow[] }>('/api/users')
      .then((d) => setUsers(d.users))
      .catch((err) => setError(err.message));
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowCreate(false);
      setForm({ fullName: '', email: '', password: 'Password123!', role: 'Radiologist', registrationNo: '', qualification: '' });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const toggleActive = async (u: UserRow) => {
    await apiFetch(`/api/users/${u.Id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !u.IsActive }),
    });
    load();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-teal-700" /> User Management (Admin)
          </h1>
          <p className="text-sm text-slate-600">
            Manage clinician accounts, registration numbers, and role-based access (Admin, Radiologist, Pathologist).
          </p>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <UserPlus className="h-4 w-4" /> Add Clinician / User
        </Button>
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <Card className="overflow-hidden">
        <div tabIndex={0} role="region" aria-label="Users table" className="clinical-table-wrapper">
          <table className="text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Registration / Qualification</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.Id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{u.FullName}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{u.Email}</td>
                  <td className="px-4 py-3"><Badge tone="teal">{u.Role}</Badge></td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {u.RegistrationNo || '—'} {u.Qualification ? `• ${u.Qualification}` : ''}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={u.IsActive ? 'emerald' : 'red'}>{u.IsActive ? 'Active' : 'Disabled'}</Badge>
                  </td>
                  <td className="px-4 py-3">
                    <Button size="sm" variant="outline" onClick={() => void toggleActive(u)}>
                      {u.IsActive ? 'Disable' : 'Activate'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ModalDialog open={showCreate} onClose={() => setShowCreate(false)} title="Create Clinical Account">
        <form onSubmit={handleCreate} className="space-y-3 text-sm">
          <div>
            <label htmlFor="cu-name" className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
            <input id="cu-name" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label htmlFor="cu-email" className="block text-xs font-medium text-slate-700 mb-1">Email *</label>
            <input id="cu-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cu-role" className="block text-xs font-medium text-slate-700 mb-1">Role *</label>
              <select id="cu-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="Radiologist">Radiologist</option>
                <option value="Pathologist">Pathologist</option>
                <option value="Admin">Admin</option>
              </select>
            </div>
            <div>
              <label htmlFor="cu-pass" className="block text-xs font-medium text-slate-700 mb-1">Initial Password *</label>
              <input id="cu-pass" type="password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cu-reg" className="block text-xs font-medium text-slate-700 mb-1">Medical Reg. No</label>
              <input id="cu-reg" value={form.registrationNo} onChange={(e) => setForm({ ...form, registrationNo: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="cu-qual" className="block text-xs font-medium text-slate-700 mb-1">Qualification</label>
              <input id="cu-qual" value={form.qualification} onChange={(e) => setForm({ ...form, qualification: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button type="submit">Create Account</Button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
