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

// Fields that change without changing any page the fast lane renders:
// - `validThrough`: every crawl moves it, and the full deploy reprints it on every
//   active page (its publish key contains the deadline and the build day,
//   incrementalManifest.mjs);
// - the slug history: only the full deploy reads it, to emit the bridge pages.
// `fastPublishJobFingerprint` still covers them: without them there, entries
// published before `contentHash` existed could not be recognised.
const DEADLINE_FIELDS = ["validThrough"];
const SLUG_HISTORY_FIELDS = ["previousSlugs", "previousSlugsByLocale", "previousSlugCantonByLocale"];
const CONTENT_VOLATILE_FIELDS = new Set([
  ...VOLATILE_FIELDS,
  ...DEADLINE_FIELDS,
  ...SLUG_HISTORY_FIELDS,
]);
// First definition of `contentHash` (#23055), still found in stored entries.
const FIRST_CONTENT_VOLATILE_FIELDS = new Set([...VOLATILE_FIELDS, ...DEADLINE_FIELDS]);
/**
 * The assembly computes an estimated band again on every run, from the title, the
 * category, the canton and the workload, which the fingerprint covers. Alone it
 * moves only when the estimator does, for almost every offer at once (#23171), and
 * the full deploy then reprints every page.
 */
const ESTIMATED_PAY_FIELDS = ["salaryMin", "salaryMax", "baseSalary"];
const NO_PAY_VOLATILE_FIELDS = new Set([...CONTENT_VOLATILE_FIELDS, ...ESTIMATED_PAY_FIELDS]);

// Rewritten by crawls too: they must not reset the attempts of a defective offer.
const HOLD_VOLATILE_FIELDS = new Set([
  ...CONTENT_VOLATILE_FIELDS,
  "crawlerMissAt",
  "crawlerMissStreak",
  "needsRetranslation",
  "retranslationAttempts",
]);

/**
 * A published deadline this close is refreshed by the fast lane too, last in the
 * queue: about three times the longest gap between two successful full deploys
 * measured from 2026-12-14 to 2026-12-23 (2.4 days).
 */
export const DEADLINE_REFRESH_WINDOW_MS = 7 * 86_400_000;
/**
 * Derived deadlines are "last crawl + window" and the window shrinks by whole
 * days, so between two crawls they can step back by a few hours (2,899 of 8,371
 * measured, never more than a day). Only a larger step back is a real one.
 */
const DEADLINE_JITTER_MS = 86_400_000;
/** Live pages of this many offers are read per run, before spending a publish. */
const MAX_DEADLINE_CHECKS_PER_RUN = 50;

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

/** Key of an offer in the durable state. */
export function fastPublishJobId(job) {
  return String(job?.stableId || job?.id || job?.slug || "").trim();
}

function jobFingerprint(job, volatile) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJobValue(job, volatile)))
    .digest("hex");
}

export function fastPublishJobFingerprint(job) {
  return jobFingerprint(job, VOLATILE_FIELDS);
}

/** Same fingerprint without the fields that change no page of the fast lane. */
export function fastPublishContentFingerprint(job) {
  return jobFingerprint(job, CONTENT_VOLATILE_FIELDS);
}

/**
 * The content fingerprints an entry stores. `contentHashNoPay` leaves out the pay of
 * an `estimated` offer; an offer with the figure of the employer has none. It is a
 * field of its own because `contentHash` is also read by runs of the previous code
 * (already queued, or after a rollback), which would queue any other definition.
 */
function contentHashes(job) {
  return {
    contentHash: fastPublishContentFingerprint(job),
    ...(job?.salarySource === "estimated"
      ? { contentHashNoPay: jobFingerprint(job, NO_PAY_VOLATILE_FIELDS) }
      : {}),
  };
}

function sameContentHashes(left, right) {
  return left.contentHash === right.contentHash && left.contentHashNoPay === right.contentHashNoPay;
}

/** Identity of the content that failed, for the holds of defective offers. */
export function offerHoldFingerprint(job) {
  return jobFingerprint(job, HOLD_VOLATILE_FIELDS);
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

/** Instant of a stored deadline; a date-only value closes at the end of its day. */
function deadlineMs(value) {
  const raw = String(value ?? "").trim();
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/u.test(raw) ? `${raw}T23:59:59.999Z` : raw);
  return Number.isFinite(time) ? time : null;
}

/**
 * Same content: is the published deadline worth a new publish? Yes when it is
 * close and the offer now has a later one, or when the offer now closes at least
 * a day earlier than its page says.
 */
function deadlineRefreshDue(publishedDeadline, currentDeadline, now) {
  const published = deadlineMs(publishedDeadline);
  const current = deadlineMs(currentDeadline);
  if (published === null || current === null) return false;
  if (published - current > DEADLINE_JITTER_MS) return true;
  return current > published && published - now <= DEADLINE_REFRESH_WINDOW_MS;
}

