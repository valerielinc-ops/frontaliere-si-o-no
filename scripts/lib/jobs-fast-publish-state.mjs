import { createHash } from "node:crypto";
import fs from "node:fs";
import { getFirestoreDb } from "./firestore-admin.mjs";
import { newJobFirstSeenIso } from "./new-jobs-sitemap.mjs";
import { nextOfferHold } from "./jobs-fast-offer-defects.mjs";

const COLLECTION = "ciJobsFastPublishState";
const META_ID = "meta";
const BUCKET_COUNT = 256;
const DEFAULT_BOOTSTRAP_DAYS = 7;
const VOLATILE_FIELDS = new Set([
  "crawledAt",
  "lastCrawledAt",
  "scrapedAt",
  "updatedAt",
  "lastCheckedAt",
  "crawlRunId",
]);

function bucketIndex(id) {
  return Number.parseInt(
    createHash("sha256").update(id).digest("hex").slice(0, 2),
    16,
  );
}

function stateKey(id) {
  return Buffer.from(id).toString("base64url");
}

// Fields that crawls rewrite without changing the offer (measured on 80 slice
// pairs: validThrough alone made 1,454 of 1,910 "changed" offers). They must not
// reset the attempts of a defective offer. They stay in the publish fingerprint:
// removing them there would queue every published offer again.
const HOLD_VOLATILE_FIELDS = new Set([
  ...VOLATILE_FIELDS,
  "validThrough",
  "crawlerMissAt",
  "crawlerMissStreak",
  "needsRetranslation",
  "retranslationAttempts",
]);

function canonicalJobValue(value, volatile = VOLATILE_FIELDS) {
  if (Array.isArray(value)) return value.map((item) => canonicalJobValue(item, volatile));
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (volatile.has(key)) continue;
    out[key] = canonicalJobValue(value[key], volatile);
  }
  return out;
}

export function fastPublishJobFingerprint(job) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJobValue(job)))
    .digest("hex");
}

/** Identity of the content that failed, for the holds of defective offers. */
export function offerHoldFingerprint(job) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJobValue(job, HOLD_VOLATILE_FIELDS)))
    .digest("hex");
}

function listingDateMs(job) {
  const candidates = [
    job?.postingDateSource === "reported" ? job?.datePosted : null,
    job?.postingDateSource === "reported" ? job?.postedDate : null,
    job?.firstSeenAt,
  ];
  const times = candidates
    .map((candidate) => {
      const time = Date.parse(String(candidate || ""));
      return Number.isFinite(time) && time >= Date.UTC(2000, 0, 1)
        ? time
        : null;
    })
    .filter((time) => time !== null);
  return times.length ? Math.max(...times) : null;
}

function crawlTimestampMs(job) {
  for (const value of [
    job?.lastCrawledAt,
    job?.crawledAt,
    job?.lastCheckedAt,
  ]) {
    if (value === null || value === undefined || value === "") continue;
    const numeric = Number(value);
    const parsed = Number.isFinite(numeric)
      ? numeric >= 1_000_000_000_000
        ? numeric
        : numeric >= 1_000_000_000
          ? numeric * 1000
          : NaN
      : Date.parse(String(value));
    if (Number.isFinite(parsed) && parsed >= Date.UTC(2000, 0, 1))
      return parsed;
  }
  return null;
}

function bucketDoc(db, index) {
  return db
    .collection(COLLECTION)
    .doc(`bucket-${index.toString(16).padStart(2, "0")}`);
}

function publishedHash(value) {
  return typeof value === "string" ? value : String(value?.hash || "");
}

function publishedPaths(value) {
  return Array.isArray(value?.paths)
    ? value.paths.filter((path) => typeof path === "string")
    : [];
}

function samePaths(left, right) {
  const normalize = (paths) =>
    [
      ...new Set(
        Array.isArray(paths)
          ? paths.filter((path) => typeof path === "string")
          : [],
      ),
    ].sort();
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

async function bootstrapCutoff(db, now, bootstrapDays, write) {
  const meta = db.collection(COLLECTION).doc(META_ID);
  const suggested = now - bootstrapDays * 86_400_000;
  if (!write) {
    const snapshot = await meta.get();
    return snapshot.exists
      ? (snapshot.data()?.bootstrapCutoffMs ?? suggested)
      : suggested;
  }
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(meta);
    const cutoff = snapshot.exists
      ? snapshot.data()?.bootstrapCutoffMs
      : undefined;
    if (Number.isSafeInteger(cutoff)) return cutoff;
    transaction.set(meta, {
      bootstrapCutoffMs: suggested,
      bootstrapDays,
      createdAtMs: now,
    });
    return suggested;
  });
}

