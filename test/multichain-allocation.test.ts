import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress } from 'ethers';
import { accounts } from '../packages/solana/src/accounts.ts';
import {
  allocate,
  networks,
  wallets,
  type RequestPlan,
  type WalletView,
} from '../packages/multichain/src/portfolio.ts';

function balances(): WalletView[] {
  return wallets.map((wallet) => ({
    ...wallet,
    cash: wallet.initialRaw,
    pass: { TSLA: wallet.initialRaw, AMZN: wallet.initialRaw },
    reserved: 0,
    locked: { TSLA: 0, AMZN: 0 },
    withdrawable: { TSLA: 0, AMZN: 0 },
  }));
}

function preview(amount: string, keys = ['bsc:alice', 'bsc:bob']): RequestPlan {
  return { id: '', amount, keys, side: 'deposit', strategy: 'TSLA' };
}

test('each network has three unique sources and owners keep their public fixture address', () => {
  assert.deepEqual(
    networks.map((n) => [n.key, n.chainId, n.native]),
    [
      ['bsc', 97, 'tBNB'],
      ['xlayer', 1952, 'OKB'],
      ['solana', null, 'SOL'],
      ['ethereum', 11155111, 'ETH'],
      ['hyperevm', 998, 'HYPE'],
      ['robinhood', 46630, 'ETH'],
    ],
  );
  assert.equal(wallets.length, 18);
  assert.equal(new Set(wallets.map((w) => w.network + ':' + w.address)).size, 18);
  for (const network of networks) {
    const group = wallets.filter((w) => w.network === network.key);
    assert.deepEqual(
      group.map((w) => [w.owner, w.name, w.initialRaw]),
      [
        ['alice', '钱包 A', 100_000_000],
        ['bob', '钱包 B', 50_000_000],
        ['launchTester', '钱包 C', 25_000_000],
      ],
    );
    for (const w of group) {
      assert.equal(w.key, w.network + ':' + w.owner);
      if (w.network === 'solana') assert.equal(w.address, accounts[w.owner]);
      else {
        assert.equal(getAddress(w.address), w.address);
        assert.equal(
          w.address,
          wallets.find((other) => other.network === 'bsc' && other.owner === w.owner)!.address,
        );
      }
    }
  }
});

test('a single preview uses the largest selected balances first and funds the exact final millionth', () => {
  const rows = balances();
  assert.deepEqual(allocate(rows, preview('120')), [
    { key: 'bsc:alice', raw: 100_000_000 },
    { key: 'bsc:bob', raw: 20_000_000 },
  ]);
  assert.deepEqual(allocate(rows.toReversed(), preview('100.000001', ['solana:alice', 'bsc:alice'])), [
    { key: 'bsc:alice', raw: 100_000_000 },
    { key: 'solana:alice', raw: 1 },
  ]);
  assert.throws(() => allocate(rows, preview('150.000001')), { message: 'INSUFFICIENT' });
});

test('deposits and withdrawals use only net capacity for the requested strategy', () => {
  const rows = balances();
  const a = rows[0]!;
  a.reserved = 40_000_000;
  a.cash = 30_000_000;
  a.pass = { TSLA: 60_000_000, AMZN: 70_000_000 };
  a.locked.AMZN = 30_000_000;
  a.withdrawable.AMZN = 12_000_000;
  const q = { ...preview('30', [a.key]), strategy: 'AMZN' as const };
  assert.deepEqual(allocate(rows, q), [{ key: a.key, raw: 30_000_000 }]);
  assert.throws(() => allocate(rows, { ...q, amount: '30.000001' }), { message: 'INSUFFICIENT' });
  const draw = { ...q, side: 'withdraw' as const, amount: '12' };
  assert.deepEqual(allocate(rows, draw), [{ key: a.key, raw: 12_000_000 }]);
  assert.throws(() => allocate(rows, { ...draw, amount: '12.000001' }), { message: 'INSUFFICIENT' });
  assert.throws(() => allocate(rows, { ...draw, strategy: 'TSLA' }), { message: 'INSUFFICIENT' });
});

test('an invalid selection, intent or amount rejects the entire plan even if the first wallet suffices', () => {
  const rows = balances();
  const valid = preview('1');
  for (const keys of [[], ['bsc:alice', 'bsc:alice'], ['bsc:alice', 'unknown'], ['__proto__']])
    assert.throws(() => allocate(rows, { ...valid, keys }));
  assert.throws(() => allocate(rows.slice(0, 1), valid));
  for (const amount of [
    '0',
    '0.000000',
    '00.1',
    '1.',
    '.1',
    '-1',
    '+1',
    '1e1',
    '1.0000000',
    '1\n',
    ' 1',
    '9'.repeat(500),
    1,
    null,
    ['1'],
  ])
    assert.throws(() => allocate(rows, { ...valid, amount } as RequestPlan));
  for (const patch of [{ side: 'buy' }, { strategy: 'constructor' }, { id: 123 }, { keys: 'bsc:alice' }])
    assert.throws(() => allocate(rows, { ...valid, ...patch } as RequestPlan));
});

