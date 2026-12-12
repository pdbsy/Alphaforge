import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { networks, wallets, allocate, type RequestPlan } from '../packages/multichain/src/portfolio.ts';
import { VaultStore } from '../apps/server/src/multichain/store.ts';
import { readBook, readBroker } from '../packages/multichain/src/venues.ts';

function request(amount = '120', keys = ['bsc:alice', 'bsc:bob']): RequestPlan {
  return { id: randomUUID(), keys, amount, side: 'deposit', strategy: 'TSLA' };
}
const settled = async () => ({ engine: 'fixture', units: 1 });
test('exact amounts, largest capacity first, stable ties, no partial funding', () => {
  const ledger = new VaultStore(':memory:');
  const rows = ledger.view().wallets;
  assert.deepEqual(
    networks.map((n) => n.chainId),
    [97, 1952, null, 11155111, 998, 46630],
  );
  assert.equal(new Set(wallets.map((w) => w.key)).size, 18);
  assert.deepEqual(allocate(rows, request()), [
    { key: 'bsc:alice', raw: 100000000 },
    { key: 'bsc:bob', raw: 20000000 },
  ]);
  assert.deepEqual(
    allocate(rows, request('100.000001')).map((l) => l.raw),
    [100000000, 1],
  );
  assert.equal(allocate(rows, request('99')).length, 1);
  for (const input of ['150.000001', '0', '0.0000001', '1e2', '-1', '9999999999999999999'])
    assert.throws(() => allocate(rows, request(input)));
  assert.throws(() => allocate(rows, request('110', ['bsc:alice', 'bsc:alice'])));
  assert.throws(() => allocate(rows, request('1', ['ethereum-mainnet:alice'])));
  const constrained = rows.map((w) => ({ ...w, pass: { ...w.pass, TSLA: Math.min(w.pass.TSLA, 30000000) } }));
  assert.throws(() => allocate(constrained, request('61')));
  ledger.close();
});

test('reservations survive restarts, retries settle each leg once and cancellation keeps settled funds', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'af-vault-'));
  const file = join(dir, 'ledger.db');
  let db = new VaultStore(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const q = request();
  db.reserve(q);
  assert.throws(() => db.reserve({ ...q, amount: '20' }), /IDEMPOTENCY/);
  assert.throws(() => db.reserve(request('31')), /INSUFFICIENT/);
  assert.throws(() => db.reserve({ ...request('31'), strategy: 'AMZN' }), /INSUFFICIENT/);
  assert.deepEqual(
    db.reserve(q).legs.map((l) => l.raw),
    [100000000, 20000000],
  );
  const a = db.view().wallets[0]!;
  assert.equal(a.pass.TSLA, 0);
  assert.equal(a.cash, 0);
  assert.equal(a.reserved, 100000000);
  await assert.rejects(
    db.execute(q.id, async (leg) => {
      if (leg.key === 'bsc:bob') throw Error('INTERRUPTED');
      return settled();
    }),
    /INTERRUPTED/,
  );
  db.close();
  db = new VaultStore(file);
  const ran: string[] = [];
  const result = await db.execute(q.id, async (leg) => {
    ran.push(leg.key);
    return settled();
  });
  assert.deepEqual(ran, ['bsc:bob']);
  assert.deepEqual(
    result.legs.map((l) => l.status),
    ['settled', 'settled'],
  );
  await db.execute(q.id, async () => {
    throw Error('duplicate');
  });
  const draw = { ...request(), side: 'withdraw' as const };
  db.reserve(draw);
  assert.throws(() => db.reserve({ ...request('31'), side: 'withdraw' }), /INSUFFICIENT/);
  await assert.rejects(
    db.execute(draw.id, async (leg) => {
      if (leg.key === 'bsc:bob') throw Error('timeout');
      return settled();
    }),
  );
  db.cancel(draw.id);
  const [alice, bob] = db.view().wallets;
  assert.equal(alice!.cash, 100000000);
  assert.equal(bob!.locked.TSLA, 20000000);
  assert.equal(bob!.withdrawable.TSLA, 20000000);
  assert.equal(bob!.cash, 30000000);
  assert.equal(bob!.pass.TSLA, 30000000);
});

test('concurrent VM replies and cancellation cannot settle an old reservation', async () => {
  const db = new VaultStore(':memory:');
  const order = request('100');
  db.reserve(order);
  const p = Promise.withResolvers<{ engine: string; units: number }>();
  const early = db.execute(order.id, () => p.promise);
  db.cancel(order.id);
  const next = request('100');
  db.reserve(next);
  const one = db.execute(next.id, settled);
  const two = db.execute(next.id, settled);
  p.resolve(await settled());
  await Promise.all([early, one, two]);
  assert.equal(db.view().wallets[0]!.locked.TSLA, 100000000);
  assert.equal(db.view().wallets[0]!.cash, 0);
  db.close();
});

test('independent processes racing on shared SQLite can lock 100 PASS only once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'af-race-'));
  const file = join(dir, 'ledger.db');
  const db = new VaultStore(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const contenders = Array.from({ length: 6 }, () =>
    spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
   import {VaultStore} from './apps/server/src/multichain/store.ts';
   const db=new VaultStore(process.argv[1]);
   process.send('ready');
   process.once('message', q=>{
     try { db.reserve(q); process.send('won'); }
     catch(e) { process.send(e.message); }
     finally { db.close();process.disconnect() }
   });
 `,
        file,
      ],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    ),
  );
  await Promise.all(contenders.map((c) => once(c, 'message')));
  const done = contenders.map((c) => once(c, 'message').then(([status]) => status));
  for (const c of contenders) c.send(request('100', ['bsc:alice']));
  const status = await Promise.all(done);
  assert.equal(status.filter((s) => s === 'won').length, 1);
  assert.equal(status.filter((s) => s === 'INSUFFICIENT').length, 5);
  assert.equal(db.view().wallets[0]!.reserved, 100000000);
  assert.equal(db.view().wallets[0]!.pass.TSLA, 0);
});

test('venue adapters validate book order, account identity and restrict calls to reads', async () => {
  const data = {
    coin: 'ETH',
    time: 100,
    levels: [[{ px: '100', sz: '1', n: 1 }], [{ px: '101', sz: '2', n: 3 }]],
  };
  assert.equal(
    (
      await readBook('ETH', async (body) => {
        assert.deepEqual(body, { type: 'l2Book', coin: 'ETH' });
        return data;
      })
    ).asks[0]!.px,
    '101',
  );
  await assert.rejects(readBook('ETH', async () => ({ ...data, levels: [...data.levels].reverse() })));
  await assert.rejects(readBook('BTC', async () => data));
  const calls: string[] = [];
  const broker = await readBroker('demo', async (name) => {
    calls.push(name);
    if (name === 'get_accounts') return ['demo'];
    if (name === 'get_portfolio') return { account: 'demo', buyingPower: '50', equity: '150' };
    return { account: 'demo', positions: [{ symbol: 'TSLA', quantity: '1', costBasis: '100' }] };
  });
  assert.equal(broker.positions.length, 1);
  assert.deepEqual(calls, ['get_accounts', 'get_portfolio', 'get_equity_positions']);
  await assert.rejects(
    readBroker('demo', async (name) => (name === 'get_accounts' ? ['demo'] : { account: 'wrong' })),
  );
});
