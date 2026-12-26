import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expiredJobSlugVariants } from './expiredSlugVariants';
import {
  archiveLocationMatchesSlug,
  expiredSlugRank,
  hasExplicitExpiredRouteOwner,
  ownSlugNamesPosting,
  type ExpiredArchiveRecordWithIdentity,
  type ExpiredArchiveRecord,
} from './expiredArchiveOwner';
import { hasRecordedCanton } from './archivedRecordCanton';
import { resolveExpiredRouteForEmission, type ExpiredArchiveRouteLocale } from './expiredArchiveRoute';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import { identityUrlKey } from '../../scripts/lib/job-url-key.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';

/** `aliases`: how many keys still point at the record. */
type Entry = { offset: number; length: number; recency: number; aliases: number; digest?: string };

/** A record averages 16 KB, but one with a long history reaches megabytes. */
const READ_AHEAD_MAX_BYTES = 32 * 1024 * 1024;

/** Disk-backed long tail: retain alias/recency metadata, not every description. */
export class ExpiredSliceOverflow<T> {
  private entries = new Map<string, Entry>();
  private dir?: string;
  private fd?: number;
  private end = 0;
  // Parsed records, least recently read first; see keepParsed().
  private parsed = new Map<Entry, T>();
  private parsedBytes = 0;
  private parsedBudget = 0;
  private cacheMisses = 0;
  private diskReads = 0;
  private readMsTotal = 0;
  private parseMsTotal = 0;
  private bytesReadTotal = 0;
  private closed = false;
  // Bytes read by readAhead() and not yet asked for by get().
  private ahead = new Map<Entry, Buffer>();

  /** `digestOf`: also keep a digest of each record's JSON; see recordDigest(). */
  constructor(private readonly tempRoot = os.tmpdir(), private readonly digestOf?: (json: Buffer) => string) {}

  get size(): number { return this.entries.size; }
  get cacheMissCount(): number { return this.cacheMisses; }
  get diskReadCount(): number { return this.diskReads; }
  /** Time waiting for the disk, apart from decoding and parsing the record. */
  get readMs(): number { return this.readMsTotal; }
  get parseMs(): number { return this.parseMsTotal; }
  get bytesRead(): number { return this.bytesReadTotal; }
  /** JSON bytes of the parsed records held now; see keepParsed(). */
  get parsedCacheBytes(): number { return this.parsedBytes; }
  /** Enumerate retained aliases without reading any spilled job record. */
  keys(): IterableIterator<string> { return this.entries.keys(); }
  has(slug: string): boolean { return this.entries.has(slug); }
  recency(slug: string): number | undefined { return this.entries.get(slug)?.recency; }
  delete(slug: string): void {
    const entry = this.entries.get(slug);
    if (!entry) return;
    this.entries.delete(slug);
    entry.aliases--;
    if (entry.aliases === 0) this.ahead.delete(entry);
    if (entry.aliases === 0 || this.parsedBudget === 0) this.dropParsed(entry);
  }

  /**
   * Keep the last parsed records, up to `budgetBytes` of their JSON, until their
   * last alias is deleted. The expired sweep reads a record once per alias and
   * deletes the alias after each read, in an order that scatters the aliases of
   * one posting: with a single record, dropped at every delete, nothing was ever
   * reused, and a posting with thousands of aliases (whose history makes the
   * record itself large) was parsed thousands of times: 65 GB per build leg.
   *
   * With a budget, the aliases of one record get the SAME object: readers must
   * not change it. 0, the default, keeps only the last record and drops it when
   * one of its aliases is deleted: the owner index, which compares rows by
   * identity while it is built, relies on it. Every call starts from an empty
   * cache, so no row handed out before it is handed out again.
   */
  keepParsed(budgetBytes: number): void {
    this.ahead.clear();
    this.parsed.clear();
    this.parsedBytes = 0;
    this.parsedBudget = budgetBytes;
  }

  private dropParsed(entry: Entry): void {
    if (this.parsed.delete(entry)) this.parsedBytes -= entry.length;
  }

  private rememberParsed(entry: Entry, job: T): void {
    this.parsed.set(entry, job);
    this.parsedBytes += entry.length;
    // The record just read always stays, even alone above the budget.
    for (const oldest of this.parsed.keys()) {
      if (this.parsedBytes <= this.parsedBudget || oldest === entry) break;
      this.dropParsed(oldest);
    }
  }

  /**
   * Stable identity of the disk record behind `slug`, shared by all its
   * aliases. get() returns a fresh object on every cache miss, so a memo keyed
   * by the parsed object would never hit; this key does, without a read.
   */
  recordKey(slug: string): object | undefined { return this.entries.get(slug); }

  /** Digest of the record's JSON, taken when it was written: no disk read. */
  recordDigest(slug: string): string | undefined { return this.entries.get(slug)?.digest; }

  /** Token for the object a get() would return from the existing parse cache. */
  cachedReferenceFor(slug: string, referenceOf: (record: T) => number): number | undefined {
    const entry = this.entries.get(slug);
    const parsed = entry && this.parsed.get(entry);
    return parsed === undefined ? undefined : referenceOf(parsed);
  }

  /** A second consumer can refer to an existing disk record without loading it. */
  retain(slug: string, key: string): boolean {
    const entry = this.entries.get(slug);
    if (!entry) return false;
    if (!this.entries.has(key)) {
      this.entries.set(key, entry);
      entry.aliases++;
    }
    return true;
  }

  add(slugs: string[], job: T, recency: number): void {
    if (this.closed) throw new Error('Expired slice overflow is closed');
    const missing = [...new Set(slugs)].filter((slug) => !this.entries.has(slug));
    if (missing.length === 0) return;
    if (this.fd === undefined) {
      this.dir = fs.mkdtempSync(path.join(this.tempRoot, 'jobs-expired-overflow-'));
      this.fd = fs.openSync(path.join(this.dir, 'records.jsonl'), 'wx+', 0o600);
    }
    const bytes = Buffer.from(JSON.stringify(job) + '\n');
    const entry: Entry = { offset: this.end, length: bytes.length, recency, aliases: missing.length };
    if (this.digestOf) entry.digest = this.digestOf(bytes.subarray(0, -1));
    let written = 0;
    while (written < bytes.length) {
      const count = fs.writeSync(this.fd, bytes, written, bytes.length - written, this.end + written);
      if (count === 0) throw new Error('Incomplete expired slice overflow write');
      written += count;
    }
    this.end += bytes.length;
    for (const slug of missing) this.entries.set(slug, entry);
  }

