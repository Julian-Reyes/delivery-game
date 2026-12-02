import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the build also works from file-like hosts (Capacitor, Electron) later.
  base: './',
  // A port of its own (5173, Vite's default, is taken by other projects on the owner's
  // machine). strictPort: fail loudly rather than drift to another port.
  server: { port: 5293, strictPort: true },
  preview: { port: 5294, strictPort: true },
  build: {
    target: 'es2022',
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
