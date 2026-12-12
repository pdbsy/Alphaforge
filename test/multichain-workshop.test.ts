import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { VaultStore } from '../apps/server/src/multichain/store.ts';
import type { DeskRequest } from '../packages/multichain/src/desk-types.ts';
import type { Proof, RequestPlan } from '../packages/multichain/src/types.ts';

const key = 'bsc:alice';
const proof = { engine: 'fixture', units: 1 };
const verify = async () => proof;
function request(db: VaultStore, action: DeskRequest['action'], amount = '0'): DeskRequest {
  return {
    key,
    action,
    amount,
    id: randomUUID(),
    strategy: 'TSLA',
    settlement: 'AF-USDC',
    revision: db.desk().networks.find((w) => w.network === 'bsc')!.revision,
  };
}
function funding(amount: string, side: RequestPlan['side'] = 'deposit'): RequestPlan {
  return { id: randomUUID(), keys: [key], strategy: 'TSLA', side, amount };
}
function database(t: TestContext, connections: VaultStore[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'af-workshop-'));
  const path = join(dir, 'ledger.sqlite');
  // Close shared handles before removing the SQLite files, including on Windows.
  t.after(() => {
    for (const connection of connections) connection.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return path;
}
test('one wallet funds the original trading flow and aggregate Vault without duplicating money across restarts', async (t) => {
  const path = database(t);
  const db = new VaultStore(path);
  const wallet = () => db.view().wallets.find((w) => w.key === key)!;
  const claim = request(db, 'claim');
  const receipt = await db.trade(claim, verify);
  assert.equal(wallet().cash, 1100e6);
  assert.throws(() => db.reserve({ ...funding('120'), id: claim.id }), /IDEMPOTENCY/);
  await db.trade(request(db, 'mint', '40'), verify);
  assert.equal(wallet().cash, 1080e6);
  assert.equal(wallet().pass.TSLA, 140e6);
  const deposit = db.reserve(funding('120'));
  await assert.rejects(db.trade({ ...request(db, 'mint', '1'), id: deposit.id }, verify), /IDEMPOTENCY/);
  await db.execute(deposit.id, verify);
  assert.equal(wallet().locked.TSLA, 120e6);
  assert.equal(wallet().pass.TSLA, 20e6);
  await db.trade(request(db, 'stockBuy', '100'), verify);
  assert.throws(() => db.reserve(funding('120', 'withdraw')), /INSUFFICIENT/);
  await db.trade({ ...request(db, 'stockSell', '0.5'), frame: 'rally' }, verify);
  assert.equal(wallet().withdrawable.TSLA, 140e6);
  await db.execute(db.reserve(funding('20', 'withdraw')).id, verify);
  assert.equal(wallet().locked.TSLA, 120e6);
  assert.equal(wallet().pass.TSLA, 20e6);
  assert.equal(wallet().cash, 980e6);
  const state = db.desk();
  db.close();
  const restored = new VaultStore(path);
  try {
    assert.deepEqual(restored.desk(), state);
    assert.deepEqual(await restored.trade(claim, async () => assert.fail('replay reran verifier')), receipt);
    assert.equal(restored.desk().trades.length, 4);
  } finally {
    restored.close();
  }
});
test('reservation and revision are checked again after asynchronous simulation in another connection', async (t) => {
  const connections: VaultStore[] = [];
  const path = database(t, connections);
  const a = new VaultStore(path);
  connections.push(a);
  const b = new VaultStore(path);
  connections.push(b);
  const paused = Promise.withResolvers<Proof>();
  const claim = request(a, 'claim');
  const verifying = a.trade(claim, () => paused.promise);
  const hold = b.reserve(funding('100'));
  paused.resolve(proof);
  await assert.rejects(verifying, /ORDER_BUSY/);
  assert.equal(a.desk().trades.length, 0);
  b.cancel(hold.id);
  const stale = Promise.withResolvers<Proof>();
  const pending = a.trade(request(a, 'mint', '1'), () => stale.promise);
  const winner = await b.trade(claim, verify);
  stale.resolve(proof);
  await assert.rejects(pending, /STALE_STATE/);
  assert.deepEqual(a.desk().trades, [winner]);
  assert.equal(a.view().wallets.find((w) => w.key === key)!.cash, 1100e6);
});
test('duplicate asynchronous confirmations apply once and inconsistent history cannot reopen', async (t) => {
  const path = database(t);
  const db = new VaultStore(path);
  const claim = request(db, 'claim');
  const [first, second] = await Promise.all([db.trade(claim, verify), db.trade(claim, verify)]);
  assert.deepEqual(first, second);
  assert.equal(db.desk().trades.length, 1);
  db.close();
  const disk = new DatabaseSync(path);
  assert.equal(disk.prepare('PRAGMA user_version').get()!.user_version, 2);
  disk.exec("UPDATE mc_history SET hash='bad'");
  disk.close();
  assert.throws(() => new VaultStore(path), /CORRUPT_LEDGER/);
});
