import { getAddress, id } from 'ethers';
import { parseUnits } from '../../domain/src/money.ts';
import { ROBINHOOD_CHAIN_TESTNET } from '../../robinhood-chain/src/network.ts';
import { accounts } from '../../solana/src/accounts.ts';
import type { Allocation, Network, RequestPlan, Wallet, WalletView } from './types.ts';

export type * from './types.ts';

export const networks: Network[] = [
  { key: 'bsc', name: 'BNB Smart Chain', chainId: 97, native: 'tBNB' },
  { key: 'xlayer', name: 'X Layer', chainId: 1952, native: 'OKB' },
  { key: 'solana', name: 'Solana', chainId: null, native: 'SOL' },
  { key: 'ethereum', name: 'Ethereum', chainId: 11155111, native: 'ETH' },
  { key: 'hyperevm', name: 'Hyperliquid', chainId: 998, native: 'HYPE' },
  {
    key: 'robinhood',
    name: 'Robinhood Chain',
    chainId: ROBINHOOD_CHAIN_TESTNET.chainId,
    native: ROBINHOOD_CHAIN_TESTNET.nativeCurrency,
  },
];

const owners = [
  { owner: 'alice', name: '钱包 A', initialRaw: 100_000_000 },
  { owner: 'bob', name: '钱包 B', initialRaw: 50_000_000 },
  { owner: 'launchTester', name: '钱包 C', initialRaw: 25_000_000 },
] as const;

// EVM labels identify local fixtures across networks. No signing keys are generated.
export const wallets: Wallet[] = networks.flatMap(({ key: network }) =>
  owners.map(({ owner, name, initialRaw }) => ({
    key: network + ':' + owner,
    name,
    network,
    owner,
    address:
      network === 'solana'
        ? accounts[owner]
        : getAddress(id('AlphaForge/EVM/mock/v1/wallet/' + owner).slice(-40)),
    initialRaw,
  })),
);

const registry = new Map(wallets.map((wallet) => [wallet.key, wallet]));

function capacity(row: WalletView, { side, strategy }: RequestPlan): number {
  const { cash, pass, withdrawable } = row;
  for (const amount of [cash, pass[strategy], withdrawable[strategy]]) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('INVALID_BALANCE');
  }
  // These balances already exclude reservations, including cash reserved by other strategies.
  if (row.closed?.[strategy]) return 0;
  return side === 'deposit' ? Math.min(cash, pass[strategy]) : withdrawable[strategy];
}

export function allocate(rows: WalletView[], q: RequestPlan): Allocation[] {
  if (
    typeof q?.id !== 'string' ||
    (q.side !== 'deposit' && q.side !== 'withdraw') ||
    (q.strategy !== 'TSLA' && q.strategy !== 'AMZN')
  )
    throw new Error('INVALID_REQUEST');

  const { keys } = q;
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > registry.size ||
    new Set(keys).size !== keys.length
  )
    throw new Error('INVALID_SELECTION');
  let remaining = Number(parseUnits(q.amount, 6));
  if (!Number.isSafeInteger(remaining) || remaining <= 0) throw new Error('INVALID_AMOUNT');

  if (!Array.isArray(rows) || rows.length > registry.size) throw new Error('INVALID_WALLETS');
  const byKey = new Map<string, WalletView>();
  for (const row of rows) {
    const wallet = registry.get(row.key);
    if (
      !wallet ||
      byKey.has(row.key) ||
      row.network !== wallet.network ||
      row.owner !== wallet.owner ||
      row.address !== wallet.address
    )
      throw new Error('INVALID_WALLET');
    byKey.set(row.key, row);
  }

  // Start in registry order so equal capacities never depend on UI or database ordering.
  const candidates: Allocation[] = [];
  for (const key of registry.keys()) {
    if (!keys.includes(key)) continue;
    const row = byKey.get(key);
    if (!row) throw new Error('INVALID_SELECTION');
    candidates.push({ key, raw: capacity(row, q) });
  }
  if (candidates.length !== keys.length) throw new Error('INVALID_SELECTION');

  // No other k wallets can cover more than this sorted prefix. Only the last leg may be partial.
  candidates.sort((a, b) => b.raw - a.raw);
  const result: Allocation[] = [];
  for (const candidate of candidates) {
    const raw = Math.min(candidate.raw, remaining);
    if (raw === 0) break;
    result.push({ key: candidate.key, raw });
    remaining -= raw;
    if (remaining === 0) return result;
  }
  throw new Error('INSUFFICIENT');
}
