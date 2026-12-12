import { isDeepStrictEqual } from 'node:util';
import { formatUnits } from '../../packages/domain/src/money.ts';
import {
  networks,
  type NetworkKey,
  type Proof,
  type Simulation,
} from '../../packages/multichain/src/portfolio.ts';
import { accounts, decimals } from '../../packages/solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  serializeVaults,
  settlementSnapshot,
  stockAsset,
  vaultOwner,
  vaultState,
  type Market,
  type Order,
} from '../../packages/solana/src/market.ts';
import { restore } from '../solana/market-fixture.ts';

export type BookSimulation = Simulation & { book?: Market };

function replay(book: Market, order: Order) {
  // The same serialized order must be admissible at the simulateOrder boundary on every network.
  if (
    typeof order.amount !== 'string' ||
    order.amount.length > 40 ||
    (order.minOutRaw !== undefined &&
      (typeof order.minOutRaw !== 'string' || !/^[0-9]{1,20}$/.test(order.minOutRaw)))
  )
    throw new Error('INVALID_ORDER');
  const checkpoint = {
    balances: Array.from(book.balances, ([key, value]) => [key, String(value)]),
    claimed: [...book.claimed],
    vaults: serializeVaults(book),
    frame: book.frame,
  };
  const restored = restore(checkpoint.balances, checkpoint.claimed, checkpoint.vaults, checkpoint.frame);
  if (!isDeepStrictEqual(restored, book)) throw new Error('INVALID_BOOK');
  const result = applyOrder(book, order);
  return { checkpoint, restored, result, expected: settlementSnapshot(result) };
}

async function prove(network: NetworkKey, order: Order, replayed: ReturnType<typeof replay>): Promise<Proof> {
  const { checkpoint, restored, expected } = replayed;
  if (network === 'solana') {
    const { simulateOrder } = await import(new URL('../solana/simulate.mjs', import.meta.url).href);
    const { computeUnits, settlement }: { computeUnits: number; settlement: unknown } = await simulateOrder({
      ...checkpoint,
      order,
    });
    if (!Number.isSafeInteger(computeUnits) || computeUnits <= 0 || !isDeepStrictEqual(settlement, expected))
      throw new Error('INVALID_SOLANA_RECEIPT');
    return { engine: 'LiteSVM', units: computeUnits };
  }
  // Model v1 counts replayed instructions. It does not measure gas or Solana CU.
  const actual = settlementSnapshot(applyOrder(restored, order));
  if (!actual.instructions.length || !isDeepStrictEqual(actual, expected))
    throw new Error('INVALID_MODEL_RECEIPT');
  restore(actual.balances, actual.claimed, actual.vaults, actual.frame);
  return { engine: 'AlphaForge Local Model v1', units: actual.instructions.length };
}

export async function verifyBook(network: NetworkKey, book: Market, order: Order): Promise<Proof> {
  if (!networks.some((n) => n.key === network) || order.action === 'deposit' || order.action === 'withdraw')
    throw new Error('INVALID_BOOK_ROUTE');
  return prove(network, order, replay(book, order));
}

// Called after the chain adapter has bound the wallet, strategy, direction and exact integer amounts.
export async function verifyVaultBook(input: Simulation, book: Market): Promise<Proof | 'forge'> {
  const { wallet, strategy, side, raw, cashBefore, passBefore, lockedBefore } = input;
  const owner = accounts[wallet.owner];
  const vault = vaultOwner(owner, strategy);
  const locked = balance(book, vault, strategy);
  const cash = balance(book, vault, 'AF-USDC');
  if (
    balance(book, owner, 'AF-USDC') !== BigInt(cashBefore) ||
    balance(book, owner, strategy) !== BigInt(passBefore) ||
    locked !== BigInt(lockedBefore)
  )
    throw new Error('BOOK_BALANCE_MISMATCH');

  const version = vaultState(book, owner, strategy).version;
  const order: Order = {
    wallet: wallet.owner,
    strategy,
    action: side,
    settlement: 'AF-USDC',
    amount: formatUnits(String(raw), decimals('AF-USDC')),
    expectedVersion: String(version),
  };
  const replayed = replay(book, order);
  const { state, outputAsset, outputRaw } = replayed.result;
  const amount = BigInt(raw);
  const profit = cash > locked ? cash - locked : 0n;
  const cashDelta = side === 'deposit' ? amount : -amount;
  const released = amount > profit ? amount - profit : 0n;
  const passDelta = side === 'deposit' ? amount : -released;
  if (
    outputAsset !== 'AF-USDC' ||
    outputRaw !== String(raw) ||
    balance(state, owner, 'AF-USDC') !== BigInt(cashBefore) - cashDelta ||
    balance(state, owner, strategy) !== BigInt(passBefore) - passDelta ||
    balance(state, vault, 'AF-USDC') !== cash + cashDelta ||
    balance(state, vault, strategy) !== locked + passDelta ||
    vaultState(state, owner, strategy).version !== version + 1n
  )
    throw new Error('INVALID_BOOK_SETTLEMENT');

  // The current Forge harness models a cash-only Vault with cash exactly equal to principal.
  if (wallet.network !== 'solana' && cash === locked && balance(book, vault, stockAsset(strategy)) === 0n)
    return 'forge';
  return prove(wallet.network, order, replayed);
}