  /**
   * Read together the records the next get() calls will ask for. Only a hint:
   * the bytes of the previous call are dropped, and a record missing here (never
   * announced, evicted, past `maxBytes` or not readable) is read by get() as
   * before.
   */
  async readAhead(slugs: readonly string[], maxBytes = READ_AHEAD_MAX_BYTES): Promise<void> {
    this.ahead.clear();
    const fd = this.fd;
    if (fd === undefined) return;
    const wanted = new Set<Entry>();
    let wantedBytes = 0;
    for (const slug of slugs) {
      const entry = this.entries.get(slug);
      if (!entry || this.parsed.has(entry) || wanted.has(entry)) continue;
      wantedBytes += entry.length;
      if (wantedBytes > maxBytes) break;
      wanted.add(entry);
    }
    if (wanted.size === 0) return;
    const startedAt = performance.now();
    await Promise.all([...wanted].map((entry) => new Promise<void>((resolve) => {
      const bytes = Buffer.allocUnsafe(entry.length);
      fs.read(fd, bytes, 0, entry.length, entry.offset, (error, count) => {
        this.diskReads++;
        if (!error && count === entry.length) {
          this.ahead.set(entry, bytes);
          this.bytesReadTotal += count;
        }
        resolve();
      });
    })));
    this.readMsTotal += performance.now() - startedAt;
  }

  get(slug: string): T | undefined {
    const entry = this.entries.get(slug);
    if (!entry) return undefined;
    const parsed = this.parsed.get(entry);
    if (parsed !== undefined) {
      // Most recently read last: the budget drops from the front.
      this.parsed.delete(entry);
      this.parsed.set(entry, parsed);
      return parsed;
    }
    if (this.fd === undefined) throw new Error('Expired slice overflow is unavailable');
    this.cacheMisses++;
    const readyBytes = this.ahead.get(entry);
    this.ahead.delete(entry);
    const bytes = readyBytes ?? Buffer.allocUnsafe(entry.length);
    let read = readyBytes ? bytes.length : 0;
    const readStartedAt = performance.now();
    while (read < bytes.length) {
      const count = fs.readSync(this.fd, bytes, read, bytes.length - read, entry.offset + read);
      this.diskReads++;
      if (count === 0) throw new Error('Incomplete expired slice overflow read');
      read += count;
    }
    const parseStartedAt = performance.now();
    const job = JSON.parse(bytes.toString('utf8')) as T;
    this.parseMsTotal += performance.now() - parseStartedAt;
    this.readMsTotal += parseStartedAt - readStartedAt;
    if (!readyBytes) this.bytesReadTotal += read;
    this.rememberParsed(entry, job);
    return job;
  }

  close(): void {
    this.closed = true;
    this.entries.clear();
    this.keepParsed(0);
    if (this.fd !== undefined) {
      fs.closeSync(this.fd);
      this.fd = undefined;
    }
    if (this.dir) {
      fs.rmSync(path.join(this.dir, 'records.jsonl'), { force: true });
      fs.rmdirSync(this.dir);
      this.dir = undefined;
    }
  }
}

type ArchiveRecord = ExpiredArchiveRecordWithIdentity;
type ArchiveClaim = {
  rank: number; identity: number; ambiguous: boolean; verified: boolean;
  /** A row with a recorded canton names this slug, whether or not it won it. */
  explicit: boolean;
};

/**
 * One claim per tracked archive slug (1.41 M in the 2026-12 archive), kept to
 * the end of the expired sweep. Each is a small integer inside the Map, the
 * number of its identity and 5 bits for the rest, instead of an object of its
 * own; `get` returns a copy, so a change must be written back with `set`.
 */
class ArchiveClaims {
  private packed = new Map<string, number>();

  get size(): number { return this.packed.size; }
  has(slug: string): boolean { return this.packed.has(slug); }
  keys(): IterableIterator<string> { return this.packed.keys(); }
  clear(): void { this.packed.clear(); }

  get(slug: string): ArchiveClaim | undefined {
    const value = this.packed.get(slug);
    return value === undefined ? undefined : ArchiveClaims.unpack(value);
  }

  set(slug: string, { rank, identity, ambiguous, verified, explicit }: ArchiveClaim): void {
    this.packed.set(slug, identity * 32 + rank * 8 + (ambiguous ? 4 : 0) + (verified ? 2 : 0) + (explicit ? 1 : 0));
  }

  * [Symbol.iterator](): Generator<[string, ArchiveClaim]> {
    for (const [slug, value] of this.packed) yield [slug, ArchiveClaims.unpack(value)];
  }

  private static unpack(value: number): ArchiveClaim {
    return {
      identity: Math.floor(value / 32),
      rank: (value & 24) >> 3,
      ambiguous: (value & 4) !== 0,
      verified: (value & 2) !== 0,
      explicit: (value & 1) !== 0,
    };
  }
}
type OverflowStore<T> = Pick<ExpiredSliceOverflow<T>, 'get' | 'has' | 'delete' | 'add' | 'retain'>;
export type CantonInference<T> = {
  /** A copy of a row without `canton` carrying the canton its place proves, or null. */
  infer: (job: T) => T | null;
  /** Does the site already serve the slug, in that locale, at `path` (or nowhere when undefined)? */
  isPublishedRoute: (locale: ExpiredArchiveRouteLocale, slug: string, path: string | undefined) => boolean;
  /**
   * Does the registry send this slug, in that locale, to an address ending in
   * another slug (its translation)? The sweep keeps that address, after checking
   * that the row owns it, and never builds one from the slug itself.
   */
  keepsOtherSlug?: (locale: ExpiredArchiveRouteLocale, slug: string) => boolean;
  /**
   * The row publishes `slug` at `path`, in another section than the registry's:
   * will the registry's address answer with one redirect to `path`?
   */
  redirectsTo?: (job: T, locale: ExpiredArchiveRouteLocale, slug: string, path: string, claims: readonly RouteClaim[]) => boolean;
  /** Of `slugs`, those that another registry key also uses as an address: its page would stay there. */
  contestedSlugs?: (slugs: ReadonlySet<string>) => ReadonlySet<string>;
};
const ROUTE_LOCALES: readonly ExpiredArchiveRouteLocale[] = ['it', 'en', 'de', 'fr'];
// Overflow keys of the inferred rows until adoptInferred() renames or drops them.
const INFERRED_KEY = '\u0001';
// The same, for the rows known only by their own slug, until adoptOwnSlugs().
const OWN_SLUG_KEY = '\u0002';
type RouteClaim = ReturnType<typeof jobDetailOwnershipRouteClaimsFor>[number];
const NO_ROUTE_CLAIMS: readonly RouteClaim[] = Object.freeze([]);
// The current row and, on a collision, the prior owner it is compared with.
const ROUTE_CLAIM_MEMO_SIZE = 2;
type OwnSlug = { identity: number; named: boolean; ambiguous: boolean; moves: boolean };
type PathScopedArchiveOwner<T> = {
  job: T;
  identity: number;
  reference: number;
  locale: string;
  slug: string;
  path: string;
  rank: number;
  ambiguous: boolean;
};

