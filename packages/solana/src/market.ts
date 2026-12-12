import { parseUnits, unsigned } from '../../domain/src/money.ts';
import { ammQuote, ceilDiv } from '../../launch-market/src/math.ts';
import { accounts, accountOf, decimals, u64, type Asset, type Instruction } from './accounts.ts';

import { marketInstruction, poolOwner } from './market-instruction.ts';
export { poolOwner } from './market-instruction.ts';
import { isVaultAction, stockAsset, type VaultAction } from './vault.ts';
export { vaultOwner, stockAsset, stockReserve, stockFeedAddress, vaultStateAddress } from './vault.ts';
import {
  applyVaultOrder,
  fundStockReserves,
  serializeVaults,
  stockFrames,
  upgradeMarket,
  type ExecutorGrant,
  type StockFrameId,
  type VaultState,
} from './stock.ts';
export {
  restoreVaults,
  serializeVaults,
  stockFrame,
  stockFrames,
  upgradeMarket,
  vaultState,
  type ExecutorGrant,
  type StockFrameId,
  type VaultState,
} from './stock.ts';

export type Strategy = 'TSLA' | 'AMZN';
export type Wallet = 'alice' | 'bob' | 'launchTester';
export type Action = 'claim' | 'mint' | 'buy' | 'sell' | VaultAction;
export interface Order {
  wallet: Wallet;
  strategy: Strategy;
  action: Action;
  settlement: 'SOL' | 'AF-USDC';
  amount: string;
  minOutRaw?: string;
  actor?: Wallet;
  expectedVersion?: string;
  deadline?: string;
  frame?: StockFrameId;
  grant?: ExecutorGrant;
}
export interface Market {
  balances: Map<string, bigint>;
  claimed: Set<string>;
  vaults?: Map<string, VaultState>;
  frame?: StockFrameId;
}
export const CASH = 1_000_000n;
export const LAMPORTS = 1_000_000_000n;
// Fixed synthetic price, expressed in AF-USDC base units per SOL.
export const SOL_REFERENCE = 100n * CASH;
export const balance = (state: Market, owner: string, asset: Asset) =>
  state.balances.get(accountOf(owner, asset)) ?? 0n;

export function initialMarket(): Market {
  const balances = new Map<string, bigint>();
  function fund(owner: string, asset: Asset, amount: bigint) {
    balances.set(accountOf(owner, asset), u64(amount));
  }
  for (const wallet of [accounts.alice, accounts.bob, accounts.launchTester])
    fund(wallet, 'SOL', 10n * LAMPORTS);
  fund(accounts.launchTester, 'AF-USDC', 250_000n * CASH);
  fund(accounts.claim, 'AF-USDC', 100_000n * CASH);
  fund(accounts.conversion, 'AF-USDC', 250_000n * CASH);
  fund(accounts.conversion, 'SOL', 2500n * LAMPORTS);
  for (const strategy of ['AMZN', 'TSLA'] as const) {
    fund(poolOwner(strategy), strategy, 500_000n * CASH);
    fund(poolOwner(strategy), 'AF-USDC', 250_000n * CASH);
  }
  fund(accounts.issuer, 'TSLA', 500_000n * CASH);
  fund(accounts.allocation, 'AMZN', 500_000n * CASH);
  fundStockReserves(balances);
  return { balances, claimed: new Set(), vaults: new Map(), frame: 'regular' };
}

export const inputAsset = (order: Order): Asset => {
  if (order.action === 'buy') return order.settlement;
  if (order.action === 'stockSell') return stockAsset(order.strategy);
  if (order.action === 'mint' || order.action === 'sell') return order.strategy;
  return 'AF-USDC';
};

