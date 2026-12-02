import { decodeBase58, encodeBase58, hexlify, sha256, toBeHex, toUtf8Bytes } from 'ethers';

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export type StockAsset = 'STOCK-TSLA' | 'STOCK-AMZN';
export type Asset = 'SOL' | 'AF-USDC' | 'TSLA' | 'AMZN' | StockAsset;
export const decimals = (asset: Asset) => (asset === 'SOL' ? 9 : 6);

export function address(value: string): string {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
    throw new Error('INVALID_PUBKEY');
  const n = decodeBase58(value);
  if (n >= 1n << 256n || encodeBase58(toBeHex(n, 32)) !== value) throw new Error('INVALID_PUBKEY');
  return value;
}
export function u64(value: bigint): bigint {
  if (value < 0n || value >= 1n << 64n) throw new Error('U64_RANGE');
  return value;
}

// Public labels for pre-initialized local accounts. No private material is derived.
export const fixtureAddress = (label: string) =>
  encodeBase58(sha256(toUtf8Bytes('AlphaForge/Solana/mock/v1/' + label)));
export const accounts = {
  alice: fixtureAddress('wallet/alice/1'),
  bob: fixtureAddress('wallet/bob/1'),
  launchTester: fixtureAddress('wallet/launch-tester/3'),
  issuer: fixtureAddress('issuance/2'),
  treasury: fixtureAddress('subscription-proceeds'),
  claim: fixtureAddress('claim-reserve/4'),
  conversion: fixtureAddress('conversion-reserve/2'),
  allocation: fixtureAddress('amzn-allocation'),
};
export const mintOf = (asset: Exclude<Asset, 'SOL'>) => fixtureAddress('mint/' + asset);
export const accountOf = (owner: string, asset: Asset) =>
  asset === 'SOL' ? address(owner) : fixtureAddress('token-account/' + address(owner) + '/' + asset);

export interface Instruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  dataHex: string;
}
export function transferInstruction(asset: Asset, from: string, to: string, amount: bigint): Instruction {
  const native = asset === 'SOL';
  const bytes = new Uint8Array(native ? 12 : 10);
  const view = new DataView(bytes.buffer);
  if (native)
    view.setUint32(0, 2, true); // SystemInstruction::Transfer
  else {
    bytes[0] = 12;
    bytes[9] = decimals(asset);
  } // SPL TokenInstruction::TransferChecked
  view.setBigUint64(native ? 4 : 1, u64(amount), true);
  const key = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
  const keys = native
    ? [key(address(from), true, true), key(address(to), false, true)]
    : [
        key(accountOf(from, asset), false, true),
        key(mintOf(asset), false, false),
        key(accountOf(to, asset), false, true),
        key(address(from), true, false),
      ];
  return { programId: native ? SYSTEM_PROGRAM : TOKEN_PROGRAM, keys, dataHex: hexlify(bytes).slice(2) };
}
