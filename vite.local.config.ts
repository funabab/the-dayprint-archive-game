import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Local browser preview without Reddit: `npm run local`.
 * The client falls back to localStorage for results, streaks and stats.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/client'),
  publicDir: resolve(__dirname, 'public'),
  server: { port: 5199, host: true },
  build: {
    outDir: resolve(__dirname, 'dist/local'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        splash: resolve(__dirname, 'src/client/splash.html'),
        game: resolve(__dirname, 'src/client/game.html'),
      },
    },
  },
});
