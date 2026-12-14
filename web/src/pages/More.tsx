import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type Workspace } from '../api';
import { useApp } from '../context';
import { useLogout } from '../App';
import { Dialog } from '../components/Dialog';
import { useInvalidate } from '../components/TaskItem';
import { formatFull, kindLabel, roleLabel } from '../format';
import { deviceName, passkeysSupported, registerPasskey } from '../passkey';
import { currentSubscription, disablePush, enablePush, isIos, isStandalone, pushSupported } from '../push';

export function MorePage() {
  const { user, workspaces } = useApp();
  const logout = useLogout();
  const [creating, setCreating] = useState(false);
  const [members, setMembers] = useState<Workspace | null>(null);
  return (
    <>
      <h1>Mehr</h1>
      <ul className="list">
        {[['/eingang', 'Eingangskorb'], ['/warteliste', 'Warteliste'], ['/kontakte', 'Ansprechpartner'], ['/suche', 'Suche']].map(([to, l]) => (
          <li key={to} className="card"><Link to={to}>{l}</Link></li>
        ))}
      </ul>
      <h2 className="section-title">
        <span>Arbeitsbereiche</span>
        <button className="btn small" onClick={() => setCreating(true)}>Neu</button>
      </h2>
      <ul className="list">
        {workspaces.map((w) => (
          <li key={w.id} className="card row" style={{ alignItems: 'center' }}>
            <div className="grow">
              <strong>{w.name}</strong>
              <div className="meta"><span className="badge">{kindLabel[w.kind]}</span><span>Deine Rolle: {roleLabel[w.role]}</span><span>· {w.memberCount} Mitglieder</span></div>
            </div>
            {w.kind !== 'privat' && <button className="btn small" onClick={() => setMembers(w)}>Mitglieder</button>}
          </li>
        ))}
      </ul>
      <Passkeys />
      <Reminders />
      <Settings />
      <h2>Konto</h2>
      <div className="card">
        <div>{user.displayName}</div>
        <div className="muted">{user.email} · Zeitzone {user.timeZone}</div>
        <button className="btn" style={{ marginTop: 10 }} onClick={logout}>Abmelden</button>
      </div>
      <p className="muted" style={{ fontSize: '0.85rem' }}>Version 0.5 · Etappe 3 (proaktive Organisation)</p>
      {creating && <CreateWorkspace onClose={() => setCreating(false)} />}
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
  const add = async () => {
    try {
      await registerPasskey(deviceName());
      toast('Passkey eingerichtet. Du kannst dich jetzt mit Touch ID / Face ID anmelden.');
      invalidate();
    } catch (e: any) {
      if (!/abort|cancel|NotAllowed/i.test(String(e?.name) + String(e?.message))) toast(e.message ?? 'Fehlgeschlagen');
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
        {passkeysSupported() && <button className="btn small" onClick={add}>Einrichten</button>}
      </h2>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>Passkeys ersetzen das Passwort. Dein Fingerabdruck bzw. Gesicht bleibt auf dem Gerät, gespeichert wird nur ein öffentlicher Schlüssel.</p>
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
    </>
  );
}

const PRIOS = [['kritisch', 'Kritisch'], ['hoch', 'Hoch'], ['normal', 'Normal'], ['niedrig', 'Niedrig']] as const;

function Settings() {
  const { toast } = useApp();
  const invalidate = useInvalidate();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<{ followupDays: Record<string, number>; timeZone: string }>('/api/settings') });
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const days = draft ?? q.data?.followupDays;
  if (!days) return null;
  const save = async () => {
    try {
      await api('/api/settings', { method: 'PATCH', body: { followupDays: days } });
      setDraft(null);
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
        <div className="muted" style={{ fontSize: '0.9rem', marginBottom: 8 }}>Zeitzone: {q.data?.timeZone}</div>
        <button className="btn primary" onClick={save} disabled={!draft}>Speichern</button>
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
