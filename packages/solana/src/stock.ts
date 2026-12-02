import { signed, unsigned } from '../../domain/src/money.ts';
import { accounts, accountOf, u64, type Asset } from './accounts.ts';
import type { Market, Order, Strategy, Wallet } from './market.ts';
import { stockAsset, stockReserve, vaultOwner, vaultOrderInstruction, type VaultAction } from './vault.ts';

export const stockFrames = ['regular', 'rally', 'drawdown', 'recovery'] as const;
export type StockFrameId = (typeof stockFrames)[number];
const wallets = ['alice', 'bob', 'launchTester'] as const;
const strategies = ['TSLA', 'AMZN'] as const;
const cashUnit = 1_000_000n;
const start = 1_800_000_000n;
const prices = { TSLA: [200n, 240n, 160n, 200n], AMZN: [100n, 120n, 80n, 100n] };

export function stockFrame(strategy: Strategy, frame: StockFrameId) {
  const index = stockFrames.indexOf(frame);
  if (index < 0) throw new Error('INVALID_STOCK_FRAME');
  const now = start + 60n * BigInt(index);
  return {
    now,
    price: prices[strategy][index]! * cashUnit,
    observedAt: now,
    sessionOpen: start - 300n,
    sessionClose: start + 3600n,
    calendarObservedAt: now,
  };
}

export interface ExecutorGrant {
  executor: Wallet;
  expiresAt: string;
  maxOrderCashRaw: string;
  maxTotalBuyCashRaw: string;
  maxSlippageBps: number;
}

export interface VaultState {
  version: bigint;
  costBasis: bigint;
  realizedPnl: bigint;
  totalBuy: bigint;
  grant: ExecutorGrant | null;
  closed: boolean;
}
function emptyVault(): VaultState {
  return { version: 0n, costBasis: 0n, realizedPnl: 0n, totalBuy: 0n, grant: null, closed: false };
}
export function vaultState(state: Market, owner: string, strategy: Strategy): VaultState {
  return state.vaults?.get(vaultOwner(owner, strategy)) ?? emptyVault();
}
export function serializeVaults(state: Market) {
  return [...(state.vaults ?? new Map<string, VaultState>())]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(
      ([key, v]) =>
        [
          key,
          {
            version: v.version.toString(),
            costBasis: v.costBasis.toString(),
            realizedPnl: v.realizedPnl.toString(),
            totalBuy: v.totalBuy.toString(),
            grant: v.grant,
            closed: v.closed,
          },
        ] as const,
    );
}
const rawAmount = (s: string) => u64(unsigned(s));
function i64(n: bigint) {
  if (n < -(1n << 63n) || n >= 1n << 63n) throw new Error('I64_RANGE');
  return n;
}
function parseGrant(value: unknown, owner: Wallet): ExecutorGrant {
  if (typeof value !== 'object' || value === null) throw new Error('INVALID_GRANT');
  const grant = value as ExecutorGrant;
  if (
    !wallets.includes(grant.executor) ||
    grant.executor === owner ||
    !Number.isInteger(grant.maxSlippageBps) ||
    grant.maxSlippageBps < 0 ||
    grant.maxSlippageBps > 500 ||
    !rawAmount(grant.maxOrderCashRaw) ||
    !rawAmount(grant.maxTotalBuyCashRaw) ||
    !rawAmount(grant.expiresAt)
  )
    throw new Error('INVALID_GRANT');
  return {
    executor: grant.executor,
    expiresAt: grant.expiresAt,
    maxOrderCashRaw: grant.maxOrderCashRaw,
    maxTotalBuyCashRaw: grant.maxTotalBuyCashRaw,
    maxSlippageBps: grant.maxSlippageBps,
  };
}
const vaultOwners = new Map(
  wallets.flatMap((wallet) =>
    strategies.map((strategy) => [vaultOwner(accounts[wallet], strategy), wallet] as const),
  ),
);
export function restoreVaults(input: unknown): Map<string, VaultState> {
  if (!Array.isArray(input) || input.length > vaultOwners.size) throw new Error('INVALID_VAULT_STATE');
  const result = new Map<string, VaultState>();
  for (const pair of input) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('INVALID_VAULT_STATE');
    const [key, value] = pair;
    const owner = vaultOwners.get(key);
    if (!owner || result.has(key) || !value || typeof value !== 'object' || typeof value.closed !== 'boolean')
      throw new Error('INVALID_VAULT_STATE');
    const entry = {
      version: rawAmount(value.version),
      costBasis: rawAmount(value.costBasis),
      realizedPnl: i64(signed(value.realizedPnl)),
      totalBuy: rawAmount(value.totalBuy),
      grant: value.grant === null ? null : parseGrant(value.grant, owner),
      closed: value.closed,
    };
    if (
      !entry.version ||
      (entry.closed && (entry.costBasis !== 0n || entry.totalBuy !== 0n || entry.grant !== null))
    )
      throw new Error('INVALID_VAULT_STATE');
    result.set(key, entry);
  }
  return result;
}

