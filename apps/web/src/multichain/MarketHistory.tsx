import { useState } from 'react';
import type { DeskNetwork, DeskTrade } from '../../../../packages/multichain/src/desk-types.ts';
import type { Strategy } from '../../../../packages/multichain/src/types.ts';
import { stockFrame } from '../../../../packages/solana/src/stock.ts';
import { units, frames } from './DeskClient.ts';

// Only chart confirmed fills from this network. Conversion applies to chart
// labels alone. Stored settlement amounts remain integer base units.
export function MarketHistory({
  network,
  strategy,
  trades,
}: {
  network: DeskNetwork;
  strategy: Strategy;
  trades: DeskTrade[];
}) {
  const [stock, setStock] = useState(false);
  const [cursor, setCursor] = useState<number>();
  const [limit, setLimit] = useState(24);
  const minting = strategy === 'TSLA' && network.mintRemaining > 0;
  const pool = network.pools[strategy];
  const price = stock
    ? Number(stockFrame(strategy, network.frame).price) / 1e6
    : minting
      ? 0.5
      : pool.cash / pool.pass;
  const rows = trades
    .filter(
      ({ request: q }) =>
        q.key.startsWith(network.network + ':') &&
        q.strategy === strategy &&
        (stock ? ['stockBuy', 'stockSell'] : ['mint', 'buy', 'sell']).includes(q.action),
    )
    .slice(0, limit)
    .reverse()
    .map((t) => {
      const sell = t.request.action === 'sell' || t.request.action === 'stockSell';
      const native = t.request.settlement === 'native';
      const value = (sell ? t.received : t.paid) / (native ? 10 : 1);
      return { time: t.time, price: value / (sell ? t.paid : t.received), size: sell ? t.paid : t.received };
    });
  const lo = Math.min(price, ...rows.map((r) => r.price));
  const hi = Math.max(price, ...rows.map((r) => r.price));
  const y = (n: number) => (hi === lo ? 57 : 12 + (88 * (hi - n)) / (hi - lo));
  const x = (i: number) => (rows.length > 1 ? 14 + (i * 472) / (rows.length - 1) : 250);
  const chosen = cursor === undefined ? undefined : rows[cursor];
  const progress = (100 * (500_000e6 - network.mintRemaining)) / 500_000e6;
  return (
    <section className="afd-card af-tape" data-testid="desk-chart">
      <div className="af-tape-header">
        <div>
          <button
            type="button"
            aria-pressed={!stock}
            onClick={() => {
              setStock(false);
              setCursor(undefined);
            }}
          >
            PASS
          </button>
          <button
            type="button"
            aria-pressed={stock}
            onClick={() => {
              setStock(true);
              setCursor(undefined);
            }}
          >
            {strategy} 股票
          </button>
        </div>
        <label>
          最近{' '}
          <select
            aria-label="成交笔数"
            value={limit}
            onChange={(e) => {
              setLimit(Number(e.target.value));
              setCursor(undefined);
            }}
          >
            {[24, 60, 120].map((n) => (
              <option key={n} value={n}>
                {n} 笔
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        <strong>{price.toFixed(stock ? 2 : 6)}</strong> AF-USDC ·{' '}
        {stock ? frames[network.frame] + '模拟价' : minting ? '发行价' : '池内现价'}
      </p>
      {rows.length > 0 ? (
        <>
          <svg
            role="img"
            tabIndex={0}
            aria-label="当前网络逐笔成交价，使用方向键查看"
            viewBox="0 0 500 114"
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setCursor(
                Math.max(
                  0,
                  Math.min(
                    rows.length - 1,
                    Math.round(
                      ((((e.clientX - rect.left) * 500) / rect.width - 14) * (rows.length - 1)) / 472,
                    ),
                  ),
                ),
              );
            }}
            onPointerLeave={() => setCursor(undefined)}
            onKeyDown={(e) => {
              if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
              e.preventDefault();
              setCursor(
                Math.max(
                  0,
                  Math.min(rows.length - 1, (cursor ?? rows.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1)),
                ),
              );
            }}
          >
            {[13, 57, 101].map((h) => (
              <path key={h} d={'M 0 ' + h + ' H 500'} stroke="#d9d3c4" strokeDasharray="3 5" />
            ))}
            <polyline
              points={rows.map((v, i) => x(i) + ',' + y(v.price)).join(' ')}
              stroke="#275f47"
              fill="none"
              strokeWidth="2.3"
            />
            {rows.map((v, i) => (
              <circle
                key={i}
                cx={x(i)}
                cy={y(v.price)}
                r={cursor === i ? 5 : 2.4}
                fill={cursor === i ? '#b24729' : '#275f47'}
              />
            ))}
          </svg>
          <p>
            {chosen
              ? new Date(chosen.time).toLocaleTimeString() +
                ' · ' +
                chosen.price.toFixed(6) +
                ' AF-USDC × ' +
                units(chosen.size)
              : '本网络最近 ' + rows.length + ' 笔成交 · 含手续费'}
          </p>
        </>
      ) : (
        <p>暂无成交，首笔交易后显示价格走势。</p>
      )}
      {!stock && minting && (
        <>
          <progress max={100} value={progress} aria-label="发行进度" />
          <small>
            已发行 {units(500_000e6 - network.mintRemaining)} / 500,000 PASS · {progress.toFixed(3)}%
          </small>
        </>
      )}
    </section>
  );
}
