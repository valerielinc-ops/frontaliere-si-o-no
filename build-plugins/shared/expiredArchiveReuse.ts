import fs from 'node:fs';
import path from 'node:path';

import { ARCHIVE_KIND, describeRetainedList, parseExpiredArchivePlan, RETAINED_LIST_VERSION, undeclaredLimit } from '../../scripts/lib/expired-archive-lane.mjs';
import { streamIncrementalManifest } from './incrementalManifest.mjs';
import {
  decodeLedgerPath,
  EXPIRED_LEDGER_LOCALES,
  EXPIRED_LEDGER_STATUS,
  ExpiredLedgerIndex,
  forEachLine,
  matchExpiredInputs,
  matchExpiredOwners,
  newExpiredLedgerTask,
  RECOMPUTE_REASONS,
  type CommonRow,
  type ExpiredLedgerInput,
  type ExpiredLedgerLocale,
  type ExpiredLedgerTask,
  type LegRow,
} from './expiredArchiveLedger';

/**
 * Archive pages a build leaves to the copy already published. A sweep task is
 * kept only when the ledger of the last complete build proves its result cannot
 * have changed (matchExpiredInputs, matchExpiredOwners), every page it owns here
 * was written by that build, is online in a section that build reached, was not
 * replaced since, and nothing else in this build reads it. Anything else is
 * rendered, as without the lane.
 */
export type KeptPage = { locale: ExpiredLedgerLocale; path: string; redirects: boolean };

export type ExpiredArchiveCandidate = { task: ExpiredLedgerTask; input: ExpiredLedgerInput };

export type ExpiredArchiveReuseOptions = {
  planFile: string;
  ledgerFile: string;
  ownedLocales: readonly ExpiredLedgerLocale[];
  builtAt: number;
  /** Manifest of the build before this one, which may still be publishing. */
  previousManifest: (locale: ExpiredLedgerLocale) => string;
  /** Pages the rest of the build needs in dist. */
  mustRender: (path: string, locale: ExpiredLedgerLocale) => boolean;
  /** Could a job at these addresses be indexable today? The ledger only says it was not. */
  hasDemand: (slug: string, paths: ReadonlyArray<readonly [ExpiredLedgerLocale, string]>) => boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
};

const KEEP_REASONS = [...RECOMPUTE_REASONS, 'listed', 'demand', 'term', 'unwritten', 'section', 'rewritten', 'needed'] as const;
type KeepReason = (typeof KEEP_REASONS)[number];

type ReusePlan = { run: string; scopes: string[]; rewritten: string[] };
type RetainedList = {
  file: string;
  fd: number;
  counts: { R: number; W: number; D: number };
  lines: string[];
  vanished: string[];
  replaced: Set<string>;
};

const trimmed = (value: string): string => value.replace(/^\/+|\/+$/g, '');
export const retainedFileOf = (pagePath: string): string => `${trimmed(pagePath)}/index.html`;

export const previousManifestFile = (rootDir: string, locale: string): string => path.join(rootDir, '.cache', 'incremental-manifest-prev', `${locale}.jsonl`);

/** Current slugs whose page jobOrphanBridgePlugin copies for a `matched` orphan: it must be in dist. */
export function matchedOrphanTargets(rootDir: string): Map<string, Set<string>> {
  const targets = new Map<string, Set<string>>();
  let orphans: Array<{ kind?: string; locale?: string; currentSlug?: string }> = [];
  try {
    orphans = JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'gsc-job-orphans.json'), 'utf8')).orphans ?? [];
  } catch { /* that plugin reports a missing or broken file, and copies nothing */ }
  for (const { kind, locale, currentSlug } of orphans) {
    if (kind !== 'matched' || !locale || !currentSlug) continue;
    if (!targets.has(locale)) targets.set(locale, new Set());
    targets.get(locale)!.add(currentSlug);
  }
  return targets;
}

/**
 * Pages the build before this one wrote, which the ledger does not describe any
 * more. Its publication may still be running, so the shards do not name them
 * yet. The archive pages of a complete build are left out: it wrote all of them,
 * and the ones it changed are recognised by its own ledger from the next build.
 */
async function pagesOfPreviousBuild(file: string): Promise<string[]> {
  const pages: string[] = [];
  const archive: string[] = [];
  const { footer } = await streamIncrementalManifest(file, (entry: { path: string; kind: string }) => {
    (entry.kind === ARCHIVE_KIND ? archive : pages).push(trimmed(entry.path));
  }, { validateUniquePaths: false });
  const { rendered, run } = (footer as { archive?: { rendered?: boolean; run?: string } }).archive ?? {};
  // Outside the lane: its publication unsigns the shards this plan relies on.
  if (!run) throw new Error('the build before this one did not use the archive lane');
  return rendered ? pages : pages.concat(archive);
}

/**
 * Archive pages of the previous build that `isGone` says this one replaced.
 * They closed after the ledger was written, so only that build's manifest
 * names them. Without it none is declared: the publisher tolerates a few.
 */
