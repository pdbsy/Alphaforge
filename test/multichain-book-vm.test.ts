import assert from 'node:assert/strict';
import test from 'node:test';
import { networks, wallets, type Simulation } from '../packages/multichain/src/portfolio.ts';
import { accounts, accountOf } from '../packages/solana/src/accounts.ts';
import { applyOrder, initialMarket, type Market, type Order } from '../packages/solana/src/market.ts';
import { verifyBook } from '../tools/multichain/book.ts';
import { verifyEvm } from '../tools/multichain/evm.ts';
import { verifySolana } from '../tools/multichain/solana.ts';

const claim: Order = {
  wallet: 'alice',
  strategy: 'TSLA',
  settlement: 'AF-USDC',
  action: 'claim',
  amount: '0',
};
const mint: Order = { ...claim, action: 'mint', amount: '200' };
const deposit: Order = { ...claim, action: 'deposit', amount: '150' };
const buy: Order = { ...claim, action: 'stockBuy', amount: '100' };
const sale: Order = { ...claim, action: 'stockSell', amount: '0.5', frame: 'rally' };
const local = { engine: 'AlphaForge Local Model v1', units: 1 };

function run(...orders: Order[]) {
  return orders.reduce<Market>((book, order) => applyOrder(book, order).state, initialMarket());
}

function leg(network: 'solana' | 'ethereum', book: Market): Simulation & { book: Market } {
  const wallet = wallets.find((w) => w.network === network && w.owner === 'alice')!;
  return {
    key: wallet.key,
    wallet,
    book,
    strategy: 'TSLA',
    side: 'deposit',
    cashBefore: 900_000_000,
    passBefore: 200_000_000,
    lockedBefore: 0,
    raw: 150_000_000,
  };
}

test('all five EVM routes replay desk orders as a versioned local model and reject invalid snapshots', async () => {
  for (const network of networks.filter((n) => n.key !== 'solana')) {
    assert.deepEqual(await verifyBook(network.key, initialMarket(), claim), local);
    await assert.rejects(verifyBook(network.key, run(claim), claim), /ALREADY_CLAIMED/);
  }
  await assert.rejects(verifyBook('unknown' as 'ethereum', initialMarket(), claim), /INVALID_BOOK_ROUTE/);
  await assert.rejects(verifyBook('ethereum', run(claim, mint), deposit), /INVALID_BOOK_ROUTE/);
  const inflated = initialMarket();
  inflated.balances.set(accountOf(accounts.alice, 'AF-USDC'), 1n);
  for (const network of ['solana', 'ethereum'] as const) {
    await assert.rejects(verifyBook(network, inflated, claim), /INVALID_SUPPLY/);
    await assert.rejects(
      verifyBook(network, initialMarket(), { ...claim, amount: '0'.repeat(41) }),
      /INVALID_ORDER/,
    );
    await assert.rejects(
      verifyBook(network, initialMarket(), { ...claim, minOutRaw: '1'.repeat(21) }),
      /INVALID_ORDER/,
    );
  }
});

test('the 100 / 50 / 25 allocation preserves supplies and replaces launchTester’s standalone cash', async () => {
  const book = initialMarket();
  for (const [owner, raw] of [
    [accounts.alice, 100_000_000n],
    [accounts.bob, 50_000_000n],
    [accounts.launchTester, 25_000_000n],
  ] as const) {
    for (const asset of ['AF-USDC', 'TSLA', 'AMZN'] as const) book.balances.set(accountOf(owner, asset), raw);
  }
  book.balances.set(accountOf(accounts.treasury, 'AF-USDC'), 249_825_000_000n);
  book.balances.set(accountOf(accounts.issuer, 'TSLA'), 499_825_000_000n);
  book.balances.set(accountOf(accounts.allocation, 'AMZN'), 499_825_000_000n);
  const wallet = wallets.find((w) => w.key === 'solana:launchTester')!;
  const input = {
    wallet,
    key: wallet.key,
    book,
    side: 'deposit' as const,
    strategy: 'AMZN' as const,
    raw: 25_000_000,
    cashBefore: 25_000_000,
    passBefore: 25_000_000,
    lockedBefore: 0,
  };
  assert.equal((await verifySolana(input)).engine, 'LiteSVM');
  await assert.rejects(verifySolana({ ...input, cashBefore: 250_000_000_000 }), /BOOK_BALANCE_MISMATCH/);
  await assert.rejects(verifySolana({ ...input, raw: 25_000_001 }), /INSUFFICIENT/);
});

