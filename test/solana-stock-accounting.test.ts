import assert from 'node:assert/strict';
import test from 'node:test';
import { accounts } from '../packages/solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  initialMarket,
  stockReserve,
  vaultOwner,
  vaultState,
  type Market,
  type Order,
  type Strategy,
} from '../packages/solana/src/market.ts';

const owner = accounts.alice;
const stock = { TSLA: 'STOCK-TSLA', AMZN: 'STOCK-AMZN' } as const;

function trade(
  state: Market,
  strategy: Strategy,
  action: Order['action'],
  amount: string,
  options: Partial<Pick<Order, 'wallet' | 'actor' | 'frame' | 'grant'>> = {},
) {
  return applyOrder(state, { wallet: 'alice', strategy, action, settlement: 'AF-USDC', amount, ...options });
}

function funded(...strategies: Strategy[]) {
  let state = trade(initialMarket(), 'AMZN', 'claim', '0').state;
  for (const strategy of strategies) {
    state =
      strategy === 'TSLA'
        ? trade(state, strategy, 'mint', '200').state
        : trade(state, strategy, 'buy', '110').state;
    state = trade(state, strategy, 'deposit', '200').state;
  }
  return state;
}

function holdings(state: Market, strategy: Strategy) {
  const vault = vaultOwner(owner, strategy);
  return {
    cash: balance(state, vault, 'AF-USDC'),
    pass: balance(state, vault, strategy),
    shares: balance(state, vault, stock[strategy]),
  };
}

function reserve(state: Market, strategy: Strategy) {
  const address = stockReserve(strategy);
  return { cash: balance(state, address, 'AF-USDC'), shares: balance(state, address, stock[strategy]) };
}

function rejected(state: Market, attempt: () => unknown, reason: RegExp) {
  const before = structuredClone(state);
  assert.throws(attempt, reason);
  assert.deepEqual(state, before);
}

test('two funded strategies route shares and cash to their own vault and reserve', () => {
  const fundedBoth = funded('AMZN', 'TSLA');
  const amznReserve = reserve(fundedBoth, 'AMZN');
  const tslaReserve = reserve(fundedBoth, 'TSLA');
  const amzn = trade(fundedBoth, 'AMZN', 'stockBuy', '150');
  const tsla = trade(amzn.state, 'TSLA', 'stockBuy', '100');
  assert.equal(amzn.outputAsset, 'STOCK-AMZN');
  assert.equal(tsla.outputAsset, 'STOCK-TSLA');
  assert.deepEqual(holdings(tsla.state, 'AMZN'), {
    cash: 50_000_000n,
    pass: 200_000_000n,
    shares: 1_500_000n,
  });
  assert.deepEqual(holdings(tsla.state, 'TSLA'), {
    cash: 100_000_000n,
    pass: 200_000_000n,
    shares: 500_000n,
  });
  assert.deepEqual(reserve(tsla.state, 'AMZN'), {
    cash: amznReserve.cash + 150_000_000n,
    shares: amznReserve.shares - 1_500_000n,
  });
  assert.deepEqual(reserve(tsla.state, 'TSLA'), {
    cash: tslaReserve.cash + 100_000_000n,
    shares: tslaReserve.shares - 500_000n,
  });
  assert.equal(balance(tsla.state, vaultOwner(owner, 'AMZN'), 'STOCK-TSLA'), 0n);
  assert.equal(balance(tsla.state, vaultOwner(owner, 'TSLA'), 'STOCK-AMZN'), 0n);

  rejected(tsla.state, () => trade(tsla.state, 'TSLA', 'stockSell', '0.500001'), /INSUFFICIENT_STOCK-TSLA/);
  const sold = trade(tsla.state, 'AMZN', 'stockSell', '1.5', { frame: 'rally' }).state;
  assert.deepEqual(holdings(sold, 'AMZN'), { cash: 230_000_000n, pass: 200_000_000n, shares: 0n });
  assert.deepEqual(reserve(sold, 'AMZN'), {
    cash: amznReserve.cash - 30_000_000n,
    shares: amznReserve.shares,
  });
  assert.equal(vaultState(sold, owner, 'AMZN').realizedPnl, 30_000_000n);
  assert.deepEqual(holdings(sold, 'TSLA'), holdings(tsla.state, 'TSLA'));
  assert.deepEqual(reserve(sold, 'TSLA'), reserve(tsla.state, 'TSLA'));
  assert.deepEqual(vaultState(sold, owner, 'TSLA'), vaultState(tsla.state, owner, 'TSLA'));
});