/**
 * Was `published` written for the content of this offer? Entries of the previous
 * versions are recognised by the definition they were written with, so an offer
 * already published is not queued again: the first `contentHash`, or the full
 * fingerprint when there is no `contentHash`.
 */
function isPublishedContent(published, { job, hash, contentHash, contentHashNoPay }) {
  if (!published?.contentHash) return publishedHash(published) === hash;
  return (
    published.contentHash === contentHash ||
    (contentHashNoPay !== undefined && published.contentHashNoPay === contentHashNoPay) ||
    published.contentHash === jobFingerprint(job, FIRST_CONTENT_VOLATILE_FIELDS)
  );
}

/** `published` with the current content fingerprints; the published deadline is kept. */
function withContentHashes(published, { job, contentHash, contentHashNoPay }) {
  const { contentHashNoPay: _previous, ...entry } = published;
  return {
    ...entry,
    contentHash,
    ...(contentHashNoPay ? { contentHashNoPay } : {}),
    validThrough: published.contentHash
      ? published.validThrough
      : String(job?.validThrough ?? ""),
  };
}

/** The queue entry an active offer needs, or null when its published state is current. */
function queueEntryFor({ record, published, previous, currentPaths, cutoff, now }) {
  const previousHash = publishedHash(published);
  // Keep the latest full-build ownership set pending until its sitemap
  // and published-route state have been reconciled.
  const ownershipChangePending =
    currentPaths !== undefined && previous?.ownershipChangePending === true;
  const pathsChanged =
    currentPaths !== undefined && !samePaths(currentPaths, publishedPaths(published));
  const deadlineRefresh =
    !pathsChanged && !ownershipChangePending && isPublishedContent(published, record);
  if (
    deadlineRefresh &&
    (publishedPaths(published).length === 0 ||
      !deadlineRefreshDue(published.validThrough, record.validThrough, now))
  )
    return null;
  if (previousHash === "" && record.observedAtMs < cutoff) return null;
  const entry = {
    id: record.id,
    hash: record.hash,
    contentHash: record.contentHash,
    ...(record.contentHashNoPay ? { contentHashNoPay: record.contentHashNoPay } : {}),
    validThrough: record.validThrough,
    observedAtMs: record.observedAtMs,
  };
  if (deadlineRefresh) entry.deadlineRefresh = true;
  if (pathsChanged || ownershipChangePending) {
    entry.paths = currentPaths;
    entry.ownershipChangePending = true;
  }
  return entry;
}

/**
 * The adoption pass marks an entry whose live page differed (jobs-fast-adopt.mjs).
 * The mark holds for that content only; runs of the previous code ignore it.
 */
function keepAdoptionMiss(entry, previous) {
  if (previous?.adoptMissHash !== entry.hash) return entry;
  return { ...entry, adoptMissHash: previous.adoptMissHash, adoptMissAtMs: previous.adoptMissAtMs };
}

