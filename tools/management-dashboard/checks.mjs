import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, resolve, sep } from 'node:path';
import { npmCli } from '../environment/observe.mjs';

import { sanitizeLog } from './redact.mjs';
import { validateCheckReport } from './schema.mjs';
import { collectGitState as collectRepositoryGitState } from './sources.mjs';

const unitTests = [
  'test/multichain.test.ts',
  'test/multichain-allocation.test.ts',
  'test/multichain-api.test.ts',
  'test/multichain-store.test.ts',
  'test/multichain-venues.test.ts',
  'test/multichain-desk.test.ts',
  'test/multichain-workshop.test.ts',
  'test/solana-market.test.ts',
  'test/release-mock-evidence.test.mjs',
  'test/testnet-public-config.test.ts',
  'test/testnet-failed-owner-transaction.test.ts',
  'test/testnet-pools.test.ts',
  'test/testnet-deployment-evidence.test.ts',
  'test/testnet-submission-transport.test.ts',
  'test/testnet-deployment-plan.test.ts',
  'test/testnet-execution-status.test.ts',
  'test/testnet-executor-cli.test.ts',
  'test/testnet-executor-prepare.test.ts',
  'test/testnet-executor-service.test.ts',
  'test/testnet-executor.test.ts',
  'test/testnet-order-reconciler.test.ts',
  'test/testnet-reference-engine.test.ts',
  'test/testnet-restricted-submission.test.ts',
  'test/testnet-action-form.test.ts',
  'test/testnet-backups.test.ts',
  'test/testnet-evidence-journal.test.ts',
  'test/testnet-owner-actions.test.ts',
  'test/testnet-private-storage.test.ts',
  'test/testnet-startup.test.ts',
  'test/testnet-trading-integration.test.ts',
  'test/testnet-trading-routes.test.ts',
  'test/testnet-trading-runtime.test.ts',
  'test/testnet-wallet-client.test.ts',
  'test/testnet-web-build.test.mjs',
  'test/testnet-public-app.test.ts',
  'test/testnet-wallet-verifier.test.ts',
  'test/testnet-order-journal.test.ts',
  'test/testnet-trading-abi.test.ts',
  'test/testnet-trading-inventory.test.ts',
  'test/testnet-trading-reader.test.ts',
  'test/testnet-trading-performance.test.ts',
  'test/testnet-transaction-rpc.test.ts',
  'test/testnet-slither-admissions.test.mjs',
  'test/testnet-wallet-auth.test.ts',
  'test/testnet-v3-artifacts.test.mjs',
  'test/testnet-server-config.test.ts',
  'test/testnet-preflight.test.ts',
  'test/reference-paper-service.test.ts',
  'test/reference-paper.test.ts',
  'test/portfolio-market.test.ts',
  'test/continuous-market.test.ts',
  'test/pinned-rpc.test.ts',
  'test/asset-whitelist.test.ts',
  'test/market-data.test.ts',
  'test/market-capture.test.ts',
  'test/automata-engine.test.ts',
  'test/automata-store.test.ts',
  'test/automata-api.test.ts',
  'test/automata-client.test.ts',
  'test/automata-strategy.test.ts',
  'test/automata-strategy-api.test.ts',
  'test/automata-strategy-client.test.mjs',
  'test/automata-ema.test.ts',
  'test/automata-ema-client.test.mjs',
  'test/automata-ema-demo.test.mjs',
  'test/automata-research.test.mjs',
  'test/management-public-entry-boundaries.test.mjs',
  'test/environment-public-entry-boundaries.test.mjs',
  'test/html-source-ranges.test.mjs',
  'test/management-browser-inputs.qualified.test.mjs',
  'test/forum-sync-boundaries.test.mjs',
  'test/management-transport-boundaries.test.mjs',
  'test/management-dashboard-git-boundaries.test.mjs',
  'test/security-reachable-closeout.test.mjs',
  'test/coverage-cli-boundaries.test.mjs',
  'test/coverage-lifecycle-boundaries.test.mjs',
  'test/management-cli-boundaries.test.mjs',

  'test/coverage-evidence.test.mjs',
  'test/coverage-prototype-map.test.mjs',
  'test/coverage-toolchain.test.mjs',
  'test/coverage-inventory.test.mjs',
  'test/coverage-artifacts.test.mjs',
  'test/coverage-browser-runtime.test.mjs',
  'test/coverage-browser-child.test.mjs',
  'test/m3-browser-journeys.test.mjs',
  'test/local-ci.test.mjs',
  'test/local-ci-runner-closeout.test.mjs',
  'test/local-agent-integration.test.mjs',

  'test/m3-browser-runtime-set.test.ts',
  'test/ui-evm-keccak.test.ts',
  'test/ci-gates.test.mjs',
  'test/security-scanners.test.mjs',
  'test/chain-startup.test.ts',
  'test/ui-m3-vault-live-reader.test.ts',
  'test/chain-runtime.test.ts',
  'test/chain-vault-abi.test.ts',
  'test/chain-vault-integration.test.ts',
  'test/ui-m3-vault-actions.test.ts',
  'test/ui-m3-vault-allowance.test.ts',
  'test/ui-m3-vault-client.test.ts',

  'test/m3-product-runtime.test.ts',
  'test/m3-chain-action-flow.test.ts',
  'test/m3-injected-runtime.test.ts',
  'test/m3-browser-runtime.test.ts',
  'test/m3-submission-journal.test.ts',
  'test/m3-product-dialog.test.ts',

  'test/chain-api.test.ts',
  'test/m3-product-ui.test.ts',
  'test/chain-lifecycle.test.ts',
  'test/chain-rpc-manifest.test.ts',
  'test/chain-store.test.ts',
  'test/chain-sync.test.ts',
  'test/ui-chain-wallet.test.ts',
  'test/m3-deployment-template.test.mjs',

  'test/security-model.test.ts',
  'test/engineering.test.ts',
  'test/robinhood-chain.test.ts',
  'test/governance.test.mjs',
  'test/supply-chain.test.mjs',
  'test/supply-chain-workflow-boundaries.test.mjs',
  'test/threat-model.test.mjs',
  'test/planning.test.mjs',
  'test/domain.test.ts',
  'test/vault-pass.test.ts',
  'test/vault-pass-api.test.ts',
  'test/web-messages.test.ts',
  'test/management-dashboard-schema.test.mjs',
  'test/management-dashboard-sources.test.mjs',
  'test/management-dashboard-checks.test.mjs',
  'test/management-dashboard-build.test.mjs',
  'test/management-dashboard-ui.test.mjs',
  'test/management-dashboard-server.test.mjs',
  'test/public-metadata.test.mjs',
  'test/environment.test.mjs',
  'test/environment-git.test.mjs',
  'test/environment-ci.test.mjs',
  'test/environment-observation.test.mjs',
  'test/product-api.test.ts',
  'test/ui-product-client.test.ts',
  'test/ui-product-adapter.test.ts',
  'test/ui-import.test.mjs',
  'test/hackathon-ui-build.test.mjs',
  'test/agent-management.test.mjs',
  'test/agent-tooling.test.mjs',
  'test/agent-security-regressions.test.mjs',
  'test/agent-identity-bypass.test.mjs',
  'test/migration-provenance.test.mjs',
  'test/agent-identity-lifecycle.test.mjs',
  'test/agent-integration-identity.test.mjs',
  'test/ui-product-adapter-races.test.ts',
];

