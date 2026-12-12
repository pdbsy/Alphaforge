import { accountOf } from '../packages/solana/src/accounts.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accounts,
  address,
  transferInstruction,
  u64,
  TOKEN_PROGRAM,
  SYSTEM_PROGRAM,
} from '../packages/solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  initialMarket,
  vaultOwner,
  vaultState,
  stockAsset,
  stockReserve,
  serializeVaults,
  restoreVaults,
  upgradeMarket,
  type Market,
  type Strategy,
  type Order,
} from '../packages/solana/src/market.ts';

const alice = accounts.alice;
const bob = accounts.bob;
const buy: Order = { wallet: 'alice', strategy: 'AMZN', action: 'buy', settlement: 'SOL', amount: '1' };
const claim: Order = { ...buy, action: 'claim' };

test('System and SPL TransferChecked use canonical accounts, u64 little-endian data and account privileges', () => {
  const native = transferInstruction('SOL', alice, bob, 1_000_000_000n);
  assert.equal(native.programId, SYSTEM_PROGRAM);
  assert.equal(native.dataHex, '0200000000ca9a3b00000000');
  assert.deepEqual(
    native.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable]),
    [
      [alice, true, true],
      [bob, false, true],
    ],
  );
  const token = transferInstruction('AF-USDC', alice, bob, 1_000_000n);
  assert.equal(token.programId, TOKEN_PROGRAM);
  assert.equal(token.dataHex, '0c40420f000000000006');
  assert.deepEqual(
    token.keys.map((k) => [k.isSigner, k.isWritable]),
    [
      [false, true],
      [false, false],
      [false, true],
      [true, false],
    ],
  );
  assert.equal(token.keys[3]?.pubkey, alice);
  assert.notEqual(token.keys[0]?.pubkey, alice);
  for (const key of [SYSTEM_PROGRAM, TOKEN_PROGRAM, ...token.keys.map((k) => k.pubkey)])
    assert.equal(address(key), key);
  for (const key of ['0x' + 'a'.repeat(40), '1'.repeat(31), '1'.repeat(33), '0'.repeat(32)])
    assert.throws(() => address(key));
  assert.equal(u64((1n << 64n) - 1n), (1n << 64n) - 1n);
  for (const n of [-1n, 1n << 64n]) assert.throws(() => u64(n));
});

test('one simulated SOL buy delivers AMZN PASS, the reverse leg returns lamports, and value stays in separate reserves', () => {
  const start = initialMarket();
  const purchase = applyOrder(start, buy);
  assert.equal(balance(purchase.state, alice, 'SOL'), 9_000_000_000n);
  assert.equal(balance(purchase.state, alice, 'AMZN'), 199_320_510n);
  assert.equal(balance(purchase.state, bob, 'AMZN'), 0n);
  assert.equal(purchase.instructions.length, 1);
  const [ix] = purchase.instructions;
  assert.equal(ix!.programId, '8iPLRBJ3A4XT1MZ14zVjRMDxA9m6RHmtM2ot6AkjH9VY');
  assert.deepEqual(
    ix!.keys.filter((key) => key.isSigner).map((key) => key.pubkey),
    [alice],
  );
  const sale = applyOrder(purchase.state, { ...buy, action: 'sell', amount: '100' });
  assert.ok(balance(sale.state, alice, 'SOL') > 9_000_000_000n);
  assert.equal(balance(sale.state, alice, 'AMZN'), 99_320_510n);
  assert.equal(balance(sale.state, alice, 'AF-USDC'), 0n);
  assert.equal(balance(start, alice, 'SOL'), 10_000_000_000n);
});

