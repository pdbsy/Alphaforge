import { wallets, type Plan } from '../../../../packages/multichain/src/portfolio.ts';
import type { Command } from './client.ts';
import { action, amountOf } from './model.ts';
import { chainName, Icon } from './marks.tsx';

const status = { pending: '待执行', settled: '已结算', cancelled: '已取消' };
const pending = (order: Plan) => order.legs.some((leg) => leg.status === 'pending');

function Order({ order, busy, send }: { order: Plan; busy: boolean; send: (q: Command) => void }) {
  const { id, legs } = order;
  const waiting = pending(order);
  const settled = legs.filter((leg) => leg.status === 'settled').length;
  const label =
    settled === legs.length
      ? '已结算'
      : waiting
        ? settled
          ? '部分结算'
          : '待执行'
        : settled
          ? '部分取消'
          : '已取消';
  return (
    <div className="order" data-testid={'order-' + id}>
      <details open={waiting || undefined}>
        <summary>
          <span className={'flow ' + order.side}>
            <Icon name={order.side === 'deposit' ? 'in' : 'out'} />
          </span>
          <span>
            <b>
              {order.strategy} · {action[order.side]}
            </b>
            <code title={id}>#{id.slice(0, 8)}</code>
          </span>
          <strong>
            {order.amount} <small>AF-USDC</small>
          </strong>
          <span className={waiting ? 'pending' : 'resolved'}>
            {label} · {settled}/{legs.length}
          </span>
          <Icon name="down" />
        </summary>
        <div className="order-detail">
          <code>订单号 {id}</code>
          {legs.map((leg) => {
            const wallet = wallets.find((w) => w.key === leg.key)!;
            return (
              <div className="leg" key={leg.key} data-testid={'leg-' + leg.key}>
                <span>
                  {wallet.name} · {chainName[wallet.network]}
                </span>
                <b>{amountOf(leg.raw)}</b>
                <span className={leg.status}>{status[leg.status]}</span>
              </div>
            );
          })}
        </div>
      </details>
      {waiting && (
        <div className="actions">
          <button
            className="text-button"
            disabled={busy}
            data-testid={'cancel-' + id}
            onClick={() => send({ id, operation: 'cancel' })}
          >
            取消待执行明细
          </button>
          <button
            className="outline"
            disabled={busy}
            data-testid={'retry-' + id}
            onClick={() => send({ id, operation: 'retry' })}
          >
            <Icon name="refresh" />
            重试待执行明细
          </button>
        </div>
      )}
    </div>
  );
}

export function Orders({
  orders,
  busy,
  send,
}: {
  orders: Plan[];
  busy: boolean;
  send: (q: Command) => void;
}) {
  const sorted = [...orders].sort((a, b) => Number(pending(b)) - Number(pending(a)));
  return (
    <section className="panel orders" id="orders" aria-label="订单记录">
      <div className="between">
        <h2>
          <Icon name="orders" />
          订单记录 <small>{orders.length}</small>
        </h2>
        <small>全部钱包 · 待执行优先</small>
      </div>
      {!sorted.length ? (
        <div className="empty">
          <Icon name="orders" /> 暂无存取记录
        </div>
      ) : (
        <div className="order-list">
          {sorted.map((order) => (
            <Order key={order.id} order={order} busy={busy} send={send} />
          ))}
        </div>
      )}
    </section>
  );
}