function executable(id, file, args, timeoutMs, profiles = ['quick', 'full']) {
  return Object.freeze({ id, available: true, file, args: Object.freeze(args), timeoutMs, profiles });
}

function unavailable(id) {
  return Object.freeze({
    id,
    available: false,
    status: 'NOT_RUN',
    reason: 'NOT_REGISTERED_IN_MANAGEMENT_COLLECTOR',
    profiles: Object.freeze(['quick', 'full']),
  });
}

export const CHECK_REGISTRY = Object.freeze([
  executable('typecheck', 'npm', ['run', 'typecheck'], 120_000),
  executable('lint', 'npm', ['run', 'lint'], 120_000),
  executable('format', 'npm', ['run', 'format:check'], 120_000),
  executable('unit', 'node', ['--test', ...unitTests], 180_000),
  executable('integration', 'node', ['--test', 'test/server.test.ts'], 120_000),
  executable('e2e', 'node', ['--test', 'test/http-e2e.test.ts'], 120_000, ['full']),
  executable('secret-scan', 'npm', ['run', 'secrets:check'], 120_000),
  executable('public-metadata', 'npm', ['run', 'privacy:check'], 120_000),
  executable('dependency-audit', 'npm', ['run', 'audit:dependencies'], 180_000, ['full']),
  executable('build', 'npm', ['run', 'build'], 180_000),
  executable('planning-consistency', 'npm', ['run', 'planning:check'], 120_000),
  unavailable('foundry'),
  unavailable('fuzz'),
  unavailable('invariant'),
  unavailable('slither'),
]);

