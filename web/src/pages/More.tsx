import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Workspace } from '../api';
import { useApp } from '../context';
import { useLogout } from '../App';
import { Dialog } from '../components/Dialog';
import { useInvalidate } from '../components/TaskItem';
import { formatFull, kindLabel, roleLabel } from '../format';
import { deviceName, passkeysSupported, registerPasskey } from '../passkey';
import { applyTheme, THEMES } from '../theme';
import { MailSettings } from './Mail';
import { currentSubscription, disablePush, enablePush, isIos, isStandalone, pushSupported } from '../push';

export function MorePage() {
  const { user, workspaces } = useApp();
  const logout = useLogout();
  const [creating, setCreating] = useState(false);
  const [members, setMembers] = useState<Workspace | null>(null);
  const [pwDialog, setPwDialog] = useState(false);
  const { toast } = useApp();
  const logoutOthers = async () => {
    try {
      const r = await api<{ ended: number }>('/api/auth/logout-others', { body: {} });
      toast(r.ended ? `${r.ended} ${r.ended === 1 ? 'anderes Gerät' : 'andere Geräte'} abgemeldet` : 'Keine anderen Geräte angemeldet');
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
  };
  return (
    <>
      <h1>Mehr</h1>
      <ul className="list">
        {[['/ueberblick', 'Überblick (offene Aufgaben)'], ['/suche', 'Suche'], ['/post', 'E-Mail-Eingang'], ['/eingang', 'Eingangskorb'], ['/heute', 'Tagescockpit (bisherige Startseite)'], ['/planung', '14-Tage-Planung'], ['/themen', 'Vorgänge (bisherige Ansicht)'], ['/warteliste', 'Warteliste'], ['/kontakte', 'Ansprechpartner']].map(([to, l]) => (
          <li key={to} className="card"><Link to={to}>{l}</Link></li>
        ))}
      </ul>
      <Appearance />
      <CalendarFeed />
      <MailSettings />
      <h2 className="section-title">
        <span>Arbeitsbereiche</span>
        <button className="btn small" onClick={() => setCreating(true)}>Neu</button>
      </h2>
      <ul className="list">
        {workspaces.map((w) => (
          <li key={w.id} className="card row" style={{ alignItems: 'center' }}>
            <div className="grow">
              <strong>{w.name}</strong>
              <div className="meta"><span className="badge">{kindLabel[w.kind]}</span><span>Deine Rolle: {roleLabel[w.role]}</span><span>· {w.memberCount} {w.memberCount === 1 ? 'Mitglied' : 'Mitglieder'}</span></div>
            </div>
            {w.kind !== 'privat' && <button className="btn small" onClick={() => setMembers(w)}>Mitglieder</button>}
          </li>
        ))}
      </ul>
      <Passkeys />
      <Reminders />
      <Settings />
      <Account />
      <BackupStatus />
      <InstallHint />
      <h2>Konto</h2>
      <div className="card">
        <div>{user.displayName}</div>
        <div className="muted">{user.email} · Zeitzone {user.timeZone}</div>
        <div className="wrap" style={{ marginTop: 10 }}>
          <button className="btn" onClick={() => setPwDialog(true)}>Passwort ändern</button>
          <button className="btn" onClick={logoutOthers}>Andere Geräte abmelden</button>
          <button className="btn" onClick={logout}>Abmelden</button>
        </div>
      </div>
      <p className="muted" style={{ fontSize: '0.85rem' }}>Version 0.11 · Umbau: Kalender-Abo</p>
      {creating && <CreateWorkspace onClose={() => setCreating(false)} />}
      {pwDialog && <ChangePassword onClose={() => setPwDialog(false)} />}
      {members && <Members ws={members} onClose={() => setMembers(null)} />}
    </>
  );
}

function CreateWorkspace({ onClose }: { onClose: () => void }) {
  const invalidate = useInvalidate();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'gemeinsam' | 'geschaeftlich' | 'privat'>('gemeinsam');
  const save = async () => {
    await api('/api/workspaces', { body: { name, kind } });
    invalidate();
    onClose();
  };
  return (
    <Dialog title="Neuer Arbeitsbereich" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!name.trim()}>Anlegen</button>
    </>}>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
      <label className="field">Art
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="gemeinsam">Gemeinsam (mit anderen teilen)</option>
          <option value="geschaeftlich">Geschäftlich</option>
          <option value="privat">Privat (nie teilbar)</option>
        </select>
      </label>
    </Dialog>
  );
}