/**
 * Who a posting is, only ever compared for equality: the first 53 bits of a
 * SHA-1 of the fields that tell two postings apart. A tie decides who owns a
 * URL, so it must not happen by chance: among the 96 thousand identities of the
 * 2026-12 archive the odds are about 1 in 2 million.
 */
export function archiveIdentity(job: ArchiveRecord): number {
  // A reused board URL or slug alone is not a stable posting identity.
  const url = job.sourceIdentity || identityUrlKey(job.url);
  const company = job.companyKey || job.company || '';
  const location = job.location || job.addressLocality || '';
  const digest = createHash('sha1').update(job.id && company
    ? JSON.stringify([job.id, url, company, location])
    : JSON.stringify([url, company, location, job.title || job.titleByLocale || ''])).digest();
  return digest.readUInt32BE(0) * 2 ** 21 + (digest.readUInt32BE(4) >>> 11);
}

/** The current and historical spellings compete under one policy across RAM and disk. */
export class ExpiredArchiveOwnerIndex<T extends ArchiveRecord> {
  private claims = new ArchiveClaims();
  // A raw slug can name several different canonical URLs when its canton
  // differs. Keep the exceptional collision set keyed by the emitted route;
  // ordinary aliases retain the compact slug index above.
  private pathScopedSlugs = new Set<string>();
  private pathScopedOwners = new Map<string, PathScopedArchiveOwner<T>>();
  // Secondary index of pathScopedOwners: the routes each slug currently owns,
  // and every route's first-insertion rank (the Map's iteration order). The
  // per-slug lookups below used to scan every owner: with ~10% of archive slugs
  // path-scoped, that was quadratic in the archive size.
  private pathScopedPathsBySlug = new Map<string, Set<string>>();
  private pathScopedOrder = new Map<string, number>();
  private unresolvedPathClaims = new Map<string, Map<string, number>>();
  private identities = new WeakMap<T, number>();
  private references = new WeakMap<T, number>();
  private referenceSequence = { next: 0 };
  // archiveIdentity() -> a small number. Shared with `inferred`, whose claims
  // and owners move here in adoptInferred().
  private identityNumbers = new Map<number, number>();
  private identityKeys: number[] = [];
  // Small, optional plans for downstream route consumers. Values are supplied
  // only for selected owners and must not retain archive rows.
  private selectedMetadata = new Map<string, unknown>();
  private redirectClaims = new Map<string, T | null>();
  // jobDetailOwnershipRouteClaimsFor() derives every locale × alias route of a
  // record; add() needs the claims of one slug several times per variant. Group
  // them once per record. Only the last records are kept, and only for the
  // duration of add(), so no archive row stays reachable through the memo and a
  // record compacted after add() is never read from a stale entry (#22589 made
  // the per-crawler sweep take 1.5-2.5 h instead of 3 min, deploy 50827401263).
  private routeClaimMemo: Array<{ job: T; bySlug: Map<string, RouteClaim[]> }> = [];
  // Rows without a recorded canton, competing apart from the explicit ones with
  // the canton their place proves: see adoptInferred().
  private inferred?: ExpiredArchiveOwnerIndex<T>;
  // Slugs some inferred row would publish at a route the site does not serve.
  private readonly unpublishedInferred = new Set<string>();

  // Who carries a slug as its own without a confirmed place: see adoptOwnSlugs().
  private readonly ownSlugs = new Map<string, OwnSlug>();

  constructor(
    private primary: Map<string, T>, private overflow: OverflowStore<T>,
    private readonly includes: (slug: string) => boolean,
    private readonly inference?: CantonInference<T>,
  ) {
    if (!inference) return;
    this.inferred = new ExpiredArchiveOwnerIndex<T>(new Map(), {
      get: (slug) => overflow.get(INFERRED_KEY + slug),
      has: (slug) => overflow.has(INFERRED_KEY + slug),
      delete: (slug) => overflow.delete(INFERRED_KEY + slug),
      add: (slugs, job, recency) => overflow.add(slugs.map((slug) => INFERRED_KEY + slug), job, recency),
      retain: (slug, key) => overflow.retain(INFERRED_KEY + slug, INFERRED_KEY + key),
    }, includes);
    this.inferred.identityNumbers = this.identityNumbers;
    this.inferred.references = this.references;
    this.inferred.referenceSequence = this.referenceSequence;
  }

  add(
    jobs: Iterable<T>, memoryLimit: number, recency: (job: T) => number, include = this.includes,
    observe?: (job: T, slug: string, slugClaims: readonly RouteClaim[]) => void,
    metadataForSelectedOwner?: (job: T, slug: string) => unknown,
  ): number {
    try {
      return this.addRecords(jobs, memoryLimit, recency, include, observe, metadataForSelectedOwner);
    } finally {
      this.routeClaimMemo = [];
      if (this.inferred) this.inferred.routeClaimMemo = [];
    }
  }

