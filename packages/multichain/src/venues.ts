// Display-only snapshots. Neither provider supplies cash or PASS to the Vault ledger.
type BookRead = (body: { type: 'l2Book'; coin: string }) => Promise<unknown>;

// The injected bridge maps Robinhood Trading MCP results to local account IDs, a portfolio
// and open long positions. The normalized fields below belong to AlphaForge's bridge.
type BrokerRead = (
  name: 'get_accounts' | 'get_portfolio' | 'get_equity_positions',
  account?: string,
) => Promise<unknown>;

function record(value: unknown, fields: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(value, field))
  ) {
    throw Error('INVALID_VENUE_RESPONSE');
  }
  return value as Record<string, unknown>;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw Error('INVALID_VENUE_INTEGER');
  }
  return value;
}

// Bound display amounts to 18 whole and 18 fractional digits and preserve their exact text.
function decimal(value: unknown, allowZero = false): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,17})(\.\d{1,18})?$/.test(value) ||
    (!allowZero && !/[1-9]/.test(value))
  ) {
    throw Error('INVALID_VENUE_DECIMAL');
  }
  return value;
}

function price(px: string): bigint {
  const [whole, fraction = ''] = px.split('.');
  return BigInt(whole + fraction.padEnd(18, '0'));
}

function readSide(value: unknown, side: 'bid' | 'ask') {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) throw Error('INVALID_BOOK_DEPTH');
  let previous: bigint | undefined;
  return Array.from(value, (entry) => {
    const level = record(entry, ['px', 'sz', 'n']);
    const px = decimal(level.px);
    const current = price(px);
    if (previous !== undefined && (side === 'bid' ? current >= previous : current <= previous)) {
      throw Error('INVALID_BOOK_ORDER');
    }
    previous = current;
    return { px, sz: decimal(level.sz), n: positiveInteger(level.n) };
  });
}

export async function readBook(coin: string, read: BookRead) {
  if (typeof coin !== 'string' || !/^[A-Z][A-Z0-9]{0,19}$/.test(coin)) throw Error('INVALID_COIN');
  const result = record(await read({ type: 'l2Book', coin }), ['coin', 'time', 'levels']);
  if (result.coin !== coin || !Array.isArray(result.levels) || result.levels.length !== 2) {
    throw Error('INVALID_BOOK');
  }
  const time = positiveInteger(result.time);
  const bids = readSide(result.levels[0], 'bid');
  const asks = readSide(result.levels[1], 'ask');
  if (price(bids[0]!.px) >= price(asks[0]!.px)) throw Error('CROSSED_BOOK');
  return { coin, time, bids, asks };
}

function accountId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw Error('INVALID_BROKER_ACCOUNT');
  }
  return value;
}

export async function readBroker(account: string, read: BrokerRead) {
  accountId(account);
  const accounts = await read('get_accounts');
  if (!Array.isArray(accounts) || accounts.length > 100) throw Error('INVALID_BROKER_ACCOUNTS');
  const ids = new Set(Array.from(accounts, accountId));
  if (ids.size !== accounts.length || !ids.has(account)) throw Error('BROKER_ACCOUNT_MISMATCH');

  const portfolio = record(await read('get_portfolio', account), ['account', 'equity', 'buyingPower']);
  if (portfolio.account !== account) throw Error('BROKER_ACCOUNT_MISMATCH');
  const equity = decimal(portfolio.equity, true);
  const buyingPower = decimal(portfolio.buyingPower, true);

  const holdings = record(await read('get_equity_positions', account), ['account', 'positions']);
  if (holdings.account !== account) throw Error('BROKER_ACCOUNT_MISMATCH');
  if (!Array.isArray(holdings.positions) || holdings.positions.length > 1000) {
    throw Error('INVALID_POSITIONS');
  }
  const symbols = new Set<string>();
  const positions = Array.from(holdings.positions, (entry) => {
    const { symbol, quantity, costBasis } = record(entry, ['symbol', 'quantity', 'costBasis']);
    if (typeof symbol !== 'string' || !/^[A-Z]{1,8}([.-][A-Z])?$/.test(symbol) || symbols.has(symbol)) {
      throw Error('INVALID_POSITION_SYMBOL');
    }
    symbols.add(symbol);
    return { symbol, quantity: decimal(quantity), costBasis: decimal(costBasis, true) };
  });
  return { equity, buyingPower, positions };
}

export async function demoVenues() {
  const book = await readBook('ETH', async () => ({
    coin: 'ETH',
    time: Date.parse('2026-12-12T00:00:00Z'),
    levels: [
      [
        { px: '3025.1', sz: '1.25', n: 3 },
        { px: '3025.0', sz: '2.50', n: 4 },
      ],
      [
        { px: '3025.2', sz: '0.75', n: 2 },
        { px: '3025.3', sz: '1.85', n: 5 },
      ],
    ],
  }));
  const broker = await readBroker('demo', async (name) => {
    switch (name) {
      case 'get_accounts':
        return ['demo'];
      case 'get_portfolio':
        return { account: 'demo', equity: '1200.00', buyingPower: '250.00' };
      case 'get_equity_positions':
        return {
          account: 'demo',
          positions: [
            { symbol: 'TSLA', quantity: '2', costBasis: '600.00' },
            { symbol: 'AMZN', quantity: '2', costBasis: '350.00' },
          ],
        };
    }
  });
  return { book, broker };
}
