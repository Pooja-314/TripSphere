'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RequireRole } from '@/components/RequireRole';
import { Button, Card, Empty, PageTitle, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';

function Notifications() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api('/api/notifications') });
  const readAll = useMutation({
    mutationFn: () => api('/api/notifications/read-all', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const readOne = useMutation({
    mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  return (
    <div>
      <PageTitle
        title="Notifications"
        action={
          <Button variant="outline" disabled={!q.data?.unread} onClick={() => readAll.mutate()}>
            Mark all read
          </Button>
        }
      />
      {q.isLoading ? (
        <Spinner />
      ) : !q.data?.items.length ? (
        <Empty>You're all caught up.</Empty>
      ) : (
        <div className="space-y-2">
          {q.data.items.map((n: any) => (
            <Card
              key={n.id}
              className={`flex items-start justify-between gap-4 py-3 ${n.readAt ? 'opacity-60' : ''}`}
            >
              <div>
                <p className="font-medium">{n.title}</p>
                <p className="text-sm text-ink-soft">{n.body}</p>
                <p className="mt-1 text-xs text-ink-soft">{dateTime(n.createdAt)}</p>
              </div>
              {!n.readAt && (
                <Button variant="ghost" onClick={() => readOne.mutate(n.id)}>
                  Mark read
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole>
      <Notifications />
    </RequireRole>
  );
}
