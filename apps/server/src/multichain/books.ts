import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { formatUnits } from '../../../../packages/domain/src/money.ts';
import { describeBook, initializeBook, runDesk } from '../../../../packages/multichain/src/desk.ts';
import { networks, wallets } from '../../../../packages/multichain/src/portfolio.ts';
import type { DeskTrade } from '../../../../packages/multichain/src/desk-types.ts';
import type { NetworkKey, Plan, Wallet } from '../../../../packages/multichain/src/types.ts';
import {
  applyOrder,
  restoreVaults,
  serializeVaults,
  type Market,
  type StockFrameId,
} from '../../../../packages/solana/src/market.ts';

function encode(book: Market) {
  return JSON.stringify({
    balances: [...book.balances].map(([k, v]) => [k, String(v)]),
    claimed: [...book.claimed],
    vaults: serializeVaults(book),
    frame: book.frame,
  });
}
function decode(raw: string): Market {
  const state = JSON.parse(raw) as {
    balances: [string, string][];
    claimed: string[];
    vaults: unknown;
    frame: StockFrameId;
  };
  return {
    balances: new Map(state.balances.map(([k, v]) => [k, BigInt(v)])),
    claimed: new Set(state.claimed),
    vaults: restoreVaults(state.vaults),
    frame: state.frame,
  };
}
const byKey = new Map(wallets.map((w) => [w.key, w]));
export function applyLeg(book: Market, wallet: Wallet, plan: Plan, raw: number) {
  return applyOrder(book, {
    wallet: wallet.owner,
    action: plan.side,
    amount: formatUnits(String(raw), 6),
    settlement: 'AF-USDC',
    strategy: plan.strategy,
  }).state;
}

