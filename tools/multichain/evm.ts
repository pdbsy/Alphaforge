import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { AbiCoder, encodeBytes32String, keccak256 } from 'ethers';
import { networks, wallets } from '../../packages/multichain/src/portfolio.ts';
import type { Proof } from '../../packages/multichain/src/types.ts';
import { verifyVaultBook, type BookSimulation } from './book.ts';

const contracts = resolve(import.meta.dirname, '../../contracts');
const checks = resolve(contracts, '../.checks/af-chain01');
const bin = join(checks, 'toolchain/bin');
const forge = join(bin, 'forge');
const harness = join(import.meta.dirname, 'MultichainVault.t.sol');
const execute = promisify(execFile);
const registry = new Map(wallets.map((wallet) => [wallet.key, { ...wallet }]));

function request({
  key,
  wallet,
  strategy,
  side,
  raw,
  cashBefore,
  passBefore,
  lockedBefore,
  book,
}: BookSimulation) {
  const registered = registry.get(key);
  const chainId = networks.find((network) => network.key === registered?.network)?.chainId;
  if (
    !registered ||
    !chainId ||
    ![97, 1952, 11155111, 998, 46630].includes(chainId) ||
    wallet?.key !== key ||
    wallet.network !== registered.network ||
    wallet.owner !== registered.owner ||
    wallet.address !== registered.address ||
    wallet.initialRaw !== registered.initialRaw ||
    (strategy !== 'TSLA' && strategy !== 'AMZN') ||
    (side !== 'deposit' && side !== 'withdraw')
  )
    throw new Error('INVALID_EVM_ROUTE');

  // Cash can also back the other strategy. PASS is unique to this strategy.
  if (
    ![raw, cashBefore, passBefore, lockedBefore].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    raw === 0 ||
    (book === undefined &&
      (passBefore + lockedBefore !== registered.initialRaw ||
        cashBefore + lockedBefore > registered.initialRaw ||
        raw > (side === 'deposit' ? Math.min(cashBefore, passBefore) : lockedBefore)))
  )
    throw new Error('INVALID_EVM_BALANCE');

  const payload = AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'bytes32', 'bool', 'uint256', 'uint256', 'uint256', 'uint256'],
    [
      chainId,
      registered.address,
      encodeBytes32String(strategy),
      side === 'deposit',
      raw,
      cashBefore,
      passBefore,
      lockedBefore,
    ],
  );
  return { chainId, payload };
}

async function verifyHash(file: string, expected: string) {
  if ((await realpath(file)) !== file) throw new Error('EVM_UNEXPECTED_PATH');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('EVM_HASH_MISMATCH');
}

async function checkTools() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('EVM_UNSUPPORTED_HOST');
  const lock = JSON.parse(await readFile(join(contracts, 'toolchain.lock.json'), 'utf8'));
  const pins = JSON.parse(await readFile(join(contracts, 'openzeppelin-pragma-pins.json'), 'utf8'));
  // The Foundry lock identifies the archive. Pin its extracted Darwin arm64 1.5.1 executable here.
  await verifyHash(forge, '051dc63dd492b3eb85a8d4fecafd4b0701ad9b2b2ece92237e9ceee3f589ad5c');
  await verifyHash(join(bin, 'solc'), lock.solc.sha256);
  for (const { path, derivedSha256 } of pins.files)
    await verifyHash(join(contracts, 'node_modules/@alphaforge/openzeppelin-pinned', path), derivedSha256);
}

async function simulate(chainId: number, payload: string, work: string): Promise<Proof> {
  const { stdout } = await execute(
    forge,
    [
      'test',
      '--offline',
      '--threads',
      '1',
      '--match-path',
      harness,
      '--chain-id',
      String(chainId),
      '--use',
      join(bin, 'solc'),
      '--out',
      join(work, 'out'),
      '--cache-path',
      join(work, 'cache'),
      '--json',
      '-vv',
    ],
    {
      cwd: contracts,
      env: {
        PATH: bin + ':/usr/bin:/bin',
        FOUNDRY_DIR: join(work, 'foundry'),
        SVM_HOME: join(work, 'svm'),
        FOUNDRY_PROFILE: 'default',
        FOUNDRY_TEST: import.meta.dirname,
        FOUNDRY_TEST_FAILURES_FILE: join(work, 'test-failures'),
        AF_MULTICHAIN_REQUEST: payload,
      },
      timeout: 30_000,
      maxBuffer: 256 * 1024,
    },
  );
  const suites = JSON.parse(stdout);
  const tests = suites[harness + ':MultichainVaultTest']?.test_results;
  const result = tests?.['test_MultichainVault()'];
  const logs = result?.decoded_logs;
  const units = Number(logs?.[1]);
  if (
    result?.status !== 'Success' ||
    Object.keys(suites).length !== 1 ||
    Object.keys(tests).length !== 1 ||
    !Array.isArray(logs) ||
    logs.length !== 2 ||
    logs[0] !== keccak256(payload) ||
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    String(units) !== logs[1]
  )
    throw new Error('INVALID_EVM_RECEIPT');
  return { engine: 'Forge EVM', units };
}

export async function verifyEvm(input: BookSimulation): Promise<Proof> {
  const { chainId, payload } = request(input);
  if (input.book !== undefined) {
    const proof = await verifyVaultBook(input, input.book);
    if (proof !== 'forge') return proof;
  }
  let work: string;
  try {
    await checkTools();
    work = await mkdtemp(join(checks, 'multichain-'));
  } catch {
    throw new Error('EVM_TOOLCHAIN_UNAVAILABLE');
  }
  try {
    return await simulate(chainId, payload, work);
  } catch {
    // Never forward child logs, local tool paths or environment values to the server.
    throw new Error('EVM_VERIFICATION_FAILED');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
