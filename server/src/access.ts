import type { Sql } from './db.js';
import { forbidden, notFound } from './errors.js';

export type Role = 'reader' | 'editor' | 'admin' | 'owner';
const rank: Record<Role, number> = { reader: 1, editor: 2, admin: 3, owner: 4 };

export const atLeast = (role: Role, min: Role) => rank[role] >= rank[min];

/**
 * Serverseitige Rechteprüfung. Nichtmitglieder erhalten 404 (keine Preisgabe, dass es den Bereich gibt),
 * Mitglieder mit zu geringer Rolle 403.
 */
export async function requireRole(sql: Sql, userId: string, workspaceId: string, min: Role): Promise<Role> {
  const rows = await sql<{ role: Role }[]>`
    SELECT m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = ${workspaceId} AND m.user_id = ${userId}`;
  const role = rows[0]?.role;
  if (!role) throw notFound('Arbeitsbereich');
  if (!atLeast(role, min)) throw forbidden();
  return role;
}

type ScopedTable = 'cases' | 'tasks' | 'contacts' | 'inbox_items' | 'notes' | 'documents';

/** Lädt einen Datensatz und prüft die Rolle im zugehörigen Arbeitsbereich. */
export async function loadScoped<T extends { workspaceId: string }>(
  sql: Sql,
  table: ScopedTable,
  id: string,
  userId: string,
  min: Role,
): Promise<T & { _role: Role }> {
  const rows = await sql<T[]>`SELECT * FROM ${sql(table)} WHERE id = ${id}`;
  const row = rows[0];
  if (!row) throw notFound();
  try {
    const role = await requireRole(sql, userId, row.workspaceId, min);
    return { ...row, _role: role };
  } catch (e) {
    // Nichtmitglieder sollen nicht erfahren, dass der Datensatz existiert.
    if ((e as { status?: number }).status === 404) throw notFound();
    throw e;
  }
}

/** IDs aller Arbeitsbereiche, in denen der Benutzer Mitglied ist (für Gesamtübersicht, Suche). */
export async function memberWorkspaceIds(sql: Sql, userId: string, only?: string): Promise<string[]> {
  if (only) {
    await requireRole(sql, userId, only, 'reader');
    return [only];
  }
  const rows = await sql<{ workspaceId: string }[]>`
    SELECT m.workspace_id FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = ${userId} AND w.archived_at IS NULL`;
  return rows.map((r) => r.workspaceId);
}
