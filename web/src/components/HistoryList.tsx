import { useState } from 'react';
import type { HistoryEvent } from '../api';
import { formatFull, originLabel } from '../format';

const actionLabel: Record<string, string> = {
  create: 'angelegt', update: 'geändert', status: 'Status geändert', complete: 'erledigt', postpone: 'verschoben',
  close: 'abgeschlossen', archive: 'archiviert', reactivate: 'reaktiviert', link: 'verknüpft', add_contact: 'Ansprechpartner zugeordnet',
  remove_contact: 'Ansprechpartner entfernt', reorder: 'in der Liste verschoben', upload: 'Anhang hinzugefügt', delete: 'gelöscht', deadline_change: 'Frist geändert', assign: 'zugeordnet', discard: 'verworfen',
};
const entityLabel: Record<string, string> = { case: 'Aufgabe', task: 'Teilaufgabe', note: 'Eintrag', document: 'Anhang', contact: 'Ansprechpartner', inbox: 'Eingang' };

const show = (v: unknown) => {
  if (v === null || v === undefined || v === '') return '–';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return formatFull(v);
  return typeof v === 'string' ? v : JSON.stringify(v);
};

/** Kompakte, eingeklappte Historie mit Herkunft, Zeitstempel und Vorher/Nachher; filterbar nach Art. */
export function HistoryList({ events }: { events: HistoryEvent[] }) {
  const [filter, setFilter] = useState('alle');
  const types = Array.from(new Set(events.map((e) => e.entityType)));
  const shown = events.filter((e) => filter === 'alle' || e.entityType === filter);
  return (
    <details className="history">
      <summary>Historie ({events.length})</summary>
      {types.length > 1 && (
        <div className="tabs" role="group" aria-label="Historie filtern">
          {['alle', ...types].map((t) => (
            <button key={t} aria-pressed={filter === t} onClick={() => setFilter(t)}>{t === 'alle' ? 'Alle' : entityLabel[t] ?? t}</button>
          ))}
        </div>
      )}
      <ul className="list">
        {shown.map((e) => {
          const keys = Object.keys(e.after ?? {}).filter((k) => !['id', 'workspaceId', 'createdBy', 'createdAt', 'updatedAt', 'version'].includes(k));
          return (
            <li key={e.id} className="history-item">
              <div>
                <strong>{entityLabel[e.entityType] ?? e.entityType} {actionLabel[e.action] ?? e.action}</strong>
                {e.action === 'create' && typeof e.after?.title === 'string' && <>: „{e.after.title}“</>}
                {' · '}<span className="muted">{formatFull(e.executedAt)}</span>
              </div>
              <div className="meta">
                <span className="badge">{originLabel[e.origin]}</span>
                {e.initiatorName && <span>von {e.initiatorName}</span>}
              </div>
              {e.reason && <div>Grund: {e.reason}</div>}
              {e.action !== 'create' && keys.length > 0 && (
                <div className="change">
                  {keys.slice(0, 6).map((k) => (
                    <div key={k}>{k}: {e.before && k in e.before ? `${show(e.before[k])} → ` : ''}{show(e.after?.[k])}</div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
