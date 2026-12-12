import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { VaultStore } from '../../apps/server/src/multichain/store.ts';
import { portfolioHandler } from '../../apps/server/src/multichain/api.ts';
import { previewServer } from '../solana/preview.mjs';
import { verifyEvm } from './evm.ts';
import { workshop } from './workshop.mjs';
import { verifyBook } from './book.ts';
import { verifySolana } from './solana.ts';

export function multichainServer(database) {
  const store = new VaultStore(database);
  // Bound local compilation work without holding a SQLite transaction or delaying Solana.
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
  let local;
  const directory = database + '.workshop';
  const app = (origin) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw Error('UNSAFE_DATA_DIRECTORY');
    for (const name of [
      'workshop.sqlite',
      'workshop.sqlite-wal',
      'workshop.sqlite-shm',
      'workshop.sqlite-journal',
    ]) {
      const stat = lstatSync(join(directory, name), { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('UNSAFE_DATABASE');
    }
    local ??= workshop(origin, realpathSync(directory));
    return local;
  };
  const server = previewServer(portfolioHandler(store, verify, verifyBook), app);
  server.closeWorkshop = async () => {
    if (local) await (await local).close();
  };
  server.once('close', () => {
    store.close();
    void server.closeWorkshop().catch(() => console.error('WORKSHOP_CLOSE_FAILED'));
  });
  return server;
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('../../.data', import.meta.url));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw Error('UNSAFE_DATA_DIRECTORY');
  const database = join(root, 'multichain.sqlite');
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(database + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('UNSAFE_DATABASE');
  }
  const service = multichainServer(database);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => service.close());
  service.listen(4185, '127.0.0.1', () => {
    console.log('AlphaForge · http://127.0.0.1:4185/');
  });
}