  /**
   * Give a slug that no confirmed row holds to the one posting that carries it
   * as its own (ownSlugNamesPosting). Two postings that both carry it, or one
   * already confirmed for it, leave it as it is. A slug the site serves in
   * another section than the row's moves only when its old address redirects to
   * the new one: with an owner the sweep drops the page the registry names.
   * Call it once, after the last add() and before adoptInferred(): a recorded
   * canton outranks an inferred one.
   */
  adoptOwnSlugs(): { adopted: number; moved: number } {
    const free = (slug: string, own: OwnSlug): boolean => {
      const claim = this.claims.get(slug);
      return own.named && !own.ambiguous && Boolean(claim && !claim.verified && !claim.ambiguous) && !this.pathScopedSlugs.has(slug);
    };
    const moving = new Set<string>();
    for (const [slug, own] of this.ownSlugs) if (own.moves && free(slug, own)) moving.add(slug);
    const contested = moving.size > 0 ? this.inference?.contestedSlugs?.(moving) ?? moving : moving;
    let adopted = 0;
    let moved = 0;
    for (const [slug, own] of this.ownSlugs) {
      const claim = this.claims.get(slug);
      if (claim && free(slug, own) && !(own.moves && contested.has(slug)) && this.overflow.retain(OWN_SLUG_KEY + slug, slug)) {
        this.claims.set(slug, { ...claim, rank: 2, identity: own.identity, verified: true });
        this.transferSelectedMetadata(OWN_SLUG_KEY + slug, slug);
        adopted++;
        if (own.moves) moved++;
      } else this.selectedMetadata.delete(OWN_SLUG_KEY + slug);
      this.overflow.delete(OWN_SLUG_KEY + slug);
    }
    this.ownSlugs.clear();
    return { adopted, moved };
  }

  /** True when `job` is the first posting whose own slug this is: its payload is worth keeping. */
  private observeOwnSlug(job: T, slug: string, identity: number): boolean {
    const prior = this.ownSlugs.get(slug);
    if (prior && prior.identity !== identity) {
      prior.ambiguous = true;
      this.selectedMetadata.delete(OWN_SLUG_KEY + slug);
      return false;
    }
    if (prior?.named) return false;
    const claims = this.verifiedRouteClaims(job, slug);
    const fate = hasRecordedCanton(job) && hasRecordedJobIdentity(job) && claims.every((claim) => claim.resolved)
      && ownSlugNamesPosting(job, slug)
      ? this.publishedRoutesFate(job, slug, claims) : 'lost';
    this.ownSlugs.set(slug, { identity, named: fate !== 'lost', ambiguous: false, moves: fate === 'redirected' });
    return fate !== 'lost';
  }

  /**
   * Give the inferred rows the slugs the archive's explicit evidence leaves
   * without a page. Call it once, after the last add().
   *
   * An inferred canton is worth less than a recorded one: a slug that any row
   * with a `canton` names, or that already has a verified owner, stays exactly
   * as it is without inference, published or not. The inferred rows never took
   * part in that selection, so they cannot win, lose or blur a route in it.
   * They also only fill routes the site already serves: elsewhere the archive
   * page would replace the one at the registry's address with a new URL.
   */
  adoptInferred(): number {
    const inferred = this.inferred;
    if (!inferred) return 0;
    this.inferred = undefined;
    let adopted = 0;
    for (const [slug, claim] of inferred.claims) {
      const own = this.claims.get(slug);
      const wasAdopted = !own?.explicit && !own?.verified && !this.pathScopedSlugs.has(slug)
        && !this.unpublishedInferred.has(slug)
        && this.adoptInferredSlug(inferred, slug);
      if (wasAdopted) {
        this.claims.set(slug, claim);
        if (this.pathScopedSlugs.has(slug)) this.selectedMetadata.delete(slug);
        else this.transferSelectedMetadataFrom(inferred, slug, slug);
        adopted++;
      }
      this.overflow.delete(INFERRED_KEY + slug);
    }
    inferred.clear();
    this.unpublishedInferred.clear();
    return adopted;
  }

  private adoptInferredSlug(inferred: ExpiredArchiveOwnerIndex<T>, slug: string): boolean {
    if (inferred.pathScopedSlugs.has(slug)) {
      const owners = inferred.pathScopedPathsOf(slug).map((path) => [path, inferred.pathScopedOwners.get(path)] as const);
      if (owners.every(([, owner]) => !owner || owner.ambiguous)) return false;
      this.dropPayload(slug);
      this.pathScopedSlugs.add(slug);
      for (const [path, owner] of owners) {
        if (!owner || this.pathScopedOwners.has(path)) continue;
        // An exact route is emitted as it is: here the registry's address wins.
        if (this.inference?.keepsOtherSlug?.(owner.locale as ExpiredArchiveRouteLocale, slug)) continue;
        this.identities.set(owner.job, owner.identity);
        this.setPathScopedOwner(path, owner);
      }
      return true;
    }
    if (!inferred.claims.get(slug)?.verified) return false;
    this.dropPayload(slug);
    const job = inferred.primary.get(slug);
    if (!job) return this.overflow.retain(INFERRED_KEY + slug, slug);
    this.identities.set(job, inferred.identityOf(job));
    this.primary.set(slug, job);
    return true;
  }

  private dropPayload(slug: string): void {
    this.primary.delete(slug);
    this.overflow.delete(slug);
  }