function sameQueueEntry(left, right) {
  return (
    left !== undefined &&
    ["hash", "contentHash", "contentHashNoPay", "validThrough", "observedAtMs", "deadlineRefresh", "ownershipChangePending"]
      .every((key) => left[key] === right[key]) &&
    (!right.ownershipChangePending || samePaths(left.paths, right.paths))
  );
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
    const id = fastPublishJobId(job);
    if (!id) continue;
    if (currentById.has(id))
      throw new Error(
        `[jobs-fast-state] duplicate stable job ID in active corpus: ${id}`,
      );
    const hash = fastPublishJobFingerprint(job);
    const row = {
      id,
      job,
      hash,
      ...contentHashes(job),
      validThrough: String(job?.validThrough ?? ""),
      observedAtMs: listingDateMs(job) ?? now,
      crawlAtMs: crawlTimestampMs(job),
    };
    currentById.set(id, row);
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
        const entry = queueEntryFor({
          record,
          published: published[key],
          previous: queued[key],
          currentPaths: canonicalPathsById.get(record.id),
          cutoff,
          now,
        });
        if (entry) {
          if (!sameQueueEntry(queued[key], entry)) {
            queued[key] = keepAdoptionMiss(entry, queued[key]);
            changed = true;
          }
          continue;
        }
        if (queued[key]) {
          delete queued[key];
          changed = true;
        }
        if (!write) continue;
        if (publishedHash(published[key]) === "") {
          const paths = canonicalPathsById.get(record.id);
          if (!paths)
            throw new Error(
              `[jobs-fast-state] pathsForJob is required to bootstrap pre-cutoff job ${record.id}`,
            );
          published[key] = {
            hash: record.hash,
            contentHash: record.contentHash,
            ...(record.contentHashNoPay ? { contentHashNoPay: record.contentHashNoPay } : {}),
            validThrough: record.validThrough,
            paths,
            publishedAtMs: now,
          };
          changed = true;
        } else if (
          typeof published[key] === "object" &&
          !sameContentHashes(published[key], record)
        ) {
          published[key] = withContentHashes(published[key], record);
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
        const entry = queueEntryFor({
          record,
          published: published[key],
          previous: queued[key],
          currentPaths: canonicalPathsById.get(record.id),
          cutoff,
          now,
        });
        if (entry) queued[key] = keepAdoptionMiss(entry, queued[key]);
        else delete queued[key];
      }
      resultRows = Object.values(queued);
    }
    for (const row of resultRows || []) {
      const currentJob = currentById.get(row.id);
      if (currentJob && row.hash === currentJob.hash) {
        pending.push({
          ...currentJob,
          ownershipChangePending: row.ownershipChangePending === true,
          deadlineRefresh: row.deadlineRefresh === true,
          previousPaths: publishedPaths(publishedRows[stateKey(row.id)]),
          ...(row.adoptMissHash
            ? { adoptMissHash: row.adoptMissHash, adoptMissAtMs: row.adoptMissAtMs }
            : {}),
          neverPublished: publishedHash(publishedRows[stateKey(row.id)]) === "",
        });
      }
    }
  }
  const distinct = new Map(pending.map((row) => [row.id, row]));
  // Never-published offers that sitemap-new-jobs would list go first, newest
  // first; everything else (priority 0) stays oldest first. The sitemap notion
  // (firstSeenAt) is used on purpose: observedAtMs can be moved forward by the
  // employer's declared date. Deadline refreshes (priority -1) come last.
  const priority = new Map(
    [...distinct.values()].map((row) => [
      row.id,
      row.neverPublished
        ? Date.parse(newJobFirstSeenIso(row.job, now) ?? "") || 0
        : row.deadlineRefresh ? -1 : 0,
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

/**
 * Mark only the exact fingerprints just published as the durable baseline.
 * `adoptedAtMs` is set for offers the lane did not publish itself but found
 * already served (jobs-fast-adopt.mjs).
 */
export async function markFastPublishJobsPublished(records, { db, adoptedAtMs } = {}) {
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
        const { contentHash, contentHashNoPay, validThrough = "" } = pending[row.key];
        published[row.key] = {
          hash: row.hash,
          ...(contentHash ? { contentHash, validThrough } : {}),
          ...(contentHashNoPay ? { contentHashNoPay } : {}),
          paths: row.paths,
          publishedAtMs: Date.now(),
          ...(adoptedAtMs ? { adoptedAtMs } : {}),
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

/** Rewrite the entries of `ids`: `update(published, pending, key, id)` returns true on change. */
async function updateBuckets(ids, update, { db } = {}) {
  const firestore = db || (await getFirestoreDb());
  const byBucket = Map.groupBy(ids, bucketIndex);
  for (const [index, bucketIds] of byBucket) {
    const ref = bucketDoc(firestore, index);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      const data = snapshot.data();
      const published = { ...(data.published || {}) };
      const pending = { ...(data.pending || {}) };
      const changed = bucketIds.filter((id) => update(published, pending, stateKey(id), id));
      if (changed.length > 0)
        transaction.set(ref, { ...data, published, pending, updatedAtMs: Date.now() });
    });
  }
}

/** Remember which queued contents were read live and not found, to read others next. */
export async function recordFastPublishAdoptionMisses(records, { db, now = Date.now() } = {}) {
  if (records.length === 0) return;
  const hashById = new Map(records.map(({ id, hash }) => [id, hash]));
  await updateBuckets([...hashById.keys()], (_published, pending, key, id) => {
    if (pending[key]?.hash !== hashById.get(id)) return false;
    pending[key] = { ...pending[key], adoptMissHash: hashById.get(id), adoptMissAtMs: now };
    return true;
  }, { db });
}

/**
 * The state knows only what the fast lane published, while the full deploy
 * reprints the deadlines several times a day. Before spending a publish on a
 * deadline refresh, read the live pages: when all of them already carry a good
 * deadline, record it and take the offer out of the queue. A page that cannot be
 * read, or has no deadline, leaves the offer queued. Returns the settled IDs.
 *
 * @param {Array<Record<string, any>>} candidates
 * @param {{
 *   readLiveDeadline: (path: string) => Promise<string | null | undefined>,
 *   write?: boolean,
 *   now?: number,
 *   db?: import('firebase-admin/firestore').Firestore,
 * }} options
 */
export async function settleRefreshedDeadlines(
  candidates,
  { readLiveDeadline, write = false, now = Date.now(), db },
) {
  const settled = new Map();
  const due = candidates
    .filter(({ deadlineRefresh }) => deadlineRefresh === true)
    .slice(0, MAX_DEADLINE_CHECKS_PER_RUN);
  for (let offset = 0; offset < due.length; offset += 5) {
    await Promise.all(due.slice(offset, offset + 5).map(async (candidate) => {
      let live;
      try {
        live = await Promise.all(candidate.previousPaths.map(readLiveDeadline));
      } catch (error) {
        console.warn(`[jobs-fast] live deadline not read id=${candidate.id}: ${error?.message || error}`);
        return;
      }
      const good = live.length > 0 && live.every((deadline) =>
        deadlineMs(deadline) !== null &&
        deadlineMs(deadline) > now &&
        !deadlineRefreshDue(deadline, candidate.validThrough, now));
      if (good)
        settled.set(candidate.id, live.reduce((a, b) => (deadlineMs(b) < deadlineMs(a) ? b : a)));
    }));
  }
  if (write && settled.size > 0)
    await updateBuckets([...settled.keys()], (published, pending, key, id) => {
      if (pending[key]?.deadlineRefresh !== true || !published[key]?.contentHash) return false;
      published[key] = { ...published[key], validThrough: settled.get(id) };
      delete pending[key];
      return true;
    }, { db });
  if (due.length > 0)
    console.log(`[jobs-fast] deadline refreshes checked=${due.length} already_live=${settled.size}`);
  return new Set(settled.keys());
}

/**
 * One-time migration of `published` entries to the content that the current lane
 * computes for the same offer. Discovery cannot do it: from a stored
 * hash alone it cannot tell which fields changed. Each version is an offer of a
 * past dataset in two forms:
 * - `published`: as the lane saw it then. The entry must have exactly this
 *   fingerprint, which proves that the version IS the published content;
 * - `prepared`: the same offer after the housekeeping step the lane now runs
 *   (cleanup-jobs.mjs), as the full deploy has always published it.
 * The next discovery then compares like with like and queues only real changes.
 * The first matching version wins: pass the newest dataset first.
 *
 * Skipped, so that discovery queues them if they differ:
 * - entries without a matching version;
 * - entries whose prepared paths are not the published ones: the new addresses are
 *   not proven to be online, so the lane has to publish them;
 * - entries published from `deployedBeforeMs` on, or without a publish time: no
 *   full deploy is known to have published their prepared form.
 *
 * @param {Iterable<{ id: string, published: { job: Record<string, any> }, prepared: { job: Record<string, any>, paths: string[] } }>} versions
 * @param {{ deployedBeforeMs: number, write?: boolean, db?: import('firebase-admin/firestore').Firestore }} options
 */
export async function backfillPublishedContent(versions, { deployedBeforeMs, write = false, db } = {}) {
  if (!Number.isFinite(deployedBeforeMs))
    throw new Error("[jobs-fast-state] deployedBeforeMs is required");
  const firestore = db || (await getFirestoreDb());
  const state = new Map();
  for (let index = 0; index < BUCKET_COUNT; index++) {
    const snapshot = await bucketDoc(firestore, index).get();
    for (const [key, entry] of Object.entries((snapshot.exists && snapshot.data().published) || {}))
      if (typeof entry === "object") state.set(key, entry);
  }
  const seen = new Set();
  const proofs = new Map();
  const counts = { published: state.size, proven: 0, pathsChanged: 0, withoutPublishTime: 0, afterDeploy: 0 };
  for (const { id, published, prepared } of versions) {
    const entry = state.get(stateKey(id));
    if (!entry || seen.has(id)) continue;
    const contentHash = fastPublishContentFingerprint(published.job);
    if (!isPublishedContent(entry, { job: published.job, hash: fastPublishJobFingerprint(published.job), contentHash }))
      continue;
    seen.add(id);
    counts.proven += 1;
    if (!samePaths(entry.paths, prepared.paths)) {
      counts.pathsChanged += 1;
      continue;
    }
    if (!Number.isFinite(entry.publishedAtMs)) {
      counts.withoutPublishTime += 1;
      continue;
    }
    if (entry.publishedAtMs >= deployedBeforeMs) {
      counts.afterDeploy += 1;
      continue;
    }
    const migrated = withContentHashes(entry, { job: published.job, ...contentHashes(prepared.job) });
    if (!sameContentHashes(entry, migrated)) proofs.set(id, { entry, migrated });
  }
  if (write)
    await updateBuckets([...proofs.keys()], (published, _pending, key, id) => {
      const { entry, migrated } = proofs.get(id);
      // Published again in the meantime: the newer entry wins.
      if (
        published[key]?.hash !== entry.hash ||
        published[key].contentHash !== entry.contentHash ||
        published[key].publishedAtMs !== entry.publishedAtMs
      )
        return false;
      published[key] = migrated;
      return true;
    }, { db: firestore });
  return { ...counts, migrated: proofs.size };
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
