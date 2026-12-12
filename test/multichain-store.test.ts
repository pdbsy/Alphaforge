import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { VaultStore } from '../apps/server/src/multichain/store.ts';
import type { Proof, RequestPlan, Simulation } from '../packages/multichain/src/types.ts';

const key = 'bsc:alice';
const unit = 1_000_000;
const proof = { engine: 'fixture', units: 1 };
function request(amount: string, options: Partial<RequestPlan> = {}): RequestPlan {
  return { id: randomUUID(), keys: [key], amount, side: 'deposit', strategy: 'TSLA', ...options };
}

function database(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'af-store-'));
  const stores: VaultStore[] = [];
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return () => {
    const store = new VaultStore(join(dir, 'vault.sqlite'));
    stores.push(store);
    return store;
  };
}

test('changed previews leave no new holds and retries bind all original intent fields', (t) => {
  const db = new VaultStore(':memory:');
  t.after(() => db.close());
  const keys = [key, 'bsc:bob'];
  const expected = [
    { key, raw: 100 * unit },
    { key: keys[1]!, raw: 20 * unit },
  ];
  const quote = request('120', { keys, expected });
  const other = db.reserve(request('1'));
  const before = db.view();
  assert.throws(() => db.reserve(quote), /QUOTE_CHANGED/);
  assert.deepEqual(db.view(), before);
  db.cancel(other.id);
  const accepted = db.reserve(quote);
  const conflicts: Partial<RequestPlan>[] = [
    { strategy: 'AMZN' },
    { side: 'withdraw' },
    { keys: [key] },
    { amount: '110' },
  ];
  for (const patch of conflicts) {
    assert.throws(() => db.reserve({ ...quote, ...patch }), /IDEMPOTENCY/);
  }
  assert.throws(() => db.reserve({ ...quote, expected: expected.slice(0, 1) }), /QUOTE_CHANGED/);
  assert.deepEqual(db.reserve(quote), accepted);
  const cancelled = db.cancel(quote.id);
  assert.deepEqual(db.reserve(quote), cancelled);
});

test('VM observes settled balances, version conflicts repeat simulation and only fresh proofs persist', async (t) => {
  const open = database(t);
  const a = open();
  const b = open();
  const first = a.reserve(request('40.000001'));
  const second = b.reserve(request('50', { strategy: 'AMZN' }));
  const gate = Promise.withResolvers<Proof>();
  const inputs: Simulation[] = [];
  const pending = a.execute(first.id, async (input) => {
    inputs.push(input);
    return inputs.length === 1 ? gate.promise : { engine: 'fresh', units: 7 };
  });
  await b.execute(second.id, async () => proof);
  gate.resolve({ engine: 'stale', units: 6 });
  const done = await pending;
  assert.deepEqual(
    inputs.map((i) => [i.cashBefore, i.passBefore, i.lockedBefore]),
    [
      [100 * unit, 100 * unit, 0],
      [50 * unit, 100 * unit, 0],
    ],
  );
  assert.deepEqual(done.legs[0]!.proof, { engine: 'fresh', units: 7 });
  const [wallet] = b.view().wallets;
  assert.equal(wallet!.cash, 10 * unit - 1);
  assert.deepEqual(wallet!.pass, { TSLA: 60 * unit - 1, AMZN: 50 * unit });
  assert.deepEqual(wallet!.locked, { TSLA: 40 * unit + 1, AMZN: 50 * unit });
  const draw = b.reserve(request('40.000001', { side: 'withdraw' }));
  assert.equal(a.view().wallets[0]!.withdrawable.TSLA, 0);
  assert.throws(() => a.reserve(request('10')), /INSUFFICIENT/);
  await b.execute(draw.id, async (input) => {
    assert.equal(input.cashBefore, 10 * unit - 1);
    assert.equal(input.passBefore, 60 * unit - 1);
    assert.equal(input.lockedBefore, 40 * unit + 1);
    return proof;
  });
  a.close();
  b.close();
  const restored = open();
  assert.deepEqual(restored.reserve(first), done);
  assert.equal(restored.view().wallets[0]!.cash, 50 * unit);
});

