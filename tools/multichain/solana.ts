import { isDeepStrictEqual } from 'node:util';
import { formatUnits } from '../../packages/domain/src/money.ts';
import { wallets, type Proof } from '../../packages/multichain/src/portfolio.ts';
import { accountOf, accounts, decimals, u64 } from '../../packages/solana/src/accounts.ts';
import {
  balance,
  initialMarket,
  settlementSnapshot,
  upgradeMarket,
  vaultOwner,
  vaultState,
  type Order,
} from '../../packages/solana/src/market.ts';
import { vaultInstruction } from '../../packages/solana/src/vault.ts';
import { verifyVaultBook, type BookSimulation } from './book.ts';

const solanaWallets = new Map(wallets.filter((w) => w.network === 'solana').map((w) => [w.key, { ...w }]));

export async function verifySolana(input: BookSimulation): Promise<Proof> {
  const { wallet, key, strategy, side, raw, cashBefore, passBefore, lockedBefore } = input;
  const registered = solanaWallets.get(key);
  if (
    !wallet ||
    !registered ||
    wallet.network !== 'solana' ||
    wallet.owner !== registered.owner ||
    wallet.address !== registered.address ||
    wallet.initialRaw !== registered.initialRaw ||
    wallet.key !== key
  )
    throw new Error('INVALID_SOLANA_WALLET');

  // Cash is shared. Only the selected strategy's locked principal reduces its PASS balance.
  if (
    (side !== 'deposit' && side !== 'withdraw') ||
    (strategy !== 'TSLA' && strategy !== 'AMZN') ||
    ![raw, cashBefore, passBefore, lockedBefore].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    raw === 0 ||
    (input.book === undefined && (passBefore + lockedBefore !== wallet.initialRaw || cashBefore > passBefore))
  )
    throw new Error('INVALID_SOLANA_ORDER');
  if (input.book !== undefined) {
    const proof = await verifyVaultBook(input, input.book);
    if (proof === 'forge') throw new Error('INVALID_SOLANA_RECEIPT');
    return proof;
  }
  if (raw > (side === 'deposit' ? Math.min(cashBefore, passBefore) : lockedBefore)) {
    throw new Error('INSUFFICIENT');
  }

  const { address, owner } = wallet;
  const vault = vaultOwner(address, strategy);
  const state = upgradeMarket(initialMarket());
  const pairs = [
    ['AF-USDC', cashBefore, accounts.conversion],
    [strategy, passBefore, strategy === 'TSLA' ? accounts.issuer : accounts.allocation],
  ] as const;
  for (const [asset, available, reserve] of pairs) {
    // launchTester already owns cash in the standalone market. Return that allocation first.
    const supply = balance(state, reserve, asset) + balance(state, address, asset);
    state.balances.set(accountOf(reserve, asset), u64(supply - BigInt(available) - BigInt(lockedBefore)));
    state.balances.set(accountOf(address, asset), BigInt(available));
    state.balances.set(accountOf(vault, asset), BigInt(lockedBefore));
  }
  const order: Order = {
    wallet: owner,
    strategy,
    action: side,
    settlement: 'AF-USDC',
    amount: formatUnits(String(raw), decimals('AF-USDC')),
  };
  const checkpoint = {
    order,
    balances: Array.from(state.balances, ([k, v]) => [k, String(v)]),
    claimed: [],
    vaults: [],
    frame: state.frame,
  };
  const { simulateOrder } = await import(new URL('../solana/simulate.mjs', import.meta.url).href);
  const { computeUnits, settlement }: { computeUnits: number; settlement: unknown } =
    await simulateOrder(checkpoint);

  // Independently derive the full post-state for this one-instruction VM, including untouched accounts.
  const delta = side === 'deposit' ? raw : -raw;
  for (const [asset, available] of pairs) {
    state.balances.set(accountOf(address, asset), BigInt(available - delta));
    state.balances.set(accountOf(vault, asset), BigInt(lockedBefore + delta));
  }
  state.vaults.set(vault, { ...vaultState(state, address, strategy), version: 1n });
  const expected = settlementSnapshot({
    state,
    outputAsset: 'AF-USDC',
    outputRaw: String(raw),
    instructions: [vaultInstruction(address, strategy, side, BigInt(raw))],
  });
  if (!Number.isSafeInteger(computeUnits) || computeUnits <= 0 || !isDeepStrictEqual(settlement, expected)) {
    throw new Error('INVALID_SOLANA_RECEIPT');
  }
  return { engine: 'LiteSVM', units: computeUnits };
}
