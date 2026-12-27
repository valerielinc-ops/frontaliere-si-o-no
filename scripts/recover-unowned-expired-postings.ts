#!/usr/bin/env node
/**
 * One-shot recovery of the postings whose address the site still serves but
 * that no archived record proves, so their page cannot name them.
 *
 * The history backfill cannot do it: it reconciles a whole crawler slice and
 * refuses it for any conflict already in there (56 crawlers tried, 54 refused,
 * no row added). This script finds, in the git history, the row that carried
 * each address, then does one of two things:
 *   - the site no longer has the posting: it ADDS a row, carrying only the slugs
 *     that nobody owns today;
 *   - one row already is that same posting (same source URL or same id within
 *     the crawler, never a similar title): it APPENDS the slug to that row's
 *     `previousSlugsByLocale`, and changes nothing else in it.
 * It takes one thing away: an address it gives back leaves the old slugs of the
 * other archived rows (rows of another posting that never served it), so that
 * one row only names each address.
 * The build's own owner index proves that each address gets the posting's page
 * and that no other address of the site changes page.
 *
 * Stages, so that the history walk can be split over several machines:
 *   --stage=wanted  --out=DIR                     slugs without an owner
 *   --stage=history --out=DIR --wanted=FILE --shard=I/N
 *                                                 last row that carried each one
 *   --stage=plan    --out=DIR --wanted=FILE --found=DIR
 *                                                 candidates.jsonl, aliases.jsonl
 *   --stage=pick    --out=DIR [--max-mb=25] [--always=FILE]
 *                                                 chosen.jsonl: the newest rows up to
 *                                                 the ceiling, plus those with a slug
 *                                                 listed in FILE
 *   --stage=apply   --out=DIR [--write]           judge both on the current data, write
 *
 * Left out, and counted in the report:
 *   - a slug that a row already carries as its own, or that several rows claim;
 *   - a posting that several rows are;
 *   - a new row for a slug the posting had before its last recorded version;
 *   - a new row without a text, held back from publication, or removed on
 *     purpose (data/prev-slug-restore-denylist.json).
 *
 * The rows keep the salary, the place and the employer of their source. The
 * closing date is the last day the posting was seen, never a later one.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildNativeJobPrefixIndex,
  buildReservedHubSlugs,
  expiredArchiveRouteReplacesRegistry,
} from '../build-plugins/jobsSeoPagesPlugin';
import { withInferredCanton } from '../build-plugins/shared/archivedRecordCanton';
import {
  archiveLocationMatchesSlug,
  expiredSlugRank,
  ownSlugNamesPosting,
  verifiedExpiredArchiveRoute,
} from '../build-plugins/shared/expiredArchiveOwner';
import { SECTION_LEGACY_TI, SECTION_LEGACY_TI_PATH } from '../build-plugins/shared/cantonSection';
import { archiveOwnedRoutePath, resolveExpiredRouteForEmission } from '../build-plugins/shared/expiredArchiveRoute';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { expiredJobSlugVariants } from '../build-plugins/shared/expiredSlugVariants';
import { hasRecordedJobIdentity } from '../build-plugins/shared/jobArchiveEvidence';
import { emitActiveJobCanonAliases } from '../build-plugins/shared/jobCanonBridgePaths';
import { resolveLegacyGermanSectionPath } from '../build-plugins/shared/legacyGermanSectionAliases';
import { loadWinners } from '../services/previousSlugWinners';
import { readAllKnownJobSlugs } from './lib/all-known-job-slugs-store.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { iterateCompatPaths } from './lib/compat-paths-store.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import { addPreviousSlugForLocale, DEFAULT_PREV_SLUG_CAP } from './lib/dedicated-crawler-common.mjs';
import { buildExpiredEntry, isParsableExpiredAt } from './lib/expired-jobs-archive.mjs';
import { expiredSliceKeyOf } from './lib/expired-slice-names.mjs';
import { expiredRowBytes, listExpiredSliceFiles, readExpiredSliceShards, writeExpiredSliceRows } from './lib/expired-slice-store.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { stablePostingIdentities } from './lib/job-identity.mjs';
import { iterateJsonArrayFile } from './lib/read-large-json.mjs';
import { removePreviousSlugRoutes } from './lib/slug-history-journal.mjs';
import { denylistKey, loadGuardDenylist } from './lib/slug-preservation-guard.mjs';
import { isHeldFromPublication } from './lib/translation-publication-hold.mjs';
import { isUnknownEmployer } from './lib/unknown-employer.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
type Row = Record<string, any>;
type Registry = Record<string, Partial<Record<Locale, string>>>;

/** How many times the last check may leave additions out and judge again. */
const MAX_ROUNDS = 4;
const DEFAULT_MAX_MB = 25;
const MIN_TEXT_CHARS = 200;
const ACTIVE = 'data/jobs/by-crawler';
const EXPIRED = 'data/jobs/expired/by-crawler';
const started = Date.now();
const log = (...parts: unknown[]): void => console.log(
  `[${Math.round((Date.now() - started) / 1000)}s ${Math.round(process.memoryUsage().rss / 1e6)}MB]`, ...parts,
);
const tally = (counts: Record<string, number>, key: string, by = 1): void => { counts[key] = (counts[key] ?? 0) + by; };

/** The slugs `row` serves today, by language, as its current ones. */
export function currentSlugs(row: Row): Partial<Record<Locale, string>> {
  const out: Partial<Record<Locale, string>> = {};
  for (const locale of LOCALES) if (row.slugByLocale?.[locale]) out[locale] = row.slugByLocale[locale];
  return out;
}

const NO_EMPLOYER = /^(?:n[ ./]*d\.?|anonim[oa]|anonym(?:e|er arbeitgeber)?|vertraulich|riservato|confidentiel(?:le)?|privat(?:person|o)|particulier|n\. ?n\.?|(?:société )?non (?:précisée?|renseignée?|spécifiée?)|nicht bekannt)$/iu;
/** Does the row give the name of its employer? Its key is a code, and «-» or «Anonimo» names nobody. */
export const namesEmployer = (row: Row): boolean => {
  const name = String(row.company ?? '').trim();
  return !isUnknownEmployer(name) && !NO_EMPLOYER.test(name);
};

const textLength = (row: Row): number => Object.values<unknown>(row.descriptionByLocale ?? {})
  .reduce<number>((sum, text) => sum + (typeof text === 'string' ? text.length : 0), 0);

/** The last moment the posting is known to have been open; never after `seenAt`, when its row was committed. */
export function lastActivity(row: Row, seenAt: number, archived: boolean): string {
  const recorded = archived ? row.expiredAt : row.crawledAt;
  if (isParsableExpiredAt(recorded) && Date.parse(recorded) <= seenAt * 1000) return new Date(recorded).toISOString();
  return new Date(seenAt * 1000).toISOString();
}

