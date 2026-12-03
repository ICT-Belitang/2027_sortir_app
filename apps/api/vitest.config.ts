import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'api',
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // DB tests share one database, so run files one at a time.
    fileParallelism: false,
  },
});
