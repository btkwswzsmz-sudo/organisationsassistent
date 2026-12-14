import { useState, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type User } from './api';
import { AppProvider, useApp } from './context';
import { QuickCapture } from './components/QuickCapture';
import { IconAssistant, IconFolder, IconInbox, IconMore, IconPlan, IconPlus, IconSearch, IconToday, IconUsers, IconHourglass } from './icons';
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

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<User>('/api/auth/me'), retry: false });
  if (me.isLoading) return <div className="auth muted">Lädt …</div>;
  if (!me.data) return <LoginPage />;
  return (
    <AppProvider user={me.data}>
      <Shell />
    </AppProvider>
  );
}

const mainNav: Array<[string, string, (p: { size?: number }) => ReactNode]> = [
  ['/', 'Heute', IconToday],
  ['/themen', 'Themen', IconFolder],
  ['/planung', 'Planung', IconPlan],
  ['/assistent', 'Assistent', IconAssistant],
  ['/mehr', 'Mehr', IconMore],
];
const extraNav: Array<[string, string, (p: { size?: number }) => ReactNode]> = [
  ['/eingang', 'Eingangskorb', IconInbox],
  ['/warteliste', 'Warteliste', IconHourglass],
  ['/kontakte', 'Ansprechpartner', IconUsers],
  ['/suche', 'Suche', IconSearch],
];

function Shell() {
  const [capture, setCapture] = useState(false);
  const { workspaces, scope, setScope } = useApp();
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Hauptnavigation">
        <div className="brand">Organisationsassistent</div>
        {mainNav.slice(0, 4).map(([to, label, Icon]) => (
          <NavLink key={to} to={to} end={to === '/'}><Icon /> {label}</NavLink>
        ))}
        <div className="sep" />
        {extraNav.map(([to, label, Icon]) => <NavLink key={to} to={to}><Icon /> {label}</NavLink>)}
        <NavLink to="/mehr"><IconMore /> Mehr</NavLink>
        <button className="btn primary quick" onClick={() => setCapture(true)}><IconPlus /> Schnell erfassen</button>
      </nav>
      <main className="main">
        <div className="topbar">
          <Bell />
          <label>
            <span className="sr-only">Arbeitsbereich wählen</span>
            <select className="scope-select" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="alle">Alle Bereiche</option>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        </div>
        <Routes>
          <Route path="/" element={<TodayPage />} />
          <Route path="/themen" element={<CasesPage />} />
          <Route path="/themen/:id" element={<CaseDetailPage />} />
          <Route path="/eingang" element={<InboxPage />} />
          <Route path="/warteliste" element={<WaitingPage />} />
          <Route path="/kontakte" element={<ContactsPage />} />
          <Route path="/kontakte/:id" element={<ContactDetailPage />} />
          <Route path="/suche" element={<SearchPage />} />
          <Route path="/mehr" element={<MorePage />} />
          <Route path="/planung" element={<PlanningPage />} />
          <Route path="/planung/:id" element={<PlanningSessionPage />} />
          <Route path="/erinnerungen" element={<NotificationsPage />} />
          <Route path="/assistent" element={<NotYetPage title="Assistent" stage="Etappe 4" text="Hier entsteht der KI-Assistent für Text und Sprache. Vorher klären wir gemeinsam, welcher Anbieter Daten nachweislich in der EU verarbeitet." />} />
          <Route path="*" element={<NotYetPage title="Seite nicht gefunden" text="Diese Seite gibt es nicht." />} />
        </Routes>
      </main>
      <button className="fab" aria-label="Schnell erfassen" onClick={() => setCapture(true)}><IconPlus size={26} /></button>
      <nav className="bottomnav" aria-label="Hauptnavigation">
        {mainNav.map(([to, label, Icon]) => (
          <NavLink key={to} to={to} end={to === '/'}><Icon /> {label}</NavLink>
        ))}
      </nav>
      {capture && <QuickCapture onClose={() => setCapture(false)} />}
    </div>
  );
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await api('/api/auth/logout', { body: {} });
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