test('credit claim, TSLA issuance, and Vault cash preserve one PASS per unit of principal and wallet isolation', () => {
  const credited = applyOrder(initialMarket(), claim).state;
  assert.equal(balance(credited, alice, 'AF-USDC'), 1_000_000_000n);
  assert.throws(() => applyOrder(credited, claim), /ALREADY_CLAIMED/);
  const minted = applyOrder(credited, {
    ...buy,
    action: 'mint',
    strategy: 'TSLA',
    settlement: 'AF-USDC',
    amount: '20',
  }).state;
  assert.equal(balance(minted, alice, 'TSLA'), 20_000_000n);
  assert.equal(balance(minted, alice, 'AF-USDC'), 990_000_000n);
  assert.throws(() => applyOrder(minted, { ...buy, strategy: 'TSLA' }), /MINTING/);
  const deposit = { ...buy, action: 'deposit', strategy: 'TSLA', amount: '12' } as const;
  const locked = applyOrder(minted, deposit).state;
  assert.equal(balance(locked, vaultOwner(alice, 'TSLA'), 'TSLA'), 12_000_000n);
  assert.equal(balance(locked, alice, 'TSLA'), 8_000_000n);
  assert.throws(() => applyOrder(locked, { ...deposit, action: 'withdraw', wallet: 'bob' }), /INSUFFICIENT/);
  const exited = applyOrder(locked, { ...deposit, action: 'withdraw' }).state;
  assert.equal(balance(exited, alice, 'TSLA'), 20_000_000n);
  assert.equal(balance(exited, alice, 'AF-USDC'), 990_000_000n);
});

test('precision, slippage and insufficient second legs reject the whole order', () => {
  const state = applyOrder(initialMarket(), claim).state;
  assert.throws(() => applyOrder(state, { ...buy, amount: '1.0000000001' }), /PRECISION/);
  assert.throws(() => applyOrder(state, { ...buy, minOutRaw: '199320511' }), /SLIPPAGE/);
  assert.throws(() => applyOrder(state, { ...buy, action: 'deposit', amount: '1' }), /INSUFFICIENT/);
  assert.equal(balance(state, alice, 'AF-USDC'), 1_000_000_000n);
  assert.equal(balance(state, vaultOwner(alice, 'AMZN'), 'AF-USDC'), 0n);
  assert.throws(
    () =>
      applyOrder(state, {
        ...buy,
        action: 'mint',
        strategy: 'TSLA',
        settlement: 'AF-USDC',
        amount: '0.000001',
      }),
    /MINT_PRECISION/,
  );
  assert.throws(() => applyOrder(state, { ...buy, amount: '18446744074' }), /U64/);
});

test('cash and PASS lock together through the native Vault with an owner-scoped holding authority', () => {
  let s = applyOrder(initialMarket(), claim).state;
  s = applyOrder(s, buy).state;
  const deposit = applyOrder(s, { ...buy, action: 'deposit', amount: '1' });
  assert.equal(deposit.instructions.length, 1);
  const ix = deposit.instructions[0]!;
  assert.notEqual(ix.programId, TOKEN_PROGRAM);
  assert.equal(ix.keys[0]?.pubkey, alice);
  assert.equal(ix.keys[0]?.isSigner, true);
  assert.equal(ix.keys[1]?.pubkey, '6uhYHBCAS4gobZV2VJqwHNkH9CSgg4ByrUhmN8zV7JEH');
  assert.equal(ix.keys[1]?.isSigner, false);
  assert.equal(ix.dataHex, '0040420f0000000000');
});