/** The archive row for `source`, carrying only the slugs in `free`; null when it carries none. */
export function archivedRow(source: Row, free: ReadonlySet<string>, expiredAt: string): Row | null {
  const slugByLocale = Object.fromEntries(Object.entries(currentSlugs(source)).filter(([, slug]) => free.has(slug as string)));
  const slug = free.has(source.slug) ? source.slug : Object.values(slugByLocale)[0];
  if (!slug) return null;
  const currency = source.salaryCurrency || source.currency;
  const entry: Row = buildExpiredEntry({
    ...source,
    slug,
    slugByLocale,
    salaryCurrency: currency,
    // The addresses this posting had before belong to whoever serves them now.
    previousSlugs: undefined,
    previousSlugsByLocale: undefined,
    previousSlugCantonByLocale: undefined,
    routeOwners: undefined,
    sourceIdentityHistory: undefined,
    dedupArchive: undefined,
  });
  // buildExpiredEntry defaults these two; here a CHF nobody wrote would pass
  // for a proof that the job is in Switzerland (archivedRecordCanton).
  if (!currency) delete entry.salaryCurrency;
  if (!source.salaryPeriod) delete entry.salaryPeriod;
  for (const key of Object.keys(entry)) if (entry[key] === undefined) delete entry[key];
  entry.expiredAt = expiredAt;
  return entry;
}

/** A job id is unique within its crawler, a posting URL everywhere. */
const scopedIdentities = (row: Row, crawler: string): string[] => [...stablePostingIdentities(row)]
  .map((identity) => (String(identity).startsWith('url:') ? String(identity) : `${crawler}|${identity}`));

/** Names one row of a crawler's slices, also after another run has written them. */
export const rowKey = (row: Row): string => JSON.stringify([row.id ?? '', row.slug ?? '', row.sourceIdentity ?? '', row.expiredAt ?? '']);

export type PostingState = 'active' | 'archived';
export interface KnownRow { state: PostingState; crawler: string; key: string }

/**
 * The postings the site knows. A URL that three job ids share is a listing page
 * (one address for every role) and names no posting; two ids can be one posting
 * whose crawler changed the way it numbers them.
 */
export class KnownPostings {
  private rows: Array<KnownRow & { copies: number }> = [];
  private rowIndex = new Map<string, number>();
  private byIdentity = new Map<string, number | number[]>();
  private idsByUrl = new Map<string, Set<string>>();

  add(row: Row, crawler: string, state: PostingState): void {
    const key = rowKey(row);
    const name = `${state}|${crawler}|${key}`;
    let index = this.rowIndex.get(name);
    if (index === undefined) {
      index = this.rows.push({ state, crawler, key, copies: 0 }) - 1;
      this.rowIndex.set(name, index);
    }
    this.rows[index].copies += 1;
    const id = String(row.id || row.externalId || row.jobId || '').toLowerCase();
    for (const identity of scopedIdentities(row, crawler)) {
      const known = this.byIdentity.get(identity);
      if (known === undefined) this.byIdentity.set(identity, index);
      else if (typeof known === 'number') { if (known !== index) this.byIdentity.set(identity, [known, index]); } else if (!known.includes(index)) known.push(index);
      if (!id || !identity.startsWith('url:')) continue;
      const ids = this.idsByUrl.get(identity);
      if (!ids) this.idsByUrl.set(identity, new Set([id]));
      else if (ids.size < 3) ids.add(id);
    }
  }

  /** The rows that are this very posting; its active ones when there are any. Two equal rows count twice. */
  find(row: Row, crawler: string): KnownRow[] {
    const found = new Set<number>();
    for (const identity of scopedIdentities(row, crawler)) {
      if ((this.idsByUrl.get(identity)?.size ?? 0) >= 3) continue;
      for (const index of [this.byIdentity.get(identity) ?? []].flat()) found.add(index);
    }
    const rows = [...found].flatMap((index) => Array<KnownRow>(this.rows[index].copies).fill(this.rows[index]));
    const open = rows.filter(({ state }) => state === 'active');
    return open.length > 0 ? open : rows;
  }
}

/** Newest postings first, up to the ceiling; the first one that does not fit closes the list. */
export function withinBudget<T extends { expiredAt: string; bytes: number }>(rows: readonly T[], maxBytes: number): T[] {
  const picked: T[] = [];
  let bytes = 0;
  for (const row of [...rows].sort((a, b) => (a.expiredAt < b.expiredAt ? 1 : a.expiredAt > b.expiredAt ? -1 : 0))) {
    if (bytes + row.bytes > maxBytes) break;
    bytes += row.bytes;
    picked.push(row);
  }
  return picked;
}

/** Throws unless `after` is `before`, untouched and in the same order, plus `added`. */
export function assertOnlyAdded(before: readonly Row[], after: readonly Row[], added: readonly Row[], where: string): void {
  const fresh = new Set(added.map((row) => JSON.stringify(row)));
  const kept = after.map((row) => JSON.stringify(row)).filter((row) => !fresh.has(row));
  if (after.length !== before.length + added.length || kept.length !== before.length
    || before.some((row, index) => JSON.stringify(row) !== kept[index])) {
    throw new Error(`[recover-unowned] ${where}: an existing row would change`);
  }
}

/** A copy of `row` whose previous slugs end with `routes` (`locale:slug`); null when anything else would change. */
export function withRoutes(row: Row, state: PostingState, routes: readonly string[]): Row | null {
  const next: Row = structuredClone(row);
  // The writer drops the oldest slug of an open posting past its ceiling: never make it.
  const cap = state === 'active' ? DEFAULT_PREV_SLUG_CAP : Infinity;
  for (const route of routes) {
    const [locale, slug] = [route.slice(0, 2), route.slice(3)];
    if ((next.previousSlugsByLocale?.[locale]?.length ?? 0) >= cap) return null;
    addPreviousSlugForLocale(next, locale, slug, cap, 'recover-unowned', { syncLegacy: false });
  }
  return onlyRoutesAdded(row, next, routes) ? next : null;
}

/** Is `after` equal to `before`, with `routes` at the end of its previous slugs? */
export function onlyRoutesAdded(before: Row, after: Row, routes: readonly string[]): boolean {
  const rest = ({ previousSlugsByLocale: _previous, ...fields }: Row): string => JSON.stringify(fields);
  if (rest(before) !== rest(after)) return false;
  return LOCALES.every((locale) => {
    const old: string[] = before.previousSlugsByLocale?.[locale] ?? [];
    const added = routes.filter((route) => route.startsWith(`${locale}:`)).map((route) => route.slice(3));
    return JSON.stringify(after.previousSlugsByLocale?.[locale] ?? []) === JSON.stringify([...old, ...added]);
  });
}

const oldSlugs = (row: Row): string[] => [
  ...(row.previousSlugs ?? []), ...(Object.values(row.previousSlugsByLocale ?? {}).flat() as string[]),
];

/** The addresses given to a row (`slugs`), and the rows that receive them (`crawler|rowKey` -> their own). */
export interface Given { slugs: ReadonlySet<string>; receivers: ReadonlyMap<string, ReadonlySet<string>> }

export function givenBy(rows: ReadonlyArray<{ slugs: readonly string[] }>, aliases: ReadonlyArray<{ crawler: string; row: string; slugs: readonly string[] }>): Given {
  return {
    slugs: new Set([...rows, ...aliases].flatMap(({ slugs }) => slugs)),
    receivers: new Map(aliases.map(({ crawler, row, slugs }) => [`${crawler}|${row}`, new Set(slugs)])),
  };
}

/**
 * `row` without the given addresses among its old slugs; `row` itself when it
 * lists none. It keeps the ones it is receiving and the ones it carries as its own.
 */
