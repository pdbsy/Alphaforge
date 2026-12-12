import assert from 'node:assert/strict';
import test from 'node:test';
import { wallets } from '../packages/multichain/src/portfolio.ts';
import type { Simulation } from '../packages/multichain/src/types.ts';
import { verifyEvm } from '../tools/multichain/evm.ts';

function initial(key: string): Simulation {
  const wallet = wallets.find((item) => item.key === key);
  assert.ok(wallet);
  return {
    key,
    wallet,
    strategy: 'TSLA',
    side: 'deposit',
    raw: wallet.initialRaw,
    cashBefore: wallet.initialRaw,
    passBefore: wallet.initialRaw,
    lockedBefore: 0,
  };
}

async function check(input: Simulation) {
  const proof = await verifyEvm(input);
  assert.equal(proof.engine, 'Forge EVM');
  assert.ok(Number.isSafeInteger(proof.units) && proof.units > 0);
}

for (const key of ['bsc:alice', 'xlayer:bob', 'ethereum:launchTester', 'hyperevm:alice', 'robinhood:bob']) {
  test('Forge verifies a full deposit and withdrawal for ' + key, async () => {
    const input = initial(key);
    await check(input);
    await check({ ...input, side: 'withdraw', cashBefore: 0, passBefore: 0, lockedBefore: input.raw });
  });
}

test('AMZN restores settled collateral, including cash already backing TSLA, to one micro-unit precision', async () => {
  const input = {
    ...initial('ethereum:alice'),
    strategy: 'AMZN' as const,
    raw: 1,
    cashBefore: 20_000_000,
    passBefore: 75_000_000,
    lockedBefore: 25_000_000,
  };
  await check(input);
  await check({
    ...input,
    side: 'withdraw',
    cashBefore: 19_999_999,
    passBefore: 74_999_999,
    lockedBefore: 25_000_001,
  });
});

test('EVM refuses non-EVM networks, mismatched wallet metadata and unknown operations', async () => {
  const input = initial('bsc:alice');
  const { wallet } = input;
  for (const bad of [
    initial('solana:alice'),
    { key: 'ethereum-mainnet:alice' },
    { key: 'xlayer:alice' },
    { wallet: { ...wallet, network: 'robinhood' } },
    { wallet: { ...wallet, owner: 'bob' } },
    { wallet: { ...wallet, address: initial('bsc:bob').wallet.address } },
    { wallet: { ...wallet, initialRaw: 200_000_000 } },
    { strategy: 'OTHER' },
    { side: 'close' },
  ])
    await assert.rejects(verifyEvm({ ...input, ...bad } as Simulation), /INVALID_EVM_ROUTE/);
});

test('EVM refuses inconsistent principal, excess cash, overdrafts and inexact raw units', async () => {
  const input = initial('xlayer:alice');
  for (const bad of [
    { cashBefore: 1 },
    { cashBefore: 100_000_001 },
    { passBefore: 99_999_999 },
    { lockedBefore: 1 },
    { side: 'withdraw' as const, raw: 1 },
    ...[0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map((raw) => ({ raw })),
  ])
    await assert.rejects(verifyEvm({ ...input, ...bad }), /INVALID_EVM_BALANCE/);
});
