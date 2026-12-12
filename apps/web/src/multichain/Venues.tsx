import { useResource, type Venues } from './client.ts';
import { Chain } from './marks.tsx';

function validVenues({ book, broker }: Venues) {
  return Array.isArray(book.bids) && Array.isArray(book.asks) && Array.isArray(broker.positions);
}

export function Markets() {
  const { value, failed, refresh } = useResource<Venues>('/venues', 15000, validVenues);
  return (
    <section id="markets" aria-label="只读平台数据">
      <div className="between">
        <h2>平台数据</h2>
        <small>本地模拟 · 只读 · 不计入钱包资金</small>
      </div>
      {failed || !value ? (
        <p className="panel">
          {failed ? '平台数据暂不可用' : '正在读取平台数据…'}{' '}
          <button className="text-button" onClick={refresh}>
            刷新
          </button>
        </p>
      ) : (
        <div className="venues">
          <article className="panel" data-testid="book">
            <h2>
              <Chain network="hyperevm" />
              HyperCore <small>{value.book.coin} 盘口</small>
            </h2>
            <div className="book">
              {(['bids', 'asks'] as const).map((side) => (
                <table key={side} className={side}>
                  <thead>
                    <tr>
                      <th>{side === 'bids' ? '买价' : '卖价'}</th>
                      <th>数量</th>
                      <th>笔数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {value.book[side].map(({ px, sz, n }) => (
                      <tr key={px}>
                        <td>{px}</td>
                        <td>{sz}</td>
                        <td>{n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
            </div>
          </article>
          <article className="panel" data-testid="broker">
            <div className="between">
              <h2>
                <Chain network="robinhood" />
                Robinhood
              </h2>
              <small>
                购买力 <b data-testid="buying-power">${value.broker.buyingPower}</b> · 净值 $
                {value.broker.equity}
              </small>
            </div>
            <table>
              <thead>
                <tr>
                  <th>持仓</th>
                  <th>数量</th>
                  <th>成本基础</th>
                </tr>
              </thead>
              <tbody>
                {value.broker.positions.map((p) => (
                  <tr key={p.symbol}>
                    <td>{p.symbol}</td>
                    <td>{p.quantity}</td>
                    <td>${p.costBasis}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!value.broker.positions.length && <p>暂无持仓</p>}
          </article>
        </div>
      )}
    </section>
  );
}
