import { lstatSync } from 'node:fs';
import { CANONICAL_REPOSITORY, hostedRepositoryMatches } from './environment/policy.mjs';

export const SOLANA_INTEGRATION = Object.freeze({
  branch: 'macbeth01/AF-SOLANA-MARKET',
  task: 'AF-SOLANA-MARKET',
  base: 'df7d200e09a31551180ff106d160f3b4ba897b7a',
  previous: 'b6501ff87f4bd75ce31ed992128c54b4ed072b99',
  manifest: 'docs/management/agents/integrations/AF-SOLANA-MARKET.json',
});
export const MULTICHAIN_INTEGRATION = Object.freeze({
  branch: 'macbeth01/AF-MULTICHAIN',
  task: 'AF-MULTICHAIN',
  base: SOLANA_INTEGRATION.base,
  solana: 'a9abde8139416c5db579ed952ab5fc87aed93114',
  previous: '1620e941dcc166b15371165d4f6973a0e9e05244',
  manifest: 'docs/management/agents/integrations/AF-MULTICHAIN.json',
});
const sourceAgents = ['Macbeth02', 'Macbeth03', 'Macbeth04', 'Macbeth06', 'Macbeth07', 'Macbeth08'];
const stackedOn = { Macbeth04: 'Macbeth02', Macbeth07: 'Macbeth02', Macbeth08: 'Macbeth03' };
const historicalTasks = new Map([
  ['018486be9fcc0531366287647a49a9b5f1bb2eaa', ['Macbeth02', 'AF-SOLANA-EXECUTOR']],
  ['9c0cdbed1c30a80f17c7387a4e60d2d98b913b23', ['Macbeth03', 'AF-SOLANA-STOCK']],
]);
const fullSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);
const lines = (value) => value.split('\n').filter(Boolean);
function requireProof(condition, reason) {
  if (!condition) throw new Error(`Solana integration identity rejected: ${reason}`);
}

export function hasSolanaManifest(read, head, profile = SOLANA_INTEGRATION) {
  return read('ls-tree', '--name-only', head, '--', profile.manifest) === profile.manifest;
}

function registeredSources(manifest, profile) {
  requireProof(
    manifest.schema_version === 1 &&
      manifest.repository === CANONICAL_REPOSITORY &&
      ['branch', 'task', 'base', 'previous'].every((key) => manifest[key] === profile[key]) &&
      Array.isArray(manifest.sources) &&
      manifest.sources.length === sourceAgents.length,
    'fixed manifest identity and source roles required',
  );
  const owners = new Map();
  const tips = new Map();
  for (const source of manifest.sources) {
    requireProof(
      sourceAgents.includes(source?.agent) &&
        !tips.has(source.agent) &&
        Array.isArray(source.commits) &&
        source.commits.length >= 1,
      'invalid or repeated source role',
    );
    for (const sha of source.commits) {
      requireProof(fullSha(sha) && !owners.has(sha), 'source SHA must be exact and unique');
      owners.set(sha, source.agent);
    }
    tips.set(source.agent, source.commits.at(-1));
  }
  return { owners, tips };
}

function verifyRecord(read, sha, agent, profile) {
  const history = profile === SOLANA_INTEGRATION ? historicalTasks.get(sha) : null;
  requireProof(!history || history[0] === agent, 'historical source owner mismatch');
  const task = history?.[1] ?? profile.task;
  const fields = read('show', '-s', '--format=%an%x00%ae%x00%s%x00%b', sha).split('\0');
  const [author, email, subject, body] = fields;
  requireProof(
    fields.length === 4 && author === agent && email === `${agent.toLowerCase()}@local.invalid`,
    'source author mismatch',
  );
  const prefix = `[${agent}][${task}] `;
  requireProof(
    subject.startsWith(prefix) &&
      subject.slice(prefix.length).trim() &&
      (subject.match(/\[(?:Macbeth\d\d|(?:AF|M3)-[^\]]+)\]/gi) ?? []).length === 2,
    'source subject mismatch',
  );
  for (const [label, expected] of [
    ['Agent-ID', agent],
    ['Task-ID', task],
  ]) {
    const records = body
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().startsWith(label.toLowerCase() + ':'));
    requireProof(records.length === 1 && records[0] === `${label}: ${expected}`, 'source trailer mismatch');
  }
}

// Each declared object must occur on its owner's original source chain. The
// manager's first-parent chain imports those objects via real second parents.
export function verifySolanaIntegration(options) {
  return verifyIntegration(SOLANA_INTEGRATION, options);
}

export function verifyMultichainIntegration(options) {
  return verifyIntegration(MULTICHAIN_INTEGRATION, options);
}