test('two entry prices pool every micro-unit of cost and the final sale absorbs the rounding remainder', () => {
  const first = trade(funded('AMZN'), 'AMZN', 'stockBuy', '100.000001');
  const second = trade(first.state, 'AMZN', 'stockBuy', '60.000002', { frame: 'rally' });
  assert.equal(first.outputRaw, '1000000');
  assert.equal(second.outputRaw, '500000');
  assert.equal(vaultState(second.state, owner, 'AMZN').costBasis, 160_000_003n);

  // Three equal exits allocate costs of 53,333,334, 53,333,334 and 53,333,335 micro AF-USDC.
  const exits = [
    { frame: 'rally', shares: 1_000_000n, cash: 99_999_997n, cost: 106_666_669n, pnl: 6_666_666n },
    { frame: 'drawdown', shares: 500_000n, cash: 139_999_997n, cost: 53_333_335n, pnl: -6_666_668n },
    { frame: 'recovery', shares: 0n, cash: 189_999_997n, cost: 0n, pnl: -10_000_003n },
  ] as const;
  let state = second.state;
  for (const { frame, shares, cash, cost, pnl } of exits) {
    state = trade(state, 'AMZN', 'stockSell', '0.5', { frame }).state;
    assert.deepEqual(holdings(state, 'AMZN'), { cash, pass: 200_000_000n, shares });
    assert.equal(vaultState(state, owner, 'AMZN').costBasis, cost);
    assert.equal(vaultState(state, owner, 'AMZN').realizedPnl, pnl);
  }
});

test('the last micro-share retains its exact cost when the proportional cost product exceeds u64', () => {
  const wallet = { wallet: 'launchTester' } as const;
  const vault = vaultOwner(accounts.launchTester, 'AMZN');
  const acquiredPass = trade(initialMarket(), 'AMZN', 'buy', '90000', wallet).state;
  const deposited = trade(acquiredPass, 'AMZN', 'deposit', '120000', wallet).state;
  const bought = trade(deposited, 'AMZN', 'stockBuy', '100000.000001', wallet);
  assert.equal(bought.outputRaw, '1000000000');

  // The exact allocated cost ends in .999999999 before flooring. Binary64 rounds up.
  const partial = trade(bought.state, 'AMZN', 'stockSell', '999.999999', wallet);
  assert.equal(partial.outputRaw, '99999999900');
  assert.equal(balance(partial.state, vault, 'STOCK-AMZN'), 1n);
  assert.equal(vaultState(partial.state, accounts.launchTester, 'AMZN').costBasis, 101n);
  assert.equal(vaultState(partial.state, accounts.launchTester, 'AMZN').realizedPnl, 0n);

  const last = trade(partial.state, 'AMZN', 'stockSell', '0.000001', { ...wallet, frame: 'rally' });
  assert.equal(last.outputRaw, '120');
  assert.equal(balance(last.state, vault, 'STOCK-AMZN'), 0n);
  assert.equal(vaultState(last.state, accounts.launchTester, 'AMZN').costBasis, 0n);
  assert.equal(vaultState(last.state, accounts.launchTester, 'AMZN').realizedPnl, 19n);
});

test('only excess cash can leave an open position, and a flat mixed withdrawal unlocks PASS for principal', () => {
  const start = funded('AMZN');
  const walletCash = balance(start, owner, 'AF-USDC');
  const walletPass = balance(start, owner, 'AMZN');
  const bought = trade(start, 'AMZN', 'stockBuy', '100').state;
  const partial = trade(bought, 'AMZN', 'stockSell', '0.9', { frame: 'rally' }).state;
  assert.equal(vaultState(partial, owner, 'AMZN').realizedPnl, 18_000_000n);
  assert.deepEqual(holdings(partial, 'AMZN'), { cash: 208_000_000n, pass: 200_000_000n, shares: 100_000n });
  rejected(partial, () => trade(partial, 'AMZN', 'withdraw', '8.000001'), /OPEN_POSITION/);
  const first = trade(partial, 'AMZN', 'withdraw', '3').state;
  const drawn = trade(first, 'AMZN', 'withdraw', '5').state;
  assert.equal(balance(drawn, owner, 'AF-USDC'), walletCash + 8_000_000n);
  assert.equal(balance(drawn, owner, 'AMZN'), walletPass);
  assert.deepEqual(holdings(drawn, 'AMZN'), { cash: 200_000_000n, pass: 200_000_000n, shares: 100_000n });
  rejected(drawn, () => trade(drawn, 'AMZN', 'withdraw', '0.000001'), /OPEN_POSITION/);
  const flat = trade(drawn, 'AMZN', 'stockSell', '0.1').state;
  assert.equal(vaultState(flat, owner, 'AMZN').realizedPnl, 20_000_000n);
  const mixed = trade(flat, 'AMZN', 'withdraw', '17').state;
  assert.deepEqual(holdings(mixed, 'AMZN'), { cash: 195_000_000n, pass: 195_000_000n, shares: 0n });
  assert.equal(balance(mixed, owner, 'AF-USDC'), walletCash + 25_000_000n);
  assert.equal(balance(mixed, owner, 'AMZN'), walletPass + 5_000_000n);
});