export function withoutGiven(row: Row, crawler: string, given: Given): Row {
  const listed = oldSlugs(row).filter((slug) => given.slugs.has(slug));
  if (listed.length === 0) return row;
  const kept = new Set<string>([row.slug, ...Object.values(currentSlugs(row)), ...(given.receivers.get(`${crawler}|${rowKey(row)}`) ?? [])]);
  const stale = listed.filter((slug) => !kept.has(slug));
  if (stale.length === 0) return row;
  const next: Row = structuredClone(row);
  removePreviousSlugRoutes(next, stale, { source: 'recover-unowned', reason: 'the address has a row of its own' });
  return next;
}

// ── what the build serves ───────────────────────────────────────────────────

const SEARCH_SLUG = /^(?:search|ricerca|suche|recherche)-/u;
const HUB_SLUG = /^(?:search|ricerca|suche|recherche|azienda|company|unternehmen|entreprise)-/u;
const COMPAT: ReadonlyArray<readonly [RegExp, Locale, string]> = [
  [new RegExp(`^${SECTION_LEGACY_TI_PATH.it}([^/]+)/?$`, 'u'), 'it', SECTION_LEGACY_TI_PATH.it],
  [/^\/en\/(?:find-jobs?|job-search)-ticino\/([^/]+)\/?$/u, 'en', SECTION_LEGACY_TI_PATH.en],
  [/^\/de\/(?:jobs-im|jobsuche)-tessin\/([^/]+)\/?$/u, 'de', SECTION_LEGACY_TI_PATH.de],
  [/^\/fr\/(?:trouver|recherche)-emploi-tessin\/([^/]+)\/?$/u, 'fr', SECTION_LEGACY_TI_PATH.fr],
];

/** The addresses the expired sweep walks: the registry, the indexed orphans and the compatibility paths. */
function readRegistry(root: string): Registry {
  const registry = readAllKnownJobSlugs(root) as Registry;
  for (const entry of JSON.parse(fs.readFileSync(path.join(root, 'data/orphan-indexed-job-slugs.json'), 'utf8'))) {
    if (typeof entry === 'string') {
      if (!registry[entry] && !SEARCH_SLUG.test(entry)) registry[entry] = { it: `${SECTION_LEGACY_TI_PATH.it}${entry}` };
    } else if (entry?.path && entry.locale) {
      const route = String(entry.path).replace(/\/+$/u, '');
      const slug = route.split('/').pop();
      if (slug && !SEARCH_SLUG.test(slug)) (registry[slug] ??= {})[entry.locale as Locale] = route;
    }
  }
  for (const raw of iterateCompatPaths(root) as Iterable<unknown>) {
    for (const [pattern, locale, prefix] of COMPAT) {
      const slug = String(raw || '').match(pattern)?.[1];
      if (!slug) continue;
      if (!HUB_SLUG.test(slug)) (registry[slug] ??= {})[locale] ??= prefix + slug;
      break;
    }
  }
  return registry;
}

const normalized = (route: string): string => `/${route.split('/').filter(Boolean).join('/')}/`;
const LOCALE_PREFIX: Record<Locale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
const leafOf = (route: string): string => route.split('/').filter(Boolean).pop() ?? '';
const canonical = (locale: string, route: string): string => {
  const german = locale === 'de' ? resolveLegacyGermanSectionPath(normalized(route)) : null;
  return german ? normalized(german.canonicalPath) : normalized(route);
};

interface ActiveSlugs { current: Map<string, number>; previous: Set<string> }

function* sliceRows(dir: string, name: string): Generator<Row> {
  for (const row of iterateJsonArrayFile(path.join(dir, name)) as Iterable<Row>) if (row && typeof row === 'object') yield row;
}

function* activeRows(root: string): Generator<{ row: Row; crawler: string }> {
  const dir = path.join(root, ACTIVE);
  for (const name of listSliceFileNames(dir)) {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    for (const row of Array.isArray(parsed) ? parsed : parsed.jobs ?? []) yield { row, crawler: name.replace(/\.json$/u, '') };
  }
}

function* archivedRows(root: string): Generator<{ row: Row; crawler: string }> {
  const dir = path.join(root, EXPIRED);
  for (const name of listSliceFileNames(dir)) {
    const crawler = expiredSliceKeyOf(name) as string;
    for (const row of sliceRows(dir, name)) yield { row, crawler };
  }
}

function readActiveSlugs(root: string): ActiveSlugs {
  const current = new Map<string, number>();
  const previous = new Set<string>();
  for (const { row } of activeRows(root)) {
    LOCALES.forEach((locale, bit) => {
      const slug = row.slugByLocale?.[locale] || row.slug;
      if (slug) current.set(slug, (current.get(slug) ?? 0) | (1 << bit));
    });
    const old = Object.values(row.previousSlugsByLocale ?? {}).flat() as string[];
    for (const slug of [...(row.previousSlugs ?? []), ...old, row.slug]) if (slug && !current.has(slug)) previous.add(slug);
  }
  return { current, previous };
}

/** crawler -> row (`rowKey`) -> `locale:slug` to append to its previous slugs. */
type RouteAdditions = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
interface Additions { rows: ReadonlyMap<string, () => Iterable<Row>>; routes: RouteAdditions; given: Given }
const NOTHING: Additions = { rows: new Map(), routes: new Map(), given: givenBy([], []) };
interface Outcome { state: string; byAdded: string; owner: string }
interface Evaluation { unresolved: Map<string, string>; outcomes: Map<string, Outcome>; pages: Map<string, number> }

function fingerprint(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}

/**
 * Who owns every tracked slug, decided by the index the build uses. One letter a
 * language: `O` an archived posting, `A` an active one, `P` the old address of an
 * active one, `X` the slug's archived owner in another language only, `N` nobody.
 * `pages` holds, for every slug, a fingerprint of the row that owns each language:
 * equal fingerprints, same pages. The address depends on the row alone, so it is
 * part of the fingerprint only for the rows in `changing` (`rowKey`): deriving it
 * costs every old slug of the row.
 */
