import { initialMarket, serializeVaults } from '../../packages/solana/src/market.ts';
import { simulateOrder } from './simulate.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
export function previewServer(portfolio) {
  let running = 0;
  const server = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address().port) {
      res.writeHead(403).end();
      return;
    }
    if (portfolio && req.url?.startsWith('/api/portfolio')) return portfolio(req, res);
    if (req.url === '/api/solana/simulate') {
      if (req.method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end();
      if (req.headers.origin !== 'http://' + req.headers.host) return void res.writeHead(403).end();
      if (req.headers['content-type'] !== 'application/json') return void res.writeHead(415).end();
      if (running >= 4) return void res.writeHead(503).end();
      running++;
      try {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 24576) return void res.writeHead(413).end();
          chunks.push(chunk);
        }
        const response = await simulateOrder(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res
          .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify(response));
      } catch (error) {
        res.writeHead(error?.message === 'SVM_UNAVAILABLE' ? 503 : 400).end();
      } finally {
        running--;
      }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const home = portfolio ? '/multichain.html' : '/solana.html';
    const name = req.url === '/' ? home : req.url || '';
    if (name !== home && !/^\/(?:solana\.html|assets\/[a-zA-Z0-9_-]+\.(?:js|css))$/.test(name)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const data = await readFile(join(dist, name));
      res
        .writeHead(200, {
          'Content-Type': types[extname(name)],
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        })
        .end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404).end();
    }
  });
  return server;
}
if (import.meta.main) {
  try {
    const state = initialMarket();
    const balances = [...state.balances].map(([key, value]) => [key, value.toString()]);
    await simulateOrder({
      balances,
      claimed: [],
      vaults: serializeVaults(state),
      frame: state.frame,
      order: { wallet: 'alice', strategy: 'AMZN', settlement: 'SOL', action: 'claim', amount: '1' },
    });
    previewServer().listen(4183, '127.0.0.1', () =>
      console.log('AlphaForge Solana local market · http://127.0.0.1:4183/'),
    );
  } catch {
    console.error(
      'Solana simulator startup failed. Prepare both SBF programs and the pinned Python environment as described in docs/solana/README.md.',
    );
    process.exitCode = 1;
  }
}
