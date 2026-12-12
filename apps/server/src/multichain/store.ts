import { Books, applyLeg } from './books.ts';
import { runDesk, describeBook } from '../../../../packages/multichain/src/desk.ts';
import type {
  DeskView,
  DeskRequest,
  DeskTrade,
  DeskQuote,
} from '../../../../packages/multichain/src/desk-types.ts';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { parseUnits } from '../../../../packages/domain/src/money.ts';
import { allocate, wallets } from '../../../../packages/multichain/src/portfolio.ts';
import type {
  VerifyTrade,
  Leg,
  Plan,
  Proof,
  RequestPlan,
  Strategy,
  Verify,
  View,
  WalletView,
} from '../../../../packages/multichain/src/types.ts';

class VaultError extends Error {}

const sources = wallets.map((wallet) => ({ ...wallet }));
const registry = new Map(sources.map((wallet) => [wallet.key, wallet]));

const schema = `
  CREATE TABLE mc_wallets (
    key TEXT PRIMARY KEY, network TEXT NOT NULL, address TEXT NOT NULL,
    initial INTEGER NOT NULL CHECK (initial BETWEEN 1 AND 9007199254740991),
    TSLA INTEGER NOT NULL DEFAULT 0 CHECK (TSLA >= 0),
    AMZN INTEGER NOT NULL DEFAULT 0 CHECK (AMZN >= 0),
    version INTEGER NOT NULL DEFAULT 0,
    CHECK (TSLA + AMZN <= initial), UNIQUE(network, address)
  ) STRICT;
  CREATE TABLE mc_orders (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, intent TEXT NOT NULL CHECK (json_valid(intent))
  ) STRICT;
  CREATE TABLE mc_legs (
    id TEXT NOT NULL REFERENCES mc_orders(id), position INTEGER NOT NULL,
    key TEXT NOT NULL REFERENCES mc_wallets(key), raw INTEGER NOT NULL CHECK (raw BETWEEN 1 AND 9007199254740991),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','settled','cancelled')),
    engine TEXT, units INTEGER,
    PRIMARY KEY(id, key), UNIQUE(id, position),
    CHECK ((status = 'settled' AND engine IS NOT NULL AND units IS NOT NULL AND units > 0)
        OR (status <> 'settled' AND engine IS NULL AND units IS NULL))
  ) STRICT;
  CREATE INDEX mc_pending ON mc_legs(key) WHERE status = 'pending';
  PRAGMA user_version = 1;
`;

function checkId(id: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id)) throw new VaultError('INVALID_ID');
}

function validProof({ engine, units }: Proof): boolean {
  return (
    typeof engine === 'string' &&
    !!engine.trim() &&
    engine.length <= 128 &&
    Number.isSafeInteger(units) &&
    units > 0
  );
}

function intent({ id, keys, strategy, side, amount }: RequestPlan): RequestPlan {
  return { id, keys, strategy, side, amount };
}

export class VaultStore {
  readonly #db: DatabaseSync;
  readonly #books: Books;

