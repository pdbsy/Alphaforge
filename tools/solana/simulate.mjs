import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { settlementSnapshot } from '../../packages/solana/src/market.ts';
import { restore, setup, simulateStep } from './market-fixture.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const python = fileURLToPath(
  new URL(
    process.platform === 'win32'
      ? '../../.checks/solana-svm/Scripts/python.exe'
      : '../../.checks/solana-svm/bin/python',
    import.meta.url,
  ),
);

export async function simulateOrder(body) {
  const { order, balances, claimed, vaults, frame } = body;
  if (
    !order ||
    typeof order.amount !== 'string' ||
    order.amount.length > 40 ||
    (order.minOutRaw !== undefined &&
      (typeof order.minOutRaw !== 'string' || !/^[0-9]{1,20}$/.test(order.minOutRaw)))
  ) {
    throw new Error('INVALID_ORDER');
  }
  const state = restore(balances, claimed, vaults, frame);
  const { result, step } = simulateStep(state, order);
  const scenario = { ...setup(state), steps: [step] };
  return new Promise((resolve, reject) => {
    const child = execFile(
      python,
      ['-I', 'tools/solana/verify_svm.py', '--order'],
      { cwd: root, env: {}, timeout: 8000, maxBuffer: 32 * 1024 },
      (error, stdout) => {
        if (error) return reject(new Error('SVM_UNAVAILABLE'));
        try {
          const { computeUnits } = JSON.parse(stdout);
          if (!Number.isSafeInteger(computeUnits) || computeUnits <= 0) throw new Error();
          resolve({ computeUnits, settlement: settlementSnapshot(result) });
        } catch {
          reject(new Error('SVM_UNAVAILABLE'));
        }
      },
    );
    child.stdin.on('error', () => reject(new Error('SVM_UNAVAILABLE')));
    child.stdin.end(JSON.stringify(scenario));
  });
}
