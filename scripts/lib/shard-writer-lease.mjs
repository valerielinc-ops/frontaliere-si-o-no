import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { getFirestoreDb } from "./firestore-admin.mjs";

const COLLECTION = "ciShardWriterLeases";
const LEASE_MS = 120_000;
// Every poll re-reads every requested lease document, and a busy scope stays busy for
// minutes. The jitter keeps waiters released together from polling together; the TTL
// and the heartbeat do not depend on this value.
const POLL_MS = 10_000;
const POLL_JITTER = 0.2;
const HEARTBEAT_MS = 30_000;
const SECTION_SLUGS = Object.freeze(
  Object.keys(
    JSON.parse(
      fs.readFileSync(
        new URL("./section-shard-slugs.json", import.meta.url),
        "utf8",
      ),
    ),
  ),
);

function normalizeScope(scope) {
  const section = String(scope?.section || "").trim();
  const locale = String(scope?.locale || "").trim();
  if (!(SECTION_SLUGS.includes(section) || section === "__sitemaps__")) {
    throw new Error(
      `[shard-writer] unsupported section scope: ${section || "(empty)"}`,
    );
  }
  if (!["it", "en", "de", "fr"].includes(locale)) {
    throw new Error(
      `[shard-writer] unsupported locale scope: ${locale || "(empty)"}`,
    );
  }
  return { section, locale, key: `${section}:${locale}` };
}

function docId(scope) {
  return createHash("sha256").update(scope.key).digest("hex").slice(0, 40);
}

function asLease(snapshot) {
  if (!snapshot?.exists) return null;
  const lease = snapshot.data();
  if (
    !lease ||
    typeof lease.owner !== "string" ||
    typeof lease.leaseId !== "string" ||
    !Number.isSafeInteger(lease.expiresAtMs) ||
    typeof lease.scope !== "string"
  ) {
    throw new Error(
      `[shard-writer] invalid lease record for ${snapshot.id}; refusing unsafe takeover`,
    );
  }
  return lease;
}

/** `pollMs` ± 20%, never past the deadline (so the last attempt happens on time). */
export function shardLeasePollDelayMs(pollMs, remainingMs, random = Math.random) {
  const jittered = Math.round(pollMs * (1 + POLL_JITTER * (2 * random() - 1)));
  return Math.max(1, Math.min(jittered, remainingMs));
}

/** Acquire a sorted set of section/locale leases atomically. */
export async function acquireShardWriterLeases(scopes, options = {}) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new Error(
      "[shard-writer] at least one section/locale scope is required",
    );
  }
  const normalized = [
    ...new Map(
      scopes.map((scope) => {
        const value = normalizeScope(scope);
        return [value.key, value];
      }),
    ).values(),
  ].sort((a, b) => a.key.localeCompare(b.key));
  if (normalized.length > 450)
    throw new Error(
      "[shard-writer] lease set exceeds the 450-scope safety cap",
    );
  const policy = options.policy || "wait";
  if (policy !== "wait" && policy !== "skip")
    throw new Error("[shard-writer] policy must be wait or skip");
  const owner =
    options.owner ||
    `${process.env.GITHUB_RUN_ID || "local"}:${process.env.GITHUB_RUN_ATTEMPT || "1"}:${process.pid}:${randomUUID()}`;
  const leaseMs = options.leaseMs ?? LEASE_MS;
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const pollMs = options.pollMs ?? POLL_MS;
  const now = options.now || Date.now;
  const signal = options.signal;
  const sleep = options.sleep || ((ms) => delay(ms, undefined, { signal }));
  signal?.throwIfAborted();
  const db = options.db || (await getFirestoreDb());
  const collection = db.collection(COLLECTION);
  const candidates = normalized.map((scope) => ({
    ...scope,
    owner,
    leaseId: randomUUID(),
    acquiredAtMs: now(),
    expiresAtMs: now() + leaseMs,
    ref: collection.doc(docId(scope)),
  }));
  const deadline = now() + timeoutMs;
  let reportedBusy = false;

  while (true) {
    signal?.throwIfAborted();
    const result = await db.runTransaction(async (tx) => {
      const snapshots = [];
      for (const candidate of candidates)
        snapshots.push(await tx.get(candidate.ref));
      signal?.throwIfAborted();
      const currentTime = now();
      const busy = snapshots.flatMap((snapshot, index) => {
        const lease = asLease(snapshot);
        return lease && lease.expiresAtMs > currentTime
          ? [candidates[index].key]
          : [];
      });
      if (busy.length > 0) return { acquired: false, busy };
      for (const candidate of candidates) {
        tx.set(candidate.ref, {
          scope: candidate.key,
          section: candidate.section,
          locale: candidate.locale,
          owner,
          leaseId: candidate.leaseId,
          acquiredAtMs: currentTime,
          expiresAtMs: currentTime + leaseMs,
        });
      }
      return { acquired: true, busy: [] };
    });

    if (result.acquired) {
      const locks = candidates.map(
        ({ section, locale, key, owner: lockOwner, leaseId }) => ({
          section,
          locale,
          key,
          owner: lockOwner,
          leaseId,
        }),
      );
      const leaseSet = { acquired: true, owner, locks, db, leaseMs };
      // A cancellation can arrive while Firestore commits the transaction.
      // Drain that acquisition and release only its exact leases before exiting.
      if (signal?.aborted) {
        await releaseShardWriterLeases(leaseSet);
        signal.throwIfAborted();
      }
      console.log(
        `[shard-writer] acquired scopes=${locks.map((lock) => lock.key).join(",")}`,
      );
      return leaseSet;
    }
    signal?.throwIfAborted();
    if (policy === "skip") {
      return {
        acquired: false,
        owner,
        locks: [],
        busy: result.busy,
        db,
        leaseMs,
      };
    }
    if (!reportedBusy) {
      console.log(`[shard-writer] waiting scopes=${result.busy.join(",")}`);
      reportedBusy = true;
    }
    if (now() >= deadline) {
      throw new Error(
        `[shard-writer] timed out waiting for scopes=${result.busy.join(",")}`,
      );
    }
    await sleep(shardLeasePollDelayMs(pollMs, deadline - now()));
  }
}

