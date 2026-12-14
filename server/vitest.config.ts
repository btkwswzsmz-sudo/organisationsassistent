import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { env: { STORAGE_DIR: '/tmp/orga-test-files', RP_ID: 'localhost', APP_ORIGIN: 'http://localhost:5173' }, fileParallelism: false, testTimeout: 20000, hookTimeout: 30000 },
});
