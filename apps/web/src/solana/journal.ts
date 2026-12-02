import {
  applyOrder,
  initialMarket,
  upgradeMarket,
  type Market,
  type Order,
} from '../../../../packages/solana/src/market.ts';
import type { Instruction, Asset } from '../../../../packages/solana/src/accounts.ts';

export interface Receipt {
  sequence: number;
  computeUnits?: number;
  order: Order;
  instructions: Instruction[];
  outputRaw: string;
  outputAsset: Asset;
}
export interface Book {
  revision: number;
  state: Market;
  receipts: Receipt[];
}
export const emptyBook = (): Book => ({ revision: 0, state: initialMarket(), receipts: [] });
const table = 'market';
export function openJournal(onBlocked: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('alphaforge-solana-local-v1', 2);
    let failure: unknown;
    request.onblocked = onBlocked;
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) {
        request.result.createObjectStore(table);
        return;
      }
      // An exclusive version upgrade prevents an older tab from overwriting a stock position.
      const tx = request.transaction!;
      const store = tx.objectStore(table);
      const read = store.get('book');
      read.onsuccess = () => {
        if (read.result === undefined) return;
        try {
          const old: Book = read.result;
          if (
            !(old.state?.balances instanceof Map) ||
            !(old.state.claimed instanceof Set) ||
            !Number.isSafeInteger(old.revision) ||
            old.revision < 0 ||
            !Array.isArray(old.receipts)
          )
            throw new Error('INVALID_CHECKPOINT');
          store.put({ ...old, state: upgradeMarket(old.state) }, 'book');
        } catch {
          failure = new Error('INVALID_CHECKPOINT');
          tx.abort();
        }
      };
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(failure ?? request.error);
  });
}

// Revision comparison and all custody legs commit in a single IndexedDB transaction across tabs.
export function journal(
  db: IDBDatabase,
  change?: { expected: number; order: Order; computeUnits: number },
): Promise<Book> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(table, change ? 'readwrite' : 'readonly');
    const store = tx.objectStore(table),
      read = store.get('book');
    let result: Book;
    let failure: unknown;
    read.onsuccess = () => {
      try {
        result = read.result ?? emptyBook();
        if (!change) return;
        if (result.revision !== change.expected) throw new Error('MARKET_CHANGED');
        const { state, ...settlement } = applyOrder(result.state, change.order);
        const sequence = result.revision + 1;
        result = {
          revision: sequence,
          state,
          receipts: [
            { sequence, order: change.order, computeUnits: change.computeUnits, ...settlement },
            ...result.receipts,
          ].slice(0, 40),
        };
        store.put(result, 'book');
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('STORAGE_UNAVAILABLE'));
  });
}