test('loss settlement returns all remaining PASS even when final cash is below the locked amount', () => {
  const start = funded('TSLA');
  const walletCash = balance(start, owner, 'AF-USDC');
  const walletPass = balance(start, owner, 'TSLA');
  const bought = trade(start, 'TSLA', 'stockBuy', '200').state;
  const partial = trade(bought, 'TSLA', 'stockSell', '0.4', { frame: 'drawdown' }).state;
  rejected(partial, () => trade(partial, 'TSLA', 'close', '0'), /OPEN_POSITION/);
  const flat = trade(partial, 'TSLA', 'stockSell', '0.6').state;
  assert.equal(vaultState(flat, owner, 'TSLA').realizedPnl, -40_000_000n);
  const drawn = trade(flat, 'TSLA', 'withdraw', '150.123456').state;
  assert.deepEqual(holdings(drawn, 'TSLA'), { cash: 9_876_544n, pass: 49_876_544n, shares: 0n });
  const close = trade(drawn, 'TSLA', 'close', '0');
  assert.equal(close.outputRaw, '9876544');
  assert.deepEqual(holdings(close.state, 'TSLA'), { cash: 0n, pass: 0n, shares: 0n });
  assert.equal(balance(close.state, owner, 'AF-USDC'), walletCash + 160_000_000n);
  assert.equal(balance(close.state, owner, 'TSLA'), walletPass + 200_000_000n);
  assert.equal(vaultState(close.state, owner, 'TSLA').closed, true);
  rejected(close.state, () => trade(close.state, 'TSLA', 'close', '0'), /VAULT_CLOSED/);
});

test('delegate order and cumulative limits are inclusive, strategy-scoped, and sales do not refill the buy budget', () => {
  const start = funded('AMZN', 'TSLA');
  const delegated = { actor: 'bob' } as const;
  const configured = trade(start, 'AMZN', 'configureExecutor', '0', {
    grant: {
      executor: 'bob',
      expiresAt: '1800003600',
      maxOrderCashRaw: '40000000',
      maxTotalBuyCashRaw: '70000000',
      maxSlippageBps: 100,
    },
  }).state;
  rejected(configured, () => trade(configured, 'TSLA', 'stockBuy', '40', delegated), /EXECUTOR_PERMISSION/);
  rejected(configured, () => trade(configured, 'AMZN', 'stockBuy', '40.000001', delegated), /EXECUTOR_LIMIT/);
  const bought = trade(configured, 'AMZN', 'stockBuy', '40', delegated).state;
  const firstSale = trade(bought, 'AMZN', 'stockSell', '0.2', delegated).state;
  assert.equal(vaultState(firstSale, owner, 'AMZN').totalBuy, 40_000_000n);
  rejected(firstSale, () => trade(firstSale, 'AMZN', 'stockBuy', '30.000001', delegated), /EXECUTOR_LIMIT/);
  const atLimit = trade(firstSale, 'AMZN', 'stockBuy', '30', delegated).state;
  assert.equal(vaultState(atLimit, owner, 'AMZN').totalBuy, 70_000_000n);
  rejected(atLimit, () => trade(atLimit, 'AMZN', 'stockSell', '0.400001', delegated), /EXECUTOR_LIMIT/);
  const sold = trade(atLimit, 'AMZN', 'stockSell', '0.4', delegated).state;
  assert.deepEqual(holdings(sold, 'AMZN'), { cash: 190_000_000n, pass: 200_000_000n, shares: 100_000n });
  assert.deepEqual(holdings(sold, 'TSLA'), holdings(start, 'TSLA'));
  assert.equal(vaultState(sold, owner, 'AMZN').totalBuy, 70_000_000n);
  rejected(sold, () => trade(sold, 'AMZN', 'stockBuy', '0.0001', delegated), /EXECUTOR_LIMIT/);
});