function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export class Books {
  readonly #db: DatabaseSync;
  readonly #cache = new Map<
    NetworkKey,
    { raw: string; value: ReturnType<typeof describeBook>; revision: number }
  >();
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  // Upgrade only after the old store has reconciled every original order. The old
  // cap on locked principal is invalid once trading can earn new cash and PASS.
  upgrade(plans: Plan[]) {
    this.#db.exec(`
      ALTER TABLE mc_legs RENAME TO mc_old_legs;
      ALTER TABLE mc_wallets RENAME TO mc_old_wallets;
      CREATE TABLE mc_wallets (
        key TEXT PRIMARY KEY,network TEXT NOT NULL,address TEXT NOT NULL,
        initial INTEGER NOT NULL CHECK(initial > 0), TSLA INTEGER NOT NULL CHECK(TSLA >= 0),
        AMZN INTEGER NOT NULL CHECK(AMZN >= 0), version INTEGER NOT NULL CHECK(version >= 0),
        UNIQUE(network,address)
      ) STRICT;
      INSERT INTO mc_wallets SELECT * FROM mc_old_wallets;
      CREATE TABLE mc_legs (
        id TEXT NOT NULL REFERENCES mc_orders(id), position INTEGER NOT NULL,
        key TEXT NOT NULL REFERENCES mc_wallets(key),raw INTEGER NOT NULL CHECK(raw BETWEEN 1 AND 9007199254740991),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','settled','cancelled')),
        engine TEXT,units INTEGER,PRIMARY KEY(id,key),UNIQUE(id,position),
        CHECK ((status='settled' AND engine IS NOT NULL AND units IS NOT NULL AND units>0)
         OR (status<>'settled' AND engine IS NULL AND units IS NULL))
      ) STRICT;
      INSERT INTO mc_legs SELECT * FROM mc_old_legs;
      DROP TABLE mc_old_legs;
      DROP TABLE mc_old_wallets;
      CREATE INDEX mc_pending ON mc_legs(key) WHERE status='pending';
      CREATE TABLE mc_books(network TEXT PRIMARY KEY,revision INTEGER NOT NULL,contents TEXT NOT NULL) STRICT;
      CREATE TABLE mc_history(seq INTEGER PRIMARY KEY, id TEXT NOT NULL,key TEXT NOT NULL REFERENCES mc_wallets(key),
        trade TEXT, hash TEXT NOT NULL, UNIQUE(id,key)) STRICT;
      CREATE UNIQUE INDEX mc_trade_ids ON mc_history(id) WHERE trade IS NOT NULL;
      CREATE TABLE mc_receipts(id TEXT PRIMARY KEY REFERENCES mc_orders(id), hash TEXT NOT NULL) STRICT;
      PRAGMA user_version=2;
    `);
    for (const { key } of networks)
      this.#db.prepare('INSERT INTO mc_books VALUES(?,0,?)').run(key, encode(initializeBook(key)));
    for (const plan of plans.toReversed()) {
      this.record(plan);
      for (const leg of plan.legs)
        if (leg.status === 'settled') {
          const wallet = byKey.get(leg.key)!;
          const { book } = this.read(wallet.network);
          this.commit(wallet, plan.id, applyLeg(book, wallet, plan, leg.raw), undefined, true);
        }
    }
  }

  // Include both the raw intent and the ordered, versioned legs. A different
  // spelling or duplicate JSON key cannot be normalized into a valid receipt.
  #receipt(id: string) {
    const origin = this.#db.prepare('SELECT seq,intent FROM mc_orders WHERE id=?').get(id);
    const legs = this.#db.prepare('SELECT * FROM mc_legs WHERE id=? ORDER BY position').all(id);
    return digest([origin, legs]);
  }
  record(plan: Plan) {
    this.#db
      .prepare('INSERT INTO mc_receipts VALUES(?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash')
      .run(plan.id, this.#receipt(plan.id));
  }

  read(network: NetworkKey) {
    const row = this.#db.prepare('SELECT revision,contents FROM mc_books WHERE network=?').get(network)!;
    return { revision: row.revision as number, book: decode(row.contents as string) };
  }

  snapshot() {
    return networks.map(({ key }) => {
      const row = this.#db.prepare('SELECT revision,contents FROM mc_books WHERE network=?').get(key)!;
      const raw = row.contents as string,
        revision = row.revision as number;
      let cached = this.#cache.get(key);
      if (!cached || cached.raw !== raw || cached.revision !== revision) {
        cached = { raw, revision, value: describeBook(key, decode(raw), revision) };
        this.#cache.set(key, cached);
      }
      return structuredClone(cached.value);
    });
  }

  trade(id: string): DeskTrade | undefined {
    const row = this.#db.prepare('SELECT trade FROM mc_history WHERE id=? AND trade IS NOT NULL').get(id);
    if (row) return JSON.parse(row.trade as string);
    return undefined;
  }
  trades(): DeskTrade[] {
    return this.#db
      .prepare('SELECT trade FROM mc_history WHERE trade IS NOT NULL ORDER BY seq DESC')
      .all()
      .map((r) => JSON.parse(r.trade as string));
  }

  commit(wallet: Wallet, id: string, next: Market, trade?: DeskTrade, migrating = false) {
    const raw = encode(next);
    const entry = trade ? JSON.stringify(trade) : null;
    this.#db
      .prepare('INSERT INTO mc_history(id,key,trade,hash) VALUES(?,?,?,?)')
      .run(id, wallet.key, entry, digest([id, wallet.key, entry, raw]));
    this.#db
      .prepare('UPDATE mc_books SET revision=revision+1,contents=? WHERE network=?')
      .run(raw, wallet.network);
    if (!migrating) {
      const { locked } = describeBook(wallet.network, next, 0).wallets.find((w) => w.key === wallet.key)!;
      const r = this.#db
        .prepare('UPDATE mc_wallets SET version=version+1,TSLA=?,AMZN=? WHERE key=?')
        .run(locked.TSLA, locked.AMZN, wallet.key);
      if (r.changes !== 1) throw Error('MISSING_WALLET');
    }
  }

  // Replay commits in settlement order, including market trades interleaved with
  // multi-wallet orders. Never credit an unfinished leg or trust a cached balance.
  reconcile(plans: Plan[]) {
    const db = this.#db;
    if (
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw Error('CORRUPT_LEDGER');
    const orders = new Map(plans.map((plan) => [plan.id, plan]));
    for (const table of ['mc_orders', 'mc_receipts']) {
      if (db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()!.n !== plans.length)
        throw Error('CORRUPT_LEDGER');
    }
    const settled = new Set<string>();
    for (const plan of plans) {
      if (db.prepare('SELECT hash FROM mc_receipts WHERE id=?').get(plan.id)?.hash !== this.#receipt(plan.id))
        throw Error('CORRUPT_RECEIPT');
      for (const leg of plan.legs) if (leg.status === 'settled') settled.add(plan.id + '/' + leg.key);
    }
    const books = new Map(networks.map(({ key }) => [key, { book: initializeBook(key), revision: 0 }]));
    const versions = new Map(wallets.map((w) => [w.key, 0]));
    let seq = 0;
    for (const row of db.prepare('SELECT * FROM mc_history ORDER BY seq').iterate()) {
      if (row.seq !== ++seq) throw Error('MISSING_HISTORY');
      const wallet = byKey.get(row.key as string)!;
      const current = books.get(wallet.network)!;
      const id = row.id as string;
      if (row.trade !== null) {
        const trade = JSON.parse(row.trade as string) as DeskTrade;
        const req = trade.request;
        if (req.key !== wallet.key || req.id !== id || orders.has(id) || req.revision !== current.revision)
          throw Error('WRONG_HISTORY');
        const { result, quote } = runDesk(current.book, req);
        if (!isDeepStrictEqual(trade, { request: req, ...quote, proof: trade.proof, time: trade.time }))
          throw Error('WRONG_QUOTE');
        current.book = result.state;
      } else {
        const plan = orders.get(id)!;
        if (!settled.delete(id + '/' + wallet.key)) throw Error('WRONG_SETTLEMENT');
        current.book = applyLeg(current.book, wallet, plan, plan.legs.find((l) => l.key === wallet.key)!.raw);
      }
      if (row.hash !== digest([id, row.key, row.trade, encode(current.book)])) throw Error('WRONG_HISTORY');
      current.revision++;
      versions.set(wallet.key, versions.get(wallet.key)! + 1);
    }
    if (settled.size || db.prepare('SELECT COUNT(*) AS n FROM mc_books').get()!.n !== books.size)
      throw Error('MISSING_SETTLEMENT');
    for (const [network, { book, revision }] of books) {
      const row = db.prepare('SELECT * FROM mc_books WHERE network=?').get(network)!;
      if (row.revision !== revision || row.contents !== encode(book)) throw Error('WRONG_BOOK');
      for (const w of describeBook(network, book, revision).wallets) {
        const saved = db.prepare('SELECT TSLA,AMZN,version FROM mc_wallets WHERE key=?').get(w.key)!;
        if (
          saved.version !== versions.get(w.key) ||
          saved.TSLA !== w.locked.TSLA ||
          saved.AMZN !== w.locked.AMZN
        )
          throw Error('WRONG_BALANCES');
      }
    }
  }
}
