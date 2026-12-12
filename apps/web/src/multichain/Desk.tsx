import { MarketHistory } from './MarketHistory.tsx';
import { stockFrame } from '../../../../packages/solana/src/stock.ts';
import type { DeskNetwork, DeskPosition, DeskTrade } from '../../../../packages/multichain/src/desk-types.ts';
import { wallets, type Strategy, type WalletView } from '../../../../packages/multichain/src/portfolio.ts';
import { chainName } from './marks.tsx';
import { short } from './model.ts';
import { actions, settlementText, frames, nativeOf, units, useDesk } from './DeskClient.ts';
import { DeskTicket } from './DeskTicket.tsx';
import './desk.css';

const strategies = ['TSLA', 'AMZN'] as const;
const tradeLink = (strategy: Strategy) => '/#/trade/' + strategy.toLowerCase();
const vaultLink = (strategy: Strategy) => '/multichain.html?strategy=' + strategy + '#ticket';

function Pool({ strategy, network }: { strategy: Strategy; network: DeskNetwork }) {
  const { cash, pass } = network.pools[strategy];
  const minting = strategy === 'TSLA' && network.mintRemaining > 0;
  const price = pass ? units((BigInt(cash) * 1_000_000n) / BigInt(pass)) : '—';
  return (
    <div className="afd-card" data-testid={'desk-pool-' + strategy}>
      <h3>
        {strategy} PASS <small>{minting ? '公开发行' : '开放交易'}</small>
      </h3>
      <div className="afd-price">
        {minting ? '0.5' : price} <small>AF-USDC / PASS</small>
      </div>
      <div className="afd-row">
        <span>资金池</span>
        <b>{units(cash)} AF-USDC</b>
      </div>
      <div className="afd-row">
        <span>池内 PASS</span>
        <b>{units(pass)}</b>
      </div>
      <div className="afd-row">
        <span>股票参考价</span>
        <b>{units(stockFrame(strategy, network.frame).price)} AF-USDC</b>
      </div>
      {strategy === 'TSLA' ? (
        <>
          <progress
            aria-label="TSLA 铸造进度"
            max={500000000000}
            value={500000000000 - network.mintRemaining}
          />
          <p>可铸造 {units(network.mintRemaining)} / 500,000 PASS</p>
        </>
      ) : (
        <p>发行已完成 · 按池内储备报价，交易费 0.30%</p>
      )}
      <a data-testid={'desk-trade-' + strategy} href={tradeLink(strategy)}>
        进入 {strategy} 交易 →
      </a>
    </div>
  );
}

function Position({
  strategy,
  position,
  row,
  network,
}: {
  strategy: Strategy;
  position: DeskPosition;
  row: WalletView;
  network: DeskNetwork;
}) {
  const { cash, shares, costBasis, realizedPnl, grant, closed, totalBuy } = position;
  const mark = stockFrame(strategy, network.frame);
  const value = (BigInt(shares) * mark.price) / 1_000_000n;
  const pnl = value - BigInt(costBasis);
  const executor = wallets.find((w) => w.network === row.network && w.owner === grant?.executor);
  const metrics = [
    ['本金锁定', units(row.locked[strategy])],
    ['当前可取', units(row.withdrawable[strategy])],
    ['Vault 现金', units(cash)],
    ['股票持仓', units(shares) + ' 股'],
    ['持仓成本', units(costBasis)],
    ['持仓市值', units(value)],
    ['已实现盈亏', units(realizedPnl)],
    ['浮动盈亏', units(pnl)],
  ];
  return (
    <div className="afd-card" data-testid={'desk-position-' + strategy}>
      <h3>
        {strategy} Vault{' '}
        <small>
          {closed ? '已关闭' : frames[network.frame] + ' · 每股 ' + units(mark.price) + ' AF-USDC'}
        </small>
      </h3>
      <dl className="afd-metrics">
        {metrics.map(([name, amount]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{amount}</dd>
          </div>
        ))}
      </dl>
      <div className="afd-row">
        <span>总盈亏 · AF-USDC</span>
        <b data-testid={'desk-pnl-' + strategy}>{units(pnl + BigInt(realizedPnl))}</b>
      </div>
      {grant ? (
        <p data-testid={'desk-grant-' + strategy}>
          执行人 {executor?.name} ·{' '}
          {BigInt(grant.expiresAt) <= mark.now
            ? '已过期'
            : '有效至 ' +
              new Date(Number(grant.expiresAt) * 1000).toISOString().slice(0, 19).replace('T', ' ') +
              ' UTC'}
          <br />
          单笔上限 {units(grant.maxOrderCashRaw)} · 累计买入 {units(totalBuy)} /{' '}
          {units(grant.maxTotalBuyCashRaw)} AF-USDC · 滑点 {grant.maxSlippageBps} bps
        </p>
      ) : (
        <p>尚未授权执行人</p>
      )}
      <div className="afd-row">
        <a data-testid={'desk-trade-' + strategy} href={tradeLink(strategy)}>
          交易 {strategy} →
        </a>
        <a data-testid={'desk-vault-' + strategy} href={vaultLink(strategy)}>
          多钱包存取 →
        </a>
      </div>
    </div>
  );
}

