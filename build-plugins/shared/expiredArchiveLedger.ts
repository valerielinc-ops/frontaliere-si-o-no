import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ACTIVE_JOB_PAGE_LOCALES, type ActiveJobPageLocale } from './activeJobPageSelection';

/**
 * What the expired sweep decided for every archive route, in a compact file the
 * next build can read. Written with `EXPIRED_ARCHIVE_LEDGER=1`, by a sweep that
 * still computes and writes every page. With the file of an earlier build it
 * also answers, task by task, "could this result have been read instead of
 * computed?" and counts every answer that would have been wrong. The build that
 * acts on the answer is in expiredArchiveReuse.ts.
 *
 * One line per sweep task, `[common, leg]`. `common` is the same in the four
 * language legs of a build (the sweep claims every language's paths in every
 * leg), so its digest, printed at the end, proves it across the legs. `leg` is
 * what only this leg decides (sitemap, archive index) or did (pages written,
 * and what they took from outside their record: visits, open jobs they link).
 *
 * The text of the pages is NOT compared: every page also lists open jobs, which
 * change at each build, so its bytes would always differ. A page read from the
 * ledger keeps yesterday's list until the archive lane renders it again.
 */
export const EXPIRED_LEDGER_LOCALES = ACTIVE_JOB_PAGE_LOCALES;
export type ExpiredLedgerLocale = ActiveJobPageLocale;
export const EXPIRED_LEDGER_VERSION = 5;
/**
 * Share of this build's rows an earlier ledger must know before a comparison
 * counts. The only default: a bench leg may ask for more, never by editing it.
 */
export const EXPIRED_LEDGER_MIN_MATCH = 0.95;
/** Shorter than any row, to reject a row count the file cannot hold. */
const MIN_ROW_BYTES = 40;

/** Position of a locale in every per-language column. */
export function expiredLedgerIndex(locale: string): number {
  const index = (EXPIRED_LEDGER_LOCALES as readonly string[]).indexOf(locale);
  if (index === -1) throw new Error(`expired ledger: unknown locale ${locale}`);
  return index;
}

/** Outcome of one task in one language. */
export const EXPIRED_LEDGER_STATUS = {
  /** The task names no path here. */
  none: 0,
  offensive: 1,
  /** The Worker redirects the path: no page. */
  redirected: 2,
  /** An earlier page or task holds the path. */
  taken: 3,
  /** The task holds the path. */
  won: 4,
  /** A named path the record does not prove, or a retired one: no page. */
  refused: 5,
  /** An active job, or an occupied section, has the path: no page. */
  active: 6,
} as const;

const FLAG_NOINDEX = 1;
const FLAG_HREFLANG = 2;
const FLAG_TITLED = 4;
/** An address with a word the filter knows, kept because the job title has it. */
const FLAG_TERM = 8;

export type LocalePaths = Partial<Record<ExpiredLedgerLocale, string>>;
export type CommonRow = [
  slug: string, scope: string, record: string, routes: string, orphan: string,
  status: string, paths: 0 | Array<0 | string>, flags: number, expiredAt: string,
  redirects: 0 | Array<0 | string>,
];
/**
 * Bits by language: in the sitemap, in the archive index, page written to dist,
 * written with the extras of an address with visits. `links`: the job addresses
 * those pages list. Few lists serve all the pages: each is written out once, on
 * the first row that has it, and is its number (from 1) on the others; 0, none.
 */
export type LegRow = [sitemap: number, archive: number, written: number, traffic: number, links: number | string[]];

export function expiredLedgerDigest(value: string | Buffer): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 16);
}

/** Two words of a 64-bit digest written in hex; an empty one is all zeros. */
const wordsOf = (digest: string): [number, number] => [
  Number.parseInt(digest.slice(0, 8) || '0', 16), Number.parseInt(digest.slice(8, 16) || '0', 16),
];
const legBits = (sitemap: number, archive: number): number => sitemap | (archive << EXPIRED_LEDGER_LOCALES.length);
const packStatus = (status: string): number => Number.parseInt(status, 8);
const statusAt = (packed: number, index: number): number => (packed >> (3 * (EXPIRED_LEDGER_LOCALES.length - 1 - index))) & 7;

