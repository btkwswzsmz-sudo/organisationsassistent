export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Eintrag') => new HttpError(404, 'not_found', `${what} nicht gefunden`);
export const forbidden = (msg = 'Keine Berechtigung') => new HttpError(403, 'forbidden', msg);
export const conflict = (current: unknown) =>
  new HttpError(409, 'version_conflict', 'Der Eintrag wurde inzwischen geändert. Bitte neu laden und erneut versuchen.', { current });