function Members({ ws, onClose }: { ws: Workspace; onClose: () => void }) {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['members', ws.id], queryFn: () => api<any[]>(`/api/workspaces/${ws.id}/members`) });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const canManage = ws.role === 'owner' || ws.role === 'admin';
  const add = async () => {
    try {
      await api(`/api/workspaces/${ws.id}/members`, { body: { email, role } });
      setEmail('');
      invalidate();
    } catch (e: any) {
      toast(e.status === 404 ? 'Keine Person mit dieser E-Mail registriert. Einladungen per E-Mail folgen später.' : e.message);
    }
  };
  const remove = async (userId: string) => {
    try {
      await api(`/api/workspaces/${ws.id}/members/${userId}`, { method: 'DELETE' });
      invalidate();
    } catch (e: any) {
      toast(e.message);
    }
  };
  return (
    <Dialog title={`Mitglieder: ${ws.name}`} onClose={onClose} actions={<button className="btn" onClick={onClose}>Schließen</button>}>
      <ul className="list">
        {q.data?.map((m) => (
          <li key={m.id} className="row" style={{ alignItems: 'center', minHeight: 44 }}>
            <div className="grow">{m.displayName} <span className="muted">· {roleLabel[m.role as keyof typeof roleLabel]}</span></div>
            {canManage && <button className="btn small danger" onClick={() => remove(m.id)}>Entfernen</button>}
          </li>
        ))}
      </ul>
      {canManage && (
        <>
          <h3 style={{ marginTop: 16 }}>Person hinzufügen</h3>
          <label className="field">E-Mail <span className="hint">(muss bereits registriert sein)</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field">Rolle
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="reader">Leser</option>
              <option value="editor">Bearbeiter</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <button className="btn primary" onClick={add} disabled={!email}>Hinzufügen</button>
        </>
      )}
    </Dialog>
  );
}

function Passkeys() {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['passkeys'], queryFn: () => api<any[]>('/api/passkeys') });
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const add = async (pw?: string) => {
    try {
      await registerPasskey(deviceName(), pw);
      setAskPassword(false);
      setPassword('');
      toast('Eingerichtet. Du kannst dich jetzt zusätzlich mit Touch ID / Face ID anmelden.');
      invalidate();
    } catch (e: any) {
      if (e instanceof ApiError && e.code === 'reauth_required') {
        if (askPassword) setPwError(e.message);
        setAskPassword(true);
        return;
      }
      if (/abort|cancel|NotAllowed/i.test(String(e?.name) + String(e?.message))) return;
      if (askPassword) setPwError(e.message ?? 'Fehlgeschlagen');
      else toast(e.message ?? 'Fehlgeschlagen');
    }
  };
  const remove = async (id: string) => {
    await api(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    invalidate();
  };
  return (
    <>
      <h2 className="section-title">
        <span>Anmeldung mit Touch ID / Face ID</span>
        {passkeysSupported() && <button className="btn small" onClick={() => add()}>Einrichten</button>}
      </h2>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>Zusätzlich mit Fingerabdruck oder Gesicht anmelden – dein Passwort bleibt gültig. Fingerabdruck bzw. Gesicht bleiben auf dem Gerät; gespeichert wird nur ein öffentlicher Schlüssel (Passkey).</p>
        {q.data?.length === 0 && <p className="empty">Noch kein Passkey eingerichtet.</p>}
        <ul className="list">
          {q.data?.map((p) => (
            <li key={p.id} className="row" style={{ alignItems: 'center', minHeight: 44 }}>
              <div className="grow">{p.name} <span className="muted">· seit {formatFull(p.createdAt)}{p.lastUsedAt ? ` · zuletzt ${formatFull(p.lastUsedAt)}` : ''}</span></div>
              <button className="btn small danger" onClick={() => remove(p.id)}>Entfernen</button>
            </li>
          ))}
        </ul>
      </div>
      {askPassword && (
        <Dialog title="Passwort bestätigen" onClose={() => { setAskPassword(false); setPwError(null); }} actions={<>
          <button className="btn" onClick={() => { setAskPassword(false); setPwError(null); }}>Abbrechen</button>
          <button className="btn primary" disabled={!password} onClick={() => { setPwError(null); add(password); }}>Weiter</button>
        </>}>
          <p>Bitte zur Sicherheit dein Passwort eingeben, bevor ein neuer Anmeldeweg hinzugefügt wird.</p>
          {pwError && <div className="alert error" role="alert">{pwError}</div>}
          <label className="field">Passwort<input type="password" autoComplete="current-password" value={password} autoFocus onChange={(e) => setPassword(e.target.value)} /></label>
        </Dialog>
      )}
    </>
  );
}