/**
 * A path as the file stores it: only the section (`^/en/find-jobs-bern/`) when
 * it ends with the slug, else in full. `=` in front when the task names it
 * itself: whoever holds the task needs no copy of it in memory.
 */
function encodePath(value: string, slug: string, named: string | undefined): string {
  const leaf = `${slug}/`;
  const stored = value.endsWith(`/${leaf}`) ? `^${value.slice(0, -leaf.length)}` : value;
  return value === named ? `=${stored}` : stored;
}

/** The path itself, from the row alone. */
export function decodeLedgerPath(stored: string, slug: string): string {
  const value = stored.startsWith('=') ? stored.slice(1) : stored;
  return value.startsWith('^') ? `${value.slice(1)}${slug}/` : value;
}

/** Bits of the languages with a redirect to the page's section. */
const redirectBits = (redirects: CommonRow[9]): number => (redirects === 0 ? 0
  : redirects.reduce<number>((bits, entry, index) => (entry === 0 ? bits : bits | (1 << index)), 0));

/** Rows of an earlier build, in about 86 bytes each. */
export class ExpiredLedgerIndex {
  readonly rows: number;
  /** Rows found more than once under one key. */
  duplicates = 0;
  /** Rows a task of this build asked for. */
  matched = 0;
  private readonly slots: Int32Array;
  private readonly keys: Uint32Array;
  private readonly inputs: Uint32Array;
  private readonly status: Uint16Array;
  /** Flags (low bits) and pages written for an address with visits (high bits). */
  private readonly flags: Uint8Array;
  private readonly leg: Uint8Array;
  /** Pages written (low bits) and redirects (high bits), by language. */
  private readonly pages: Uint8Array;
  private readonly results: Uint32Array;
  private readonly seen: Uint8Array;
  /** Per row and language: 0, or 1 + the index of the stored path in `pathTable`. */
  private readonly pathIds: Uint32Array;
  private readonly pathTable: string[] = [];
  private readonly pathTableIds = new Map<string, number>();
  private readonly linkIds: Uint32Array;
  private readonly linkLists: string[][] = [];
  private used = 0;

  /** Throws on anything but an intact file of this version, for these locales, not from the future. */
  static load(file: string, expected: { locales: string; builtAt: number; inputs?: string }): ExpiredLedgerIndex {
    const footer = readFooter(file);
    let index: ExpiredLedgerIndex | undefined;
    const digest = createHash('sha256');
    forEachLine(file, (line) => {
      if (line.startsWith('{"type":"footer"')) return;
      digest.update(line).update('\n');
      if (!index) {
        const header = JSON.parse(line);
        if (header?.type !== 'header') throw new Error('missing header');
        if (header.version !== EXPIRED_LEDGER_VERSION) throw new Error(`version ${header.version}, expected ${EXPIRED_LEDGER_VERSION}`);
        if (header.locales !== expected.locales) throw new Error(`written for ${header.locales}, expected ${expected.locales}`);
        if ((header.inputs ?? '') !== (expected.inputs ?? '')) throw new Error(`shared inputs ${header.inputs}, now ${expected.inputs}`);
        if (!Number.isFinite(header.builtAt) || header.builtAt > expected.builtAt) throw new Error(`invalid date ${header.builtAt}`);
        index = new ExpiredLedgerIndex(footer.rows, header.builtAt, footer.common);
      } else {
        const [common, leg] = JSON.parse(line) as [CommonRow, LegRow];
        index.add(common, leg);
      }
    });
    if (!index) throw new Error('missing header');
    if (index.used !== footer.rows) throw new Error(`${index.used} rows, footer says ${footer.rows}`);
    if (digest.digest('hex') !== footer.digest) throw new Error('digest mismatch');
    index.pathTableIds.clear();
    return index;
  }

