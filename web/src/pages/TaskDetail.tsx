import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type HistoryEvent, type Task } from '../api';
import { useApp } from '../context';
import { TaskItem, useInvalidate } from '../components/TaskItem';
import { HistoryList } from '../components/HistoryList';
import { DeleteDialog } from '../components/DeleteDialog';
import { formatFull } from '../format';

type TaskDetail = Task & { role: string; history: HistoryEvent[]; notes: Array<{ id: string; body: string; createdAt: string; author: string }> };

/** Eigene Seite für eine Aufgabe (wichtig für Aufgaben ohne Vorgang, z. B. aus Suche und Erinnerungen). */
export function TaskDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const q = useQuery({ queryKey: ['task', id], queryFn: () => api<TaskDetail>(`/api/tasks/${id}`) });
  const [deleting, setDeleting] = useState(false);
  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (!q.data) return <p className="empty">Diese Aufgabe gibt es nicht (mehr).</p>;
  const t = q.data;
  return (
    <>
      <h1>Aufgabe</h1>
      {t.caseId && <p><Link to={`/themen/${t.caseId}`}>Zum Vorgang „{t.caseTitle ?? 'Vorgang'}“</Link></p>}
      <ul className="list"><TaskItem task={t} /></ul>
      {t.description && <div className="card" style={{ whiteSpace: 'pre-wrap' }}>{t.description}</div>}
      {t.notes.length > 0 && (
        <section>
          <h2>Stand-Notizen</h2>
          <ul className="list">
            {t.notes.map((n) => (
              <li key={n.id} className="card"><div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div><div className="meta">{formatFull(n.createdAt)} · {n.author}</div></li>
            ))}
          </ul>
        </section>
      )}
      <div style={{ marginTop: 20 }}><HistoryList events={t.history} /></div>
      {t.role !== 'reader' && (
        <p style={{ marginTop: 20 }}><button className="btn small danger" onClick={() => setDeleting(true)}>Aufgabe löschen …</button></p>
      )}
      {deleting && (
        <DeleteDialog what="Aufgabe" url={`/api/tasks/${t.id}/delete`}
          detail={t.isHardDeadline ? 'Achtung: Diese Aufgabe ist eine verbindliche Frist.' : undefined}
          onClose={() => setDeleting(false)}
          onDeleted={() => { toast('Aufgabe gelöscht'); invalidate(); navigate(t.caseId ? `/themen/${t.caseId}` : '/'); }} />
      )}
    </>
  );
}
