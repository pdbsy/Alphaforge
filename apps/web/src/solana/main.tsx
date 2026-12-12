import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { parseUnits, unsigned } from '../../../../packages/domain/src/money.ts';
import { accounts } from '../../../../packages/solana/src/accounts.ts';
import {
  applyOrder,
  balance,
  CASH,
  inputAsset,
  poolOwner,
  serializeVaults,
  settlementSnapshot,
  stockAsset,
  stockFrame,
  stockFrames,
  vaultOwner,
  vaultState,
  type Action,
  type Market,
  type Order,
  type StockFrameId,
  type Strategy,
  type Wallet,
} from '../../../../packages/solana/src/market.ts';
import { isVaultAction } from '../../../../packages/solana/src/vault.ts';
import { actions, assetName, explain, format, wallets } from './display.ts';
import { journal, openJournal, type Book } from './journal.ts';
import './style.css';

const cash = (raw: bigint | string) => format(raw, 'AF-USDC');
const walletOptions = Object.entries(wallets).map(([key, name]) => (
  <option key={key} value={key}>
    {name}
  </option>
));
function metric(label: string, value: string) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
function quote(order: Order, state: Market, result: ReturnType<typeof applyOrder>) {
  const { action, strategy, settlement, wallet } = order;
  const owner = accounts[wallet],
    vault = vaultOwner(owner, strategy);
  if (action === 'configureExecutor')
    return (
      'Allow ' + wallets[order.grant!.executor] + ' to buy and sell ' + strategy + ' shares in this Vault.'
    );
  if (action === 'revokeExecutor') return 'Remove stock trading permission from this Vault’s executor.';
  if (action === 'deposit')
    return 'Lock ' + cash(result.outputRaw) + ' AF-USDC and ' + format(result.outputRaw, strategy) + ' PASS.';
  if (action === 'withdraw' || action === 'close') {
    const released = balance(state, vault, strategy) - balance(result.state, vault, strategy);
    return (
      'Return ' +
      cash(result.outputRaw) +
      ' AF-USDC and ' +
      format(released, strategy) +
      ' ' +
      strategy +
      ' PASS to ' +
      wallets[wallet] +
      '.'
    );
  }
  const receive =
    'Receive ' + format(result.outputRaw, result.outputAsset) + ' ' + assetName(result.outputAsset);
  if (action === 'mint')
    return (
      receive +
      ' · Pay ' +
      format(balance(state, owner, settlement) - balance(result.state, owner, settlement), settlement) +
      ' ' +
      settlement
    );
  if (action === 'stockBuy' || action === 'stockSell')
    return receive + ' in ' + wallets[wallet] + '’s Vault.';
  return receive;
}