  private addRecords(
    jobs: Iterable<T>, memoryLimit: number, recency: (job: T) => number, include: (slug: string) => boolean,
    observe?: (job: T, slug: string, slugClaims: readonly RouteClaim[]) => void,
    metadataForSelectedOwner?: (job: T, slug: string) => unknown,
  ): number {
    let retained = 0;
    for (const job of jobs) {
      const explicit = this.inferred !== undefined && hasRecordedCanton(job);
      let identity: number | undefined;
      const spill: string[] = [];
      const ownSpill: string[] = [];
      for (const slug of expiredJobSlugVariants(job)) {
        if (!include(slug)) continue;
        observe?.(job, slug, this.verifiedRouteClaims(job, slug));
        const rank = expiredSlugRank(job, slug);
        const prior = this.claims.get(slug);
        // Kept through every claims.set() below and on the paths that keep `prior`.
        const named = explicit || prior?.explicit === true;
        if (prior && prior.explicit !== named) {
          prior.explicit = named;
          this.claims.set(slug, prior);
        }
        identity ??= this.identityOf(job);
        const verified = hasRecordedJobIdentity(job) && this.locationVerified(job, slug);
        if (!verified) this.rememberUnresolvedPathClaims(job, slug, rank);
        if (this.inferred && !verified && rank === 2 && this.observeOwnSlug(job, slug, identity)) {
          const ownKey = OWN_SLUG_KEY + slug;
          ownSpill.push(ownKey);
          this.updateSelectedMetadata(ownKey, job, metadataForSelectedOwner, slug);
        }

        const ownVerifiedPathsByLocale = new Map<string, Set<string>>();
        for (const claim of this.verifiedRouteClaims(job, slug)) {
          if (!claim.resolved || !claim.path) continue;
          const paths = ownVerifiedPathsByLocale.get(claim.locale) || new Set<string>();
          paths.add(claim.path);
          ownVerifiedPathsByLocale.set(claim.locale, paths);
        }
        const hasDistinctPathsInLocale = [...ownVerifiedPathsByLocale.values()]
          .some((paths) => paths.size > 1);
        if (!this.pathScopedSlugs.has(slug) && hasDistinctPathsInLocale) {
          // A single archive record can explicitly preserve multiple emitted
          // canton routes for one locale/slug. Give every exact path its own
          // owner entry before rank-based slug selection can collapse them.
          // Transfer the selected prior owner first: if its exact path is
          // shared by a distinct posting, addPathScopedRecord marks that URL
          // ambiguous instead of silently awarding it to this later row.
          this.pathScopedSlugs.add(slug);
          if (prior?.verified) {
            const priorJob = this.primary.get(slug) ?? this.overflow.get(slug);
            if (priorJob) this.addPathScopedRecord(priorJob, slug, prior.identity, prior.rank);
          }
          this.addPathScopedRecord(job, slug, identity, rank);
          this.applyUnresolvedPathClaims(slug);
          this.primary.delete(slug);
          this.overflow.delete(slug);
          this.claims.set(slug, { rank, identity, ambiguous: true, verified: false, explicit: named });
          this.selectedMetadata.delete(slug);
          continue;
        }

        if (this.pathScopedSlugs.has(slug)) {
          this.addPathScopedOwner(job, slug, identity, rank, verified);
          this.claims.set(slug, { rank, identity, ambiguous: true, verified: false, explicit: named });
          this.selectedMetadata.delete(slug);
          continue;
        }

        // Rank chooses between claims for the same emitted URL. Resolve
        // distinct canonical paths first so an exact slug cannot suppress a
        // previous alias owned by another canton.
        if (prior?.verified && verified) {
          const priorJob = this.primary.get(slug) ?? this.overflow.get(slug);
          if (priorJob && this.haveDistinctVerifiedRoutes(priorJob, job, slug)) {
            this.pathScopedSlugs.add(slug);
            this.addPathScopedRecord(priorJob, slug, prior.identity, prior.rank);
            this.addPathScopedOwner(job, slug, identity, rank, verified);
            this.primary.delete(slug);
            this.overflow.delete(slug);
            this.claims.set(slug, { rank: Math.max(prior.rank, rank), identity, ambiguous: true, verified: false, explicit: named });
            this.selectedMetadata.delete(slug);
            continue;
          }
        }

        if (prior && prior.rank > rank) continue;

        let ambiguous = false;
        if (prior?.rank === rank) {
          if (prior.ambiguous || !verified) continue;
          if (prior.verified && prior.identity === identity) continue;
          ambiguous = prior.verified;
        }
        this.claims.set(slug, { rank, identity, ambiguous, verified: verified && !ambiguous, explicit: named });
        const inMemory = this.primary.delete(slug);
        const onDisk = this.overflow.has(slug);
        this.overflow.delete(slug);
        if (!verified || ambiguous) {
          this.selectedMetadata.delete(slug);
          continue;
        }
        if (inMemory || (!onDisk && retained < memoryLimit)) {
          this.primary.set(slug, job);
          if (!inMemory) retained++;
        } else {
          spill.push(slug);
        }
        this.updateSelectedMetadata(slug, job, metadataForSelectedOwner);
      }
      this.overflow.add([...spill, ...ownSpill], job, recency(job));
      if (this.inferred && !explicit) {
        // Rows that prove no canton compete too: a current slug of theirs still
        // makes another row's alias doubtful. Past the bounded assembled file
        // (no memory limit) the payloads go to disk, whatever the cap leaves.
        const copy = this.inference?.infer(job);
        const contested = (slug: string): boolean => include(slug) && !this.claims.get(slug)?.explicit;
        this.inferred.addRecords(
          [copy ?? job], memoryLimit === Infinity ? Infinity : 0, recency, contested, undefined, metadataForSelectedOwner,
        );
        if (copy) this.markUnpublishedInferred(this.inferred, copy, contested);
      }
    }
    return retained;
  }

  private markUnpublishedInferred(inferred: ExpiredArchiveOwnerIndex<T>, copy: T, contested: (slug: string) => boolean): void {
    for (const slug of expiredJobSlugVariants(copy)) {
      if (!contested(slug) || this.unpublishedInferred.has(slug)) continue;
      if (!this.keepsPublishedRoutes(copy, slug, inferred.verifiedRouteClaims(copy, slug))) this.unpublishedInferred.add(slug);
    }
  }

  /** Would the sweep write `job` under `slug` only at addresses the site already serves? */
  private keepsPublishedRoutes(job: T, slug: string, claims: readonly RouteClaim[]): boolean {
    return this.publishedRoutesFate(job, slug, claims) === 'kept';
  }

  /**
   * What happens to the addresses the site serves for `slug` once `job` owns it.
   * Every locale the sweep can emit counts, not only those the row claims.
   */
  private publishedRoutesFate(job: T, slug: string, claims: readonly RouteClaim[]): 'kept' | 'redirected' | 'lost' {
    let fate: 'kept' | 'redirected' = 'kept';
    for (const locale of ROUTE_LOCALES) {
      if (this.inference?.keepsOtherSlug?.(locale, slug)) continue;
      const route = resolveExpiredRouteForEmission(job, locale, slug, claims);
      const path = route.kind === 'resolved' ? route.path : undefined;
      if (this.inference?.isPublishedRoute(locale, slug, path)) continue;
      if (!path || !this.inference?.redirectsTo?.(job, locale, slug, path, claims)) return 'lost';
      fate = 'redirected';
    }
    return fate;
  }