test('Solana replays market, executor, stock and close instructions against the full book', async () => {
  const grant: Order = {
    ...claim,
    action: 'configureExecutor',
    grant: {
      executor: 'bob',
      expiresAt: '1800000600',
      maxOrderCashRaw: '100000000',
      maxTotalBuyCashRaw: '100000000',
      maxSlippageBps: 100,
    },
  };
  let book = initialMarket();
  for (const order of [
    claim,
    mint,
    { ...claim, action: 'buy', strategy: 'AMZN', settlement: 'SOL', amount: '1' } as const,
    { ...claim, action: 'sell', strategy: 'AMZN', settlement: 'SOL', amount: '1' } as const,
    deposit,
    grant,
    { ...buy, actor: 'bob' } as const,
    sale,
    { ...claim, action: 'revokeExecutor' } as const,
    { ...claim, action: 'close' } as const,
  ]) {
    const before = structuredClone(book);
    const proof =
      order.action === 'deposit'
        ? await verifySolana(leg('solana', book))
        : await verifyBook('solana', book, order);
    assert.equal(proof.engine, 'LiteSVM');
    assert.ok(Number.isSafeInteger(proof.units) && proof.units > 0);
    assert.deepEqual(book, before);
    book = applyOrder(book, order).state;
  }
});

test('book deposits and withdrawals match actual owner balances even after claim and mint', async () => {
  for (const [network, verify, engine] of [
    ['solana', verifySolana, 'LiteSVM'],
    ['ethereum', verifyEvm, 'Forge EVM'],
  ] as const) {
    const before = leg(network, run(claim, mint));
    assert.equal((await verify(before)).engine, engine);
    const out = {
      ...before,
      book: run(claim, mint, deposit),
      side: 'withdraw' as const,
      cashBefore: 750_000_000,
      passBefore: 50_000_000,
      lockedBefore: 150_000_000,
    };
    assert.equal((await verify(out)).engine, engine);
    for (const bad of [
      { cashBefore: 0 },
      { passBefore: 0 },
      { lockedBefore: 0 },
      { raw: 0.1 },
      { wallet: { ...before.wallet, owner: 'bob' as const } },
    ]) {
      await assert.rejects(verify({ ...out, ...bad }));
    }
  }
});

test('profit, losses and open positions use actual custody and never generate a false Forge receipt', async () => {
  for (const [network, verify] of [
    ['solana', verifySolana],
    ['ethereum', verifyEvm],
  ] as const) {
    const opened = run(claim, mint, deposit, buy);
    const out = {
      ...leg(network, opened),
      side: 'withdraw' as const,
      raw: 1_000_000,
      cashBefore: 750_000_000,
      passBefore: 50_000_000,
      lockedBefore: 150_000_000,
    };
    await assert.rejects(verify(out), /OPEN_POSITION/);
    await assert.rejects(
      verifyBook(network, opened, { ...sale, expectedVersion: '0' }),
      /STALE_VAULT_VERSION/,
    );
    for (const frame of ['rally', 'drawdown'] as const) {
      const book = applyOrder(opened, { ...sale, frame }).state;
      if (frame === 'rally') {
        const profitOnly = await verify({ ...out, book, raw: 1 });
        assert.equal(profitOnly.engine, network === 'solana' ? 'LiteSVM' : local.engine);
      }
      const withdrawal = { ...out, book, raw: frame === 'rally' ? 170_000_000 : 130_000_000 };
      const proof = await verify(withdrawal);
      if (network === 'solana') assert.equal(proof.engine, 'LiteSVM');
      else assert.deepEqual(proof, local);
      await assert.rejects(verify({ ...withdrawal, raw: withdrawal.raw + 1 }), /INSUFFICIENT/);
    }
  }
});
