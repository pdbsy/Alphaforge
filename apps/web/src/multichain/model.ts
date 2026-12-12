import { formatUnits, parseUnits } from '../../../../packages/domain/src/money.ts';
import {
  allocate,
  wallets,
  type RequestPlan,
  type WalletView,
  type Side,
  type Strategy,
} from '../../../../packages/multichain/src/portfolio.ts';

export const action = { deposit: '存入', withdraw: '取出' };
export const short = (id: string) => id.slice(0, 6) + '…' + id.slice(-4);

export function amountOf(raw: number) {
  return formatUnits(String(raw), 6).replace(/\.?0+$/, '');
}

export function capacity(row: WalletView, side: Side, strategy: Strategy) {
  if (row.closed?.[strategy]) return 0;
  return side === 'deposit' ? Math.min(row.cash, row.pass[strategy]) : row.withdrawable[strategy];
}

export function summary(rows: WalletView[]) {
  const cash = rows.reduce((sum, row) => sum + row.cash, 0);
  const reserved = rows.reduce((sum, row) => sum + row.reserved, 0);
  // A pending withdrawal is still locked. Only pending deposits sit outside both cash and locked.
  const locked = rows.reduce((sum, row) => sum + row.locked.TSLA + row.locked.AMZN, 0);
  return { total: cash + reserved + locked, cash, reserved, locked };
}

export function preview(rows: WalletView[], draft: RequestPlan) {
  const { amount, keys, strategy, side } = draft;
  const limit = rows.reduce(
    (sum, row) => sum + (keys.includes(row.key) ? capacity(row, side, strategy) : 0),
    0,
  );
  if (!keys.length) return { limit, error: '请先勾选参与的钱包' };
  if (!amount) return { limit, error: '输入金额后查看拆分明细' };
  let raw: number;
  try {
    raw = Number(parseUnits(amount, 6));
    if (!Number.isSafeInteger(raw) || !raw) throw new Error();
  } catch {
    return { limit, error: '请输入正数，最多保留 6 位小数' };
  }
  if (raw > limit)
    return { limit, error: `可${action[side]}额度不足，还差 ${amountOf(raw - limit)} AF-USDC` };
  try {
    const expected = allocate(rows, draft);
    return { limit, expected, remaining: limit - raw };
  } catch {
    return { limit, error: '无法拆分，请刷新并核对金额和钱包' };
  }
}

export interface Selection {
  bound: string[];
  selected: string[];
}

export const storageKey = 'alphaforge.multichain.wallets.v1';

export function loadSelection(): Selection {
  const defaults = ['bsc:alice', 'bsc:bob'];
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const { bound, selected } = JSON.parse(saved);
      if (Array.isArray(bound) && Array.isArray(selected)) {
        const valid = wallets.map((w) => w.key).filter((key) => bound.includes(key));
        return { bound: valid, selected: valid.filter((key) => selected.includes(key)) };
      }
    }
  } catch {
    // A blocked or damaged local preference must never authorize an order.
  }
  return { bound: defaults, selected: defaults };
}