function evaluate(
  root: string, registry: Registry, active: ActiveSlugs, added: Additions, watch: ReadonlySet<string>, changing: ReadonlySet<string> = new Set(),
): Evaluation {
  const dir = path.join(root, EXPIRED);
  const files = listSliceFileNames(dir);
  const lastFile = new Map(files.map((name) => [expiredSliceKeyOf(name) as string, name]));
  function* rows(): Generator<Row> {
    for (const name of files) {
      const key = expiredSliceKeyOf(name) as string;
      const routes = added.routes.get(key);
      for (const source of sliceRows(dir, name)) {
        const row = withoutGiven(source, key, added.given);
        const extra = routes?.get(rowKey(row));
        yield extra ? withRoutes(row, 'archived', extra) ?? row : row;
      }
      if (lastFile.get(key) === name) for (const row of added.rows.get(key)?.() ?? []) yield { ...row, __added: 1 };
    }
    for (const [key, extra] of added.rows) if (!lastFile.has(key)) for (const row of extra()) yield { ...row, __added: 1 };
  }
  const recencies = new WeakMap<object, number>();
  const recency = (row: Row): number => {
    let value = recencies.get(row);
    if (value === undefined) {
      const posted = Date.parse(row.datePosted || '');
      const crawled = Date.parse(row.crawledAt || '');
      recencies.set(row, value = posted > 0 ? posted : crawled > 0 ? crawled : 0);
    }
    return value;
  };
  const registered = (locale: string, slug: string): string | undefined => {
    const route = registry[slug]?.[locale as Locale];
    return route ? canonical(locale, route) : undefined;
  };
  const tracked = (slug: string): boolean => Object.prototype.hasOwnProperty.call(registry, slug);
  // No active slug is asked about here, so the index needs no native route.
  const native = buildNativeJobPrefixIndex(registry as never, LOCALE_PREFIX, SECTION_LEGACY_TI, new Set());
  const primary = new Map<string, Row>();
  const overflow = new ExpiredSliceOverflow<Row>(os.tmpdir());
  // The rows are the build's own: its types describe the fields it reads.
  const owners = new ExpiredArchiveOwnerIndex<any>(primary as any, overflow as any, tracked, {
    infer: withInferredCanton,
    isPublishedRoute: (locale: string, slug: string, route?: string) => registered(locale, slug) === (route && canonical(locale, route)),
    keepsOtherSlug: (locale: string, slug: string) => {
      const route = registered(locale, slug);
      return route !== undefined && leafOf(route) !== slug;
    },
    // As jobsSeoPagesPlugin decides which addresses move with one redirect.
    redirectsTo: (job: Row, locale: Locale, slug: string, route: string, routeClaims: never) => expiredArchiveRouteReplacesRegistry(
      locale, slug, route, registry as never, native,
      archiveOwnedRoutePath({ locale, slug, path: route, archive: job, identityRecorded: hasRecordedJobIdentity(job), routeClaims }),
    ),
    contestedSlugs: (slugs: ReadonlySet<string>) => {
      const contested = new Set<string>();
      for (const key of Object.keys(registry)) {
        for (const locale of LOCALES) {
          const leaf = registry[key][locale] ? leafOf(registry[key][locale]!) : key;
          if (leaf !== key && slugs.has(leaf)) contested.add(leaf);
        }
      }
      return contested;
    },
  } as any);
  owners.add(rows(), 60_000, recency, tracked);
  owners.adoptOwnSlugs();
  owners.adoptInferred();
  log('owner index built');

  const unresolved = new Map<string, string>();
  const outcomes = new Map<string, Outcome>();
  const pages = new Map<string, number>();
  for (const slug of Object.keys(registry)) {
    const scoped = owners.pathScopedRoutes(slug);
    let owner: Row | undefined;
    let ownerKey = '';
    let loaded = false;
    let state = '';
    let byAdded = '';
    let page = '';
    LOCALES.forEach((locale, bit) => {
      const route = registry[slug][locale];
      if (!route) { state += '-'; return; }
      const leaf = leafOf(route) || slug;
      if (((active.current.get(slug) ?? 0) >> bit) & 1 || ((active.current.get(leaf) ?? 0) >> bit) & 1) { state += 'A'; return; }
      if (active.current.has(slug) || active.previous.has(slug) || active.previous.has(leaf)) { state += 'P'; return; }
      if (scoped.length > 0) {
        const own = scoped.find((candidate: { locale: string }) => candidate.locale === locale);
        state += own ? 'O' : 'X';
        if (own) page += `${locale} ${rowKey(own.job)} ${own.path} `;
        if (own?.job.__added) byAdded += `${locale} `;
        return;
      }
      if (!loaded) { loaded = true; owner = primary.get(slug) ?? (overflow.has(slug) ? overflow.get(slug) : undefined); }
      const serves = owner && verifiedExpiredArchiveRoute(owner as never, leaf, locale);
      state += !owner ? 'N' : serves ? 'O' : 'X';
      if (!serves) return;
      ownerKey ||= rowKey(owner!);
      page += `${locale} ${ownerKey} `;
      if (changing.has(ownerKey)) {
        const own = resolveExpiredRouteForEmission(owner as never, locale, leaf);
        page += `${own.kind === 'resolved' ? own.path : ''} `;
      }
      if (owner!.__added) byAdded += `${locale} `;
    });
    if (/[XN]/u.test(state)) unresolved.set(slug, state);
    pages.set(slug, fingerprint(`${state} ${page}`));
    if (watch.has(slug)) outcomes.set(slug, { state, byAdded: byAdded.trim(), owner: owner ? rowKey(owner) : '' });
  }
  overflow.close();
  log('slugs without an owner in some language', unresolved.size);
  return { unresolved, outcomes, pages };
}

/**
 * The slugs whose page is not the same `after` as `before`. A given address may
 * change only if no archived posting served it in any language: the row that
 * loses it may have served it in one language alone, which the checks on the row
 * that receives it (its own languages) would not see.
 */
export function changedPages(
  before: Pick<Evaluation, 'pages' | 'outcomes'>, after: Pick<Evaluation, 'pages'>, given: ReadonlySet<string>,
): string[] {
  return [...before.pages]
    .filter(([slug, page]) => after.pages.get(slug) !== page && !(given.has(slug) && !before.outcomes.get(slug)?.state.includes('O')))
    .map(([slug]) => slug);
}

/** Why a slug that nobody owns did not go to the row added for it. */
function refusalCause(row: Row, slug: string, registry: Registry): string {
  const placed = (row.canton ? row : withInferredCanton(row as never) as Row | null) ?? null;
  if (!placed?.canton) return 'the canton cannot be worked out';
  if (!archiveLocationMatchesSlug(placed as never, slug) && !ownSlugNamesPosting(placed as never, slug)) return 'the slug names another place';
  for (const locale of LOCALES) {
    const route = registry[slug]?.[locale];
    if (!route || leafOf(route) !== slug) continue;
    const own = resolveExpiredRouteForEmission(placed as never, locale, slug);
    if (own.kind === 'resolved' && canonical(locale, own.path) !== canonical(locale, route)) return 'served today in another canton';
  }
  return 'claimed by another row too';
}

// ── stages ──────────────────────────────────────────────────────────────────

/** Slugs nobody owns: no row names them, or only rows of another place list them among their old ones. */
export function runWanted(root: string, out: string): void {
  const registry = readRegistry(root);
  log('tracked slugs', Object.keys(registry).length);
  const { unresolved } = evaluate(root, registry, readActiveSlugs(root), NOTHING, new Set());
  const blocked = new Map<string, string>();
  const dir = path.join(root, EXPIRED);
  for (const name of listSliceFileNames(dir)) {
    for (const row of sliceRows(dir, name)) {
      for (const slug of expiredJobSlugVariants(row as never)) {
        if (!unresolved.has(slug) || blocked.has(slug) || !hasRecordedJobIdentity(row)) continue;
        if (expiredSlugRank(row as never, slug) === 2) blocked.set(slug, 'a row carries it as its own');
        else if (archiveLocationMatchesSlug(row as never, slug)) blocked.set(slug, 'several rows claim it');
      }
    }
  }
  const counts: Record<string, number> = {};
  const wanted: string[] = [];
  for (const [slug, state] of unresolved) {
    const reason = !state.includes('N') ? 'owned in another language' : blocked.get(slug);
    tally(counts, reason ?? 'wanted');
    if (!reason) wanted.push(slug);
  }
  fs.writeFileSync(path.join(out, 'wanted.txt'), wanted.join('\n'));
  log('without an owner', JSON.stringify(counts));
}

