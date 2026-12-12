import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify('1.0.0'),
  },
  test: {
    include: ['src/**/*.test.js'],
    environment: 'node',
  },
});