function SolanaMarket() {
  const [db, setDb] = useState<IDBDatabase>(),
    [book, setBook] = useState<Book>(),
    [notice, setNotice] = useState('');
  const [wallet, setWallet] = useState<Wallet>('alice'),
    [vaultWallet, setVaultWallet] = useState<Wallet>('alice');
  const [strategy, setStrategy] = useState<Strategy>('AMZN'),
    [action, setAction] = useState<Action>('buy');
  const [settlement, setSettlement] = useState<Order['settlement']>('SOL'),
    [amount, setAmount] = useState('1');
  const [nextFrame, setNextFrame] = useState<StockFrameId>('regular'),
    [busy, setBusy] = useState(false);
  const [executor, setExecutor] = useState<Wallet>('bob'),
    [orderLimit, setOrderLimit] = useState('100');
  const [buyLimit, setBuyLimit] = useState('200'),
    [slippage, setSlippage] = useState('50'),
    [duration, setDuration] = useState('300');

  useEffect(() => {
    let database: IDBDatabase | undefined,
      live = true;
    async function refresh() {
      if (database)
        try {
          const next = await journal(database);
          if (live) setBook((previous) => (previous && previous.revision > next.revision ? previous : next));
        } catch (error) {
          if (live) setNotice(explain(error));
        }
    }
    openJournal(() => {
      if (live) setNotice('Close older market tabs to finish upgrading your ledger.');
    })
      .then(async (opened) => {
        if (!live) {
          opened.close();
          return;
        }
        database = opened;
        setDb(opened);
        setNotice('');
        await refresh();
      })
      .catch((error) => {
        if (live) setNotice(explain(error));
      });
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      database?.close();
      window.removeEventListener('focus', refresh);
    };
  }, []);

  if (!db || !book)
    return (
      <main className="loading" role="status">
        {notice || 'Opening your local market…'}
      </main>
    );
  const state = book.state,
    owner = accounts[wallet],
    vaultAccount = accounts[vaultWallet],
    vault = vaultOwner(vaultAccount, strategy),
    pool = poolOwner(strategy),
    stock = stockAsset(strategy);
  const details = vaultState(state, vaultAccount, strategy),
    shares = balance(state, vault, stock),
    principal = balance(state, vault, strategy),
    vaultCash = balance(state, vault, 'AF-USDC');
  const currentFrame = state.frame!,
    frame = stockFrames.indexOf(nextFrame) >= stockFrames.indexOf(currentFrame) ? nextFrame : currentFrame;
  const mark = stockFrame(strategy, currentFrame),
    marketValue = (shares * mark.price) / CASH;
  const trade = action === 'stockBuy' || action === 'stockSell',
    vaultAction = isVaultAction(action);
  const order: Order = { wallet: vaultAction ? vaultWallet : wallet, strategy, action, settlement, amount };
  let preview: ReturnType<typeof applyOrder> | undefined,
    reason = '';
  try {
    if (vaultAction) {
      order.actor = wallet;
      order.expectedVersion = details.version.toString();
    }
    if (trade) {
      order.frame = frame;
      order.deadline = String(stockFrame(strategy, frame).now + 30n);
    }
    if (action === 'configureExecutor') {
      if (!/^\d{1,3}$/.test(slippage) || !/^[1-9]\d{0,8}$/.test(duration)) throw new Error('INVALID_GRANT');
      order.grant = {
        executor,
        expiresAt: String(mark.now + unsigned(duration)),
        maxOrderCashRaw: parseUnits(orderLimit, 6),
        maxTotalBuyCashRaw: parseUnits(buyLimit, 6),
        maxSlippageBps: Number(slippage),
      };
    }
    if (action === 'revokeExecutor' && !details.grant) throw new Error('NO_EXECUTOR');
    preview = applyOrder(state, order);
  } catch (error) {
    reason = explain(error);
  }

  const remaining = balance(state, accounts.issuer, 'TSLA'),
    minting = strategy === 'TSLA' && remaining > 0n;
  const showAmount = !['claim', 'configureExecutor', 'revokeExecutor', 'close'].includes(action);
  const showSettlement = ['buy', 'sell', 'mint'].includes(action);
  async function submit() {
    if (!db || !book || !preview || busy) return;
    setBusy(true);
    try {
      const checkedOrder = { ...order, minOutRaw: preview.outputRaw };
      const response = await fetch('/api/solana/simulate', {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order: checkedOrder,
          balances: [...state.balances].map(([key, value]) => [key, value.toString()]),
          claimed: [...state.claimed],
          vaults: serializeVaults(state),
          frame: state.frame,
        }),
      }).catch(() => {
        throw new Error('SVM_UNAVAILABLE');
      });
      if (!response.ok) throw new Error('SVM_UNAVAILABLE');
      const verified = await response.json().catch(() => {
        throw new Error('SVM_MISMATCH');
      });
      if (JSON.stringify(verified?.settlement) !== JSON.stringify(settlementSnapshot(preview)))
        throw new Error('SVM_MISMATCH');
      if (!Number.isSafeInteger(verified.computeUnits) || verified.computeUnits <= 0)
        throw new Error('SVM_UNAVAILABLE');
      const next = await journal(db, {
        expected: book.revision,
        order: checkedOrder,
        computeUnits: verified.computeUnits,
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
  return (
    <div className="shell">
      <header>
        <strong className="brand">
          AlphaForge<span> / </span>Solana
        </strong>
        {document.querySelector('meta[name="alphaforge-workshop"]') && (
          <a href="/#/home">返回首页 · 独立账本</a>
        )}
        <span className="local">
          <i />
          Local simulation
        </span>
      </header>
      <main>
        <section className="title">
          <div>
            <h1>Strategy market</h1>
            <p>Trade strategy PASS and manage simulated stock positions in your Vault.</p>
          </div>
          <label>
            Fixture wallet
            <select
              value={wallet}
              disabled={busy}
              onChange={(e) => {
                const selected = e.target.value as Wallet;
                setWallet(selected);
                setVaultWallet(selected);
                setExecutor(selected === 'bob' ? 'alice' : 'bob');
                setNotice('');
              }}
            >
              {walletOptions}
            </select>
          </label>
        </section>
        <section className="wallet" aria-label="Wallet balances">
          <dl>
            {metric('SOL balance', format(balance(state, owner, 'SOL'), 'SOL'))}
            {metric('AF-USDC balance', cash(balance(state, owner, 'AF-USDC')))}
            {metric(strategy + ' PASS available', format(balance(state, owner, strategy), strategy))}
            {metric(
              strategy + ' PASS locked',
              format(balance(state, vaultOwner(owner, strategy), strategy), strategy),
            )}
          </dl>
        </section>
        <section className="grid">
          <div className="strategy-column">
            <article className="market">
              <h2>Strategies</h2>
              <div className="tabs" aria-label="Select strategy">
                {(['AMZN', 'TSLA'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={busy}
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
                {metric('PASS in liquidity pool', format(balance(state, pool, strategy), strategy))}
                {metric('AF-USDC in liquidity pool', cash(balance(state, pool, 'AF-USDC')))}
                {minting && metric('PASS left at 0.5 AF-USDC', format(remaining, 'TSLA'))}
                {metric('Swap fee', '0.30%')}
                {metric('Fixture reference', '100 AF-USDC / SOL')}
              </dl>
            </article>
            <article className="position" aria-label="Stock position">
              <div className="position-title">
                <h2>{strategy} Vault</h2>
                <label>
                  Vault owner
                  <select
                    value={vaultWallet}
                    disabled={busy}
                    onChange={(e) => {
                      setVaultWallet(e.target.value as Wallet);
                      setNotice('');
                    }}
                  >
                    {walletOptions}
                  </select>
                </label>
              </div>
              <p className="holding">
                {format(shares, stock)}{' '}
                <span>
                  {strategy} {shares === CASH ? 'share' : 'shares'}
                </span>
              </p>
              <dl className="rows">
                {metric('Vault status', details.closed ? 'Closed' : 'Open')}
                {metric('Current stock mark', cash(mark.price) + ' AF-USDC · ' + currentFrame)}
                {metric('Stock market value', cash(marketValue) + ' AF-USDC')}
                {metric('Stock cost basis', cash(details.costBasis) + ' AF-USDC')}
                {metric('Unrealized P&L', cash(marketValue - details.costBasis) + ' AF-USDC')}
                {metric('Realized P&L', cash(details.realizedPnl) + ' AF-USDC')}
                {metric('Vault cash', cash(vaultCash) + ' AF-USDC')}
                {metric('Locked PASS', format(principal, strategy) + ' ' + strategy + ' PASS')}
                {metric(
                  'Withdrawable profit',
                  cash(vaultCash > principal ? vaultCash - principal : 0n) + ' AF-USDC',
                )}
                {metric(
                  'Executor',
                  details.grant
                    ? wallets[details.grant.executor] +
                        (BigInt(details.grant.expiresAt) <= mark.now ? ' · expired' : '')
                    : 'None',
                )}
                {details.grant && (
                  <>
                    {metric('Per-order limit', cash(details.grant.maxOrderCashRaw) + ' AF-USDC')}
                    {metric(
                      'Purchases / grant limit',
                      cash(details.totalBuy) + ' / ' + cash(details.grant.maxTotalBuyCashRaw) + ' AF-USDC',
                    )}
                    {metric('Slippage cap', details.grant.maxSlippageBps + ' bps')}
                    {metric(
                      'Grant expires',
                      new Date(Number(details.grant.expiresAt) * 1000).toUTCString() + ' (fixture time)',
                    )}
                  </>
                )}
              </dl>
            </article>
          </div>
          <article className="ticket">
            <h2>Order ticket</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
              onChange={() => setNotice('')}
            >
              <fieldset disabled={busy}>
                <label>
                  Operation
                  <select value={action} onChange={(e) => setAction(e.target.value as Action)}>
                    {Object.entries(actions).map(([key, val]) => (
                      <option key={key} value={key}>
                        {val}
                      </option>
                    ))}
                  </select>
                </label>
                {vaultAction && (
                  <p>
                    {wallets[wallet]} acting on {wallets[vaultWallet]}’s {strategy} Vault
                  </p>
                )}
                {showSettlement && (
                  <label>
                    Settlement asset
                    <select
                      value={settlement}
                      onChange={(e) => setSettlement(e.target.value as Order['settlement'])}
                    >
                      <option>SOL</option>
                      <option>AF-USDC</option>
                    </select>
                  </label>
                )}
                {trade && (
                  <label>
                    Stock price scenario
                    <select value={frame} onChange={(e) => setNextFrame(e.target.value as StockFrameId)}>
                      {stockFrames.map((id, index) => (
                        <option key={id} value={id} disabled={index < stockFrames.indexOf(currentFrame)}>
                          {id} · {cash(stockFrame(strategy, id).price)} AF-USDC / share
                        </option>
                      ))}
                    </select>
                    <small>
                      The selected price takes effect across both strategies when the order settles.
                    </small>
                  </label>
                )}
                {showAmount && (
                  <label>
                    Amount ({assetName(inputAsset(order))})
                    <input
                      inputMode="decimal"
                      maxLength={40}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </label>
                )}
                {action === 'configureExecutor' && (
                  <>
                    <label>
                      Executor wallet
                      <select value={executor} onChange={(e) => setExecutor(e.target.value as Wallet)}>
                        {walletOptions}
                      </select>
                    </label>
                    <label>
                      Per-order limit (AF-USDC)
                      <input
                        inputMode="decimal"
                        value={orderLimit}
                        maxLength={40}
                        onChange={(e) => setOrderLimit(e.target.value)}
                      />
                    </label>
                    <label>
                      Total buy limit (AF-USDC)
                      <input
                        inputMode="decimal"
                        value={buyLimit}
                        maxLength={40}
                        onChange={(e) => setBuyLimit(e.target.value)}
                      />
                    </label>
                    <label>
                      Slippage cap (bps)
                      <input
                        inputMode="numeric"
                        maxLength={3}
                        value={slippage}
                        onChange={(e) => setSlippage(e.target.value)}
                      />
                    </label>
                    <label>
                      Grant duration (fixture seconds)
                      <input
                        inputMode="numeric"
                        maxLength={9}
                        value={duration}
                        onChange={(e) => setDuration(e.target.value)}
                      />
                    </label>
                  </>
                )}
                <p className="quote">{preview ? quote(order, state, preview) : reason}</p>
                <button className="primary" type="submit" disabled={!preview || busy}>
                  {busy ? 'Simulating…' : 'Simulate ' + actions[action].toLowerCase()}
                </button>
              </fieldset>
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
                      {wallets[r.order.wallet]} · {r.order.strategy}
                      {r.order.actor &&
                        r.order.actor !== r.order.wallet &&
                        ' · via ' + wallets[r.order.actor]}{' '}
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
      </main>
      <footer>
        Wallet <code>{owner}</code> · Browser-local ledger · Unsigned instructions
      </footer>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<SolanaMarket />);
