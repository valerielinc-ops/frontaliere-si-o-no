// @vitest-environment node
//
// Issue #4079 — "404-risk: URLs that would return a GitHub Pages 404".
//
// The audit compares the LIVE apex sitemap against the LIVE shard repos' git
// trees. Those are two different publication channels: a shard is live the
// instant push-section-shard.sh force-pushes it, the apex sitemap only once
// deploy-publish.yml's actions/deploy-pages finishes. The deploy is not atomic
// across ~110 repos, so the two sides can be from different deploys — and then
// "this URL is missing from the shard tree" is not evidence of a 404.
//
// Measured 2026-08-05 over five consecutive daily runs: 32 · 0 · 0 · 97 · 0
// offenders, none persisting into the next run, and 5/5 sampled offenders from
// the 97-run returning HTTP 200 live. The 32-offender run was entirely
// `…/2026-07` month-scoped URLs — a July sitemap against August shard trees.
//
// These tests pin the classification and, just as importantly, its BOUND: a
// shard that has stopped publishing must fail the audit rather than have its
// URLs deferred as skew forever.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — runtime-neutral Worker helper has no separate declarations.
import {
  SECTION_TREE_FANOUT_SECTIONS,
  legacyTicinoTreeBucket,
  sectionTreeBucket,
  sectionUsesHashFanout,
  ticinoTreeBucket,
} from '../infra/cloudflare-worker/ticino-tree-bucket.js';
import { SECTION_LEGACY_TI } from '../build-plugins/shared/cantonResolvers.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = readFileSync(resolve(ROOT, 'scripts/audit-404-risk.mjs'), 'utf-8');
const PUBLISH_WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/deploy-publish.yml'), 'utf-8');
const HEARTBEAT_SCRIPT = readFileSync(resolve(ROOT, 'scripts/lib/heartbeat-section-shard.sh'), 'utf-8');

/**
 * The module runs `main()` on import, so the pure helpers are exercised through
 * a rebuilt copy of their source rather than by importing the script.
 */
