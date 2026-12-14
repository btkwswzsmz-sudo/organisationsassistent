import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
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
  toast: (msg: string) => void;
}

const Ctx = createContext<AppCtx | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('AppContext fehlt');
  return c;
};

export function AppProvider({ user, children }: { user: User; children: ReactNode }) {
  const { data: workspaces = [] } = useQuery({ queryKey: ['workspaces'], queryFn: () => api<Workspace[]>('/api/workspaces') });
  const [scope, setScopeState] = useState(() => localStorage.getItem('scope') ?? 'alle');
  const [msg, setMsg] = useState<string | null>(null);
  const setScope = (s: string) => {
    localStorage.setItem('scope', s);
    setScopeState(s);
  };
  useEffect(() => {
    if (scope !== 'alle' && workspaces.length && !workspaces.some((w) => w.id === scope)) setScope('alle');
  }, [workspaces, scope]);
  const toast = useCallback((m: string) => {
    setMsg(m);
    window.setTimeout(() => setMsg(null), 3500);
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
      {msg && <div className="toast" role="status">{msg}</div>}
    </Ctx.Provider>
  );
}
