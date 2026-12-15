import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Todo } from '../api';
import { useApp } from '../context';
import { formatFull } from '../format';
import { Dialog } from '../components/Dialog';
import { kind as docKind, PreviewDialog, size, type Doc } from '../components/Documents';
import { IconFile } from '../icons';

interface MailAttachment { id: string; name: string; mimeType: string; sizeBytes: number; scanStatus: Doc['scanStatus'] }
interface Mail {
  id: string; fromAddr: string; toAddr: string; subject: string; sentAt: string | null; createdAt: string; body: string;
  skipped: string; status: 'neu' | 'zugeordnet' | 'verworfen'; caseId: string | null; caseTitle: string | null;
  attachments: MailAttachment[];
}
export interface MailAccountInfo {
  available: boolean;
  account: null | {
    host: string; port: number; secure: boolean; username: string; folder: string; workspaceId: string; enabled: boolean;
    lastCheckAt: string | null; lastOkAt: string | null; lastError: string | null;
  };
}

/** Anzahl neuer E-Mails (für Hinweis auf der Startseite und in der Navigation). */
export function useMailCount() {
  return useQuery({ queryKey: ['mail', 'count'], queryFn: () => api<{ neu: number }>('/api/mail/count'), refetchInterval: 5 * 60_000 });
}

/** E-Mail-Eingang: neue Mails ansehen und je Mail entscheiden – nichts wird automatisch zugeordnet. */
export function MailInboxPage() {
  const qc = useQueryClient();
  const { toast } = useApp();
  const acc = useQuery({ queryKey: ['mail', 'account'], queryFn: () => api<MailAccountInfo>('/api/mail/account') });
  const q = useQuery({ queryKey: ['mail', 'list'], queryFn: () => api<Mail[]>('/api/mail') });
  const [checking, setChecking] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['mail'] });
  const check = async () => {
    setChecking(true);
    try {
      const r = await api<{ imported: number }>('/api/mail/check', { body: {} });
      toast(r.imported ? `${r.imported} neue E-Mail${r.imported === 1 ? '' : 's'}` : 'Keine neuen E-Mails');
      refresh();
    } catch (e) { toast(e instanceof Error ? e.message : 'Abruf fehlgeschlagen'); refresh(); }
    finally { setChecking(false); }
  };
  const a = acc.data?.account;
  return (
    <>
      <div className="row" style={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <h1>E-Mail-Eingang</h1>
        {a && <button className="btn small" onClick={check} disabled={checking}>{checking ? 'Ruft ab …' : 'Jetzt abrufen'}</button>}
      </div>
      {acc.data && !a && (
        <div className="card">
          <p>Hier landen E-Mails aus deinem Ablage-Postfach. Du entscheidest bei jeder Mail, ob sie zu einer Aufgabe gehört, eine neue Aufgabe wird oder weg kann.</p>
          <Link className="btn primary" to="/mehr#postfach">Postfach einrichten</Link>
        </div>
      )}
      {a && (
        <p className="muted small-note">
          {a.username} · wird alle paar Minuten abgerufen{a.lastOkAt ? `, zuletzt ${formatFull(a.lastOkAt)}` : ''}.
        </p>
      )}
      {a?.lastError && <div className="alert warn">{a.lastError}. <Link to="/mehr#postfach">Zugang prüfen</Link></div>}
      {q.isLoading && <p className="muted">Lädt …</p>}
      {q.error && <div className="alert error">{(q.error as Error).message}</div>}
      {q.data && q.data.length === 0 && a && <p className="empty">Keine neuen E-Mails.</p>}
      <ul className="list">
        {q.data?.map((m) => <MailCard key={m.id} mail={m} onDone={refresh} />)}
      </ul>
    </>
  );
}

