import type { Market, Order } from '../../solana/src/market.ts';
export type Strategy = 'TSLA' | 'AMZN';
export type Amounts = Record<Strategy, number>;
export type Side = 'deposit' | 'withdraw';
export type NetworkKey = 'bsc' | 'xlayer' | 'solana' | 'ethereum' | 'hyperevm' | 'robinhood';
export type WalletId = 'alice' | 'bob' | 'launchTester';

export interface Network {
  key: NetworkKey;
  name: string;
  chainId: number | null;
  native: string;
}
export interface Wallet {
  key: string;
  name: string;
  network: NetworkKey;
  owner: WalletId;
  address: string;
  initialRaw: number;
}
// All amounts are exact, safe integers in millionths. cash and pass exclude pending deposits.
export interface WalletView extends Wallet {
  closed?: Record<Strategy, boolean>;
  cash: number;
  pass: Amounts;
  locked: Amounts;
  reserved: number;
  withdrawable: Amounts;
}
export interface Allocation {
  key: string;
  raw: number;
}
export interface RequestPlan {
  id: string;
  keys: string[];
  amount: string;
  side: Side;
  strategy: Strategy;
  expected?: Allocation[];
}
export interface Proof {
  engine: string;
  units: number;
}
export interface Leg extends Allocation {
  status: 'pending' | 'settled' | 'cancelled';
  proof?: Proof;
}
export interface Plan extends RequestPlan {
  legs: Leg[];
}
export interface View {
  wallets: WalletView[];
  orders: Plan[];
}
// A local VM rebuilds one wallet and strategy using actual settled balances, before reservations.
export type VerifyTrade = (network: NetworkKey, book: Market, order: Order) => Promise<Proof>;
export interface Simulation extends Allocation {
  book?: Market;
  side: Side;
  strategy: Strategy;
  wallet: Wallet;
  cashBefore: number;
  passBefore: number;
  lockedBefore: number;
}
export type Verify = (input: Simulation) => Promise<Proof>;
