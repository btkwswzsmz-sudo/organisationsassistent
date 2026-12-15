import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type FollowUpKind, type Todo } from '../api';
import { useApp } from '../context';
import { addDays, followUpKindLabel, followUpText, formatDue, formatFull, fromLocalInput, isOverdue, toLocalInput } from '../format';
import { Dialog } from '../components/Dialog';
import { MicButton } from '../components/MicButton';
import { IconPlus } from '../icons';
import { motivation, useOverview } from './Overview';
import { useMailCount } from './Mail';

export function useTodos(status: 'offen' | 'archiv' = 'offen') {
  const { scopeParam } = useApp();
  return useQuery({
    queryKey: ['todos', status, scopeParam],
    queryFn: () => api<Todo[]>(`/api/todos?status=${status}${scopeParam ? '&' + scopeParam : ''}`),
  });
}

/** Startseite: einfache To-do-Liste, nur Überschriften, per Ziehen sortierbar. */
export function TodoListPage() {
  const q = useTodos('offen');
  const qc = useQueryClient();
  const { toast, defaultWorkspaceId } = useApp();
  const [order, setOrder] = useState<Todo[]>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) setOrder(q.data); }, [q.data]);

  const add = async () => {
    const t = title.trim();
    if (!t || !defaultWorkspaceId) return;
    setBusy(true);
    try {
      await api('/api/cases', { body: { workspaceId: defaultWorkspaceId, title: t } });
      setTitle('');
      await qc.invalidateQueries({ queryKey: ['todos'] });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };

  const move = async (id: string, newOrder: Todo[]) => {
    const idx = newOrder.findIndex((t) => t.id === id);
    const before = order;
    setOrder(newOrder);
    try {
      await api(`/api/todos/${id}/move`, { body: { afterId: idx > 0 ? newOrder[idx - 1].id : null } });
      qc.invalidateQueries({ queryKey: ['todos'] });
    } catch (e) {
      setOrder(before);
      toast(e instanceof Error ? e.message : 'Verschieben fehlgeschlagen');
    }
  };

  const due = order.filter((t) => isOverdue(t.followUpAt)).length;
  const ov = useOverview();
  const m = ov.data ? motivation(ov.data) : null;
  const mail = useMailCount();
  return (
    <>
      <div className="row" style={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <h1>Aufgaben</h1>
        <Link to="/ueberblick" className="meta plainlink" aria-label="Überblick öffnen">
          <span className={'badge' + (ov.data?.openLimit && order.length > ov.data.openLimit ? ' warn' : '')}>{order.length} offen</span>
          {due > 0 && <span className="badge warn">{due} fällig</span>}
          <span className="badge info">Überblick ›</span>
        </Link>
      </div>
      {!!mail.data?.neu && <Link to="/post" className="alert info mail-hint">{mail.data.neu === 1 ? '1 neue E-Mail' : `${mail.data.neu} neue E-Mails`} im E-Mail-Eingang – jetzt zuordnen ›</Link>}
      {m && <p className={'motivation' + (m.warn ? ' warn' : '')}>{m.text}</p>}
      <form className="row todo-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <label className="grow"><span className="sr-only">Neue Aufgabe</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Neue Aufgabe …" maxLength={300} enterKeyHint="done" />
        </label>
        <button className="btn primary" disabled={!title.trim() || busy} aria-label="Aufgabe hinzufügen"><IconPlus /></button>
      </form>
      {q.isLoading && <p className="muted">Lädt …</p>}
      {q.error && <div className="alert error">{(q.error as Error).message}</div>}
      {q.data && order.length === 0 && <p className="empty">Alles erledigt. Neue Aufgaben oben eintragen oder mit „+“.</p>}
      <SortableList items={order} onMove={move} />
      <p className="muted small-note">Zum Sortieren am Griff ⠿ ziehen (oder Griff antippen und Pfeiltasten nutzen). Erledigtes findest du im <Link to="/archiv">Archiv</Link>.</p>
    </>
  );
}

function SortableList({ items, onMove }: { items: Todo[]; onMove: (id: string, order: Todo[]) => void }) {
  const listRef = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ id: string; order: Todo[] } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const shown = drag?.order ?? items;

  // Während des Ziehens auf das ganze Fenster hören: beim Umsortieren verschiebt React die Zeilen im DOM,
  // dabei kann die Zeigerbindung an den Griff verloren gehen (iPhone/Safari und Chrome).
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !listRef.current) return;
      e.preventDefault();
      const rows = Array.from(listRef.current.children) as HTMLElement[];
      const others = d.order.filter((t) => t.id !== d.id);
      // Zielposition: Anzahl der anderen Zeilen, deren Mitte oberhalb des Zeigers liegt
      let target = 0;
      for (const r of rows) {
        if (r.dataset.id === d.id) continue;
        const b = r.getBoundingClientRect();
        if (b.top + b.height / 2 < e.clientY) target++;
      }
      const me = d.order.find((t) => t.id === d.id)!;
      const next = [...others.slice(0, target), me, ...others.slice(target)];
      if (next.map((t) => t.id).join() !== d.order.map((t) => t.id).join()) setDrag({ id: d.id, order: next });
    };
    const end = () => {
      const d = dragRef.current;
      setDrag(null);
      if (d && d.order.map((t) => t.id).join() !== items.map((t) => t.id).join()) onMove(d.id, d.order);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [drag !== null]);

  const start = (e: RPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDrag({ id, order: items });
  };
  const key = (e: React.KeyboardEvent, id: string) => {
    const i = items.findIndex((t) => t.id === id);
    const j = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -2;
    if (j < 0 || j >= items.length) return;
    e.preventDefault();
    const next = items.filter((t) => t.id !== id);
    next.splice(j, 0, items[i]);
    onMove(id, next);
    window.setTimeout(() => (listRef.current?.querySelector(`[data-id="${id}"] .handle`) as HTMLElement | null)?.focus(), 50);
  };

  return (
    <ul className="list todo-list" ref={listRef}>
      {shown.map((t) => (
        <li key={t.id} data-id={t.id} className={'todo-row' + (drag?.id === t.id ? ' dragging' : '')}>
          <button className="handle" aria-label={`„${t.title}“ verschieben (Pfeiltasten)`}
            onPointerDown={(e) => start(e, t.id)}
            onKeyDown={(e) => key(e, t.id)}>⠿</button>
          <Link to={`/todo/${t.id}`} className="todo-link">
            <span className="todo-title">{t.title}</span>
            {(t.followUpAt || t.nextDeadlineAt) && (
              <span className="meta">
                {t.followUpAt && (
                  <span className={isOverdue(t.followUpAt) ? 'overdue' : ''}>
                    {followUpText(t.followUpKind, t.followUpNote, t.followUpAt)}
                  </span>
                )}
                {t.nextDeadlineAt && <span className="badge deadline">Frist {formatDue(t.nextDeadlineAt)}</span>}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ArchivePage() {
  const q = useTodos('archiv');
  return (
    <>
      <h1>Archiv</h1>
      <p className="muted">Erledigte Aufgaben. Sie bleiben mit Dokumentation und Anhängen erhalten und lassen sich wieder öffnen.</p>
      {q.isLoading && <p className="muted">Lädt …</p>}
      {q.data?.length === 0 && <p className="empty">Noch nichts archiviert.</p>}
      <ul className="list todo-list">
        {q.data?.map((t) => (
          <li key={t.id} className="todo-row">
            <Link to={`/todo/${t.id}`} className="todo-link">
              <span className="todo-title">{t.title}</span>
              <span className="meta">erledigt {formatFull(t.closedAt)}{t.attachmentCount > 0 && ` · ${t.attachmentCount} Anhänge`}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Wiedervorlage bearbeiten: Datum/Uhrzeit, Art (Rückfrage, E-Mail, Abarbeiten, frei) und Notiz. */
export function FollowUpFields({ at, kind, note, onChange }: {
  at: string | null; kind: FollowUpKind | null; note: string;
  onChange: (v: { at: string | null; kind: FollowUpKind | null; note: string }) => void;
}) {
  const set = (p: Partial<{ at: string | null; kind: FollowUpKind | null; note: string }>) =>
    onChange({ at, kind, note, ...p });
  return (
    <>
      <div className="tabs" role="group" aria-label="Art der Wiedervorlage">
        {(Object.keys(followUpKindLabel) as FollowUpKind[]).map((k) => (
          <button type="button" key={k} aria-pressed={kind === k} onClick={() => set({ kind: k })}>{followUpKindLabel[k]}</button>
        ))}
      </div>
      <label className="field">Wann?
        <input type="datetime-local" value={toLocalInput(at)} onChange={(e) => set({ at: fromLocalInput(e.target.value) })} />
      </label>
      <div className="wrap" style={{ marginBottom: 10 }}>
        {[['Morgen', 1], ['In 3 Tagen', 3], ['In 1 Woche', 7], ['In 2 Wochen', 14]].map(([l, d]) => (
          <button type="button" key={l} className="btn small" onClick={() => set({ at: addDays(d as number) })}>{l}</button>
        ))}
      </div>
      <label className="field">{kind === 'frei' ? 'Was ist zu tun?' : 'Notiz zur Wiedervorlage'} <span className="hint">(optional)</span>
        <input value={note} maxLength={500} onChange={(e) => set({ note: e.target.value })}
          placeholder={kind === 'email' ? 'z. B. Angebot per Mail nachfassen' : kind === 'rueckfrage' ? 'z. B. bei Frau Muster anrufen' : ''} />
      </label>
    </>
  );
}

/** „+“: neues To-do mit optionaler Wiedervorlage, Eingabe auch per Sprache. */
export function NewTodoDialog({ onClose }: { onClose: () => void }) {
  const { writableWorkspaces, defaultWorkspaceId, toast } = useApp();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [title, setTitle] = useState('');
  const [ws, setWs] = useState(defaultWorkspaceId ?? '');
  const [fu, setFu] = useState<{ at: string | null; kind: FollowUpKind | null; note: string }>({ at: null, kind: null, note: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (open: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const c = await api<{ id: string }>('/api/cases', {
        body: { workspaceId: ws, title: title.trim(), followUpAt: fu.at, followUpKind: fu.at ? (fu.kind ?? 'abarbeiten') : fu.kind, followUpNote: fu.note },
      });
      await qc.invalidateQueries({ queryKey: ['todos'] });
      toast('Aufgabe angelegt');
      onClose();
      if (open) nav(`/todo/${c.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
      setBusy(false);
    }
  };
  return (
    <Dialog title="Neue Aufgabe" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn" disabled={!title.trim() || !ws || busy} onClick={() => save(true)}>Speichern und öffnen</button>
      <button className="btn primary" disabled={!title.trim() || !ws || busy} onClick={() => save(false)}>Speichern</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <label className="field">Überschrift
        <input value={title} autoFocus maxLength={300} onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && title.trim() && ws) save(false); }} />
      </label>
      <MicButton onText={(t) => setTitle((x) => (x ? x + ' ' : '') + t)} />
      {writableWorkspaces.length > 1 && (
        <label className="field">Bereich
          <select value={ws} onChange={(e) => setWs(e.target.value)}>
            {writableWorkspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
      <details>
        <summary className="summary-btn">Wiedervorlage setzen</summary>
        <FollowUpFields at={fu.at} kind={fu.kind} note={fu.note} onChange={setFu} />
      </details>
    </Dialog>
  );
}
