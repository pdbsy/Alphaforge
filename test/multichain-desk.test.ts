import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { accounts, accountOf } from '../packages/solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  CASH,
  initialMarket,
  type ExecutorGrant,
  type Market,
} from '../packages/solana/src/market.ts';
import { initializeBook, describeBook, runDesk } from '../packages/multichain/src/desk.ts';
import type { DeskRequest } from '../packages/multichain/src/desk-types.ts';
import { networks } from '../packages/multichain/src/portfolio.ts';

function request(action: DeskRequest['action'], amount = '0', patch: Partial<DeskRequest> = {}): DeskRequest {
  return {
    id: randomUUID(),
    key: 'bsc:alice',
    strategy: 'AMZN',
    action,
    amount,
    settlement: 'AF-USDC',
    revision: 0,
    ...patch,
  };
}

function deposit(book: Market) {
  return applyOrder(book, {
    wallet: 'alice',
    strategy: 'AMZN',
    action: 'deposit',
    amount: '100',
    settlement: 'AF-USDC',
  }).state;
}

test('six separate books redistribute the original reserves without duplicating funds', () => {
  const books = networks.map(({ key }) => initializeBook(key));
  assert.equal(new Set(books.map((book) => book.balances)).size, 6);
  for (const [i, { key }] of networks.entries()) {
    const book = books[i]!;
    assert.equal(balance(book, accounts.treasury, 'AF-USDC'), 249825n * CASH);
    assert.equal(balance(book, accounts.issuer, 'TSLA'), 499825n * CASH);
    assert.equal(balance(book, accounts.allocation, 'AMZN'), 499825n * CASH);
    const view = describeBook(key, book, 4);
    assert.deepEqual(view.network, {
      network: key,
      revision: 4,
      frame: 'regular',
      mintRemaining: 499825000000,
      pools: {
        TSLA: { cash: 250000000000, pass: 500000000000 },
        AMZN: { cash: 250000000000, pass: 500000000000 },
      },
    });
    assert.deepEqual(
      view.wallets.map((w) => [w.key, w.cash, w.pass.TSLA, w.pass.AMZN, w.reserved]),
      [
        [key + ':alice', 100000000, 100000000, 100000000, 0],
        [key + ':bob', 50000000, 50000000, 50000000, 0],
        [key + ':launchTester', 25000000, 25000000, 25000000, 0],
      ],
    );
    assert.ok(view.accounts.every((a) => !a.claimed && a.native === 10000000000));
  }
  assert.equal(balance(initialMarket(), accounts.launchTester, 'AF-USDC'), 250000n * CASH);
});

test('claim is free and once per wallet, TSLA mint charges the actual native or cash price', () => {
  const book = initializeBook('bsc');
  const claimed = runDesk(book, request('claim'));
  assert.deepEqual(claimed.quote, {
    paid: 0,
    paidAsset: 'AF-USDC',
    received: 1000000000,
    receivedAsset: 'AF-USDC',
  });
  assert.throws(() => runDesk(claimed.result.state, request('claim')), /ALREADY_CLAIMED/);
  const minted = runDesk(
    claimed.result.state,
    request('mint', '3', { strategy: 'TSLA', settlement: 'native' }),
  );
  assert.deepEqual(minted.quote, {
    paid: 15000000,
    paidAsset: 'tBNB',
    received: 3000000,
    receivedAsset: 'TSLA',
  });
  const view = describeBook('bsc', minted.result.state, 2);
  assert.equal(view.network.mintRemaining, 499822000000);
  assert.equal(view.accounts[0]!.claimed, true);
  assert.equal(view.wallets[0]!.cash, 1100000000);
  assert.equal(view.wallets[0]!.pass.TSLA, 103000000);
  assert.equal(runDesk(book, request('mint', '3', { strategy: 'TSLA' })).quote.paid, 1500000);
  assert.throws(() => runDesk(book, request('buy', '1', { strategy: 'TSLA' })), /TSLA_MINTING/);
  assert.throws(() => runDesk(book, request('mint', '1')), /MINT_CLOSED/);
});

