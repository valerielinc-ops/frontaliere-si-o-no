import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * What the expired sweep decided for every archive route, in a compact file the
 * next build can read. Shadow only: the sweep still computes and writes every
 * page. With the file of an earlier build it also answers, task by task, "could
 * this result have been read instead of computed?" and counts every answer that
 * would have been wrong. Off unless `EXPIRED_ARCHIVE_LEDGER=1`.
 *
 * One line per sweep task, `[common, leg]`. `common` is the same in the four
 * language legs of a build (the sweep claims every language's paths in every
 * leg), so its digest, printed at the end, proves it across the legs. `leg` is
 * what only this leg decides (sitemap, archive index).
 */
export const EXPIRED_LEDGER_LOCALES = ['it', 'en', 'de', 'fr'] as const;
export type ExpiredLedgerLocale = (typeof EXPIRED_LEDGER_LOCALES)[number];
export const EXPIRED_LEDGER_VERSION = 1;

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

type LocalePaths = Partial<Record<ExpiredLedgerLocale, string>>;
type CommonRow = [
  slug: string, scope: string, record: string, routes: string, orphan: string,
  status: string, paths: 0 | Array<0 | 1 | string>, flags: number, expiredAt: string,
  redirects: 0 | Array<0 | string>,
];

export function expiredLedgerDigest(value: string | Buffer): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 16);
}

const digest32 = (value: string): number => createHash('sha1').update(value).digest().readUInt32LE(0);
const packStatus = (status: string): number => Number.parseInt(status, 8);
const statusAt = (packed: number, index: number): number => (packed >> (3 * (EXPIRED_LEDGER_LOCALES.length - 1 - index))) & 7;

/**
 * A path as the file stores it: 1 when the task names it itself, only the
 * section (`^/en/find-jobs-bern/`) when it ends with the slug, else in full.
 */
function encodePath(value: string, slug: string, named: string | undefined): 1 | string {
  if (value === named) return 1;
  const leaf = `${slug}/`;
  return value.endsWith(`/${leaf}`) ? `^${value.slice(0, -leaf.length)}` : value;
}

/** Rows of an earlier build, in about 60 bytes each. */
export class ExpiredLedgerIndex {
  readonly rows: number;
  readonly builtAt: number;
  private readonly slots: Int32Array;
  private readonly keys: Uint32Array;
  private readonly inputs: Uint32Array;
  private readonly status: Uint16Array;
  private readonly flags: Uint8Array;
  private readonly results: Uint32Array;
  private readonly seen: Uint8Array;
  /** Per row and language: 0, or 1 + the index of the stored path in `pathTable`. */
  private readonly pathIds: Uint32Array;
  private readonly pathTable: string[] = [];
  private readonly pathTableIds = new Map<string, number>();
  private used = 0;

  /** Throws on anything but a complete file of this version. */
  static load(file: string): ExpiredLedgerIndex {
    const footer = readFooter(file);
    const index = new ExpiredLedgerIndex(footer.rows, footer.builtAt);
    let headerSeen = false;
    forEachLine(file, (line) => {
      if (!headerSeen) {
        const header = JSON.parse(line);
        if (header?.type !== 'header' || header.version !== EXPIRED_LEDGER_VERSION) throw new Error('unsupported header');
        headerSeen = true;
      } else if (line.startsWith('[')) {
        index.add(JSON.parse(line)[0] as CommonRow);
      }
    });
    index.pathTableIds.clear();
    if (index.used !== footer.rows) throw new Error(`${index.used} rows, footer says ${footer.rows}`);
    return index;
  }

