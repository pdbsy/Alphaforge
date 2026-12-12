import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUnits } from '../../../../packages/domain/src/money.ts';
import type {
  DeskAction,
  DeskQuote,
  DeskRequest,
  DeskTrade,
  DeskView,
} from '../../../../packages/multichain/src/desk-types.ts';
import { networks, wallets } from '../../../../packages/multichain/src/portfolio.ts';
import { loadSelection } from './model.ts';

export const actions: Record<DeskAction, string> = {
  claim: '领取模拟资金',
  mint: '铸造 TSLA PASS',
  buy: '买入 PASS',
  sell: '卖出 PASS',
  stockBuy: '买入股票',
  stockSell: '卖出股票',
  configureExecutor: '授权执行人',
  revokeExecutor: '撤销授权',
  close: '关闭 Vault',
};
export const frames = { regular: '常规', rally: '上涨', drawdown: '回撤', recovery: '恢复' };
export function units(value: number | bigint | string, decimals = 6) {
  const raw = BigInt(value);
  return (raw < 0n ? '−' : '') + formatUnits(String(raw < 0n ? -raw : raw), decimals).replace(/\.?0+$/, '');
}
export function asset(value: number, name: string, native: string) {
  const isNative = ['native', 'SOL', native].includes(name);
  const label = isNative
    ? native
    : ['TSLA', 'AMZN'].includes(name)
      ? name + ' PASS'
      : name.replace('STOCK-', '股票 ');
  return units(value, isNative ? 9 : 6) + ' ' + label;
}
const errors: Record<string, string> = {
  ALREADY_CLAIMED: '此钱包已经领取过模拟资金。',
  MINT_CLOSED: '本期铸造已结束。',
  MINT_PRECISION: '铸造数量的最小单位必须是偶数。',
  TSLA_MINTING: 'TSLA 仍在发行期，售罄后可买卖。',
  INVALID_AMOUNT: '请输入有效的正数金额。',
  INVALID_GRANT: '请检查授权额度、滑点和有效期。',
  EXECUTOR_PERMISSION: '当前执行人未获授权或授权已失效。',
  EXECUTOR_LIMIT: '超过授权额度。',
  OPEN_POSITION: '请先卖出全部股票。',
  STALE_REVISION: '资金或行情已变化，请重新预览。',
  STALE_STATE: '账本已变动，请重新预览。',
  VAULT_CLOSED: '此 Vault 已关闭。',
  INVALID_STOCK_FRAME: '模拟时间不能倒退。',
  INSUFFICIENT: '可用余额不足。',
  ZERO_OUTPUT: '数量太小，无法成交。',
  QUOTE_CHANGED: '报价已变化，请重新预览。',
  ORDER_BUSY: '当前有待完成的订单，请稍后核对。',
  INVALID_REQUEST: '请检查操作和金额。',
  IDEMPOTENCY: '订单号和交易内容不匹配。',
};
function explain(code: string) {
  if (code.startsWith('INSUFFICIENT_')) return '余额不足，请检查可用资产。';
  return Object.hasOwn(errors, code) ? errors[code]! : '操作未完成，请刷新后核对。';
}
export function settlementText(request: DeskRequest, quote: DeskQuote) {
  const native = nativeOf(request.key);
  const grant = request.grant;
  if (grant) {
    const executor = wallets.find(
      (w) => w.network === request.key.split(':')[0] && w.owner === grant.executor,
    );
    return `授权给 ${executor?.name} · 单笔 ${units(grant.maxOrderCashRaw)} / 累计 ${units(grant.maxTotalBuyCashRaw)} AF-USDC · ${grant.maxSlippageBps} bps · 至 ${new Date(Number(grant.expiresAt) * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  }
  if (request.action === 'revokeExecutor') return '撤销当前股票交易授权';
  const receive = asset(quote.received, quote.receivedAsset, native);
  return quote.paid === 0 ? '收到 ' + receive : asset(quote.paid, quote.paidAsset, native) + ' → ' + receive;
}
const walletKey = 'alphaforge.desk.wallet';
const journal = 'alphaforge.desk.pending.v1';
const changed = 'alphaforge:desk';
export type Review = { request: DeskRequest; quote: DeskQuote };
function validQuote(q: DeskQuote) {
  return (
    Number.isSafeInteger(q.paid) &&
    q.paid >= 0 &&
    Number.isSafeInteger(q.received) &&
    q.received >= 0 &&
    typeof q.paidAsset === 'string' &&
    typeof q.receivedAsset === 'string'
  );
}
function pending(): Review | null | 'blocked' {
  try {
    const raw = sessionStorage.getItem(journal);
    if (raw === null) return null;
    const value: Review = JSON.parse(raw);
    const { request: r, quote } = value;
    if (
      JSON.stringify(value) === raw &&
      validQuote(quote) &&
      typeof r.id === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(r.id) &&
      wallets.some((w) => w.key === r.key) &&
      ['TSLA', 'AMZN'].includes(r.strategy) &&
      typeof r.action === 'string' &&
      Object.hasOwn(actions, r.action) &&
      (r.action === 'configureExecutor'
        ? !!r.grant &&
          /^[1-9]\d{0,10}$/.test(r.grant.expiresAt) &&
          /^[1-9]\d{0,15}$/.test(r.grant.maxOrderCashRaw) &&
          /^[1-9]\d{0,15}$/.test(r.grant.maxTotalBuyCashRaw) &&
          Number.isInteger(r.grant.maxSlippageBps)
        : r.grant === undefined) &&
      Number.isSafeInteger(r.revision) &&
      r.revision >= 0 &&
      typeof r.amount === 'string' &&
      /^(0|[1-9]\d*)(\.\d{1,9})?$/.test(r.amount) &&
      ['AF-USDC', 'native'].includes(r.settlement)
    )
      return value;
  } catch {
    /* Keep new orders disabled when the journal cannot be trusted. */
  }
  return 'blocked';
}
function selection() {
  const { bound } = loadSelection();
  let saved = '';
  try {
    saved = localStorage.getItem(walletKey) ?? '';
  } catch {
    /* default to a bound wallet */
  }
  return { bound, key: bound.includes(saved) ? saved : (bound[0] ?? '') };
}
function post(path: string, request: DeskRequest) {
  return fetch('/api/desk/' + path, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(60000),
  });
}
export async function quoteDesk(request: DeskRequest) {
  const response = await post('quote', request);
  const result = await response.json();
  if (!response.ok) throw new Error(explain(String(result.error)));
  if (!validQuote(result)) throw new Error('报价格式错误，请重新预览。');
  return { request, quote: result as DeskQuote };
}
function sameTrade(trade: DeskTrade, { request, quote }: Review) {
  const r = trade.request;
  return (
    typeof trade.proof?.engine === 'string' &&
    Number.isSafeInteger(trade.proof.units) &&
    trade.proof.units > 0 &&
    Number.isSafeInteger(trade.time) &&
    (Object.keys(request) as (keyof DeskRequest)[]).every(
      (k) => JSON.stringify(r[k]) === JSON.stringify(request[k]),
    ) &&
    trade.paid === quote.paid &&
    trade.received === quote.received &&
    trade.paidAsset === quote.paidAsset &&
    trade.receivedAsset === quote.receivedAsset
  );
}

export function useDesk() {
  const [view, setView] = useState<DeskView>();
  const [failed, setFailed] = useState(false);
  const [wallet, setWallet] = useState(selection);
  const [recovery, setRecovery] = useState(pending);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const reading = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const refresh = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const response = await fetch('/api/desk', {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error();
      const data: DeskView = await response.json();
      if (![data.accounts, data.wallets, data.networks, data.trades].every(Array.isArray)) throw new Error();
      if (!controller.signal.aborted) {
        setView(data);
        setFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, []);
  useEffect(() => {
    function sync() {
      setWallet(selection());
      setRecovery(pending());
      void refresh();
    }
    sync();
    const timer = window.setInterval(() => {
      if (!reading.current) void refresh();
    }, 4000);
    const events = ['focus', 'storage', 'pageshow', changed];
    events.forEach((event) => window.addEventListener(event, sync));
    return () => {
      window.clearInterval(timer);
      reading.current?.abort();
      events.forEach((event) => window.removeEventListener(event, sync));
    };
  }, [refresh]);
  function choose(key: string) {
    try {
      localStorage.setItem(walletKey, key);
      setNotice('');
      window.dispatchEvent(new Event(changed));
    } catch {
      setNotice('无法保存钱包选择，请检查浏览器存储权限。');
    }
  }
  async function commit(review: Review, replay = false) {
    if (writing.current || failed || !view) return;
    const { request } = review;
    const saved = JSON.stringify(review);
    try {
      if (replay) {
        if (sessionStorage.getItem(journal) !== saved) throw new Error();
      } else {
        if (pending() !== null || selection().key !== request.key) throw new Error();
        sessionStorage.setItem(journal, saved);
        if (sessionStorage.getItem(journal) !== saved) throw new Error();
      }
    } catch {
      setRecovery(pending() ?? 'blocked');
      setNotice('无法核对标签页原单，本次请求未发送。请检查存储并刷新。');
      return;
    }
    writing.current = true;
    setBusy(true);
    setNotice('正在核对本地交易…');
    let resolved = false;
    try {
      const response = await post('orders', request);
      const result = await response.json();
      if (response.status === 200 && sameTrade(result, review)) {
        resolved = true;
        setNotice(`${actions[request.action]}已完成 · #${request.id.slice(0, 8)}`);
      } else if (
        typeof result.error === 'string' &&
        Object.keys(result).length === 1 &&
        ((response.status === 409 &&
          ['QUOTE_CHANGED', 'IDEMPOTENCY', 'INSUFFICIENT', 'STALE_STATE', 'STALE_REVISION'].includes(
            result.error,
          )) ||
          (response.status === 400 &&
            result.error !== 'ORDER_BUSY' &&
            (Object.hasOwn(errors, result.error) || result.error.startsWith('INSUFFICIENT_'))))
      ) {
        resolved = true;
        setNotice(explain(result.error));
      } else throw new Error();
    } catch {
      setNotice('回执尚未确认，已暂停新交易。请保留此标签页，手动核对原单。');
    } finally {
      try {
        if (resolved && sessionStorage.getItem(journal) === saved) sessionStorage.removeItem(journal);
      } catch {
        setNotice('无法清理原单记录，请先核对成交记录。');
      }
      window.dispatchEvent(new Event(changed));
      writing.current = false;
      setBusy(false);
    }
  }
  return { view, failed, refresh, wallet, choose, recovery, commit, busy, notice };
}

export function nativeOf(key: string) {
  return networks.find((n) => key.startsWith(n.key + ':'))!.native;
}