export async function reopenedArchivePages(
  rootDir: string,
  locales: readonly string[],
  isGone: (file: string, slug: string) => boolean,
): Promise<Map<string, Set<string>>> {
  const gone = new Map<string, Set<string>>();
  for (const locale of locales) {
    const file = previousManifestFile(rootDir, locale);
    const pages = new Set<string>();
    try {
      await streamIncrementalManifest(file, (entry: { path: string; kind: string }) => {
        if (entry.kind !== ARCHIVE_KIND) return;
        const page = retainedFileOf(entry.path);
        if (isGone(page, trimmed(entry.path).split('/').pop()!)) pages.add(page);
      }, { validateUniquePaths: false });
      gone.set(locale, pages);
    } catch (error) {
      console.warn(`::warning::[expired-archive] ${locale}: previous manifest unreadable, reopened jobs not declared: ${error instanceof Error ? error.message : error}`);
    }
  }
  return gone;
}

export class ExpiredArchiveReuse {
  readonly run: string;
  keptTasks = 0;
  keptPages = 0;
  private readonly previous: ExpiredLedgerIndex;
  private readonly keptRows: Uint8Array;
  /** Languages whose archive lost more postings than a night explains. */
  private readonly doubtful = new Set<string>();
  private readonly scopes: ReadonlySet<string>;
  private readonly rewritten: ReadonlySet<string>;
  private readonly rendered = Object.fromEntries(KEEP_REASONS.map((reason) => [reason, 0])) as Record<KeepReason, number>;