  private constructor(rows: number, builtAt: number) {
    this.rows = rows;
    this.builtAt = builtAt;
    this.slots = new Int32Array(2 ** Math.ceil(Math.log2(Math.max(rows, 1) * 1.5 + 1))).fill(-1);
    this.keys = new Uint32Array(rows * 2);
    this.inputs = new Uint32Array(rows * 4);
    this.status = new Uint16Array(rows);
    this.flags = new Uint8Array(rows);
    this.results = new Uint32Array(rows * 3);
    this.seen = new Uint8Array(rows);
    this.pathIds = new Uint32Array(rows * 4);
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

  private add(common: CommonRow): void {
    const [slug, scope, record, routes, orphan, status, paths, flags, expiredAt, redirects] = common;
    const row = this.used;
    if (row >= this.rows) throw new Error('more rows than the footer says');
    const [high, low] = keyOf(slug, scope);
    const slot = this.slotOf(high, low);
    this.keys[row * 2] = high;
    this.keys[row * 2 + 1] = low;
    this.used++;
    // Two tasks under one key cannot be told apart: neither is ever reused.
    if (this.slots[slot] !== -1) this.seen[this.slots[slot]] = 2;
    else this.slots[slot] = row;
    this.inputs.set(inputWords(record, routes, orphan), row * 4);
    this.status[row] = packStatus(status);
    this.flags[row] = flags;
    this.results.set([digest32(JSON.stringify(paths)), digest32(expiredAt), digest32(JSON.stringify(redirects))], row * 3);
    if (!Array.isArray(paths)) return;
    for (const [index, entry] of paths.entries()) {
      if (typeof entry !== 'string') continue;
      let id = this.pathTableIds.get(entry);
      if (id === undefined) {
        id = this.pathTable.push(entry);
        this.pathTableIds.set(entry, id);
      }
      this.pathIds[row * 4 + index] = id;
    }
  }

  /** Row number, or -1. A row answers once: the second reader gets nothing. */
  take(slug: string, scope: string): number {
    const [high, low] = keyOf(slug, scope);
    const row = this.slots[this.slotOf(high, low)];
    if (row === -1 || this.seen[row] !== 0) return -1;
    this.seen[row] = 1;
    return row;
  }

  changedInput(row: number, record: string, routes: string, orphan: string): 'record' | 'routes' | 'orphan' | null {
    const words = inputWords(record, routes, orphan);
    const at = row * 4;
    if (this.inputs[at] !== words[0] || this.inputs[at + 1] !== words[1]) return 'record';
    if (this.inputs[at + 2] !== words[2]) return 'routes';
    return this.inputs[at + 3] === words[3] ? null : 'orphan';
  }

  isNoindex(row: number): boolean { return (this.flags[row] & FLAG_NOINDEX) !== 0; }
  statusOf(row: number, localeIndex: number): number { return statusAt(this.status[row], localeIndex); }

  pathOf(row: number, localeIndex: number, slug: string, named: LocalePaths): string | undefined {
    const id = this.pathIds[row * 4 + localeIndex];
    if (id === 0) return named[EXPIRED_LEDGER_LOCALES[localeIndex]];
    const stored = this.pathTable[id - 1];
    return stored.startsWith('^') ? `${stored.slice(1)}${slug}/` : stored;
  }

  /** Categories in which `current` differs from the stored result. */
  differences(row: number, current: CommonRow): string[] {
    const [, , , , , status, paths, flags, expiredAt, redirects] = current;
    const out: string[] = [];
    const at = row * 3;
    const flipped = this.flags[row] ^ flags;
    if (this.status[row] !== packStatus(status)) out.push('owner');
    if (this.results[at] !== digest32(JSON.stringify(paths))) out.push('path');
    if (flipped & FLAG_NOINDEX) out.push('noindex');
    if (flipped & FLAG_HREFLANG) out.push('hreflang');
    if (flipped & FLAG_TITLED) out.push('title');
    if (this.results[at + 1] !== digest32(expiredAt)) out.push('expiredAt');
    if (this.results[at + 2] !== digest32(JSON.stringify(redirects))) out.push('redirect');
    return out;
  }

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

function inputWords(record: string, routes: string, orphan: string): [number, number, number, number] {
  return [
    Number.parseInt(record.slice(0, 8) || '0', 16), Number.parseInt(record.slice(8, 16) || '0', 16),
    Number.parseInt(routes.slice(0, 8) || '0', 16), Number.parseInt(orphan.slice(0, 8) || '0', 16),
  ];
}

function readFooter(file: string): { rows: number; builtAt: number } {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, 4096));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const footer = JSON.parse(tail.toString('utf8').trimEnd().split('\n').pop() ?? '');
    if (footer?.type !== 'footer' || !Number.isSafeInteger(footer.rows) || footer.rows < 0 || !Number.isFinite(footer.builtAt)) {
      throw new Error('missing footer');
    }
    return footer;
  } finally {
    fs.closeSync(fd);
  }
}

