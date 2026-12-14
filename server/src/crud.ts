import type { Sql } from './db.js';
import { conflict, notFound } from './errors.js';

type Table = 'cases' | 'tasks' | 'contacts';

/**
 * Optimistische Sperre: Aktualisiert nur, wenn die übergebene Version noch aktuell ist.
 * Bei paralleler Änderung (z. B. iPhone und Mac gleichzeitig) gibt es 409 mit dem aktuellen Stand.
 */
export async function versionedUpdate<T>(
  sql: Sql,
  table: Table,
  id: string,
  version: number,
  fields: Record<string, unknown>,
): Promise<T> {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const rows = Object.keys(clean).length
    ? await sql`UPDATE ${sql(table)} SET ${sql(clean as Record<string, never>)}, version = version + 1, updated_at = now()
                WHERE id = ${id} AND version = ${version} RETURNING *`
    : await sql`UPDATE ${sql(table)} SET version = version + 1, updated_at = now()
                WHERE id = ${id} AND version = ${version} RETURNING *`;
  if (rows.length) return omitSearch(rows[0]) as T;
  const [current] = await sql`SELECT * FROM ${sql(table)} WHERE id = ${id}`;
  if (!current) throw notFound();
  throw conflict(omitSearch(current));
}

export function omitSearch<T>(row: T): T {
  if (row && typeof row === 'object') {
    const { search, _role, ...rest } = row as Record<string, unknown>;
    void search; void _role;
    return rest as T;
  }
  return row;
}