function MailCard({ mail, onDone }: { mail: Mail; onDone: () => void }) {
  const { toast } = useApp();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [preview, setPreview] = useState<Doc | null>(null);
  const [busy, setBusy] = useState(false);
  const long = mail.body.length > 280;
  const run = async (fn: () => Promise<{ caseId?: string } | void>, msg: string, go = false) => {
    setBusy(true);
    try {
      const r = await fn();
      toast(msg);
      qc.invalidateQueries({ queryKey: ['todos'] });
      qc.invalidateQueries({ queryKey: ['case'] });
      onDone();
      if (go && r && r.caseId) nav(`/todo/${r.caseId}`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
    finally { setBusy(false); }
  };
  return (
    <li className="card mail-card">
      <div className="meta"><strong>{mail.fromAddr || 'Unbekannter Absender'}</strong> · {formatFull(mail.sentAt ?? mail.createdAt)}</div>
      <h3 className="mail-subject">{mail.subject || '(ohne Betreff)'}</h3>
      {mail.body && (
        <div className="entry-body">{open || !long ? mail.body : mail.body.slice(0, 280) + ' …'}</div>
      )}
      {long && <button className="linkbtn" onClick={() => setOpen(!open)}>{open ? 'Weniger anzeigen' : 'Ganze E-Mail anzeigen'}</button>}
      {mail.attachments.length > 0 && (
        <ul className="list attach-list">
          {mail.attachments.map((d) => (
            <li key={d.id}>
              <button className="attach-chip" onClick={() => setPreview({ ...d, workspaceId: '', caseId: null, category: 'E-Mail', createdAt: mail.createdAt, version: 1, uploadedByName: '' })}>
                <IconFile size={16} /> {d.name} <span className="muted">({docKind(d.mimeType)}, {size(d.sizeBytes)})</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {mail.skipped && <div className="alert warn" style={{ whiteSpace: 'pre-line' }}>{mail.skipped}</div>}
      <div className="wrap" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={busy} onClick={() => setPicking(true)}>Zu Aufgabe hinzufügen</button>
        <button className="btn" disabled={busy} onClick={() => run(() => api(`/api/mail/${mail.id}/new-case`, { body: {} }), 'Neue Aufgabe angelegt', true)}>Als neue Aufgabe</button>
        <button className="btn danger" disabled={busy} onClick={() => setConfirmDiscard(true)}>Löschen</button>
      </div>
      {picking && (
        <PickTodoDialog subject={mail.subject} onClose={() => setPicking(false)} onPick={(t) => {
          setPicking(false);
          run(() => api(`/api/mail/${mail.id}/assign`, { body: { caseId: t.id } }), `Als Eintrag zu „${t.title}“ gespeichert`);
        }} />
      )}
      {confirmDiscard && (
        <Dialog title="E-Mail endgültig löschen?" onClose={() => setConfirmDiscard(false)} actions={<>
          <button className="btn" onClick={() => setConfirmDiscard(false)}>Abbrechen</button>
          <button className="btn danger" onClick={() => { setConfirmDiscard(false); run(async () => { const r = await api<{ serverDeleted: boolean }>(`/api/mail/${mail.id}/discard`, { body: {} }); if (!r.serverDeleted) toast('Gelöscht. Auf dem Mailserver wird es in wenigen Minuten erneut versucht.'); }, 'E-Mail gelöscht, auch auf dem Mailserver'); }}>Endgültig löschen</button>
        </>}>
          <p>Die E-Mail wird mit ihren Anhängen aus der App gelöscht und auch auf dem Mailserver endgültig entfernt, einschließlich Papierkorb („Gelöschte Objekte“). Das lässt sich nicht rückgängig machen.</p>
        </Dialog>
      )}
      {preview && <PreviewDialog doc={preview} onClose={() => setPreview(null)} />}
    </li>
  );
}

/** Aufgabe auswählen (mit Suche); passende Titel zum Betreff stehen oben. */
function PickTodoDialog({ subject, onPick, onClose }: { subject: string; onPick: (t: Todo) => void; onClose: () => void }) {
  const q = useQuery({ queryKey: ['todos', 'offen', 'pick'], queryFn: () => api<Todo[]>('/api/todos?status=offen') });
  const [term, setTerm] = useState('');
  const words = useMemo(() => subject.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !['antwort', 'weitergeleitet'].includes(w)), [subject]);
  const list = useMemo(() => {
    const all = q.data ?? [];
    const t = term.trim().toLowerCase();
    if (t) return all.filter((x) => x.title.toLowerCase().includes(t));
    const score = (x: Todo) => words.filter((w) => x.title.toLowerCase().includes(w)).length;
    return [...all].sort((x, y) => score(y) - score(x));
  }, [q.data, term, words]);
  return (
    <Dialog title="Zu welcher Aufgabe?" onClose={onClose} actions={<button className="btn" onClick={onClose}>Abbrechen</button>}>
      <label className="field">Suchen
        <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Titel der Aufgabe …" autoFocus />
      </label>
      {q.isLoading && <p className="muted">Lädt …</p>}
      {q.data && list.length === 0 && <p className="muted">Keine passende offene Aufgabe.</p>}
      <ul className="list pick-list">
        {list.slice(0, 50).map((t) => (
          <li key={t.id}><button className="pick-item" onClick={() => onPick(t)}>{t.title}</button></li>
        ))}
      </ul>
    </Dialog>
  );
}

const PRESETS: Array<{ label: string; host: string; port: number }> = [
  { label: 'IONOS (1&1)', host: 'imap.ionos.de', port: 993 },
  { label: 'Strato', host: 'imap.strato.de', port: 993 },
  { label: 'All-Inkl', host: '', port: 993 },
  { label: 'Hetzner (konsoleH)', host: 'mail.your-server.de', port: 993 },
  { label: 'Telekom (t-online)', host: 'secureimap.t-online.de', port: 993 },
  { label: 'GMX', host: 'imap.gmx.net', port: 993 },
  { label: 'WEB.DE', host: 'imap.web.de', port: 993 },
  { label: 'Anderer Anbieter', host: '', port: 993 },
];

/** Einstellungen „E-Mail-Postfach“ unter „Mehr“. Das Passwort wird nur verschlüsselt gespeichert und nie wieder angezeigt. */
export function MailSettings() {
  const { toast, workspaces } = useApp();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['mail', 'account'], queryFn: () => api<MailAccountInfo>('/api/mail/account') });
  const a = q.data?.account;
  const writable = workspaces.filter((w) => w.role !== 'reader');
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ host: '', port: 993, username: '', password: '', folder: 'INBOX', workspaceId: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (a) setF({ host: a.host, port: a.port, username: a.username, password: '', folder: a.folder, workspaceId: a.workspaceId });
    else if (writable[0] && !f.workspaceId) setF((x) => ({ ...x, workspaceId: (writable.find((w) => w.kind === 'geschaeftlich') ?? writable[0]).id }));
  }, [a?.host, a?.username, a?.workspaceId, writable.length]);
  useEffect(() => { if (location.hash === '#postfach') document.getElementById('postfach')?.scrollIntoView(); }, [q.data]);
  if (!q.data) return null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ messages: number }>('/api/mail/account', { method: 'PUT', body: { ...f, secure: true } });
      toast(`Verbindung klappt (${r.messages} E-Mails im Postfach). Neue E-Mails erscheinen im E-Mail-Eingang.`);
      setEditing(false);
      setF((x) => ({ ...x, password: '' }));
      qc.invalidateQueries({ queryKey: ['mail'] });
    } catch (e) { toast(e instanceof Error ? e.message : 'Speichern fehlgeschlagen'); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    await api('/api/mail/account/delete', { body: {} });
    qc.invalidateQueries({ queryKey: ['mail'] });
    toast('Postfach getrennt. Bereits übernommene E-Mails bleiben in der App.');
  };
  return (
    <>
      <h2 id="postfach">E-Mail-Postfach</h2>
      <div className="card">
        {!q.data.available ? (
          <p className="muted">Der E-Mail-Abruf wird beim nächsten Update des Servers eingeschaltet.</p>
        ) : a && !editing ? (
          <>
            <p><strong>{a.username}</strong> bei {a.host}</p>
            <p className="muted small-note">
              {a.lastError ? <span className="warn-text">{a.lastError}</span> : a.lastOkAt ? `Zuletzt abgerufen ${formatFull(a.lastOkAt)}` : 'Noch nicht abgerufen'}
              {' · '}Ziel: {workspaces.find((w) => w.id === a.workspaceId)?.name ?? '–'}
            </p>
            <div className="wrap">
              <Link className="btn" to="/post">E-Mail-Eingang öffnen</Link>
              <button className="btn" onClick={() => setEditing(true)}>Ändern</button>
              <button className="btn danger" onClick={remove}>Trennen</button>
            </div>
          </>
        ) : (
          <div className="stack">
            <p>Lege bei deinem Anbieter ein eigenes Postfach an (z. B. ablage@deine-domain.de) und trage hier die Zugangsdaten ein. Die App holt neue E-Mails ab und markiert sie als gelesen. Gelöscht wird im Postfach nur, was du im E-Mail-Eingang verwirfst (dann endgültig, auch aus dem Papierkorb). Das Passwort wird verschlüsselt gespeichert und nie wieder angezeigt.</p>
            <label className="field">Anbieter
              <select defaultValue="" onChange={(e) => { const p = PRESETS[Number(e.target.value)]; if (p) setF((x) => ({ ...x, host: p.host || x.host, port: p.port })); }}>
                <option value="" disabled>Bitte wählen (füllt die Serveradresse aus)</option>
                {PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
              </select>
            </label>
            <label className="field">Posteingangsserver (IMAP)
              <input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim() })} placeholder="z. B. imap.ionos.de" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            <label className="field">E-Mail-Adresse bzw. Benutzername
              <input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="ablage@deine-domain.de" />
            </label>
            <label className="field">Passwort des Postfachs{a ? ' (leer lassen = unverändert)' : ''}
              <input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
            </label>
            <details>
              <summary>Weitere Einstellungen</summary>
              <label className="field">Port
                <input type="number" value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} />
              </label>
              <label className="field">Ordner
                <input value={f.folder} onChange={(e) => setF({ ...f, folder: e.target.value })} />
              </label>
            </details>
            <label className="field">Neue Aufgaben aus E-Mails landen in
              <select value={f.workspaceId} onChange={(e) => setF({ ...f, workspaceId: e.target.value })}>
                {writable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </label>
            <div className="wrap">
              <button className="btn primary" disabled={busy || !f.host || !f.username || (!a && !f.password)} onClick={save}>{busy ? 'Prüft Verbindung …' : 'Verbindung prüfen und speichern'}</button>
              {a && <button className="btn" onClick={() => setEditing(false)}>Abbrechen</button>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
