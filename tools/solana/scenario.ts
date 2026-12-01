import { initialMarket, type Order } from '../../packages/solana/src/market.ts';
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
const steps = orders.map((order) => {
  const { result, step } = simulateStep(market, order);
  market = result.state;
  return step;
});
console.log(JSON.stringify({ ...initial, steps }));
