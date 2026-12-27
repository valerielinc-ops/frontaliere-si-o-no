// A small site with archived postings only, and the real jobs SEO plugin over it.
import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

import { expiredLedgerComparisonFile, type ExpiredLedgerComparison } from '../../build-plugins/shared/expiredArchiveLedger';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../../build-plugins/shared/trafficEvidenceFilter';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const NOW = Date.UTC(2026, 11, 1, 12);
const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();

export type Sweep = {
  ledger?: boolean;
  /** Ledger of an earlier build. */
  previous?: string;
  locale?: string;
  /** Postings closed long ago; one more, `fresh`, closed last week. */
  names?: string[];
  /** Postings of the archive that are open again. */
  open?: string[];
  /** Of `open`, those published again under other addresses: the ones of `posting` are former ones. */
  moved?: string[];
  /** Of `names`, those closed since yesterday, and published after the others. */
  closed?: string[];
  /** Of `names`, those with their Italian slug in every language once: the German posting took the Italian page. */
  shared?: string[];
  /** Addresses with impressions in Search Console. */
  impressed?: string[];
  /** Addresses with visits, but no impressions. */
  visited?: string[];
  /** An archive file that is not JSON, next to the good one. */
  broken?: boolean;
  /** A checkout without the archive of the crawlers. */
  missing?: boolean;
  /** Of `names`, those with another text, and those with none. */
  edited?: string[];
  undescribed?: string[];
  /** Of `names`, those in data/expired-jobs.json, whose addresses in one language get copies in the others. */
  assembled?: string[];
  /** Other fields of a posting, archived or open. */
  fields?: Record<string, object>;
  /** Section of a posting's addresses in the registry, when it is not the record's. */
  registryCanton?: Record<string, string>;
  /** Posting whose German page the registry also gives to another posting. */
  borrowed?: Record<string, string>;
  cap?: string;
  env?: Record<string, string>;
  /** Manifest of the build before this one. */
  previousManifest?: string;
  /**
   * Leaves out what no archive page depends on and costs most of the time: the
   * events near each city hub, minifying, the digests of the renderer sources
   * and all but a few municipalities per canton (one empty hub each).
   * 'minified' keeps the pages as they are published.
   */
  lean?: boolean | 'minified';
  /** What the rest of the build does over the same site, after the jobs plugin. */
  then?: (site: string) => Promise<void>;
};

function readTree(dir: string, base = dir, tree: Record<string, string> = {}): Record<string, string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) readTree(file, base, tree);
    else tree[path.relative(base, file)] = fs.readFileSync(file, 'utf8');
  }
  return tree;
}

function posting(name: string) {
  const byLocale = <T>(value: (loc: string) => T) => Object.fromEntries(LOCALES.map((loc) => [loc, value(loc)]));
  return {
    id: `${name}-posting`, url: `https://example.invalid/jobs/${name}`, slug: `it-sachbearbeitung-${name}-bern`,
    title: `Sachbearbeitung ${name}`, slugByLocale: byLocale((loc) => `${loc}-sachbearbeitung-${name}-bern`),
    previousSlugsByLocale: byLocale((loc) => [`${loc}-stelle-${name}-bern`]),
    company: 'Beispiel Verwaltung AG', companyKey: 'beispiel-verwaltung', location: 'Bern', canton: 'BE',
    description: `Die Verwaltung sucht eine erfahrene Fachperson für die Sachbearbeitung im Team ${name}.`,
    sourceIdentity: `url:https://example.invalid/jobs/${name}`,
  };
}

