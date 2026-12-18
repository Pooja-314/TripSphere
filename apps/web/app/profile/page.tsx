'use client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { RequireRole } from '@/components/RequireRole';
import { Button, Card, ErrorBox, Input, PageTitle } from '@/components/ui';
import { api, setAccessToken } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { label } from '@/lib/format';
import { fieldErrors, passwordSchema } from '@/lib/schemas';

function Profile() {
  const { user, setUser } = useAuth();
  const [p, setP] = useState({ fullName: user!.fullName, phone: user!.phone ?? '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [pwErr, setPwErr] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () =>
      api('/api/auth/me', { method: 'PATCH', body: { fullName: p.fullName, phone: p.phone || null } }),
    onSuccess: setUser,
  });
  const change = useMutation({
    mutationFn: () => api('/api/auth/change-password', { body: pw }),
    onSuccess: (s) => {
      setAccessToken(s.accessToken);
      setPw({ currentPassword: '', newPassword: '' });
    },
  });
  return (
    <div className="max-w-2xl space-y-6">
      <PageTitle title="Profile" sub={`${user!.email} · ${label(user!.role)}`} />
      <Card className="space-y-4">
        <Input
          label="Full name"
          value={p.fullName}
          onChange={(e) => setP({ ...p, fullName: e.target.value })}
        />
        <Input label="Phone" value={p.phone} onChange={(e) => setP({ ...p, phone: e.target.value })} />
        <ErrorBox error={save.error} />
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          {save.isSuccess ? 'Saved ✓' : 'Save profile'}
        </Button>
      </Card>
      <Card className="space-y-4">
        <h2 className="text-lg font-semibold">Change password</h2>
        <p className="text-xs text-ink-soft">Signs you out on all other devices.</p>
        <Input
          label="Current password"
          type="password"
          value={pw.currentPassword}
          onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })}
        />
        <Input
          label="New password"
          type="password"
          value={pw.newPassword}
          onChange={(e) => setPw({ ...pw, newPassword: e.target.value })}
          error={pwErr.newPassword}
        />
        <ErrorBox error={change.error} />
        <Button
          loading={change.isPending}
          onClick={() => {
            const r = passwordSchema.safeParse(pw.newPassword);
            if (!r.success) return setPwErr({ newPassword: fieldErrors(r.error)[''] });
            setPwErr({});
            change.mutate();
          }}
        >
          {change.isSuccess ? 'Password changed ✓' : 'Change password'}
        </Button>
      </Card>
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole>
      <Profile />
    </RequireRole>
  );
}
