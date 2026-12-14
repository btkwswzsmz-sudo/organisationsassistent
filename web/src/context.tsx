import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type User, type Workspace } from './api';

interface AppCtx {
  user: User;
  workspaces: Workspace[];
  /** 'alle' = persönliche Gesamtübersicht über alle Bereiche (Daten bleiben getrennt gespeichert) */
  scope: string;
  setScope: (s: string) => void;
  scopeParam: string;
  writableWorkspaces: Workspace[];
  defaultWorkspaceId: string | undefined;
  /** Kurze Meldung; optional mit Aktion, z. B. „Rückgängig“ */
  toast: (msg: string, action?: ToastAction) => void;
}
export interface ToastAction { label: string; run: () => void }

const Ctx = createContext<AppCtx | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('AppContext fehlt');
  return c;
};

export function AppProvider({ user, children }: { user: User; children: ReactNode }) {
  const { data: workspaces = [] } = useQuery({ queryKey: ['workspaces'], queryFn: () => api<Workspace[]>('/api/workspaces') });
  const [scope, setScopeState] = useState(() => localStorage.getItem('scope') ?? 'alle');
  const [msg, setMsg] = useState<{ text: string; action?: ToastAction } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const setScope = (s: string) => {
    localStorage.setItem('scope', s);
    setScopeState(s);
  };
  useEffect(() => {
    if (scope !== 'alle' && workspaces.length && !workspaces.some((w) => w.id === scope)) setScope('alle');
  }, [workspaces, scope]);
  const toast = useCallback((m: string, action?: ToastAction) => {
    window.clearTimeout(timer.current);
    setMsg({ text: m, action });
    timer.current = window.setTimeout(() => setMsg(null), action ? 8000 : 3500);
  }, []);
  const writable = workspaces.filter((w) => w.role !== 'reader');
  const value: AppCtx = {
    user,
    workspaces,
    scope,
    setScope,
    scopeParam: scope === 'alle' ? '' : `workspaceId=${scope}`,
    writableWorkspaces: writable,
    defaultWorkspaceId: scope !== 'alle' && writable.some((w) => w.id === scope) ? scope : writable[0]?.id,
    toast,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {msg && (
        <div className="toast" role="status">
          <span>{msg.text}</span>
          {msg.action && <button onClick={() => { const a = msg.action!; setMsg(null); a.run(); }}>{msg.action.label}</button>}
        </div>
      )}
    </Ctx.Provider>
  );
}
