import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../context';

const kindLabel: Record<string, string> = { case: 'Vorgang', task: 'Aufgabe', note: 'Notiz', contact: 'Ansprechpartner', document: 'Dokument' };

/** ts_headline markiert Treffer mit <b>…</b>; wir zeigen sie sicher ohne HTML-Injektion an. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<b>.*?<\/b>)/g);
  return <>{parts.map((p, i) => (p.startsWith('<b>') ? <mark key={i}>{p.slice(3, -4)}</mark> : <span key={i}>{p}</span>))}</>;
}

export function SearchPage() {
  const { scopeParam } = useApp();
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const r = useQuery({
    queryKey: ['search', q, scopeParam],
    queryFn: () => api<any[]>(`/api/search?q=${encodeURIComponent(q)}&${scopeParam}`),
    enabled: q.length >= 2,
  });
  return (
    <>
      <h1>Suche</h1>
      <form onSubmit={(e) => { e.preventDefault(); setQ(term.trim()); }} className="row">
        <label className="grow"><span className="sr-only">Suchbegriff</span>
          <input type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Vorgänge, Aufgaben, Notizen, Ansprechpartner" autoFocus />
        </label>
        <button className="btn primary" style={{ marginTop: 4 }}>Suchen</button>
      </form>
      {r.data?.length === 0 && <p className="empty">Keine Treffer.</p>}
      <ul className="list" style={{ marginTop: 12 }}>
        {r.data?.map((x) => {
          const to = x.kind === 'contact' ? `/kontakte/${x.id}` : x.caseId ? `/themen/${x.caseId}` : x.kind === 'document' ? `/api/documents/${x.id}/file` : '/';
          return (
            <li key={`${x.kind}-${x.id}`} className="card">
              <span className="badge">{kindLabel[x.kind]}</span> {to.startsWith('/api/') ? <a href={to} target="_blank" rel="noreferrer"><strong>{x.title}</strong></a> : <Link to={to}><strong>{x.title}</strong></Link>}
              {x.snippet && <div className="muted" style={{ fontSize: '0.9rem' }}><Snippet text={x.snippet} /></div>}
            </li>
          );
        })}
      </ul>
    </>
  );
}