function loadHelpers(env: Record<string, string> = {}) {
  const pick = (name: string) => {
    const start = SCRIPT.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`helper ${name} not found in audit-404-risk.mjs`);
    // Brace-match from the first `{` after the signature.
    let i = SCRIPT.indexOf('{', start);
    let depth = 0;
    for (; i < SCRIPT.length; i++) {
      if (SCRIPT[i] === '{') depth++;
      else if (SCRIPT[i] === '}' && --depth === 0) return SCRIPT.slice(start, i + 1);
    }
    throw new Error(`unbalanced braces extracting ${name}`);
  };
  const constBlock = (name: string) => {
    const start = SCRIPT.indexOf(`const ${name} =`);
    if (start < 0) throw new Error(`const ${name} not found`);
    const end = SCRIPT.indexOf('\n\n', start);
    return SCRIPT.slice(start, end < 0 ? undefined : end);
  };

    const slugs = JSON.parse(readFileSync(resolve(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf-8'));
    const src = `
    const SECTION_SLUGS = ${JSON.stringify(slugs)};
    const SECTION_BY_LOCALE = ${JSON.stringify(SECTION_LEGACY_TI)};
    const utf8Encoder = new TextEncoder();
    const SECTION_TREE_FANOUT_SECTIONS = ${JSON.stringify(SECTION_TREE_FANOUT_SECTIONS)};
    ${sectionTreeBucket.toString()}
    ${sectionUsesHashFanout.toString()}
    ${legacyTicinoTreeBucket.toString()}
    const process = { env: ${JSON.stringify(env)} };
    const log = () => {};
    const fetchText = async () => { throw new Error('offline'); };
    const HOST = 'https://frontaliereticino.ch';
    const flatString = (value) => value;
    const slugifyCompanyName = (name) => String(name || '').toLowerCase()
      .normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').trim();
    ${pick('localeOf')}
    ${pick('normPath')}
    ${constBlock('LOCALE_PREFIX')}
    ${constBlock('JOB_CANON_CDN_BASE')}
    ${pick('isValidJobCanonBuildId')}
    ${pick('lowerSegment')}
    ${pick('jobCanonV2ShardKey')}
    ${pick('jobCanonV2MapUrl')}
    ${pick('isLocaleCanonicalJobDetail')}
    ${pick('jobCanonAliasTarget')}
    ${pick('jobCanonAliasCandidate')}
    ${pick('recoverJobCanonAliases')}
    ${pick('treeEntryToRoute')}
    ${pick('extractAlternateHrefs')}
    ${constBlock('SECTION_BY_ROUTE_PREFIX')}
    ${pick('shardOwnerOf')}
    ${pick('ownerGeneration')}
    ${pick('classifyOffender')}
    ${pick('splitByGeneration')}
    ${pick('sourceAssembledAtForCompany')}
    ${pick('isSourceSnapshotNewer')}
    ${pick('isUnservedHubLink')}
    ${pick('splitHubOffenders')}
    ${constBlock('SHARD_MAX_AGE_H')}
    ${pick('generationSummary')}
    return { treeEntryToRoute, extractAlternateHrefs, shardOwnerOf, classifyOffender, splitByGeneration, isUnservedHubLink, splitHubOffenders, generationSummary, jobCanonAliasTarget, jobCanonV2ShardKey, jobCanonV2MapUrl, recoverJobCanonAliases };
  `;
  // eslint-disable-next-line no-new-func
  return new Function(src)() as {
    extractAlternateHrefs: (xml: string) => string[];
    treeEntryToRoute: (entry: string, section?: string | null, loc?: string | null, fannedSections?: Set<string>) => string;
    shardOwnerOf: (p: string) => { kind: string; section?: string; loc: string };
    classifyOffender: (p: string, gen: unknown) => string;
    splitByGeneration: (paths: string[], gen: unknown) => { unserved: string[]; skew: string[] };
    isUnservedHubLink: (builderUrl: string, expectedUrl: string, resolves: (path: string) => boolean) => boolean;
    splitHubOffenders: (
      offenders: Array<Record<string, unknown>>,
      deployedSitemapPaths: Set<string>,
      sourceAssembledAtByCompany: Map<string, string>,
      deployedAt: string | null,
      generation: unknown,
    ) => { unserved: Array<Record<string, unknown>>; publishSkew: Array<Record<string, unknown>>; sourceSkew: Array<Record<string, unknown>> };
    generationSummary: (gen: unknown, now?: number) => {
      apexSha: string | null;
      apexAt: string | null;
      shardsTotal: number;
      shardsSameGeneration: number;
      offGeneration: Array<{ shard: string }>;
      staleShards: Array<{ shard: string; ageHours: number }>;
    };
    jobCanonAliasTarget: (alias: string, locale: string) => string | null;
    jobCanonV2ShardKey: (slug: string) => string;
    jobCanonV2MapUrl: (buildId: string, bucket: string) => string | null;
    recoverJobCanonAliases: (
      offenders: string[],
      served: Set<string>,
      mapsByBucket: Map<string, Record<string, unknown>>,
    ) => {
      recovered: Array<{ source: string; locale: string; slug: string; target: string; bucket: string }>;
      remaining: string[];
    };
  };
}

const APEX = 'b4ece24cbb661929f597d667fe3a507a5aa1c8ee';

describe('job-canon v2 alias recovery — bounded and fail-closed', () => {
  const source = '/en/find-jobs-zurich/flexible-aushilfe-tally-weijl-winterthur';
  const target = '/en/find-jobs-zurich/flexible-assistance-tally-weijl-winterthur';
  const slug = 'flexible-aushilfe-tally-weijl-winterthur';

  it('validates the alias against the request locale', () => {
    const { jobCanonAliasTarget } = loadHelpers();

    expect(jobCanonAliasTarget(target, 'en')).toBe(target);
    expect(jobCanonAliasTarget(target, 'de')).toBeNull();
    expect(jobCanonAliasTarget('/en/find-jobs-zurich//wrong', 'en')).toBeNull();
    expect(jobCanonAliasTarget('/de/jobs-in-unknown/job/', 'de')).toBeNull();
    expect(jobCanonAliasTarget('/de/grenzgaenger-artikel/job/', 'de')).toBeNull();
    expect(jobCanonAliasTarget('/en/../de/other', 'en')).toBeNull();
    expect(jobCanonAliasTarget('https://example.test/en/other', 'en')).toBeNull();
  });

  it('recovers only an alias whose destination is already served', () => {
    const { jobCanonV2ShardKey, recoverJobCanonAliases } = loadHelpers();
    const bucket = jobCanonV2ShardKey(slug);
    const maps = new Map([[bucket, { [slug]: { alias: { en: target } } }]]);

    expect(recoverJobCanonAliases([source], new Set([target]), maps)).toEqual({
      recovered: [{ source, locale: 'en', slug, target, bucket }],
      remaining: [],
    });
    expect(recoverJobCanonAliases([source], new Set(), maps)).toEqual({
      recovered: [],
      remaining: [source],
    });
  });

  it.each([
    ['/de/jobs-im-aargau/old-slug/', '/de/jobs-in-zug/new-slug/', { alias: { de: '/de/jobs-in-zug/new-slug/' } }],
    ['/de/jobs-im-tessin/old-slug/', '/de/jobs-im-wallis/old-slug/', { de: '/de/jobs-im-wallis' }],
    ['/de/jobs-im-jura/old-slug/', '/de/jobs-im-thurgau/new-slug/', { alias: { de: '/de/jobs-im-thurgau/new-slug/' } }],
  ] as const)('recovers %s when %s is served', (source, target, entry) => {
    const { jobCanonV2ShardKey, recoverJobCanonAliases } = loadHelpers();
    const slug = 'old-slug';
    const bucket = jobCanonV2ShardKey(slug);
    const maps = new Map([[bucket, { [slug]: entry }]]);

    const servedTarget = target.replace(/\/$/, '');
    expect(recoverJobCanonAliases([source], new Set([servedTarget]), maps)).toEqual({
      recovered: [{ source, locale: 'de', slug, target: servedTarget, bucket }],
      remaining: [],
    });
    expect(recoverJobCanonAliases([source], new Set(), maps)).toEqual({
      recovered: [],
      remaining: [source],
    });
  });

  it('keeps a cross-locale job-section prefix in the offender set', () => {
    const { recoverJobCanonAliases, jobCanonV2ShardKey } = loadHelpers();
    const source = '/en/jobs-im-tessin/old-slug';
    const target = '/en/find-jobs-ticino/new-slug';
    const slug = 'old-slug';
    const bucket = jobCanonV2ShardKey(slug);
    const maps = new Map([[bucket, { [slug]: { alias: { en: target } } }]]);

    expect(recoverJobCanonAliases([source], new Set([target]), maps)).toEqual({
      recovered: [],
      remaining: [source],
    });
  });

  it('keeps a served non-job target in the offender set', () => {
    const { recoverJobCanonAliases, jobCanonV2ShardKey } = loadHelpers();
    const source = '/en/find-jobs-ticino/old-slug';
    const target = '/en/company/acme';
    const slug = 'old-slug';
    const bucket = jobCanonV2ShardKey(slug);
    const maps = new Map([[bucket, { [slug]: { alias: { en: target } } }]]);

    expect(recoverJobCanonAliases([source], new Set([target]), maps)).toEqual({
      recovered: [],
      remaining: [source],
    });
  });

  it('keeps the offender when the marker/map/network lookup is unavailable', () => {
    const { recoverJobCanonAliases, jobCanonV2ShardKey } = loadHelpers();
    const bucket = jobCanonV2ShardKey(slug);
    const served = new Set([target]);

    expect(recoverJobCanonAliases([source], served, new Map())).toEqual({
      recovered: [],
      remaining: [source],
    });
    expect(SCRIPT).toContain("status: 'marker-unavailable'");
    expect(SCRIPT).toContain('mapsUnavailable');
    expect(bucket).toMatch(/^[0-9a-f]{3}$/);
  });

  it('does not exempt IT offenders', () => {
    const { recoverJobCanonAliases, jobCanonV2ShardKey } = loadHelpers();
    const italianSource = '/cerca-lavoro-zurigo/flexible-aushilfe-tally-weijl-winterthur';
    const italianTarget = '/cerca-lavoro-zurigo/flexible-assistenza-tally-weijl-winterthur';
    const maps = new Map([[
      jobCanonV2ShardKey(slug),
      { [slug]: { alias: { it: italianTarget } } },
    ]]);

    expect(recoverJobCanonAliases([italianSource], new Set([italianTarget]), maps)).toEqual({
      recovered: [],
      remaining: [italianSource],
    });
  });

  it('uses the immutable release marker and deduplicates bounded v2 bucket requests', () => {
    const { jobCanonV2MapUrl } = loadHelpers();

    expect(jobCanonV2MapUrl('1795023342371', 'abc'))
      .toBe('https://cdn.frontaliereticino.ch/job-canon/releases/1795023342371/v2/abc.json');
    expect(jobCanonV2MapUrl('invalid', 'abc')).toBeNull();
    expect(SCRIPT).toContain('/cdn-build-id.txt');
    expect(SCRIPT).toContain('const buckets = [...new Set(candidates.map(({ bucket }) => bucket))];');
    expect(SCRIPT).toContain('JOB_CANON_ALIAS_MAX_BUCKETS');
    expect(SCRIPT).toContain('mapPool(buckets, JOB_CANON_ALIAS_MAX_CONCURRENCY');
  });
});

describe('deployed sitemap inventory — locale alternates are part of the set', () => {
  it('extracts xhtml alternate hrefs without changing the <loc> coverage count', () => {
    const { extractAlternateHrefs } = loadHelpers();
    expect(extractAlternateHrefs(`
      <url><loc>https://frontaliereticino.ch/cerca-lavoro-ticino/</loc>
      <xhtml:link rel="alternate" hreflang="de" href="https://frontaliereticino.ch/de/jobs-im-tessin/" />
      <xhtml:link rel="alternate" hreflang="fr" href="https://frontaliereticino.ch/fr/trouver-emploi-tessin/" /></url>
    `)).toEqual([
      'https://frontaliereticino.ch/de/jobs-im-tessin/',
      'https://frontaliereticino.ch/fr/trouver-emploi-tessin/',
    ]);
  });
});

describe('treeEntryToRoute — Ticino physical fan-out maps to public routes', () => {
  const { treeEntryToRoute } = loadHelpers();
  const wrongMuratoreBucket = ticinoTreeBucket('muratore') === '00' ? '01' : '00';

  it('removes the storage bucket for Italian and localized Ticino section shards', () => {
    expect(treeEntryToRoute(
      `cerca-lavoro-ticino/_tree/${ticinoTreeBucket('muratore')}/muratore/index.html`,
      'ticino',
      'it',
    )).toBe('/cerca-lavoro-ticino/muratore');
    expect(treeEntryToRoute(
      `en/find-jobs-ticino/_tree/${ticinoTreeBucket('muller-amp-8211-bautischler')}/muller-amp-8211-bautischler/index.html`,
      'ticino',
      'en',
    )).toBe('/en/find-jobs-ticino/muller-amp-8211-bautischler');
    expect(treeEntryToRoute(
      `de/jobs-im-tessin/_tree/${ticinoTreeBucket('Ir-Job-123')}/Ir-Job-123/index.html`,
      'ticino',
      'de',
    )).toBe('/de/jobs-im-tessin/Ir-Job-123');
    expect(treeEntryToRoute(
      `de/jobs-im-tessin/_tree/${ticinoTreeBucket('direct-page.html')}/direct-page.html`,
      'ticino',
      'de',
    )).toBe('/de/jobs-im-tessin/direct-page');
    expect(treeEntryToRoute(
      'en/find-jobs-ticino/_tree/fo/foo/index.html',
      'ticino',
      'en',
    )).toBe('/en/find-jobs-ticino/foo');
  });

  it('leaves section roots and non-Ticino trees unchanged', () => {
    expect(treeEntryToRoute('fr/trouver-emploi-tessin/index.html', 'ticino', 'fr'))
      .toBe('/fr/trouver-emploi-tessin');
    expect(treeEntryToRoute(
      'en/find-jobs-ticino/_tree/mu/example/index.html',
      'argovia',
      'en',
    )).toBe('/en/find-jobs-ticino/_tree/mu/example');
    expect(treeEntryToRoute(
      `cerca-lavoro-ticino/_tree/${wrongMuratoreBucket}/muratore/index.html`,
      'ticino',
      'it',
    )).toBe(`/cerca-lavoro-ticino/_tree/${wrongMuratoreBucket}/muratore`);
  });
});

describe('treeEntryToRoute — Zurich physical fan-out maps to public routes', () => {
  const { treeEntryToRoute } = loadHelpers();
  const wrongBucket = sectionTreeBucket('muratore') === '00' ? '01' : '00';

  it('removes the storage bucket for localized Zurich section shards', () => {
    expect(treeEntryToRoute(
      `de/jobs-in-zurich/_tree/${sectionTreeBucket('muratore')}/muratore/index.html`,
      'zurigo',
      'de',
    )).toBe('/de/jobs-in-zurich/muratore');
  });

  it('leaves an unrelated Zurich bucket as a real missing route', () => {
    expect(treeEntryToRoute(
      `de/jobs-in-zurich/_tree/${wrongBucket}/muratore/index.html`,
      'zurigo',
      'de',
    )).toBe(`/de/jobs-in-zurich/_tree/${wrongBucket}/muratore`);
  });
});

describe('treeEntryToRoute — runtime registry sections map to public routes', () => {
  const { treeEntryToRoute } = loadHelpers();
  const fannedSections = new Set([...SECTION_TREE_FANOUT_SECTIONS, 'grigioni']);

  it('normalizes a dynamic registry section and keeps unknown sections physical', () => {
    const bucket = sectionTreeBucket('jobs-in-graubuenden');
    expect(treeEntryToRoute(
      `fr/trouver-emploi-grisons/_tree/${bucket}/jobs-in-graubuenden/index.html`,
      'grigioni',
      'fr',
      fannedSections,
    )).toBe('/fr/trouver-emploi-grisons/jobs-in-graubuenden');
    expect(treeEntryToRoute(
      `fr/trouver-emploi-suisse/_tree/${bucket}/jobs-in-graubuenden/index.html`,
      'svizzera',
      'fr',
    )).toBe(`/fr/trouver-emploi-suisse/_tree/${bucket}/jobs-in-graubuenden`);
  });

  it('loads the runtime layout registry before converting section shard entries', () => {
    expect(SCRIPT).toContain('const fannedSections = await sectionTreeLayoutReader.sections({ requireRegistry: true });');
    expect(SCRIPT).toContain('treeEntryToRoute(e, section, loc, fannedSections)');
  });
});

describe('shardOwnerOf — which repo actually serves a path', () => {
  const { shardOwnerOf } = loadHelpers();

  it('attributes a section-shard path to its (section, locale) repo', () => {
    expect(shardOwnerOf('/de/jobs-im-tessin/x')).toEqual({ kind: 'section', section: 'ticino', loc: 'de' });
    expect(shardOwnerOf('/en/find-jobs-aargau/y')).toEqual({ kind: 'section', section: 'argovia', loc: 'en' });
    // IT section paths carry no locale prefix.
    expect(shardOwnerOf('/cerca-lavoro-ticino/z')).toEqual({ kind: 'section', section: 'ticino', loc: 'it' });
  });

  it('attributes a non-section locale path to the locale shard, and IT to the apex', () => {
    expect(shardOwnerOf('/en/border-wait/chiasso-brogeda/2026-07')).toEqual({ kind: 'locale', loc: 'en' });
    expect(shardOwnerOf('/qualcosa/it-only')).toEqual({ kind: 'apex', loc: 'it' });
  });
});

describe('classifyOffender — sound verdict vs snapshot skew', () => {
  const { classifyOffender, splitByGeneration } = loadHelpers();

  const gen = {
    apexSha: APEX,
    shards: {
      en: { sha: 'b4ece24c', at: '2026-08-05T08:46:02Z' }, // same deploy as the apex
      de: { sha: 'aaaaaaaa', at: '2026-08-05T09:10:00Z' }, // a NEWER deploy already pushed
      fr: { sha: 'b4ece24c', at: '2026-08-05T08:45:00Z' },
    },
    sectionShards: {
      ticino: {
        en: { sha: 'b4ece24c', at: '2026-08-05T08:09:50Z' },
        de: { sha: 'aaaaaaaa', at: '2026-08-05T09:05:00Z' },
      },
    },
  };

  it('counts an offender whose shard is on the same deploy as the sitemap', () => {
    expect(classifyOffender('/en/find-jobs-ticino/whatever', gen)).toBe('unserved');
    expect(classifyOffender('/fr/anything-else', gen)).toBe('unserved');
  });

  it('defers an offender whose shard is on a different deploy', () => {
    // Exactly the 2026-08-01 signature: a month-scoped URL from the previous
    // sitemap measured against a shard tree that has already moved on.
    expect(classifyOffender('/de/border-wait/chiasso-brogeda/2026-07', gen)).toBe('publish-skew');
    expect(classifyOffender('/de/jobs-im-tessin/whatever', gen)).toBe('publish-skew');
  });

  it('never excuses an offender when provenance is missing — ambiguity counts as unserved', () => {
    expect(classifyOffender('/de/jobs-im-tessin/x', { ...gen, apexSha: null })).toBe('unserved');
    expect(classifyOffender('/de/jobs-im-tessin/x', { apexSha: APEX, shards: {}, sectionShards: {} })).toBe('unserved');
    // An apex-owned (IT) path has no shard to be skewed against.
    expect(classifyOffender('/qualcosa/it-only', gen)).toBe('unserved');
  });

  it('splits a mixed offender list without losing any entry', () => {
    const paths = [
      '/en/find-jobs-ticino/a',
      '/de/jobs-im-tessin/b',
      '/de/border-wait/x/2026-07',
      '/fr/c',
    ];
    const { unserved, skew } = splitByGeneration(paths, gen);
    expect(unserved).toEqual(['/en/find-jobs-ticino/a', '/fr/c']);
    expect(skew).toEqual(['/de/jobs-im-tessin/b', '/de/border-wait/x/2026-07']);
    expect(unserved.length + skew.length).toBe(paths.length);
  });
});

describe('splitHubOffenders — current crawler data vs deployed pages', () => {
  const generation = {
    apexSha: APEX,
    shards: {},
    sectionShards: { ticino: { de: { sha: 'b4ece24c', at: '2026-10-02T08:00:00Z' } } },
  };

  it('defers a canonical hub absent from the live sitemap only when its source is newer', () => {
    const { splitHubOffenders } = loadHelpers();
    const result = splitHubOffenders(
      [{
        company: 'Città di Locarno',
        locale: 'de',
        builderUrl: '/de/jobs-im-tessin/unternehmen-citta-di-locarno',
        expectedUrl: '/de/jobs-im-tessin/unternehmen-citta-di-locarno',
      }],
      new Set(),
      new Map([['Città di Locarno', '2026-10-02T09:10:46Z']]),
      '2026-10-02T08:00:00Z',
      generation,
    );
    expect(result.sourceSkew).toHaveLength(1);
    expect(result.unserved).toHaveLength(0);
    expect(result.publishSkew).toHaveLength(0);
  });

  it('matches source skew when crawler punctuation differs from the hub sentinel', () => {
    const { splitHubOffenders } = loadHelpers();
    const result = splitHubOffenders(
      [{
        company: 'EOC Ente Ospedaliero Cantonale',
        locale: 'en',
        builderUrl: '/en/find-jobs-ticino/company-eoc-ente-ospedaliero-cantonale',
        expectedUrl: '/en/find-jobs-ticino/company-eoc-ente-ospedaliero-cantonale',
      }],
      new Set(),
      new Map([['EOC – Ente Ospedaliero Cantonale', '2026-10-04T09:29:07Z']]),
      '2026-10-03T16:59:50Z',
      generation,
    );
    expect(result.sourceSkew).toHaveLength(1);
    expect(result.unserved).toHaveLength(0);
    expect(result.publishSkew).toHaveLength(0);
  });

  it('keeps old or ambiguous missing hubs as failures', () => {
    const { splitHubOffenders } = loadHelpers();
    const base = {
      company: 'Old Company',
      locale: 'de',
      builderUrl: '/de/jobs-im-tessin/unternehmen-old-company',
      expectedUrl: '/de/jobs-im-tessin/unternehmen-old-company',
    };
    const result = splitHubOffenders(
      [base, { ...base, company: 'Unknown Company', builderUrl: '/de/jobs-im-tessin/unternehmen-unknown-company', expectedUrl: '/de/jobs-im-tessin/unternehmen-unknown-company' }],
      new Set(),
      new Map([['Old Company', '2026-10-01T08:00:00Z']]),
      '2026-10-02T08:00:00Z',
      generation,
    );
    expect(result.unserved.map((o) => o.company)).toEqual(['Old Company', 'Unknown Company']);
    expect(result.sourceSkew).toHaveLength(0);
  });

  it('never defers a wrong locale prefix as source skew', () => {
    const { splitHubOffenders } = loadHelpers();
    const offGeneration = {
      ...generation,
      sectionShards: { ticino: { de: { sha: 'aaaaaaaa', at: '2026-10-02T08:30:00Z' } } },
    };
    const result = splitHubOffenders(
      [{
        company: 'Città di Locarno',
        locale: 'de',
        builderUrl: '/de/jobs-im-tessin/azienda-citta-di-locarno',
        expectedUrl: '/de/jobs-im-tessin/unternehmen-citta-di-locarno',
      }],
      new Set(),
      new Map([['Città di Locarno', '2026-10-02T09:10:46Z']]),
      '2026-10-02T08:00:00Z',
      offGeneration,
    );
    expect(result.unserved).toHaveLength(1);
    expect(result.publishSkew).toHaveLength(0);
    expect(result.sourceSkew).toHaveLength(0);
  });
});

describe('newsletter hub 404 predicate', () => {
  const { isUnservedHubLink } = loadHelpers();
  const route = '/fr/trouver-emploi-tessin/entreprise-board-international';

  it('does not call a served bridge URL a 404 just because it is intentionally absent from the sitemap', () => {
    const deployedSitemapPaths = new Set<string>();
    const servedPaths = new Set([route]);

    expect(deployedSitemapPaths.has(route)).toBe(false);
    expect(isUnservedHubLink(route, route, (path) => servedPaths.has(path))).toBe(false);
    expect(SCRIPT).toMatch(/if\s*\(!isUnservedHubLink\(url, expected, resolves\)\) continue;/);
    expect(SCRIPT).not.toMatch(/absentFromDeployedSitemap\s*\|\|\s*!resolves\(url\)/);
  });

  it('still flags a missing served route and a wrong builder URL', () => {
    expect(isUnservedHubLink(route, route, () => false)).toBe(true);
    expect(isUnservedHubLink(
      '/fr/trouver-emploi-tessin/company-board-international',
      route,
      () => true,
    )).toBe(true);
  });
});

describe('sitemap inventory completeness', () => {
  it('fails before newsletter hub classification when a child fetch fails', () => {
    const childFailure = SCRIPT.indexOf('failedSitemapChildren.push(child)');
    const guard = SCRIPT.indexOf('if (failedSitemapChildren.length > 0)');
    const newsletterCheck = SCRIPT.indexOf('// ── (B) NEWSLETTER HUB-LINK CORRECTNESS');

    expect(childFailure).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(childFailure);
    expect(guard).toBeLessThan(newsletterCheck);
    expect(SCRIPT.slice(guard, newsletterCheck)).toContain('process.exit(2)');
  });
});

describe('generationSummary — the deferral is bounded, not open-ended', () => {
  const NOW = Date.parse('2026-08-05T10:00:00Z');

  it('reports an off-generation but recently-pushed shard as skew, not stale', () => {
    const { generationSummary } = loadHelpers();
    const s = generationSummary(
      {
        apexSha: APEX,
        shards: { en: { sha: 'aaaaaaaa', at: '2026-08-05T09:30:00Z' } },
        sectionShards: {},
      },
      NOW,
    );
    expect(s.offGeneration.map((r) => r.shard)).toEqual(['locale-en']);
    expect(s.staleShards).toEqual([]);
  });

  it('flags a shard that has stopped publishing — the uri-it class the audit could not see', () => {
    const { generationSummary } = loadHelpers();
    const s = generationSummary(
      {
        apexSha: APEX,
        shards: { en: { sha: 'b4ece24c', at: '2026-08-05T09:50:00Z' } },
        // Failed on every deploy for 3 days behind a ::warning:: in a green run.
        sectionShards: { uri: { it: { sha: 'deadbeef', at: '2026-08-02T06:00:00Z' } } },
      },
      NOW,
    );
    expect(s.shardsSameGeneration).toBe(1);
    expect(s.staleShards.map((r) => r.shard)).toEqual(['uri-it']);
    expect(s.staleShards[0].ageHours).toBeGreaterThan(24);
  });

  it('honours AUDIT_404_SHARD_MAX_AGE_H for a deliberately frozen shard', () => {
    const { generationSummary } = loadHelpers({ AUDIT_404_SHARD_MAX_AGE_H: '96' });
    const s = generationSummary(
      {
        apexSha: APEX,
        shards: {},
        sectionShards: { uri: { it: { sha: 'deadbeef', at: '2026-08-02T06:00:00Z' } } },
      },
      NOW,
    );
    expect(s.staleShards).toEqual([]);
  });
});

describe('publish generation marker verification for build-skipped article shards', () => {
  it('verifies the private marker for all four locales without a GitHub heartbeat or payload push', () => {
    expect(PUBLISH_WORKFLOW).toContain('Verify excluded articolisvizzera IT marker');
    expect(PUBLISH_WORKFLOW).toContain('Verify excluded articolisvizzera marker');
    // The legacy transport (the default without the opt-in variable) has no
    // GitHub writer either: it only records the explicit `paused` state.
    expect(PUBLISH_WORKFLOW).toContain('Record excluded articolisvizzera IT shard state (legacy transport)');
    expect(PUBLISH_WORKFLOW).toContain('Record excluded articolisvizzera shard state (legacy transport)');
    expect(PUBLISH_WORKFLOW).toContain('node --experimental-strip-types scripts/ci/verify-editorial-marker-in-publisher.ts');
    expect(PUBLISH_WORKFLOW).not.toContain('heartbeat-section-shard.sh articolisvizzera');
    expect(PUBLISH_WORKFLOW).not.toContain('order="${order}"$\'\\n\'articolisvizzera');
    expect(PUBLISH_WORKFLOW).toContain('BUILD_EMIT_SKIP=true — excluded from full-replace push');
  });

  it('keeps the heartbeat fail-closed and marker-only', () => {
    expect(HEARTBEAT_SCRIPT).toContain("if [ \"$changed_paths\" != '.shard-source' ]; then");
    expect(HEARTBEAT_SCRIPT).toContain('exit 1');
    expect(HEARTBEAT_SCRIPT).toContain('shard_pat_push "$stage" "$shard_repo" "$refspec" "$label" 0');
    expect(HEARTBEAT_SCRIPT).not.toMatch(/git[^\n]*push[^\n]*(?:\s-f\b|--force)/);
  });

  it('makes non-IT marker verification a hard precondition for shard receipts', () => {
    const pushStart = PUBLISH_WORKFLOW.indexOf('id: push-section-shards-nonit');
    const markerStart = PUBLISH_WORKFLOW.indexOf('- name: Verify excluded articolisvizzera marker');
    const gateStart = PUBLISH_WORKFLOW.indexOf('- name: Require excluded articolisvizzera marker');
    const gateEnd = PUBLISH_WORKFLOW.indexOf('\n      - name:', gateStart + 1);
    const receiptStart = PUBLISH_WORKFLOW.indexOf('- name: Write durable locale shard receipt');
    const markerEnd = PUBLISH_WORKFLOW.indexOf('\n      - name:', markerStart + 1);
    const markerBlock = PUBLISH_WORKFLOW.slice(markerStart, markerEnd);
    const gateBlock = PUBLISH_WORKFLOW.slice(gateStart, gateEnd);

    expect(PUBLISH_WORKFLOW).toContain('id: verify-excluded-articolisvizzera-marker');
    expect(PUBLISH_WORKFLOW).toContain("echo 'articolisvizzera_marker_verified=true' >> \"$GITHUB_OUTPUT\"");
    expect(markerBlock).not.toContain('continue-on-error: true');
    expect(gateBlock).toContain("if: always() && matrix.locale != 'it'");
    expect(gateBlock).toContain('id: require-excluded-articolisvizzera-marker');
    expect(gateBlock).toContain('MARKER_VERIFIED: ${{ steps.verify-excluded-articolisvizzera-marker.outputs.articolisvizzera_marker_verified');
    expect(gateBlock).toContain('[ "$MARKER_VERIFIED" != true ]');
    expect(gateBlock).toContain('[ "$ARTICLE_SHARD_STATE" != paused ]');
    expect(gateBlock).toContain('exit 1');
    expect(markerStart).toBeLessThan(pushStart);
    expect(pushStart).toBeLessThan(gateStart);
    expect(gateStart).toBeLessThan(receiptStart);
    const legacyHeartbeatStart = PUBLISH_WORKFLOW.indexOf('- name: Heartbeat excluded articolisvizzera non-IT shard');
    expect(legacyHeartbeatStart).toBe(-1);
    expect(PUBLISH_WORKFLOW.slice(gateStart, gateEnd)).not.toContain('DURABLE_LOCALE_PUBLISHED');
    expect(PUBLISH_WORKFLOW.slice(receiptStart, receiptStart + 700))
      .toContain("steps.require-excluded-articolisvizzera-marker.outcome == 'success'");
    expect(PUBLISH_WORKFLOW.slice(receiptStart, receiptStart + 700))
      .toContain("steps.push-section-shards-nonit.outcome == 'success'");
    expect(PUBLISH_WORKFLOW).toContain("needs.publish-nonit-shards.result == 'success'");
  });

  it('keeps the separate IT marker verification as a hard finalizer step', () => {
    const markerStart = PUBLISH_WORKFLOW.indexOf('- name: Verify excluded articolisvizzera IT marker');
    const markerEnd = PUBLISH_WORKFLOW.indexOf('\n      - name:', markerStart + 1);
    const markerBlock = PUBLISH_WORKFLOW.slice(markerStart, markerEnd);

    expect(markerStart).toBeGreaterThan(-1);
    expect(markerBlock).toContain('node --experimental-strip-types scripts/ci/verify-editorial-marker-in-publisher.ts');
    expect(markerBlock).not.toContain('continue-on-error: true');
    expect(markerBlock).not.toContain('SHARD_ARTICOLISVIZZERA_IT_DEPLOY_KEY');
    expect(PUBLISH_WORKFLOW).toContain("needs.finalize-it-publish.result == 'success'");
  });
});

describe('the audit still fails on a real finding', () => {
  it('exits non-zero on same-generation offenders AND on a stale shard', () => {
    // The exit condition must cover both, or the classification would become a
    // way to never fail (Non-Negotiable #1: never soften an audit to pass).
    expect(SCRIPT).toMatch(/if \(total404 > 0 \|\| staleCount > 0\)/);
    expect(SCRIPT).toMatch(/const staleCount = report\.checks\.publishGeneration\.staleShards\.length/);
  });

  it('still reports every deferred offender instead of dropping it', () => {
    expect(SCRIPT).toMatch(/publishSkew: sitemapSplit\.skew\.length/);
    expect(SCRIPT).toMatch(/publishSkewSample: sitemapSplit\.skew\.slice/);
    expect(SCRIPT).toMatch(/offendersBeforeGenerationSplit: sitemapOffenders\.length/);
  });

  it('reads the apex generation from the file the deploy actually publishes', () => {
    expect(SCRIPT).toContain('/commit-hash.txt');
  });
});
