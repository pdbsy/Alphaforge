import { hexlify } from 'ethers';
import {
  accounts,
  accountOf,
  fixtureAddress,
  mintOf,
  TOKEN_PROGRAM,
  u64,
  type Instruction,
} from './accounts.ts';
import type { Order, Strategy } from './market.ts';
import type { StockAsset } from './accounts.ts';

export const VAULT_PROGRAM = fixtureAddress('program/cash-vault');
// Canonical find_program_address(["vault", wallet, PASS mint], VAULT_PROGRAM) for the three public fixtures.
// The native program derives the PDA on every call, independently of this fixture lookup.
const authorities: Record<string, Record<Strategy, string>> = {
  [accounts.alice]: {
    TSLA: 'ByTMDfKDDeanmis2ucYsMzYCY5tnQ6rL5aPymaytp2d6',
    AMZN: '6uhYHBCAS4gobZV2VJqwHNkH9CSgg4ByrUhmN8zV7JEH',
  },
  [accounts.bob]: {
    TSLA: 'J1AZQ7mi28K4zFmYS9CXSByw3FkZRYo6qXMtFXqw2r9g',
    AMZN: 'AHxm8PRUjMUMT2svzv64rgRChzjgNmtXBKyoAxFpWWsH',
  },
  [accounts.launchTester]: {
    TSLA: 'FYH8C8U61pe1Z5dWxzmekeWYtFZdP6VsSp7xkeQfWuTi',
    AMZN: '2TcoaBdj4pavwMoZ56iEWViaaEsBPZSxWdeAxNMyHj5E',
  },
};
export function vaultOwner(owner: string, strategy: Strategy) {
  const authority = authorities[owner]?.[strategy];
  if (!authority) throw new Error('UNKNOWN_FIXTURE_VAULT');
  return authority;
}

// Program-derived addresses for the local pre-initialized accounts, verified by the SBF program.
const stateAddresses: Record<string, Record<Strategy, string>> = {
  [accounts.alice]: {
    TSLA: 'BQq2wsFRPWKgNzR5zKd1EM4Qti8uHqhXycwGgKTGmd8',
    AMZN: '4wJZMfCVjnnpZdxVsX8gcnq3hVAdSLjuVEYduRnJeVXh',
  },
  [accounts.bob]: {
    TSLA: '4SiNMPf5GLJ3RKmjFP27URFXTKAorxSHzbNA5uShiaK7',
    AMZN: '5D4Pe4DyKAAizQLbh875uL61GhhYA3RUeWPvw5Z7Se8D',
  },
  [accounts.launchTester]: {
    TSLA: '7pvQQmPCjjFP85y7nHHvRiV6mTjWE4VFffAVj3sc6fxV',
    AMZN: 'G59GsiiGAwvmUWW1pTgWghQ1FPtrakXDj3M8r3ywueDM',
  },
};
const reserves = {
  TSLA: 'APxg3xTP8TCaiSHjR6HrErjwPLPgJR1Z8QkGdYfQo7Cx',
  AMZN: 'EC2Y4LTTy1o87d8b3rNhPW4mf7UdbJzgTHuu44bM8S3j',
};
const feeds = {
  TSLA: 'CyLVYbDZdnz7mrNoCRwjhB9wRNBR7UFpszfn6Y94RCTK',
  AMZN: '4XxAdNQjbxbHxWR4wRL5vmuYCTxYB8KZWqEFbgorDXpM',
};

export const stockReserve = (strategy: Strategy) => reserves[strategy];
export const stockFeedAddress = (strategy: Strategy) => feeds[strategy];
export const stockAsset = (strategy: Strategy): StockAsset =>
  strategy === 'TSLA' ? 'STOCK-TSLA' : 'STOCK-AMZN';
export function vaultStateAddress(owner: string, strategy: Strategy) {
  const key = stateAddresses[owner]?.[strategy];
  if (!key) throw new Error('UNKNOWN_FIXTURE_VAULT');
  return key;
}
const opcodes = {
  deposit: 0,
  withdraw: 1,
  stockBuy: 2,
  stockSell: 3,
  close: 4,
  configureExecutor: 5,
  revokeExecutor: 6,
} as const;
export type VaultAction = keyof typeof opcodes;
export const isVaultAction = (action: string): action is VaultAction => Object.hasOwn(opcodes, action);

// The transaction contains one Vault instruction. The native program derives both custody
// authorities and performs the two token transfers via CPI atomically.
export function vaultOrderInstruction(order: Order, words: bigint[]): Instruction {
  const { strategy, action } = order;
  if (!isVaultAction(action)) throw new Error('INVALID_VAULT_OPERATION');
  const trade = action === 'stockBuy' || action === 'stockSell';
  const owner = accounts[order.wallet],
    pda = vaultOwner(owner, strategy),
    stock = stockAsset(strategy);
  const key = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
  const keys = [
    key(owner, !trade),
    key(pda),
    key(mintOf('AF-USDC')),
    key(mintOf(strategy)),
    key(accountOf(owner, 'AF-USDC'), false, true),
    key(accountOf(owner, strategy), false, true),
    key(accountOf(pda, 'AF-USDC'), false, true),
    key(accountOf(pda, strategy), false, true),
    key(TOKEN_PROGRAM),
    key(mintOf(stock)),
    key(accountOf(pda, stock), false, true),
    key(vaultStateAddress(owner, strategy), false, true),
  ];
  if (trade) {
    const reserve = stockReserve(strategy);
    keys.push(
      key(reserve),
      key(accountOf(reserve, 'AF-USDC'), false, true),
      key(accountOf(reserve, stock), false, true),
      key(stockFeedAddress(strategy)),
      key(accounts[order.actor ?? order.wallet], true),
    );
  } else if (action === 'configureExecutor') {
    if (!order.grant) throw new Error('INVALID_GRANT');
    keys.push(key(accounts[order.grant.executor]));
  }
  const bytes = new Uint8Array(1 + words.length * 8);
  bytes[0] = opcodes[action];
  const view = new DataView(bytes.buffer);
  words.forEach((word, i) => view.setBigUint64(1 + i * 8, u64(word), true));
  return { programId: VAULT_PROGRAM, dataHex: hexlify(bytes).slice(2), keys };
}

// Preserve the original cash-only instruction-construction API for existing callers.
export function vaultInstruction(
  owner: string,
  strategy: Strategy,
  action: 'deposit' | 'withdraw',
  amount: bigint,
) {
  const wallet = (['alice', 'bob', 'launchTester'] as const).find((key) => accounts[key] === owner);
  if (!wallet) throw new Error('UNKNOWN_FIXTURE_VAULT');
  return vaultOrderInstruction({ wallet, strategy, action, settlement: 'AF-USDC', amount: '0' }, [amount]);
}