test('a malformed balance cannot be masked by a lower limit or an earlier funded wallet', () => {
  for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
    const rows = balances();
    const valid = preview('1');
    const b = rows[1]!;
    const invalid = value as number;
    for (const patch of [
      { cash: invalid },
      { pass: { ...b.pass, TSLA: invalid } },
      { withdrawable: { ...b.withdrawable, TSLA: invalid } },
    ]) {
      rows[1] = { ...b, ...patch };
      assert.throws(() => allocate(rows, valid), { message: 'INVALID_BALANCE' });
    }
  }
});

test('a preview leaves its inputs intact, ignores stale expectations and never pools different networks implicitly', () => {
  const rows = balances();
  const request = {
    ...preview('0.000001', ['ethereum:alice', 'xlayer:alice']),
    id: '任意预览 ID',
    expected: [{ key: 'bsc:alice', raw: 90_000_000 }],
  };
  const before = structuredClone({ rows, request });
  assert.deepEqual(allocate(rows, request), [{ key: 'xlayer:alice', raw: 1 }]);
  assert.throws(() => allocate(rows, { ...request, amount: '200.000001' }), { message: 'INSUFFICIENT' });
  assert.deepEqual({ rows, request }, before);
});

test('a second key cannot relabel an existing wallet or create another funding source', () => {
  const rows = balances();
  const a = rows[0]!;
  const b = rows[1]!;
  const q = preview('120');
  for (const patch of [
    { key: 'alternate' },
    { owner: a.owner },
    { network: 'solana' as const },
    { address: a.address },
  ]) {
    const other = { ...b, ...patch };
    assert.throws(() => allocate([a, other], { ...q, keys: [a.key, other.key] }), {
      message: 'INVALID_WALLET',
    });
  }
  assert.throws(() => allocate([a, a], preview('1', [a.key])), { message: 'INVALID_WALLET' });
});

test('amount precision is checked before funding, even above the full portfolio balance', () => {
  const rows = balances();
  const keys = rows.map((row) => row.key);
  const all = allocate(rows, preview('1050', keys));
  assert.equal(all.length, 18);
  assert.equal(
    all.reduce((sum, leg) => sum + leg.raw, 0),
    1_050_000_000,
  );
  assert.throws(() => allocate(rows, preview('9007199254.740991', keys)), { message: 'INSUFFICIENT' });
  assert.throws(() => allocate(rows, preview('9007199254.740992', keys)), { message: 'INVALID_AMOUNT' });
});

// Enumerate every possible transfer tuple, independent of the production ordering and prefix rule.
function* tuples(limits: number[]): Generator<number[]> {
  const [first, ...rest] = limits;
  if (first === undefined) {
    yield [];
    return;
  }
  for (const tail of tuples(rest)) {
    for (let n = 0; n <= first; n++) yield [n, ...tail];
  }
}

for (const side of ['deposit', 'withdraw'] as const) {
  for (const strategy of ['TSLA', 'AMZN'] as const) {
    test(`${side} ${strategy} finds an exact minimum-leg allocation for every small four-wallet portfolio`, () => {
      const group = balances().slice(0, 4);
      const keys = group.map((row) => row.key).reverse();
      for (const limits of tuples([3, 3, 3, 3])) {
        const rows = group.map((row, i) => {
          const limit = limits[i]!;
          if (side === 'withdraw')
            return { ...row, withdrawable: { ...row.withdrawable, [strategy]: limit } };
          return i % 2 === 0 ? { ...row, cash: limit } : { ...row, pass: { ...row.pass, [strategy]: limit } };
        });
        const minimum = new Map<number, number>();
        for (const amounts of tuples(limits)) {
          const total = amounts.reduce((sum, n) => sum + n, 0);
          const count = amounts.filter((n) => n > 0).length;
          minimum.set(total, Math.min(count, minimum.get(total) ?? Infinity));
        }

        for (let target = 1; target <= 13; target++) {
          const q = { ...preview('0.' + String(target).padStart(6, '0'), keys), side, strategy };
          if (!minimum.has(target)) {
            assert.throws(() => allocate(rows, q), { message: 'INSUFFICIENT' });
            continue;
          }
          const legs = allocate(rows, q);
          assert.equal(legs.length, minimum.get(target));
          assert.equal(new Set(legs.map((leg) => leg.key)).size, legs.length);
          assert.equal(
            legs.reduce((sum, leg) => sum + leg.raw, 0),
            target,
          );
          for (const { key, raw } of legs) {
            const limit = limits[group.findIndex((row) => row.key === key)];
            assert.ok(limit !== undefined && Number.isSafeInteger(raw) && raw > 0 && raw <= limit);
          }
        }
      }
    });
  }
}