const HOLIDAY_REGIONS: Record<string, string> = {
  DE: 'Nur bundesweite Feiertage', 'DE-BW': 'Baden-Württemberg', 'DE-BY': 'Bayern', 'DE-BE': 'Berlin',
  'DE-BB': 'Brandenburg', 'DE-HB': 'Bremen', 'DE-HH': 'Hamburg', 'DE-HE': 'Hessen', 'DE-MV': 'Mecklenburg-Vorpommern',
  'DE-NI': 'Niedersachsen', 'DE-NW': 'Nordrhein-Westfalen', 'DE-RP': 'Rheinland-Pfalz', 'DE-SL': 'Saarland',
  'DE-SN': 'Sachsen', 'DE-ST': 'Sachsen-Anhalt', 'DE-SH': 'Schleswig-Holstein', 'DE-TH': 'Thüringen',
};

const PRIOS = [['kritisch', 'Kritisch'], ['hoch', 'Hoch'], ['normal', 'Normal'], ['niedrig', 'Niedrig']] as const;

function Settings() {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<{ followupDays: Record<string, number>; timeZone: string; holidayRegion: string }>('/api/settings') });
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const days = draft ?? q.data?.followupDays;
  if (!days) return null;
  const save = async () => {
    try {
      await api('/api/settings', { method: 'PATCH', body: { ...(draft ? { followupDays: days } : {}), ...(region ? { holidayRegion: region } : {}) } });
      setDraft(null);
      setRegion(null);
      toast('Einstellungen gespeichert');
      invalidate();
    } catch (e: any) {
      toast(e.message);
    }
  };
  return (
    <>
      <h2>Standard-Wiedervorlagen</h2>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>Wenn es zu einem Vorgang noch keine Erfahrungswerte gibt, schlägt die App die nächste Wiedervorlage nach so vielen Tagen vor:</p>
        <div className="grid2">
          {PRIOS.map(([k, l]) => (
            <label key={k} className="field">{l}
              <input type="number" min={1} max={365} value={days[k] ?? 7}
                onChange={(e) => setDraft({ ...days, [k]: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} />
            </label>
          ))}
        </div>
        <label className="field">Feiertage nach Bundesland <span className="hint">(Wiedervorlagen und Planung überspringen diese Tage)</span>
          <select value={region ?? q.data?.holidayRegion ?? 'DE'} onChange={(e) => setRegion(e.target.value)}>
            {Object.entries(HOLIDAY_REGIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <div className="muted" style={{ fontSize: '0.9rem', marginBottom: 8 }}>Zeitzone: {q.data?.timeZone}</div>
        <button className="btn primary" onClick={save} disabled={!draft && !region}>Speichern</button>
      </div>
    </>
  );
}

const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
interface ReminderSettings {
  planningWeekday: number; planningTime: string; dailyCapacity: number; quietStart: string; quietEnd: string;
  reminderRepeatHours: number; reminderMaxRepeats: number; pushEnabled: boolean;
}

function Reminders() {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<ReminderSettings & { followupDays: Record<string, number>; timeZone: string }>('/api/settings') });
  const devices = useQuery({ queryKey: ['push-devices'], queryFn: () => api<any[]>('/api/push/devices') });
  const sub = useQuery({ queryKey: ['push-sub'], queryFn: currentSubscription });
  const [draft, setDraft] = useState<Partial<ReminderSettings>>({});
  if (!q.data) return null;
  const v = { ...q.data, ...draft };
  const set = (k: keyof ReminderSettings, val: unknown) => setDraft({ ...draft, [k]: val });
  const save = async () => {
    try {
      await api('/api/settings', { method: 'PATCH', body: draft });
      setDraft({});
      toast('Gespeichert');
      invalidate();
    } catch (e: any) { toast(e.message); }
  };
  const turnOn = async () => {
    try {
      await enablePush();
      toast('Benachrichtigungen auf diesem Gerät eingeschaltet');
      invalidate();
      sub.refetch(); devices.refetch();
    } catch (e: any) { toast(e.message); }
  };
  const turnOff = async () => {
    await disablePush();
    sub.refetch(); devices.refetch();
  };
  const test = async () => {
    try {
      const r = await api<{ sent: number }>('/api/push/test', { body: {} });
      toast(r.sent ? 'Testnachricht verschickt' : 'Kein Gerät erreichbar');
    } catch (e: any) { toast(e.message); }
  };
  const removeDevice = async (id: string) => {
    await api(`/api/push/devices/${id}`, { method: 'DELETE' });
    devices.refetch();
  };
  const iosHint = isIos() && !isStandalone();
  return (
    <>
      <h2>Planung und Erinnerungen</h2>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Benachrichtigungen auf diesem Gerät</h3>
        <p className="muted" style={{ marginTop: 0 }}>Auf dem Sperrbildschirm steht nur ein neutraler Satz wie „Eine Erinnerung ist fällig.“ Die Einzelheiten siehst du erst in der App.</p>
        {iosHint ? (
          <p className="alert">Auf dem iPhone gehen Benachrichtigungen nur, wenn die App auf dem Home-Bildschirm liegt: in Safari „Teilen“ → „Zum Home-Bildschirm“, dann die App von dort öffnen.</p>
        ) : !pushSupported() ? (
          <p className="alert">Dieser Browser unterstützt keine Benachrichtigungen. Offene Erinnerungen findest du oben unter „Erinnerungen“.</p>
        ) : sub.data ? (
          <div className="wrap"><span className="badge ok">eingeschaltet</span><button className="btn small" onClick={test}>Test senden</button><button className="btn small" onClick={turnOff}>Ausschalten</button></div>
        ) : (
          <button className="btn primary" onClick={turnOn}>Benachrichtigungen einschalten</button>
        )}
        {(devices.data?.length ?? 0) > 0 && (
          <ul className="list" style={{ marginTop: 10 }}>
            {devices.data!.map((d) => (
              <li key={d.id} className="row" style={{ alignItems: 'center', minHeight: 40 }}>
                <div className="grow">{d.deviceName || 'Gerät'} <span className="muted">· seit {formatFull(d.createdAt)}</span></div>
                <button className="btn small danger" onClick={() => removeDevice(d.id)}>Entfernen</button>
              </li>
            ))}
          </ul>
        )}
        <label className="checkline" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={v.pushEnabled} onChange={(e) => set('pushEnabled', e.target.checked)} /> Push-Nachrichten verschicken (sonst nur in der App)
        </label>

        <h3>Ruhezeiten und Wiederholung</h3>
        <div className="grid2">
          <label className="field">Ruhe ab<input type="time" value={v.quietStart} onChange={(e) => set('quietStart', e.target.value)} /></label>
          <label className="field">Ruhe bis<input type="time" value={v.quietEnd} onChange={(e) => set('quietEnd', e.target.value)} /></label>
          <label className="field">Erneut erinnern nach (Stunden)<input type="number" min={1} max={72} value={v.reminderRepeatHours} onChange={(e) => set('reminderRepeatHours', Number(e.target.value) || 1)} /></label>
          <label className="field">Höchstens so oft wiederholen<input type="number" min={0} max={10} value={v.reminderMaxRepeats} onChange={(e) => set('reminderMaxRepeats', Number(e.target.value) || 0)} /></label>
        </div>

        <h3>14-Tage-Planung</h3>
        <div className="grid2">
          <label className="field">Wochentag
            <select value={v.planningWeekday} onChange={(e) => set('planningWeekday', Number(e.target.value))}>
              {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </select>
          </label>
          <label className="field">Uhrzeit<input type="time" value={v.planningTime} onChange={(e) => set('planningTime', e.target.value)} /></label>
          <label className="field">Ab wie vielen Punkten ist ein Tag voll?<input type="number" min={1} max={50} value={v.dailyCapacity} onChange={(e) => set('dailyCapacity', Number(e.target.value) || 1)} /></label>
        </div>
        <button className="btn primary" onClick={save} disabled={!Object.keys(draft).length}>Speichern</button>
      </div>
    </>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (next !== repeat) { setError('Die beiden neuen Passwörter stimmen nicht überein.'); return; }
    setError(null);
    try {
      await api('/api/auth/password', { body: { current, next } });
      toast('Passwort geändert. Andere Geräte wurden abgemeldet.');
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : 'Fehler'); }
  };
  return (
    <Dialog title="Passwort ändern" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" disabled={!current || !next || !repeat} onClick={save}>Ändern</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <label className="field">Bisheriges Passwort<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus /></label>
      <label className="field">Neues Passwort <span className="hint">(mindestens 10 Zeichen, nicht leicht zu erraten)</span>
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
      <label className="field">Neues Passwort wiederholen<input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} /></label>
      <p className="muted">Danach werden alle anderen Geräte abgemeldet; dieses Gerät bleibt angemeldet.</p>
    </Dialog>
  );
}

