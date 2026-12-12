import { accounts } from '../../packages/solana/src/accounts.ts';
import {
  applyOrder,
  initialMarket,
  stockFrame,
  vaultState,
  type Order,
} from '../../packages/solana/src/market.ts';
import { vaultOrderInstruction } from '../../packages/solana/src/vault.ts';
import assert from 'node:assert/strict';
import { setup, simulateStep } from './market-fixture.ts';
let market = initialMarket();
const initial = setup(market);
const base: Order = { wallet: 'alice', strategy: 'AMZN', settlement: 'SOL', action: 'buy', amount: '1' };
const orders: Order[] = [
  { ...base, action: 'claim' },
  base,
  { ...base, action: 'sell', amount: '100' },
  { ...base, settlement: 'AF-USDC', amount: '5' },
  { ...base, action: 'sell', settlement: 'AF-USDC', amount: '1' },
  { ...base, action: 'mint', strategy: 'TSLA', amount: '20', settlement: 'AF-USDC' },
  { ...base, action: 'mint', strategy: 'TSLA', amount: '2' },
  { ...base, action: 'deposit', strategy: 'TSLA', amount: '12' },
  { ...base, action: 'withdraw', strategy: 'TSLA', amount: '12' },
  {
    ...base,
    wallet: 'launchTester',
    strategy: 'TSLA',
    action: 'mint',
    amount: '499978',
    settlement: 'AF-USDC',
  },
  { ...base, wallet: 'bob', strategy: 'TSLA' },
];
// Exercise small fractional inputs, fee rounding and both sides of the same pool at changing reserves.
for (let i = 1; i <= 24; i++) {
  const fraction = String(123 * i).padStart(6, '0');
  orders.push(
    { ...base, settlement: 'AF-USDC', amount: '1.' + fraction },
    { ...base, action: 'sell', settlement: i % 2 ? 'SOL' : 'AF-USDC', amount: '0.' + fraction },
  );
}
// Both strategies use segregated reserves. Keep one losing position and one profitable position
// on the same market clock to cover owner and delegated orders without rewinding fixture time.
const tsla: Order = { ...base, strategy: 'TSLA' };
orders.push(
  { ...tsla, action: 'deposit', amount: '15' },
  { ...base, action: 'deposit', amount: '25' },
  {
    ...tsla,
    action: 'configureExecutor',
    amount: '0',
    grant: {
      executor: 'bob',
      expiresAt: '1800000600',
      maxOrderCashRaw: '12000000',
      maxTotalBuyCashRaw: '14000000',
      maxSlippageBps: 100,
    },
  },
  { ...tsla, action: 'stockBuy', actor: 'bob', amount: '10' },
  { ...base, action: 'stockBuy', amount: '20' },
  { ...tsla, action: 'stockSell', actor: 'bob', frame: 'rally', amount: '0.05' },
  { ...tsla, action: 'withdraw', amount: '2' },
  { ...tsla, action: 'revokeExecutor', amount: '0' },
  { ...tsla, action: 'close', amount: '0' },
  { ...base, action: 'stockSell', frame: 'drawdown', amount: '0.2' },
  { ...base, action: 'withdraw', amount: '21' },
  { ...base, action: 'close', amount: '0' },
);
const steps = orders.map((order, index) => {
  const { result, step } = simulateStep(market, order);
  market = result.state;
  // Use a valid quote and the newly committed version so each rejection exercises its own grant rule.
  const rejectedOrders = [];
  if (order.strategy === 'TSLA') {
    const { now, price } = stockFrame('TSLA', market.frame!);
    const version = vaultState(market, accounts.alice, 'TSLA').version;
    function deniedBuy(actor: 'bob' | 'launchTester', amount: number, reason: RegExp, deadline = now + 30n) {
      const denied: Order = {
        ...tsla,
        action: 'stockBuy',
        actor,
        amount: String(amount),
        deadline: String(deadline),
      };
      assert.throws(() => applyOrder(market, denied), reason);
      const cash = BigInt(amount) * 1_000_000n;
      return vaultOrderInstruction(denied, [cash, (cash * 1_000_000n) / price, deadline, version]);
    }
    if (order.action === 'configureExecutor') {
      rejectedOrders.push(
        deniedBuy('bob', 13, /EXECUTOR_LIMIT/),
        deniedBuy('launchTester', 1, /EXECUTOR_PERMISSION/),
        deniedBuy('bob', 1, /EXECUTOR_PERMISSION/, BigInt(order.grant!.expiresAt) + 1n),
      );
    } else if (order.action === 'stockBuy') {
      rejectedOrders.push(deniedBuy('bob', 5, /EXECUTOR_LIMIT/));
    } else if (order.action === 'revokeExecutor') {
      rejectedOrders.push(deniedBuy('bob', 1, /EXECUTOR_PERMISSION/));
    }
  }
  return { ...step, rejectedOrders, testPartialDeposit: index === 7 };
});
console.log(JSON.stringify({ ...initial, steps }));
