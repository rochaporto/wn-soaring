import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  envPrefix: ['VITE_', 'ENABLE_'],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/*.test.ts'],
    exclude: ['tests/e2e/**', '**/*.spec.ts', 'node_modules/**'],
  },
});