  private constructor(rows: number, readonly builtAt: number, readonly common: string) {
    this.rows = rows;
    this.slots = new Int32Array(2 ** Math.ceil(Math.log2(Math.max(rows, 1) * 1.5 + 1))).fill(-1);
    this.keys = new Uint32Array(rows * 2);
    this.inputs = new Uint32Array(rows * 6);
    this.status = new Uint16Array(rows);
    this.flags = new Uint8Array(rows);
    this.leg = new Uint8Array(rows);
    this.pages = new Uint8Array(rows);
    this.results = new Uint32Array(rows * 6);
    this.seen = new Uint8Array(rows);
    this.pathIds = new Uint32Array(rows * 4);
    this.linkIds = new Uint32Array(rows);
  }

  private slotOf(high: number, low: number): number {
    const mask = this.slots.length - 1;
    let slot = low & mask;
    while (this.slots[slot] !== -1) {
      const row = this.slots[slot];
      if (this.keys[row * 2] === high && this.keys[row * 2 + 1] === low) return slot;
      slot = (slot + 1) & mask;
    }
    return slot;
  }

  private add(common: CommonRow, [sitemap, archive, written, traffic, links]: LegRow): void {
    const [slug, scope, record, routes, orphan, status, paths, flags, expiredAt, redirects] = common;
    const row = this.used;
    if (row >= this.rows) throw new Error('more rows than the footer says');
    const [high, low] = keyOf(slug, scope);
    const slot = this.slotOf(high, low);
    this.keys[row * 2] = high;
    this.keys[row * 2 + 1] = low;
    this.used++;
    // Two tasks under one key cannot be told apart: neither is ever reused.
    if (this.slots[slot] !== -1) {
      this.seen[this.slots[slot]] = 2;
      this.seen[row] = 2;
      this.duplicates++;
    } else {
      this.slots[slot] = row;
    }
    this.inputs.set([...wordsOf(record), ...wordsOf(routes), ...wordsOf(orphan)], row * 6);
    this.status[row] = packStatus(status);
    this.flags[row] = legBits(flags, traffic);
    this.linkIds[row] = typeof links === 'number' ? links : this.linkLists.push(links);
    if (this.linkIds[row] > this.linkLists.length) throw new Error(`unknown list of links ${links}`);
    this.leg[row] = legBits(sitemap, archive);
    this.pages[row] = legBits(written, redirectBits(redirects));
    this.results.set(resultWords(paths, expiredAt, redirects), row * 6);
    if (!Array.isArray(paths)) return;
    for (const [index, entry] of paths.entries()) {
      if (entry === 0 || entry.startsWith('=')) continue;
      let id = this.pathTableIds.get(entry);
      if (id === undefined) {
        id = this.pathTable.push(entry);
        this.pathTableIds.set(entry, id);
      }
      this.pathIds[row * 4 + index] = id;
    }
  }

  /** Row number, or why there is none. A row answers once: a second task with its key gets nothing. */
  take(slug: string, scope: string): number | 'new' | 'duplicate' {
    const [high, low] = keyOf(slug, scope);
    const row = this.slots[this.slotOf(high, low)];
    if (row === -1) return 'new';
    if (this.seen[row] !== 0) return 'duplicate';
    this.seen[row] = 1;
    this.matched++;
    return row;
  }

  changedInput(row: number, record: string, routes: string, orphan: string): 'record' | 'routes' | 'orphan' | null {
    const same = (offset: number, digest: string): boolean => {
      const [high, low] = wordsOf(digest);
      return this.inputs[row * 6 + offset] === high && this.inputs[row * 6 + offset + 1] === low;
    };
    if (!same(0, record)) return 'record';
    if (!same(2, routes)) return 'routes';
    return same(4, orphan) ? null : 'orphan';
  }

