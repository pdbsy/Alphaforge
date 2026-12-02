import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, inspect, assertUnchanged, run, emit, main } from './context.mjs';
import { installScanner } from '../security/bootstrap.mjs';
import { buildInventory } from '../security/inputs.mjs';
import { classifyOSV, decodeReport } from '../security/results.mjs';

export function readOsvInventory() {
  const npmLock = 'package-lock.json';
  const contractLock = 'contracts/toolchain.lock.json';
  const coverageLock = 'planning/coverage-instrumentation.package-lock.json';
  const browserLock = 'planning/coverage-toolchain.lock.json';
  const pythonLocks = [
    'contracts/requirements-slither.lock',
    'contracts/requirements-slither-linux-x64.lock',
    'tools/security/requirements-semgrep-darwin-arm64.lock',
    'tools/security/requirements-semgrep-linux-x64.lock',
    'tools/solana/requirements-svm.txt',
  ];
  const files = [npmLock, contractLock, coverageLock, browserLock, ...pythonLocks];
  const inputs = Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), 'utf8')]));
  const inventory = buildInventory({
    npmLock: JSON.parse(inputs[npmLock]),
    contractLock: JSON.parse(inputs[contractLock]),
    pythonLocks: pythonLocks.map((source) => ({ source, text: inputs[source] })),
    extraNpmLocks: [{ source: coverageLock, lock: JSON.parse(inputs[coverageLock]) }],
    browserPackage: {
      source: `${browserLock}#browser.package`,
      ...JSON.parse(inputs[browserLock]).browser.package,
    },
    requireCoverage: true,
  });
  const inputHashes = Object.fromEntries(
    files.map((file) => [file, createHash('sha256').update(inputs[file]).digest('hex')]),
  );
  return { inventory, inputHashes };
}

await main(import.meta.url, async () => {
  const before = inspect();
  assertUnchanged(before, before);
  const { inventory, inputHashes } = readOsvInventory();
  const tool = await installScanner('osv');
  try {
    const manifest = join(tool.directory, 'osv-scanner.json'),
      config = join(tool.directory, 'osv-scanner.toml');
    writeFileSync(
      manifest,
      JSON.stringify({ results: [{ packages: inventory.packages.map((p) => ({ package: p })) }] }),
    );
    writeFileSync(config, '');
    const result = run(
      tool.binary,
      [
        'scan',
        'source',
        '--lockfile',
        `osv-scanner:${manifest}`,
        '--config',
        config,
        '--format',
        'json',
        '--all-packages',
        '--all-vulns',
        '--no-resolve',
      ],
      { cwd: tool.directory, env: tool.env, timeout: 300000 },
    );
    const report = classifyOSV({ ...result, report: decodeReport(result.stdout) }, inventory.packages);
    assertUnchanged(before, inspect());
    emit({
      gate: 'osv-scanner',
      ...before,
      ...report,
      version: tool.version,
      scannerLockSha256: tool.lockSha256,
      inputHashes,
      inventorySha256: createHash('sha256').update(JSON.stringify(inventory.packages)).digest('hex'),
      npmEntries: inventory.npmEntries,
      pythonEntries: inventory.pythonEntries,
      extraNpmEntries: inventory.extraNpmEntries,
      browserEntries: inventory.browserEntries,
      sourceCounts: inventory.sourceCounts,
      packageSources: inventory.packageSources,
      unmapped: inventory.unmapped,
      boundary:
        'All reported advisories block. Exact npm/PyPI and identified Git package inventory; known advisory coverage only, no independent audit or full native toolchain coverage.',
    });
  } finally {
    tool.cleanup();
  }
});