/** Keys of the scopes another writer holds right now. Reads only: acquiring stays the guard. */
export async function readHeldShardWriterScopes({ now = Date.now, db } = {}) {
  const { docs } = await (db || (await getFirestoreDb())).collection(COLLECTION).get();
  return new Set(docs.map(asLease)
    .filter((lease) => lease.expiresAtMs > now())
    .map((lease) => lease.scope));
}

export async function renewShardWriterLeases(
  leaseSet,
  { now = Date.now } = {},
) {
  const { db, locks, owner, leaseMs } = leaseSet;
  if (!locks?.length) return;
  const refs = locks.map((lock) =>
    db.collection(COLLECTION).doc(docId(normalizeScope(lock))),
  );
  const renewed = await db.runTransaction(async (tx) => {
    const snapshots = [];
    for (const ref of refs) snapshots.push(await tx.get(ref));
    const currentTime = now();
    const valid = snapshots.every((snapshot, index) => {
      const lease = asLease(snapshot);
      return (
        lease &&
        lease.owner === owner &&
        lease.leaseId === locks[index].leaseId &&
        lease.expiresAtMs > currentTime
      );
    });
    if (!valid) return false;
    for (let index = 0; index < refs.length; index++) {
      tx.update(refs[index], { expiresAtMs: currentTime + leaseMs });
    }
    return true;
  });
  if (!renewed)
    throw new Error("[shard-writer] lease ownership was lost before renewal");
}

export async function releaseShardWriterLeases(leaseSet) {
  const { db, locks, owner } = leaseSet;
  if (!locks?.length) return;
  const refs = locks.map((lock) =>
    db.collection(COLLECTION).doc(docId(normalizeScope(lock))),
  );
  const released = await db.runTransaction(async (tx) => {
    const snapshots = [];
    for (const ref of refs) snapshots.push(await tx.get(ref));
    const valid = snapshots.every((snapshot, index) => {
      const lease = asLease(snapshot);
      return (
        lease && lease.owner === owner && lease.leaseId === locks[index].leaseId
      );
    });
    if (!valid) return false;
    for (const ref of refs) tx.delete(ref);
    return true;
  });
  if (!released)
    throw new Error("[shard-writer] lease ownership was lost before release");
  console.log(
    `[shard-writer] released scopes=${locks.map((lock) => lock.key).join(",")}`,
  );
}

export const SHARD_WRITER_LOCK_DEFAULTS = Object.freeze({
  leaseMs: LEASE_MS,
  heartbeatMs: HEARTBEAT_MS,
  pollMs: POLL_MS,
});

/** Apply related durable evidence only in a transaction that still owns every lease. */
export async function runWithOwnedShardWriterLeaseTransaction(leaseSet, operation) {
  const { db, locks, owner } = leaseSet;
  if (!leaseSet.acquired || !locks?.length) throw new Error("[shard-writer] exact owned leases are required");
  const refs = locks.map((lock) =>
    db.collection(COLLECTION).doc(docId(normalizeScope(lock))),
  );
  return db.runTransaction(async (tx) => {
    const snapshots = [];
    for (const ref of refs) snapshots.push(await tx.get(ref));
    const now = Date.now();
    const ownsAll = snapshots.every((snapshot, index) => {
      const record = asLease(snapshot);
      return record && record.owner === owner && record.leaseId === locks[index].leaseId
        && record.scope === locks[index].key && record.expiresAtMs > now;
    });
    if (!ownsAll) throw new Error("[shard-writer] lease ownership was lost before durable mutation");
    return operation(tx, db, refs);
  });
}
