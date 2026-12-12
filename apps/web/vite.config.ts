import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
const assets = ['user-ui.css', 'user-ui.js', 'research-ui.css', 'research-ui.js'];
export default defineConfig({
  publicDir: '../../docs',
  plugins: [
    {
      name: 'alphaforge-user-ui-assets',
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          const fileName = assets.find((name) => request.url === '/' + name);
          if (!fileName) return next();
          try {
            response.statusCode = 200;
            response.setHeader(
              'content-type',
              fileName.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
            );
            response.end(await readFile(new URL(`../../build/ui-import/${fileName}`, import.meta.url)));
          } catch {
            next();
          }
        });
      },
      async generateBundle() {
        for (const fileName of assets) {
          this.emitFile({
            type: 'asset',
            fileName,
            source: await readFile(new URL(`../../build/ui-import/${fileName}`, import.meta.url)),
          });
        }
      },
    },
  ],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      input: {
        multichain: fileURLToPath(new URL('./multichain.html', import.meta.url)),
        solana: fileURLToPath(new URL('./solana.html', import.meta.url)),
        research: fileURLToPath(new URL('./research.html', import.meta.url)),
        product: fileURLToPath(new URL('./index.html', import.meta.url)),
        automata: fileURLToPath(new URL('./automata.html', import.meta.url)),
        referencePaper: fileURLToPath(new URL('./reference-paper.html', import.meta.url)),
        testnet: fileURLToPath(new URL('./testnet.html', import.meta.url)),
        deployment: fileURLToPath(new URL('./deployment.html', import.meta.url)),
      },
    },
  },
  server: { host: '127.0.0.1' },
});
