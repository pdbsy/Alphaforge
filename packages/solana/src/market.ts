import { parseUnits, unsigned } from '../../domain/src/money.ts';
import { ammQuote, ceilDiv } from '../../launch-market/src/math.ts';
import { accounts, accountOf, decimals, u64, type Asset, type Instruction } from './accounts.ts';

import { marketInstruction, poolOwner } from './market-instruction.ts';
export { poolOwner } from './market-instruction.ts';
import { vaultInstruction, vaultOwner } from './vault.ts';
export { vaultOwner } from './vault.ts';

export type Strategy = 'TSLA' | 'AMZN';
export type Wallet = 'alice' | 'bob' | 'launchTester';
export type Action = 'claim' | 'mint' | 'buy' | 'sell' | 'deposit' | 'withdraw';
export interface Order {
  wallet: Wallet;
  strategy: Strategy;
  action: Action;
  settlement: 'SOL' | 'AF-USDC';
  amount: string;
  minOutRaw?: string;
}
export interface Market {
  balances: Map<string, bigint>;
  claimed: Set<string>;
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
  return { balances, claimed: new Set() };
}

export const inputAsset = (order: Order): Asset => {
  if (order.action === 'buy') return order.settlement;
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
    pool = poolOwner(strategy),
    vault = vaultOwner(owner, strategy);
  const amount =
    action === 'claim' ? 1000n * CASH : u64(BigInt(parseUnits(order.amount, decimals(inputAsset(order)))));
  if (amount === 0n) throw new Error('ZERO_AMOUNT');
  const state: Market = { balances: new Map(current.balances), claimed: new Set(current.claimed) };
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
    case 'deposit':
    case 'withdraw': {
      const [from, to] = action === 'deposit' ? [owner, vault] : [vault, owner];
      moveBalance('AF-USDC', from, to, amount);
      moveBalance(strategy, from, to, amount);
      instructions.push(vaultInstruction(owner, strategy, action, amount));
      break;
    }
    default:
      throw new Error('INVALID_ACTION');
  }
  if (order.minOutRaw !== undefined && output < u64(unsigned(order.minOutRaw))) throw new Error('SLIPPAGE');
  if (action !== 'deposit' && action !== 'withdraw')
    instructions.push(marketInstruction(order, amount, output));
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
  };
}
