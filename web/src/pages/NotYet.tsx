export function NotYetPage({ title, stage, text }: { title: string; stage?: string; text: string }) {
  return (
    <>
      <h1>{title}</h1>
      <div className="card">
        {stage && <p><span className="badge info">Noch nicht verfügbar · {stage}</span></p>}
        <p>{text}</p>
      </div>
    </>
  );
}
