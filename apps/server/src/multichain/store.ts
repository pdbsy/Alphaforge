import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { parseUnits } from '../../../../packages/domain/src/money.ts';
import { allocate, wallets } from '../../../../packages/multichain/src/portfolio.ts';
import type {
  Amounts,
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

interface Account extends Amounts {
  version: number;
}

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

  constructor(path: string) {
    const existing = path !== ':memory:' && existsSync(path);
    try {
      this.#db = new DatabaseSync(path, { timeout: 5000 });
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
        } else if (version !== 1) throw new VaultError('UNKNOWN_DATABASE');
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
        if (version === 1) this.#reconcile();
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
  #reconcile() {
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
    const rows = new Map<string, WalletView>();
    const balances = new Map(
      this.#db
        .prepare('SELECT key,TSLA,AMZN FROM mc_wallets')
        .all()
        .map((row) => [row.key, row as Amounts]),
    );
    for (const wallet of sources) {
      const { TSLA, AMZN } = balances.get(wallet.key)!;
      const initial = wallet.initialRaw;
      rows.set(wallet.key, {
        ...wallet,
        cash: initial - TSLA - AMZN,
        reserved: 0,
        pass: { TSLA: initial - TSLA, AMZN: initial - AMZN },
        locked: { TSLA, AMZN },
        withdrawable: { TSLA, AMZN },
      });
    }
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

  reserve(q: RequestPlan): Plan {
    checkId(q?.id);
    return this.#transaction('BEGIN IMMEDIATE', () => {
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
      return this.#order(q.id);
    });
  }

  cancel(id: string): Plan {
    checkId(id);
    return this.#transaction('BEGIN IMMEDIATE', () => {
      this.#db.prepare("UPDATE mc_legs SET status='cancelled' WHERE id=? AND status='pending'").run(id);
      return this.#order(id);
    });
  }

  #snapshot(id: string) {
    const plan = this.#order(id);
    const leg = plan.legs.find((l) => l.status === 'pending');
    if (!leg) return { plan };
    const { key, raw } = leg;
    const { side, strategy } = plan;
    const wallet = { ...registry.get(key)! };
    const account = this.#db
      .prepare('SELECT TSLA, AMZN, version FROM mc_wallets WHERE key=?')
      .get(key) as unknown as Account;
    const lockedBefore = account[strategy];
    return {
      plan,
      leg,
      version: account.version,
      input: {
        key,
        raw,
        wallet,
        side,
        strategy,
        lockedBefore,
        cashBefore: wallet.initialRaw - account.TSLA - account.AMZN,
        passBefore: wallet.initialRaw - lockedBefore,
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
        const delta = plan.side === 'deposit' ? leg.raw : -leg.raw;
        // Cash is shared, so either strategy changing the wallet invalidates the whole VM snapshot.
        const update = this.#db
          .prepare(
            `
          UPDATE mc_wallets SET TSLA=TSLA+?, AMZN=AMZN+?, version=version+1
          WHERE key=? AND version=? AND EXISTS (
            SELECT 1 FROM mc_legs WHERE id=? AND key=? AND raw=? AND status='pending'
          )
        `,
          )
          .run(
            plan.strategy === 'TSLA' ? delta : 0,
            plan.strategy === 'AMZN' ? delta : 0,
            leg.key,
            version,
            id,
            leg.key,
            leg.raw,
          );
        if (update.changes === 0) return; // Reload terminal status or simulate again on the newer version.
        const settled = this.#db
          .prepare(
            `
          UPDATE mc_legs SET status='settled',engine=?,units=? WHERE id=? AND key=? AND status='pending'
        `,
          )
          .run(proof.engine, proof.units, id, leg.key);
        if (settled.changes !== 1) throw new VaultError('STORE_FAILED');
      });
    }
  }
}
