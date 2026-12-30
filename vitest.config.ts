import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    env: { DEMO_MODE: 'true', APP_URL: 'http://localhost:5173' },
  },
});
