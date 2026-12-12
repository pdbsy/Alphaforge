import { parseUnits } from '../../../../packages/domain/src/money.ts';
import { wallets, type Plan, type RequestPlan } from '../../../../packages/multichain/src/portfolio.ts';

type Confirmed = Required<RequestPlan>;
export type Draft = Omit<Confirmed, 'id'>;
export type Recovery = Confirmed | null | 'blocked';

const key = 'alphaforge.multichain.pending.v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Validate the saved intent independently of today's balances. The original order may
// already have consumed all available funds, in which case recalculating it would fail.
function valid(request: Confirmed) {
  const { id, amount, keys, strategy, side, expected } = request;
  if (
    Object.keys(request).length !== 6 ||
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof amount !== 'string' ||
    amount.length > 24 ||
    (strategy !== 'TSLA' && strategy !== 'AMZN') ||
    (side !== 'deposit' && side !== 'withdraw') ||
    !Array.isArray(keys) ||
    !keys.length ||
    new Set(keys).size !== keys.length ||
    !keys.every((id) => wallets.some((wallet) => wallet.key === id)) ||
    !Array.isArray(expected) ||
    !expected.length
  )
    return false;
  const available = new Set(keys);
  let total = 0;
  for (const leg of expected) {
    if (
      Object.keys(leg).length !== 2 ||
      !available.delete(leg.key) ||
      !Number.isSafeInteger(leg.raw) ||
      leg.raw <= 0
    )
      return false;
    total += leg.raw;
  }
  return Number.isSafeInteger(total) && String(total) === parseUnits(amount, 6);
}

export function readRecovery(): Recovery {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved === null) return null;
    const request: Confirmed = JSON.parse(saved);
    if (valid(request) && JSON.stringify(request) === saved) return request;
  } catch {
    // An unreadable journal must not be treated as an empty one.
  }
  return 'blocked';
}

export function prepare(draft: Draft | 'recover', recovery: Recovery): Confirmed {
  const saved = readRecovery();
  if (draft === 'recover') {
    if (!saved || saved === 'blocked' || JSON.stringify(saved) !== JSON.stringify(recovery)) {
      throw new Error('RECOVERY_CHANGED');
    }
    return saved;
  }
  if (saved !== null || recovery !== null) throw new Error('RECOVERY_REQUIRED');
  const request = { ...draft, id: crypto.randomUUID() };
  if (!valid(request)) throw new Error('INVALID_REQUEST');
  const body = JSON.stringify(request);
  sessionStorage.setItem(key, body);
  if (sessionStorage.getItem(key) !== body) throw new Error('RECOVERY_NOT_SAVED');
  return request;
}

export function forgetConfirmed(request: Confirmed): Recovery {
  try {
    if (sessionStorage.getItem(key) === JSON.stringify(request)) {
      sessionStorage.removeItem(key);
      if (sessionStorage.getItem(key) === null) return null;
    }
  } catch {
    // Preserve the lock even if the server receipt was valid.
  }
  return 'blocked';
}

export function matches(request: Confirmed, order: Plan) {
  return (
    order.id === request.id &&
    order.amount === request.amount &&
    order.side === request.side &&
    order.strategy === request.strategy &&
    JSON.stringify(order.keys) === JSON.stringify(request.keys) &&
    Array.isArray(order.legs) &&
    order.legs.length === request.expected.length &&
    order.legs.every(
      (leg, i) =>
        leg.key === request.expected[i]!.key &&
        leg.raw === request.expected[i]!.raw &&
        ['pending', 'settled', 'cancelled'].includes(leg.status),
    )
  );
}

// Only explicit pre-execution rejections from this API release the journal.
// Timeouts, unknown status/code pairs and VM failures cannot establish rejection.
export function rejected(status: number, code: string) {
  return (
    (status === 409 && ['QUOTE_CHANGED', 'INSUFFICIENT', 'IDEMPOTENCY'].includes(code)) ||
    (status === 400 && code === 'BAD_REQUEST') ||
    (status === 413 && code === 'TOO_LARGE') ||
    (status === 403 && code === 'ORIGIN') ||
    (status === 415 && code === 'CONTENT_TYPE')
  );
}
