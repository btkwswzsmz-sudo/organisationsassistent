import { useRef, useState } from 'react';
import { useApp } from '../context';
import { api } from '../api';
import { formatFull } from '../format';
import { IconDownload, IconFile, IconUpload } from '../icons';
import { Dialog } from './Dialog';
import { useInvalidate } from './TaskItem';

export interface Doc {
  id: string; workspaceId: string; caseId: string | null; noteId?: string | null; name: string; category: string; mimeType: string;
  sizeBytes: number; scanStatus: 'sauber' | 'nicht_geprueft' | 'infiziert'; createdAt: string; version: number;
  uploadedByName: string;
}

export const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
export const kind = (m: string) =>
  m === 'application/pdf' ? 'PDF' : m.startsWith('image/') ? 'Bild' : m.startsWith('audio/') ? 'Audio' :
  m.startsWith('video/') ? 'Video' : m.includes('word') || m === 'application/msword' ? 'Word' :
  m.includes('sheet') ? 'Tabelle' : m === 'message/rfc822' ? 'E-Mail' : m.startsWith('text/') ? 'Text' : 'Datei';

/** Dokumente eines Vorgangs: hochladen, ansehen, herunterladen, umbenennen, kategorisieren, löschen. */
export function DocumentSection({ workspaceId, caseId, docs, canEdit }: { workspaceId: string; caseId: string; docs: Doc[]; canEdit: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Doc | null>(null);
  const [editing, setEditing] = useState<Doc | null>(null);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const fd = new FormData();
    fd.append('workspaceId', workspaceId);
    fd.append('caseId', caseId);
    for (const f of Array.from(files)) fd.append('file', f, f.name);
    try {
      const res = await fetch('/api/documents', { method: 'POST', body: fd, credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message);
      toast(`${data.length} ${data.length === 1 ? 'Dokument' : 'Dokumente'} hochgeladen`);
      invalidate();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload fehlgeschlagen');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  return (
    <>
      <h2 className="section-title">
        <span>Dokumente <span className="count">({docs.length})</span></span>
        {canEdit && (
          <>
            <button className="btn small" disabled={busy} onClick={() => input.current?.click()}>
              <IconUpload size={16} /> {busy ? 'Lädt hoch …' : 'Hochladen'}
            </button>
            <input ref={input} type="file" multiple hidden onChange={(e) => upload(e.target.files)}
              accept=".pdf,.doc,.docx,.xlsx,.pptx,.odt,.txt,.md,.csv,image/*,audio/*,video/mp4" />
          </>
        )}
      </h2>
      {docs.length === 0 && <p className="empty">Noch keine Dokumente. PDF, Word, Bilder und Audio werden unterstützt (max. 50 MB).</p>}
      <ul className="list">
        {docs.map((d) => (
          <li key={d.id} className="card row" style={{ alignItems: 'center' }}>
            <IconFile />
            <div className="grow">
              <button className="linklike" onClick={() => setPreview(d)}><strong>{d.name}</strong></button>
              <div className="meta">
                <span className="badge">{kind(d.mimeType)}</span>
                {d.category && <span className="badge info">{d.category}</span>}
                <span>{size(d.sizeBytes)}</span>
                <span>· {formatFull(d.createdAt)} · {d.uploadedByName}</span>
                {d.scanStatus === 'nicht_geprueft' && <span className="badge warn" title="Virenprüfung ist noch nicht eingerichtet">nicht virengeprüft</span>}
              </div>
            </div>
            <a className="iconbtn" href={`/api/documents/${d.id}/file?download=1`} aria-label={`${d.name} herunterladen`}><IconDownload size={18} /></a>
            {canEdit && <button className="btn small" onClick={() => setEditing(d)}>Bearbeiten</button>}
          </li>
        ))}
      </ul>
      {preview && <PreviewDialog doc={preview} onClose={() => setPreview(null)} />}
      {editing && <EditDialog doc={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

export function PreviewDialog({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const url = `/api/documents/${doc.id}/file`;
  let body;
  if (doc.mimeType === 'application/pdf' || doc.mimeType.startsWith('text/')) {
    body = <iframe title={doc.name} src={url} style={{ width: '100%', height: '70dvh', border: '1px solid var(--border)', borderRadius: 8 }} />;
  } else if (doc.mimeType.startsWith('image/')) {
    body = <img src={url} alt={doc.name} style={{ maxWidth: '100%', borderRadius: 8 }} />;
  } else if (doc.mimeType.startsWith('audio/')) {
    body = <audio controls src={url} style={{ width: '100%' }} />;
  } else {
    body = <p>Für diesen Dateityp gibt es keine Vorschau. Bitte herunterladen.</p>;
  }
  return (
    <Dialog title={doc.name} onClose={onClose} actions={<>
      <a className="btn" href={`${url}?download=1`}><IconDownload size={16} /> Herunterladen</a>
      <button className="btn primary" onClick={onClose}>Schließen</button>
    </>}>
      {body}
    </Dialog>
  );
}

function EditDialog({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const invalidate = useInvalidate();
  const { toast } = useApp();
  const [name, setName] = useState(doc.name);
  const [category, setCategory] = useState(doc.category);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = async () => {
    try {
      await api(`/api/documents/${doc.id}`, { method: 'PATCH', body: { version: doc.version, name, category } });
      invalidate();
      onClose();
    } catch (e: any) {
      toast(e.message);
    }
  };
  const remove = async () => {
    try {
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
      toast('Dokument gelöscht');
      invalidate();
      onClose();
    } catch (e: any) {
      toast(e.message);
    }
  };
  return (
    <Dialog title="Dokument bearbeiten" onClose={onClose} actions={<>
      {confirmDelete
        ? <button className="btn danger" onClick={remove}>Endgültig löschen</button>
        : <button className="btn danger" onClick={() => setConfirmDelete(true)}>Löschen …</button>}
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={save} disabled={!name.trim()}>Speichern</button>
    </>}>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Kategorie <span className="hint">(z. B. Vertrag, Rechnung, Schriftverkehr)</span>
        <input value={category} onChange={(e) => setCategory(e.target.value)} list="doc-categories" />
        <datalist id="doc-categories">
          {['Vertrag', 'Rechnung', 'Schriftverkehr', 'Bescheid', 'Foto', 'Protokoll'].map((c) => <option key={c} value={c} />)}
        </datalist>
      </label>
      {confirmDelete && <div className="alert warn">Das Löschen kann nicht rückgängig gemacht werden. Es wird in der Historie vermerkt.</div>}
    </Dialog>
  );
}