export function applyOrder(current: Market, order: Order) {
  if (
    !['alice', 'bob', 'launchTester'].includes(order.wallet) ||
    !['TSLA', 'AMZN'].includes(order.strategy) ||
    !['SOL', 'AF-USDC'].includes(order.settlement)
  )
    throw new Error('INVALID_ORDER');
  const { strategy, action, settlement } = order;
  const owner = accounts[order.wallet],
    pool = poolOwner(strategy);
  const previous = upgradeMarket(current);
  const frame = order.frame ?? previous.frame;
  if (!stockFrames.includes(frame) || stockFrames.indexOf(frame) < stockFrames.indexOf(previous.frame))
    throw new Error('INVALID_STOCK_FRAME');
  if (!isVaultAction(action) && order.actor !== undefined && order.actor !== order.wallet)
    throw new Error('EXECUTOR_PERMISSION');
  const noAmount = action === 'close' || action === 'configureExecutor' || action === 'revokeExecutor';
  const amount =
    action === 'claim'
      ? 1000n * CASH
      : noAmount
        ? 0n
        : u64(BigInt(parseUnits(order.amount, decimals(inputAsset(order)))));
  if (!noAmount && amount === 0n) throw new Error('ZERO_AMOUNT');
  const state = {
    balances: new Map(previous.balances),
    claimed: new Set(previous.claimed),
    vaults: new Map(previous.vaults),
    frame,
  };
  const instructions: Instruction[] = [];
  function moveBalance(asset: Asset, from: string, to: string, value: bigint) {
    if (value <= 0n) throw new Error('ZERO_OUTPUT');
    const available = balance(state, from, asset);
    if (available < value) throw new Error('INSUFFICIENT_' + asset);
    state.balances.set(accountOf(from, asset), available - value);
    state.balances.set(accountOf(to, asset), u64(balance(state, to, asset) + value));
  }
  let output = amount;
  let outputAsset: Asset = 'AF-USDC';
  switch (action) {
    case 'claim':
      if (state.claimed.has(owner)) throw new Error('ALREADY_CLAIMED');
      moveBalance('AF-USDC', accounts.claim, owner, amount);
      state.claimed.add(owner);
      break;
    case 'mint': {
      if (strategy !== 'TSLA' || balance(state, accounts.issuer, 'TSLA') === 0n)
        throw new Error('MINT_CLOSED');
      if (amount % 2n !== 0n) throw new Error('MINT_PRECISION');
      const cost = amount / 2n;
      moveBalance(
        settlement,
        owner,
        accounts.treasury,
        settlement === 'SOL' ? ceilDiv(cost * LAMPORTS, SOL_REFERENCE) : cost,
      );
      moveBalance(strategy, accounts.issuer, owner, amount);
      outputAsset = strategy;
      break;
    }
    case 'buy':
    case 'sell': {
      if (strategy === 'TSLA' && balance(state, accounts.issuer, 'TSLA') !== 0n)
        throw new Error('TSLA_MINTING');
      const buy = action === 'buy';
      const cashIn = buy && settlement === 'SOL' ? (amount * SOL_REFERENCE) / LAMPORTS : amount;
      const inAsset = buy ? 'AF-USDC' : strategy;
      const outAsset = buy ? strategy : 'AF-USDC';
      output = ammQuote(cashIn, balance(state, pool, inAsset), balance(state, pool, outAsset), 30).output;
      const native = settlement === 'SOL';
      if (buy && native) moveBalance('SOL', owner, accounts.conversion, amount);
      moveBalance(inAsset, buy && native ? accounts.conversion : owner, pool, cashIn);
      moveBalance(outAsset, pool, !buy && native ? accounts.conversion : owner, output);
      if (!buy && native) {
        output = (output * LAMPORTS) / SOL_REFERENCE;
        moveBalance('SOL', accounts.conversion, owner, output);
      }
      outputAsset = buy ? strategy : settlement;
      break;
    }
    default: {
      if (!isVaultAction(action)) throw new Error('INVALID_ACTION');
      const settlement = applyVaultOrder(state, order, action, amount, moveBalance);
      output = settlement.output;
      outputAsset = settlement.outputAsset;
      instructions.push(settlement.instruction);
    }
  }
  if (order.minOutRaw !== undefined && output < u64(unsigned(order.minOutRaw))) throw new Error('SLIPPAGE');
  if (!isVaultAction(action)) instructions.push(marketInstruction(order, amount, output));
  return { state, instructions, outputRaw: output.toString(), outputAsset };
}

// Compare the exact receipt and the resulting local ledger across the browser/VM boundary.
export function settlementSnapshot(result: ReturnType<typeof applyOrder>) {
  return {
    outputRaw: result.outputRaw,
    outputAsset: result.outputAsset,
    instructions: result.instructions,
    balances: [...result.state.balances].map(([key, value]) => [key, value.toString()]),
    claimed: [...result.state.claimed],
    vaults: serializeVaults(result.state),
    frame: result.state.frame,
  };
}
