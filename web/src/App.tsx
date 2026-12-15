import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type User } from './api';
import { Dialog } from './components/Dialog';
import { AppProvider, useApp } from './context';
import { QuickCapture } from './components/QuickCapture';
import { IconAssistant, IconCheck, IconClock, IconFolder, IconInbox, IconMore, IconPlan, IconPlus, IconSearch, IconToday, IconUsers, IconHourglass, IconMail } from './icons';
import { LoginPage } from './pages/Login';
import { TodayPage } from './pages/Today';
import { CasesPage } from './pages/Cases';
import { CaseDetailPage } from './pages/CaseDetail';
import { InboxPage } from './pages/Inbox';
import { ContactsPage, ContactDetailPage } from './pages/Contacts';
import { WaitingPage } from './pages/Waiting';
import { SearchPage } from './pages/Search';
import { MorePage } from './pages/More';
import { NotYetPage } from './pages/NotYet';
import { PlanningPage, PlanningSessionPage } from './pages/Planning';
import { NotificationsPage, useNotices } from './pages/Notifications';
import { TaskDetailPage } from './pages/TaskDetail';
import { AssistantPage, ConversationPage } from './pages/Assistant';
import { ArchivePage, NewTodoDialog, TodoListPage } from './pages/Todos';
import { TodoDetailPage } from './pages/TodoDetail';
import { OverviewPage } from './pages/Overview';
import { MailInboxPage, useMailCount } from './pages/Mail';
import { applyTheme } from './theme';

const USER_KEY = 'orga:user';
function cachedUser(): User | null {
  try { return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null'); } catch { return null; }
}

export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

export function App() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const u = await api<User>('/api/auth/me');
        localStorage.setItem(USER_KEY, JSON.stringify(u));
        return u;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) localStorage.removeItem(USER_KEY);
        throw err;
      }
    },
    retry: false,
    networkMode: 'always',
  });
  if (me.isLoading) return <div className="auth muted">Lädt …</div>;
  // Ohne Netz: nicht abmelden, sondern mit dem zuletzt bekannten Konto weiterarbeiten (Anzeige ggf. veraltet)
  const offline = me.error instanceof ApiError && me.error.status === 0;
  const user = me.data ?? (offline ? cachedUser() : null);
  if (!user && offline) {
    return (
      <main className="auth">
        <h1>Organisationsassistent</h1>
        <div className="alert warn" role="alert">Keine Verbindung zum Server. Bitte Internet prüfen.</div>
        <button className="btn primary" onClick={() => me.refetch()}>Erneut versuchen</button>
      </main>
    );
  }
  if (!user) return <LoginPage />;
  return (
    <AppProvider user={user}>
      <Shell serverUnreachable={offline} onRetry={() => me.refetch()} />
    </AppProvider>
  );
}

type NavItem = [string, string, (p: { size?: number }) => ReactNode];
const mainNav: NavItem[] = [
  ['/', 'Aufgaben', IconCheck],
  ['/archiv', 'Archiv', IconFolder],
  ['/ueberblick', 'Überblick', IconPlan],
  ['/assistent', 'Assistentin', IconAssistant],
];
// Bisherige Ansichten bleiben erreichbar, stehen aber nicht mehr im Vordergrund
const extraNav: Array<[string, string, (p: { size?: number }) => ReactNode]> = [
  ['/heute', 'Tagescockpit', IconToday],
  ['/planung', 'Planung', IconClock],
  ['/eingang', 'Eingangskorb', IconInbox],
  ['/warteliste', 'Warteliste', IconHourglass],
  ['/kontakte', 'Ansprechpartner', IconUsers],
  ['/suche', 'Suche', IconSearch],
];

