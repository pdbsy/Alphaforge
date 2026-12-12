import { unsigned } from '../../domain/src/money.ts';
import { accountOf, accounts, u64, type Asset } from '../../solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  initialMarket,
  inputAsset,
  poolOwner,
  stockAsset,
  stockFrames,
  vaultOwner,
  vaultState,
  type Market,
  type Order,
} from '../../solana/src/market.ts';
import type { DeskAccount, DeskNetwork, DeskPosition, DeskQuote, DeskRequest } from './desk-types.ts';
import { networks, wallets, type NetworkKey, type Strategy, type WalletView } from './portfolio.ts';

function sources(network: NetworkKey) {
  const group = wallets.filter((w) => w.network === network);
  if (!group.length) throw Error('INVALID_NETWORK');
  return group;
}

export function initializeBook(network: NetworkKey): Market {
  const book = initialMarket();
  function move(asset: Asset, from: string, to: string, amount: bigint) {
    book.balances.set(accountOf(from, asset), u64(balance(book, from, asset) - amount));
    book.balances.set(accountOf(to, asset), u64(balance(book, to, asset) + amount));
  }
  // Redistribute existing fixtures. Each network owns a separate, supply-preserving book.
  move('AF-USDC', accounts.launchTester, accounts.treasury, balance(book, accounts.launchTester, 'AF-USDC'));
  for (const { owner, initialRaw } of sources(network)) {
    const amount = BigInt(initialRaw);
    move('AF-USDC', accounts.treasury, accounts[owner], amount);
    move('TSLA', accounts.issuer, accounts[owner], amount);
    move('AMZN', accounts.allocation, accounts[owner], amount);
  }
  return book;
}

function exact(n: bigint, signed = false) {
  const value = Number(n);
  if (!Number.isSafeInteger(value) || (!signed && n < 0n)) throw Error('INVALID_DESK_AMOUNT');
  return value;
}

function checkRevision(revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw Error('INVALID_REVISION');
}

type DeskWallet = WalletView & { closed: Record<Strategy, boolean> };

export function describeBook(
  network: NetworkKey,
  book: Market,
  revision: number,
): {
  network: DeskNetwork;
  accounts: DeskAccount[];
  wallets: DeskWallet[];
} {
  checkRevision(revision);
  if (!book.frame || !stockFrames.includes(book.frame)) throw Error('INVALID_STOCK_FRAME');
  const units = (owner: string, asset: Asset) => exact(balance(book, owner, asset));
  function pool(strategy: Strategy) {
    const owner = poolOwner(strategy);
    return { cash: units(owner, 'AF-USDC'), pass: units(owner, strategy) };
  }
  function position(owner: string, strategy: Strategy): DeskPosition {
    const vault = vaultOwner(owner, strategy);
    const state = vaultState(book, owner, strategy);
    return {
      cash: units(vault, 'AF-USDC'),
      shares: units(vault, stockAsset(strategy)),
      costBasis: exact(state.costBasis),
      realizedPnl: exact(state.realizedPnl, true),
      totalBuy: exact(state.totalBuy),
      version: exact(state.version),
      grant: state.grant && { ...state.grant },
      closed: state.closed,
    };
  }
  function available(p: DeskPosition, locked: number) {
    // While shares remain, only cash in excess of principal may leave the Vault.
    if (p.closed) return 0;
    return p.shares ? Math.max(0, p.cash - locked) : p.cash;
  }
  const details: DeskAccount[] = [];
  const rows: DeskWallet[] = [];
  for (const wallet of sources(network)) {
    const owner = accounts[wallet.owner];
    const TSLA = position(owner, 'TSLA');
    const AMZN = position(owner, 'AMZN');
    details.push({
      key: wallet.key,
      native: units(owner, 'SOL'),
      claimed: book.claimed.has(owner),
      TSLA,
      AMZN,
    });
    const locked = {
      TSLA: units(vaultOwner(owner, 'TSLA'), 'TSLA'),
      AMZN: units(vaultOwner(owner, 'AMZN'), 'AMZN'),
    };
    rows.push({
      ...wallet,
      cash: units(owner, 'AF-USDC'),
      reserved: 0,
      pass: { TSLA: units(owner, 'TSLA'), AMZN: units(owner, 'AMZN') },
      locked,
      withdrawable: { TSLA: available(TSLA, locked.TSLA), AMZN: available(AMZN, locked.AMZN) },
      closed: { TSLA: TSLA.closed, AMZN: AMZN.closed },
    });
  }
  return {
    network: {
      network,
      revision,
      frame: book.frame,
      mintRemaining: units(accounts.issuer, 'TSLA'),
      pools: { TSLA: pool('TSLA'), AMZN: pool('AMZN') },
    },
    accounts: details,
    wallets: rows,
  };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const required = ['id', 'key', 'strategy', 'action', 'amount', 'settlement', 'revision'];
const grantKeys = ['executor', 'expiresAt', 'maxOrderCashRaw', 'maxTotalBuyCashRaw', 'maxSlippageBps'];
function fields(value: object, keys: string[], optional: string[] = []) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    keys.every((k) => Object.hasOwn(value, k)) &&
    Reflect.ownKeys(value).every((k) => typeof k === 'string' && (keys.includes(k) || optional.includes(k)))
  );
}