  constructor(path: string) {
    const existing = path !== ':memory:' && existsSync(path);
    try {
      this.#db = new DatabaseSync(path, { timeout: 5000 });
      this.#books = new Books(this.#db);
    } catch {
      throw new VaultError('STORE_FAILED');
    }
    try {
      this.#db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
      this.#transaction('BEGIN IMMEDIATE', () => {
        const version = this.#db.prepare('PRAGMA user_version').get()!.user_version;
        if (version === 0) {
          if (
            existing ||
            this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()
          )
            throw new VaultError('UNKNOWN_DATABASE');
          this.#db.exec(schema);
        } else if (version !== 1 && version !== 2) throw new VaultError('UNKNOWN_DATABASE');
        // Never issue fresh balances on restart, or silently repoint a key at another wallet.
        const entries = this.#db.prepare('SELECT * FROM mc_wallets').all();
        if (registry.size !== sources.length || (version !== 0 && entries.length !== registry.size))
          throw new VaultError('WALLET_MISMATCH');
        for (const { key, network, address, initialRaw } of sources) {
          const canonical = network === 'solana' ? address : address.toLowerCase();
          if (version === 0) {
            this.#db
              .prepare('INSERT INTO mc_wallets(key,network,address,initial) VALUES(?,?,?,?)')
              .run(key, network, canonical, initialRaw);
          } else {
            const row = entries.find((r) => r.key === key);
            if (!row || row.network !== network || row.address !== canonical || row.initial !== initialRaw)
              throw new VaultError('WALLET_MISMATCH');
          }
        }
        if (version === 1) this.#reconcileV1();
        if (version !== 2) this.#books.upgrade(this.#orders());
        try {
          this.#books.reconcile(this.#orders());
          this.#wallets();
        } catch {
          throw new VaultError('CORRUPT_LEDGER');
        }
      });
    } catch (error) {
      this.close();
      throw error instanceof VaultError ? error : new VaultError('STORE_FAILED');
    }
  }

  close() {
    if (this.#db.isOpen) this.#db.close();
  }

  #transaction<T>(begin: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => T): T {
    try {
      this.#db.exec(begin);
      const result = run();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isOpen && this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error instanceof VaultError ? error : new VaultError('STORE_FAILED');
    }
  }

  // Run under the startup writer lock and leave both sides untouched on a mismatch.
  // This consistency check assumes a trusted local host and database schema.
  #reconcileV1() {
    try {
      if (
        this.#db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
        this.#db.prepare('PRAGMA foreign_key_check').get()
      )
        throw new VaultError('CORRUPT_LEDGER');

      const accounts = new Map(
        sources.map(({ key }) => [
          key,
          {
            TSLA: 0,
            AMZN: 0,
            version: 0,
            reserved: 0,
            withdrawals: { TSLA: 0, AMZN: 0 },
          },
        ]),
      );
      const legs = this.#db.prepare('SELECT * FROM mc_legs WHERE id=? ORDER BY position');
      for (const row of this.#db.prepare('SELECT id,intent FROM mc_orders ORDER BY seq').iterate()) {
        const q = JSON.parse(row.intent as string) as RequestPlan;
        checkId(q.id);
        // SQLite JSON selectors and JSON.parse must never see different values for duplicate fields.
        if (
          row.id !== q.id ||
          row.intent !== JSON.stringify({ ...intent(q), expected: q.expected }) ||
          !['TSLA', 'AMZN'].includes(q.strategy) ||
          !['deposit', 'withdraw'].includes(q.side) ||
          !Array.isArray(q.keys) ||
          q.keys.length > registry.size ||
          new Set(q.keys).size !== q.keys.length ||
          q.keys.some((key) => !registry.has(key))
        )
          throw new VaultError('CORRUPT_LEDGER');
        let remaining = Number(parseUnits(q.amount, 6));
        if (!Number.isSafeInteger(remaining) || remaining <= 0) throw new VaultError('CORRUPT_LEDGER');
        const allocations = [];
        let suffix: Leg['status'] | undefined;
        for (const leg of legs.iterate(q.id)) {
          const key = leg.key as string;
          const raw = leg.raw as number;
          const status = leg.status as Leg['status'];
          const wallet = registry.get(key);
          if (
            !wallet ||
            !q.keys.includes(key) ||
            leg.position !== allocations.length ||
            !Number.isSafeInteger(raw) ||
            raw <= 0 ||
            raw > wallet.initialRaw ||
            raw > remaining ||
            (suffix !== undefined && status !== suffix)
          )
            throw new VaultError('CORRUPT_LEDGER');
          // Reservation order gives an upper bound even when VM replies arrive out of order.
          // Later deposits cannot fund earlier withdrawals, and pending withdrawals free no cash.
          const account = accounts.get(key)!;
          const available =
            q.side === 'withdraw'
              ? account[q.strategy] - account.withdrawals[q.strategy]
              : wallet.initialRaw - account.TSLA - account.AMZN - account.reserved;
          if (raw > available) throw new VaultError('CORRUPT_LEDGER');
          allocations.push({ key, raw });
          remaining -= raw;
          if (status !== 'settled') {
            // Execution settles a prefix. The remaining legs must all be pending or all cancelled.
            if (status === 'pending') {
              if (q.side === 'deposit') account.reserved += raw;
              else account.withdrawals[q.strategy] += raw;
            } else if (status !== 'cancelled') throw new VaultError('CORRUPT_LEDGER');
            suffix = status;
            continue;
          }
          if (!validProof({ engine: leg.engine as string, units: leg.units as number }))
            throw new VaultError('CORRUPT_LEDGER');
          account[q.strategy] += q.side === 'deposit' ? raw : -raw;
          account.version++;
        }
        if (remaining !== 0 || (q.expected !== undefined && !isDeepStrictEqual(q.expected, allocations)))
          throw new VaultError('CORRUPT_LEDGER');
      }
      for (const row of this.#db.prepare('SELECT key,TSLA,AMZN,version FROM mc_wallets').iterate()) {
        const account = accounts.get(row.key as string)!;
        if (row.TSLA !== account.TSLA || row.AMZN !== account.AMZN || row.version !== account.version)
          throw new VaultError('CORRUPT_LEDGER');
      }
    } catch {
      throw new VaultError('CORRUPT_LEDGER');
    }
  }

  #orders(id?: string): Plan[] {
    const query = this.#db.prepare(`
      SELECT o.id,o.intent,l.key,l.raw,l.status,l.engine,l.units
      FROM mc_orders o JOIN mc_legs l ON o.id=l.id
      ${id === undefined ? '' : 'WHERE o.id=?'}
      ORDER BY o.seq DESC,l.position
    `);
    const plans = new Map<string, Plan>();
    for (const row of query.iterate(...(id === undefined ? [] : [id]))) {
      const orderId = row.id as string;
      let plan = plans.get(orderId);
      if (!plan) {
        plan = { ...JSON.parse(row.intent as string), legs: [] } as Plan;
        plans.set(orderId, plan);
      }
      const leg: Leg = {
        key: row.key as string,
        raw: row.raw as number,
        status: row.status as Leg['status'],
      };
      if (leg.status === 'settled') leg.proof = { engine: row.engine as string, units: row.units as number };
      plan.legs.push(leg);
    }
    return [...plans.values()];
  }

  #order(id: string): Plan {
    const plan = this.#orders(id)[0];
    if (!plan) throw new VaultError('NOT_FOUND');
    return plan;
  }

  #wallets(): WalletView[] {
    const rows = new Map(
      this.#books
        .snapshot()
        .flatMap((s) => s.wallets)
        .map((w) => [w.key, w]),
    );
    // The pending leg itself is the reservation. Settling or cancelling it releases it exactly once.
    const pending = this.#db.prepare(`
      SELECT key, raw, intent ->> 'side' AS side, intent ->> 'strategy' AS strategy
      FROM mc_legs JOIN mc_orders USING(id) WHERE status='pending'
    `);
    for (const leg of pending.iterate()) {
      const wallet = rows.get(leg.key as string)!;
      const strategy = leg.strategy as Strategy;
      const raw = leg.raw as number;
      if (leg.side === 'withdraw') wallet.withdrawable[strategy] -= raw;
      else {
        wallet.reserved += raw;
        wallet.cash -= raw;
        wallet.pass[strategy] -= raw;
      }
      if (Math.min(wallet.withdrawable[strategy], wallet.cash, wallet.pass[strategy]) < 0)
        throw new VaultError('STORE_FAILED');
    }
    return [...rows.values()];
  }

  view(): View {
    return this.#transaction('BEGIN', () => ({ wallets: this.#wallets(), orders: this.#orders() }));
  }

  desk(): DeskView {
    return this.#transaction('BEGIN', () => {
      const current = this.#books.snapshot();
      return {
        wallets: this.#wallets(),
        accounts: current.flatMap((s) => s.accounts),
        networks: current.map((s) => s.network),
        trades: this.#books.trades(),
      };
    });
  }

  #trade(request: DeskRequest) {
    const wallet = registry.get(request.key);
    if (!wallet) throw new VaultError('INVALID_WALLET');
    checkId(request.id);
    if (this.#db.prepare('SELECT 1 FROM mc_orders WHERE id=?').get(request.id))
      throw new VaultError('IDEMPOTENCY');
    const receipt = this.#books.trade(request.id);
    if (receipt) {
      if (!isDeepStrictEqual(request, receipt.request)) throw new VaultError('IDEMPOTENCY');
      return { receipt };
    }
    const { book, revision } = this.#books.read(wallet.network);
    if (revision !== request.revision) throw new VaultError('STALE_STATE');
    // Never consume an in-flight deposit or release a pending withdrawal. The
    // writer rechecks this even when a VM result arrives after a new reservation.
    if (this.#db.prepare("SELECT 1 FROM mc_legs WHERE key=? AND status='pending'").get(wallet.key))
      throw new VaultError('ORDER_BUSY');
    try {
      return { wallet, book, ...runDesk(book, request) };
    } catch (err) {
      throw new VaultError(
        err instanceof Error && /^[A-Z0-9_-]{1,56}$/.test(err.message) ? err.message : 'INVALID_REQUEST',
      );
    }
  }

  quote(request: DeskRequest): DeskQuote {
    return this.#transaction('BEGIN', () => {
      const test = this.#trade(request);
      const { paid, paidAsset, received, receivedAsset } = test.receipt ?? test.quote;
      return { paid, paidAsset, received, receivedAsset };
    });
  }

  async trade(input: DeskRequest, verify: VerifyTrade): Promise<DeskTrade> {
    const request = structuredClone(input);
    const preview = this.#transaction('BEGIN', () => this.#trade(request));
    if (preview.receipt) return preview.receipt;
    let proof: Proof;
    try {
      const { engine, units } = await verify(preview.wallet.network, preview.book, preview.order);
      proof = { engine, units };
      if (!validProof(proof)) throw Error();
    } catch {
      throw new VaultError('VERIFY_FAILED');
    }
    return this.#transaction('BEGIN IMMEDIATE', () => {
      const checked = this.#trade(request);
      if (checked.receipt) return checked.receipt;
      if (!isDeepStrictEqual(checked.quote, preview.quote)) throw new VaultError('QUOTE_CHANGED');
      const trade = { request, ...checked.quote, proof, time: Date.now() };
      this.#books.commit(checked.wallet, request.id, checked.result.state, trade);
      return trade;
    });
  }

  reserve(q: RequestPlan): Plan {
    checkId(q?.id);
    return this.#transaction('BEGIN IMMEDIATE', () => {
      if (this.#books.trade(q.id)) throw new VaultError('IDEMPOTENCY');
      const prior = this.#orders(q.id)[0];
      const request = intent(q);
      if (prior) {
        if (!isDeepStrictEqual(intent(prior), request)) throw new VaultError('IDEMPOTENCY');
        if (
          q.expected !== undefined &&
          !isDeepStrictEqual(
            q.expected,
            prior.legs.map(({ key, raw }) => ({ key, raw })),
          )
        )
          throw new VaultError('QUOTE_CHANGED');
        return prior;
      }
      if (!['TSLA', 'AMZN'].includes(q.strategy) || !['deposit', 'withdraw'].includes(q.side))
        throw new VaultError('INVALID_REQUEST');
      const rows = this.#wallets();
      let allocations;
      try {
        allocations = allocate(rows, request);
      } catch (error) {
        if (error instanceof Error && error.message === 'INSUFFICIENT') throw new VaultError('INSUFFICIENT');
        throw new VaultError('INVALID_REQUEST');
      }
      if (q.expected !== undefined) {
        if (!isDeepStrictEqual(q.expected, allocations)) throw new VaultError('QUOTE_CHANGED');
        request.expected = allocations;
      }
      this.#db.prepare('INSERT INTO mc_orders(id,intent) VALUES(?,?)').run(q.id, JSON.stringify(request));
      const insert = this.#db.prepare('INSERT INTO mc_legs(id,position,key,raw) VALUES(?,?,?,?)');
      allocations.forEach(({ key, raw }, i) => insert.run(q.id, i, key, raw));
      const plan = this.#order(q.id);
      this.#books.record(plan);
      return plan;
    });
  }

  cancel(id: string): Plan {
    checkId(id);
    return this.#transaction('BEGIN IMMEDIATE', () => {
      this.#db.prepare("UPDATE mc_legs SET status='cancelled' WHERE id=? AND status='pending'").run(id);
      const plan = this.#order(id);
      this.#books.record(plan);
      return plan;
    });
  }

  #snapshot(id: string) {
    const plan = this.#order(id);
    const leg = plan.legs.find((l) => l.status === 'pending');
    if (!leg) return { plan };
    const { key, raw } = leg;
    const { side, strategy } = plan;
    const wallet = { ...registry.get(key)! };
    const { book, revision } = this.#books.read(wallet.network);
    const row = describeBook(wallet.network, book, revision).wallets.find((w) => w.key === key)!;
    return {
      plan,
      leg,
      version: revision,
      input: {
        key,
        raw,
        wallet,
        side,
        strategy,
        book,
        cashBefore: row.cash,
        passBefore: row.pass[strategy],
        lockedBefore: row.locked[strategy],
      },
    };
  }

  async execute(id: string, verify: Verify): Promise<Plan> {
    checkId(id);
    for (;;) {
      const { plan, leg, version, input } = this.#transaction('BEGIN', () => this.#snapshot(id));
      if (!leg) return plan;

      // No transaction spans the VM call. Neither verifier input nor its result supplies the debit.
      let proof: Proof;
      try {
        const { engine, units } = await verify(input);
        proof = { engine, units };
        if (!validProof(proof)) throw new VaultError('VERIFY_FAILED');
      } catch (error) {
        const latest = this.#transaction('BEGIN', () => this.#snapshot(id));
        if (latest.leg?.key !== leg.key || latest.version !== version) continue;
        throw new VaultError(
          error instanceof Error && error.message === 'INTERRUPTED' ? 'INTERRUPTED' : 'VERIFY_FAILED',
        );
      }
      this.#transaction('BEGIN IMMEDIATE', () => {
        // Re-read from SQLite, never apply a mutation supplied by a verifier.
        const latest = this.#snapshot(id);
        if (latest.leg?.key !== leg.key || latest.version !== version || !latest.input) return;
        const { book, wallet, raw } = latest.input;
        const next = applyLeg(book, wallet, latest.plan, raw);
        this.#books.commit(wallet, id, next);
        const settled = this.#db
          .prepare(
            `
          UPDATE mc_legs SET status='settled',engine=?,units=? WHERE id=? AND key=? AND status='pending'
        `,
          )
          .run(proof.engine, proof.units, id, leg.key);
        if (settled.changes !== 1) throw new VaultError('STORE_FAILED');
        this.#books.record(latest.plan);
      });
    }
  }
}