/**
 * Compare current active jobs with a Firestore manifest and queue changed IDs.
 * Dry-run mode reads the same durable snapshot but makes no writes.
 *
 * @param {Array<Record<string, unknown>>} jobs
 * @param {{
 *   write?: boolean,
 *   bootstrapDays?: number,
 *   now?: number,
 *   db?: import('firebase-admin/firestore').Firestore,
 *   pathsForJob?: (job: Record<string, unknown>) => string[],
 * }} [options]
 */
export async function discoverFastPublishJobs(
  jobs,
  {
    write = false,
    bootstrapDays = DEFAULT_BOOTSTRAP_DAYS,
    now = Date.now(),
    db,
    pathsForJob,
  } = {},
) {
  if (!Array.isArray(jobs))
    throw new Error("[jobs-fast-state] jobs must be an array");
  if (
    !Number.isSafeInteger(bootstrapDays) ||
    bootstrapDays < 1 ||
    bootstrapDays > 30
  ) {
    throw new Error(
      "[jobs-fast-state] bootstrapDays must be an integer from 1 to 30",
    );
  }
  // Validate and index the complete active corpus before touching Firestore.
  // Duplicate IDs and malformed route ownership are input-contract failures;
  // their diagnosis must not depend on credentials or database availability.
  const activeByBucket = Array.from({ length: BUCKET_COUNT }, () => new Map());
  const currentById = new Map();
  const canonicalPathsById = new Map();
  for (const job of jobs) {
    const id = String(job?.stableId || job?.id || job?.slug || "").trim();
    if (!id) continue;
    if (currentById.has(id))
      throw new Error(
        `[jobs-fast-state] duplicate stable job ID in active corpus: ${id}`,
      );
    const hash = fastPublishJobFingerprint(job);
    const row = {
      id,
      hash,
      observedAtMs: listingDateMs(job) ?? now,
      crawlAtMs: crawlTimestampMs(job),
    };
    currentById.set(id, { job, ...row });
    if (typeof pathsForJob === "function") {
      const paths = pathsForJob(job);
      if (
        !Array.isArray(paths) ||
        paths.some(
          (path) =>
            typeof path !== "string" ||
            !path.startsWith("/") ||
            !path.endsWith("/"),
        )
      ) {
        throw new Error(
          `[jobs-fast-state] canonical paths are invalid for ${id}`,
        );
      }
      canonicalPathsById.set(id, [...new Set(paths)].sort());
    }
    activeByBucket[bucketIndex(id)].set(stateKey(id), row);
  }

  const firestore = db || (await getFirestoreDb());
  const cutoff = await bootstrapCutoff(firestore, now, bootstrapDays, write);
  const pending = [];
  for (let index = 0; index < BUCKET_COUNT; index++) {
    const ref = bucketDoc(firestore, index);
    const current = activeByBucket[index];
    let resultRows;
    let publishedRows = {};
    const reconcile = async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.exists ? snapshot.data() : {};
      const published = { ...(data.published || {}) };
      publishedRows = published;
      const queued = { ...(data.pending || {}) };
      let changed = !snapshot.exists;
      for (const [key, record] of Object.entries(queued)) {
        if (!current.has(key)) {
          delete queued[key];
          changed = true;
        }
      }
      for (const [key, record] of current) {
        const previousHash = publishedHash(published[key]);
        const hasCanonicalPaths = canonicalPathsById.has(record.id);
        const currentPaths = canonicalPathsById.get(record.id);
        const previous = queued[key];
        // Keep the latest full-build ownership set pending until its sitemap
        // and published-route state have been reconciled.
        const ownershipChangePending =
          hasCanonicalPaths && previous?.ownershipChangePending === true;
        const pathsChanged =
          hasCanonicalPaths &&
          !samePaths(currentPaths, publishedPaths(published[key]));
        if (
          previousHash === record.hash &&
          !pathsChanged &&
          !ownershipChangePending
        ) {
          if (queued[key]) {
            delete queued[key];
            changed = true;
          }
          continue;
        }
        const isNew = previousHash === "";
        if (isNew && record.observedAtMs < cutoff) {
          const hadQueued = Boolean(queued[key]);
          if (write) {
            const paths = canonicalPathsById.get(record.id);
            if (!paths)
              throw new Error(
                `[jobs-fast-state] pathsForJob is required to bootstrap pre-cutoff job ${record.id}`,
              );
            published[key] = {
              hash: record.hash,
              paths,
              publishedAtMs: now,
            };
          }
          if (hadQueued) delete queued[key];
          changed ||= write || hadQueued;
          continue;
        }
        const next = {
          id: record.id,
          hash: record.hash,
          observedAtMs: record.observedAtMs,
        };
        if (hasCanonicalPaths && (pathsChanged || ownershipChangePending)) {
          next.paths = currentPaths;
          next.ownershipChangePending = true;
        }
        if (
          !previous ||
          previous.hash !== next.hash ||
          previous.observedAtMs !== next.observedAtMs ||
          previous.ownershipChangePending !== next.ownershipChangePending ||
          (next.ownershipChangePending && !samePaths(previous.paths, next.paths))
        ) {
          queued[key] = next;
          changed = true;
        }
      }
      resultRows = Object.values(queued);
      if (write && changed) {
        transaction.set(ref, {
          published,
          pending: queued,
          updatedAtMs: now,
          schema: "jobs-fast-publish-state/v1",
        });
      }
    };
    if (write) await firestore.runTransaction(reconcile);
    else {
      const snapshot = await ref.get();
      const data = snapshot.exists ? snapshot.data() : {};
      const published = data.published || {};
      publishedRows = published;
      const queued = { ...(data.pending || {}) };
      for (const [key, record] of Object.entries(queued))
        if (!current.has(key)) delete queued[key];
      for (const [key, record] of current) {
        const previousHash = publishedHash(published[key]);
        const hasCanonicalPaths = canonicalPathsById.has(record.id);
        const currentPaths = canonicalPathsById.get(record.id);
        const previous = queued[key];
        const ownershipChangePending =
          hasCanonicalPaths && previous?.ownershipChangePending === true;
        const pathsChanged =
          hasCanonicalPaths &&
          !samePaths(currentPaths, publishedPaths(published[key]));
        if (
          previousHash === record.hash &&
          !pathsChanged &&
          !ownershipChangePending
        )
          delete queued[key];
        else if (previousHash === "" && record.observedAtMs < cutoff)
          delete queued[key];
        else {
          const next = {
            id: record.id,
            hash: record.hash,
            observedAtMs: record.observedAtMs,
          };
          if (hasCanonicalPaths && (pathsChanged || ownershipChangePending)) {
            next.paths = currentPaths;
            next.ownershipChangePending = true;
          }
          queued[key] = next;
        }
      }
      resultRows = Object.values(queued);
    }
    for (const row of resultRows || []) {
      const currentJob = currentById.get(row.id);
      if (currentJob && row.hash === currentJob.hash) {
        pending.push({
          ...currentJob,
          ownershipChangePending: row.ownershipChangePending === true,
          previousPaths: publishedPaths(publishedRows[stateKey(row.id)]),
          neverPublished: publishedHash(publishedRows[stateKey(row.id)]) === "",
        });
      }
    }
  }
  const distinct = new Map(pending.map((row) => [row.id, row]));
  // Never-published offers that sitemap-new-jobs would list go first, newest
  // first; everything else (priority 0) stays oldest first. The sitemap notion
  // (firstSeenAt) is used on purpose: observedAtMs can be moved forward by the
  // employer's declared date.
  const priority = new Map(
    [...distinct.values()].map((row) => [
      row.id,
      row.neverPublished
        ? Date.parse(newJobFirstSeenIso(row.job, now) ?? "") || 0
        : 0,
    ]),
  );
  return [...distinct.values()]
    .sort(
      (a, b) =>
        priority.get(b.id) - priority.get(a.id) ||
        a.observedAtMs - b.observedAtMs ||
        a.id.localeCompare(b.id),
    )
    .map(({ neverPublished, ...row }) => ({
      ...row,
      // Read by selectBatch, which reserves a share of every run to the rest.
      recentNew: priority.get(row.id) > 0,
    }));
}

