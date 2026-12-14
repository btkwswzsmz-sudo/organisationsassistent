export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://orga:orga@localhost:5432/orga_dev',
  port: Number(process.env.PORT ?? 3000),
  isProduction: process.env.NODE_ENV === 'production',
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:5173',
  sessionDays: 30,
};