  /** Rendered from a record with a title; without one the page is a list of open jobs. */
  isTitled(row: number): boolean { return (this.flags[row] & FLAG_TITLED) !== 0; }
  hadTraffic(row: number, localeIndex: number): boolean { return ((this.flags[row] >> (EXPIRED_LEDGER_LOCALES.length + localeIndex)) & 1) !== 0; }
  /** Number of the list of job addresses its pages link; 0, none. */
  linkListOf(row: number): number { return this.linkIds[row]; }
  linksOf(list: number): readonly string[] { return list === 0 ? [] : this.linkLists[list - 1]; }
  isNoindex(row: number): boolean { return (this.flags[row] & FLAG_NOINDEX) !== 0; }
  hasFilteredTerm(row: number): boolean { return (this.flags[row] & FLAG_TERM) !== 0; }
  /** In this leg's sitemap or archive index? */
  isListed(row: number): boolean { return this.leg[row] !== 0; }
  wasWritten(row: number, localeIndex: number): boolean { return ((this.pages[row] >> localeIndex) & 1) !== 0; }
  redirects(row: number, localeIndex: number): boolean { return ((this.pages[row] >> (EXPIRED_LEDGER_LOCALES.length + localeIndex)) & 1) !== 0; }
  statusOf(row: number, localeIndex: number): number { return statusAt(this.status[row], localeIndex); }

  pathOf(row: number, localeIndex: number, slug: string, named: LocalePaths): string | undefined {
    const id = this.pathIds[row * 4 + localeIndex];
    if (id === 0) return named[EXPIRED_LEDGER_LOCALES[localeIndex]];
    return decodeLedgerPath(this.pathTable[id - 1], slug);
  }

  /** Categories in which `current` differs from the stored result. */
  differences(row: number, current: CommonRow, [sitemap, archive, written, traffic]: LegRow, links: readonly string[]): string[] {
    const [, , , , , status, paths, flags, expiredAt, redirects] = current;
    const out: string[] = [];
    const words = resultWords(paths, expiredAt, redirects);
    const moved = (offset: number): boolean => (
      this.results[row * 6 + offset] !== words[offset] || this.results[row * 6 + offset + 1] !== words[offset + 1]);
    const localeBits = (1 << EXPIRED_LEDGER_LOCALES.length) - 1;
    const flipped = this.flags[row] ^ flags;
    if (this.status[row] !== packStatus(status)) out.push('owner');
    if (moved(0)) out.push('path');
    if (flipped & FLAG_NOINDEX) out.push('noindex');
    if (flipped & FLAG_HREFLANG) out.push('hreflang');
    if (flipped & FLAG_TITLED) out.push('title');
    if (flipped & FLAG_TERM) out.push('term');
    if (moved(2)) out.push('expiredAt');
    if (moved(4)) out.push('redirect');
    if ((this.leg[row] & localeBits) !== sitemap) out.push('sitemap');
    if (this.leg[row] >> EXPIRED_LEDGER_LOCALES.length !== archive) out.push('archive');
    if ((this.pages[row] & localeBits) !== written) out.push('written');
    if (this.flags[row] >> EXPIRED_LEDGER_LOCALES.length !== traffic) out.push('traffic');
    const before = this.linksOf(this.linkIds[row]);
    if (before.length !== links.length || before.some((link, index) => link !== links[index])) out.push('links');
    return out;
  }

  /** Did a task of this build ask for the row? */
  wasAsked(row: number): boolean { return this.seen[row] !== 0; }

  /** Rows no task of this build asked for. */
  get unseen(): number {
    let count = 0;
    for (const state of this.seen) if (state === 0) count++;
    return count;
  }
}

function keyOf(slug: string, scope: string): [number, number] {
  const digest = createHash('sha1').update(slug).update('\0').update(scope).digest();
  return [digest.readUInt32LE(0), digest.readUInt32LE(4)];
}

function resultWords(paths: CommonRow[6], expiredAt: string, redirects: CommonRow[9]): number[] {
  return [JSON.stringify(paths), expiredAt, JSON.stringify(redirects)].flatMap((value) => wordsOf(expiredLedgerDigest(value)));
}

function readFooter(file: string): { rows: number; common: string; digest: string } {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, 4096));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const footer = JSON.parse(tail.toString('utf8').trimEnd().split('\n').pop() ?? '');
    if (footer?.type !== 'footer' || !Number.isSafeInteger(footer.rows) || footer.rows < 0) throw new Error('missing footer');
    if (footer.rows * MIN_ROW_BYTES > size) throw new Error(`${footer.rows} rows cannot fit in ${size} bytes`);
    return footer;
  } finally {
    fs.closeSync(fd);
  }
}

