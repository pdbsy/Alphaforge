import assert from 'node:assert/strict';
import test from 'node:test';
import type { Simulation, WalletId } from '../packages/multichain/src/types.ts';
import { accounts } from '../packages/solana/src/accounts.ts';
import { verifySolana } from '../tools/multichain/solana.ts';

function deposit(owner: WalletId, initialRaw: number): Simulation {
  const key = 'solana:' + owner;
  return {
    wallet: { key, name: owner, network: 'solana', owner, address: accounts[owner], initialRaw },
    key,
    strategy: 'TSLA',
    side: 'deposit',
    raw: initialRaw,
    cashBefore: initialRaw,
    passBefore: initialRaw,
    lockedBefore: 0,
  };
}

const alice = deposit('alice', 100_000_000);
const bob = deposit('bob', 50_000_000);
const tester = deposit('launchTester', 25_000_000);

test('Solana binds the leg, network, preset owner and case-sensitive public address', async () => {
  for (const wallet of [
    { ...alice.wallet, key: bob.key },
    { ...alice.wallet, address: accounts.bob },
    { ...alice.wallet, address: accounts.alice.toLowerCase() },
    { ...alice.wallet, network: 'ethereum' as const },
    { ...alice.wallet, owner: 'bob' as const },
    { ...alice.wallet, initialRaw: 200_000_000 },
  ]) {
    await assert.rejects(verifySolana({ ...alice, wallet }), /INVALID_SOLANA_WALLET/);
  }
  await assert.rejects(verifySolana({ ...alice, key: bob.key }), /INVALID_SOLANA_WALLET/);
  const key = 'solana:issuer';
  await assert.rejects(
    verifySolana({
      ...alice,
      key,
      wallet: { ...alice.wallet, key, owner: 'issuer' as WalletId, address: accounts.issuer },
    }),
    /INVALID_SOLANA_WALLET/,
  );
});

test('Solana rejects invalid atomic amounts, unpaired principal and unsupported Vault actions', async () => {
  for (const override of [
    { raw: 0 },
    { raw: -1 },
    { raw: 0.1 },
    { raw: Number.MAX_SAFE_INTEGER + 1 },
    { cashBefore: -1 },
    { cashBefore: 100_000_001 },
    { passBefore: 99_999_999 },
    { lockedBefore: 1 },
    { passBefore: 99_999_999.5, lockedBefore: 0.5 },
    { side: 'close' },
    { strategy: 'SOL' },
  ]) {
    await assert.rejects(verifySolana({ ...alice, ...override } as Simulation), /INVALID_SOLANA/);
  }
});

test('Solana cannot spend cash already used by another strategy or release unheld principal', async () => {
  const split = { ...bob, cashBefore: 1, passBefore: 20_000_000, lockedBefore: 30_000_000 };
  await assert.rejects(verifySolana({ ...split, raw: 2 }), /INSUFFICIENT/);
  await assert.rejects(verifySolana({ ...split, side: 'withdraw', raw: 30_000_001 }), /INSUFFICIENT/);
});

test('LiteSVM verifies both directions for every preset and strategy, including full withdrawals', async () => {
  for (const input of [alice, bob, tester]) {
    for (const strategy of ['TSLA', 'AMZN'] as const) {
      const entry = await verifySolana({ ...input, strategy });
      const exit = await verifySolana({
        ...input,
        strategy,
        side: 'withdraw',
        cashBefore: 0,
        passBefore: 0,
        lockedBefore: input.raw,
      });
      for (const proof of [entry, exit]) {
        assert.equal(proof.engine, 'LiteSVM');
        assert.ok(Number.isSafeInteger(proof.units) && proof.units > 0);
      }
      assert.notEqual(entry.units, exit.units);
    }
  }
});

test('LiteSVM accepts the final micro-unit of shared cash and a fractional withdrawal', async () => {
  const split = {
    ...bob,
    strategy: 'AMZN' as const,
    cashBefore: 1,
    passBefore: 20_000_000,
    lockedBefore: 30_000_000,
  };
  const entry = await verifySolana({ ...split, raw: 1 });
  const exit = await verifySolana({
    ...split,
    side: 'withdraw',
    cashBefore: 0,
    passBefore: 19_999_999,
    lockedBefore: 30_000_001,
    raw: 10_000_001,
  });
  assert.equal(entry.engine, 'LiteSVM');
  assert.equal(exit.engine, 'LiteSVM');
});