  private identityOf(job: T): number {
    // The cross-locale pass runs after compaction removes title and employer
    // fields. Keep its ownership proof without keeping the row alive.
    let identity = this.identities.get(job);
    if (identity === undefined) {
      const key = archiveIdentity(job);
      identity = this.identityNumbers.get(key);
      if (identity === undefined) {
        identity = this.identityNumbers.size;
        this.identityNumbers.set(key, identity);
      }
      this.identities.set(job, identity);
    }
    return identity;
  }

  matches(job: T, slug: string): boolean {
    if (this.pathScopedSlugs.has(slug)) return false;
    const claim = this.claims.get(slug);
    return Boolean(claim?.verified && claim.identity === this.identityOf(job));
  }

  /** Compact archive identity used by selected-owner sidecars. */
  identityFor(job: T): number { return this.identityOf(job); }

  /** Exact row version, without retaining the row after its current owner pass. */
  referenceFor(job: T): number {
    let reference = this.references.get(job);
    if (reference === undefined) {
      reference = this.referenceSequence.next++;
      this.references.set(job, reference);
    }
    return reference;
  }

  matchesIdentity(identity: number, slug: string): boolean {
    if (this.pathScopedSlugs.has(slug)) return false;
    const claim = this.claims.get(slug);
    return Boolean(claim?.verified && claim.identity === identity);
  }

  matchesOwnerClaim(identity: number, rank: number, slug: string): boolean {
    if (this.pathScopedSlugs.has(slug)) return false;
    const claim = this.claims.get(slug);
    return Boolean(claim?.verified && claim.identity === identity && claim.rank === rank);
  }

  matchesRouteReference(reference: number, path: string): boolean {
    const route = path.replace(/^\/+|\/+$/g, '');
    const claim = this.pathScopedOwners.get(route);
    return Boolean(claim && !claim.ambiguous && claim.reference === reference);
  }

  /** Metadata for the selected owner only; callers must keep values compact. */
  selectedMetadataFor<V>(slug: string): V | undefined {
    return this.selectedMetadata.get(slug) as V | undefined;
  }

  selectedMetadataKeys(): IterableIterator<string> { return this.selectedMetadata.keys(); }
  get selectedMetadataCount(): number { return this.selectedMetadata.size; }
  clearSelectedMetadata(): void { this.selectedMetadata.clear(); }

  private updateSelectedMetadata(
    key: string, job: T | undefined,
    metadataForSelectedOwner?: (job: T, slug: string) => unknown,
    ownerSlug = key,
  ): void {
    if (!job || !metadataForSelectedOwner) {
      this.selectedMetadata.delete(key);
      return;
    }
    const metadata = metadataForSelectedOwner(job, ownerSlug);
    if (metadata === undefined) this.selectedMetadata.delete(key);
    else this.selectedMetadata.set(key, metadata);
  }

  private transferSelectedMetadata(from: string, to: string): void {
    this.transferSelectedMetadataFrom(this, from, to);
  }

  private transferSelectedMetadataFrom(source: ExpiredArchiveOwnerIndex<T>, from: string, to: string): void {
    const metadata = source.selectedMetadata.get(from);
    if (metadata === undefined) this.selectedMetadata.delete(to);
    else this.selectedMetadata.set(to, metadata);
    source.selectedMetadata.delete(from);
  }

  private verifiedRouteClaims(job: T, slug: string): readonly RouteClaim[] {
    return this.routeClaimsBySlug(job).get(slug) ?? NO_ROUTE_CLAIMS;
  }

  private routeClaimsBySlug(job: T): Map<string, RouteClaim[]> {
    for (const entry of this.routeClaimMemo) if (entry.job === job) return entry.bySlug;
    // Same claims, same per-slug order as filtering the full list each time.
    const bySlug = new Map<string, RouteClaim[]>();
    for (const claim of jobDetailOwnershipRouteClaimsFor(job, { expired: true })) {
      const claims = bySlug.get(claim.slug);
      if (claims) claims.push(claim);
      else bySlug.set(claim.slug, [claim]);
    }
    this.routeClaimMemo.unshift({ job, bySlug });
    if (this.routeClaimMemo.length > ROUTE_CLAIM_MEMO_SIZE) this.routeClaimMemo.length = ROUTE_CLAIM_MEMO_SIZE;
    return bySlug;
  }

  private setPathScopedOwner(routePath: string, owner: PathScopedArchiveOwner<T>): void {
    const prior = this.pathScopedOwners.get(routePath);
    if (prior && prior.slug !== owner.slug) this.pathScopedPathsBySlug.get(prior.slug)?.delete(routePath);
    // Map#set keeps an existing key in place: its rank is the first insertion.
    if (!this.pathScopedOrder.has(routePath)) this.pathScopedOrder.set(routePath, this.pathScopedOrder.size);
    this.pathScopedOwners.set(routePath, owner);
    let paths = this.pathScopedPathsBySlug.get(owner.slug);
    if (!paths) {
      paths = new Set<string>();
      this.pathScopedPathsBySlug.set(owner.slug, paths);
    }
    paths.add(routePath);
  }

  /** The routes `slug` owns, in pathScopedOwners iteration order. */
  private pathScopedPathsOf(slug: string): string[] {
    const paths = this.pathScopedPathsBySlug.get(slug);
    if (!paths || paths.size === 0) return [];
    return [...paths].sort((a, b) => (this.pathScopedOrder.get(a) ?? 0) - (this.pathScopedOrder.get(b) ?? 0));
  }

  private locationVerified(job: T, slug: string): boolean {
    const claims = this.verifiedRouteClaims(job, slug);
    if (claims.some((claim) => !claim.resolved)) return false;
    return archiveLocationMatchesSlug(job, slug)
      || (Array.isArray(job.routeOwners)
        && job.routeOwners.some((owner) => Boolean(owner?.locale)
          && hasExplicitExpiredRouteOwner(job, slug, owner.locale, claims)));
  }

  private haveDistinctVerifiedRoutes(left: T, right: T, slug: string): boolean {
    if (!hasRecordedJobIdentity(left) || !hasRecordedJobIdentity(right)) return false;
    const routesFor = (job: T): Map<string, string> => {
      const claims = this.verifiedRouteClaims(job, slug);
      if (claims.length === 0 || claims.some((claim) => !claim.resolved || !claim.path)) return new Map();
      return new Map(claims.map((claim) => [claim.routeKey, claim.locale]));
    };
    const leftRoutes = routesFor(left);
    const rightRoutes = routesFor(right);
    if (leftRoutes.size === 0 || rightRoutes.size === 0) return false;
    for (const route of leftRoutes.keys()) if (rightRoutes.has(route)) return false;
    // Last: reading a place costs far more than comparing the routes, and two
    // rows of one slug nearly always share a route.
    return this.locationVerified(left, slug) && this.locationVerified(right, slug);
  }

