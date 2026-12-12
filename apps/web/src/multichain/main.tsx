import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { wallets, type Strategy, type WalletView } from '../../../../packages/multichain/src/portfolio.ts';
import { usePortfolio } from './client.ts';
import type { Recovery } from './recovery.ts';
import { action, amountOf, loadSelection, storageKey, summary, type Selection } from './model.ts';
import { Brand, chainName, Icon } from './marks.tsx';
import { Wallets } from './Wallets.tsx';
import { Orders } from './Orders.tsx';
import { Ticket } from './Ticket.tsx';
import { Markets } from './Venues.tsx';
import './style.css';

function Balances({ rows }: { rows: WalletView[] }) {
  const { total, cash, reserved, locked } = summary(rows);
  return (
    <section className="balances" aria-label="已选钱包资金汇总">
      <svg className="mesh" viewBox="0 0 500 180" fill="none" aria-hidden="true">
        {Array.from({ length: 25 }, (_, i) => (
          <path
            key={i}
            d={`M0 ${180 + i * 4} C 160 ${170 - i * 6}, 185 ${-80 + i * 14}, 320 ${72 + i * 5} S 490 ${130 - i * 8}, 540 ${-80 + 3 * i}`}
          />
        ))}
      </svg>
      <dl>
        <div>
          <dt>
            总本金 <span>AF-USDC</span>
          </dt>
          <dd data-testid="total">{amountOf(total)}</dd>
          <small>
            {rows.length} 个已选钱包 · {new Set(rows.map((w) => w.network)).size} 个网络
          </small>
        </div>
        <div>
          <dt>可用现金</dt>
          <dd data-testid="available">{amountOf(cash)}</dd>
        </div>
        <div>
          <dt>存入预占</dt>
          <dd data-testid="reserved">{amountOf(reserved)}</dd>
        </div>
        <div>
          <dt>Vault 已锁定</dt>
          <dd data-testid="locked">{amountOf(locked)}</dd>
        </div>
      </dl>
    </section>
  );
}

function RecoveryNotice({
  recovery,
  disabled,
  recover,
}: {
  recovery: Recovery;
  disabled: boolean;
  recover: () => void;
}) {
  if (!recovery) return null;
  if (recovery === 'blocked') {
    return (
      <p className="feedback" role="alert" data-testid="storage-error">
        无法安全读写标签页的原单记录，已暂停新订单。请检查浏览器存储权限和空间，恢复后刷新并核对订单记录。
      </p>
    );
  }
  const { strategy, side, amount, id, expected } = recovery;
  return (
    <aside className="feedback recovery" data-testid="recovery" aria-label="原单核对">
      <div>
        <strong role="alert">回执待确认，已暂停新订单</strong>
        <div>
          {strategy} · {action[side]} {amount} AF-USDC
        </div>
        <code data-testid="recovery-id">{id}</code>
        <div className="recovery-legs">
          {expected.map(({ key, raw }) => {
            const wallet = wallets.find((w) => w.key === key)!;
            return (
              <span key={key}>
                {chainName[wallet.network]} {wallet.name} · {amountOf(raw)}
              </span>
            );
          })}
        </div>
        核对时会按原订单号和原参数重发。未送达的订单会执行，已受理的订单仅续办待执行明细。请保留此标签页。
      </div>
      <button className="outline" data-testid="recover-order" disabled={disabled} onClick={recover}>
        <Icon name="refresh" />
        核对原单
      </button>
    </aside>
  );
}

function App() {
  const { view, busy, failed, refresh, send, notice, setNotice, recovery } = usePortfolio();
  const [selection, setSelection] = useState(loadSelection);
  const [strategy, setStrategy] = useState<Strategy>(() =>
    new URLSearchParams(location.search).get('strategy') === 'AMZN' ? 'AMZN' : 'TSLA',
  );
  const [unsaved, setUnsaved] = useState(false);
  function changeSelection(next: Selection) {
    setSelection(next);
    setNotice('');
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setUnsaved(false);
    } catch {
      setUnsaved(true);
    }
  }
  return (
    <>
      <header>
        <div className="wrap">
          <a href="/#/home" aria-label="AlphaForge 首页">
            <Brand />
          </a>
          <nav aria-label="主菜单">
            <a href="/#/market">策略市场</a>
            <a href={'/#/trade/' + strategy.toLowerCase()} data-testid="go-trade">
              交易
            </a>
            <a href="/#/account/trades">我的账户</a>
            <a href="#funds" aria-current="page">
              资金管理
            </a>
            <a href="#ticket" className="jump">
              存取
            </a>
            <a href="#orders">订单记录</a>
            <a href="#markets">平台数据</a>
            <a href="/solana.html" data-testid="solana">
              Solana 独立模拟 <Icon name="arrow" />
            </a>
          </nav>
          <span className="local">本地模拟</span>
        </div>
      </header>
      <main className="wrap" id="funds">
        <div className="between heading">
          <h1>多链资金管理</h1>
          <button className="text-button" data-testid="refresh" disabled={busy} onClick={refresh}>
            <Icon name="refresh" />
            {failed ? '重新连接' : '刷新余额'}
          </button>
        </div>
        {failed && (
          <p className="feedback" role="alert">
            账本同步失败，已暂停提交。请刷新余额。
          </p>
        )}
        {unsaved && (
          <p className="feedback" role="alert">
            浏览器无法保存钱包选择，本次更改仅在当前页面生效。
          </p>
        )}
        <RecoveryNotice
          recovery={recovery}
          disabled={busy || failed || !view}
          recover={() => send('recover')}
        />
        {view ? (
          <>
            <Balances rows={view.wallets.filter((row) => selection.selected.includes(row.key))} />
            <div className="workspace">
              <Wallets
                rows={view.wallets}
                selection={selection}
                change={changeSelection}
                strategy={strategy}
                busy={busy}
              />
              <Ticket
                rows={view.wallets}
                selected={selection.selected}
                strategy={strategy}
                changeStrategy={(value) => {
                  setStrategy(value);
                  setNotice('');
                }}
                busy={busy || failed || !!recovery}
                locked={!!recovery}
                send={send}
                notice={notice}
                clearNotice={() => setNotice('')}
              />
              <Orders orders={view.orders} busy={busy || failed} send={send} />
            </div>
          </>
        ) : (
          !failed && <p role="status">正在同步钱包和订单…</p>
        )}
        <Markets />
      </main>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