function forEachLine(file: string, visit: (line: string) => void): void {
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
const RECOMPUTE_REASONS = ['new', 'record', 'routes', 'orphan', 'indexable', 'contested', 'freed'] as const;
type RecomputeReason = (typeof RECOMPUTE_REASONS)[number];

export type ExpiredLedgerTask = {
  slug: string;
  scope: string;
  record: string;
  routes: string;
  orphan: string;
  named: LocalePaths;
  status: number[];
  redirects: Array<0 | string>;
  sitemap: number;
  archive: number;
  row: number;
  reusable: boolean;
  startedAt: number;
};

export type ExpiredLedgerOutcome = {
  paths: LocalePaths;
  noindex: boolean;
  hreflang: boolean;
  titled: boolean;
  expiredAt: string;
};

export class ExpiredArchiveLedger {
  private readonly temp: string;
  private readonly fd: number;
  private readonly common = createHash('sha256');
  private buffer: string[] = [];
  private buffered = 0;
  private bytes = 0;
  private rows = 0;
  private readonly previous: ExpiredLedgerIndex | null = null;
  private readonly loadMs: number = 0;
  private readonly recomputed = Object.fromEntries(RECOMPUTE_REASONS.map((reason) => [reason, 0])) as Record<RecomputeReason, number>;
  private readonly wrong = new Map<string, { count: number; examples: string[] }>();
  private reusable = 0;
  private reusablePages = 0;
  private reusableMs = 0;
  private wrongTasks = 0;
  private ownPages = 0;
  private computeMs = 0;

  constructor(private readonly options: {
    file: string;
    previousFile?: string;
    ownedLocales: readonly ExpiredLedgerLocale[];
    builtAt: number;
    log?: (line: string) => void;
  }) {
    fs.mkdirSync(path.dirname(options.file), { recursive: true });
    this.temp = `${options.file}.${process.pid}.tmp`;
    if (options.previousFile) {
      const startedAt = performance.now();
      try {
        this.previous = ExpiredLedgerIndex.load(options.previousFile);
      } catch (error) {
        // Without a readable ledger everything is computed, as with none.
        this.log(`previous ledger ignored: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.loadMs = performance.now() - startedAt;
    }
    this.fd = fs.openSync(this.temp, 'w');
    this.write(JSON.stringify({ type: 'header', version: EXPIRED_LEDGER_VERSION, builtAt: options.builtAt }));
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(`[expired-ledger] ${this.options.ownedLocales.join('+')}: ${line}`);
  }

  private write(line: string): void {
    this.buffer.push(line);
    this.buffered += line.length;
    if (this.buffered >= 1024 * 1024) this.flush();
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    const bytes = Buffer.from(`${this.buffer.join('\n')}\n`);
    let written = 0;
    while (written < bytes.length) written += fs.writeSync(this.fd, bytes, written);
    this.bytes += bytes.length;
    this.buffer = [];
    this.buffered = 0;
  }

  /**
   * `named`: the paths the registry, or the task itself, gives the slug.
   * `isTaken(path, locale)`: does a page or an earlier task hold it right now?
   */
  begin(input: {
    slug: string;
    pathScoped: boolean;
    named: LocalePaths;
    record: string;
    orphan: unknown;
    isActiveSlug: (locale: ExpiredLedgerLocale) => boolean;
    isTaken: (path: string, locale: ExpiredLedgerLocale) => boolean;
  }): ExpiredLedgerTask {
    const named = EXPIRED_LEDGER_LOCALES.map((locale) => input.named[locale] ?? '').join('\n');
    const task: ExpiredLedgerTask = {
      slug: input.slug,
      scope: input.pathScoped ? expiredLedgerDigest(named) : '',
      record: input.record,
      routes: expiredLedgerDigest(named).slice(0, 8),
      orphan: input.orphan === undefined ? '' : expiredLedgerDigest(JSON.stringify(input.orphan)).slice(0, 8),
      named: input.named,
      status: [0, 0, 0, 0],
      redirects: [0, 0, 0, 0],
      sitemap: 0,
      archive: 0,
      row: -1,
      reusable: false,
      startedAt: 0,
    };
    if (this.previous) {
      task.row = this.previous.take(task.slug, task.scope);
      const reason = this.recomputeReason(this.previous, task, input);
      if (reason) this.recomputed[reason]++;
      else task.reusable = true;
    }
    task.startedAt = performance.now();
    return task;
  }

  private recomputeReason(
    previous: ExpiredLedgerIndex,
    task: ExpiredLedgerTask,
    now: Pick<Parameters<ExpiredArchiveLedger['begin']>[0], 'isActiveSlug' | 'isTaken'>,
  ): RecomputeReason | null {
    if (task.row === -1) return 'new';
    const changed = previous.changedInput(task.row, task.record, task.routes, task.orphan);
    if (changed) return changed;
    // Indexable pages feed the sitemap, the archive index and the title
    // registry: they stay computed at every build.
    if (!previous.isNoindex(task.row)) return 'indexable';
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

  finish(task: ExpiredLedgerTask, outcome: ExpiredLedgerOutcome): void {
    const elapsed = performance.now() - task.startedAt;
    let anyPath = false;
    const paths = EXPIRED_LEDGER_LOCALES.map((locale): 0 | 1 | string => {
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
      (outcome.noindex ? FLAG_NOINDEX : 0) | (outcome.hreflang ? FLAG_HREFLANG : 0) | (outcome.titled ? FLAG_TITLED : 0),
      outcome.expiredAt, task.redirects.some(Boolean) ? task.redirects : 0,
    ];
    const line = JSON.stringify(common);
    this.common.update(line);
    this.write(`[${line},[${task.sitemap},${task.archive}]]`);
    this.rows++;
    const ownPages = EXPIRED_LEDGER_LOCALES.filter((locale, index) => (
      task.status[index] === EXPIRED_LEDGER_STATUS.won && this.options.ownedLocales.includes(locale))).length;
    this.ownPages += ownPages;
    this.computeMs += elapsed;
    if (!task.reusable || !this.previous) return;
    this.reusable++;
    this.reusableMs += elapsed;
    this.reusablePages += ownPages;
    const differences = this.previous.differences(task.row, common);
    if (differences.length > 0) this.wrongTasks++;
    for (const category of differences) {
      const entry = this.wrong.get(category) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) entry.examples.push(task.slug);
      this.wrong.set(category, entry);
    }
  }

  close(): void {
    this.write(JSON.stringify({ type: 'footer', rows: this.rows, builtAt: this.options.builtAt }));
    this.flush();
    fs.closeSync(this.fd);
    fs.renameSync(this.temp, this.options.file);
    this.log(`rows=${this.rows} bytes=${this.bytes} own_pages=${this.ownPages} compute_s=${(this.computeMs / 1000).toFixed(1)} common=${this.common.digest('hex')}`);
    const { previous } = this;
    if (!previous) return;
    this.log(`previous rows=${previous.rows} age_h=${((this.options.builtAt - previous.builtAt) / 3_600_000).toFixed(1)} load_ms=${Math.round(this.loadMs)} gone=${previous.unseen}`);
    this.log(`reusable=${this.reusable} own_pages=${this.reusablePages} compute_s=${(this.reusableMs / 1000).toFixed(1)}`
      + ` recomputed: ${RECOMPUTE_REASONS.map((reason) => `${reason}=${this.recomputed[reason]}`).join(' ')}`);
    this.log(`wrong among reusable=${this.wrongTasks}: ${[...this.wrong].sort((left, right) => right[1].count - left[1].count)
      .map(([category, { count, examples }]) => `${category}=${count} (${examples.join(', ')})`).join(' ') || 'none'}`);
  }
}