  private addPathScopedRecord(job: T, slug: string, identity: number, rank: number): void {
    let located: boolean | undefined;
    for (const claim of this.verifiedRouteClaims(job, slug)) {
      if (!claim.resolved || !claim.path) continue;
      located ??= this.locationVerified(job, slug);
      if (!located) continue;
      const routePath = String(claim.path).replace(/^\/+|\/+$/g, '');
      const prior = this.pathScopedOwners.get(routePath);
      if (prior) {
        if (prior.rank > rank) continue;
        if (prior.rank === rank) {
          if (prior.ambiguous) continue;
          if (prior.identity !== identity) {
            this.setPathScopedOwner(routePath, { ...prior, ambiguous: true });
          }
          continue;
        }
      }
      this.setPathScopedOwner(routePath, {
        job,
        identity,
        reference: this.referenceFor(job),
        locale: claim.locale,
        slug,
        path: routePath,
        rank,
        ambiguous: false,
      });
    }
  }

  private addPathScopedOwner(job: T, slug: string, identity: number, rank: number, verified: boolean): void {
    if (!verified) {
      this.applyUnresolvedPathClaims(slug);
      return;
    }
    this.addPathScopedRecord(job, slug, identity, rank);
    this.applyUnresolvedPathClaims(slug);
  }

  private rememberUnresolvedPathClaims(job: T, slug: string, rank: number): void {
    const unresolvedByLocale = this.unresolvedPathClaims.get(slug) ?? new Map<string, number>();
    for (const claim of this.verifiedRouteClaims(job, slug)) {
      if (!claim.resolved) unresolvedByLocale.set(claim.locale, Math.max(unresolvedByLocale.get(claim.locale) ?? -1, rank));
    }
    if (unresolvedByLocale.size > 0) this.unresolvedPathClaims.set(slug, unresolvedByLocale);
  }

  private applyUnresolvedPathClaims(slug: string): void {
    const unresolvedByLocale = this.unresolvedPathClaims.get(slug);
    if (!unresolvedByLocale) return;
    for (const path of this.pathScopedPathsBySlug.get(slug) ?? []) {
      const prior = this.pathScopedOwners.get(path);
      if (!prior) continue;
      const unresolvedRank = unresolvedByLocale.get(prior.locale);
      if (unresolvedRank !== undefined && unresolvedRank >= prior.rank && !prior.ambiguous) {
        this.setPathScopedOwner(path, { ...prior, ambiguous: true });
      }
    }
  }

  /** Exact canonical URL owners for a slug that collided across distinct routes. */
  pathScopedRoutes(slug: string): Array<{ locale: string; slug: string; path: string; job: T }> {
    if (!this.pathScopedSlugs.has(slug)) return [];
    const routes: Array<{ locale: string; slug: string; path: string; job: T }> = [];
    for (const path of this.pathScopedPathsOf(slug)) {
      const route = this.pathScopedOwners.get(path);
      if (route && !route.ambiguous) {
        routes.push({ locale: route.locale, slug: route.slug, path: route.path, job: route.job });
      }
    }
    return routes;
  }

  matchesRoute(job: T, path: string): boolean {
    const route = path.replace(/^\/+|\/+$/g, '');
    const claim = this.pathScopedOwners.get(route);
    return Boolean(claim && !claim.ambiguous && claim.job === job);
  }

  hasRouteClaim(path: string): boolean {
    const route = path.replace(/^\/+|\/+$/g, '');
    const claim = this.pathScopedOwners.get(route);
    return Boolean(claim);
  }

  /**
   * The posting that `path` belongs to, when another one could own it: by exact
   * address or, if the address ends in another slug, by that slug. A name that
   * is the same at every build, '' when nobody claims it.
   */
  addressOwner(path: string, slug: string): string {
    const route = path.replace(/^\/+|\/+$/g, '');
    const exact = this.pathScopedOwners.get(route);
    if (exact) return `${this.identityKey(exact.identity)}${exact.ambiguous ? '?' : ''}`;
    const leaf = route.slice(route.lastIndexOf('/') + 1);
    if (leaf === slug) return '';
    if (this.pathScopedSlugs.has(leaf)) return '*';
    const claim = this.claims.get(leaf);
    return claim ? `${this.identityKey(claim.identity)}${claim.verified ? '' : '?'}` : '';
  }

  /** The archiveIdentity() behind one of our small numbers. */
  private identityKey(identity: number): number {
    if (this.identityKeys.length !== this.identityNumbers.size) this.identityKeys = [...this.identityNumbers.keys()];
    return this.identityKeys[identity];
  }

  isPathScoped(job: T): boolean {
    const identity = this.identityOf(job);
    for (const route of this.pathScopedOwners.values()) {
      if (!route.ambiguous && route.identity === identity) return true;
    }
    return false;
  }

  observeRedirectClaim(job: T, slug: string): void {
    const prior = this.redirectClaims.get(slug);
    if (prior === undefined) this.redirectClaims.set(slug, job);
    else if (prior && this.identityOf(prior) !== this.identityOf(job)) this.redirectClaims.set(slug, null);
  }

  redirectClaim(slug: string): T | undefined {
    return this.redirectClaims.get(slug) ?? undefined;
  }

  keys(): IterableIterator<string> { return this.claims.keys(); }
  hasClaim(slug: string): boolean { return this.claims.has(slug); }
  /** Count every requested exact key, including those with no selected owner. */
  exactClaimStats() {
    const stats = { claims: 0, resolved: 0, payloadMissing: 0, ambiguous: 0, unverified: 0 };
    for (const [slug, claim] of this.claims) {
      if (this.pathScopedSlugs.has(slug)) continue;
      if (claim.rank !== 2 || !this.includes(slug)) continue;
      stats.claims++;
      if (claim.ambiguous) stats.ambiguous++;
      else if (!claim.verified) stats.unverified++;
      else if (this.primary.has(slug) || this.overflow.has(slug)) stats.resolved++;
      else stats.payloadMissing++;
    }
    for (const route of this.pathScopedOwners.values()) {
      if (route.rank !== 2 || !this.includes(route.slug)) continue;
      stats.claims++;
      if (route.ambiguous) stats.ambiguous++;
      else stats.resolved++;
    }
    return stats;
  }
  clear(): void {
    this.claims.clear();
    this.pathScopedSlugs.clear();
    this.pathScopedOwners.clear();
    this.pathScopedPathsBySlug.clear();
    this.pathScopedOrder.clear();
    this.routeClaimMemo = [];
    this.unresolvedPathClaims.clear();
    this.redirectClaims.clear();
    this.ownSlugs.clear();
    this.selectedMetadata.clear();
    this.identities = new WeakMap();
    this.references = new WeakMap();
    this.referenceSequence = { next: 0 };
    this.identityNumbers = new Map();
  }
}