test('open stock positions allow only profit, closing releases remaining principal and cash', () => {
  const funded = deposit(initializeBook('bsc'));
  const buy = runDesk(funded, request('stockBuy', '100'));
  assert.deepEqual(buy.quote, {
    paid: 100000000,
    paidAsset: 'AF-USDC',
    received: 1000000,
    receivedAsset: 'STOCK-AMZN',
  });
  const sell = runDesk(buy.result.state, request('stockSell', '0.9', { frame: 'rally' }));
  const view = describeBook('bsc', sell.result.state, 3);
  assert.equal(view.accounts[0]!.AMZN.cash, 108000000);
  assert.equal(view.accounts[0]!.AMZN.shares, 100000);
  assert.equal(view.accounts[0]!.AMZN.realizedPnl, 18000000);
  assert.equal(view.wallets[0]!.locked.AMZN, 100000000);
  assert.equal(view.wallets[0]!.withdrawable.AMZN, 8000000);
  assert.throws(() => runDesk(sell.result.state, request('close')), /OPEN_POSITION/);
  const flat = runDesk(sell.result.state, request('stockSell', '0.1')).result.state;
  assert.equal(describeBook('bsc', flat, 4).wallets[0]!.withdrawable.AMZN, 120000000);
  const closed = runDesk(flat, request('close'));
  assert.equal(closed.quote.received, 120000000);
  const end = describeBook('bsc', closed.result.state, 5);
  assert.equal(end.wallets[0]!.cash, 120000000);
  assert.equal(end.wallets[0]!.pass.AMZN, 100000000);
  assert.equal(end.accounts[0]!.AMZN.closed, true);
  assert.deepEqual(end.wallets[0]!.closed, { AMZN: true, TSLA: false });
});

test('every network quotes native PASS swaps in its own currency and updates only the selected pool', () => {
  for (const { key, native } of networks) {
    const book = initializeBook(key);
    const before = structuredClone(book);
    const wallet = { key: key + ':bob', settlement: 'native' } as const;
    const bought = runDesk(book, request('buy', '0.010000001', wallet));
    assert.deepEqual(book, before);
    assert.equal(bought.order.wallet, 'bob');
    assert.equal(bought.order.settlement, 'SOL');
    assert.deepEqual(bought.result, applyOrder(book, bought.order));
    assert.equal(bought.quote.paid, 10_000_001);
    assert.equal(bought.quote.paidAsset, native);
    assert.equal(bought.quote.receivedAsset, 'AMZN');
    const view = describeBook(key, bought.result.state, 1);
    assert.equal(view.network.pools.AMZN.cash, 250_001_000_000);
    assert.equal(view.network.pools.AMZN.pass, 500_000_000_000 - bought.quote.received);
    assert.equal(view.network.pools.TSLA.cash, 250_000_000_000);
    assert.equal(view.wallets[1]!.pass.AMZN, 50_000_000 + bought.quote.received);
    assert.equal(view.accounts[1]!.native, 9_989_999_999);
    const sold = runDesk(bought.result.state, request('sell', '1', wallet));
    assert.equal(sold.quote.receivedAsset, native);
    assert.equal(sold.quote.paidAsset, 'AMZN');
    assert.equal(sold.quote.paid, 1_000_000);
    assert.equal(
      describeBook(key, sold.result.state, 2).accounts[1]!.native,
      9_989_999_999 + sold.quote.received,
    );
  }
});

const grant: ExecutorGrant = {
  executor: 'bob',
  expiresAt: '1800000150',
  maxOrderCashRaw: '30000000',
  maxTotalBuyCashRaw: '50000000',
  maxSlippageBps: 50,
};
test('executor limits, expiry, revocation and realized losses are reflected in new snapshots only', () => {
  const start = deposit(initializeBook('bsc'));
  const delegated = request('stockBuy', '30', { actor: 'bob' });
  assert.throws(() => runDesk(start, delegated), /EXECUTOR_PERMISSION/);
  const configured = runDesk(start, request('configureExecutor', '0', { grant })).result.state;
  const view = describeBook('bsc', configured, 1);
  assert.deepEqual(view.accounts[0]!.AMZN.grant, grant);
  view.accounts[0]!.AMZN.grant!.maxOrderCashRaw = '30000001';
  assert.throws(() => runDesk(configured, { ...delegated, amount: '30.000001' }), /EXECUTOR_LIMIT/);
  assert.throws(() => runDesk(configured, { ...delegated, frame: 'recovery' }), /EXECUTOR_PERMISSION/);
  const bought = runDesk(configured, delegated).result.state;
  assert.throws(() => runDesk(bought, { ...delegated, amount: '20.000001' }), /EXECUTOR_LIMIT/);
  const sold = runDesk(bought, request('stockSell', '0.3', { actor: 'bob', frame: 'drawdown' }));
  assert.deepEqual(sold.quote, {
    paid: 300000,
    paidAsset: 'STOCK-AMZN',
    received: 24000000,
    receivedAsset: 'AF-USDC',
  });
  const after = describeBook('bsc', sold.result.state, 3);
  assert.equal(after.network.frame, 'drawdown');
  assert.equal(after.accounts[0]!.AMZN.totalBuy, 30000000);
  assert.equal(after.accounts[0]!.AMZN.costBasis, 0);
  assert.equal(after.accounts[0]!.AMZN.realizedPnl, -6000000);
  assert.equal(after.accounts[0]!.AMZN.version, 4);
  assert.equal(after.wallets[0]!.withdrawable.AMZN, 94000000);
  assert.throws(() => runDesk(sold.result.state, { ...delegated, frame: 'rally' }), /INVALID_STOCK_FRAME/);
  const revoked = runDesk(sold.result.state, request('revokeExecutor')).result.state;
  assert.equal(describeBook('bsc', revoked, 4).accounts[0]!.AMZN.grant, null);
  assert.throws(() => runDesk(revoked, delegated), /EXECUTOR_PERMISSION/);
});

