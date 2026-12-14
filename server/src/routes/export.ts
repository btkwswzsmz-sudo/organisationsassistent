import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { loadScoped } from '../access.js';
import { recordChange } from '../history.js';
import { idParams } from './util.js';

const statusLabel: Record<string, string> = {
  offen: 'offen', in_bearbeitung: 'in Bearbeitung', warten: 'wartet auf Rückmeldung', teilweise: 'teilweise erledigt',
  erledigt: 'erledigt', verschoben: 'verschoben', nicht_erforderlich: 'nicht mehr erforderlich',
};
const typeLabel: Record<string, string> = { aktion: 'Aufgabe', rueckfrage: 'Rückfrage', erinnerung: 'Erinnerung' };
const actionLabel: Record<string, string> = {
  create: 'angelegt', update: 'geändert', status: 'Status geändert', complete: 'erledigt', postpone: 'verschoben',
  close: 'abgeschlossen', archive: 'archiviert', reactivate: 'reaktiviert', link: 'verknüpft', add_contact: 'Ansprechpartner zugeordnet',
  remove_contact: 'Ansprechpartner entfernt', deadline_change: 'Frist geändert', assign: 'zugeordnet', progress: 'Stand dokumentiert',
  upload: 'hochgeladen', delete: 'gelöscht', export: 'exportiert',
};
const entityLabel: Record<string, string> = { case: 'Vorgang', task: 'Aufgabe', note: 'Notiz', document: 'Dokument', inbox: 'Eingang', contact: 'Ansprechpartner' };
const originLabel: Record<string, string> = { benutzer: 'Benutzer', ki: 'KI', gemeinsam: 'gemeinsam', system: 'System' };

/** PDF-Export einer Vorgangsdokumentation mit Aufgaben, Notizen, Dokumentenliste und Historie. */
export async function exportRoutes(app: FastifyInstance) {
  const { sql } = app;

  app.get('/api/cases/:id/export.pdf', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const c = await loadScoped<any>(sql, 'cases', id, req.user.id, 'reader');
    const tz = req.user.timeZone;
    const fmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz });
    const d = (v: Date | null | undefined) => (v ? fmt.format(new Date(v)) : '–');

    const [ws, tasks, contacts, notes, docs, history] = await Promise.all([
      sql`SELECT name FROM workspaces WHERE id = ${c.workspaceId}`,
      sql`SELECT t.*, (SELECT json_agg(json_build_object('body', n.body, 'at', n.created_at) ORDER BY n.created_at)
            FROM notes n WHERE n.task_id = t.id) AS task_notes
          FROM tasks t WHERE t.case_id = ${id} ORDER BY t.created_at`,
      sql`SELECT k.name, k.organisation, k.email, k.phone, cc.role FROM case_contacts cc JOIN contacts k ON k.id = cc.contact_id WHERE cc.case_id = ${id}`,
      sql`SELECT n.body, n.kind, n.created_at, u.display_name AS author FROM notes n JOIN users u ON u.id = n.created_by
          WHERE n.case_id = ${id} AND n.task_id IS NULL ORDER BY n.created_at`,
      sql`SELECT name, category, mime_type, created_at FROM documents WHERE case_id = ${id} ORDER BY created_at`,
      sql`SELECT e.*, u.display_name AS initiator FROM change_events e LEFT JOIN users u ON u.id = e.initiator_user_id
          WHERE e.case_id = ${id} ORDER BY e.executed_at, e.id`,
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: c.title, Author: req.user.displayName } });
    const h = (text: string) => doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).text(text).moveDown(0.3).font('Helvetica').fontSize(10);
    const line = (text: string, opts: PDFKit.Mixins.TextOptions = {}) => doc.text(text, opts);

    doc.font('Helvetica-Bold').fontSize(18).text(c.title);
    doc.font('Helvetica').fontSize(9).fillColor('#555')
      .text(`Arbeitsbereich: ${ws[0]?.name} · Status: ${c.status} · Priorität: ${c.priority}${c.category ? ` · Kategorie: ${c.category}` : ''}`)
      .text(`Angelegt: ${d(c.createdAt)} · Zuletzt aktualisiert: ${d(c.updatedAt)}${c.closedAt ? ` · Abgeschlossen: ${d(c.closedAt)}` : ''}`)
      .text(`Exportiert am ${d(new Date())} von ${req.user.displayName}`)
      .fillColor('#000').fontSize(10);
    if (c.tags?.length) line(`Schlagwörter: ${c.tags.join(', ')}`);
    if (c.description) { h('Beschreibung'); line(c.description); }

    h(`Aufgaben, Rückfragen und Fristen (${tasks.length})`);
    if (!tasks.length) line('Keine.');
    for (const t of tasks) {
      doc.font('Helvetica-Bold').text(`${t.isHardDeadline ? '[FRIST] ' : ''}${t.title}`, { continued: false }).font('Helvetica');
      line(`${typeLabel[t.type]} · ${statusLabel[t.status]}${t.dueAt ? ` · fällig ${d(t.dueAt)}` : ''}` +
        `${t.followUpAt ? ` · Wiedervorlage ${d(t.followUpAt)}` : ''}${t.completedAt ? ` · erledigt ${d(t.completedAt)}` : ''}`);
      for (const n of t.taskNotes ?? []) line(`   ${d(n.at)}: ${n.body}`);
      if (t.resultNote) line(`   Ergebnis: ${t.resultNote}`);
      doc.moveDown(0.3);
    }

    if (contacts.length) {
      h('Ansprechpartner');
      for (const k of contacts) line(`${k.name}${k.role ? ` (${k.role})` : ''}${k.organisation ? `, ${k.organisation}` : ''}${k.phone ? `, ${k.phone}` : ''}${k.email ? `, ${k.email}` : ''}`);
    }
    if (notes.length) {
      h('Notizen und Gesprächsergebnisse');
      for (const n of notes) {
        doc.font('Helvetica-Bold').text(`${d(n.createdAt)} · ${n.author}${n.kind === 'gespraech' ? ' · Gespräch' : ''}`).font('Helvetica');
        line(n.body).moveDown(0.3);
      }
    }
    if (docs.length) {
      h('Dokumente');
      for (const x of docs) line(`${x.name}${x.category ? ` (${x.category})` : ''} · ${d(x.createdAt)}`);
    }
    h('Historie');
    for (const e of history) {
      line(`${d(e.executedAt)} · ${entityLabel[e.entityType] ?? e.entityType} ${actionLabel[e.action] ?? e.action}` +
        ` · ${originLabel[e.origin]}${e.initiator ? `: ${e.initiator}` : ''}${e.reason ? ` · Grund: ${e.reason}` : ''}`);
    }
    doc.end();

    await recordChange(sql, {
      workspaceId: c.workspaceId, entityType: 'case', entityId: id, caseId: id, action: 'export', userId: req.user.id,
      after: { format: 'pdf' },
    });
    const filename = encodeURIComponent(`${c.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'Vorgang'}.pdf`);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${filename}`)
      .header('Cache-Control', 'private, no-store');
    return reply.send(doc);
  });
}
