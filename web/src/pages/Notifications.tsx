import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { formatFull } from '../format';

export interface Notice {
  id: string; kind: 'faellig' | 'frist' | 'planung'; title: string; url: string; createdAt: string;
  readAt: string | null; resolvedAt: string | null; sendCount: number;
}
const kindLabel = { faellig: 'Fällig', frist: 'Frist', planung: 'Planung' } as const;

export const useNotices = () =>
  useQuery({ queryKey: ['notifications'], queryFn: () => api<Notice[]>('/api/notifications'), refetchInterval: 60_000 });

/** In-App-Benachrichtigungen: Alternative, falls Push nicht erlaubt ist. Offenes bleibt sichtbar, bis es bearbeitet ist. */
export function NotificationsPage() {
  const q = useNotices();
  const qc = useQueryClient();
  const open = q.data?.filter((n) => !n.resolvedAt) ?? [];
  const done = q.data?.filter((n) => n.resolvedAt) ?? [];
  const read = async (n: Notice) => {
    if (!n.readAt) await api(`/api/notifications/${n.id}/read`, { body: {} });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  return (
    <>
      <h1>Erinnerungen</h1>
      <p className="muted">Offene Erinnerungen bleiben hier stehen, bis du die Aufgabe bearbeitest (Stand, Wiedervorlage, erledigt). Wegwischen auf dem Handy zählt nicht als erledigt.</p>
      {open.length === 0 && <p className="empty">Keine offenen Erinnerungen.</p>}
      <ul className="list">
        {open.map((n) => (
          <li key={n.id} className={`card ${n.readAt ? '' : 'attention'}`}>
            <Link to={n.url} onClick={() => read(n)}><strong>{n.title}</strong></Link>
            <div className="meta"><span className={`badge ${n.kind === 'frist' ? 'deadline' : 'info'}`}>{kindLabel[n.kind]}</span><span>{formatFull(n.createdAt)}</span>{n.sendCount > 1 && <span>{n.sendCount}× erinnert</span>}</div>
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <>
          <h2 className="section-title">Kürzlich erledigt</h2>
          <ul className="list">
            {done.map((n) => (
              <li key={n.id} className="card"><span className="muted">{n.title}</span></li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