function git(root: string, args: string[], input?: string): Buffer {
  const result = spawnSync('git', args, { cwd: root, input, maxBuffer: 2 ** 31 - 1, env: process.env });
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${String(result.stderr).slice(-400)}`);
  return result.stdout;
}

/** `shared`: the slugs of the line that another posting carried too, at some time. */
interface Found { crawler: string; seenAt: number; archived: boolean; slugs: string[]; shared: string[]; row: Row }

/** Groups the identities seen under `slug` by posting: two sets that share one are the same posting. */
export function recordCarrier(carriers: Map<string, Array<Set<string>>>, slug: string, identities: readonly string[]): void {
  const groups = carriers.get(slug) ?? [];
  const same = groups.filter((group) => identities.some((identity) => group.has(identity)));
  const merged = new Set([...same.flatMap((group) => [...group]), ...identities]);
  carriers.set(slug, [...groups.filter((group) => !same.includes(group)), merged]);
}

/** One version a day of every active slice and one every ten days of the archive, where a row stays for weeks. */
export function runHistory(root: string, out: string, wantedFile: string, shard: string): void {
  const [index, total] = shard.split('/').map(Number);
  const wanted = new Set(fs.readFileSync(wantedFile, 'utf8').split('\n').filter(Boolean));
  const versions = new Map<string, { file: string; seenAt: number }>();
  const perDay = new Map<string, { oid: string; seenAt: number }>();
  let seenAt = 0;
  const raw = git(root, ['log', '--first-parent', '--format=%x01%ct', '--raw', '--no-abbrev', '--no-renames', '--diff-filter=AM', 'HEAD', '--', ACTIVE, EXPIRED]);
  for (const line of raw.toString('utf8').split('\n')) {
    if (line.startsWith('\u0001')) { seenAt = Number(line.slice(1)); continue; }
    if (!line.startsWith(':')) continue;
    const [meta, file] = line.split('\t');
    const name = path.basename(file);
    if (!name.endsWith('.json') || name.includes('-locale-cache') || name.includes('.cleanup-tmp')) continue;
    const archived = file.startsWith(EXPIRED);
    const key = archived ? expiredSliceKeyOf(name) as string : name.replace(/\.json$/u, '');
    if (Number.parseInt(createHash('md5').update(key).digest('hex').slice(0, 8), 16) % total !== index) continue;
    const slot = `${file} ${Math.floor(seenAt / 86_400 / (archived ? 10 : 1))}`;
    // The log runs from the newest: the first version of a day is its last one.
    if (!perDay.has(slot)) perDay.set(slot, { oid: meta.split(' ')[3], seenAt });
  }
  for (const [slot, { oid, seenAt: at }] of perDay) {
    const file = slot.slice(0, slot.lastIndexOf(' '));
    if (!versions.has(oid) || versions.get(oid)!.seenAt < at) versions.set(oid, { file, seenAt: at });
  }
  log('wanted', wanted.size, 'versions to read', versions.size);

  const carriers = new Map<string, Array<Set<string>>>();
  const best = new Map<string, { score: number; seenAt: number; json: string; crawler: string; archived: boolean }>();
  const packs = path.resolve(root, git(root, ['rev-parse', '--git-path', 'objects/pack']).toString().trim());
  const oids = [...versions.keys()];
  for (let from = 0; from < oids.length; from += 300) {
    const batch = oids.slice(from, from + 300);
    const before = new Set(fs.readdirSync(packs));
    for (let attempt = 1; ; attempt++) {
      try {
        git(root, ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', 'origin', '--no-tags', '--no-write-fetch-head', '--recurse-submodules=no', '--filter=blob:none', '--stdin'], batch.join('\n'));
        break;
      } catch (error) {
        if (attempt === 4) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 10_000);
      }
    }
    for (const oid of batch) {
      const { file, seenAt: at } = versions.get(oid)!;
      const archived = file.startsWith(EXPIRED);
      const crawler = archived ? expiredSliceKeyOf(path.basename(file)) as string : path.basename(file, '.json');
      let rows: Row[];
      try {
        const parsed = JSON.parse(git(root, ['cat-file', 'blob', oid]).toString('utf8'));
        rows = Array.isArray(parsed) ? parsed : parsed.jobs ?? [];
      } catch { continue; } // a slice committed with a conflict marker
      for (const row of rows) {
        if (!row || typeof row !== 'object' || !hasRecordedJobIdentity(row)) continue;
        const slugs = [...new Set([row.slug, ...Object.values(currentSlugs(row))])].filter((slug) => slug && wanted.has(slug));
        if (slugs.length === 0) continue;
        const score = (textLength(row) > MIN_TEXT_CHARS ? 2 : 0) + (archived ? 0 : 1);
        let json: string | undefined;
        const identities = scopedIdentities(row, crawler);
        for (const slug of slugs) {
          recordCarrier(carriers, slug, identities);
          const prior = best.get(slug);
          if (prior && (prior.score > score || (prior.score === score && prior.seenAt >= at))) continue;
          json ??= JSON.stringify(row);
          best.set(slug, { score, seenAt: at, json, crawler, archived });
        }
      }
    }
    // Drop the packs of this batch: the whole history does not fit the disk.
    for (const name of fs.readdirSync(packs)) if (!before.has(name)) fs.rmSync(path.join(packs, name), { force: true });
    if ((from / 300) % 5 === 0) log('read', from + batch.length, 'of', oids.length, 'found', best.size);
  }
  const lines = new Map<string, Found>();
  for (const [slug, { seenAt: at, json, crawler, archived }] of best) {
    const line = lines.get(`${crawler} ${json}`);
    if (line) line.slugs.push(slug);
    else lines.set(`${crawler} ${json}`, { crawler, seenAt: at, archived, slugs: [slug], shared: [], row: JSON.parse(json) });
  }
  for (const line of lines.values()) line.shared = line.slugs.filter((slug) => carriers.get(slug)!.length > 1);
  // One gzip member every 500 rows: together they are too long for one string.
  const fd = fs.openSync(path.join(out, `found-${index}.jsonl.gz`), 'w');
  const rows = [...lines.values()];
  for (let from = 0; from < rows.length; from += 500) {
    fs.writeSync(fd, zlib.gzipSync(rows.slice(from, from + 500).map((line) => `${JSON.stringify(line)}\n`).join('')));
  }
  fs.closeSync(fd);
  log('done, slugs', best.size, 'rows', lines.size);
}

function* jsonLines(file: string): Generator<Row> {
  const fd = fs.openSync(file, 'r');
  const chunk = Buffer.allocUnsafe(1 << 22);
  let rest: Buffer = Buffer.alloc(0);
  try {
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) {
      rest = Buffer.concat([rest, chunk.subarray(0, read)]);
      let from = 0;
      for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10, from)) {
        if (end > from) yield JSON.parse(rest.toString('utf8', from, end));
        from = end + 1;
      }
      rest = rest.subarray(from);
    }
    if (rest.length > 0) yield JSON.parse(rest.toString('utf8'));
  } finally { fs.closeSync(fd); }
}

interface NewRow { crawler: string; slugs: string[]; bytes: number; entry: Row }
/** `routes` (`locale:slug`) go at the end of the previous slugs of the row named `row`. */
interface Alias { crawler: string; state: PostingState; row: string; slugs: string[]; routes: string[]; bytes: number }

const writeLines = (file: string, lines: readonly unknown[]): void => fs.writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
const readLines = <T>(file: string): T[] => (fs.existsSync(file) ? [...jsonLines(file)] as T[] : []);
const megabytes = (rows: ReadonlyArray<{ bytes: number }>): number => Math.round(rows.reduce((total, row) => total + row.bytes, 0) / 1e4) / 100;

function additionsOf(rows: readonly NewRow[], aliases: readonly Alias[]): Additions {
  const byCrawler = new Map<string, string[]>();
  for (const { crawler, entry } of rows) byCrawler.set(crawler, [...(byCrawler.get(crawler) ?? []), JSON.stringify(entry)]);
  const routes = new Map<string, Map<string, string[]>>();
  for (const alias of aliases) {
    if (alias.state !== 'archived') continue;
    if (!routes.has(alias.crawler)) routes.set(alias.crawler, new Map());
    routes.get(alias.crawler)!.set(alias.row, alias.routes);
  }
  return {
    rows: new Map([...byCrawler].map(([key, list]) => [key, function* parse() { for (const row of list) yield JSON.parse(row) as Row; }])),
    routes,
    given: givenBy(rows, aliases),
  };
}

/** The rows of the site that `aliases` name, each with its slugs appended. */
function* rowsWithRoutes(root: string, aliases: readonly Alias[]): Generator<{ alias: Alias; before: Row; after: Row | null }> {
  const wanted = new Map(aliases.map((alias) => [`${alias.state}|${alias.crawler}|${alias.row}`, alias]));
  function* rows(): Generator<{ row: Row; crawler: string; state: PostingState }> {
    for (const { row, crawler } of activeRows(root)) yield { row, crawler, state: 'active' };
    const dir = path.join(root, EXPIRED);
    for (const name of listSliceFileNames(dir)) for (const row of sliceRows(dir, name)) yield { row, crawler: expiredSliceKeyOf(name) as string, state: 'archived' };
  }
  for (const { row, crawler, state } of rows()) {
    const alias = wanted.get(`${state}|${crawler}|${rowKey(row)}`);
    if (alias) yield { alias, before: row, after: withRoutes(row, state, alias.routes) };
  }
}

/** The `locale:slug` that the job-canon map sends to the page of an open posting, once `rows` name them. */
function redirectedToOpen(root: string, rows: readonly Row[]): Map<string, string> {
  const targets = new Map<string, string>();
  emitActiveJobCanonAliases(rows as never, {
    winners: loadWinners(path.join(root, 'data/previous-slug-winners.json')),
    reservedHubSlugs: buildReservedHubSlugs(),
    entryForSlug: () => undefined,
    emitAlias: (slug, locale, target) => { targets.set(`${locale}:${slug}`, target); },
  });
  return targets;
}

/** What the site knows today, read once for every check. */
function readSite(root: string): { registry: Registry; active: ActiveSlugs; known: KnownPostings; crawlers: Set<string>; heldRows: Set<string> } {
  const known = new KnownPostings();
  const crawlers = new Set<string>();
  const heldRows = new Set<string>();
  for (const { row, crawler } of activeRows(root)) {
    known.add(row, crawler, 'active');
    crawlers.add(crawler);
    if (isHeldFromPublication(row)) heldRows.add(`${crawler}|${rowKey(row)}`);
  }
  const dir = path.join(root, EXPIRED);
  for (const name of listSliceFileNames(dir)) {
    const crawler = expiredSliceKeyOf(name) as string;
    crawlers.add(crawler);
    for (const row of sliceRows(dir, name)) known.add(row, crawler, 'archived');
  }
  return { registry: readRegistry(root), active: readActiveSlugs(root), known, crawlers, heldRows };
}

export function runPlan(root: string, out: string, wantedFile: string, foundDir: string): void {
  const wanted = new Set(fs.readFileSync(wantedFile, 'utf8').split('\n').filter(Boolean));
  const { registry, active, known, crawlers, heldRows } = readSite(root);
  const denied = loadGuardDenylist(root) as Set<string>;

  // The last version of each posting wins; the slugs only an older one had get no new row.
  const foundFiles: string[] = [];
  for (const name of fs.readdirSync(foundDir, { recursive: true }) as string[]) {
    // A shard that found nothing leaves an empty file.
    if (!name.endsWith('.jsonl.gz') || fs.statSync(path.join(foundDir, name)).size === 0) continue;
    const file = path.join(os.tmpdir(), `recover-${foundFiles.length}.jsonl`);
    fs.writeFileSync(file, zlib.gunzipSync(fs.readFileSync(path.join(foundDir, name))));
    foundFiles.push(file);
  }
  const postingKey = (row: Row, crawler: string): string => `${crawler}|${String(row.id || row.url || row.slug).toLowerCase()}`;
  const newest = new Map<string, number>();
  for (const file of foundFiles) {
    for (const line of jsonLines(file)) {
      const key = postingKey(line.row, line.crawler);
      if ((newest.get(key) ?? 0) < line.seenAt) newest.set(key, line.seenAt);
    }
  }
  const outcomeOf = new Map<string, string>();
  const refuse = (slugs: readonly string[], reason: string): void => { for (const slug of slugs) outcomeOf.set(slug, reason); };
  const staged = path.join(os.tmpdir(), 'recover-candidates.jsonl');
  const stagedFd = fs.openSync(staged, 'w');
  const aliasByRow = new Map<string, Alias>();
  let found = 0;
  for (const file of foundFiles) {
    for (const line of jsonLines(file) as Iterable<Found>) {
      const { row, crawler } = line;
      let slugs = line.slugs.filter((slug) => wanted.has(slug));
      found += slugs.length;
      const removed = slugs.filter((slug) => denied.has(denylistKey(`${crawler}.json`, slug)));
      refuse(removed, 'removed on purpose');
      slugs = slugs.filter((slug) => !removed.includes(slug));

      const rows = known.find(row, crawler);
      if (rows.length > 0) {
        const [target] = rows;
        const shared = slugs.filter((slug) => line.shared.includes(slug));
        slugs = slugs.filter((slug) => !shared.includes(slug));
        refuse(shared, 'several postings carried the slug');
        if (rows.length > 1) { refuse(slugs, 'several rows are the posting'); continue; }
        if (heldRows.has(`${target.crawler}|${target.key}`)) { refuse(slugs, 'held back from publication'); continue; }
        for (const slug of slugs) {
          const routes = LOCALES.filter((locale) => registry[slug]?.[locale] && leafOf(registry[slug][locale]!) === slug).map((locale) => `${locale}:${slug}`);
          if (routes.length === 0) { refuse([slug], 'published only under another slug'); continue; }
          const name = `${target.state}|${target.crawler}|${target.key}`;
          const alias = aliasByRow.get(name) ?? { crawler: target.crawler, state: target.state, row: target.key, slugs: [], routes: [], bytes: 0 };
          alias.slugs.push(slug);
          alias.routes.push(...routes);
          aliasByRow.set(name, alias);
        }
        continue;
      }
      const reason = !crawlers.has(crawler) ? 'crawler no longer in the archive'
        : line.seenAt < newest.get(postingKey(row, crawler))! ? 'an older version of the posting'
          : isHeldFromPublication(row) ? 'held back from publication'
            : !namesEmployer(row) ? 'no employer'
              : textLength(row) <= MIN_TEXT_CHARS ? 'no text' : '';
      if (reason) { refuse(slugs, reason); continue; }
      const entry = archivedRow(row, new Set(slugs), lastActivity(row, line.seenAt, line.archived));
      if (entry) fs.writeSync(stagedFd, `${JSON.stringify({ crawler, slugs, entry })}\n`);
    }
  }
  fs.closeSync(stagedFd);

  // What each row can take, and its cost.
  const openRows: Row[] = [];
  const fitting: Alias[] = [];
  for (const { alias, before, after } of rowsWithRoutes(root, [...aliasByRow.values()])) {
    if (!after) { refuse(alias.slugs, 'the row cannot take it'); continue; }
    alias.bytes = expiredRowBytes(after) - expiredRowBytes(before);
    fitting.push(alias);
    if (alias.state === 'active') openRows.push(after);
  }
  const redirected = redirectedToOpen(root, openRows);
  log('slugs found in the history', found, 'rows that can take a slug', fitting.length, 'of', aliasByRow.size);

  const candidates = readLines<NewRow>(staged);
  const watch = new Set([...candidates, ...fitting].flatMap(({ slugs }) => slugs));
  const first = evaluate(root, registry, active, additionsOf(candidates, fitting), watch);
  const rows: NewRow[] = [];
  for (const { crawler, slugs, entry } of candidates) {
    const served = slugs.filter((slug) => first.outcomes.get(slug)?.byAdded);
    for (const slug of slugs) if (!served.includes(slug)) refuse([slug], refusalCause(entry, slug, registry));
    const row = served.length > 0 ? archivedRow(entry, new Set(served), entry.expiredAt) : null;
    if (row) rows.push({ crawler, slugs: served, bytes: expiredRowBytes(row), entry: row });
  }
  const aliases: Alias[] = [];
  for (const alias of fitting) {
    const kept = alias.slugs.filter((slug) => {
      const reason = aliasRefusal(alias, slug, first.outcomes.get(slug), redirected);
      if (reason) refuse([slug], reason);
      return !reason;
    });
    if (kept.length > 0) aliases.push({ ...alias, slugs: kept, routes: alias.routes.filter((route) => kept.includes(route.slice(3))) });
  }
  // The rows kept some slugs only: their cost again.
  for (const { alias, before, after } of rowsWithRoutes(root, aliases)) alias.bytes = expiredRowBytes(after!) - expiredRowBytes(before);
  rows.sort((a, b) => (a.entry.expiredAt < b.entry.expiredAt ? 1 : a.entry.expiredAt > b.entry.expiredAt ? -1 : 0));
  writeLines(path.join(out, 'candidates.jsonl'), rows);
  writeLines(path.join(out, 'aliases.jsonl'), aliases);

  const refused: Record<string, number> = {};
  for (const [, reason] of outcomeOf) tally(refused, reason);
  const count = (state: PostingState) => {
    const list = aliases.filter((alias) => alias.state === state);
    return { rows: list.length, slugs: list.flatMap(({ slugs }) => slugs).length, addresses: list.flatMap(({ routes }) => routes).length, mb: megabytes(list) };
  };
  const report = {
    wanted: wanted.size, foundInHistory: found, refused,
    newRows: { rows: rows.length, slugs: rows.flatMap(({ slugs }) => slugs).length, mb: megabytes(rows) },
    slugsAppended: { archived: count('archived'), active: count('active') },
  };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  let total = 0;
  const table = rows.flatMap((row) => { total += row.bytes; return row.slugs.map((slug) => `${slug}\trow\t${row.entry.expiredAt}\t${row.bytes}\t${total}`); });
  for (const alias of aliases) for (const slug of alias.slugs) table.push(`${slug}\t${alias.state}\t${alias.crawler}\t${alias.row}`);
  for (const [slug, reason] of outcomeOf) table.push(`${slug}\t${reason}`);
  fs.writeFileSync(path.join(out, 'outcomes.tsv'), table.join('\n'));
  console.log(`REPORT ${JSON.stringify(report)}`);
}

/** Why the address of `slug` would not reach the posting of `alias`; '' when it does in every language. */
function aliasRefusal(alias: Alias, slug: string, outcome: Outcome | undefined, redirected: ReadonlyMap<string, string>): string {
  const routes = alias.routes.filter((route) => route.slice(3) === slug);
  if (alias.state === 'active') return routes.every((route) => redirected.has(route)) ? '' : 'no redirect to the open posting';
  if (!outcome || outcome.owner !== alias.row) return 'claimed by another row too';
  return routes.every((route) => outcome.state[LOCALES.indexOf(route.slice(0, 2) as Locale)] === 'O') ? '' : 'the slug names another place';
}

/** The newest rows up to the ceiling, plus every row with a slug in `always`: one list, by date. */
export function runPick(out: string, maxMb: number, always: ReadonlySet<string>): void {
  const candidates = readLines<NewRow>(path.join(out, 'candidates.jsonl')).map((row) => ({ ...row, expiredAt: row.entry.expiredAt }));
  const newest = new Set(withinBudget(candidates, maxMb * 1e6));
  const chosen = candidates.filter((row) => newest.has(row) || row.slugs.some((slug) => always.has(slug)));
  writeLines(path.join(out, 'chosen.jsonl'), chosen.map(({ expiredAt: _expiredAt, ...row }) => row));
  console.log(`CHOSEN ${JSON.stringify({ rows: chosen.length, slugs: chosen.flatMap(({ slugs }) => slugs).length, mb: megabytes(chosen) })}`);
}

/** Judge the chosen rows and slugs on the data as it is now: each gets its page, and no other page changes. */
export function runApply(root: string, out: string, write: boolean): void {
  const { registry, active, known, crawlers } = readSite(root);
  const allRows = readLines<NewRow>(path.join(out, 'chosen.jsonl'));
  const allAliases = readLines<Alias>(path.join(out, 'aliases.jsonl'));
  const changing = new Set(allAliases.filter(({ state }) => state === 'archived').map(({ row }) => row));
  // So can the address of a row that loses one of its old slugs.
  const offered = givenBy(allRows, allAliases);
  for (const { row, crawler } of archivedRows(root)) if (withoutGiven(row, crawler, offered) !== row) changing.add(rowKey(row));
  const before = evaluate(root, registry, active, NOTHING, offered.slugs, changing);
  const free = (slugs: readonly string[]): boolean => slugs.every((slug) => /^[-N]+$/u.test(before.unresolved.get(slug) ?? ''));
  // The crawlers may have run since the plan: a posting that came back, or a slug someone owns by now, needs nothing.
  const named = allRows.filter(({ crawler, entry }) => namesEmployer(entry) && crawlers.has(crawler));
  let rows = named.filter(({ crawler, slugs, entry }) => free(slugs) && known.find(entry, crawler).length === 0);
  const still = new Map([...rowsWithRoutes(root, allAliases.filter(({ slugs }) => free(slugs)))]
    .filter(({ after }) => after).map(({ alias, after }) => [alias, after!]));
  let aliases = [...still.keys()];
  const noLongerNeeded = { rows: named.length - rows.length, aliases: allAliases.length - aliases.length };
  const leftOut = { rows: 0, aliases: 0 };
  for (let round = 1; ; round++) {
    const redirected = redirectedToOpen(root, aliases.filter(({ state }) => state === 'active').map((alias) => still.get(alias)!));
    const moved = new Set([...rows, ...aliases].flatMap(({ slugs }) => slugs));
    const after = evaluate(root, registry, active, additionsOf(rows, aliases), moved, changing);
    const result: Record<string, number> = {};
    const failures: string[] = [];
    let pages = 0;
    for (const slug of rows.flatMap(({ slugs }) => slugs)) {
      const outcome = after.outcomes.get(slug);
      pages += outcome?.byAdded ? outcome.byAdded.split(' ').length : 0;
      // The other languages had no posting before (`free`) and keep the page they have.
      tally(result, !outcome?.byAdded ? 'no page' : /[XN]/u.test(outcome.state) ? 'own page in some languages' : 'own page in every language');
      if (!outcome?.byAdded) failures.push(slug);
    }
    for (const alias of aliases) {
      for (const slug of alias.slugs) {
        const reason = aliasRefusal(alias, slug, after.outcomes.get(slug), redirected);
        tally(result, reason || (alias.state === 'active' ? 'redirected to the open posting' : 'page of its archived posting'));
        if (reason) failures.push(slug);
      }
    }
    const changed = changedPages(before, after, moved);
    const report = {
      rows: { rows: rows.length, slugs: rows.flatMap(({ slugs }) => slugs).length, pages, mb: megabytes(rows), noLongerNeeded: noLongerNeeded.rows, noEmployer: allRows.length - named.length, leftOut: leftOut.rows },
      aliases: { rows: aliases.length, slugs: aliases.flatMap(({ slugs }) => slugs).length, addresses: aliases.flatMap(({ routes }) => routes).length, mb: megabytes(aliases), noLongerNeeded: noLongerNeeded.aliases, leftOut: leftOut.aliases },
      result, slugsChecked: before.pages.size, otherPagesChanged: changed.length,
    };
    fs.writeFileSync(path.join(out, 'applied.json'), JSON.stringify(report, null, 2));
    console.log(`APPLIED ${JSON.stringify(report)}`);
    if (changed.length === 0 && failures.length === 0) break;

    // Leave out every addition that names one of those slugs, and judge the others again.
    const wrong = new Set([...changed, ...failures]);
    const harmless = (row: Row, slugs: readonly string[]): boolean => ![...slugs, ...expiredJobSlugVariants(row as never)].some((slug) => wrong.has(slug));
    const [keptRows, keptAliases] = [rows.filter(({ entry, slugs }) => harmless(entry, slugs)), aliases.filter((alias) => harmless(still.get(alias)!, alias.slugs))];
    if (round === MAX_ROUNDS || keptRows.length + keptAliases.length === rows.length + aliases.length) {
      throw new Error(`[recover-unowned] nothing was written: ${changed.length} other pages change (${changed.slice(0, 5)}), ${failures.length} slugs without their page (${failures.slice(0, 5)})`);
    }
    leftOut.rows += rows.length - keptRows.length;
    leftOut.aliases += aliases.length - keptAliases.length;
    log('round', round, 'left out rows', leftOut.rows, 'and slugs of rows', leftOut.aliases, 'for', [...wrong].slice(0, 20).join(' '));
    [rows, aliases] = [keptRows, keptAliases];
  }
  writeAdditions(root, rows, aliases, write);
  log(write ? 'written' : 'every file checked, nothing written');
}

/**
 * Writes the rows and the appended slugs, all or none: every file is built and
 * checked in a folder of its own, and moves into place once all of them are right.
 * Without `write` it stops there.
 */
export function writeAdditions(root: string, rows: readonly NewRow[], aliases: readonly Alias[], write: boolean): void {
  const routesOf = (state: PostingState, crawler: string) => new Map(
    aliases.filter((alias) => alias.state === state && alias.crawler === crawler).map((alias) => [alias.row, alias.routes]),
  );
  /** `list` with the slugs appended; throws unless each addition finds its one row and changes nothing else. */
  const append = (list: readonly Row[], state: PostingState, crawler: string): Row[] => {
    const routes = routesOf(state, crawler);
    let found = 0;
    const next = list.map((row) => {
      const extra = routes.get(rowKey(row));
      if (!extra) return row;
      found++;
      const changed = withRoutes(row, state, extra);
      if (!changed) throw new Error(`[recover-unowned] nothing was written: ${crawler} ${rowKey(row)} cannot take ${extra}`);
      return changed;
    });
    if (found !== routes.size) throw new Error(`[recover-unowned] nothing was written: ${crawler} has ${found} rows for ${routes.size} additions`);
    return next;
  };

  const given = givenBy(rows, aliases);
  const losing = new Set<string>();
  for (const { row, crawler } of archivedRows(root)) if (withoutGiven(row, crawler, given) !== row) losing.add(crawler);

  const staging = path.join(root, 'data/jobs/.recover-staging');
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    for (const dir of [ACTIVE, EXPIRED]) fs.mkdirSync(path.join(staging, dir), { recursive: true });
    const [from, dir] = [path.join(root, EXPIRED), path.join(staging, EXPIRED)];
    for (const crawler of new Set([...[...rows, ...aliases.filter(({ state }) => state === 'archived')].map((item) => item.crawler), ...losing])) {
      const added = rows.filter((row) => row.crawler === crawler).map(({ entry }) => entry);
      const names = (listExpiredSliceFiles(crawler, { dir: from }) as Array<{ name: string }>).map(({ name }) => name);
      for (const name of names) fs.copyFileSync(path.join(from, name), path.join(dir, name));
      const shards = readExpiredSliceShards(crawler, { dir }) as Array<{ rows: Row[]; index: number }>;
      const existing = append(shards.flatMap((shard) => shard.rows).map((row) => withoutGiven(row, crawler, given)), 'archived', crawler);
      // `shards` tells the writer which file holds each row.
      writeExpiredSliceRows(crawler, [...existing, ...added], { dir, existing: shards });
      const written = readExpiredSliceShards(crawler, { dir }).flatMap((shard: { rows: Row[] }) => shard.rows);
      assertOnlyAdded(existing, written, added, crawler);
      // The writer never drops a file. Were it to, the one in the site would keep its rows, twice there.
      const lost = names.filter((name) => !fs.existsSync(path.join(dir, name)));
      if (lost.length > 0) throw new Error(`[recover-unowned] nothing was written: ${lost} would stay next to the files that replace it`);
    }
    for (const crawler of new Set(aliases.filter(({ state }) => state === 'active').map((alias) => alias.crawler))) {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, ACTIVE, `${crawler}.json`), 'utf8'));
      const next = append(Array.isArray(parsed) ? parsed : parsed.jobs, 'active', crawler);
      const file = path.join(staging, ACTIVE, `${crawler}.json`);
      writeJsonAtomic(file, Array.isArray(parsed) ? next : { ...parsed, jobs: next });
      const written = JSON.parse(fs.readFileSync(file, 'utf8'));
      assertOnlyAdded(next, Array.isArray(written) ? written : written.jobs, [], crawler);
    }
    if (!write) return;
    for (const folder of [ACTIVE, EXPIRED]) {
      for (const name of fs.readdirSync(path.join(staging, folder))) fs.renameSync(path.join(staging, folder, name), path.join(root, folder, name));
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const option = (name: string, fallback = ''): string => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const root = process.cwd();
  const out = path.resolve(option('out', 'recover-out'));
  fs.mkdirSync(out, { recursive: true });
  const stage = option('stage');
  if (stage === 'wanted') runWanted(root, out);
  else if (stage === 'history') runHistory(root, out, option('wanted'), option('shard', '0/1'));
  else if (stage === 'plan') runPlan(root, out, option('wanted'), option('found'));
  else if (stage === 'pick') {
    const always = option('always');
    runPick(out, Number(option('max-mb', String(DEFAULT_MAX_MB))), new Set(always ? fs.readFileSync(always, 'utf8').split('\n').filter(Boolean) : []));
  } else if (stage === 'apply') runApply(root, out, process.argv.includes('--write'));
  else throw new Error('--stage must be wanted, history, plan, pick or apply');
}
