import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const branch = 'macbeth01/AF-M3-CLOSEOUT';
const repository = 'pdbsy/quantpass-arbitrum-hackathon';
const repo = { full_name: repository };
const title = '[Macbeth01][AF-M3-CLOSEOUT] Integrate reviewed sources';
function fixture(t, profile = { branch, task: 'AF-M3-CLOSEOUT', title }) {
  const { branch: integrationBranch, task: integrationTask, title: integrationTitle } = profile;
  const root = mkdtempSync(join(tmpdir(), 'af-integration-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const k of Object.keys(env)) if (k.startsWith('GITHUB_')) delete env[k];
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'master');
  git('config', 'user.name', 'Identity fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('remote', 'add', 'origin', 'https://github.com/pdbsy/quantpass-arbitrum-hackathon.git');
  git('commit', '--allow-empty', '-qm', 'Initial fixture');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/master', base);
  const sources = [];
  for (const n of [2, 3, 4, 5]) {
    const agent = `Macbeth0${n}`;
    const task = `AF-FIXTURE-0${n}`;
    const sourceBranch = `macbeth0${n}/fixture`;
    git('switch', '-qc', sourceBranch, base);
    git(
      'commit',
      '--allow-empty',
      '-qm',
      `[${agent}][${task}] Source`,
      '-m',
      `Agent-ID: ${agent}\nTask-ID: ${task}`,
    );
    const head = git('rev-parse', 'HEAD');
    git('update-ref', `refs/remotes/origin/${sourceBranch}`, head);
    sources.push({ agent, task, branch: sourceBranch, head });
  }
  git('switch', '-qc', integrationBranch, base);
  const manager = (message = 'Integrate source', task = integrationTask) => [
    '-m',
    `[Macbeth01][${task}] ${message}`,
    '-m',
    `Agent-ID: Macbeth01\nTask-ID: ${task}`,
  ];
  for (const source of sources) git('merge', '--no-ff', ...manager(), source.head);
  const manifest = {
    schema_version: 1,
    repository: 'pdbsy/quantpass-arbitrum-hackathon',
    branch: integrationBranch,
    task: integrationTask,
    base,
    sources,
  };
  mkdirSync(join(root, 'docs/management/agents/integrations'), { recursive: true });
  mkdirSync(join(root, 'tools/environment'), { recursive: true });
  for (const name of [
    'agent-identity.mjs',
    'agent-identity-set.mjs',
    'check-agent-identity.mjs',
    'preserved-source-identity.mjs',
    'solana-integration-identity.mjs',
    'environment/policy.mjs',
    'agent-integration-identity.mjs',
  ]) {
    const path = new URL(`../tools/${name}`, import.meta.url);
    if (existsSync(path)) copyFileSync(path, join(root, 'tools', name));
  }
  function record(value = manifest, task = integrationTask) {
    writeFileSync(
      join(root, `docs/management/agents/integrations/${integrationTask}.json`),
      JSON.stringify(value),
    );
    git('add', 'docs');
    git('commit', '--allow-empty', ...manager('Record sources', task));
    return git('rev-parse', 'HEAD');
  }
  record();
  return {
    root,
    git,
    manifest,
    record,
    sources,
    base,
    env,
    run(options = {}) {
      const head = git('rev-parse', 'HEAD');
      const event = options.event ?? {
        pull_request: {
          title: integrationTitle,
          head: { ref: integrationBranch, sha: head, repo },
          base: { ref: 'master', sha: base, repo },
        },
      };
      writeFileSync(join(root, 'event.json'), JSON.stringify(event));
      return spawnSync(
        process.execPath,
        [
          options.canonical
            ? fileURLToPath(new URL('../tools/check-agent-identity.mjs', import.meta.url))
            : 'tools/check-agent-identity.mjs',
          ...(options.args ?? []),
        ],
        {
          cwd: root,
          env: {
            ...env,
            GITHUB_EVENT_NAME: options.name ?? 'pull_request',
            GITHUB_EVENT_PATH: join(root, 'event.json'),
            ...(options.canonical ? { GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root } : {}),
          },
          encoding: 'utf8',
        },
      );
    },
  };
}
function succeeds(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
}
function rejects(result, pattern) {
  assert.notEqual(result.status, 0);
  if (pattern) assert.match(result.stdout + result.stderr, pattern);
}

test('real Git record separators cannot make malformed worker or manager history admissible', async (t) => {
  const s = fixture(t);
  const before = s.git('rev-parse', 'HEAD');
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth01][AF-M3-CLOSEOUT] Delimiter fixture',
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-M3-CLOSEOUT\n\x1eSYNTHETIC_VALID_GIT_MESSAGE_FRAGMENT',
  );
  const head = s.git('rev-parse', 'HEAD');
  const { verifyManagerIntegration } = await import('../tools/agent-integration-identity.mjs');
  assert.throws(
    () =>
      verifyManagerIntegration(s.root, {
        branch,
        head,
        prTitle: title,
        pullBase: { ref: 'master', sha: s.base, repo },
      }),
    /subject|metadata|identity|Invalid/i,
  );
  const script = `
    import assert from 'node:assert/strict';
    import {commitsInRange} from ${JSON.stringify(new URL('../tools/check-agent-identity.mjs', import.meta.url).href)};
    import {validateCommitSetIdentity} from ${JSON.stringify(new URL('../tools/agent-identity-set.mjs', import.meta.url).href)};
    const commits=commitsInRange(${JSON.stringify(before)},${JSON.stringify(head)});
    assert.equal(commits.length,2);
    assert.equal(commits[1].sha,'SYNTHETIC_VALID_GIT_MESSAGE_FRAGMENT');
    assert.equal(commits[1].subject,undefined);
    assert.equal(commits[1].body,'');
    assert.throws(()=>validateCommitSetIdentity({branch:${JSON.stringify(branch)},prTitle:${JSON.stringify(title)},commits}));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: s.root,
    env: { ...s.env, GIT_DIR: join(s.root, '.git'), GIT_WORK_TREE: s.root },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(child.status, 0, child.stderr);
});

test('canonical identity entrypoint validates actual Git fixture ranges and rejects forged PR binding', (t) => {
  const s = fixture(t);
  const head = s.git('rev-parse', 'HEAD');
  const canonical = { canonical: true };
  const basePull = {
    title,
    head: { ref: branch, sha: head, repo },
    base: { ref: 'master', sha: s.base, repo },
  };
  const valid = s.run(canonical);
  succeeds(valid);
  assert.match(valid.stdout, /Integration identity: .* records verified/);
  for (const pull of [
    { ...basePull, head: { ...basePull.head, ref: 'macbeth01/other' } },
    { ...basePull, base: { ...basePull.base, ref: 'other' } },
    { ...basePull, head: { ...basePull.head, repo: { full_name: 'foreign/repository' } } },
    { ...basePull, base: { ...basePull.base, repo: { full_name: 'foreign/repository' } } },
  ])
    rejects(
      s.run({ ...canonical, args: ['--branch', branch], event: { pull_request: pull } }),
      /canonical head\/base/,
    );
  succeeds(
    s.run({
      ...canonical,
      name: 'push',
      event: { ref: `refs/heads/${branch}`, before: s.base, after: head },
    }),
  );
  succeeds(s.run({ ...canonical, name: '', event: {} }));
  rejects(
    s.run({
      ...canonical,
      name: 'merge_group',
      event: {
        merge_group: {
          head_sha: head,
          base_sha: s.base,
          head_ref: 'refs/heads/gh-readonly-queue/master/fixture',
          base_ref: 'refs/heads/master',
        },
      },
    }),
    /Integration merge queue is not authorized/,
  );
  s.git('switch', '--detach', head);
  s.git('commit', '--allow-empty', '-qm', 'Ordinary detached maintenance');
  // The root commit has no worker declarations, so use an exact empty range.
  const detached = s.run({ ...canonical, name: '', event: {}, args: ['--base', 'HEAD'] });
  succeeds(detached);
  assert.match(detached.stdout, /skipped for non-worker branch: detached/);
});

test('registered integration accepts preserved mixed worker history and manager merge commits', (t) => {
  const s = fixture(t);
  succeeds(s.run());
});
test('Phase One integration preserves attribution and rejects incomplete source registration', (t) => {
  const s = fixture(t, {
    branch: 'macbeth01/m3-phase1-closeout',
    task: 'M3-01-PHASE1-CLOSEOUT',
    title: '[Macbeth01][M3-01-PHASE1-CLOSEOUT] Integrate Phase One sources',
  });
  succeeds(s.run());
  s.record({ ...s.manifest, sources: s.sources.slice(0, 3) });
  rejects(s.run(), /bounded registered sources/);
  s.record(s.manifest, 'M3-01-UNRELATED');
  rejects(s.run(), /PR, branch and commit metadata do not match/);
});
test('integration rejects an omitted imported worker source', (t) => {
  const s = fixture(t);
  s.record({ ...s.manifest, sources: s.sources.slice(0, 3) });
  rejects(s.run());
});
test('integration rejects source-head substitution and wrong declared agent/task', (t) => {
  const s = fixture(t);
  s.record({
    ...s.manifest,
    sources: s.sources.map((source, i) => (i === 0 ? { ...source, head: s.sources[1].head } : source)),
  });
  rejects(s.run());
});
test('integration rejects a pinned source not reachable from its official source ref', (t) => {
  const s = fixture(t);
  s.git('update-ref', `refs/remotes/origin/${s.sources[0].branch}`, s.base);
  rejects(s.run());
});
test('integration validates full pinned-base range even when push.before skips a bad addition', (t) => {
  const s = fixture(t);
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth02][AF-FIXTURE-02] Unregistered addition',
    '-m',
    'Agent-ID: Macbeth02\nTask-ID: AF-FIXTURE-02',
  );
  const before = s.git('rev-parse', 'HEAD');
  const head = s.record();
  rejects(s.run({ name: 'push', event: { ref: `refs/heads/${branch}`, before, after: head } }));
});
test('integration rejects a manager addition labelled with another task', (t) => {
  const s = fixture(t);
  s.record(s.manifest, 'AF-UNRELATED');
  rejects(s.run());
});
test('integration pins master base and never enables stacked target admission', (t) => {
  const s = fixture(t);
  const head = s.git('rev-parse', 'HEAD');
  rejects(
    s.run({
      event: {
        pull_request: {
          title,
          head: { ref: branch, sha: head, repo },
          base: { ref: 'macbeth03/fixture', sha: s.base, repo },
        },
      },
    }),
  );
  s.git('update-ref', 'refs/remotes/origin/master', s.sources[0].head);
  rejects(s.run());
});
test('integration reads pinned head manifest rather than an uncommitted working copy', (t) => {
  const s = fixture(t);
  writeFileSync(join(s.root, 'docs/management/agents/integrations/AF-M3-CLOSEOUT.json'), '{}');
  succeeds(s.run());
});
test('ordinary worker branches do not inherit manager integration privileges', (t) => {
  const s = fixture(t);
  const head = s.git('rev-parse', 'HEAD');
  rejects(
    s.run({
      event: {
        pull_request: {
          title,
          head: { ref: 'macbeth01/AF-OTHER', sha: head },
          base: { ref: 'master', sha: s.base },
        },
      },
    }),
  );
});

test('stacked worker history requires and accepts its independently pinned parent source', (t) => {
  const s = fixture(t);
  const parent = s.sources[1];
  const child = s.sources[2];
  s.git('switch', child.branch);
  s.git(
    'merge',
    '--no-ff',
    '-m',
    '[Macbeth04][AF-FIXTURE-04] Integrate adapter',
    '-m',
    'Agent-ID: Macbeth04\nTask-ID: AF-FIXTURE-04',
    parent.head,
  );
  const head = s.git('rev-parse', 'HEAD');
  s.git('update-ref', `refs/remotes/origin/${child.branch}`, head);
  s.git('switch', branch);
  s.git(
    'merge',
    '--no-ff',
    '-m',
    `${title} stacked source`,
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-M3-CLOSEOUT',
    head,
  );
  s.manifest.sources = s.sources.map((source) => (source === child ? { ...source, head } : source));
  s.record();
  succeeds(s.run());
  s.record({ ...s.manifest, sources: s.manifest.sources.filter((source) => source !== parent) });
  rejects(s.run());
});

test('worker source cannot launder foreign unregistered task provenance', (t) => {
  const s = fixture(t);
  const source = s.sources[0];
  s.git('switch', source.branch);
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth03][AF-FOREIGN-03] Foreign work',
    '-m',
    'Agent-ID: Macbeth03\nTask-ID: AF-FOREIGN-03',
  );
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth02][AF-FIXTURE-02] Source tip',
    '-m',
    'Agent-ID: Macbeth02\nTask-ID: AF-FIXTURE-02',
  );
  const head = s.git('rev-parse', 'HEAD');
  s.git('update-ref', `refs/remotes/origin/${source.branch}`, head);
  s.git('switch', branch);
  s.git(
    'merge',
    '--no-ff',
    '-m',
    `${title} source`,
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-M3-CLOSEOUT',
    head,
  );
  s.record({ ...s.manifest, sources: s.sources.map((item) => (item === source ? { ...item, head } : item)) });
  rejects(s.run(), /unregistered provenance/);
});

for (const side of ['head', 'base']) {
  for (const badRepo of [undefined, { full_name: 'foreign/quantpass-arbitrum-hackathon' }]) {
    test(`integration rejects ${side} ${badRepo ? 'foreign' : 'missing'} repository identity`, (t) => {
      const s = fixture(t);
      const pull = {
        title,
        head: { ref: branch, sha: s.git('rev-parse', 'HEAD'), repo },
        base: { ref: 'master', sha: s.base, repo },
      };
      pull[side].repo = badRepo;
      rejects(s.run({ event: { pull_request: pull } }), /canonical.*repository/);
    });
  }
}
for (const advanced of [false, true]) {
  test(`closeout merge queue fails closed with ${advanced ? 'advanced' : 'fixed'} base`, (t) => {
    const s = fixture(t);
    const candidate = s.git('rev-parse', 'HEAD');
    let base = s.base;
    if (advanced) {
      s.git('switch', 'master');
      s.git('commit', '--allow-empty', '-qm', 'Advance protected base');
      base = s.git('rev-parse', 'HEAD');
      s.git('update-ref', 'refs/remotes/origin/master', base);
      s.git('merge', '--no-ff', '-m', 'Synthetic queue merge', candidate);
    }
    rejects(
      s.run({
        name: 'merge_group',
        event: {
          repository: repo,
          merge_group: {
            base_ref: 'refs/heads/master',
            base_sha: base,
            head_sha: s.git('rev-parse', 'HEAD'),
            head_ref: 'refs/heads/gh-readonly-queue/master/pr-20-fixture',
          },
        },
      }),
      /integration.*queue/i,
    );
  });
}
test('removing integration manifest cannot launder closeout history through merge queue', (t) => {
  const s = fixture(t);
  s.git('rm', 'docs/management/agents/integrations/AF-M3-CLOSEOUT.json');
  s.git(
    'commit',
    '-qm',
    '[Macbeth01][AF-OTHER] Remove manifest',
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-OTHER',
  );
  rejects(
    s.run({
      name: 'merge_group',
      event: {
        merge_group: {
          base_ref: 'refs/heads/master',
          base_sha: s.base,
          head_sha: s.git('rev-parse', 'HEAD'),
          head_ref: 'refs/heads/gh-readonly-queue/master/pr-20-fixture',
        },
      },
    }),
    /integration.*queue/i,
  );
});

test('ordinary queued change after an already integrated base remains admissible', (t) => {
  const s = fixture(t);
  const base = s.git('rev-parse', 'HEAD');
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth01][AF-OTHER] Ordinary follow-up',
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-OTHER',
  );
  succeeds(
    s.run({
      name: 'merge_group',
      event: {
        merge_group: {
          base_ref: 'refs/heads/master',
          base_sha: base,
          head_sha: s.git('rev-parse', 'HEAD'),
          head_ref: 'refs/heads/gh-readonly-queue/master/pr-21-fixture',
        },
      },
    }),
  );
});

function partialIntegration(t) {
  const s = fixture(t);
  const oldHead = s.git('rev-parse', 'HEAD');
  s.git('update-ref', `refs/remotes/origin/${branch}`, oldHead);
  const newBranch = 'macbeth01/m3-partial-onchain-integration';
  const task = 'M3-01-PARTIAL-ONCHAIN-INTEGRATION';
  s.git('switch', '-qc', newBranch);
  const manifest = {
    ...s.manifest,
    branch: newBranch,
    task,
    sources: [...s.sources, { agent: 'Macbeth01', task: 'AF-M3-CLOSEOUT', branch, head: oldHead }],
  };
  writeFileSync(join(s.root, `docs/management/agents/integrations/${task}.json`), JSON.stringify(manifest));
  s.git('add', 'docs');
  s.git(
    'commit',
    '-qm',
    `[Macbeth01][${task}] Register next integration`,
    '-m',
    `Agent-ID: Macbeth01\nTask-ID: ${task}`,
  );
  const event = () => ({
    pull_request: {
      title: `[Macbeth01][${task}] Partial integration`,
      head: { ref: newBranch, sha: s.git('rev-parse', 'HEAD'), repo },
      base: { ref: 'master', sha: s.base, repo },
    },
  });
  return { ...s, event, task };
}
test('new designated integration preserves registered prior manager and worker histories', (t) => {
  const s = partialIntegration(t);
  succeeds(s.run({ event: s.event() }));
});
test('new integration keeps canonical repository and strict manager-task boundaries', (t) => {
  const s = partialIntegration(t);
  const foreign = s.event();
  foreign.pull_request.head.repo = { full_name: 'foreign/repository' };
  rejects(s.run({ event: foreign }));
  s.git(
    'commit',
    '--allow-empty',
    '-qm',
    '[Macbeth01][AF-M3-CLOSEOUT] Wrong task',
    '-m',
    'Agent-ID: Macbeth01\nTask-ID: AF-M3-CLOSEOUT',
  );
  rejects(s.run({ event: s.event() }));
});
test('new integration queue remains blocked when its base already contains old closeout', (t) => {
  const s = partialIntegration(t);
  const base = s.git('rev-parse', 'HEAD^');
  rejects(
    s.run({
      name: 'merge_group',
      event: {
        merge_group: {
          base_ref: 'refs/heads/master',
          base_sha: base,
          head_sha: s.git('rev-parse', 'HEAD'),
          head_ref: 'refs/heads/gh-readonly-queue/master/pr-21-fixture',
        },
      },
    }),
    /integration.*queue/i,
  );
});

test('stacked closeout sources require a pinned manager checkpoint and every owner range', async (t) => {
  const { verifyManagerIntegration } = await import('../tools/agent-integration-identity.mjs');
  const integrationBranch = 'macbeth01/m3-phase1-closeout';
  const task = 'M3-01-PHASE1-CLOSEOUT';
  const prTitle = `[Macbeth01][${task}] Integrate reachable closeout`;
  const s = fixture(t, { branch: integrationBranch, task, title: prTitle });
  const checkpoint = s.git('rev-parse', 'HEAD');
  const checkpointSource = {
    agent: 'Macbeth01',
    task,
    branch: 'macbeth01/fixture-source-checkpoint',
    head: checkpoint,
  };
  s.git('update-ref', `refs/remotes/origin/${checkpointSource.branch}`, checkpoint);
  const sources = [];
  for (const n of [2, 3, 4, 5, 6]) {
    const agent = `Macbeth0${n}`;
    const sourceTask = n === 6 ? 'M3-06-CI-GATES' : `AF-FIXTURE-0${n}`;
    const sourceBranch = `macbeth0${n}/fixture-reachable`;
    s.git('switch', '-qc', sourceBranch, checkpoint);
    s.git(
      'commit',
      '--allow-empty',
      '-qm',
      `[${agent}][${sourceTask}] Assert reachable behavior`,
      '-m',
      `Agent-ID: ${agent}\nTask-ID: ${sourceTask}`,
    );
    const head = s.git('rev-parse', 'HEAD');
    s.git('update-ref', `refs/remotes/origin/${sourceBranch}`, head);
    sources.push({ agent, task: sourceTask, branch: sourceBranch, head });
  }
  s.git('switch', '-q', integrationBranch);
  for (const source of sources)
    s.git(
      'merge',
      '--no-ff',
      '-m',
      `[Macbeth01][${task}] Preserve original source history`,
      '-m',
      `Agent-ID: Macbeth01\nTask-ID: ${task}`,
      source.head,
    );
  const manifest = { ...s.manifest, sources: [...sources, checkpointSource] };
  let head = s.record(manifest);
  const check = (pullBase = { ref: 'master', sha: s.base }) =>
    verifyManagerIntegration(s.root, { branch: integrationBranch, head, prTitle, pullBase });
  assert.deepEqual(check(), { skipped: false, verified: 20, imported: 14, manager: 6 });
  assert.throws(() => check({ ref: 'unreviewed', sha: s.base }), /PR must target fixed master/);
  assert.throws(() => check({ ref: 'master', sha: checkpoint }), /PR must target fixed master/);
  // Removing the checkpoint cannot launder the inherited manager commits as worker work.
  head = s.record({ ...manifest, sources });
  assert.throws(() => check(), /source contains unregistered provenance/);
  // Exact remote reachability remains required after restoring the complete source set.
  head = s.record(manifest);
  s.git('update-ref', `refs/remotes/origin/${sources[0].branch}`, s.base);
  assert.throws(() => check(), /missing required ancestry/);
});

async function releaseHistoryTool() {
  const module = await import('../tools/check-release-history.mjs').catch(() => ({}));
  assert.equal(typeof module.verifyReleaseHistory, 'function', 'release history verifier must exist');
  return module.verifyReleaseHistory;
}

function releaseHeads(f) {
  return f.sources.map((source, index) => ({ worker: `W${index + 1}`, head: source.head }));
}

test('release history rejects a partial candidate instead of accepting worker branch existence', async (t) => {
  const verifyReleaseHistory = await releaseHistoryTool();
  const f = fixture(t);
  assert.throws(
    () =>
      verifyReleaseHistory({ root: f.root, base: f.base, head: f.sources[0].head, sources: releaseHeads(f) }),
    /SOURCE_NOT_IN_CANDIDATE/,
  );
});

test('release history retains all exact original commits in an actual merge candidate', async (t) => {
  const verifyReleaseHistory = await releaseHistoryTool();
  const f = fixture(t);
  const result = verifyReleaseHistory({
    root: f.root,
    base: f.base,
    head: f.git('rev-parse', 'HEAD'),
    sources: releaseHeads(f),
  });
  assert.equal(result.state, 'EXACT_SOURCE_HISTORY_VERIFIED');
  assert.equal(result.sources, 4);
  assert.equal(result.independentApproval, false);
  for (const patch of [
    { sources: releaseHeads(f).slice(1) },
    { sources: releaseHeads(f).map((entry) => ({ ...entry, head: f.sources[0].head })) },
    { sources: [...releaseHeads(f).slice(0, 3), { worker: 'W1', head: f.sources[3].head }] },
    { sources: releaseHeads(f).map((entry, index) => (index === 0 ? { ...entry, head: f.base } : entry)) },
    {
      sources: releaseHeads(f).map((entry, index) =>
        index === 0 ? { ...entry, head: 'f'.repeat(40) } : entry,
      ),
    },
    { head: '--all' },
  ])
    assert.throws(() =>
      verifyReleaseHistory({
        root: f.root,
        base: f.base,
        head: f.git('rev-parse', 'HEAD'),
        sources: releaseHeads(f),
        ...patch,
      }),
    );
});

test('release history rejects an unrelated worker commit and shallow provenance', async (t) => {
  const verifyReleaseHistory = await releaseHistoryTool();
  const f = fixture(t);
  const candidate = f.git('rev-parse', 'HEAD');
  f.git('switch', '--orphan', 'unrelated-release-source');
  f.git('commit', '--allow-empty', '-qm', 'Unrelated history');
  const unrelated = f.git('rev-parse', 'HEAD');
  const sources = releaseHeads(f).map((entry, index) =>
    index === 0 ? { ...entry, head: unrelated } : entry,
  );
  assert.throws(
    () => verifyReleaseHistory({ root: f.root, base: f.base, head: candidate, sources }),
    /SOURCE_BASE_MISMATCH/,
  );
  writeFileSync(join(f.root, '.git/shallow'), `${f.base}\n`);
  assert.throws(
    () => verifyReleaseHistory({ root: f.root, base: f.base, head: candidate, sources: releaseHeads(f) }),
    /FULL_HISTORY_REQUIRED/,
  );
});

test('release history rejects grafted ancestry and ignores replacement parents', async (t) => {
  const verifyReleaseHistory = await releaseHistoryTool();
  const f = fixture(t);
  f.git('switch', '-qc', 'unmerged-release-candidate', f.base);
  f.git('commit', '--allow-empty', '-qm', 'Candidate contains no worker source');
  const candidate = f.git('rev-parse', 'HEAD');
  const check = () =>
    verifyReleaseHistory({ root: f.root, base: f.base, head: candidate, sources: releaseHeads(f) });
  assert.throws(check, /SOURCE_NOT_IN_CANDIDATE/);
  const parents = [f.base, ...f.sources.map((source) => source.head)];
  // A replacement commit has all fake parents, but the actual candidate object does not.
  const tree = f.git('rev-parse', candidate + '^{tree}');
  const replacement = f.git(
    'commit-tree',
    tree,
    ...parents.flatMap((parent) => ['-p', parent]),
    '-m',
    'Fake parents',
  );
  f.git('replace', candidate, replacement);
  assert.throws(check, /SOURCE_NOT_IN_CANDIDATE/);
  f.git('replace', '-d', candidate);
  const graftPath = f.git('rev-parse', '--git-path', 'info/grafts');
  writeFileSync(join(f.root, graftPath), [candidate, ...parents].join(' ') + '\n');
  assert.throws(check, /UNMODIFIED_HISTORY_REQUIRED/);
});

test('release history binds the supplied root to the effective Git repository', async (t) => {
  const verifyReleaseHistory = await releaseHistoryTool();
  const f = fixture(t);
  const nested = join(f.root, 'nested-source');
  mkdirSync(nested);
  assert.throws(
    () =>
      verifyReleaseHistory({
        root: nested,
        base: f.base,
        head: f.git('rev-parse', 'HEAD'),
        sources: releaseHeads(f),
      }),
    /RELEASE_ROOT_REQUIRED/,
  );
});

test(
  'release history binds Windows drive spelling to its native canonical root',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const verifyReleaseHistory = await releaseHistoryTool();
    const f = fixture(t);
    const root = f.root.replace(/^[a-z]:/i, (drive) =>
      drive[0] === drive[0].toUpperCase() ? drive.toLowerCase() : drive.toUpperCase(),
    );
    const result = verifyReleaseHistory({
      root,
      base: f.base,
      head: f.git('rev-parse', 'HEAD'),
      sources: releaseHeads(f),
    });
    assert.equal(result.state, 'EXACT_SOURCE_HISTORY_VERIFIED');
    assert.equal(result.independentApproval, false);
  },
);

test('release history rejects environment substitution of an identical external Git context', (t) => {
  const f = fixture(t);
  const foreign = join(f.root, 'foreign-copy');
  f.git('clone', '--no-hardlinks', '--quiet', f.root, foreign);
  const input = { root: f.root, base: f.base, head: f.git('rev-parse', 'HEAD'), sources: releaseHeads(f) };
  const moduleUrl = new URL('../tools/check-release-history.mjs', import.meta.url).href;
  const source = `import {verifyReleaseHistory} from ${JSON.stringify(moduleUrl)};try {console.log(JSON.stringify(verifyReleaseHistory(${JSON.stringify(input)})))} catch(error) {console.log(error.message);process.exitCode=2}`;
  for (const environment of [
    { GIT_DIR: join(foreign, '.git') },
    { GIT_WORK_TREE: foreign },
    { GIT_OBJECT_DIRECTORY: join(foreign, '.git/objects') },
  ]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd: f.root,
      env: { ...process.env, ...environment },
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4096,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stdout, /UNMODIFIED_GIT_CONTEXT_REQUIRED/);
  }
});

test('Solana integration binds original objects, stacked roles, manager parents, and the hosted PR to the fixed base', async (t) => {
  const { SOLANA_INTEGRATION: profile, verifySolanaIntegration } =
    await import('../tools/solana-integration-identity.mjs');
  const { FAIR_LAUNCH_IMPORT, verifyPreservedHostedFollowup, verifyPreservedIntegrationAnchor } =
    await import('../tools/preserved-source-identity.mjs');
  const source = fileURLToPath(new URL('../', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'af-solana-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const objects = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], {
    cwd: source,
    encoding: 'utf8',
  }).trim();
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/pdbsy/Alphaforge.git');
  git('update-ref', 'refs/remotes/origin/master', profile.base);
  git(
    'update-ref',
    `refs/remotes/origin/${FAIR_LAUNCH_IMPORT.branch}`,
    FAIR_LAUNCH_IMPORT.integration.sourceHead,
  );
  const tree = git('rev-parse', profile.previous + '^{tree}');
  git('read-tree', tree);
  const record = (agent, parents, label, { treeId = tree, author = agent, task = profile.task } = {}) =>
    git(
      '-c',
      'user.name=' + author,
      '-c',
      'user.email=' + author.toLowerCase() + '@local.invalid',
      'commit-tree',
      treeId,
      ...parents.flatMap((p) => ['-p', p]),
      '-m',
      `[${agent}][${task}] ${label}`,
      '-m',
      `Agent-ID: ${agent}\nTask-ID: ${task}`,
    );
  const sourceCommits = new Map();
  for (const [role, parentRole] of [[2], [3], [4, 2], [6], [7, 2], [8, 3]]) {
    const agent = 'Macbeth0' + role;
    sourceCommits.set(agent, [
      record(agent, [sourceCommits.get('Macbeth0' + parentRole)?.[0] ?? profile.previous], 'Source'),
    ]);
  }
  const two = sourceCommits.get('Macbeth02');
  two.push(record('Macbeth02', [two[0]], 'Second batch'));
  const manifest = {
    schema_version: 1,
    repository: 'pdbsy/Alphaforge',
    branch: profile.branch,
    task: profile.task,
    base: profile.base,
    previous: profile.previous,
    sources: [...sourceCommits].map(([agent, commits]) => ({ agent, commits })),
  };
  const merge = (first, second) => record('Macbeth01', [first, second], 'Integrate source');
  let manager = profile.previous;
  for (const commits of sourceCommits.values()) manager = merge(manager, commits[0]);
  const initialMerges = manager;
  manager = merge(manager, two[1]);
  const seal = (value, parent = manager) => {
    mkdirSync(join(root, 'docs/management/agents/integrations'), { recursive: true });
    writeFileSync(join(root, profile.manifest), JSON.stringify(value));
    git('add', '--', profile.manifest);
    return record('Macbeth01', [parent], 'Pin source commits', { treeId: git('write-tree') });
  };
  const head = seal(manifest);
  const options = { git, branch: profile.branch, base: profile.base, head };
  const verify = (value) => verifySolanaIntegration({ ...options, ...value });
  // An explicitly supplied historical base also works in an isolated worker
  // checkout without a remote master ref. A later mixed range needs a manifest.
  git('update-ref', '-d', 'refs/remotes/origin/master');
  const localEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('GITHUB_')));
  const checkLegacy = (base, candidate) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../tools/check-agent-identity.mjs', import.meta.url)),
        '--branch',
        profile.branch,
        '--base',
        base,
        '--head',
        candidate,
      ],
      { cwd: root, env: { ...localEnv, GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root }, encoding: 'utf8' },
    );
  succeeds(checkLegacy(profile.base, profile.previous));
  rejects(checkLegacy(initialMerges, manager));
  git('update-ref', 'refs/remotes/origin/master', profile.base);
  assert.deepEqual(verify(), { skipped: false, verified: 18, imported: 7, manager: 11 });
  assert.equal(
    verifyPreservedIntegrationAnchor(FAIR_LAUNCH_IMPORT, { head, git }).integrationHead,
    FAIR_LAUNCH_IMPORT.integration.commit,
  );
  for (const value of [
    { ...manifest, base: profile.previous },
    { ...manifest, previous: profile.base },
    { ...manifest, sources: manifest.sources.slice(1) },
    {
      ...manifest,
      sources: manifest.sources.map((s) => (s.agent === 'Macbeth02' ? { ...s, commits: [two[1]] } : s)),
    },
    {
      ...manifest,
      sources: manifest.sources.map((s) => (s.agent === 'Macbeth08' ? { ...s, commits: two } : s)),
    },
    {
      ...manifest,
      sources: manifest.sources.map((s) => (s.agent === 'Macbeth06' ? { ...s, agent: 'Macbeth05' } : s)),
    },
  ])
    assert.throws(() => verify({ head: seal(value) }), /Solana integration identity rejected/);
  assert.throws(() => verify({ head: seal(manifest, initialMerges) }), /missing manager merge/);
  for (const [description, parent, metadata] of [
    ['Unregistered dependency', sourceCommits.get('Macbeth04')[0], {}],
    ['Incorrect author', profile.previous, { author: 'Macbeth05' }],
    ['Unregistered task', profile.previous, { task: 'AF-SOLANA-STOCK' }],
  ]) {
    const replacement = record('Macbeth08', [parent], description, metadata);
    const altered = {
      ...manifest,
      sources: manifest.sources.map((s) => (s.agent === 'Macbeth08' ? { ...s, commits: [replacement] } : s)),
    };
    const graph = [...sourceCommits]
      .filter(([agent]) => agent !== 'Macbeth08')
      .reduce((tip, [, commits]) => merge(tip, commits.at(-1)), profile.previous);
    assert.throws(
      () => verify({ head: seal(altered, merge(graph, replacement)) }),
      /source is not|source author mismatch|source subject mismatch/,
    );
  }
  const repo = { full_name: manifest.repository, id: 1359073455 };
  const pull = {
    title: '[Macbeth01][AF-SOLANA-MARKET] Ship the release',
    head: { ref: profile.branch, sha: head, repo },
    base: { ref: 'master', sha: profile.base, repo },
  };
  assert.throws(
    () => verify({ prTitle: pull.title, pull: { ...pull, head: { ...pull.head, sha: profile.previous } } }),
    /canonical same-repository/,
  );
  const synthetic = record('Macbeth01', [profile.base, head], 'PR merge', {
    treeId: git('rev-parse', head + '^{tree}'),
  });
  git('update-ref', 'HEAD', synthetic);
  git('update-ref', 'refs/remotes/pull/13/merge', synthetic);
  git('update-ref', 'refs/remotes/origin/' + profile.branch, head);
  const event = { number: 13, repository: repo, pull_request: pull };
  const environment = {
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/pull/13/merge',
    GITHUB_REPOSITORY: manifest.repository,
    GITHUB_REPOSITORY_ID: String(repo.id),
    GITHUB_SHA: synthetic,
    GITHUB_HEAD_REF: profile.branch,
    GITHUB_BASE_REF: 'master',
  };
  assert.equal(
    verifyPreservedHostedFollowup(FAIR_LAUNCH_IMPORT, { environment, event, head: synthetic, git }).ordinary
      .imported,
    7,
  );
  assert.equal(
    verifyPreservedIntegrationAnchor(FAIR_LAUNCH_IMPORT, { head: synthetic, git }).integrationHead,
    FAIR_LAUNCH_IMPORT.integration.commit,
  );
  git('update-ref', 'refs/remotes/origin/master', profile.previous);
  assert.throws(() => verify(), /origin\/master moved/);
});

test('multichain integration verifies both complete employee histories and immutable Solana evidence', async () => {
  const { MULTICHAIN_INTEGRATION: profile, verifyMultichainIntegration } =
    await import('../tools/solana-integration-identity.mjs');
  const head = 'e384383bf0b2871b72221812cadf66ed09fcfd5e';
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      encoding: 'utf8',
    }).trim();
  const options = { git, head, branch: profile.branch, base: profile.base };
  const result = verifyMultichainIntegration(options);
  assert.equal(result.imported, 17 + 7);
  assert.equal(result.manager, 31 + 12);
  assert.throws(
    () => verifyMultichainIntegration({ ...options, branch: 'macbeth01/AF-SOLANA-MARKET' }),
    /fixed branch/,
  );
  assert.throws(
    () => verifyMultichainIntegration({ ...options, prTitle: '[Macbeth01][AF-SOLANA-MARKET] unrelated' }),
    /title/,
  );
  const rejectChange = (match, mutate, pattern) => {
    const changedGit = (...args) => (match(args) ? mutate(git(...args)) : git(...args));
    assert.throws(() => verifyMultichainIntegration({ ...options, git: changedGit }), pattern);
  };
  rejectChange(
    (a) => a.includes(head + ':' + profile.manifest),
    (data) => data.replace('Macbeth08', 'Macbeth07'),
    /source|manifest/,
  );
  rejectChange(
    (a) => a.includes(head + ':docs/management/agents/integrations/AF-SOLANA-MARKET.json'),
    (v) => v + 'x',
    /manifest/,
  );
  rejectChange(
    (a) => a.includes('show') && a.at(-1) === '0bd06961d120906bef14165d0211338cc357601e',
    (v) => v.replace('Task-ID: AF-MULTICHAIN', 'Task-ID: unknown'),
    /trailer/,
  );
});

test('returning employees may resume only from the shared desk base with their prior tip registered', async () => {
  const { MULTICHAIN_INTEGRATION: profile, verifyMultichainIntegration } =
    await import('../tools/solana-integration-identity.mjs');
  const head = 'b3bea4556856e4bf82064a0445b3b017a7a16c2e';
  const parent = '99d0caa2776b76ac961745a8940315687b490ea5';
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      encoding: 'utf8',
    }).trim();
  const options = { head, branch: profile.branch, base: profile.base, git };
  const result = verifyMultichainIntegration(options);
  assert.equal(result.imported, 31);
  assert.equal(result.manager, 65);
  const missingTip = (...args) => {
    const data = git(...args);
    if (!args.includes(parent + ':' + profile.manifest)) return data;
    const manifest = JSON.parse(data);
    manifest.sources.find((s) => s.agent === 'Macbeth04').commits.pop();
    return JSON.stringify(manifest);
  };
  assert.throws(() => verifyMultichainIntegration({ ...options, git: missingTip }), /registered owner/);
});
