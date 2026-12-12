import { useState } from 'react';
import { parseUnits } from '../../../../packages/domain/src/money.ts';
import { stockFrame, stockFrames, type StockFrameId } from '../../../../packages/solana/src/stock.ts';
import type {
  DeskAction,
  DeskNetwork,
  DeskRequest,
  DeskAccount,
} from '../../../../packages/multichain/src/desk-types.ts';
import {
  wallets,
  type Strategy,
  type WalletView,
  type WalletId,
} from '../../../../packages/multichain/src/portfolio.ts';
import { actions, settlementText, frames, nativeOf, quoteDesk, units, type Review } from './DeskClient.ts';

interface OrderProps {
  row: WalletView;
  account: DeskAccount;
  strategy: Strategy;
  network: DeskNetwork;
  bound: string[];
  claimOnly: boolean;
  disabled: boolean;
  submit: (review: Review) => Promise<void>;
}

export function DeskTicket({
  row,
  account,
  strategy,
  network,
  bound,
  claimOnly,
  disabled,
  submit,
}: OrderProps) {
  const minting = strategy === 'TSLA' && network.mintRemaining > 0;
  const [action, setAction] = useState<DeskAction>(claimOnly ? 'claim' : minting ? 'mint' : 'buy');
  const [amount, setAmount] = useState('1');
  const [settlement, setSettlement] = useState<DeskRequest['settlement']>('AF-USDC');
  const [scene, setScene] = useState<StockFrameId>(network.frame);
  const [actor, setActor] = useState(row.owner);
  const peers = wallets.filter((w) => w.network === row.network && bound.includes(w.key));
  const others = peers.filter((w) => w.owner !== row.owner);
  const [executor, setExecutor] = useState<WalletId | undefined>(others[0]?.owner);
  const [limits, setLimits] = useState({ order: '100', total: '200', slippage: '50', duration: '300' });
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const stock = action === 'stockBuy' || action === 'stockSell';
  const pass = action === 'mint' || action === 'buy' || action === 'sell';
  const configure = action === 'configureExecutor';
  const frame = stockFrames.indexOf(scene) < stockFrames.indexOf(network.frame) ? network.frame : scene;
  const mark = stockFrame(strategy, frame);
  const native = nativeOf(row.key);
  const currency = settlement === 'native' ? native : 'AF-USDC';
  const inputAsset =
    action === 'buy'
      ? currency
      : pass
        ? strategy + ' PASS'
        : action === 'stockBuy'
          ? 'AF-USDC'
          : strategy + ' 股';
  const stale = review && review.request.revision !== network.revision;
  const unavailable =
    action === 'claim' && account.claimed
      ? '本钱包已领取 1,000 AF-USDC'
      : action === 'mint' && !minting
        ? '当前策略不在铸造期'
        : (action === 'buy' || action === 'sell') && minting
          ? 'TSLA 发行结束后开放买卖'
          : configure && !others.length
            ? '请先绑定同网络的另一个钱包'
            : action === 'revokeExecutor' && !account[strategy].grant
              ? '当前没有有效授权'
              : !pass && action !== 'claim' && account[strategy].closed
                ? '此 Vault 已关闭'
                : '';
  function order(): DeskRequest {
    const request: DeskRequest = {
      id: crypto.randomUUID(),
      key: row.key,
      strategy,
      action,
      amount: pass || stock ? amount : '0',
      settlement: pass ? settlement : 'AF-USDC',
      revision: network.revision,
    };
    if (pass || stock) {
      const raw = BigInt(parseUnits(amount, action === 'buy' && settlement === 'native' ? 9 : 6));
      if (!raw || raw > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('请输入有效正数。');
    }
    if (stock) {
      if (!peers.some((w) => w.owner === actor)) throw new Error('请选择已绑定的执行钱包。');
      request.actor = actor;
      request.frame = frame;
    }
    if (configure) {
      if (
        !executor ||
        !others.some((w) => w.owner === executor) ||
        !/^[1-9]\d{0,8}$/.test(limits.duration) ||
        !/^\d{1,3}$/.test(limits.slippage) ||
        Number(limits.slippage) > 500
      )
        throw new Error('请检查授权钱包、有效期和滑点。');
      request.grant = {
        executor,
        expiresAt: String(stockFrame(strategy, network.frame).now + BigInt(limits.duration)),
        maxOrderCashRaw: parseUnits(limits.order, 6),
        maxTotalBuyCashRaw: parseUnits(limits.total, 6),
        maxSlippageBps: Number(limits.slippage),
      };
    }
    return request;
  }
  async function preview() {
    setError('');
    setLoading(true);
    setReview(null);
    try {
      setReview(await quoteDesk(order()));
    } catch (e) {
      setError(
        e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : '预览失败，请检查金额精度和连接。',
      );
    } finally {
      setLoading(false);
    }
  }
  function reset() {
    setError('');
    setReview(null);
  }
  const options: DeskAction[] = [
    'claim',
    ...(strategy === 'TSLA' ? ['mint' as const] : []),
    'buy',
    'sell',
    'stockBuy',
    'stockSell',
    'configureExecutor',
    'revokeExecutor',
    'close',
  ];
  return (
    <div className="afd-card afd-ticket" data-testid="desk-ticket">
      <h3>
        {claimOnly ? '模拟资金' : '交易操作'}{' '}
        <small>
          {strategy} · {row.name}
        </small>
      </h3>
      <fieldset disabled={disabled || loading} onChange={reset}>
        {claimOnly ? (
          <p>每个网络钱包可领取一次 1,000 AF-USDC。</p>
        ) : (
          <label>
            操作
            <select
              data-testid="desk-action"
              value={action}
              onChange={(e) => setAction(e.target.value as DeskAction)}
            >
              {options.map((a) => (
                <option key={a} value={a}>
                  {actions[a]}
                </option>
              ))}
            </select>
          </label>
        )}
        {pass && (
          <>
            <label>
              结算资产
              <select
                data-testid="desk-settlement"
                value={settlement}
                onChange={(e) => setSettlement(e.target.value as DeskRequest['settlement'])}
              >
                <option value="AF-USDC">AF-USDC</option>
                <option value="native">{native}</option>
              </select>
            </label>
            <p>
              {action === 'mint' ? '发行价 0.5 AF-USDC / PASS' : '池内交易费 0.30%'} · 1 {native} = 100
              AF-USDC
            </p>
          </>
        )}
        {stock && (
          <>
            <label>
              执行钱包
              <select
                data-testid="desk-actor"
                value={actor}
                onChange={(e) => setActor(e.target.value as WalletId)}
              >
                {peers.map((w) => (
                  <option key={w.key} value={w.owner}>
                    {w.name} · {w.owner === row.owner ? '所有者' : '受托执行人'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              模拟场景
              <select
                data-testid="desk-frame"
                value={frame}
                onChange={(e) => setScene(e.target.value as StockFrameId)}
              >
                {stockFrames.map((f, i) => (
                  <option key={f} value={f} disabled={i < stockFrames.indexOf(network.frame)}>
                    {frames[f]} · {units(stockFrame(strategy, f).price)} AF-USDC
                  </option>
                ))}
              </select>
            </label>
            <p>
              成交价 {units(mark.price)} AF-USDC / 股 · 模拟时间{' '}
              {new Date(Number(mark.now) * 1000).toISOString().slice(11, 19)}{' '}
              UTC。成交后该网络场景只能向前切换。
            </p>
          </>
        )}
        {(stock || pass) && (
          <label>
            {action === 'stockBuy' || action === 'buy' ? '支付金额' : '数量'} · {inputAsset}
            <input
              data-testid="desk-amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              maxLength={24}
              autoComplete="off"
            />
          </label>
        )}
        {configure && (
          <>
            <label>
              授权给
              <select
                data-testid="desk-executor"
                value={executor ?? ''}
                onChange={(e) => setExecutor(e.target.value as WalletId)}
              >
                {others.map((w) => (
                  <option key={w.key} value={w.owner}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="afd-grid">
              {(['order', 'total', 'slippage', 'duration'] as const).map((name) => (
                <label key={name}>
                  {
                    {
                      order: '单笔限额',
                      total: '累计买入限额',
                      slippage: '滑点上限 · bps',
                      duration: '有效期 · 秒',
                    }[name]
                  }
                  <input
                    data-testid={'desk-' + name}
                    inputMode="decimal"
                    value={limits[name]}
                    maxLength={24}
                    onChange={(e) => setLimits({ ...limits, [name]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <p>限额以 AF-USDC 计。授权仅允许操作当前策略的股票，滑点上限为 500 bps。</p>
          </>
        )}
        {action === 'close' && (
          <p>请先清空股票仓位。确认后将退回现金、释放 PASS 并撤销授权，此 Vault 将关闭。</p>
        )}
        {action === 'claim' && !claimOnly && <p>每个钱包可领取一次 1,000 AF-USDC。</p>}
        {(error || unavailable || stale) && (
          <p className="afd-alert" role="alert" data-testid="desk-error">
            {error || unavailable || '账本版本已变动，请重新预览。'}
          </p>
        )}
        {review && !stale && !unavailable ? (
          <>
            <div className="afd-check" data-testid="desk-preview">
              <b>
                {actions[action]} · {strategy} · {row.name}
              </b>
              <div>{settlementText(review.request, review.quote)}</div>
              <small>
                账本版本 {review.request.revision} · #{review.request.id.slice(0, 8)}
              </small>
            </div>
            <div className="afd-row">
              <button type="button" onClick={reset}>
                返回修改
              </button>
              <button
                type="button"
                className="afd-primary"
                data-testid="desk-confirm"
                onClick={() => {
                  setReview(null);
                  void submit(review);
                }}
              >
                确认{actions[action]}
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="afd-primary"
            data-testid="desk-quote"
            disabled={!!unavailable}
            onClick={preview}
          >
            {loading ? '正在获取报价…' : action === 'claim' ? '预览领取 1,000 AF-USDC' : '预览交易'}
          </button>
        )}
      </fieldset>
    </div>
  );
}
