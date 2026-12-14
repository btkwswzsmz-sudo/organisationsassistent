import { useEffect, useRef, type ReactNode } from 'react';

/** Barrierearmer modaler Dialog auf Basis von <dialog> (Fokusfalle, Escape schließt). */
export function Dialog(props: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dlg-title" onCancel={(e) => { e.preventDefault(); props.onClose(); }}>
      <div className="dialog-body">
        <h2 id="dlg-title" style={{ marginTop: 0 }}>{props.title}</h2>
        {props.children}
      </div>
      {props.actions && <div className="dialog-actions">{props.actions}</div>}
    </dialog>
  );
}
