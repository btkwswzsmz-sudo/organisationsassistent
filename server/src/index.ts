import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { startReminderService } from './notify.js';

const sql = createDb(config.databaseUrl);
await migrate(sql);
const app = await buildApp({
  sql,
  logger: true,
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
});
await app.listen({ port: config.port, host: '0.0.0.0' });
const stopReminders = startReminderService(sql, app.log);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    stopReminders();
    await app.close();
    await sql.end();
    process.exit(0);
  });
}