function verifyIntegration(profile, { git, branch, head, base, prTitle = null, pull = null }) {
  const read = (...args) => git('--no-replace-objects', ...args);
  requireProof(
    branch === profile.branch && fullSha(head) && base === profile.base,
    'fixed branch and base required',
  );
  requireProof(
    prTitle === null ||
      (typeof prTitle === 'string' &&
        prTitle.startsWith(`[Macbeth01][${profile.task}]`) &&
        /^\s+\S/.test(prTitle.slice(`[Macbeth01][${profile.task}]`.length))),
    'PR title mismatch',
  );
  if (pull) {
    requireProof(
      pull.title === prTitle &&
        typeof prTitle === 'string' &&
        pull.head?.ref === branch &&
        pull.head?.sha === head &&
        pull.base?.ref === 'master' &&
        pull.base?.sha === base &&
        [pull.head, pull.base].every(
          ({ repo }) =>
            repo?.full_name === CANONICAL_REPOSITORY && hostedRepositoryMatches(repo.full_name, repo.id),
        ),
      'canonical same-repository PR required',
    );
  }
  const origin = read('remote', 'get-url', 'origin');
  requireProof(
    [
      `https://github.com/${CANONICAL_REPOSITORY}`,
      `https://github.com/${CANONICAL_REPOSITORY}.git`,
      `git@github.com:${CANONICAL_REPOSITORY}.git`,
    ].includes(origin),
    'canonical origin required',
  );
  requireProof(
    read('rev-parse', '--verify', 'refs/remotes/origin/master^{commit}') === base,
    'origin/master moved from fixed base',
  );
  requireProof(
    !process.env.GIT_GRAFT_FILE &&
      read('rev-parse', '--is-shallow-repository') === 'false' &&
      !read('for-each-ref', '--format=%(refname)', 'refs/replace'),
    'complete original history required',
  );
  try {
    lstatSync(read('rev-parse', '--path-format=absolute', '--git-path', 'info/grafts'));
    requireProof(false, 'grafted history rejected');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  read('merge-base', '--is-ancestor', base, profile.previous);
  read('merge-base', '--is-ancestor', profile.previous, head);
  const serialized = read('show', `${head}:${profile.manifest}`);
  requireProof(Buffer.byteLength(serialized) <= 65536, 'oversized source manifest');
  const manifest = JSON.parse(serialized);
  const { owners, tips } = registeredSources(manifest, profile);
  const managerChain = lines(
    read('rev-list', '--reverse', '--first-parent', '--parents', `${profile.previous}..${head}`),
  );
  const importedTips = new Set();
  let lastManager = profile.previous;
  for (const row of managerChain) {
    const [sha, first, second, ...extra] = row.split(' ');
    requireProof(
      first === lastManager && !extra.length && !owners.has(sha),
      'invalid manager first-parent history',
    );
    verifyRecord(read, sha, 'Macbeth01', profile);
    if (second) {
      requireProof(owners.has(second) && !importedTips.has(second), 'unregistered or repeated merge parent');
      importedTips.add(second);
    }
    lastManager = sha;
  }
  requireProof(lastManager === head, 'missing manager history');
  for (const [agent, sha] of tips) requireProof(importedTips.has(sha), `missing manager merge for ${agent}`);
  // Checking the immediate parent of every single-parent source object also
  // proves there are no unregistered or unrelated commits inside a side branch.
  const workshopBase = '99d0caa2776b76ac961745a8940315687b490ea5';
  for (const source of manifest.sources) {
    let previous;
    for (const sha of source.commits) {
      const [record, parent, ...otherParents] = read('rev-list', '--parents', '-1', sha).split(' ');
      requireProof(
        record === sha &&
          !otherParents.length &&
          (previous
            ? parent === previous ||
              (profile === MULTICHAIN_INTEGRATION &&
                parent === workshopBase &&
                importedTips.has(previous) &&
                managerChain.some((row) => row.startsWith(workshopBase + ' ')) &&
                JSON.parse(read('show', `${workshopBase}:${profile.manifest}`))
                  .sources.find((s) => s.agent === source.agent)
                  ?.commits.at(-1) === previous)
            : parent === profile.previous ||
              (profile === SOLANA_INTEGRATION &&
                owners.has(parent) &&
                owners.get(parent) === stackedOn[source.agent])),
        'source is not on the registered owner or dependency chain',
      );
      verifyRecord(read, sha, source.agent, profile);
      previous = sha;
    }
  }
  if (profile === MULTICHAIN_INTEGRATION) {
    // The design commit is the common parent of all new employee branches.
    // Only the exact previous snapshot may supply the inherited employee records.
    requireProof(
      read('rev-list', '--parents', '-1', profile.previous) === `${profile.previous} ${profile.solana}`,
      'invalid Solana parent',
    );
    verifyRecord(read, profile.previous, 'Macbeth01', profile);
    requireProof(
      read('show', `${head}:${SOLANA_INTEGRATION.manifest}`) ===
        read('show', `${profile.solana}:${SOLANA_INTEGRATION.manifest}`) &&
        read('rev-parse', `${head}:${SOLANA_INTEGRATION.manifest}`) ===
          read('rev-parse', `${profile.solana}:${SOLANA_INTEGRATION.manifest}`),
      'changed Solana manifest',
    );
    const prior = verifySolanaIntegration({
      git,
      branch: SOLANA_INTEGRATION.branch,
      head: profile.solana,
      base,
    });
    const manager = prior.manager + 1 + managerChain.length;
    const imported = prior.imported + owners.size;
    return { skipped: false, verified: manager + imported, imported, manager };
  }
  const historical = lines(read('rev-list', `${base}..${profile.previous}`)).length;
  const manager = managerChain.length + historical;
  return { skipped: false, verified: manager + owners.size, imported: owners.size, manager };
}
