import type { IncomingMessage, ServerResponse } from 'node:http';
import { demoVenues } from '../../../../packages/multichain/src/venues.ts';
import type { Plan, RequestPlan, Verify, VerifyTrade } from '../../../../packages/multichain/src/types.ts';
import type { VaultStore } from './store.ts';

// Bound distinct outstanding orders per service. This limit is independent
// from the database transaction that protects funds across processes.
const maxActiveOrders = 4;
const orders = '/api/portfolio/orders';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const conflict = new Set(['INSUFFICIENT', 'QUOTE_CHANGED', 'IDEMPOTENCY', 'ORDER_BUSY', 'STALE_STATE']);

function respond(res: ServerResponse, status: number, data: unknown) {
  res
    .writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    .end(JSON.stringify(data));
}
async function readJson(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > 8192) throw Error('TOO_LARGE');
    parts.push(part);
  }
  const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('BAD_REQUEST');
  return body;
}
function validate(q: RequestPlan) {
  if (
    Object.keys(q).some((k) => !['id', 'amount', 'keys', 'side', 'strategy', 'expected'].includes(k)) ||
    typeof q.id !== 'string' ||
    !uuid.test(q.id) ||
    typeof q.amount !== 'string' ||
    q.amount.length > 24 ||
    !Array.isArray(q.keys) ||
    !q.keys.every((k) => typeof k === 'string') ||
    !Array.isArray(q.expected) ||
    q.expected.length === 0 ||
    q.expected.some(
      (l) =>
        !l ||
        Object.keys(l).length !== 2 ||
        typeof l.key !== 'string' ||
        !Number.isSafeInteger(l.raw) ||
        l.raw <= 0,
    )
  )
    throw Error('BAD_REQUEST');
}

// The database owns correctness across processes. Coalescing only saves redundant local VM runs.
export function portfolioHandler(store: VaultStore, verify: Verify, verifyTrade?: VerifyTrade) {
  let trading = 0;
  const inFlight = new Map<string, Promise<Plan>>();
  function execute(id: string) {
    let run = inFlight.get(id);
    if (!run) {
      run = store.execute(id, verify).finally(() => inFlight.delete(id));
      inFlight.set(id, run);
    }
    return run;
  }
  return async function portfolio(req: IncomingMessage, res: ServerResponse) {
    const error = (status: number, code: string) => respond(res, status, { error: code });
    const url = req.url ?? '';
    const sameOrigin = req.headers.origin === 'http://' + req.headers.host;
    if (req.headers.origin !== undefined && !sameOrigin) return error(403, 'ORIGIN');
    if (req.method === 'GET' && (url === '/api/portfolio' || url === '/api/portfolio/venues')) {
      try {
        return respond(res, 200, url === '/api/portfolio' ? store.view() : await demoVenues());
      } catch {
        return error(503, 'UNAVAILABLE');
      }
    }
    if (verifyTrade && (url === '/api/desk' || url === '/api/desk/quote' || url === '/api/desk/orders')) {
      try {
        if (req.headers['sec-fetch-site'] === 'cross-site') return error(403, 'ORIGIN');
        if (url === '/api/desk')
          return req.method === 'GET' ? respond(res, 200, store.desk()) : error(405, 'METHOD_NOT_ALLOWED');
        if (req.method !== 'POST') return error(405, 'METHOD_NOT_ALLOWED');
        if (!sameOrigin) return error(403, 'ORIGIN');
        if (req.headers['content-type']?.split(';')[0] !== 'application/json')
          return error(415, 'CONTENT_TYPE');
        const body = await readJson(req);
        if (url === '/api/desk/quote') return respond(res, 200, store.quote(body));
        if (trading + inFlight.size >= maxActiveOrders) return error(429, 'ORDER_BUSY');
        trading++;
        try {
          return respond(res, 200, await store.trade(body, verifyTrade));
        } finally {
          trading--;
        }
      } catch (e) {
        const code = e instanceof Error && /^[A-Z0-9_-]{1,56}$/.test(e.message) ? e.message : 'BAD_REQUEST';
        return error(
          code === 'TOO_LARGE'
            ? 413
            : conflict.has(code)
              ? 409
              : ['STORE_FAILED', 'VERIFY_FAILED'].includes(code)
                ? 503
                : 400,
          code,
        );
      }
    }
    const [, , , , key, action] = url.split('/');
    const follow =
      key &&
      uuid.test(key) &&
      (action === 'retry' || action === 'cancel') &&
      url === orders + '/' + key + '/' + action;
    if (url !== orders && !follow) return error(404, 'NOT_FOUND');
    if (req.method !== 'POST') return error(405, 'METHOD_NOT_ALLOWED');
    if (!sameOrigin) return error(403, 'ORIGIN');
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return error(415, 'CONTENT_TYPE');
    let id: string;
    try {
      const input = await readJson(req);
      if (follow) {
        if (Object.keys(input).length) throw Error('BAD_REQUEST');
        if (action === 'cancel') return respond(res, 200, store.cancel(key));
        id = key;
      } else {
        validate(input);
        id = input.id;
      }
      // Do not reserve a new order that cannot be started. Duplicate requests
      // still pass through reserve() for the idempotency and quote checks.
      if (!inFlight.has(id) && trading + inFlight.size >= maxActiveOrders) return error(429, 'ORDER_BUSY');
      if (!follow) store.reserve(input);
    } catch (e) {
      const code = e instanceof Error ? e.message : 'BAD_REQUEST';
      if (conflict.has(code)) return error(409, code);
      if (code === 'STORE_FAILED') return error(503, 'UNAVAILABLE');
      if (code === 'NOT_FOUND') return error(404, code);
      if (code === 'TOO_LARGE') return error(413, code);
      if (e instanceof Error && 'code' in e && String(e.code).startsWith('ERR_SQLITE'))
        return error(503, 'UNAVAILABLE');
      return error(400, 'BAD_REQUEST');
    }
    try {
      return respond(res, 200, await execute(id));
    } catch (e) {
      if (e instanceof Error && e.message === 'NOT_FOUND') return error(404, 'NOT_FOUND');
      return error(503, 'VERIFY_FAILED');
    }
  };
}
