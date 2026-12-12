import assert from 'node:assert/strict';
import test from 'node:test';
import { demoVenues, readBook, readBroker } from '../packages/multichain/src/venues.ts';

const level = (px: string) => ({ px, sz: '1.25', n: 2 });
const book = {
  coin: 'ETH',
  time: 100,
  levels: [
    [level('10.0'), level('9.99')],
    [level('10.000000000000000001'), level('11.0')],
  ],
};

test('L2 uses only l2Book and compares decimal prices exactly across and within sides', async () => {
  const snapshot = await readBook('ETH', async (body) => {
    assert.deepEqual(body, { type: 'l2Book', coin: 'ETH' });
    return book;
  });
  assert.deepEqual(snapshot, { coin: 'ETH', time: 100, bids: book.levels[0], asks: book.levels[1] });
  assert.notEqual(snapshot.bids[0], book.levels[0]![0]);
  for (const levels of [
    [],
    [[], [level('3')]],
    [[level('1')], []],
    [[level('1')], [level('3')], [level('4')]],
    [[level('1'), level('2')], [level('3')]],
    [[level('1')], [level('3'), level('2')]],
    [[level('1'), level('1.0')], [level('2')]],
    [[level('1')], [level('1.00')]],
    [[level('3')], [level('2')]],
    [Array.from({ length: 21 }, (_, i) => level(String(21 - i))), [level('22')]],
    [[level('1')], new Array(2)],
  ]) {
    await assert.rejects(readBook('ETH', async () => ({ ...book, levels })));
  }
});

test('L2 rejects mismatched identities, malformed timestamps and invalid price, size and count', async () => {
  let called = false;
  await assert.rejects(
    readBook('ETH ', async () => {
      called = true;
      return book;
    }),
  );
  assert.equal(called, false);
  await assert.rejects(readBook('BTC', async () => book));
  for (const time of [null, '100', 0, -1, 1.2, 2 ** 53]) {
    await assert.rejects(readBook('ETH', async () => ({ ...book, time })));
  }
  for (const change of [
    { extra: 'unexpected' },
    { px: '0.00' },
    { px: 1 },
    { px: '1e1' },
    { px: '01' },
    { sz: '1.0 ' },
    { sz: '0' },
    { sz: '0.0000000000000000001' },
    { sz: '-1' },
    { sz: 'NaN' },
    { n: 0 },
    { n: 1.2 },
    { n: 2 ** 53 },
  ]) {
    await assert.rejects(
      readBook('ETH', async () => ({
        ...book,
        levels: [[{ ...level('1'), ...change }], [level('2')]],
      })),
    );
  }
});

const portfolio = { account: 'demo', buyingPower: '50.00', equity: '150' };
const position = { symbol: 'TSLA', quantity: '0.25', costBasis: '100.00' };
const holdings = { account: 'demo', positions: [position] };

test('broker selects one account for both reads and returns only the display snapshot', async () => {
  const requests: unknown[] = [];
  const snapshot = await readBroker('demo', async (...args) => {
    requests.push(args);
    if (args[0] === 'get_accounts') return ['other', 'demo'];
    if (args[0] === 'get_portfolio') return portfolio;
    return holdings;
  });
  assert.deepEqual(requests, [['get_accounts'], ['get_portfolio', 'demo'], ['get_equity_positions', 'demo']]);
  assert.deepEqual(snapshot, { buyingPower: '50.00', equity: '150', positions: [position] });
  assert.notEqual(snapshot.positions[0], position);
});

test('broker stops on an invalid or ambiguous account, bad balances or an upstream failure', async () => {
  const badResponses = [
    [],
    [['other']],
    [['demo', 'demo']],
    [['demo', 0]],
    [['demo'], { ...portfolio, account: 'other' }],
    [['demo'], { ...portfolio, unsettled: '10' }],
    [['demo'], { ...portfolio, equity: 150 }],
    [['demo'], { ...portfolio, buyingPower: '-1' }],
    [['demo'], portfolio, { ...holdings, account: 'other' }],
  ];
  for (const replies of badResponses) {
    let calls = 0;
    await assert.rejects(readBroker(replies.length ? 'demo' : ' ', async () => replies[calls++]));
    assert.equal(calls, replies.length);
  }
  await assert.rejects(
    readBroker('demo', async () => {
      throw Error('OFFLINE');
    }),
    /OFFLINE/,
  );
});

test('broker supports empty portfolios and rejects malformed or duplicate open positions', async () => {
  function read(positions: unknown) {
    return readBroker('demo', async (name) => {
      if (name === 'get_accounts') return ['demo'];
      if (name === 'get_portfolio') return { account: 'demo', equity: '0', buyingPower: '0.00' };
      return { account: 'demo', positions };
    });
  }
  assert.deepEqual((await read([])).positions, []);
  for (const positions of [
    null,
    [position, position],
    [null],
    [{ ...position, symbol: '<script>' }],
    [{ ...position, quantity: '0' }],
    [{ ...position, quantity: '-1' }],
    [{ ...position, costBasis: 'Infinity' }],
    [{ ...position, costBasis: null }],
  ]) {
    await assert.rejects(read(positions));
  }
});

test('local ETH and equity fixtures are isolated from callers and carry no Vault funds', async () => {
  const first = await demoVenues();
  assert.equal(first.book.coin, 'ETH');
  assert.deepEqual(
    first.broker.positions.map(({ symbol }) => symbol),
    ['TSLA', 'AMZN'],
  );
  assert.deepEqual(Object.keys(first.broker).sort(), ['buyingPower', 'equity', 'positions']);
  first.book.bids.length = 0;
  first.broker.positions[0]!.symbol = 'OTHER';
  const second = await demoVenues();
  assert.ok(second.book.bids.length > 0);
  assert.equal(second.broker.positions[0]!.symbol, 'TSLA');
});
