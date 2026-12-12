import { useRef, useState } from 'react';
import { networks, type Strategy, type WalletView } from '../../../../packages/multichain/src/portfolio.ts';
import { amountOf, short, type Selection } from './model.ts';
import { Chain, chainName, Icon } from './marks.tsx';

interface WalletProps {
  rows: WalletView[];
  selection: Selection;
  change: (next: Selection) => void;
  strategy: Strategy;
  busy: boolean;
}

function Identity({ row }: { row: WalletView }) {
  return (
    <span className="identity">
      <Chain network={row.network} />
      <span>
        <b>{row.name}</b> <small>{chainName[row.network]}</small>
        <code title={row.address}>{short(row.address)}</code>
      </span>
    </span>
  );
}

export function Wallets({ rows, selection, change, strategy, busy }: WalletProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [network, setNetwork] = useState(networks[0]!);
  const { bound, selected } = selection;
  const all = selected.length === bound.length;
  function remove(key: string) {
    change({ bound: bound.filter((k) => k !== key), selected: selected.filter((k) => k !== key) });
  }

  return (
    <section className="panel wallets" aria-label="钱包管理">
      <div className="between">
        <h2>
          <Icon name="wallet" />
          我的钱包{' '}
          <small>
            已选 {selected.length} / {bound.length}
          </small>
        </h2>
        <button
          className="outline"
          data-testid="bind-wallet"
          onClick={() => dialog.current?.showModal()}
          disabled={busy}
        >
          <Icon name="plus" />
          绑定钱包
        </button>
      </div>
      {bound.length === 0 ? (
        <p className="empty">绑定本地模拟钱包后即可选择资金来源。</p>
      ) : (
        <>
          <div className="wallet-grid labels">
            <label>
              <input
                type="checkbox"
                aria-label="全选钱包"
                checked={all}
                disabled={busy}
                onChange={() => change({ bound, selected: all ? [] : bound })}
              />
              全选
            </label>
            <span>可用现金</span>
            <span>{strategy} PASS</span>
            <span>可取本金</span>
            <span>操作</span>
          </div>
          <div className="wallet-list">
            {rows
              .filter((w) => bound.includes(w.key))
              .map((row) => {
                const { key } = row;
                const checked = selected.includes(key);
                return (
                  <div key={key} data-testid={'wallet-' + key} className="wallet-grid wallet-row">
                    <label>
                      <input
                        type="checkbox"
                        data-testid={'select-' + key}
                        checked={checked}
                        disabled={busy}
                        aria-label={chainName[row.network] + ' ' + row.name}
                        onChange={() =>
                          change({
                            bound,
                            selected: checked ? selected.filter((k) => k !== key) : [...selected, key],
                          })
                        }
                      />
                      <Identity row={row} />
                    </label>
                    <strong>
                      <small>可用现金</small>
                      {amountOf(row.cash)}
                    </strong>
                    <strong>
                      <small>{strategy} PASS</small>
                      {amountOf(row.pass[strategy])}
                    </strong>
                    <strong>
                      <small>可取本金</small>
                      {amountOf(row.withdrawable[strategy])}
                    </strong>
                    <button
                      className="text-button"
                      data-testid={'unbind-' + key}
                      disabled={busy}
                      onClick={() => remove(key)}
                    >
                      解绑
                    </button>
                  </div>
                );
              })}
          </div>
          <p className="note">现金由各策略共享，PASS 与可取本金按 {strategy} 计算。</p>
        </>
      )}
      <dialog ref={dialog} aria-labelledby="bind-title">
        <div className="between">
          <h2 id="bind-title">绑定本地钱包</h2>
          <button aria-label="关闭" className="icon-button" onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
        </div>
        <p>绑定后自动勾选。解绑会保留余额和已提交的订单。</p>
        <div className="networks">
          {networks.map((n) => (
            <button
              key={n.key}
              data-testid={'network-' + n.key}
              aria-pressed={network.key === n.key}
              onClick={() => setNetwork(n)}
            >
              <Chain network={n.key} />
              {chainName[n.key]}
            </button>
          ))}
        </div>
        <h3>
          {network.name} · {network.chainId ?? 'LiteSVM'} · {network.native}
        </h3>
        {rows
          .filter((w) => w.network === network.key)
          .map((row) => {
            const exists = bound.includes(row.key);
            return (
              <div className="between option" key={row.key}>
                <Identity row={row} />
                <span>
                  {amountOf(row.cash)} <small>AF-USDC</small>
                </span>
                <button
                  className="outline"
                  data-testid={'bind-' + row.key}
                  disabled={exists || busy}
                  onClick={() => change({ bound: [...bound, row.key], selected: [...selected, row.key] })}
                >
                  {exists ? '已绑定' : '绑定'}
                </button>
              </div>
            );
          })}
        <button className="primary" data-testid="bind-done" onClick={() => dialog.current?.close()}>
          完成 · 已绑定 {bound.length} 个钱包
        </button>
      </dialog>
    </section>
  );
}
