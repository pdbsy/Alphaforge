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
import type { Strategy } from './market.ts';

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
export function vaultInstruction(
  owner: string,
  strategy: Strategy,
  action: 'deposit' | 'withdraw',
  amount: bigint,
): Instruction {
  const pda = vaultOwner(owner, strategy);
  const data = new Uint8Array(9);
  data[0] = action === 'deposit' ? 0 : 1;
  new DataView(data.buffer).setBigUint64(1, u64(amount), true);
  const key = (pubkey: string, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
  return {
    programId: VAULT_PROGRAM,
    dataHex: hexlify(data).slice(2),
    keys: [
      key(owner, true),
      key(pda),
      key(mintOf('AF-USDC')),
      key(mintOf(strategy)),
      key(accountOf(owner, 'AF-USDC'), false, true),
      key(accountOf(owner, strategy), false, true),
      key(accountOf(pda, 'AF-USDC'), false, true),
      key(accountOf(pda, strategy), false, true),
      key(TOKEN_PROGRAM),
    ],
  };
}
