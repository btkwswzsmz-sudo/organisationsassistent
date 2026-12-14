import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { loginWithPasskey, passkeysSupported } from '../passkey';

export function LoginPage() {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(mode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        body: mode === 'login' ? { email, password } : { email, password, displayName },
      });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setBusy(false);
    }
  };

  const passkey = async () => {
    setError(null);
    try {
      await loginWithPasskey();
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!/abort|cancel|NotAllowed/i.test(msg + ((err as any)?.name ?? ''))) setError(msg || 'Anmeldung mit Passkey fehlgeschlagen');
    }
  };

  return (
    <main className="auth">
      <h1>Organisationsassistent</h1>
      <form className="card" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>{mode === 'login' ? 'Anmelden' : 'Konto anlegen'}</h2>
        {error && <div className="alert error" role="alert">{error}</div>}
        {mode === 'register' && (
          <label className="field">Name
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="name" required />
          </label>
        )}
        <label className="field">E-Mail
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </label>
        <label className="field">Passwort {mode === 'register' && <span className="hint">(mindestens 10 Zeichen, nicht leicht zu erraten)</span>}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 10 : undefined} required />
        </label>
        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>{mode === 'login' ? 'Anmelden' : 'Konto anlegen'}</button>
        <p style={{ marginTop: 12 }}>
          <button type="button" className="btn small" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'Neues Konto anlegen' : 'Ich habe schon ein Konto'}
          </button>
        </p>
        {mode === 'login' && passkeysSupported() && (
          <button type="button" className="btn" style={{ width: '100%', marginTop: 8 }} onClick={passkey}>
            Mit Touch ID / Face ID anmelden
          </button>
        )}
      </form>
    </main>
  );
}