export function fundStockReserves(balances: Map<string, bigint>) {
  for (const strategy of strategies) {
    const reserve = stockReserve(strategy);
    balances.set(accountOf(reserve, 'AF-USDC'), 1_000_000n * cashUnit);
    balances.set(accountOf(reserve, stockAsset(strategy)), 100_000n * cashUnit);
  }
}
// Old IndexedDB books contain neither the stock reserves nor a market frame.
export function upgradeMarket(
  state: Market,
): Market & { vaults: Map<string, VaultState>; frame: StockFrameId } {
  if (state.vaults !== undefined && state.frame !== undefined)
    return { ...state, vaults: state.vaults, frame: state.frame };
  if (state.vaults !== undefined || state.frame !== undefined) throw new Error('INVALID_CHECKPOINT');
  const balances = new Map(state.balances);
  for (const strategy of strategies) {
    const reserve = stockReserve(strategy);
    if (balances.has(accountOf(reserve, 'AF-USDC')) || balances.has(accountOf(reserve, stockAsset(strategy))))
      throw new Error('INVALID_CHECKPOINT');
  }
  fundStockReserves(balances);
  return { balances, claimed: state.claimed, vaults: new Map(), frame: 'regular' };
}

type Move = (asset: Asset, from: string, to: string, value: bigint) => void;
export function applyVaultOrder(
  state: Market & { vaults: Map<string, VaultState>; frame: StockFrameId },
  order: Order,
  action: VaultAction,
  input: bigint,
  move: Move,
) {
  const owner = accounts[order.wallet],
    strategy = order.strategy,
    vault = vaultOwner(owner, strategy),
    stock = stockAsset(strategy);
  const held = (asset: Asset) => state.balances.get(accountOf(vault, asset)) ?? 0n;
  const cash = held('AF-USDC'),
    principal = held(strategy),
    position = held(stock);
  const current = vaultState(state, owner, strategy),
    next = { ...current };
  if (current.closed) throw new Error('VAULT_CLOSED');
  const actor = order.actor ?? order.wallet,
    direct = actor === order.wallet,
    trade = action === 'stockBuy' || action === 'stockSell';
  if (!wallets.includes(actor) || (!trade && !direct)) throw new Error('EXECUTOR_PERMISSION');
  if (order.expectedVersion !== undefined && rawAmount(order.expectedVersion) !== current.version)
    throw new Error('STALE_VAULT_VERSION');
  let output = input,
    outputAsset: Asset = 'AF-USDC',
    words = [input];
  const { now, price } = stockFrame(strategy, state.frame);
  switch (action) {
    case 'deposit':
      move('AF-USDC', owner, vault, input);
      move(strategy, owner, vault, input);
      break;
    case 'withdraw': {
      const profit = cash > principal ? cash - principal : 0n;
      const released = input > profit ? input - profit : 0n;
      if (input > cash) throw new Error('INSUFFICIENT_AF-USDC');
      if (released && position) throw new Error('OPEN_POSITION');
      move('AF-USDC', vault, owner, input);
      if (released) move(strategy, vault, owner, released);
      break;
    }
    case 'close':
      if (position) throw new Error('OPEN_POSITION');
      if (cash) move('AF-USDC', vault, owner, cash);
      if (principal) move(strategy, vault, owner, principal);
      output = cash;
      next.closed = true;
      next.totalBuy = 0n;
      next.grant = null;
      break;
    case 'configureExecutor': {
      const grant = parseGrant(order.grant, order.wallet);
      if (BigInt(grant.expiresAt) <= now) throw new Error('GRANT_EXPIRED');
      next.grant = grant;
      next.totalBuy = 0n;
      words = [
        BigInt(grant.expiresAt),
        BigInt(grant.maxOrderCashRaw),
        BigInt(grant.maxTotalBuyCashRaw),
        BigInt(grant.maxSlippageBps),
      ];
      break;
    }
    case 'revokeExecutor':
      next.grant = null;
      next.totalBuy = 0n;
      words = [];
      break;
    case 'stockBuy':
    case 'stockSell': {
      const buy = action === 'stockBuy',
        reserve = stockReserve(strategy);
      const deadline = order.deadline === undefined ? now + 30n : rawAmount(order.deadline);
      if (deadline < now) throw new Error('EXPIRED_ORDER');
      const grant = current.grant;
      if (
        !direct &&
        (!grant ||
          grant.executor !== actor ||
          BigInt(grant.expiresAt) <= now ||
          BigInt(grant.expiresAt) < deadline)
      )
        throw new Error('EXECUTOR_PERMISSION');
      const notional = buy ? input : u64((input * price) / cashUnit);
      output = buy ? u64((input * cashUnit) / price) : notional;
      if (!output) throw new Error('ZERO_OUTPUT');
      const minOut = order.minOutRaw === undefined ? output : rawAmount(order.minOutRaw);
      const bps = direct ? 500 : grant!.maxSlippageBps;
      if (!minOut || minOut < (output * BigInt(10_000 - bps)) / 10_000n) throw new Error('RISK_MINIMUM');
      if (minOut > output) throw new Error('SLIPPAGE');
      if (
        !direct &&
        (notional > BigInt(grant!.maxOrderCashRaw) ||
          (buy && current.totalBuy + input > BigInt(grant!.maxTotalBuyCashRaw)))
      )
        throw new Error('EXECUTOR_LIMIT');
      if (buy) {
        move('AF-USDC', vault, reserve, input);
        move(stock, reserve, vault, output);
        outputAsset = stock;
        next.totalBuy = u64(current.totalBuy + input);
        next.costBasis = u64(current.costBasis + input);
      } else {
        move(stock, vault, reserve, input);
        move('AF-USDC', reserve, vault, output);
        const cost = (current.costBasis * input) / position;
        next.costBasis = current.costBasis - cost;
        next.realizedPnl = i64(current.realizedPnl + output - cost);
      }
      words = [input, minOut, deadline, current.version];
      break;
    }
  }
  next.version = u64(current.version + 1n);
  state.vaults.set(vault, next);
  return { output, outputAsset, instruction: vaultOrderInstruction(order, words) };
}
