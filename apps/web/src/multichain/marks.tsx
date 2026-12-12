import type { NetworkKey } from '../../../../packages/multichain/src/portfolio.ts';

const glyphs = {
  arrow: 'M6 18 18 6M6 6h12v12',
  refresh: 'M21 10a9 9 0 0 0-15-5L3 8m0-5v5h5M3 14a9 9 0 0 0 15 5l3-3m0 5v-5h-5',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  in: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  out: 'M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4',
  wallet: 'M19 8V4H5a2 2 0 0 0 0 4h16v12H5a2 2 0 0 1-2-2V6m18 6h-5v4h5',
  orders: 'M5 3h14v18l-3-2-4 2-4-2-3 2ZM9 8h6m-6 5h4',
  vault:
    'M4 3h16a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM6 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0m11-2v4M6 20v2m12-2v2',
  split: 'M3 12h4c5 0 4-6 9-6h5m-3-3 3 3-3 3M7 12c5 0 4 6 9 6h5m-3-3 3 3-3 3',
  down: 'm6 9 6 6 6-6',
  check: 'm5 12 4 4L19 6',
};
export function Icon({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}

export function Brand() {
  return (
    <div className="brand">
      <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32">
        <path fill="#105c48" d="M1 28 14 3h5l12 25h-7L16.4 11 8 28Z" />
        <path fill="#4eb78b" d="m12 28 5-10 3 6-2 4Z" />
      </svg>
      AlphaForge
    </div>
  );
}

const logos: Record<NetworkKey, string> = {
  bsc: 'M12 1 19 8 16.5 10.5 12 6 7.5 10.5 5 8ZM12 23 5 16 7.5 13.5 12 18 16.5 13.5 19 16ZM1 12l2.5-2.5L6 12l-2.5 2.5ZM9 12l3-3 3 3-3 3ZM18 12l2.5-2.5L23 12l-2.5 2.5Z',
  xlayer: 'M3 3h6v6H3zm12 0h6v6h-6zM9 9h6v6H9zM3 15h6v6H3zm12 0h6v6h-6z',
  solana: 'M6 4h16l-4 4H2ZM2 10h16l4 4H6Zm4 6h16l-4 4H2Z',
  ethereum: 'm12 1 7 11-7 4-7-4Zm0 17 7-4-7 9-7-9Z',
  hyperevm: 'M2 12Q4 0 10 8T18 8Q24 4 22 12T14 16Q10 9 7 16T2 12Z',
  robinhood: 'M4 21 11 6 21 1l-1 6-7 4 6-1-3 6-7 1-4 5Z',
};
export const chainName = {
  bsc: 'BSC',
  xlayer: 'X Layer',
  solana: 'Solana',
  ethereum: 'Ethereum',
  hyperevm: 'HyperEVM',
  robinhood: 'Robinhood',
};
export function Chain({ network }: { network: NetworkKey }) {
  return (
    <svg className={`chain ${network}`} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d={logos[network]} />
    </svg>
  );
}