test('browser checkpoints preserve supplies, claims and paired Vault collateral across round trips', async () => {
  const { restore } = await import('../tools/solana/market-fixture.ts');
  const state = applyOrder(initialMarket(), claim).state;
  const balances = [...state.balances].map(([key, value]) => [key, value.toString()]);
  const check = (items: unknown, claimed: unknown) =>
    restore(items, claimed, serializeVaults(state), state.frame);
  assert.deepEqual(check(balances, [alice]), state);
  assert.throws(() => restore(balances, [alice], [], ['regular']), /INVALID_CHECKPOINT/);
  const old = new Map(state.balances);
  for (const strategy of ['TSLA', 'AMZN'] as const) {
    old.delete(accountOf(stockReserve(strategy), 'AF-USDC'));
    old.delete(accountOf(stockReserve(strategy), stockAsset(strategy)));
  }
  const legacyBalances = [...old].map(([key, amount]) => [key, amount.toString()]);
  assert.deepEqual(restore(legacyBalances, [alice]), state);
  assert.deepEqual(upgradeMarket({ balances: old, claimed: state.claimed }), state);
  assert.throws(() => restore(balances, [alice]), /INVALID_CHECKPOINT|INVALID_SUPPLY/);
  assert.throws(() => check(balances, []), /INVALID_CLAIMS/);
  assert.throws(() => check(balances, [alice, alice]), /INVALID_CHECKPOINT/);
  assert.throws(() => check([...balances, balances[0]], [alice]), /INVALID_CHECKPOINT/);
  assert.throws(() => check(balances.slice(1), [alice]), /INVALID_SUPPLY/);
  const walletCash = accountOf(alice, 'AF-USDC');
  const vaultCash = accountOf(vaultOwner(alice, 'AMZN'), 'AF-USDC');
  const unpaired = balances.map(([key, value]) => [
    key,
    key === walletCash ? (BigInt(value!) - 1n).toString() : value,
  ]);
  assert.throws(() => check([...unpaired, [vaultCash, '1']], [alice]), /INVALID_VAULT/);
  const position = applyOrder(fundedVault('AMZN'), { ...buy, action: 'stockBuy', amount: '20' }).state;
  const positionBalances = [...position.balances].map(([key, value]) => [key, value.toString()]);
  const recorded = serializeVaults(position);
  assert.deepEqual(restore(positionBalances, [alice], recorded, position.frame), position);
  const missingCost = recorded.map(([key, value]) => [key, { ...value, costBasis: '0' }]);
  assert.throws(() => restore(positionBalances, [alice], missingCost, position.frame), /INVALID_VAULT/);
});

function fundedVault(strategy: Strategy) {
  let state = applyOrder(initialMarket(), claim).state;
  state = applyOrder(
    state,
    strategy === 'AMZN'
      ? { ...buy, amount: '2' }
      : { ...buy, strategy, action: 'mint', settlement: 'AF-USDC', amount: '250' },
  ).state;
  return applyOrder(state, { ...buy, strategy, action: 'deposit', amount: '200' }).state;
}
function execute(
  state: Market,
  strategy: Strategy,
  action: Order['action'],
  amount: string,
  extra: Partial<Order> = {},
) {
  return applyOrder(state, { ...buy, strategy, action, amount, settlement: 'AF-USDC', ...extra });
}

