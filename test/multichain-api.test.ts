import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { VaultStore } from '../apps/server/src/multichain/store.ts';
import { portfolioHandler } from '../apps/server/src/multichain/api.ts';
import type { Proof } from '../packages/multichain/src/types.ts';

test('shared portfolio HTTP boundary binds the preview, retries one outstanding leg and denies new spends', async (t) => {
  const store = new VaultStore(':memory:');
  const attempts: string[] = [];
  const first = Promise.withResolvers<Proof>();
  const entered = Promise.withResolvers<void>();
  const handler = portfolioHandler(store, async (input) => {
    attempts.push(input.key);
    if (attempts.length === 1) {
      entered.resolve();
      return first.promise;
    }
    if (attempts.length === 2) throw Error('VM_OFFLINE');
    return { engine: 'test', units: 1 };
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const path = origin + '/api/portfolio';
  const send = (body: unknown, route = '/orders', from = origin) =>
    fetch(path + route, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Origin: from },
    });
  const q = {
    id: randomUUID(),
    amount: '120',
    strategy: 'TSLA',
    side: 'deposit',
    keys: ['bsc:alice', 'solana:bob'],
    expected: [
      { key: 'bsc:alice', raw: 100000000 },
      { key: 'solana:bob', raw: 20000000 },
    ],
  };
  assert.equal((await send(q, '/orders', 'https://example.org')).status, 403);
  assert.equal((await send({ ...q, raw: 100 })).status, 400);
  assert.equal((await send({ ...q, expected: undefined })).status, 400);
  assert.equal((await send({ ...q, expected: q.expected.slice(0, 1) })).status, 409);
  assert.equal((await send({ ...q, id: 'not-valid' })).status, 400);
  assert.equal((await send({ ...q, amount: '1'.repeat(20000) })).status, 413);
  assert.equal(store.view().orders.length, 0);
  const started = send(q);
  await entered.promise;
  assert.equal((await send({ ...q, id: randomUUID() })).status, 409);
  assert.equal((await send({ ...q, amount: '119' })).status, 409);
  assert.equal(store.view().wallets[0]?.reserved, 100000000);
  first.resolve({ engine: 'test', units: 1 });
  assert.equal((await started).status, 503);
  assert.equal(store.view().wallets[0]?.locked.TSLA, 100000000);
  assert.equal((await send({}, '/orders/' + q.id + '/retry')).status, 200);
  assert.equal((await send(q)).status, 200);
  assert.deepEqual(attempts, ['bsc:alice', 'solana:bob', 'solana:bob']);
  const read = await fetch(path);
  assert.equal(read.headers.get('cache-control'), 'no-store');
  assert.deepEqual(
    (await read.json()).orders[0].legs.map((l: { status: string }) => l.status),
    ['settled', 'settled'],
  );
  assert.equal((await (await fetch(path + '/venues')).json()).book.coin, 'ETH');
  assert.equal((await fetch(path + '/venues/trade')).status, 404);
});

test(
  'VM capacity is bounded before reservation and retry after overload spends only once',
  { timeout: 12000 },
  async (t) => {
    const store = new VaultStore(':memory:');
    const gate = Promise.withResolvers<Proof>();
    const full = Promise.withResolvers<void>();
    let calls = 0;
    const server = createServer(
      portfolioHandler(store, async () => {
        if (++calls === 4) full.resolve();
        return gate.promise;
      }),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
      gate.resolve({ engine: 'test', units: 1 });
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const origin = 'http://127.0.0.1:' + address.port;
    const url = origin + '/api/portfolio';
    const send = (body: unknown, path = '') =>
      fetch(url + '/orders' + path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Origin: origin },
      });
    const make = () => ({
      id: randomUUID(),
      amount: '1',
      strategy: 'AMZN',
      side: 'deposit',
      keys: ['bsc:alice'],
      expected: [{ key: 'bsc:alice', raw: 1000000 }],
    });
    const rows = [make(), make(), make(), make()];
    const running = rows.map((q) => send(q));
    await full.promise;
    const request = make();
    const busyRequest = send(request);
    const busy = await Promise.race([
      busyRequest,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('overloaded verification was not rejected')), 1500).unref();
      }),
    ]);
    gate.resolve({ engine: 'test', units: 1 });
    const results = await Promise.all(running);
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).error, 'ORDER_BUSY');
    assert.deepEqual(
      results.map((r) => r.status),
      [200, 200, 200, 200],
    );
    assert.equal(store.view().orders.length, 4);
    assert.equal(store.view().wallets[0]?.reserved, 0);
    assert.equal(store.view().wallets[0]?.locked.AMZN, 4000000);
    assert.equal((await send(request)).status, 200);
    assert.equal((await send(request)).status, 200);
    assert.equal(store.view().wallets[0]?.locked.AMZN, 5000000);
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403);
  },
);