  /** Null, after saying why, when this language has to render every page. */
  static async open(options: ExpiredArchiveReuseOptions): Promise<ExpiredArchiveReuse | null> {
    try {
      const plan = parseExpiredArchivePlan(fs.readFileSync(options.planFile, 'utf8'));
      if (plan.mode !== 'reuse') return null;
      const { rewritten, ...rest } = plan as ReusePlan;
      let replaced = rewritten.map(trimmed);
      for (const locale of options.ownedLocales) replaced = replaced.concat(await pagesOfPreviousBuild(options.previousManifest(locale)));
      return new ExpiredArchiveReuse(options, { ...rest, rewritten: replaced });
    } catch (error) {
      (options.warn ?? console.warn)(`::warning::[expired-archive] ${options.ownedLocales.join('+')}: every page is rendered, the ledger cannot be used: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private constructor(private readonly options: ExpiredArchiveReuseOptions, plan: ReusePlan) {
    this.run = plan.run;
    this.scopes = new Set(plan.scopes);
    this.rewritten = new Set(plan.rewritten);
    this.previous = ExpiredLedgerIndex.load(options.ledgerFile, { locales: options.ownedLocales.join('+'), builtAt: options.builtAt });
    this.keptRows = new Uint8Array(this.previous.rows);
  }

  /** Ahead of the task's turn: null when its inputs already say it must be rendered. */
  prepare(input: ExpiredLedgerInput): ExpiredArchiveCandidate | null {
    const task = newExpiredLedgerTask(input);
    const reason = matchExpiredInputs(this.previous, task);
    if (reason) this.rendered[reason]++;
    return reason ? null : { task, input };
  }

  /** At the task's turn: the pages it holds, in every language, or null when it must be rendered. */
  keep({ task, input }: ExpiredArchiveCandidate): KeptPage[] | null {
    const pages: KeptPage[] = [];
    const reason = matchExpiredOwners(this.previous, task, input) ?? this.keepReason(task.row, input, pages);
    if (reason) {
      this.rendered[reason]++;
      return null;
    }
    this.keptRows[task.row] = 1;
    this.keptTasks++;
    this.keptPages += pages.filter(({ locale }) => this.options.ownedLocales.includes(locale)).length;
    return pages;
  }

  private keepReason(row: number, input: ExpiredLedgerInput, pages: KeptPage[]): KeepReason | null {
    // The checks after a publication read every listed page from the build's own files.
    if (this.previous.isListed(row)) return 'listed';
    if (this.previous.hasFilteredTerm(row)) return 'term';
    for (const [index, locale] of EXPIRED_LEDGER_LOCALES.entries()) {
      if (this.previous.statusOf(row, index) !== EXPIRED_LEDGER_STATUS.won) continue;
      const pagePath = this.previous.pathOf(row, index, input.slug, input.named)!;
      if (this.options.mustRender(pagePath, locale)) return 'needed';
      pages.push({ locale, path: pagePath, redirects: this.previous.redirects(row, index) });
      if (!this.options.ownedLocales.includes(locale)) continue;
      if (!this.previous.wasWritten(row, index)) return 'unwritten';
      const page = trimmed(pagePath);
      if (!this.scopes.has(page.slice(0, page.lastIndexOf('/')))) return 'section';
      if (this.rewritten.has(page)) return 'rewritten';
    }
    return this.options.hasDemand(input.slug, pages.map(({ locale, path: pagePath }) => [locale, pagePath] as const)) ? 'demand' : null;
  }

  /**
   * One list per language for the shard publisher (format in shard-retained.mjs):
   * every page of the ledger is R when kept, W when dist has it, else D, a page
   * this build decided not to have. A posting that is in neither the archive nor
   * the open jobs any more was decided by nobody: a handful is ordinary, but
   * past `undeclaredLimit` the rows are left out and the publisher stops.
   * `replaced`: archive pages newer than the ledger whose job is open again.
   */
  writeLists(dir: string, now: {
    isInDist: (file: string) => boolean;
    isOpenJob: (slug: string) => boolean;
    replaced?: ReadonlyMap<string, ReadonlySet<string>>;
  }): Map<string, ReturnType<typeof describeRetainedList>> {
    fs.mkdirSync(dir, { recursive: true });
    const lists = new Map(this.options.ownedLocales.map((locale): [ExpiredLedgerLocale, RetainedList] => {
      const file = path.join(dir, `${locale}.txt`);
      return [locale, {
        file,
        fd: fs.openSync(file, 'w'),
        counts: { R: 0, W: 0, D: 0 },
        lines: [JSON.stringify({ type: 'header', version: RETAINED_LIST_VERSION, locale })],
        vanished: [],
        replaced: new Set(now.replaced?.get(locale)),
      }];
    }));
    const flush = (list: RetainedList): void => {
      fs.writeFileSync(list.fd, list.lines.map((line) => `${line}\n`).join(''));
      list.lines = [];
    };
    const add = (list: RetainedList, state: 'R' | 'W' | 'D', file: string): void => {
      list.counts[state]++;
      list.lines.push(`${state}\t${file}`);
      if (list.lines.length >= 10_000) flush(list);
    };
    const owned = EXPIRED_LEDGER_LOCALES.map((locale, index) => ({ list: lists.get(locale)!, index })).filter(({ list }) => list);
    let row = -1;
    forEachLine(this.options.ledgerFile, (line) => {
      if (line.startsWith('{')) return;
      row++;
      const [[slug, , , , , , paths], [, , written]] = JSON.parse(line) as [CommonRow, LegRow];
      if (written === 0) return;
      const kept = this.keptRows[row] === 1;
      for (const { list, index } of owned) {
        if (((written >> index) & 1) === 0) continue;
        const stored = paths === 0 ? 0 : paths[index];
        if (stored === 0) throw new Error(`written page without a path: ${slug}`);
        const pagePath = decodeLedgerPath(stored, slug);
        const file = retainedFileOf(pagePath);
        const inDist = now.isInDist(file);
        list.replaced.delete(file);
        if (kept && inDist) throw new Error(`kept page also written by this build: ${file}`);
        if (kept) add(list, 'R', file);
        else if (inDist) add(list, 'W', file);
        else if (this.previous.wasAsked(row) || now.isOpenJob(slug) || now.isOpenJob(trimmed(pagePath).split('/').pop()!)) add(list, 'D', file);
        else list.vanished.push(file);
      }
    });
    if (row + 1 !== this.previous.rows) throw new Error(`ledger changed while in use: ${row + 1} rows, were ${this.previous.rows}`);
    const described = new Map<string, ReturnType<typeof describeRetainedList>>();
    for (const [locale, list] of lists) {
      const { counts, vanished, replaced } = list;
      const limit = undeclaredLimit(counts.R + counts.W + counts.D);
      if (vanished.length <= limit) for (const file of vanished) add(list, 'D', file);
      else {
        this.doubtful.add(locale);
        (this.options.warn ?? console.warn)(`::error::[expired-archive] ${locale}: ${vanished.length} published pages belong to postings this build does not know (at most ${limit}); left undeclared, their shards will not publish: ${vanished.slice(0, 20).join(' ')}`);
      }
      for (const file of replaced) if (!now.isInDist(file)) add(list, 'D', file);
      list.lines.push(JSON.stringify({ type: 'footer', rows: counts.R + counts.W + counts.D }));
      flush(list);
      fs.closeSync(list.fd);
      described.set(locale, describeRetainedList(list.file));
      this.log(`${locale}: list kept=${counts.R} written=${counts.W} dropped=${counts.D} (vanished=${vanished.length} reopened=${replaced.size})${vanished.length > 0 ? ` first vanished: ${vanished.slice(0, 20).join(' ')}` : ''}`);
    }
    return described;
  }

  /**
   * Of the archive pages written per section, those of the sections the plan
   * left out: no page is kept there (keepReason), so this build has them all
   * and the publisher may treat them as after a complete one. After writeLists.
   */
  renderedSections(locale: string, pages: Readonly<Record<string, number>>): Record<string, number> {
    if (this.doubtful.has(locale)) return {};
    return Object.fromEntries(Object.entries(pages).filter(([scope]) => !this.scopes.has(scope)));
  }

  report(): void {
    const matched = this.previous.matched;
    this.log(`ledger of run ${this.run}: rows=${this.previous.rows} matched=${matched} age_h=${((this.options.builtAt - this.previous.builtAt) / 3_600_000).toFixed(1)}`
      + ` kept_tasks=${this.keptTasks} kept_pages=${this.keptPages} rendered: ${KEEP_REASONS.map((reason) => `${reason}=${this.rendered[reason]}`).join(' ')}`);
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(`[expired-archive] ${line}`);
  }
}