for (const strategy of ['TSLA', 'AMZN'] as const) {
  test(strategy + ' stock settlement isolates PASS, stock, cost basis and realized profit', () => {
    const base = fundedVault(strategy),
      vault = vaultOwner(alice, strategy);
    const entry = execute(base, strategy, 'stockBuy', '200');
    const shares = strategy === 'TSLA' ? '1' : '2';
    assert.equal(entry.outputRaw, (BigInt(shares) * 1_000_000n).toString());
    assert.equal(entry.outputAsset, stockAsset(strategy));
    assert.equal(balance(entry.state, vault, strategy), 200_000_000n);
    assert.equal(balance(entry.state, vault, 'AF-USDC'), 0n);
    assert.equal(vaultState(entry.state, alice, strategy).costBasis, 200_000_000n);
    assert.equal(balance(entry.state, vaultOwner(bob, strategy), stockAsset(strategy)), 0n);
    const sale = execute(entry.state, strategy, 'stockSell', shares, { frame: 'rally' }).state;
    assert.equal(vaultState(sale, alice, strategy).realizedPnl, 40_000_000n);
    assert.equal(vaultState(sale, alice, strategy).costBasis, 0n);
    assert.equal(balance(sale, vault, 'AF-USDC'), 240_000_000n);
    const drawProfit = execute(sale, strategy, 'withdraw', '40').state;
    assert.equal(balance(drawProfit, vault, strategy), 200_000_000n);
    const close = execute(drawProfit, strategy, 'close', '0');
    assert.equal(close.outputRaw, '200000000');
    assert.equal(balance(close.state, vault, strategy), 0n);
    assert.equal(vaultState(close.state, alice, strategy).closed, true);
    assert.throws(() => execute(close.state, strategy, 'deposit', '1'), /VAULT_CLOSED/);
    assert.deepEqual(restoreVaults(serializeVaults(close.state)), close.state.vaults);
  });
}
test('partial sales prorate cost, open positions restrict principal withdrawals and flat losses release collateral on close', () => {
  const s = 'AMZN',
    vault = vaultOwner(alice, s),
    initial = fundedVault(s);
  const bought = execute(initial, s, 'stockBuy', '100').state;
  assert.throws(() => execute(bought, s, 'withdraw', '1'), /OPEN_POSITION/);
  assert.throws(() => execute(bought, s, 'close', '0'), /OPEN_POSITION/);
  const partial = execute(bought, s, 'stockSell', '0.4', { frame: 'drawdown' }).state;
  assert.equal(vaultState(partial, alice, s).costBasis, 60_000_000n);
  assert.equal(vaultState(partial, alice, s).realizedPnl, -8_000_000n);
  assert.throws(() => execute(partial, s, 'stockBuy', '1', { frame: 'regular' }), /INVALID_STOCK_FRAME/);
  const flat = execute(partial, s, 'stockSell', '0.6').state;
  assert.equal(vaultState(flat, alice, s).realizedPnl, -20_000_000n);
  assert.equal(balance(flat, vault, s), 200_000_000n);
  const emptied = execute(flat, s, 'withdraw', '180').state;
  assert.equal(balance(emptied, vault, s), 20_000_000n);
  const closed = execute(emptied, s, 'close', '0');
  assert.equal(closed.outputRaw, '0');
  assert.equal(balance(closed.state, vault, s), 0n);
});
test('delegate authorization checks identity, version, deadline, order and cumulative spend, and owner revoke', () => {
  const s = 'AMZN',
    base = fundedVault(s);
  const grant = {
    executor: 'bob',
    expiresAt: '1800000060',
    maxOrderCashRaw: '50000000',
    maxTotalBuyCashRaw: '70000000',
    maxSlippageBps: 100,
  } as const;
  const configured = execute(base, s, 'configureExecutor', '0', { grant }).state;
  const delegated = { actor: 'bob', expectedVersion: '2' } as const;
  const signedBy = execute(configured, s, 'stockBuy', '40', delegated);
  const ix = signedBy.instructions[0]!;
  assert.deepEqual(
    ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey),
    [bob],
  );
  assert.equal(ix.keys.length, 17);
  assert.equal(ix.dataHex.slice(0, 2), '02');
  assert.equal(vaultState(signedBy.state, alice, s).totalBuy, 40_000_000n);
  assert.throws(() => execute(signedBy.state, s, 'stockBuy', '1', delegated), /STALE_VAULT_VERSION/);
  assert.throws(() => execute(configured, s, 'stockBuy', '51', delegated), /EXECUTOR_LIMIT/);
  assert.throws(() => execute(signedBy.state, s, 'stockBuy', '31', { actor: 'bob' }), /EXECUTOR_LIMIT/);
  assert.throws(
    () => execute(configured, s, 'stockBuy', '40', { ...delegated, minOutRaw: '390000' }),
    /RISK_MINIMUM/,
  );
  assert.throws(
    () => execute(configured, s, 'stockBuy', '40', { ...delegated, minOutRaw: '400001' }),
    /SLIPPAGE/,
  );
  assert.throws(
    () => execute(configured, s, 'stockBuy', '40', { ...delegated, frame: 'rally' }),
    /EXECUTOR_PERMISSION/,
  );
  assert.throws(
    () => execute(configured, s, 'stockBuy', '40', { ...delegated, deadline: '1799999999' }),
    /EXPIRED_ORDER/,
  );
  assert.throws(() => execute(configured, s, 'withdraw', '1', { actor: 'bob' }), /EXECUTOR_PERMISSION/);
  const revoked = execute(signedBy.state, s, 'revokeExecutor', '0').state;
  assert.throws(() => execute(revoked, s, 'stockSell', '0.1', { actor: 'bob' }), /EXECUTOR_PERMISSION/);
  assert.equal(vaultState(revoked, alice, s).grant, null);
  assert.deepEqual(restoreVaults(serializeVaults(revoked)), revoked.vaults);
});
