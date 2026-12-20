import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expiredJobSlugVariants } from './expiredSlugVariants';
import { archiveLocationMatchesSlug, expiredSlugRank, type ExpiredArchiveRecord } from './expiredArchiveOwner';
import { hasRecordedJobIdentity } from './jobArchiveEvidence';
import { identityUrlKey } from '../../scripts/lib/job-url-key.mjs';

type Entry = { offset: number; length: number; recency: number };

/** Disk-backed long tail: retain alias/recency metadata, not every description. */
export class ExpiredSliceOverflow<T> {
  private entries = new Map<string, Entry>();
  private dir?: string;
  private fd?: number;
  private end = 0;
  private cached?: { entry: Entry; job: T };
  private closed = false;

  constructor(private readonly tempRoot = os.tmpdir()) {}

  get size(): number { return this.entries.size; }
  /** Enumerate retained aliases without reading any spilled job record. */
  keys(): IterableIterator<string> { return this.entries.keys(); }
  has(slug: string): boolean { return this.entries.has(slug); }
  recency(slug: string): number | undefined { return this.entries.get(slug)?.recency; }
  delete(slug: string): void {
    const entry = this.entries.get(slug);
    if (entry && this.cached?.entry === entry) this.cached = undefined;
    this.entries.delete(slug);
  }

  /** A second consumer can refer to an existing disk record without loading it. */
  retain(slug: string, key: string): boolean {
    const entry = this.entries.get(slug);
    if (!entry) return false;
    if (!this.entries.has(key)) this.entries.set(key, entry);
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
    const entry = { offset: this.end, length: bytes.length, recency };
    let written = 0;
    while (written < bytes.length) {
      const count = fs.writeSync(this.fd, bytes, written, bytes.length - written, this.end + written);
      if (count === 0) throw new Error('Incomplete expired slice overflow write');
      written += count;
    }
    this.end += bytes.length;
    for (const slug of missing) this.entries.set(slug, entry);
  }

  get(slug: string): T | undefined {
    const entry = this.entries.get(slug);
    if (!entry) return undefined;
    if (this.cached?.entry === entry) return this.cached.job;
    if (this.fd === undefined) throw new Error('Expired slice overflow is unavailable');
    const bytes = Buffer.allocUnsafe(entry.length);
    let read = 0;
    while (read < bytes.length) {
      const count = fs.readSync(this.fd, bytes, read, bytes.length - read, entry.offset + read);
      if (count === 0) throw new Error('Incomplete expired slice overflow read');
      read += count;
    }
    const job = JSON.parse(bytes.toString('utf8')) as T;
    // One record only; aliases often render consecutively, but a full cache
    // would defeat the memory limit that required the spill in the first place.
    this.cached = { entry, job };
    return job;
  }

  close(): void {
    this.closed = true;
    this.entries.clear();
    this.cached = undefined;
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

type ArchiveRecord = ExpiredArchiveRecord & { id?: string; url?: string; sourceIdentity?: string };
type ArchiveClaim = { rank: number; identity: string; ambiguous: boolean; verified: boolean };

function archiveIdentity(job: ArchiveRecord): string {
  // A reused board URL or slug alone is not a stable posting identity.
  const url = job.sourceIdentity || identityUrlKey(job.url);
  const company = job.companyKey || job.company || '';
  const location = job.location || job.addressLocality || '';
  return job.id && company
    ? JSON.stringify([job.id, url, company, location])
    : JSON.stringify([url, company, location, job.title || job.titleByLocale || '']);
}

/** The current and historical spellings compete under one policy across RAM and disk. */
export class ExpiredArchiveOwnerIndex<T extends ArchiveRecord> {
  private claims = new Map<string, ArchiveClaim>();
  private identities = new WeakMap<T, string>();
  private redirectClaims = new Map<string, T | null>();

  constructor(
    private primary: Map<string, T>, private overflow: ExpiredSliceOverflow<T>,
    private readonly includes: (slug: string) => boolean,
  ) {}

  add(
    jobs: Iterable<T>, memoryLimit: number, recency: (job: T) => number, include = this.includes,
    observe?: (job: T, slug: string) => void,
  ): number {
    let retained = 0;
    for (const job of jobs) {
      let identity: string | undefined;
      const spill: string[] = [];
      for (const slug of expiredJobSlugVariants(job)) {
        if (!include(slug)) continue;
        observe?.(job, slug);
        const rank = expiredSlugRank(job, slug);
        const prior = this.claims.get(slug);
        if (prior && prior.rank > rank) continue;
        identity ??= this.identityOf(job);
        const verified = hasRecordedJobIdentity(job) && archiveLocationMatchesSlug(job, slug);
        let ambiguous = false;
        if (prior?.rank === rank) {
          if (prior.ambiguous || !verified) continue;
          if (prior.verified && prior.identity === identity) continue;
          ambiguous = prior.verified;
        }
        this.claims.set(slug, { rank, identity, ambiguous, verified: verified && !ambiguous });
        const inMemory = this.primary.delete(slug);
        const onDisk = this.overflow.has(slug);
        this.overflow.delete(slug);
        if (!verified || ambiguous) continue;
        if (inMemory || (!onDisk && retained < memoryLimit)) {
          this.primary.set(slug, job);
          if (!inMemory) retained++;
        } else {
          spill.push(slug);
        }
      }
      this.overflow.add(spill, job, recency(job));
    }
    return retained;
  }

  private identityOf(job: T): string {
    // The cross-locale pass runs after compaction removes title and employer
    // fields. Keep its ownership proof without keeping the row alive.
    let identity = this.identities.get(job);
    if (identity === undefined) {
      identity = archiveIdentity(job);
      this.identities.set(job, identity);
    }
    return identity;
  }

  matches(job: T, slug: string): boolean {
    const claim = this.claims.get(slug);
    return Boolean(claim?.verified && claim.identity === this.identityOf(job));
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
      if (claim.rank !== 2 || !this.includes(slug)) continue;
      stats.claims++;
      if (claim.ambiguous) stats.ambiguous++;
      else if (!claim.verified) stats.unverified++;
      else if (this.primary.has(slug) || this.overflow.has(slug)) stats.resolved++;
      else stats.payloadMissing++;
    }
    return stats;
  }
  clear(): void {
    this.claims.clear();
    this.redirectClaims.clear();
    this.identities = new WeakMap();
  }
}

/** References to verified paths still pending after the main expired sweep. */
export class HistoricalArchivePayloads<T extends ArchiveRecord> {
  private owners = new Map<string, string>();

  constructor(private readonly overflow: ExpiredSliceOverflow<T>) {}

  retain(slug: string, paths: string[], job: T, recency: number): void {
    if (paths.length === 0) return;
    const identity = archiveIdentity(job);
    const pending: string[] = [];
    for (const path of paths) {
      const key = `\0${path}`;
      const prior = this.owners.get(key);
      if (prior !== undefined && prior !== identity) {
        this.owners.set(key, '');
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
