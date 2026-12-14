export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://orga:orga@localhost:5432/orga_dev',
  port: Number(process.env.PORT ?? 3000),
  isProduction: process.env.NODE_ENV === 'production',
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:5173',
  sessionDays: 30,
  /** Ablage für Dokumente (außerhalb des Webverzeichnisses). */
  storageDir: process.env.STORAGE_DIR ?? new URL('../../data/files', import.meta.url).pathname,
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
  /** WebAuthn: Domain der App (ohne Port) und Anzeigename */
  rpId: process.env.RP_ID ?? 'localhost',
  rpName: 'Organisationsassistent',
};