/** „Meine Daten“: Export (Auskunft) und Konto löschen (DSGVO) */
function Account() {
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <h2>Meine Daten</h2>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>Alle deine Daten liegen auf dem eigenen Server in Deutschland. Hier kannst du sie vollständig herunterladen oder dein Konto löschen.</p>
        <div className="wrap">
          <a className="btn" href="/api/me/export" download>Alle Daten herunterladen (JSON)</a>
          <button className="btn danger" onClick={() => setDeleting(true)}>Konto löschen …</button>
        </div>
        <p className="muted" style={{ fontSize: '0.88rem' }}>Einzelne Vorgänge, Aufgaben und Ansprechpartner löschst du auf ihrer jeweiligen Seite. Gelöschtes bleibt noch bis zu 12 Monate in den verschlüsselten Datensicherungen.</p>
      </div>
      {deleting && <DeleteAccount onClose={() => setDeleting(false)} />}
    </>
  );
}

function DeleteAccount({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const del = async () => {
    setError(null);
    try {
      await api('/api/me/delete', { body: { password, confirm } });
      localStorage.clear();
      window.location.href = '/';
    } catch (e) { setError(e instanceof Error ? e.message : 'Fehler'); }
  };
  return (
    <Dialog title="Konto endgültig löschen?" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn danger" disabled={!password || confirm !== 'LÖSCHEN'} onClick={del}>Konto löschen</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <p>Gelöscht werden dein Konto und alle Arbeitsbereiche, die nur dir gehören, mit allen Vorgängen, Aufgaben, Dokumenten und der Historie. In geteilten Bereichen bleiben die Einträge erhalten, erscheinen aber als „Gelöschtes Konto“.</p>
      <p><strong>Das lässt sich nicht rückgängig machen.</strong> Lade vorher am besten deine Daten herunter.</p>
      <label className="field">Passwort<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <label className="field">Zur Bestätigung LÖSCHEN eintippen<input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoCapitalize="characters" /></label>
    </Dialog>
  );
}

function BackupStatus() {
  const q = useQuery({ queryKey: ['backup'], queryFn: () => api<{ ok: boolean; at: string; lastOkAt?: string; message?: string } | null>('/api/system/backup') });
  if (q.isLoading) return null;
  const b = q.data;
  const last = b?.lastOkAt ?? (b?.ok ? b.at : undefined);
  const stale = !last || Date.now() - new Date(last).getTime() > 36 * 3600_000;
  return (
    <>
      <h2>Datensicherung</h2>
      <div className="card">
        {!b ? (
          <p className="muted" style={{ margin: 0 }}>Noch keine Meldung der Datensicherung (bei lokaler Nutzung normal).</p>
        ) : (
          <p style={{ margin: 0 }}>
            {b.ok && !stale ? <span className="badge ok">in Ordnung</span> : <span className="badge warn">braucht Aufmerksamkeit</span>}{' '}
            {last ? `Letzte erfolgreiche Sicherung: ${formatFull(last)}` : 'Noch keine erfolgreiche Sicherung.'}
          </p>
        )}
      </div>
    </>
  );
}

function InstallHint() {
  if (isStandalone()) return null;
  return (
    <>
      <h2>Als App installieren</h2>
      <div className="card">
        {isIos() ? (
          <p style={{ margin: 0 }}>iPhone: in Safari unten auf „Teilen“ tippen, dann „Zum Home-Bildschirm“. Danach die App über das neue Symbol öffnen – erst dann gehen auch Benachrichtigungen.</p>
        ) : (
          <p style={{ margin: 0 }}>Mac: in Safari im Menü „Ablage“ → „Zum Dock hinzufügen“ wählen. In Chrome über das Installieren-Symbol in der Adressleiste.</p>
        )}
      </div>
    </>
  );
}

/** Farbwelt, Hintergrund und Grenze für offene Aufgaben (gilt auf allen Geräten). */
function Appearance() {
  const qc = useQueryClient();
  const { toast } = useApp();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<{ theme: string; themeBackground: boolean; openLimit: number | null }>('/api/settings') });
  const [limit, setLimit] = useState<string>('');
  useEffect(() => { if (q.data) setLimit(q.data.openLimit ? String(q.data.openLimit) : ''); }, [q.data?.openLimit]);
  if (!q.data) return null;
  const save = async (body: Record<string, unknown>, msg?: string) => {
    try {
      const s = await api('/api/settings', { method: 'PATCH', body });
      qc.setQueryData(['settings'], s);
      qc.invalidateQueries({ queryKey: ['todos'] });
      if (msg) toast(msg);
    } catch (e) { toast(e instanceof Error ? e.message : 'Speichern fehlgeschlagen'); }
  };
  const pick = (id: string) => { applyTheme(id, q.data!.themeBackground); save({ theme: id }); };
  return (
    <>
      <h2>Farbwelt</h2>
      <div className="theme-grid" role="group" aria-label="Farbwelt wählen">
        {THEMES.map((t) => (
          <button key={t.id} className="theme-option" aria-pressed={q.data!.theme === t.id} onClick={() => pick(t.id)}>
            <span className="theme-swatch" style={{ background: `linear-gradient(135deg, ${t.swatch[1]} 0%, ${t.swatch[1]} 45%, ${t.swatch[0]} 100%)` }} />
            <strong>{t.name}</strong>
            <span className="muted" style={{ fontSize: '0.82rem' }}>{t.hint}</span>
          </button>
        ))}
      </div>
      <label className="checkline">
        <input type="checkbox" checked={q.data.themeBackground}
          onChange={(e) => { applyTheme(q.data!.theme, e.target.checked); save({ themeBackground: e.target.checked }); }} />
        Farbiger Hintergrund
      </label>
      <h2>Überwachung</h2>
      <div className="card">
        <label className="field">Hinweis, wenn mehr Aufgaben offen sind als <span className="hint">(leer = kein Hinweis)</span>
          <input type="number" inputMode="numeric" min={1} max={500} value={limit} onChange={(e) => setLimit(e.target.value)} style={{ maxWidth: 160 }} />
        </label>
        <button className="btn" onClick={() => save({ openLimit: limit ? Number(limit) : null }, limit ? `Grenze: ${limit} offene Aufgaben` : 'Kein Hinweis mehr')}>Speichern</button>
      </div>
    </>
  );
}

