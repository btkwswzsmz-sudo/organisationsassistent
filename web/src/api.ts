export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
}

export const OFFLINE_MESSAGE = 'Keine Verbindung zum Server. Bitte Internet prüfen – deine Eingabe ist noch da.';

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      credentials: 'same-origin',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline', OFFLINE_MESSAGE);
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    // Abgelaufene Anmeldung: App zeigt einen Anmeldedialog, ohne Eingaben zu verwerfen
    if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('orga:unauthenticated'));
    const fallback = res.status >= 500 ? 'Der Server hat einen Fehler gemeldet. Bitte später erneut versuchen.' : 'Unbekannter Fehler';
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? fallback, data?.details);
  }
  return data as T;
}

export type Priority = 'niedrig' | 'normal' | 'hoch' | 'kritisch';
export type TaskType = 'aktion' | 'rueckfrage' | 'erinnerung';
export type TaskStatus = 'offen' | 'in_bearbeitung' | 'warten' | 'teilweise' | 'erledigt' | 'verschoben' | 'nicht_erforderlich';
export type Role = 'reader' | 'editor' | 'admin' | 'owner';

export interface Workspace { id: string; name: string; kind: 'privat' | 'geschaeftlich' | 'gemeinsam'; role: Role; memberCount: number }
export interface User { id: string; email: string; displayName: string; timeZone: string }

export interface Task {
  id: string; workspaceId: string; workspaceName?: string; caseId: string | null; caseTitle?: string | null;
  contactId: string | null; contactName?: string | null; title: string; description: string; type: TaskType;
  status: TaskStatus; priority: Priority; dueAt: string | null; windowEndAt: string | null; isHardDeadline: boolean;
  deadlineKind: 'rechtlich' | 'vertraglich' | 'sonstig' | null; assigneeUserId: string | null; assigneeName?: string | null;
  recurrence: { freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number } | null; resultNote: string;
  completedAt: string | null; postponeCount: number; version: number; updatedAt: string;
  followUpAt: string | null; lastNote?: { body: string; createdAt: string } | null; noteCount?: number;
}

export interface CaseSummary {
  id: string; workspaceId: string; workspaceName: string; title: string; category: string; tags: string[];
  status: 'aktiv' | 'ruhend' | 'abgeschlossen' | 'archiviert'; priority: Priority; updatedAt: string; version: number;
  nextDueAt: string | null; openTasks: number; nextDeadlineAt: string | null;
}

export interface HistoryEvent {
  id: string; entityType: string; action: string; origin: 'benutzer' | 'ki' | 'gemeinsam' | 'system';
  executedAt: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason: string;
  initiatorName: string | null; approverName?: string | null;
}

export interface FollowUpSuggestion { dueAt: string; days: number; basis: 'historie' | 'standard'; reasons: string[] }

export type FollowUpKind = 'rueckfrage' | 'email' | 'abarbeiten' | 'frei';
export interface Todo {
  id: string; workspaceId: string; workspaceName: string; title: string;
  status: 'aktiv' | 'ruhend' | 'abgeschlossen' | 'archiviert'; priority: Priority; sortKey: number | null;
  followUpAt: string | null; followUpKind: FollowUpKind | null; followUpNote: string;
  updatedAt: string; closedAt: string | null; version: number; nextDeadlineAt: string | null;
  entryCount: number; attachmentCount: number;
}