function Activity({ trades }: { trades: DeskTrade[] }) {
  return (
    <div className="afd-card" data-testid="desk-history">
      <h3>
        交易记录 <small>当前钱包 · {trades.length} 笔</small>
      </h3>
      {!trades.length ? (
        <p>尚无成交记录</p>
      ) : (
        <div className="afd-history">
          {trades.map((t) => {
            const { request: r } = t;

            return (
              <details key={r.id} data-testid={'desk-record-' + r.id}>
                <summary>
                  <b>
                    {r.strategy} · {actions[r.action]}
                  </b>{' '}
                  <span>{settlementText(r, t)}</span>
                </summary>
                <p>
                  {new Date(t.time).toLocaleString('zh-CN')} · {t.proof.engine} · {t.proof.units} units · 版本{' '}
                  {r.revision}
                  <br />
                  订单号 {r.id}
                </p>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Desk({ strategy, section }: { strategy: Strategy; section: 'trade' | 'account' | 'market' }) {
  const { wallet, choose, view, failed, refresh, recovery, commit, busy, notice } = useDesk();
  const row = view?.wallets.find((w) => w.key === wallet.key);
  const account = view?.accounts.find((a) => a.key === wallet.key);
  const network = view?.networks.find((n) => n.network === row?.network);
  const bound = wallets.filter((w) => wallet.bound.includes(w.key));
  const recovering = recovery && recovery !== 'blocked' ? recovery : null;
  const original = wallets.find((w) => w.key === recovering?.request.key);
  return (
    <section className="af-desk" data-testid={'desk-' + section} aria-label="多链模拟交易">
      <div className="afd-toolbar">
        <div>
          <small>ALPHAFORGE / 本地模拟</small>
          <h2>{{ trade: '多链交易台', account: '我的账户', market: '策略市场' }[section]}</h2>
        </div>
        <div className="afd-controls">
          {bound.length > 0 && (
            <label>
              网络与钱包
              <select
                data-testid="desk-wallet"
                value={wallet.key}
                disabled={busy}
                onChange={(e) => choose(e.target.value)}
              >
                {bound.map((w) => (
                  <option key={w.key} value={w.key}>
                    {chainName[w.network]} · {w.name} · {short(w.address)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <a data-testid="desk-wallets" href="/multichain.html">
            管理钱包 ↗
          </a>
          <button type="button" data-testid="desk-refresh" disabled={busy} onClick={refresh}>
            刷新
          </button>
        </div>
      </div>
      {failed && (
        <p className="afd-alert" role="alert">
          账本同步失败，交易已暂停。请刷新后重试。
        </p>
      )}
      {notice && (
        <p className="afd-alert" role="status" data-testid="desk-notice">
          {notice}
        </p>
      )}
      {recovery === 'blocked' && (
        <p className="afd-alert" role="alert">
          无法读写原单记录，已暂停交易，请检查标签页存储。
        </p>
      )}
      {recovering && original && (
        <div className="afd-alert" data-testid="desk-recovery">
          <b>
            回执待确认 · {chainName[original.network]} · {original.name} · {recovering.request.strategy} ·{' '}
            {actions[recovering.request.action]}
          </b>
          <div>{settlementText(recovering.request, recovering.quote)}</div>
          <div>订单号 {recovering.request.id} · 按原参数重发，未送达的交易会执行。</div>
          <button
            type="button"
            disabled={busy || failed || !view}
            data-testid="desk-recover"
            onClick={() => commit(recovering, true)}
          >
            核对原单
          </button>
        </div>
      )}
      {!bound.length ? (
        <p>请先在「管理钱包」中绑定模拟钱包。</p>
      ) : view && row && account && network ? (
        <>
          <dl className="afd-balances">
            <div>
              <dt>可用 AF-USDC</dt>
              <dd data-testid="desk-cash">{units(row.cash)}</dd>
            </div>
            <div>
              <dt>可用 {nativeOf(row.key)}</dt>
              <dd data-testid="desk-native">{units(account.native, 9)}</dd>
            </div>
            {strategies.map((s) => (
              <div key={s}>
                <dt>{s} PASS</dt>
                <dd data-testid={'desk-pass-' + s}>{units(row.pass[s])}</dd>
              </div>
            ))}
          </dl>
          {section === 'market' ? (
            <div className="afd-grid">
              {strategies.map((s) => (
                <Pool key={s} strategy={s} network={network} />
              ))}
            </div>
          ) : (
            <>
              <div className={'afd-grid afd-' + section}>
                <div className="afd-stack">
                  {section === 'trade' && (
                    <div className="afd-tabs">
                      {strategies.map((s) => (
                        <a
                          key={s}
                          data-testid={'desk-strategy-' + s}
                          href={tradeLink(s)}
                          aria-current={s === strategy ? 'page' : undefined}
                        >
                          {s} PASS
                        </a>
                      ))}
                    </div>
                  )}
                  {section === 'trade' && (
                    <p>
                      {strategy === 'TSLA' && network.mintRemaining
                        ? '发行剩余 ' + units(network.mintRemaining) + ' PASS'
                        : '池内储备 ' +
                          units(network.pools[strategy].pass) +
                          ' PASS · ' +
                          units(network.pools[strategy].cash) +
                          ' AF-USDC'}
                    </p>
                  )}
                  {section === 'trade' && (
                    <MarketHistory
                      key={row.network + strategy}
                      network={network}
                      strategy={strategy}
                      trades={view.trades}
                    />
                  )}
                  <Position strategy={strategy} position={account[strategy]} row={row} network={network} />
                </div>
                <DeskTicket
                  key={[section, row.key, strategy, wallet.bound.join(',')].join('/')}
                  account={account}
                  strategy={strategy}
                  row={row}
                  network={network}
                  bound={wallet.bound}
                  claimOnly={section === 'account'}
                  disabled={failed || busy || !!recovery}
                  submit={commit}
                />
                {section === 'account' && (
                  <Position
                    strategy={strategy === 'TSLA' ? 'AMZN' : 'TSLA'}
                    position={account[strategy === 'TSLA' ? 'AMZN' : 'TSLA']}
                    row={row}
                    network={network}
                  />
                )}
              </div>
              <Activity trades={view.trades.filter((t) => t.request.key === row.key)} />
            </>
          )}
        </>
      ) : (
        !failed && <p role="status">正在同步多链账本…</p>
      )}
    </section>
  );
}