/** Mark only the exact fingerprints just published as the durable baseline. */
export async function markFastPublishJobsPublished(records, { db } = {}) {
  if (!Array.isArray(records) || records.length === 0) return;
  const firestore = db || (await getFirestoreDb());
  const grouped = new Map();
  for (const record of records) {
    const id = String(record?.id || "").trim();
    const hash = String(record?.hash || "").trim();
    if (!id || !/^[a-f0-9]{64}$/u.test(hash))
      throw new Error("[jobs-fast-state] invalid published receipt");
    if (
      !Array.isArray(record?.paths) ||
      record.paths.some(
        (path) => typeof path !== "string" || !path.startsWith("/"),
      )
    ) {
      throw new Error(
        "[jobs-fast-state] published receipt must include canonical paths",
      );
    }
    const index = bucketIndex(id);
    if (!grouped.has(index)) grouped.set(index, []);
    grouped.get(index).push({
      id,
      hash,
      paths: [...new Set(record.paths)].sort(),
      key: stateKey(id),
    });
  }
  for (const [index, rows] of grouped) {
    const ref = bucketDoc(firestore, index);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.exists ? snapshot.data() : {};
      const published = { ...(data.published || {}) };
      const pending = { ...(data.pending || {}) };
      for (const row of rows) {
        if (pending[row.key]?.hash !== row.hash) continue;
        if (
          pending[row.key]?.ownershipChangePending === true &&
          !samePaths(pending[row.key].paths, row.paths)
        ) {
          continue;
        }
        published[row.key] = {
          hash: row.hash,
          paths: row.paths,
          publishedAtMs: Date.now(),
        };
        delete pending[row.key];
      }
      transaction.set(ref, {
        published,
        pending,
        updatedAtMs: Date.now(),
        schema: "jobs-fast-publish-state/v1",
      });
    });
  }
}