function toOrder(q: DeskRequest) {
  if (
    !fields(q, required, ['actor', 'frame', 'grant']) ||
    typeof q.id !== 'string' ||
    !uuid.test(q.id) ||
    !['TSLA', 'AMZN'].includes(q.strategy) ||
    !['native', 'AF-USDC'].includes(q.settlement) ||
    typeof q.amount !== 'string' ||
    q.amount.length > 24
  )
    throw Error('INVALID_REQUEST');
  checkRevision(q.revision);
  const wallet = wallets.find((w) => w.key === q.key);
  if (!wallet) throw Error('INVALID_WALLET');
  const { action, amount, strategy } = q;
  const swap = action === 'mint' || action === 'buy' || action === 'sell';
  const stock = action === 'stockBuy' || action === 'stockSell';
  if (!swap && !stock && !['claim', 'close', 'configureExecutor', 'revokeExecutor'].includes(action))
    throw Error('INVALID_ACTION');
  if (!swap && q.settlement !== 'AF-USDC') throw Error('INVALID_SETTLEMENT');
  if (!swap && !stock && amount !== '0') throw Error('INVALID_AMOUNT');

  const order: Order = {
    wallet: wallet.owner,
    strategy,
    action,
    amount,
    settlement: q.settlement === 'native' ? 'SOL' : 'AF-USDC',
  };
  if (Object.hasOwn(q, 'actor')) {
    if (!q.actor || !wallets.some((w) => w.network === wallet.network && w.owner === q.actor))
      throw Error('INVALID_ACTOR');
    order.actor = q.actor;
  }
  if (Object.hasOwn(q, 'frame')) {
    if (!stock || !q.frame || !stockFrames.includes(q.frame)) throw Error('INVALID_STOCK_FRAME');
    order.frame = q.frame;
  }
  if (action === 'configureExecutor') {
    const { grant } = q;
    if (!Object.hasOwn(q, 'grant') || !grant || !fields(grant, grantKeys)) throw Error('INVALID_GRANT');
    for (const n of [grant.expiresAt, grant.maxOrderCashRaw, grant.maxTotalBuyCashRaw]) exact(unsigned(n));
    order.grant = { ...grant };
  } else if (Object.hasOwn(q, 'grant')) throw Error('INVALID_GRANT');
  const network = networks.find((n) => n.key === wallet.network);
  if (!network) throw Error('INVALID_NETWORK');
  return { order, native: network.native };
}

export function runDesk(
  book: Market,
  request: DeskRequest,
): { order: Order; result: ReturnType<typeof applyOrder>; quote: DeskQuote } {
  const { order, native } = toOrder(request);
  const { action, strategy } = order;
  const owner = accounts[order.wallet];
  if (action === 'revokeExecutor' && !vaultState(book, owner, strategy).grant) throw Error('NO_EXECUTOR');
  // The engine enforces input precision, permissions, grant limits and monotonic market frames.
  const result = applyOrder(book, order);
  const label = (asset: Asset) => (asset === 'SOL' ? native : asset);
  const payer = action === 'stockBuy' || action === 'stockSell' ? vaultOwner(owner, strategy) : owner;
  const asset = action === 'mint' ? order.settlement : inputAsset(order);
  const debit = balance(book, payer, asset) - balance(result.state, payer, asset);
  const quote = {
    paid: exact(debit > 0n ? debit : 0n),
    paidAsset: label(asset),
    received: exact(BigInt(result.outputRaw)),
    receivedAsset: label(result.outputAsset),
  };
  return { order, result, quote };
}
