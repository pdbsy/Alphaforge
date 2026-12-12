import { join } from 'node:path';
import { buildApp } from '../../apps/server/src/app.ts';
import { ReferencePaperService } from '../../packages/automata/src/reference-paper-service.ts';

// Offline quotes are supplied directly to the reference-paper engine. Its data,
// owner and local mock funds remain independent of the multi-wallet balances.
const assets = ['MSFT', 'NVDA', 'AAPL'].map((symbol, index) => ({
  id: '0x' + String(index + 1).repeat(64),
  tokenSymbol: symbol,
  tokenDecimals: 18,
  status: 'ASSET_STATUS_ACTIVE',
  currentMultiplier: '1',
  pendingMultiplier: '',
  deployments: [{ chainId: 4663, contractAddress: '0x' + String(index + 1).repeat(40) }],
}));
const config = {
  version: 'alphaforge-reference-paper-service-1',
  sourceMode: 'OFFLINE_FIXTURE',
  owner: 'alice',
  paper: {
    version: 'alphaforge-reference-paper-1',
    mode: 'REFERENCE_PAPER',
    market: {
      selections: assets.map(({ tokenSymbol: symbol, deployments }) => ({ ...deployments[0], symbol })),
      maxAgeMs: 30000,
      maxQuoteSkewMs: 10000,
      maxCaptureSpanMs: 30000,
    },
    minuteCloseMaxAgeMs: 30000,
    gapPolicy: 'retain',
    feeBps: 30,
    slippageBps: 10,
    initialCash6: '1000000000',
    limits: { mode: 'off' },
  },
  intervalMs: 15000,
  maxBytes: 100 * 1024 * 1024,
  backupIntervalMs: null,
};
async function transport(url) {
  if (url.endsWith('/assets')) return Response.json({ assets });
  const i = assets.findIndex((a) => url.endsWith('/' + a.tokenSymbol));
  if (i < 0) return new Response(null, { status: 404 });
  const { tokenSymbol, deployments } = assets[i];
  const tick = Math.floor(Date.now() / 60000);
  const px = (100 + 25 * i + Math.sin(tick / 7 + i) * 3).toFixed(2);
  return Response.json({
    quotes: [
      {
        tokenSymbol,
        deployments,
        bid: px,
        ask: px,
        currency: 'USD',
        isTradingHalt: false,
        generatedAt: new Date().toISOString(),
      },
    ],
  });
}
export async function workshop(origin, directory) {
  const referencePaper = new ReferencePaperService(join(directory, 'paper'), config, { transport });
  try {
    const { app } = await buildApp({
      dbPath: join(directory, 'workshop.sqlite'),
      env: { QP_MODE: 'local', QP_ADAPTER: 'mock' },
      origin,
      automataReplay: true,
      referencePaper,
      isolateDemoSession: true,
    });
    referencePaper.start();
    return app;
  } catch (e) {
    await referencePaper.close();
    throw e;
  }
}
