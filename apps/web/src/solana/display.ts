import { formatUnits } from '../../../../packages/domain/src/money.ts';
import { decimals, type Asset } from '../../../../packages/solana/src/accounts.ts';
import type { Action, Wallet } from '../../../../packages/solana/src/market.ts';

export const actions: Record<Action, string> = {
  buy: 'Buy PASS',
  sell: 'Sell PASS',
  mint: 'Mint PASS',
  claim: 'Claim credits',
  deposit: 'Deposit',
  withdraw: 'Withdraw',
  stockBuy: 'Buy stock',
  stockSell: 'Sell stock',
  configureExecutor: 'Authorize executor',
  revokeExecutor: 'Revoke executor',
  close: 'Close Vault',
};
export const wallets: Record<Wallet, string> = { alice: 'Alice', bob: 'Bob', launchTester: 'Launch tester' };
export function format(raw: bigint | string, asset: Asset) {
  const n = BigInt(raw);
  const [whole, fraction] = formatUnits((n < 0n ? -n : n).toString(), decimals(asset)).split('.');
  const digits = fraction?.replace(/0+$/, '');
  return (n < 0n ? '−' : '') + BigInt(whole!).toLocaleString('en-US') + (digits ? '.' + digits : '');
}
export const assetName = (asset: Asset) =>
  asset === 'TSLA' || asset === 'AMZN'
    ? asset + ' PASS'
    : asset.startsWith('STOCK-')
      ? asset.slice(6) + ' shares'
      : asset;
const messages: Record<string, string> = {
  ALREADY_CLAIMED: 'This wallet already claimed its test credits.',
  MARKET_CHANGED: 'The market changed in another tab. Review the updated order.',
  TSLA_MINTING: 'TSLA PASS trading opens after public issuance sells out.',
  MINT_CLOSED: 'Public issuance is closed for this strategy.',
  MINT_PRECISION: 'Enter an even number of millionths of a PASS so the cost is an exact AF-USDC amount.',
  INVALID_DECIMAL: 'Enter a positive decimal amount.',
  EXCESS_PRECISION: 'The amount has too many decimal places.',
  U64_RANGE: 'The amount exceeds the Solana balance limit.',
  SVM_MISMATCH: 'The simulator returned a different settlement. Reload the page before retrying.',
  SVM_UNAVAILABLE: 'Local Solana simulation failed. Check that the simulator is running and retry.',
  ZERO_AMOUNT: 'Enter an amount greater than zero.',
  ZERO_OUTPUT: 'The amount is too small to settle.',
  EXECUTOR_PERMISSION: 'This wallet lacks permission for this operation.',
  EXECUTOR_LIMIT: 'This order exceeds the executor mandate.',
  INVALID_GRANT: 'Choose a different executor, positive limits and a slippage cap of 0 to 500 bps.',
  NO_EXECUTOR: 'This Vault has no executor to revoke.',
  GRANT_EXPIRED: 'The grant must expire after the current fixture time.',
  OPEN_POSITION: 'Sell the open stock position before releasing principal or closing this Vault.',
  VAULT_CLOSED: 'This Vault is closed.',
  INVALID_CHECKPOINT: 'The saved market could not be migrated. Its original ledger was preserved.',
  STORAGE_UNAVAILABLE: 'Local storage is unavailable. Reopen this page to retry.',
};
export function explain(error: unknown) {
  const code = error instanceof Error ? error.message : 'STORAGE_UNAVAILABLE';
  return code.startsWith('INSUFFICIENT_')
    ? 'Insufficient ' + assetName(code.slice(13) as Asset) + ' for this operation.'
    : (messages[code] ?? code);
}
