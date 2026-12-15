/** Farbwelten (Etappe 3): wählbar unter „Mehr“, gespeichert in den Einstellungen und für den Start im Gerät. */
export const THEMES = [
  { id: 'klar', name: 'Klar', hint: 'ruhiges Blau, sachlich', swatch: ['#1f3a5f', '#e7f0fa'] },
  { id: 'morgenrot', name: 'Morgenrot', hint: 'warm und energiegeladen', swatch: ['#b23a48', '#fde2d6'] },
  { id: 'sonne', name: 'Sonne', hint: 'hell und zuversichtlich', swatch: ['#9a5b00', '#fff1c7'] },
  { id: 'wald', name: 'Wald', hint: 'Grün, gelassen und geerdet', swatch: ['#2f6b3a', '#e3f1e3'] },
  { id: 'ozean', name: 'Ozean', hint: 'frisch und weit', swatch: ['#0b6a80', '#dcf2f5'] },
  { id: 'lavendel', name: 'Lavendel', hint: 'sanft und konzentriert', swatch: ['#5b3f99', '#ece6f8'] },
  { id: 'nacht', name: 'Nacht', hint: 'dunkel, schont die Augen', swatch: ['#8cc0f0', '#141a24'] },
] as const;
export type ThemeId = (typeof THEMES)[number]['id'];

const KEY = 'orga:theme';
export function applyTheme(theme: string, background: boolean) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.bg = background ? 'on' : 'off';
  localStorage.setItem(KEY, JSON.stringify({ theme, background }));
  const color = getComputedStyle(root).getPropertyValue('--primary').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color || '#1f3a5f');
}
export function applyStoredTheme() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s) applyTheme(s.theme, s.background);
  } catch { /* Standard bleibt */ }
}