const checksById = new Map(CHECK_REGISTRY.map((check) => [check.id, check]));

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function safeEnvironment() {
  const env = {
    CI: '1',
    LC_ALL: 'C',
    PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter),
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

function appendBounded(current, chunk, maximum) {
  if (Buffer.byteLength(current, 'utf8') >= maximum) return current;
  const combined = `${current}${chunk}`;
  if (Buffer.byteLength(combined, 'utf8') <= maximum) return combined;
  return sanitizeLog(combined, { maxBytes: maximum });
}

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

async function groupDisappeared(groupExists) {
  for (let attempt = 0; attempt < 40 && groupExists(); attempt++) await delay(25);
  return !groupExists();
}

// Trusted local command supervision, not OS isolation: detached descendants can escape this group.
async function spawnProcess({ file, args, cwd, timeoutMs, maxOutputBytes }) {
  // npm.cmd cannot be executed without a shell on Windows. Keep shell:false and
  // bind both npm and node to the approved current Node installation.
  const executable = ['node', 'npm'].includes(file) ? process.execPath : file;
  const executableArgs = file === 'npm' ? [npmCli(), ...args] : args;
  return new Promise((resolveProcess) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let closed = false;
    let signalFailed = false;
    let groupRetired = false;
    let escalation;
    let hardDeadline;
    const nativeGroup = process.platform !== 'win32';
    const child = spawn(executable, executableArgs, {
      cwd,
      env: safeEnvironment(),
      shell: false,
      detached: nativeGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(escalation);
      clearTimeout(hardDeadline);
      if (!closed) {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }
      resolveProcess(result);
    };
    const groupExists = () => {
      if (!child.pid || groupRetired) return false;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (error) {
        if (error.code === 'ESRCH') {
          // Never signal a numeric process-group ID after its first observed disappearance.
          groupRetired = true;
          return false;
        }
        // EPERM or an unexpected OS error leaves cleanup unconfirmed.
        return true;
      }
    };
    const signalProcess = (signal) => {
      if (!child.pid) return;
      try {
        if (nativeGroup) {
          if (groupExists()) process.kill(-child.pid, signal);
        } else if (child.exitCode === null && child.signalCode === null && !child.kill(signal))
          signalFailed = true;
      } catch (error) {
        if (error.code === 'ESRCH') groupRetired = true;
        else signalFailed = true;
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      signalProcess('SIGTERM');
      // kill() may synchronously emit an error that settles the check.
      if (settled) return;
      escalation = setTimeout(() => signalProcess('SIGKILL'), 1000);
      hardDeadline = setTimeout(() => {
        signalProcess('SIGKILL');
        finish({ exitCode: 124, stdout, stderr, timedOut: true, cleanupConfirmed: false });
      }, 2000);
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout = appendBounded(stdout, chunk.toString('utf8'), maxOutputBytes);
    });
    child.stderr.on('data', (chunk) => {
      stderr = appendBounded(stderr, chunk.toString('utf8'), maxOutputBytes);
    });
    child.on('error', () => {
      if (settled) return;
      finish({
        exitCode: timedOut ? 124 : 127,
        stdout,
        stderr: `${stderr}PROCESS_ERROR`,
        timedOut,
        cleanupConfirmed: !child.pid && !timedOut,
      });
      // Settle before cleanup: a synchronous kill error must not reenter this handler.
      if (child.pid) signalProcess('SIGKILL');
    });
    child.once('exit', () => {
      if (nativeGroup) groupExists();
    });
    child.once('close', (code) => {
      closed = true;
      if (settled) return;
      void (async () => {
        let cleanupConfirmed = !signalFailed;
        if (nativeGroup && child.pid) {
          if (!(await groupDisappeared(groupExists))) {
            if (settled) return;
            signalProcess('SIGKILL');
            await groupDisappeared(groupExists);
            cleanupConfirmed = false;
          }
        } else if (timedOut) cleanupConfirmed = false;
        if (settled) return;
        finish({
          exitCode: timedOut ? 124 : (code ?? 127),
          stdout,
          stderr,
          timedOut,
          cleanupConfirmed: cleanupConfirmed && !signalFailed,
        });
      })().catch(() => finish({ exitCode: 127, stdout, stderr, timedOut, cleanupConfirmed: false }));
    });
  });
}

function iso(clock) {
  return clock().toISOString();
}

function duration(startedAt, finishedAt) {
  return Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
}

function normalizedLog(result, maximum) {
  const parts = [];
  if (result.timedOut) parts.push('TIMEOUT');
  if (result.cleanupConfirmed === false) parts.push('CLEANUP_UNCONFIRMED');
  if (result.stdout) parts.push(result.stdout.trimEnd());
  if (result.stderr) parts.push(result.stderr.trimEnd());
  const text = parts.filter(Boolean).join('\n') || '(no output)';
  const sanitized = sanitizeLog(text, { maxBytes: Math.max(1, maximum - 1) });
  return `${sanitized.trimEnd()}\n`;
}

export function parseProfileArgs(args) {
  const profiles = [];
  for (const argument of args) {
    if (!argument.startsWith('--profile=')) throw new Error(`Unknown argument: ${argument}`);
    profiles.push(argument.slice('--profile='.length));
  }
  if (profiles.length > 1) throw new Error('Only one profile may be selected');
  const profile = profiles[0] ?? 'full';
  if (!['quick', 'full'].includes(profile)) throw new Error(`Invalid profile: ${profile}`);
  return profile;
}

export async function runCheck(id, context) {
  const check = checksById.get(id);
  requireCondition(check, `Unknown check: ${id}`);
  requireCondition(/^[0-9a-f]{40}$/.test(context.commit ?? ''), 'Check context requires a full commit hash');
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(context.runId ?? ''), 'Invalid check run ID');
  const clock = context.clock ?? (() => new Date());
  const startedAt = iso(clock);
  const evidence = `.checks/management/${context.runId}/${check.id}.log`;
  if (!check.available) {
    const finishedAt = iso(clock);
    return {
      record: {
        id: check.id,
        status: 'NOT_RUN',
        startedAt,
        finishedAt,
        durationMs: duration(startedAt, finishedAt),
        exitCode: null,
        reason: check.reason,
      },
      log: `NOT_RUN: ${check.reason}\n`,
    };
  }

  const runProcess = context.runProcess ?? spawnProcess;
  let result;
  try {
    result = await runProcess({
      file: check.file,
      args: [...check.args],
      cwd: context.root,
      timeoutMs: check.timeoutMs,
      maxOutputBytes: context.maxLogBytes ?? 65_536,
    });
  } catch {
    result = {
      exitCode: 127,
      stdout: '',
      stderr: 'PROCESS_ERROR',
      timedOut: false,
      cleanupConfirmed: false,
    };
  }
  const finishedAt = iso(clock);
  const cleanupConfirmed = result.cleanupConfirmed !== false;
  const exitCode = result.timedOut ? 124 : !cleanupConfirmed && result.exitCode === 0 ? 127 : result.exitCode;
  return {
    record: {
      id: check.id,
      status: exitCode === 0 && cleanupConfirmed ? 'PASS' : 'FAIL',
      startedAt,
      finishedAt,
      durationMs: duration(startedAt, finishedAt),
      exitCode,
      evidence,
    },
    log: normalizedLog(result, context.maxLogBytes ?? 65_536),
    cleanupConfirmed,
  };
}