/** Kalender-Abo (ICS): Wiedervorlagen und Fristen im Kalender von iPhone, Mac, Outlook oder Google. */
function CalendarFeed() {
  const { toast } = useApp();
  const q = useQuery({ queryKey: ['calendar'], queryFn: () => api<{ active: boolean; detailed?: boolean; lastUsedAt?: string | null }>('/api/calendar') });
  const [link, setLink] = useState<{ url: string; webcal: string } | null>(null);
  const [detailed, setDetailed] = useState(false);
  useEffect(() => { if (q.data?.detailed !== undefined) setDetailed(q.data.detailed); }, [q.data?.detailed]);
  const create = async () => {
    try {
      const r = await api<{ url: string; webcal: string }>('/api/calendar', { body: { detailed } });
      setLink(r);
      q.refetch();
    } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
  };
  const setDetail = async (v: boolean) => {
    setDetailed(v);
    if (q.data?.active) {
      try { await api('/api/calendar', { method: 'PATCH', body: { detailed: v } }); q.refetch(); } catch (e) { toast(e instanceof Error ? e.message : 'Fehler'); }
    }
  };
  const remove = async () => {
    await api('/api/calendar/delete', { body: {} });
    setLink(null);
    q.refetch();
    toast('Kalender-Abo abgeschaltet');
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link!.url); toast('Link kopiert'); } catch { toast('Bitte den Link markieren und kopieren'); }
  };
  if (!q.data) return null;
  return (
    <>
      <h2>Kalender</h2>
      <div className="card">
        <p>Deine Wiedervorlagen und verbindlichen Fristen erscheinen als eigener Kalender auf iPhone und Mac (auch Outlook oder Google). Er aktualisiert sich etwa stündlich und ist nur zum Ansehen.</p>
        <label className="checkline">
          <input type="checkbox" checked={detailed} onChange={(e) => setDetail(e.target.checked)} />
          Titel der Aufgaben im Kalender zeigen
        </label>
        {detailed
          ? <div className="alert warn">Mit Titeln sieht auch dein Kalenderdienst (z. B. iCloud oder Google) die Überschriften. Diese Dienste speichern unter Umständen außerhalb der EU.</div>
          : <p className="muted" style={{ fontSize: '0.88rem' }}>Ohne Titel steht im Kalender nur „Rückfrage“, „E-Mail“ oder „Frist“. Ein Tipp darauf öffnet die Aufgabe in der App.</p>}
        {link ? (
          <div className="stack">
            <a className="btn primary" href={link.webcal}>Auf diesem Gerät abonnieren</a>
            <label className="field">Link für andere Geräte (geheim halten)
              <input readOnly value={link.url} onFocus={(e) => e.target.select()} />
            </label>
            <button className="btn small" onClick={copy}>Link kopieren</button>
          </div>
        ) : q.data.active ? (
          <p className="muted">Abo ist eingerichtet{q.data.lastUsedAt ? `, zuletzt abgerufen ${formatFull(q.data.lastUsedAt)}` : ', noch nicht abgerufen'}. Aus Sicherheitsgründen wird der Link nur einmal angezeigt.</p>
        ) : null}
        <div className="wrap" style={{ marginTop: 10 }}>
          <button className={'btn' + (q.data.active ? '' : ' primary')} onClick={create}>{q.data.active ? 'Neuen Link erzeugen (alter wird ungültig)' : 'Kalender-Abo einrichten'}</button>
          {q.data.active && <button className="btn danger" onClick={remove}>Abo abschalten</button>}
        </div>
      </div>
    </>
  );
}
