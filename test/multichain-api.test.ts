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