export async function sweep(root: string, { ledger, previous, locale = 'de', names = ['alfa', 'bravo'], open = [], moved = [], closed = [], shared = [], impressed = [], visited = [], broken = false, missing = false, edited = [], undescribed = [], assembled = [], fields = {}, registryCanton = {}, borrowed = {}, cap = '0', env = {}, previousManifest, lean = false, then }: Sweep) {
  const site = fs.mkdtempSync(path.join(root, 'site-'));
  const data = path.join(site, 'data');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const log = vi.spyOn(console, 'log');
  const warn = vi.spyOn(console, 'warn');
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(path.join(site, 'dist'));
    fs.symlinkSync(path.resolve('scripts'), path.join(site, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(site, 'dist', 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'evidence-index.json'), JSON.stringify({
      windowDays: 90,
      gsc: { pages: Object.fromEntries([...Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, i) => `/impressed-${i}/`), ...impressed].map((page) => [page, 1])) },
      ga4: { pages: Object.fromEntries(visited.map((page) => [page, 1])) },
    }));
    const records = [...names, 'fresh'].map((name) => {
      const record = posting(name);
      const description = undescribed.includes(name) ? '' : `${record.description}${edited.includes(name) ? ' Teilzeit möglich.' : ''}`;
      return { name, row: { ...record, description, ...(closed.includes(name) ? { datePosted: daysAgo(10) } : {}), expiredAt: daysAgo(closed.includes(name) ? 1 : name === 'fresh' ? 5 : 120), ...fields[name] } };
    });
    for (const { name, row } of records) {
      if (shared.includes(name)) for (const loc of LOCALES) if (loc !== 'it') row.previousSlugsByLocale[loc].push(row.slugByLocale.it);
    }
    const rows = records.map(({ row }) => row);
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(open.map((name) => {
      const { sourceIdentity: _, ...first } = posting(name);
      const job = moved.includes(name) ? {
        ...first,
        slug: `${first.slug}-neu`,
        slugByLocale: Object.fromEntries(LOCALES.map((loc) => [loc, `${first.slugByLocale[loc]}-neu`])),
        previousSlugsByLocale: Object.fromEntries(LOCALES.map((loc) => [loc, [first.slugByLocale[loc]]])),
      } : first;
      // Long enough for the sitemap: the archived postings then suggest it.
      return { ...job, description: `${job.description} ${'Sie bearbeiten Anträge, beraten Kundinnen und Kunden und führen Akten. '.repeat(8)}`, postedDate: daysAgo(1), crawledAt: daysAgo(0), addressLocality: 'Bern', postalCode: '3011', ...fields[name] };
    })));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify(records.filter(({ name }) => assembled.includes(name)).map(({ row }) => row)));
    fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify(records.filter(({ name }) => !assembled.includes(name)).map(({ row }) => row)));
    if (broken) fs.writeFileSync(path.join(slices, 'torn.json'), '[{');
    if (missing) fs.rmSync(slices, { recursive: true });
    const registry: Record<string, Record<string, string>> = Object.fromEntries(records.flatMap(({ name, row }) => LOCALES.flatMap((loc) => (
      [row.slugByLocale[loc], ...row.previousSlugsByLocale[loc]].map((slug: string) => [slug, {
        [loc]: buildCanonicalJobDetailPath(loc, registryCanton[name] ?? 'BE', loc === 'de' && borrowed[name] ? { ...posting(borrowed[name]), ...fields[borrowed[name]] }.slugByLocale.de : slug),
      }])
    ))));
    for (const { it: italian, de: german } of shared.map((name) => posting(name).slugByLocale)) {
      registry[italian] = Object.fromEntries(LOCALES.map((loc) => [loc, buildCanonicalJobDetailPath(loc, 'BE', italian)]));
      registry[german].it = registry[italian].it;
    }
    writeAllKnownJobSlugs(registry, site);
    if (previousManifest) {
      fs.mkdirSync(path.join(site, '.cache', 'incremental-manifest-prev'), { recursive: true });
      fs.copyFileSync(previousManifest, path.join(site, '.cache', 'incremental-manifest-prev', `${locale}.jsonl`));
    }
    vi.resetModules();
    // As the published build: an agent's shell has it set, and some plugins then do nothing.
    vi.stubEnv('FAST_BUILD', undefined);
    vi.stubEnv('BUILD_LOCALE', locale);
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', cap);
    if (ledger) vi.stubEnv('EXPIRED_ARCHIVE_LEDGER', '1');
    if (previous) vi.stubEnv('EXPIRED_ARCHIVE_LEDGER_PREVIOUS', previous);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    if (env.INCREMENTAL_MANIFEST) {
      // The manifest fingerprints the renderer: sources and assets of the repo.
      for (const name of ['build-plugins', 'index.css', 'vite.config.ts']) fs.symlinkSync(path.resolve(name), path.join(site, name));
      fs.mkdirSync(path.join(site, 'public', 'assets'), { recursive: true });
      for (const name of ['assets/seo-static.css', 'assets/bridge.css', 'assets/logo.svg', 'favicon.ico', 'favicon.svg']) fs.writeFileSync(path.join(site, 'public', name), name);
    }
    if (lean) {
      if (lean === true) vi.stubEnv('JOBS_SEO_SKIP_MINIFY', '1');
      vi.doMock('../../build-plugins/shared/jobEventsCrosslink', async (original) => ({ ...await original<object>(), nearbyEventsBlockForJobPage: () => '' }));
      vi.doMock('../../build-plugins/shared/incrementalHtmlReuse.mjs', async (original) => ({ ...await original<object>(), computeJobsSeoEmitterFingerprints: () => ({ 'active-job': 'lean', 'expired-soft-landing': 'lean' }), computeJobsSeoRenderDataDigest: () => 'lean' }));
      vi.doMock('../../build-plugins/shared/cantonCities', async (original) => {
        const real = await original<typeof import('../../build-plugins/shared/cantonCities')>();
        const kept = new Set(['bern', 'lugano', 'zurich']);
        return { ...real, getCantonCities: (canton: string) => real.getCantonCities(canton).filter((city, index) => index < 2 || kept.has(real.normalizeCitySlug(city))) };
      });
    }
    // The jobs plugin waits for these two.
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(site).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(site).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(site).closeBundle as () => Promise<void>)();
    await then?.(site);
    const file = path.join(site, '.cache', 'expired-ledger', `${locale}.jsonl`);
    const comparisonFile = expiredLedgerComparisonFile(file);
    const comparison = fs.existsSync(comparisonFile) ? JSON.parse(fs.readFileSync(comparisonFile, 'utf8')) as ExpiredLedgerComparison : null;
    const printed = log.mock.calls.map(([line]) => String(line));
    return {
      tree: readTree(path.join(site, 'dist')),
      file,
      manifest: path.join(site, '.cache', 'incremental-manifest', `${locale}.jsonl`),
      list: path.join(site, '.cache', 'expired-archive-lists', `${locale}.txt`),
      comparison,
      lines: printed.filter((line) => line.startsWith('[expired-ledger]')).join('\n'),
      archive: [...printed, ...warn.mock.calls.map(([line]) => String(line))].filter((line) => line.includes('[expired-archive]')).join('\n'),
    };
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (lean) for (const name of ['jobEventsCrosslink', 'incrementalHtmlReuse.mjs', 'cantonCities']) vi.doUnmock(`../../build-plugins/shared/${name}`);
  }
}