test('desk rejects foreign keys, invalid precision and operations outside its request schema', () => {
  const book = initializeBook('bsc');
  const before = structuredClone(book);
  const valid = request('buy', '1');
  for (const field of Object.keys(valid)) {
    const incomplete: Record<string, unknown> = { ...valid };
    delete incomplete[field];
    assert.throws(() => runDesk(book, incomplete as unknown as DeskRequest));
  }
  for (const patch of [
    { id: 'not-an-id' },
    { key: 'ethereum-mainnet:alice' },
    { key: 'bsc:unknown' },
    { revision: -1 },
    { revision: 1.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { strategy: 'MSFT' },
    { action: 'deposit' },
    { action: 'withdraw' },
    { action: 'close' },
    { action: 'claim' },
    { action: 'toString' },
    { settlement: 'SOL' },
    { settlement: 'native', amount: '1.0000000000' },
    { amount: 1 },
    { amount: '0' },
    { amount: '1.0000001' },
    { amount: '1e1' },
    { amount: '01' },
    { amount: '-1' },
    { amount: '9'.repeat(120) },
    { actor: null },
    { actor: 'bob' },
    { actor: 'unknown' },
    { frame: 'drawdown' },
    { frame: null },
    { grant },
    { minOutRaw: '0' },
    { network: 'xlayer' },
  ])
    assert.throws(() => runDesk(book, { ...valid, ...patch } as DeskRequest));
  assert.throws(() => initializeBook('invalid' as never));
  assert.throws(() => describeBook('bsc', book, -1));
  assert.deepEqual(book, before);
  book.balances.set(accountOf(accounts.alice, 'AF-USDC'), 2n ** 53n);
  assert.throws(() => describeBook('bsc', book, 0), /INVALID_DESK_AMOUNT/);
});

test('only a valid owner grant can authorize a stock executor', () => {
  const book = initializeBook('bsc');
  const q = request('configureExecutor');
  assert.throws(() => runDesk(book, q));
  assert.throws(() => runDesk(book, { ...q, actor: 'bob', grant }), /EXECUTOR_PERMISSION/);
  for (const patch of [
    { executor: 'alice' },
    { executor: 'oscar' },
    { expiresAt: '1800000000' },
    { expiresAt: 1800000400 },
    { maxSlippageBps: -1 },
    { maxSlippageBps: 501 },
    { maxSlippageBps: 1.5 },
    { maxOrderCashRaw: '0' },
    { maxOrderCashRaw: '9007199254740992' },
    { maxTotalBuyCashRaw: '10.0' },
    { maxTotalBuyCashRaw: '-1' },
    { extra: true },
  ])
    assert.throws(() => runDesk(book, { ...q, grant: { ...grant, ...patch } } as DeskRequest));
});

test('only the portfolio path may move principal, and stock trades cannot choose native settlement', () => {
  const book = deposit(initializeBook('bsc'));
  for (const action of ['deposit', 'withdraw']) {
    assert.throws(() => runDesk(book, { ...request('buy', '1'), action } as DeskRequest), /INVALID_ACTION/);
  }
  assert.throws(
    () => runDesk(book, request('stockBuy', '1', { settlement: 'native' })),
    /INVALID_SETTLEMENT/,
  );
  assert.throws(() => runDesk(book, request('revokeExecutor')), /NO_EXECUTOR/);
  const closed = runDesk(book, request('close')).result.state;
  assert.throws(() => runDesk(closed, request('configureExecutor', '0', { grant })), /VAULT_CLOSED/);
});

test('TSLA trades use the TSLA Vault and do not change the other strategy or the free wallet', () => {
  const book = applyOrder(initializeBook('solana'), {
    wallet: 'bob',
    strategy: 'TSLA',
    action: 'deposit',
    settlement: 'AF-USDC',
    amount: '50',
  }).state;
  const bought = runDesk(
    book,
    request('stockBuy', '40', { key: 'solana:bob', strategy: 'TSLA', actor: 'bob' }),
  );
  assert.deepEqual(bought.quote, {
    paid: 40_000_000,
    paidAsset: 'AF-USDC',
    received: 200_000,
    receivedAsset: 'STOCK-TSLA',
  });
  const view = describeBook('solana', bought.result.state, 2);
  assert.equal(view.accounts[1]!.TSLA.costBasis, 40_000_000);
  assert.equal(view.accounts[1]!.TSLA.cash, 10_000_000);
  assert.equal(view.accounts[1]!.AMZN.shares, 0);
  assert.equal(view.wallets[1]!.cash, 0);
  assert.equal(view.wallets[1]!.withdrawable.TSLA, 0);
  assert.equal(view.wallets[1]!.pass.AMZN, 50_000_000);
});
