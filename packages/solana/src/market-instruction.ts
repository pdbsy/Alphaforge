import { hexlify } from 'ethers';
import {
  accounts,
  accountOf,
  fixtureAddress,
  mintOf,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  u64,
  type Instruction,
} from './accounts.ts';
import type { Order, Strategy } from './market.ts';

export const MARKET_PROGRAM = fixtureAddress('program/market');
export const MARKET_STATE = fixtureAddress('state/market');
// find_program_address(["market"], MARKET_PROGRAM), independently derived by the program and VM.
export const MARKET_AUTHORITY = '9LZDGrwgss4FDwaKNYeGma1mnHfEZLY7E96MhF6NxRH3';
export const poolOwner = (strategy: Strategy) => fixtureAddress('pool/' + strategy);

export function marketInstruction(order: Order, amount: bigint, output: bigint): Instruction {
  const { wallet, strategy, action } = order;
  if (action !== 'claim' && action !== 'mint' && action !== 'buy' && action !== 'sell')
    throw new Error('INVALID_MARKET_OPERATION');
  const native = order.settlement === 'SOL' && action !== 'claim';
  const swap = action === 'buy' || action === 'sell';
  const owner = accounts[wallet],
    pool = poolOwner(strategy);
  const key = (pubkey: string, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const keys = [
    key(owner, native, true),
    key(MARKET_AUTHORITY, native && swap),
    key(MARKET_STATE, !swap || native),
    key(mintOf('AF-USDC')),
    key(mintOf(strategy)),
    key(accountOf(owner, 'AF-USDC'), true),
    key(accountOf(owner, strategy), true),
    key(TOKEN_PROGRAM),
    key(SYSTEM_PROGRAM),
  ];
  if (action === 'claim') keys.push(key(accountOf(accounts.claim, 'AF-USDC'), true));
  else if (action === 'mint')
    keys.push(
      key(accountOf(accounts.issuer, 'TSLA'), true),
      key(accountOf(accounts.treasury, native ? 'SOL' : 'AF-USDC'), true),
    );
  else {
    keys.push(key(accountOf(pool, 'AF-USDC'), true), key(accountOf(pool, strategy), true));
    if (native) keys.push(key(accountOf(accounts.conversion, 'AF-USDC'), true));
  }
  const data = new Uint8Array(26);
  data[0] = { claim: 0, mint: 1, buy: 2, sell: 3 }[action];
  data[1] = Number(native);
  const view = new DataView(data.buffer);
  view.setBigUint64(2, u64(amount), true);
  view.setBigUint64(10, u64(output), true);
  view.setBigUint64(18, u64(BigInt(order.minOutRaw ?? output)), true);
  return { programId: MARKET_PROGRAM, keys, dataHex: hexlify(data).slice(2) };
}