export function forEachLine(file: string, visit: (line: string) => void): void {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024);
    let rest: Buffer = Buffer.alloc(0);
    for (;;) {
      const count = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      const bytes = rest.length > 0 ? Buffer.concat([rest, chunk.subarray(0, count)]) : chunk.subarray(0, count);
      let start = 0;
      for (let end = bytes.indexOf(10, start); end !== -1; end = bytes.indexOf(10, start)) {
        if (end > start) visit(bytes.toString('utf8', start, end));
        start = end + 1;
      }
      rest = Buffer.from(bytes.subarray(start));
    }
    if (rest.length > 0) visit(rest.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

/** Why a result of the previous build could not be read. */
export const RECOMPUTE_REASONS = ['new', 'duplicate', 'record', 'routes', 'orphan', 'indexable', 'contested', 'freed'] as const;
export type RecomputeReason = (typeof RECOMPUTE_REASONS)[number];

export type ExpiredLedgerTask = {
  slug: string;
  scope: string;
  record: string;
  routes: string;
  orphan: string;
  named: LocalePaths;
  settled: boolean;
  status: number[];
  redirects: Array<0 | string>;
  sitemap: number;
  archive: number;
  written: number;
  traffic: number;
  links: string[];
  row: number;
  reusable: boolean;
  startedAt: number;
};

export type ExpiredLedgerOutcome = {
  paths: LocalePaths;
  noindex: boolean;
  hreflang: boolean;
  titled: boolean;
  /** One of its addresses has a word the filter knows. */
  term?: boolean;
  expiredAt: string;
};

export type ExpiredLedgerInput = {
  slug: string;
  pathScoped: boolean;
  /** The paths the registry, or the task itself, gives the slug. */
  named: LocalePaths;
  /** Who owns those paths; null when a restored address makes it depend on more. */
  owners: string | null;
  record: string;
  orphan: unknown;
  isActiveSlug: (locale: ExpiredLedgerLocale) => boolean;
  /** Does a page or an earlier task hold it right now? */
  isTaken: (path: string, locale: ExpiredLedgerLocale) => boolean;
};

export function newExpiredLedgerTask(input: ExpiredLedgerInput): ExpiredLedgerTask {
  const named = EXPIRED_LEDGER_LOCALES.map((locale) => input.named[locale] ?? '').join('\n');
  return {
    slug: input.slug,
    scope: input.pathScoped ? expiredLedgerDigest(named) : '',
    record: input.record,
    routes: expiredLedgerDigest(`${named}\n${input.owners ?? ''}`),
    orphan: input.orphan === undefined ? '' : expiredLedgerDigest(JSON.stringify(input.orphan)),
    named: input.named,
    settled: input.owners !== null,
    status: [0, 0, 0, 0],
    redirects: [0, 0, 0, 0],
    sitemap: 0,
    archive: 0,
    written: 0,
    traffic: 0,
    links: [],
    row: -1,
    reusable: false,
    startedAt: 0,
  };
}

/**
 * Why the earlier result cannot stand for the task, or null. Fills `task.row`.
 * This half only compares inputs, so it can run ahead of the sweep.
 */
export function matchExpiredInputs(previous: ExpiredLedgerIndex, task: ExpiredLedgerTask): RecomputeReason | null {
  const found = previous.take(task.slug, task.scope);
  if (typeof found !== 'number') return found;
  task.row = found;
  const changed = previous.changedInput(task.row, task.record, task.routes, task.orphan);
  if (changed) return changed;
  if (!task.settled) return 'routes';
  // Indexable pages feed the sitemap, the archive index and the title
  // registry: they stay computed at every build.
  return previous.isNoindex(task.row) ? null : 'indexable';
}

/** The other half: are the addresses free, or held, as they were? Only true at the task's turn. */
export function matchExpiredOwners(previous: ExpiredLedgerIndex, task: ExpiredLedgerTask, now: ExpiredLedgerInput): RecomputeReason | null {
  for (const [index, locale] of EXPIRED_LEDGER_LOCALES.entries()) {
    const status = previous.statusOf(task.row, index);
    if (status === EXPIRED_LEDGER_STATUS.none) continue;
    const active = now.isActiveSlug(locale);
    if (status === EXPIRED_LEDGER_STATUS.active) {
      if (!active) return 'freed';
      continue;
    }
    if (active) return 'contested';
    if (status !== EXPIRED_LEDGER_STATUS.won && status !== EXPIRED_LEDGER_STATUS.taken) continue;
    const held = previous.pathOf(task.row, index, task.slug, task.named);
    const taken = held !== undefined && now.isTaken(held, locale);
    if (status === EXPIRED_LEDGER_STATUS.won && (held === undefined || taken)) return 'contested';
    if (status === EXPIRED_LEDGER_STATUS.taken && !taken) return 'freed';
  }
  return null;
}

export type ExpiredLedgerOptions = {
  file: string;
  previousFile?: string;
  /** Share of the rows, 0 to 1, that `previousFile` must know. */
  minMatch?: number;
  ownedLocales: readonly ExpiredLedgerLocale[];
  builtAt: number;
  /** What every page reads besides its own record: another value, another ledger. */
  inputs?: string;
  log?: (line: string) => void;
  warn?: (line: string) => void;
};

export const expiredLedgerComparisonFile = (ledgerFile: string): string => ledgerFile.replace(/\.jsonl$/, '.comparison.json');
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Written beside the ledger when the build was given an earlier one. */
export type ExpiredLedgerComparison = {
  /** Only `compared` proves anything: `empty` found no result to check, `low-coverage` too few rows. */
  status: 'compared' | 'low-coverage' | 'empty' | 'rejected' | 'failed';
  reason?: string;
  previousRows: number;
  rows: number;
  matched: number;
  minMatch: number;
  /** Same decisions, in the same order, as the build that wrote the ledger. */
  sameCommon: boolean;
  checked: number;
  wrong: number;
  wrongByCategory: Record<string, number>;
  /** The text of the pages is outside this comparison, by design. */
  contentCompared: false;
};

export class ExpiredArchiveLedger {
  private readonly temp: string;
  private readonly fd: number;
  private readonly common = createHash('sha256');
  private readonly digest = createHash('sha256');
  private readonly locales: string;
  private readonly minMatch: number;
  private rejected = '';
  private failure = '';
  private buffer: string[] = [];
  private buffered = 0;
  private bytes = 0;
  private rows = 0;
  private readonly previous: ExpiredLedgerIndex | null = null;
  private readonly loadMs: number = 0;
  private readonly recomputed = Object.fromEntries(RECOMPUTE_REASONS.map((reason) => [reason, 0])) as Record<RecomputeReason, number>;
  private readonly linkLists = new Map<string, number>();
  private readonly wrong = new Map<string, { count: number; examples: string[] }>();
  private reusable = 0;
  private reusablePages = 0;
  private reusableMs = 0;
  private wrongTasks = 0;
  private ownPages = 0;
  private computeMs = 0;

  /** A shadow check never fails the build: without its file it says so and stays out. */
  static open(options: ExpiredLedgerOptions): ExpiredArchiveLedger | null {
    try {
      return new ExpiredArchiveLedger(options);
    } catch (error) {
      (options.warn ?? console.warn)(`::warning::[expired-ledger] not written: ${messageOf(error)}`);
      return null;
    }
  }

  private constructor(private readonly options: ExpiredLedgerOptions) {
    this.locales = options.ownedLocales.join('+');
    this.minMatch = options.minMatch ?? EXPIRED_LEDGER_MIN_MATCH;
    if (!(this.minMatch > 0 && this.minMatch <= 1)) throw new Error(`minimum match ${options.minMatch}, expected a share up to 1`);
    fs.mkdirSync(path.dirname(options.file), { recursive: true });
    this.temp = `${options.file}.${process.pid}.tmp`;
    if (options.previousFile) {
      const startedAt = performance.now();
      try {
        this.previous = ExpiredLedgerIndex.load(options.previousFile, { locales: this.locales, builtAt: options.builtAt, inputs: options.inputs });
      } catch (error) {
        // Without a readable ledger everything is computed, as with none.
        this.rejected = messageOf(error);
      }
      this.loadMs = performance.now() - startedAt;
    }
    this.fd = fs.openSync(this.temp, 'w');
    this.write(JSON.stringify({ type: 'header', version: EXPIRED_LEDGER_VERSION, locales: this.locales, builtAt: options.builtAt, inputs: options.inputs }));
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(`[expired-ledger] ${this.locales}: ${line}`);
  }

  private warn(line: string): void {
    (this.options.warn ?? console.warn)(`::warning::[expired-ledger] ${this.locales}: ${line}`);
  }

  private write(line: string): void {
    this.digest.update(line).update('\n');
    this.append(line);
  }

  private append(line: string): void {
    this.buffer.push(line);
    this.buffered += line.length;
    if (this.buffered >= 1024 * 1024) this.flush();
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    const bytes = Buffer.from(`${this.buffer.join('\n')}\n`);
    this.buffer = [];
    this.buffered = 0;
    if (this.failure) return;
    try {
      for (let written = 0; written < bytes.length;) {
        const count = fs.writeSync(this.fd, bytes, written);
        if (count === 0) throw new Error('the disk took no bytes');
        written += count;
      }
      this.bytes += bytes.length;
    } catch (error) {
      this.failure = messageOf(error);
    }
  }

  begin(input: ExpiredLedgerInput): ExpiredLedgerTask {
    const task = newExpiredLedgerTask(input);
    if (this.previous) {
      const reason = matchExpiredInputs(this.previous, task) ?? matchExpiredOwners(this.previous, task, input);
      if (reason) this.recomputed[reason]++;
      else task.reusable = true;
    }
    task.startedAt = performance.now();
    return task;
  }

  /** An error in the shadow check drops the ledger, never the build. */
  attempt<T>(step: () => T): T | undefined {
    try {
      return step();
    } catch (error) {
      this.failure ||= messageOf(error);
      return undefined;
    }
  }

  finish(task: ExpiredLedgerTask, outcome: ExpiredLedgerOutcome): void {
    const elapsed = performance.now() - task.startedAt;
    let anyPath = false;
    const paths = EXPIRED_LEDGER_LOCALES.map((locale): 0 | string => {
      const value = outcome.paths[locale];
      if (!value) return 0;
      anyPath = true;
      return encodePath(value, task.slug, task.named[locale]);
    });
    for (const [index, locale] of EXPIRED_LEDGER_LOCALES.entries()) {
      if (task.status[index] === EXPIRED_LEDGER_STATUS.none && task.named[locale]) task.status[index] = EXPIRED_LEDGER_STATUS.refused;
    }
    const common: CommonRow = [
      task.slug, task.scope, task.record, task.routes, task.orphan,
      task.status.join(''), anyPath ? paths : 0,
      (outcome.noindex ? FLAG_NOINDEX : 0) | (outcome.hreflang ? FLAG_HREFLANG : 0) | (outcome.titled ? FLAG_TITLED : 0)
        | (outcome.term ? FLAG_TERM : 0),
      outcome.expiredAt, task.redirects.some(Boolean) ? task.redirects : 0,
    ];
    const line = JSON.stringify(common);
    this.common.update(line);
    const leg: LegRow = [task.sitemap, task.archive, task.written, task.traffic, this.linkList(task.links)];
    this.write(`[${line},${JSON.stringify(leg)}]`);
    this.rows++;
    const ownPages = EXPIRED_LEDGER_LOCALES.filter((locale, index) => (
      task.status[index] === EXPIRED_LEDGER_STATUS.won && this.options.ownedLocales.includes(locale))).length;
    this.ownPages += ownPages;
    this.computeMs += elapsed;
    if (!task.reusable || !this.previous) return;
    this.reusable++;
    this.reusableMs += elapsed;
    this.reusablePages += ownPages;
    const differences = this.previous.differences(task.row, common, leg, task.links);
    if (differences.length > 0) this.wrongTasks++;
    for (const category of differences) {
      const entry = this.wrong.get(category) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) entry.examples.push(task.slug);
      this.wrong.set(category, entry);
    }
  }

  private linkList(links: string[]): number | string[] {
    if (links.length === 0) return 0;
    const key = links.join('\n');
    const known = this.linkLists.get(key);
    if (known === undefined) this.linkLists.set(key, this.linkLists.size + 1);
    return known ?? links;
  }

  /** Never throws: a ledger that could not be written is only reported. */
  close(): void {
    const common = this.common.digest('hex');
    this.append(JSON.stringify({ type: 'footer', rows: this.rows, common, digest: this.digest.digest('hex') }));
    this.flush();
    try {
      fs.closeSync(this.fd);
      if (this.failure) fs.rmSync(this.temp, { force: true });
      else fs.renameSync(this.temp, this.options.file);
    } catch (error) {
      this.failure ||= messageOf(error);
    }
    if (this.failure) this.warn(`not written: ${this.failure}`);
    else this.log(`rows=${this.rows} bytes=${this.bytes} own_pages=${this.ownPages} compute_s=${(this.computeMs / 1000).toFixed(1)} common=${common}`);
    if (this.options.previousFile) this.reportComparison(common);
  }

  private reportComparison(common: string): void {
    const { previous } = this;
    const matched = previous?.matched ?? 0;
    const status = this.rejected ? 'rejected' : this.failure ? 'failed' : this.reusable === 0 ? 'empty'
      : matched < this.rows * this.minMatch ? 'low-coverage' : 'compared';
    const sameCommon = previous?.common === common;
    const share = (count: number): string => `${(this.rows ? count * 100 / this.rows : 0).toFixed(2)}%`;
    const comparison: ExpiredLedgerComparison = {
      status,
      ...(this.rejected || this.failure ? { reason: this.rejected || this.failure } : {}),
      previousRows: previous?.rows ?? 0,
      rows: this.rows,
      matched,
      minMatch: this.minMatch,
      sameCommon,
      checked: this.reusable,
      wrong: this.wrongTasks,
      wrongByCategory: Object.fromEntries([...this.wrong].map(([category, { count }]) => [category, count])),
      contentCompared: false,
    };
    if (previous) {
      this.log(`previous rows=${previous.rows} matched=${matched} gone=${previous.unseen} duplicate-keys=${previous.duplicates}`
        + ` age_h=${((this.options.builtAt - previous.builtAt) / 3_600_000).toFixed(1)} load_ms=${Math.round(this.loadMs)}`);
      this.log(`reusable=${this.reusable} own_pages=${this.reusablePages} compute_s=${(this.reusableMs / 1000).toFixed(1)}`
        + ` recomputed: ${RECOMPUTE_REASONS.map((reason) => `${reason}=${this.recomputed[reason]}`).join(' ')}`);
    }
    const categories = [...this.wrong].sort((left, right) => right[1].count - left[1].count)
      .map(([category, { count, examples }]) => `${category}=${count} (${examples.join(', ')})`).join(' ');
    const outcome = `comparison=${status} matched=${share(matched)} (at least ${this.minMatch * 100}%) reusable=${share(this.reusable)}`
      + ` checked=${this.reusable} wrong=${this.wrongTasks} common=${sameCommon ? 'same' : 'different'} page-text=not-compared`
      + `${comparison.reason ? ` reason: ${comparison.reason}` : ''}${categories ? ` ${categories}` : ''}`;
    if (status === 'compared' && this.wrongTasks === 0) this.log(outcome);
    else this.warn(outcome);
    try {
      fs.writeFileSync(expiredLedgerComparisonFile(this.options.file), `${JSON.stringify(comparison)}\n`);
    } catch (error) {
      this.warn(`comparison file not written: ${messageOf(error)}`);
    }
  }
}
