import { useState } from 'react';
import { api } from '../api';
import { Dialog } from './Dialog';

/**
 * Bestätigung vor endgültigem Löschen (DSGVO). Löscht über die Server-Route mit {confirm:true};
 * der Server schwärzt die Inhalte in der Historie.
 */
export function DeleteDialog({ what, url, detail, onClose, onDeleted }: {
  what: string; url: string; detail?: string; onClose: () => void; onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const del = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(url, { body: { confirm: true } });
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Löschen fehlgeschlagen');
      setBusy(false);
    }
  };
  return (
    <Dialog title={`${what} endgültig löschen?`} onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn danger" disabled={busy} onClick={del}>Endgültig löschen</button>
    </>}>
      {error && <div className="alert error" role="alert">{error}</div>}
      {detail && <p>{detail}</p>}
      <p>Die Inhalte werden auch in der Historie geschwärzt. Das lässt sich nicht rückgängig machen.</p>
      <p className="muted">Wenn du es nur nicht mehr sehen möchtest, ist Abschließen bzw. Archivieren die bessere Wahl. In den nächtlichen Datensicherungen bleibt Gelöschtes bis zu deren Ablauf enthalten.</p>
    </Dialog>
  );
}
