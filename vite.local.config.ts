import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Local browser preview without Reddit: `npm run local`.
 * The client falls back to localStorage for results, streaks and stats.
 */
/**
 * Stands in for the server in the preview: hands the sealed records (year, title, story) to the page.
 * On Reddit these never leave the server until a player has filed the print.
 */
const sealedRecords = (): Plugin => ({
  name: 'dayprint-sealed-records',
  configureServer(server) {
    server.middlewares.use('/__sealed.json', (_req, res) => {
      server
        .ssrLoadModule(resolve(__dirname, 'src/server/core/sealed.ts'))
        .then((m) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(m.SEALED));
        })
        .catch(() => {
          res.statusCode = 500;
          res.end('{}');
        });
    });
  },
});

export default defineConfig({
  plugins: [sealedRecords()],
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
