import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { accounts, decimals, type Asset } from '../../../../packages/solana/src/accounts.ts';
import {
  applyOrder,
  settlementSnapshot,
  balance,
  inputAsset,
  poolOwner,
  vaultOwner,
  type Action,
  type Order,
  type Strategy,
  type Wallet,
} from '../../../../packages/solana/src/market.ts';
import { formatUnits } from '../../../../packages/domain/src/money.ts';
import { journal, openJournal, type Book } from './journal.ts';
import './style.css';

const actions: Record<Action, string> = {
  buy: 'Buy',
  sell: 'Sell',
  mint: 'Mint',
  deposit: 'Deposit',
  withdraw: 'Withdraw',
  claim: 'Claim credits',
};
const wallets: Record<Wallet, string> = { alice: 'Alice', bob: 'Bob', launchTester: 'Launch tester' };
const format = (raw: bigint | string, asset: Asset) => {
  const [whole, fraction] = formatUnits(raw.toString(), decimals(asset)).split('.');
  return BigInt(whole!).toLocaleString('en-US') + (fraction ? '.' + fraction : '');
};
const assetName = (asset: Asset) => (asset === 'AMZN' || asset === 'TSLA' ? asset + ' PASS' : asset);
const messages: Record<string, string> = {
  ALREADY_CLAIMED: 'This wallet already claimed its test credits.',
  MARKET_CHANGED: 'The market changed in another tab. Review the updated order.',
  TSLA_MINTING: 'TSLA trading opens after public issuance sells out.',
  MINT_CLOSED: 'Public issuance is closed for this strategy.',
  MINT_PRECISION: 'Enter an even number of millionths of a PASS so the cost is an exact AF-USDC amount.',
  INVALID_DECIMAL: 'Enter a positive decimal amount.',
  EXCESS_PRECISION: 'The amount has too many decimal places.',
  U64_RANGE: 'The amount exceeds the Solana balance limit.',
  SVM_MISMATCH: 'The simulator returned a different settlement. Reload the page before retrying.',
  SVM_UNAVAILABLE: 'Local Solana simulation failed. Check that the simulator is running and retry.',
  ZERO_AMOUNT: 'Enter an amount greater than zero.',
  ZERO_OUTPUT: 'The amount is too small to settle.',
};
function explain(error: unknown) {
  const code = error instanceof Error ? error.message : 'STORAGE_UNAVAILABLE';
  return code.startsWith('INSUFFICIENT_')
    ? 'Insufficient ' + assetName(code.slice(13) as Asset) + ' for this operation.'
    : (messages[code] ?? code);
}
function SolanaMarket() {
  const [db, setDb] = useState<IDBDatabase>(),
    [book, setBook] = useState<Book>(),
    [notice, setNotice] = useState('');
  const [wallet, setWallet] = useState<Wallet>('alice'),
    [strategy, setStrategy] = useState<Strategy>('AMZN');
  const [action, setAction] = useState<Action>('buy'),
    [settlement, setSettlement] = useState<Order['settlement']>('SOL');
  const [amount, setAmount] = useState('1'),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let database: IDBDatabase | undefined,
      live = true;
    async function refresh() {
      if (database)
        try {
          const next = await journal(database);
          if (live) setBook(next);
        } catch (error) {
          if (live) setNotice(explain(error));
        }
    }
    openJournal()
      .then(async (opened) => {
        if (!live) {
          opened.close();
          return;
        }
        database = opened;
        setDb(opened);
        await refresh();
      })
      .catch((e) => setNotice(explain(e)));
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      database?.close();
      window.removeEventListener('focus', refresh);
    };
  }, []);
  if (!db || !book)
    return (
      <div className="loading" role="status">
        {notice || 'Opening your local market…'}
      </div>
    );
  const owner = accounts[wallet],
    vault = vaultOwner(owner, strategy),
    pool = poolOwner(strategy);
  const order: Order = { wallet, strategy, action, settlement, amount };
  let preview: ReturnType<typeof applyOrder> | undefined,
    reason = '';
  try {
    preview = applyOrder(book.state, order);
  } catch (error) {
    reason = explain(error);
  }
  const showSettlement = ['buy', 'sell', 'mint'].includes(action);
  const remaining = balance(book.state, accounts.issuer, 'TSLA');
  const minting = strategy === 'TSLA' && remaining > 0n;
  const unit = assetName(inputAsset(order));
  const available = balance(book.state, owner, strategy);
  async function submit() {
    if (!db || !book || !preview || busy) return;
    setBusy(true);
    try {
      const checkedOrder = { ...order, minOutRaw: preview.outputRaw };
      const response = await fetch('/api/solana/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order: checkedOrder,
          balances: [...book.state.balances].map(([key, value]) => [key, value.toString()]),
          claimed: [...book.state.claimed],
        }),
      }).catch(() => {
        throw new Error('SVM_UNAVAILABLE');
      });
      if (!response.ok) throw new Error('SVM_UNAVAILABLE');
      const { computeUnits, settlement } = await response.json();
      if (JSON.stringify(settlement) !== JSON.stringify(settlementSnapshot(preview)))
        throw new Error('SVM_MISMATCH');
      if (!Number.isSafeInteger(computeUnits) || computeUnits <= 0) throw new Error('SVM_UNAVAILABLE');
      const next = await journal(db, {
        expected: book.revision,
        order: checkedOrder,
        computeUnits,
      });
      setBook(next);
      setNotice('Recorded simulation #' + next.revision + '.');
    } catch (error) {
      setNotice(explain(error));
      try {
        setBook(await journal(db));
      } catch {
        setNotice('Local storage is unavailable.');
      }
    } finally {
      setBusy(false);
    }
  }
  const metric = (label: string, value: string) => (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <div className="shell">
      <header>
        <strong className="brand">
          AlphaForge<span> / </span>Solana
        </strong>
        <span className="local">
          <i />
          Local simulation
        </span>
      </header>
      <section className="title">
        <div>
          <h1>Strategy market</h1>
          <p>Trade strategy PASS and manage a cash Vault with simulated Solana accounts.</p>
        </div>
        <label>
          Fixture wallet
          <select
            value={wallet}
            onChange={(e) => {
              setWallet(e.target.value as Wallet);
              setNotice('');
            }}
          >
            {Object.entries(wallets).map(([key, val]) => (
              <option key={key} value={key}>
                {val}
              </option>
            ))}
          </select>
        </label>
      </section>
      <div className="wallet">
        <dl>
          {metric('SOL balance', format(balance(book.state, owner, 'SOL'), 'SOL'))}
          {metric('AF-USDC balance', format(balance(book.state, owner, 'AF-USDC'), 'AF-USDC'))}
          {metric(strategy + ' PASS available', format(available, strategy))}
          {metric('Vault principal · AF-USDC', format(balance(book.state, vault, 'AF-USDC'), 'AF-USDC'))}
        </dl>
      </div>
      <section className="grid">
        <article className="market">
          <h2>Strategies</h2>
          <div className="tabs" aria-label="Select strategy">
            {(['AMZN', 'TSLA'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={s === strategy}
                onClick={() => {
                  setStrategy(s);
                  setNotice('');
                }}
              >
                {s} PASS
              </button>
            ))}
          </div>
          <h3>All in {strategy}</h3>
          <p>{minting ? 'Public issuance' : 'Trading open'}</p>
          <dl className="rows">
            {metric('PASS in liquidity pool', format(balance(book.state, pool, strategy), strategy))}
            {metric('AF-USDC in liquidity pool', format(balance(book.state, pool, 'AF-USDC'), 'AF-USDC'))}
            {minting && metric('PASS left at 0.5 AF-USDC', format(remaining, 'TSLA'))}
            {metric('Swap fee', '0.30%')}
            {metric('Fixture reference', '100 AF-USDC / SOL')}
            {metric('Locked in your Vault', format(balance(book.state, vault, strategy), strategy) + ' PASS')}
          </dl>
        </article>
        <article className="ticket">
          <h2>Order ticket</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label>
              Operation
              <select
                value={action}
                onChange={(e) => {
                  setAction(e.target.value as Action);
                  setNotice('');
                }}
              >
                {Object.entries(actions).map(([key, val]) => (
                  <option value={key} key={key}>
                    {val}
                  </option>
                ))}
              </select>
            </label>
            {showSettlement && (
              <label>
                Settlement asset
                <select
                  value={settlement}
                  onChange={(e) => {
                    setSettlement(e.target.value as Order['settlement']);
                    setNotice('');
                  }}
                >
                  <option>SOL</option>
                  <option>AF-USDC</option>
                </select>
              </label>
            )}
            {action !== 'claim' && (
              <label>
                Amount ({unit})
                <input
                  inputMode="decimal"
                  maxLength={40}
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setNotice('');
                  }}
                />
              </label>
            )}
            <p className="quote">
              {reason ||
                (preview &&
                  (action === 'deposit' || action === 'withdraw'
                    ? (action === 'deposit' ? 'Lock ' : 'Release ') +
                      format(preview.outputRaw, strategy) +
                      ' PASS alongside the same amount of AF-USDC.'
                    : action === 'mint'
                      ? 'Receive ' +
                        format(preview.outputRaw, strategy) +
                        ' PASS · Pay ' +
                        format(
                          balance(book.state, owner, settlement) - balance(preview.state, owner, settlement),
                          settlement,
                        ) +
                        ' ' +
                        settlement
                      : 'Receive ' +
                        format(preview.outputRaw, preview.outputAsset) +
                        ' ' +
                        assetName(preview.outputAsset)))}
            </p>
            <button className="primary" disabled={!!reason || busy} type="submit">
              Simulate {actions[action].toLowerCase()}
            </button>
            <p className="feedback" role="status">
              {notice}
            </p>
          </form>
        </article>
      </section>
      <section className="activity">
        <h2>Recent simulations</h2>
        {book.receipts.length === 0 ? (
          <p>Your local instruction receipts will appear here.</p>
        ) : (
          <ol>
            {book.receipts.map((r) => (
              <li key={r.sequence}>
                <details>
                  <summary>
                    <strong>
                      #{r.sequence} · {actions[r.order.action]}
                    </strong>{' '}
                    {wallets[r.order.wallet]} · {r.order.strategy}{' '}
                    <span>
                      {r.instructions.length} {r.instructions.length === 1 ? 'instruction' : 'instructions'}
                    </span>
                  </summary>
                  {r.computeUnits !== undefined && (
                    <p>LiteSVM · {r.computeUnits.toLocaleString()} compute units</p>
                  )}
                  <pre>{JSON.stringify(r.instructions, null, 2)}</pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>
      <footer>
        Wallet <code>{owner}</code> · Browser-local ledger · Unsigned instructions
      </footer>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<SolanaMarket />);
