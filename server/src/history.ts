import type { Sql } from './db.js';

export type Origin = 'benutzer' | 'ki' | 'gemeinsam' | 'system';

export interface ChangeInput {
  workspaceId: string;
  entityType: string;
  entityId: string;
  caseId?: string | null;
  action: string;
  origin?: Origin;
  /** Benutzer, der die Änderung ausgelöst hat (bei Benutzeränderungen zugleich Freigebender und Ausführender). */
  userId?: string | null;
  approverUserId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

const strip = (v: unknown) => {
  if (!v || typeof v !== 'object') return v ?? null;
  const { search, _role, ...rest } = v as Record<string, unknown>;
  void search; void _role;
  return rest;
};

const toJson = (sql: Sql, v: unknown) => {
  const s = strip(v);
  return s == null ? null : sql.json(s as never);
};

/** Schreibt einen unveränderlichen Eintrag in den Änderungsverlauf. */
export async function recordChange(sql: Sql, c: ChangeInput) {
  const origin = c.origin ?? 'benutzer';
  const userId = c.userId ?? null;
  const approver = c.approverUserId ?? (origin === 'benutzer' ? userId : null);
  await sql`
    INSERT INTO change_events (workspace_id, entity_type, entity_id, case_id, action, origin,
      initiator_user_id, approver_user_id, executor_user_id, approved_at, before, after, reason)
    VALUES (${c.workspaceId}, ${c.entityType}, ${c.entityId}, ${c.caseId ?? null}, ${c.action}, ${origin},
      ${userId}, ${approver}, ${userId}, ${approver ? sql`now()` : null},
      ${toJson(sql, c.before)}, ${toJson(sql, c.after)}, ${c.reason ?? ''})`;
}

/** Liefert nur die geänderten Felder (für kompakte Vorher-Nachher-Anzeige). */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (['updatedAt', 'version', 'search', '_role'].includes(k)) continue;
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
      b[k] = before[k];
      a[k] = after[k];
    }
  }
  return { before: b, after: a, changed: Object.keys(a).length > 0 };
}
