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
import { applyOrder, balance, initialMarket, vaultOwner, type Order } from '../packages/solana/src/market.ts';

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
  assert.deepEqual(restore(balances, [alice]), state);
  assert.throws(() => restore(balances, []), /INVALID_CLAIMS/);
  assert.throws(() => restore(balances, [alice, alice]), /INVALID_CHECKPOINT/);
  assert.throws(() => restore([...balances, balances[0]], [alice]), /INVALID_CHECKPOINT/);
  assert.throws(() => restore(balances.slice(1), [alice]), /INVALID_SUPPLY/);
  const walletCash = accountOf(alice, 'AF-USDC');
  const vaultCash = accountOf(vaultOwner(alice, 'AMZN'), 'AF-USDC');
  const unpaired = balances.map(([key, value]) => [
    key,
    key === walletCash ? (BigInt(value!) - 1n).toString() : value,
  ]);
  assert.throws(() => restore([...unpaired, [vaultCash, '1']], [alice]), /INVALID_VAULT/);
});
