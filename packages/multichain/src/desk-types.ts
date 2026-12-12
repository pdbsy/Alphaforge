import type { NetworkKey, Strategy, WalletId, Proof, WalletView } from './types.ts';
import type { ExecutorGrant, StockFrameId } from '../../solana/src/market.ts';

export type DeskAction =
  | 'claim'
  | 'mint'
  | 'buy'
  | 'sell'
  | 'stockBuy'
  | 'stockSell'
  | 'configureExecutor'
  | 'revokeExecutor'
  | 'close';
export interface DeskRequest {
  id: string;
  key: string;
  strategy: Strategy;
  action: DeskAction;
  amount: string; // decimal input. "0" for claim, configureExecutor, revokeExecutor, close
  settlement: 'native' | 'AF-USDC';
  revision: number; // network revision, checked on preview and commit
  actor?: WalletId;
  frame?: StockFrameId;
  grant?: ExecutorGrant;
}
export interface DeskPosition {
  cash: number;
  shares: number;
  costBasis: number;
  realizedPnl: number;
  totalBuy: number;
  version: number;
  grant: ExecutorGrant | null;
  closed: boolean;
}
export interface DeskAccount {
  key: string;
  native: number; // 9 decimals. All other numbers in asset fields use 6.
  claimed: boolean;
  TSLA: DeskPosition;
  AMZN: DeskPosition;
}
export interface DeskNetwork {
  network: NetworkKey;
  revision: number;
  frame: StockFrameId;
  mintRemaining: number;
  pools: Record<Strategy, { cash: number; pass: number }>;
}
export interface DeskQuote {
  paid: number;
  paidAsset: string;
  received: number;
  receivedAsset: string;
}
export interface DeskTrade extends DeskQuote {
  request: DeskRequest;
  proof: Proof;
  time: number;
}
export interface DeskView {
  wallets: WalletView[];
  accounts: DeskAccount[];
  networks: DeskNetwork[];
  trades: DeskTrade[]; // newest first
}
