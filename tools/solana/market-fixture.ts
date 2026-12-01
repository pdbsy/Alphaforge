import {
  accountOf,
  accounts,
  fixtureAddress,
  mintOf,
  type Asset,
} from '../../packages/solana/src/accounts.ts';
import {
  MARKET_AUTHORITY,
  MARKET_PROGRAM,
  MARKET_STATE,
} from '../../packages/solana/src/market-instruction.ts';
import {
  applyOrder,
  balance,
  initialMarket,
  poolOwner,
  vaultOwner,
  type Market,
  type Order,
} from '../../packages/solana/src/market.ts';
import { VAULT_PROGRAM } from '../../packages/solana/src/vault.ts';

const wallets = [accounts.alice, accounts.bob, accounts.launchTester];
const strategies = ['TSLA', 'AMZN'] as const;
const assets: Asset[] = ['SOL', 'AF-USDC', 'TSLA', 'AMZN'];
const pools = strategies.map(poolOwner);
const reserveOwners = new Set([accounts.issuer, accounts.conversion, accounts.claim, ...pools]);
const owners = [
  ...Object.values(accounts),
  ...pools,
  ...wallets.flatMap((w) => strategies.map((s) => vaultOwner(w, s))),
];
const rows = owners.flatMap((owner) =>
  assets.map((asset) => {
    const logical = accountOf(owner, asset);
    return {
      logical,
      owner: asset !== 'SOL' && reserveOwners.has(owner) ? MARKET_AUTHORITY : owner,
      key: asset === 'SOL' && owner === accounts.conversion ? MARKET_AUTHORITY : logical,
      mint: asset === 'SOL' ? null : mintOf(asset),
      asset,
    };
  }),
);
function control(state: Market) {
  return {
    issued: (500_000_000_000n - balance(state, accounts.issuer, 'TSLA')).toString(),
    liquidity: balance(state, accounts.conversion, 'SOL').toString(),
    claimed: [...state.claimed],
  };
}
export function setup(state: Market) {
  return {
    genesis: rows.map((r) => ({ ...r, amount: (state.balances.get(r.logical) ?? 0n).toString() })),
    control: control(state),
    vaultProgram: VAULT_PROGRAM,
    marketProgram: MARKET_PROGRAM,
    marketState: MARKET_STATE,
    payer: fixtureAddress('svm-test-fee-payer/4'),
  };
}
export function simulateStep(state: Market, order: Order) {
  const result = applyOrder(state, order);
  return {
    result,
    step: {
      action: order.action,
      instructions: result.instructions,
      control: control(result.state),
      balances: rows.map((r) => (result.state.balances.get(r.logical) ?? 0n).toString()),
    },
  };
}

// The origin has three public fixture wallets and a fixed inventory of accounts.
// Browser checkpoints are simulation inputs. Accept only the known accounts and conserved asset supplies.
export function restore(balances: unknown, claimed: unknown): Market {
  if (
    !Array.isArray(balances) ||
    balances.length > rows.length ||
    !Array.isArray(claimed) ||
    claimed.length > wallets.length ||
    claimed.some((k) => !wallets.includes(k)) ||
    new Set(claimed).size !== claimed.length
  )
    throw new Error('INVALID_CHECKPOINT');
  const known = new Set(rows.map((r) => r.logical));
  const restored = new Map<string, bigint>();
  for (const pair of balances) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !known.has(pair[0]) ||
      restored.has(pair[0]) ||
      typeof pair[1] !== 'string' ||
      !/^(0|[1-9][0-9]{0,19})$/.test(pair[1]) ||
      BigInt(pair[1]) >= 1n << 64n
    )
      throw new Error('INVALID_CHECKPOINT');
    restored.set(pair[0], BigInt(pair[1]));
  }
  const initial = initialMarket();
  for (const asset of assets) {
    const keys = rows.filter((r) => r.asset === asset).map((r) => r.logical);
    if (keys.reduce((s, k) => s + (restored.get(k) ?? 0n) - (initial.balances.get(k) ?? 0n), 0n) !== 0n)
      throw new Error('INVALID_SUPPLY');
  }
  const state = { balances: restored, claimed: new Set<string>(claimed) };
  const paid = balance(initial, accounts.claim, 'AF-USDC') - balance(state, accounts.claim, 'AF-USDC');
  if (paid !== BigInt(claimed.length) * 1_000_000_000n) throw new Error('INVALID_CLAIMS');
  for (const wallet of wallets)
    for (const strategy of strategies) {
      const vault = vaultOwner(wallet, strategy);
      if (balance(state, vault, strategy) !== balance(state, vault, 'AF-USDC'))
        throw new Error('INVALID_VAULT');
    }
  if (BigInt(control(state).issued) < 0n) throw new Error('INVALID_ISSUANCE');
  return state;
}
