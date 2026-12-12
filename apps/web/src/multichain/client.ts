import { useCallback, useEffect, useRef, useState } from 'react';
import {
  wallets,
  type Plan,
  type RequestPlan,
  type View,
} from '../../../../packages/multichain/src/portfolio.ts';

interface Level {
  px: string;
  sz: string;
  n: number;
}
export interface Venues {
  book: { coin: string; time: number; bids: Level[]; asks: Level[] };
  broker: {
    equity: string;
    buyingPower: string;
    positions: { symbol: string; quantity: string; costBasis: string }[];
  };
}

const base = '/api/portfolio';
const errors: Record<string, string> = {
  QUOTE_CHANGED: '拆分已变动，请核对最新预览后再提交。',
  INSUFFICIENT: '当前额度不足，请调整金额或参与的钱包。',
  IDEMPOTENCY: '订单号与原指令不符，请核对订单记录。',
  VERIFY_FAILED: '本地验证失败，未执行的明细仍预占资金。可在原订单重试或取消。',
  NOT_FOUND: '未找到这笔订单，请查看最新记录。',
  BAD_REQUEST: '请求无效，请检查钱包和金额。',
  ORDER_BUSY: '订单正在处理中，请稍后核对订单记录。',
  STALE_STATE: '账本已变动，请核对最新余额与订单。',
  UNAVAILABLE: '账本暂不可用，请稍后刷新并核对订单。',
};

function validView(view: View) {
  const known = new Set(wallets.map((wallet) => wallet.key));
  return (
    Array.isArray(view.wallets) &&
    view.wallets.length === known.size &&
    view.wallets.every(
      (row) =>
        known.delete(row.key) &&
        [
          row.cash,
          row.reserved,
          row.pass.TSLA,
          row.pass.AMZN,
          row.locked.TSLA,
          row.locked.AMZN,
          row.withdrawable.TSLA,
          row.withdrawable.AMZN,
        ].every((n) => Number.isSafeInteger(n) && n >= 0),
    ) &&
    Array.isArray(view.orders) &&
    view.orders.every(
      (order) =>
        typeof order.id === 'string' &&
        Array.isArray(order.legs) &&
        order.legs.every(
          (leg) => Number.isSafeInteger(leg.raw) && leg.raw > 0 && wallets.some((w) => w.key === leg.key),
        ),
    )
  );
}

// A read started before a write must never restore a stale preview after the write.
export function useResource<T>(path: string, interval: number, valid: (data: T) => boolean) {
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState(false);
  const current = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    try {
      const result = await fetch(base + path, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      });
      if (!result.ok) throw new Error();
      const next = await result.json();
      if (!valid(next)) throw new Error();
      if (!request.signal.aborted) {
        setValue(next);
        setFailed(false);
      }
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally {
      if (current.current === request) current.current = null;
    }
  }, [path, valid]);
  useEffect(() => {
    void refresh();
    const poll = () => {
      if (!current.current) void refresh();
    };
    const timer = window.setInterval(poll, interval);
    window.addEventListener('focus', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      current.current?.abort();
    };
  }, [refresh, interval]);
  return { value, failed, refresh };
}

export type Command = RequestPlan | { id: string; operation: 'retry' | 'cancel' };

export function usePortfolio() {
  const { value: view, failed, refresh } = useResource<View>('', 3500, validView);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);

  async function send(command: Command) {
    if (active.current || !view || failed) return false;
    active.current = true;
    setBusy(true);
    setNotice('正在核对订单与预占明细…');
    const update = 'operation' in command;
    const path = update ? '/' + encodeURIComponent(command.id) + '/' + command.operation : '';
    try {
      const response = await fetch(base + '/orders' + path, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update ? {} : command),
        signal: AbortSignal.timeout(60000),
      });
      if (!response.ok) {
        const { error } = await response.json();
        if (!Object.hasOwn(errors, error)) throw new Error();
        setNotice(errors[error]!);
        return error === 'VERIFY_FAILED';
      }
      const order: Plan = await response.json();
      if (order.id !== command.id || !order.legs.length) throw new Error();
      const pending = order.legs.filter((leg) => leg.status === 'pending').length;
      const settled = order.legs.filter((leg) => leg.status === 'settled').length;
      const cancelled = order.legs.length - pending - settled;
      setNotice(
        `${order.strategy} 订单 #${order.id.slice(0, 8)} · ${settled} 笔已结算` +
          (pending ? `，${pending} 笔待执行` : '') +
          (cancelled ? `，${cancelled} 笔已取消` : ''),
      );
      return true;
    } catch {
      setNotice(`订单 ${command.id.slice(0, 8)} 的结果尚未确认，请先核对订单记录，避免重复提交。`);
      return true;
    } finally {
      await refresh();
      active.current = false;
      setBusy(false);
    }
  }
  return { view, busy, failed, refresh, send, notice, setNotice };
}
