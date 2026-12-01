import {
  applyOrder,
  initialMarket,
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
export function openJournal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('alphaforge-solana-local-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(table);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Revision comparison and both custody legs commit in a single IndexedDB transaction across tabs.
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
