import { describe, expect, it } from "vitest";
import {
  acquireShardWriterLeases,
  readHeldShardWriterScopes,
  releaseShardWriterLeases,
  renewShardWriterLeases,
  SHARD_WRITER_LOCK_DEFAULTS,
  shardLeasePollDelayMs,
} from "../scripts/lib/shard-writer-lease.mjs";

type Document = Record<string, unknown>;
type Reference = { id: string };

class Snapshot {
  readonly exists: boolean;

  constructor(readonly id: string, private readonly value: Document | undefined) {
    this.exists = value !== undefined;
  }

  data() {
    return structuredClone(this.value);
  }
}

class Transaction {
  constructor(private readonly db: FakeFirestore) {}
  async get(ref: Reference) {
    return new Snapshot(ref.id, this.db.documents.get(ref.id));
  }
  set(ref: Reference, value: Document) {
    this.db.documents.set(ref.id, structuredClone(value));
  }
  update(ref: Reference, patch: Document) {
    this.db.documents.set(ref.id, {
      ...this.db.documents.get(ref.id),
      ...structuredClone(patch),
    });
  }
  delete(ref: Reference) {
    this.db.documents.delete(ref.id);
  }
}

class FakeFirestore {
  documents = new Map<string, Document>();
  collection() {
    return {
      doc: (id: string) => ({ id }),
      get: async () => ({
        docs: [...this.documents].map(([id, value]) => new Snapshot(id, value)),
      }),
    };
  }
  async runTransaction<T>(callback: (tx: Transaction) => T | Promise<T>) {
    return callback(new Transaction(this));
  }
}

describe("shared shard writer lease", () => {
  it("lists the scopes held now, without the expired and the released ones", async () => {
    const db = new FakeFirestore();
    const acquire = (section: string, now: number) =>
      acquireShardWriterLeases([{ section, locale: "it" }], { db, leaseMs: 1_000, now: () => now });
    await acquire("ticino", 100);
    await acquire("zurigo", 5_000);
    await releaseShardWriterLeases(await acquire("berna", 5_000));
    expect(await readHeldShardWriterScopes({ db, now: () => 5_500 })).toEqual(new Set(["zurigo:it"]));
  });

  it("lets one writer own a section/locale and makes the fast lane skip a busy scope", async () => {
    const db = new FakeFirestore();
    const scope = { section: "ticino", locale: "it" };
    const first = await acquireShardWriterLeases([scope], {
      db,
      owner: "full-deploy",
      now: () => 100_000,
    });

    const skipped = await acquireShardWriterLeases([scope], {
      db,
      owner: "jobs-fast",
      policy: "skip",
      now: () => 100_001,
    });
    expect(skipped.acquired).toBe(false);
    expect("busy" in skipped ? skipped.busy : undefined).toEqual(["ticino:it"]);

    await renewShardWriterLeases(first, { now: () => 110_000 });
    await releaseShardWriterLeases(first);
    const afterRelease = await acquireShardWriterLeases([scope], {
      db,
      owner: "jobs-fast",
      now: () => 120_000,
    });
    expect(afterRelease.acquired).toBe(true);
    await releaseShardWriterLeases(afterRelease);
  });

  it("acquires multiple scopes in normalized, deduplicated order", async () => {
    const db = new FakeFirestore();
    const leases = await acquireShardWriterLeases(
      [
        { section: "zurigo", locale: "en" },
        { section: "ticino", locale: "it" },
        { section: "zurigo", locale: "en" },
      ],
      { db, owner: "jobs-fast", now: () => 1_000 },
    );
    expect(leases.locks.map((lock) => lock.key)).toEqual([
      "ticino:it",
      "zurigo:en",
    ]);
    await releaseShardWriterLeases(leases);
  });
});

describe("cancelled shard lease acquisition", () => {
  it("aborts a busy wait before the next poll and preserves the existing owner", async () => {
    const db = new FakeFirestore();
    const scope = { section: "articolisvizzera", locale: "it" };
    const occupied = await acquireShardWriterLeases([scope], { db, owner: "existing" });
    const controller = new AbortController();
    const waiting = acquireShardWriterLeases([scope], {
      db, owner: "cancelled", signal: controller.signal, pollMs: 60_000,
    });
    setTimeout(() => controller.abort(), 10);
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect([...db.documents.values()].map((lease) => lease.owner)).toEqual(["existing"]);
    await releaseShardWriterLeases(occupied);
  });

  it("drains a late transaction commit before releasing only its own acquired scopes", async () => {
    let commitStarted: () => void = () => undefined;
    let finishCommit: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { commitStarted = resolve; });
    const finish = new Promise<void>((resolve) => { finishCommit = resolve; });
    const db = new FakeFirestore();
    const original = db.runTransaction.bind(db);
    let calls = 0;
    db.runTransaction = async (fn) => {
      const result = await original(fn);
      if (++calls === 1) {
        commitStarted();
        await finish;
      }
      return result;
    };
    const controller = new AbortController();
    const acquisition = acquireShardWriterLeases(
      ["it", "en", "de", "fr"].map((locale) => ({ section: "articolisvizzera", locale })),
      { db, signal: controller.signal },
    );

    await started;
    expect(db.documents.size).toBe(4);
    controller.abort();
    finishCommit();
    await expect(acquisition).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(2);
    expect(db.documents.size).toBe(0);
  });
});

describe("busy shard lease polling", () => {
  it("polls every 10 s with a 20% jitter, well inside the lease TTL", () => {
    const { pollMs, leaseMs, heartbeatMs } = SHARD_WRITER_LOCK_DEFAULTS;
    expect(pollMs).toBe(10_000);
    expect(shardLeasePollDelayMs(pollMs, 900_000, () => 0)).toBe(8_000);
    expect(shardLeasePollDelayMs(pollMs, 900_000, () => 0.5)).toBe(10_000);
    expect(shardLeasePollDelayMs(pollMs, 900_000, () => 1)).toBe(12_000);
    expect(12_000).toBeLessThan(heartbeatMs);
    expect(heartbeatMs).toBeLessThan(leaseMs);
  });

  it("never sleeps past the deadline and never returns a zero delay", () => {
    expect(shardLeasePollDelayMs(10_000, 2_500, () => 1)).toBe(2_500);
    expect(shardLeasePollDelayMs(10_000, 0, () => 1)).toBe(1);
  });

  it("still takes a released scope, and still tries at the deadline before giving up", async () => {
    const db = new FakeFirestore();
    const scope = { section: "ticino", locale: "it" };
    let clock = 1_000;
    const now = () => clock;
    const held = await acquireShardWriterLeases([scope], { db, owner: "holder", now, leaseMs: 60_000 });
    const sleeps: number[] = [];
    const sleep = async (ms: number) => { sleeps.push(ms); clock += ms; };
    await expect(acquireShardWriterLeases([scope], { db, owner: "late", now, sleep, timeoutMs: 25_000 }))
      .rejects.toThrow(/timed out waiting/);
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(25_000);
    expect(sleeps.length).toBeLessThanOrEqual(4);

    const waiting = acquireShardWriterLeases([scope], {
      db, owner: "next", now, timeoutMs: 25_000,
      sleep: async (ms: number) => { await sleep(ms); if (db.documents.size > 0) await releaseShardWriterLeases(held); },
    });
    await expect(waiting).resolves.toMatchObject({ acquired: true, owner: "next" });
  });
});
