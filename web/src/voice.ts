/**
 * Vorlesen mit einer weiblichen deutschen Stimme des Geräts (Web Speech API).
 * Die Sprachausgabe läuft auf dem iPhone/Mac selbst – der Text verlässt dabei das Gerät nicht.
 */
const FEMALE = /anna|petra|helena|katja|marlene|vicki|hedda|sabine|amala|seraphina|louisa|elke|google deutsch|female|weiblich/i;
const MALE = /markus|yannick|martin|viktor|stefan|hans|conrad|killian|florian|ralf|male\b|männlich/i;
const KEY = 'orga:voice';

export const speechOutputSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export function germanVoices(): SpeechSynthesisVoice[] {
  if (!speechOutputSupported()) return [];
  return window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('de'));
}

export function chosenVoice(): SpeechSynthesisVoice | null {
  const all = germanVoices();
  const saved = localStorage.getItem(KEY);
  const pick = all.find((v) => v.voiceURI === saved)
    // Bevorzugt: weibliche Premium-/erweiterte Stimmen, dann weibliche, dann keine männliche
    ?? all.find((v) => FEMALE.test(v.name) && /premium|enhanced|erweitert/i.test(v.name))
    ?? all.find((v) => FEMALE.test(v.name))
    ?? all.find((v) => !MALE.test(v.name));
  return pick ?? null;
}

export const saveVoice = (uri: string) => localStorage.setItem(KEY, uri);

/** Entfernt Markdown-Zeichen, damit nichts „Stern Stern“ vorgelesen wird. */
const clean = (t: string) => t.replace(/[*_#`>]+/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1');

export function speak(text: string, onEnd?: () => void) {
  if (!speechOutputSupported()) { onEnd?.(); return; }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean(text));
  const v = chosenVoice();
  if (v) u.voice = v;
  u.lang = v?.lang ?? 'de-DE';
  u.rate = 1.02;
  u.onend = () => onEnd?.();
  u.onerror = () => onEnd?.();
  window.speechSynthesis.speak(u);
}

export const stopSpeaking = () => { if (speechOutputSupported()) window.speechSynthesis.cancel(); };

/** Stimmen werden in manchen Browsern erst nachgeladen. */
export function onVoicesReady(cb: () => void) {
  if (!speechOutputSupported()) return () => {};
  window.speechSynthesis.addEventListener('voiceschanged', cb);
  cb();
  return () => window.speechSynthesis.removeEventListener('voiceschanged', cb);
}