function contained(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

async function containedEvidenceDirectory(root, relativeDirectory, options = {}) {
  const realRoot = await realpath(root);
  let current = realRoot;
  for (const component of relativeDirectory.split('/')) {
    requireCondition(
      component === '.checks' || /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(component),
      'CHECK_EVIDENCE_PATH_UNSAFE',
    );
    const candidate = resolve(current, component);
    requireCondition(contained(realRoot, candidate), 'CHECK_EVIDENCE_PATH_UNSAFE');
    let metadata;
    try {
      metadata = await lstat(candidate);
    } catch (error) {
      requireCondition(error?.code === 'ENOENT' && options.create === true, 'CHECK_EVIDENCE_PATH_UNSAFE');
      try {
        await mkdir(candidate, { mode: 0o700 });
      } catch (mkdirError) {
        if (mkdirError?.code !== 'EEXIST') throw mkdirError;
      }
      metadata = await lstat(candidate);
    }
    requireCondition(!metadata.isSymbolicLink() && metadata.isDirectory(), 'CHECK_EVIDENCE_PATH_UNSAFE');
    const canonical = await realpath(candidate);
    requireCondition(canonical === candidate && contained(realRoot, canonical), 'CHECK_EVIDENCE_PATH_UNSAFE');
    current = canonical;
  }
  return { directory: current, root: realRoot };
}

async function verifyEvidenceDirectory(realRoot, directory) {
  const metadata = await lstat(directory);
  requireCondition(!metadata.isSymbolicLink() && metadata.isDirectory(), 'CHECK_EVIDENCE_PATH_UNSAFE');
  const canonical = await realpath(directory);
  requireCondition(canonical === directory && contained(realRoot, canonical), 'CHECK_EVIDENCE_PATH_UNSAFE');
}

async function atomicWrite(realRoot, directory, filename, content, beforeRename) {
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(filename), 'CHECK_EVIDENCE_PATH_UNSAFE');
  await verifyEvidenceDirectory(realRoot, directory);
  const path = resolve(directory, filename);
  requireCondition(dirname(path) === directory && contained(realRoot, path), 'CHECK_EVIDENCE_PATH_UNSAFE');
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (beforeRename) await beforeRename();
    await verifyEvidenceDirectory(realRoot, directory);
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function requireCleanGitState(state, errorCode) {
  requireCondition(state?.status === 'READY', errorCode);
  requireCondition(/^[0-9a-f]{40}$/.test(state.commit ?? ''), errorCode);
  requireCondition(/^[0-9a-f]{40}$/.test(state.tree ?? ''), errorCode);
  requireCondition(
    typeof state.branch === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/.test(state.branch) &&
      !state.branch.includes('..') &&
      !state.branch.includes('@{'),
    errorCode,
  );
  requireCondition(state.dirtyFiles === 0, errorCode);
  return state;
}

function requireUnchangedGitState(initial, current) {
  requireCleanGitState(current, 'CHECK_GIT_CHANGED_DURING_RUN');
  requireCondition(current.commit === initial.commit, 'CHECK_GIT_CHANGED_DURING_RUN');
  requireCondition(current.tree === initial.tree, 'CHECK_GIT_CHANGED_DURING_RUN');
  requireCondition(current.branch === initial.branch, 'CHECK_GIT_CHANGED_DURING_RUN');
}

export async function runChecks(context) {
  const profile = context.profile ?? 'full';
  requireCondition(['quick', 'full'].includes(profile), `Invalid profile: ${profile}`);
  requireCondition(typeof context.root === 'string' && context.root.length > 0, 'Check root is required');
  const collectGit = context.collectGitState ?? collectRepositoryGitState;
  const initialGit = requireCleanGitState(await collectGit(context.root, 'master'), 'CHECK_GIT_NOT_CLEAN');
  if (context.commit !== undefined)
    requireCondition(context.commit === initialGit.commit, 'CHECK_GIT_COMMIT_MISMATCH');
  const clock = context.clock ?? (() => new Date());
  const runId =
    context.runId ?? `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${initialGit.commit.slice(0, 12)}`;
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(runId), 'Invalid check run ID');
  const evidenceDirectory = await containedEvidenceDirectory(context.root, `.checks/management/${runId}`, {
    create: true,
  });
  const managementDirectory = dirname(evidenceDirectory.directory);
  await verifyEvidenceDirectory(evidenceDirectory.root, managementDirectory);
  const startedAt = iso(clock);
  const selected = CHECK_REGISTRY.filter((check) => check.profiles.includes(profile));
  const records = [];
  const logs = [];
  for (const check of selected) {
    const result = await runCheck(check.id, { ...context, commit: initialGit.commit, clock, runId });
    if (result.cleanupConfirmed === false) {
      await atomicWrite(evidenceDirectory.root, evidenceDirectory.directory, `${check.id}.log`, result.log);
      throw new Error('CHECK_PROCESS_CLEANUP_UNCONFIRMED');
    }
    records.push(result.record);
    logs.push({ id: check.id, text: result.log });
    requireUnchangedGitState(initialGit, await collectGit(context.root, 'master'));
  }
  const finishedAt = iso(clock);
  const report = {
    schemaVersion: 1,
    complete: true,
    profile,
    branch: initialGit.branch,
    commit: initialGit.commit,
    tree: initialGit.tree,
    startedAt,
    finishedAt,
    checks: records,
  };
  validateCheckReport(report);

  for (const log of logs)
    await atomicWrite(evidenceDirectory.root, evidenceDirectory.directory, `${log.id}.log`, log.text);
  await atomicWrite(
    evidenceDirectory.root,
    managementDirectory,
    'latest.json',
    `${JSON.stringify(report, null, 2)}\n`,
    async () => {
      const finalGit = await collectGit(context.root, 'master');
      requireUnchangedGitState(initialGit, finalGit);
    },
  );
  return report;
}