const HUB_RETRY_DOC = "pending-hubs";

export async function readFastPublishPendingHubs({ db } = {}) {
  const firestore = db || (await getFirestoreDb());
  const snapshot = await firestore.collection(COLLECTION).doc(HUB_RETRY_DOC).get();
  return snapshot.exists ? (snapshot.data()?.hubs || []) : [];
}

/** The sitemap writer lease serializes hub queue changes with publication. */
export async function updateFastPublishPendingHubs({ add = [], remove = [] }, { db } = {}) {
  if (add.length === 0 && remove.length === 0) return;
  const firestore = db || (await getFirestoreDb());
  const ref = firestore.collection(COLLECTION).doc(HUB_RETRY_DOC);
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const hubs = new Map((snapshot.data()?.hubs || []).map((hub) => [hub.path, hub]));
    for (const { path, canton, locale } of add) hubs.set(path, { path, canton, locale });
    for (const path of remove) hubs.delete(path);
    transaction.set(ref, { hubs: [...hubs.values()] });
  });
}

const OFFER_HOLDS_DOC = "deferred-offers";

export async function readFastPublishOfferHolds({ db } = {}) {
  const firestore = db || (await getFirestoreDb());
  const snapshot = await firestore.collection(COLLECTION).doc(OFFER_HOLDS_DOC).get();
  return snapshot.exists ? Object.values(snapshot.data()?.offers || {}) : [];
}

/**
 * `failed` entries count one more attempt; `remove` drops the holds of settled
 * offers; `restore` puts back holds exactly as they were read before the run.
 */
export async function updateFastPublishOfferHolds(
  { failed = [], remove = [], restore = [] },
  { db, now = Date.now() } = {},
) {
  if (failed.length + remove.length + restore.length === 0) return;
  const firestore = db || (await getFirestoreDb());
  const ref = firestore.collection(COLLECTION).doc(OFFER_HOLDS_DOC);
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const offers = { ...(snapshot.data()?.offers || {}) };
    for (const id of remove) delete offers[stateKey(id)];
    for (const hold of restore) offers[stateKey(hold.id)] = hold;
    for (const entry of failed)
      offers[stateKey(entry.id)] = nextOfferHold(offers[stateKey(entry.id)], entry, now);
    transaction.set(ref, { offers, updatedAtMs: now });
  });
}

export const JOBS_FAST_PUBLISH_STATE_DEFAULTS = Object.freeze({
  bootstrapDays: DEFAULT_BOOTSTRAP_DAYS,
  buckets: BUCKET_COUNT,
});