function Shell({ serverUnreachable, onRetry }: { serverUnreachable: boolean; onRetry: () => void }) {
  const [capture, setCapture] = useState(false);
  const [newTodo, setNewTodo] = useState(false);
  const { workspaces, scope, setScope } = useApp();
  const online = useOnline();
  const mailCount = useMailCount();
  const [sessionExpired, setSessionExpired] = useState(false);
  useEffect(() => {
    const h = () => setSessionExpired(true);
    const c = () => setNewTodo(true);
    window.addEventListener('orga:unauthenticated', h);
    window.addEventListener('orga:capture', c);
    return () => { window.removeEventListener('orga:unauthenticated', h); window.removeEventListener('orga:capture', c); };
  }, []);
  useEffect(() => { if (online && serverUnreachable) onRetry(); }, [online]);
  // Farbwelt aus den Einstellungen (gleich auf iPhone und Mac)
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<{ theme: string; themeBackground: boolean }>('/api/settings') });
  useEffect(() => { if (settings.data?.theme) applyTheme(settings.data.theme, settings.data.themeBackground); }, [settings.data?.theme, settings.data?.themeBackground]);
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Hauptnavigation">
        <div className="brand">Organisationsassistent</div>
        {mainNav.map(([to, label, Icon]) => (
          <NavLink key={to} to={to} end={to === '/'}><Icon /> {label}</NavLink>
        ))}
        <NavLink to="/post"><IconMail /> E-Mail-Eingang{mailCount.data?.neu ? <span className="badge info nav-count">{mailCount.data.neu}</span> : null}</NavLink>
        <div className="sep" />
        {extraNav.map(([to, label, Icon]) => <NavLink key={to} to={to}><Icon /> {label}</NavLink>)}
        <NavLink to="/mehr"><IconMore /> Mehr</NavLink>
        <button className="btn primary quick" onClick={() => setNewTodo(true)}><IconPlus /> Neue Aufgabe</button>
        <button className="btn quick-secondary" onClick={() => setCapture(true)}>Schnell notieren (Eingangskorb)</button>
      </nav>
      <main className="main">
        {(!online || serverUnreachable) && (
          <div className="alert warn" role="status">
            Keine Verbindung zum Server. Die Anzeige kann veraltet sein; Änderungen werden erst gespeichert, wenn die Verbindung wieder da ist.
            {online && <> <button className="btn small" onClick={onRetry}>Erneut versuchen</button></>}
          </div>
        )}
        <div className="topbar">
          <div className="row" style={{ gap: 6 }}>
            <Bell />
            <Link to="/eingang" className="btn small mobile-only" aria-label="Eingangskorb"><IconInbox /></Link>
            <Link to="/suche" className="btn small mobile-only" aria-label="Suche"><IconSearch /></Link>
          </div>
          <label>
            <span className="sr-only">Arbeitsbereich wählen</span>
            <select className="scope-select" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="alle">Alle Bereiche</option>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        </div>
        <Routes>
          <Route path="/" element={<TodoListPage />} />
          <Route path="/archiv" element={<ArchivePage />} />
          <Route path="/ueberblick" element={<OverviewPage />} />
          <Route path="/todo/:id" element={<TodoDetailPage />} />
          <Route path="/heute" element={<TodayPage />} />
          <Route path="/themen" element={<CasesPage />} />
          <Route path="/themen/:id" element={<TodoDetailPage />} />
          <Route path="/themen/:id/details" element={<CaseDetailPage />} />
          <Route path="/aufgaben/:id" element={<TaskDetailPage />} />
          <Route path="/eingang" element={<InboxPage />} />
          <Route path="/post" element={<MailInboxPage />} />
          <Route path="/warteliste" element={<WaitingPage />} />
          <Route path="/kontakte" element={<ContactsPage />} />
          <Route path="/kontakte/:id" element={<ContactDetailPage />} />
          <Route path="/suche" element={<SearchPage />} />
          <Route path="/mehr" element={<MorePage />} />
          <Route path="/planung" element={<PlanningPage />} />
          <Route path="/planung/:id" element={<PlanningSessionPage />} />
          <Route path="/erinnerungen" element={<NotificationsPage />} />
          <Route path="/assistent" element={<AssistantPage />} />
          <Route path="/assistent/:id" element={<ConversationPage />} />
          <Route path="*" element={<NotYetPage title="Seite nicht gefunden" text="Diese Seite gibt es nicht." />} />
        </Routes>
      </main>
      {/* iPhone: fünf Plätze, „+“ in der Mitte statt schwebendem Knopf (verdeckt sonst Bedienelemente) */}
      <nav className="bottomnav" aria-label="Hauptnavigation">
        <NavLink to="/" end><IconCheck /> Aufgaben</NavLink>
        <NavLink to="/archiv"><IconFolder /> Archiv</NavLink>
        <button className="nav-plus" aria-label="Neue Aufgabe" onClick={() => setNewTodo(true)}><span><IconPlus size={26} /></span></button>
        <NavLink to="/assistent"><IconAssistant /> Assistentin</NavLink>
        <NavLink to="/mehr"><IconMore /> Mehr</NavLink>
      </nav>
      {capture && <QuickCapture onClose={() => setCapture(false)} />}
      {newTodo && <NewTodoDialog onClose={() => setNewTodo(false)} />}
      {sessionExpired && <ReauthDialog onDone={() => setSessionExpired(false)} />}
    </div>
  );
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    try { await api('/api/auth/logout', { body: {} }); } catch { /* offline: lokal trotzdem abmelden */ }
    localStorage.removeItem(USER_KEY);
    qc.clear();
    window.location.href = '/';
  };
}

function Bell() {
  const q = useNotices();
  const open = q.data?.filter((n) => !n.resolvedAt).length ?? 0;
  return (
    <Link to="/erinnerungen" className="btn small" aria-label={`Erinnerungen, ${open} offen`}>
      Erinnerungen{open > 0 && <span className="badge warn">{open}</span>}
    </Link>
  );
}

/** Anmeldung abgelaufen: neu anmelden, ohne offene Eingaben (z. B. Schnellerfassung) zu verlieren. */
function ReauthDialog({ onDone }: { onDone: () => void }) {
  const { user } = useApp();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/login', { body: { email: user.email, password } });
      await qc.invalidateQueries();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Bitte erneut anmelden" onClose={onDone}
      actions={<>
        <button className="btn" onClick={onDone}>Später</button>
        <button className="btn primary" disabled={!password || busy} onClick={submit}>Anmelden</button>
      </>}>
      <p>Deine Anmeldung ist abgelaufen. Deine Eingaben sind noch da. Nach der Anmeldung bitte erneut auf Speichern tippen.</p>
      {error && <div className="alert error" role="alert">{error}</div>}
      <label className="field">Passwort für {user.email}
        <input type="password" value={password} autoComplete="current-password" autoFocus
          onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && password) submit(); }} />
      </label>
    </Dialog>
  );
}
