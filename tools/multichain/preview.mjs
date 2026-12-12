import { lstatSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { VaultStore } from '../../apps/server/src/multichain/store.ts';
import { portfolioHandler } from '../../apps/server/src/multichain/api.ts';
import { previewServer } from '../solana/preview.mjs';
import { verifyEvm } from './evm.ts';
import { verifySolana } from './solana.ts';

export function multichainServer(database) {
  const store = new VaultStore(database);
  // Serialize use of the local compiler cache, never hold a SQLite transaction while a VM runs.
  let forge = Promise.resolve();
  function verify(input) {
    if (input.wallet.network === 'solana') return verifySolana(input);
    const task = forge.then(() => verifyEvm(input));
    forge = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  const server = previewServer(portfolioHandler(store, verify));
  server.once('close', () => store.close());
  return server;
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('../../.data/', import.meta.url));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw Error('UNSAFE_DATA_DIRECTORY');
  const database = join(root, 'multichain.sqlite');
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(database + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('UNSAFE_DATABASE');
  }
  multichainServer(database).listen(4185, '127.0.0.1', () => {
    console.log('AlphaForge · http://127.0.0.1:4185/multichain.html');
  });
}
