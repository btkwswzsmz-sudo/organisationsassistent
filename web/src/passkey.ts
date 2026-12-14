import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { api } from './api';

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential;

/** Neuen Passkey (Touch ID / Face ID) für das angemeldete Konto anlegen. */
export async function registerPasskey(name: string, password?: string) {
  // Server verlangt bei älterer Anmeldung das Passwort (Schutz gegen gestohlene Sitzungen)
  const { challengeId, options } = await api('/api/passkeys/register/options', { body: password ? { password } : {} });
  const response = await startRegistration({ optionsJSON: options });
  await api('/api/passkeys/register/verify', { body: { challengeId, response, name } });
}

/** Anmeldung mit einem vorhandenen Passkey. */
export async function loginWithPasskey() {
  const { challengeId, options } = await api('/api/auth/passkey/options', { body: {} });
  const response = await startAuthentication({ optionsJSON: options });
  return api('/api/auth/passkey/verify', { body: { challengeId, response } });
}

export const deviceName = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone (Face ID)';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac (Touch ID)';
  return 'Gerät';
};