test('cancel and re-reserve on a different connection cannot reuse late VM results', async (t) => {
  const open = database(t);
  const a = open();
  const b = open();
  const old = a.reserve(request('100'));
  const gate = Promise.withResolvers<Proof>();
  const pending = a.execute(old.id, () => gate.promise);
  const cancelled = b.cancel(old.id);
  const next = b.reserve(request('100'));
  gate.resolve(proof);
  assert.deepEqual(await pending, cancelled);
  assert.equal(a.view().wallets[0]!.reserved, 100 * unit);
  assert.equal(a.view().wallets[0]!.locked.TSLA, 0);
  const results = await Promise.all([
    a.execute(next.id, async () => proof),
    b.execute(next.id, async () => proof),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(a.view().wallets[0]!.locked.TSLA, 100 * unit);
});

test('invalid proofs and internal VM failures preserve retryable reservations', async (t) => {
  const db = new VaultStore(':memory:');
  t.after(() => db.close());
  const plan = db.reserve(request('0.000001'));
  for (const bad of [
    { engine: '', units: 1 },
    { engine: 'fixture', units: -1 },
    { engine: 'fixture', units: 1.5 },
  ]) {
    await assert.rejects(
      db.execute(plan.id, async () => bad),
      /^Error: VERIFY_FAILED$/,
    );
  }
  await assert.rejects(
    db.execute(plan.id, async () => {
      throw Error('internal detail');
    }),
    /^Error: VERIFY_FAILED$/,
  );
  assert.deepEqual(db.reserve(plan), plan);
  assert.equal(db.view().wallets[0]!.reserved, 1);
  await db.execute(plan.id, async () => proof);
  assert.equal(db.view().wallets[0]!.locked.TSLA, 1);
});

test('a proof write failure rolls back the wallet debit and keeps the original hold', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'af-store-rollback-'));
  const file = join(dir, 'vault.sqlite');
  const store = new VaultStore(file);
  const control = new DatabaseSync(file);
  t.after(() => {
    control.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const order = store.reserve(request('25'));
  const before = store.view();
  control.exec(`
    CREATE TRIGGER interrupt_proof BEFORE UPDATE ON mc_legs
    WHEN NEW.status='settled'
    BEGIN SELECT RAISE(ABORT, 'private diagnostic'); END;
  `);
  await assert.rejects(
    store.execute(order.id, async () => proof),
    /^Error: STORE_FAILED$/,
  );
  assert.deepEqual(store.view(), before);
  control.exec('DROP TRIGGER interrupt_proof');
  await store.execute(order.id, async () => proof);
  assert.equal(store.view().wallets[0]!.locked.TSLA, 25 * unit);
});

test('startup reconciles settled, partially executed, cancelled and pending orders without rewriting balances', async (t) => {
  const open = database(t);
  const store = open();
  const q = request('120', {
    keys: [key, 'bsc:bob'],
    expected: [
      { key, raw: 100 * unit },
      { key: 'bsc:bob', raw: 20 * unit },
    ],
  });
  store.reserve(q);
  await assert.rejects(
    store.execute(q.id, async ({ key: source }) => {
      if (source !== key) throw Error('INTERRUPTED');
      return proof;
    }),
    /INTERRUPTED/,
  );
  const draw = store.reserve(request('37.000001', { side: 'withdraw' }));
  await store.execute(draw.id, async () => proof);
  const amazon = store.reserve(request('30', { strategy: 'AMZN' }));
  await store.execute(amazon.id, async () => proof);
  store.reserve(request('6.999999', { strategy: 'AMZN' }));
  store.reserve(request('62.999999', { side: 'withdraw' }));
  const cancelled = store.reserve(request('30', { side: 'withdraw', strategy: 'AMZN' }));
  store.cancel(cancelled.id);
  const before = store.view();
  store.close();
  const restored = open();
  assert.deepEqual(restored.view(), before);
  const ran: string[] = [];
  await restored.execute(q.id, async ({ key }) => {
    ran.push(key);
    return proof;
  });
  assert.deepEqual(ran, ['bsc:bob']);
  const resumed = restored.view();
  restored.close();
  assert.deepEqual(open().view(), resumed);
});

test('startup rejects inconsistent records without repairing them or reissuing wallet funds', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'af-reconcile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.sqlite');
  const store = new VaultStore(original);
  try {
    const deposit = store.reserve(request('40', { id: 'paid' }));
    await store.execute(deposit.id, async () => proof);
    store.reserve(request('20', { id: 'draw', side: 'withdraw' }));
    store.reserve(request('30', { id: 'pending', strategy: 'AMZN' }));
    store.reserve(
      request('55', {
        id: 'split',
        keys: ['bsc:bob', 'solana:launchTester'],
        expected: [
          { key: 'bsc:bob', raw: 50 * unit },
          { key: 'solana:launchTester', raw: 5 * unit },
        ],
      }),
    );
  } finally {
    store.close();
  }
  new VaultStore(original).close();
  const cases = {
    locked: "UPDATE mc_wallets SET TSLA=TSLA-1 WHERE key='bsc:alice'",
    strategyMix: "UPDATE mc_wallets SET TSLA=0, AMZN=40000000 WHERE key='bsc:alice'",
    version: "UPDATE mc_wallets SET version=version+1 WHERE key='bsc:alice'",
    missingLeg: "DELETE FROM mc_legs WHERE id='draw'",
    gap: "UPDATE mc_legs SET position=3 WHERE id='split' AND position=1",
    orphan: "PRAGMA foreign_keys=OFF; DELETE FROM mc_orders WHERE id='draw'",
    checkConstraint: "PRAGMA ignore_check_constraints=ON; UPDATE mc_legs SET units=10 WHERE id='pending'",
    prematureWithdrawal: "UPDATE mc_orders SET seq=10 WHERE id='paid'",
    precision: "UPDATE mc_orders SET intent=json_set(intent,'$.amount','30.0000000') WHERE id='pending'",
    duplicateField: `UPDATE mc_orders SET intent=replace(intent, '"side":', '"side":"withdraw","side":') WHERE id='pending'`,
    proof: "UPDATE mc_legs SET engine='' WHERE id='paid'",
    amount: "UPDATE mc_legs SET raw=raw+1 WHERE id='pending'",
    direction: "UPDATE mc_orders SET intent=json_set(intent,'$.side','other') WHERE id='pending'",
    strategy: "UPDATE mc_orders SET intent=json_set(intent,'$.strategy','other') WHERE id='pending'",
    orderId: "UPDATE mc_orders SET intent=json_set(intent,'$.id','changed') WHERE id='pending'",
    wallet: "UPDATE mc_legs SET key='xlayer:alice' WHERE id='pending'",
    unknown: "UPDATE mc_orders SET intent=json_insert(intent,'$.keys[1]','other') WHERE id='pending'",
    duplicate: "UPDATE mc_orders SET intent=json_insert(intent,'$.keys[1]','bsc:alice') WHERE id='pending'",
    quote: "UPDATE mc_orders SET intent=json_set(intent,'$.expected[0].raw',1) WHERE id='split'",
    mixedStates: "UPDATE mc_legs SET status='cancelled' WHERE id='split' AND position=1",
    excessDeposit:
      "UPDATE mc_orders SET intent=json_set(intent,'$.amount','61') WHERE id='pending'; UPDATE mc_legs SET raw=61000000 WHERE id='pending'",
    excessWithdrawal:
      "UPDATE mc_orders SET intent=json_set(intent,'$.amount','41') WHERE id='draw'; UPDATE mc_legs SET raw=41000000 WHERE id='draw'",
  };
  for (const [label, statement] of Object.entries(cases)) {
    const file = join(dir, label + '.sqlite');
    copyFileSync(original, file);
    const control = new DatabaseSync(file);
    try {
      control.exec(statement);
    } finally {
      control.close();
    }
    const bytes = readFileSync(file);
    assert.throws(() => new VaultStore(file).close(), /CORRUPT_LEDGER/, label);
    assert.deepEqual(readFileSync(file), bytes, label);
  }
  const truncated = join(dir, 'truncated.sqlite');
  writeFileSync(truncated, '');
  assert.throws(() => new VaultStore(truncated).close(), /UNKNOWN_DATABASE/);
  assert.equal(readFileSync(truncated).length, 0);
});