/**
 * Expired route claims of the archive records read by one expired-page sweep,
 * grouped by slug and derived once per record.
 *
 * The sweep checks a record's routes several times per alias and per locale,
 * and every check used to re-derive the record's full locale × alias claims:
 * quadratic in the alias history (a 6,025-alias row costs 4.4 ms a
 * derivation), which took the expired sweep from under 2 h to the 6 h job
 * timeout. Aliases of one record are scattered through the sweep, which is
 * ordered by recency and then by slug, so a record's claims stay here from its
 * first task to its last (`expect` counts the tasks, `finish` closes one). A
 * budget on the retained claims bounds memory whatever the order: past it the
 * least recently used records are dropped and, if read again, re-derived. A
 * record whose claims alone exceed the budget is never retained: each read
 * derives it again (counted in `stats.oversized`).
 *
 * `key` is the in-memory row itself, or ExpiredSliceOverflow.recordKey() for a
 * disk record. A row must not change between its first and last task; the
 * sweep releases or compacts a row only after its last task.
 */
export class ExpiredSweepRouteClaims {
  private records = new Map<object, { bySlug: Map<string, RouteClaim[]>; claims: number }>();
  private pending = new Map<object, number>();
  private retainedClaims = 0;
  readonly stats = { derivations: 0, evictions: 0, oversized: 0, peakRetainedClaims: 0, peakRecords: 0 };

  constructor(
    private readonly claimBudget: number,
    private readonly derive: (job: object) => readonly RouteClaim[] = (job) => jobDetailOwnershipRouteClaimsFor(job, { expired: true }),
  ) {}

  /** Count one more sweep task that will read `key`. */
  expect(key: object): void { this.pending.set(key, (this.pending.get(key) ?? 0) + 1); }

  /** Every claim of `slug` in the record (empty when it has none), deriving the record's claims at most once. */
  claimsOf(key: object, job: object, slug: string): readonly RouteClaim[] {
    return this.bySlugOf(key, job).get(slug) ?? NO_ROUTE_CLAIMS;
  }

  bySlugOf(key: object, job: object): ReadonlyMap<string, readonly RouteClaim[]> {
    const cached = this.records.get(key);
    if (cached) {
      // Most recently used last: eviction drops from the front.
      this.records.delete(key);
      this.records.set(key, cached);
      return cached.bySlug;
    }
    this.stats.derivations++;
    // Same claims, same per-slug order as filtering the full list each time.
    const bySlug = new Map<string, RouteClaim[]>();
    let claims = 0;
    for (const claim of this.derive(job)) {
      const group = bySlug.get(claim.slug);
      if (group) group.push(claim);
      else bySlug.set(claim.slug, [claim]);
      claims++;
    }
    if (claims > this.claimBudget) {
      // Never retained: it returns before records.set, so retainedClaims and
      // peakRetainedClaims cannot exceed the budget by construction. The
      // caller still gets the claims; each later read derives them again.
      this.stats.oversized++;
      return bySlug;
    }
    this.records.set(key, { bySlug, claims });
    this.retainedClaims += claims;
    // The new record is last and fits the budget alone, so this stops before it.
    for (const [oldest, entry] of this.records) {
      if (this.retainedClaims <= this.claimBudget) break;
      this.records.delete(oldest);
      this.retainedClaims -= entry.claims;
      this.stats.evictions++;
    }
    this.stats.peakRetainedClaims = Math.max(this.stats.peakRetainedClaims, this.retainedClaims);
    this.stats.peakRecords = Math.max(this.stats.peakRecords, this.records.size);
    return bySlug;
  }

  /** Close one task of `key`; the record's claims are dropped after its last task. */
  finish(key: object): void {
    const remaining = (this.pending.get(key) ?? 1) - 1;
    if (remaining > 0) {
      this.pending.set(key, remaining);
      return;
    }
    this.pending.delete(key);
    this.forget(key);
  }

  /** Drop `key` now, e.g. when its row is compacted before the expected last task. */
  forget(key: object): void {
    const entry = this.records.get(key);
    if (!entry) return;
    this.records.delete(key);
    this.retainedClaims -= entry.claims;
  }

  get size(): number { return this.records.size; }
  /** Records still expecting a task: 0 after a complete sweep. */
  get pendingRecords(): number { return this.pending.size; }
  get budget(): number { return this.claimBudget; }

  clear(): void {
    this.records.clear();
    this.pending.clear();
    this.retainedClaims = 0;
  }
}

/** References to verified paths still pending after the main expired sweep. */
export class HistoricalArchivePayloads<T extends ArchiveRecord> {
  /** null: two postings claim the path, so nobody gets it. */
  private owners = new Map<string, number | null>();

  constructor(private readonly overflow: ExpiredSliceOverflow<T>) {}

  retain(slug: string, paths: string[], job: T, recency: number): void {
    if (paths.length === 0) return;
    const identity = archiveIdentity(job);
    const pending: string[] = [];
    for (const path of paths) {
      const key = `\0${path}`;
      const prior = this.owners.get(key);
      if (prior !== undefined && prior !== identity) {
        this.owners.set(key, null);
        this.overflow.delete(key);
      } else if (prior === undefined) {
        this.owners.set(key, identity);
        if (!this.overflow.retain(slug, key)) pending.push(key);
      }
    }
    this.overflow.add(pending, job, recency);
  }

  finishRetention(): void { this.owners.clear(); }

  take(path: string): T | undefined {
    const key = `\0${path}`;
    const job = this.overflow.get(key);
    this.overflow.delete(key);
    return job;
  }
}
