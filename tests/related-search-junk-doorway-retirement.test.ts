/**
 * Regression gate for the junk-doorway RETIREMENT (issue #7316).
 *
 * The junk denylist guard in `buildClusterContext` stops emitting a thin
 * doorway, which is not the same as withdrawing one that is already
 * published: the served corpus is reassembled across deploys, so measured
 * live on 2026-09-04 `/cerca-lavoro-svizzera/ricerca-cookie-bern/`,
 * `…/ricerca-pazienti-baden/` and `…/ricerca-owner-zurich/` all answered 200
 * while no hub page linked them — orphaned AND indexable.
 *
 * These tests pin the withdrawal artefact: for a junk keyword the plugin must
 * produce the retirement paths and a `noindex,follow` document canonicalized
 * to the locale search hub, not merely skip the page.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  assertRetirementsDisjointFromPlan,
  buildClusterContext,
  buildJunkRetirementHtml,
  cacheHitRetiredLandingPaths,
  clusterKeywordFromCandidate,
  enumerateJunkRetirements,
  junkRetirementWrites,
  loadPreviouslyEmittedClusterKeys,
  prepareRetirementGuardInputs,
  reapplyRetiredManifestFiles,
  retiredManifestWrites,
  restoredKeywordLandingPaths,
  restoredRetiredLandingPaths,
  saveToCache,
  tryRestoreFromCache,
  tryRestoreFromCacheAfterJobsFlush,
  TokenIndex,
} from '../build-plugins/relatedSearchClustersPlugin';
import { transformFlatRedirect } from '../build-plugins/flatHtmlRedirectPlugin';
import {
  reserveJobAliasRedirectDir,
  reset as resetSharedWriteRegistry,
} from '../build-plugins/sharedWriteRegistry';
import {
  _resetJobsSeoPagesSignalForTests,
  registerJobsSeoPagesProducer,
  resolveJobsSeoPagesFlushed,
} from '../build-plugins/shared/buildSignals';
import type { CandidateEntry, RawJob } from '../build-plugins/relatedSearchClustersData';

const JUNK: CandidateEntry = {
  slug: 'ricerca-cookie-bern',
  locale: 'it',
  jobCount: 20,
  sampleTerms: ['cookie Bern'],
  editorialCollision: null,
};

const REAL: CandidateEntry = {
  slug: 'ricerca-infermiere-lugano',
  locale: 'it',
  jobCount: 12,
  sampleTerms: ['infermiere Lugano'],
  editorialCollision: null,
};

/**
 * Publication evidence for the junk slug (issue #7753): the key a previous
 * build's cache manifest recorded, i.e. "this doorway was really emitted".
 * Without it — or without a GSC/GA4-observed URL — there is nothing to
 * withdraw and the enumerator must stay silent.
 */
const PUBLISHED = new Set(['it::ricerca-cookie-bern']);

const JOBS: RawJob[] = [
  { id: 'a', title: 'Infermiere', company: 'EOC', location: 'Lugano', canton: 'TI' },
  { id: 'b', title: 'Infermiere diplomato', company: 'Clinica', location: 'Lugano', canton: 'TI' },
  { id: 'c', title: 'Infermiere di sala', company: 'Moncucco', location: 'Lugano', canton: 'TI' },
];

describe('enumerateJunkRetirements — the already-published doorway gets a withdrawal', () => {
  it('lists the junk candidate and skips the real one', () => {
    const retirements = enumerateJunkRetirements([JUNK, REAL], new Map(), PUBLISHED);
    expect(retirements.map((r) => r.slug)).toEqual(['ricerca-cookie-bern']);
    expect(retirements[0].keyword.toLowerCase()).toBe('cookie');
  });

  it('covers the Svizzera aggregate canonical AND the legacy TI mirror', () => {
    const [retirement] = enumerateJunkRetirements([JUNK], new Map(), PUBLISHED);
    expect(retirement.paths).toContain('/cerca-lavoro-svizzera/ricerca-cookie-bern/');
    expect(retirement.paths).toContain('/cerca-lavoro-ticino/ricerca-cookie-bern/');
  });

  it('merges the GSC/GA4-observed indexed URLs, trailing slash normalized', () => {
    const indexed = new Map<string, string[]>([
      ['it::ricerca-cookie-bern', ['/cerca-lavoro-zurigo/ricerca-cookie-bern']],
    ]);
    const [retirement] = enumerateJunkRetirements([JUNK], indexed);
    expect(retirement.paths).toContain('/cerca-lavoro-zurigo/ricerca-cookie-bern/');
    // No duplicates: the same path from two sources collapses to one write.
    expect(new Set(retirement.paths).size).toBe(retirement.paths.length);
  });

  it('does not use an invalid indexed path as retirement evidence', () => {
    const indexed = new Map<string, string[]>([
      ['it::ricerca-cookie-bern', ['https://evil.example/ricerca-cookie-bern/']],
    ]);
    expect(enumerateJunkRetirements([JUNK], indexed)).toEqual([]);
  });

  it('dedupes candidates sharing a (locale, slug)', () => {
    expect(
      enumerateJunkRetirements([JUNK, { ...JUNK, jobCount: 3 }], new Map(), PUBLISHED),
    ).toHaveLength(1);
  });

  it('classifies through the same helper the emit guard uses', () => {
    // Binding assertion: the two sides must never disagree about which
    // doorway is junk, or the withdrawal would land on a live page.
    const index = new TokenIndex(JOBS);
    expect(buildClusterContext(JUNK, index, JOBS)).toBeNull();
    expect(clusterKeywordFromCandidate(JUNK)?.keyword.toLowerCase()).toBe('cookie');
    expect(enumerateJunkRetirements([REAL], new Map(), new Set(['it::ricerca-infermiere-lugano']))).toEqual([]);
    expect(buildClusterContext(REAL, index, JOBS)).not.toBeNull();
  });
});

describe('enumerateJunkRetirements — no withdrawal without evidence of publication (issue #7753)', () => {
  it('emits NOTHING for a junk candidate no build ever published', () => {
    // The defect: the two synthetic paths (aggregate canonical + TI mirror)
    // were added before any source was consulted, so every junk candidate the
    // append-only audit adds (`MIN_JOB_COUNT = 1`) grew two brand-new thin
    // `noindex` pages at URLs that never existed — creating the doorway
    // instead of retiring it.
    expect(enumerateJunkRetirements([JUNK])).toEqual([]);
    expect(enumerateJunkRetirements([JUNK], new Map(), new Set())).toEqual([]);
  });

  it('does not accept another slug’s evidence for this one', () => {
    expect(enumerateJunkRetirements([JUNK], new Map(), new Set(['it::ricerca-owner-zurich']))).toEqual([]);
    // Same slug, different locale: the key is the pair, not the slug.
    expect(enumerateJunkRetirements([JUNK], new Map(), new Set(['de::ricerca-cookie-bern']))).toEqual([]);
  });

  it('withdraws on manifest evidence alone, canonical AND legacy mirror', () => {
    // A doorway the emit loop published wrote both paths, so once the pair is
    // known to exist neither is a guess — the path set stays what it was.
    const [retirement] = enumerateJunkRetirements([JUNK], new Map(), PUBLISHED);
    expect(retirement.paths).toEqual([
      '/cerca-lavoro-svizzera/ricerca-cookie-bern/',
      '/cerca-lavoro-ticino/ricerca-cookie-bern/',
    ]);
  });

  it('withdraws on GSC/GA4 evidence alone, with no manifest', () => {
    // `data/indexed-cluster-urls.json` only knows the URLs still SEEN; a
    // manifest is the plugin's own record. Either one answers the question.
    const indexed = new Map<string, string[]>([
      ['it::ricerca-cookie-bern', ['/cerca-lavoro-zurigo/ricerca-cookie-bern']],
    ]);
    const [retirement] = enumerateJunkRetirements([JUNK], indexed, new Set());
    expect(retirement.paths).toContain('/cerca-lavoro-zurigo/ricerca-cookie-bern/');
    expect(retirement.paths).toContain('/cerca-lavoro-svizzera/ricerca-cookie-bern/');
  });
});

describe('buildJunkRetirementHtml — 200 + noindex,follow → search hub', () => {
  it('emits noindex,follow (the removal signal), not a plain 200 page', () => {
    const html = buildJunkRetirementHtml('it');
    expect(html).toContain('<meta name="robots" content="noindex,follow">');
  });

  it('canonicalizes and links to the locale search hub', () => {
    expect(buildJunkRetirementHtml('it')).toContain('href="https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca/"');
    expect(buildJunkRetirementHtml('en')).toContain('href="https://frontaliereticino.ch/en/find-jobs-ticino/search/"');
    expect(buildJunkRetirementHtml('de')).toContain('href="https://frontaliereticino.ch/de/jobs-im-tessin/suche/"');
    expect(buildJunkRetirementHtml('fr')).toContain('href="https://frontaliereticino.ch/fr/trouver-emploi-tessin/recherche/"');
  });

  it('carries the page language of the retired doorway', () => {
    expect(buildJunkRetirementHtml('de')).toContain('<html lang="de">');
  });
});

describe('restoredKeywordLandingPaths — cache HIT must not re-plan a withdrawal', () => {
  const CLUSTER = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
  const RETIRED = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';

  it('keeps real cluster landings in the plan', () => {
    expect(restoredKeywordLandingPaths([CLUSTER])).toEqual([
      '/cerca-lavoro-svizzera/ricerca-infermiere-lugano',
    ]);
  });

  it('excludes retired doorways, so hreflang strips their alternates', () => {
    // The emit path never pushes a retirement into `plannedPaths`; that absence
    // is what makes transformHreflang drop alternates pointing at it. A cache
    // HIT rebuilds the plan from the manifest and must reproduce the absence,
    // or the two build paths signal the opposite thing for the same URL.
    const plan = restoredKeywordLandingPaths([CLUSTER, RETIRED], [RETIRED]);
    expect(plan).toEqual(['/cerca-lavoro-svizzera/ricerca-infermiere-lugano']);
    expect(plan).not.toContain('/cerca-lavoro-svizzera/ricerca-cookie-bern');
  });

  it('declares the withdrawal EMITTED-but-unplanned, both pair halves (issue #7756)', () => {
    // The complement of the exclusion above. Dropping a retirement from the
    // plan says "not advertised"; without this second half the hreflang gate
    // reads it as "written nowhere" and strips the whole block off every LIVE
    // sibling of the retired locale. Both published halves collapse onto the
    // same landing path, which is what the registry keys on.
    const RETIRED_FLAT = 'cerca-lavoro-svizzera/ricerca-cookie-bern.html';
    expect(restoredRetiredLandingPaths([RETIRED, RETIRED_FLAT])).toEqual([
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
    ]);
    // Disjoint from what the same manifest puts in the plan.
    expect(restoredKeywordLandingPaths([CLUSTER, RETIRED], [RETIRED])).not.toContain(
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
    );
  });

  it('still restores the retirement as a FILE — only the plan excludes it', () => {
    // Guards the other half of the bug: dropping retirements from `files` would
    // resurrect the junk doorway on every cache-hit build.
    const files = [CLUSTER, RETIRED];
    expect(files).toContain(RETIRED);
    expect(restoredKeywordLandingPaths(files, [RETIRED])).toHaveLength(1);
  });
});

describe('cacheHitRetiredLandingPaths — cache HIT sees cross-shard retirements (issue #8070)', () => {
  it('adds current indexed siblings to the shard-local manifest retirements', () => {
    const current = enumerateJunkRetirements(
      [JUNK],
      new Map([['it::ricerca-cookie-bern', ['/cerca-lavoro-zurigo/ricerca-cookie-bern']]]),
    );

    expect(cacheHitRetiredLandingPaths(
      current,
      ['cerca-lavoro-ticino/ricerca-cookie-bern/index.html'],
    )).toEqual(expect.arrayContaining([
      '/cerca-lavoro-ticino/ricerca-cookie-bern',
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
      '/cerca-lavoro-zurigo/ricerca-cookie-bern',
    ]));
  });
});

describe('junkRetirementWrites — the flat sibling is withdrawn too (issue #7751)', () => {
  const PATH = '/cerca-lavoro-svizzera/ricerca-cookie-bern/';
  const HTML = buildJunkRetirementHtml('it');

  it('emits BOTH halves of the pair the doorway was published as', () => {
    // The per-cluster loop emits `<path>/index.html` AND the flat
    // `<path>.html` bridge. Writing only the index left the no-slash URL —
    // the one Google indexed — serving the original doorway bytes.
    expect(junkRetirementWrites(PATH, HTML).map((w) => w.rel)).toEqual([
      'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html',
      'cerca-lavoro-svizzera/ricerca-cookie-bern.html',
    ]);
  });

  it('keeps the withdrawal document itself on the index half', () => {
    const [index] = junkRetirementWrites(PATH, HTML);
    expect(index.html).toBe(HTML);
    expect(index.html).toContain('href="https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca/"');
  });

  it('serves noindex,follow on the flat half, canonicalized to the withdrawal', () => {
    const flat = junkRetirementWrites(PATH, HTML)[1];
    expect(flat.html).toContain('<meta name="robots" content="noindex,follow">');
    expect(flat.html).toContain(
      '<link rel="canonical" href="https://frontaliereticino.ch/cerca-lavoro-svizzera/ricerca-cookie-bern/">',
    );
    // The old doorway markup is gone — that is the whole point.
    expect(flat.html).not.toContain('ricerca-cookie-bern"');
  });

  it('is byte-identical to what the post-walk would build from the sibling', () => {
    // Binding assertion: the pre-emitted bridge must match
    // `transformFlatRedirect` exactly, or postWalkCoordinator's
    // `html === original` guard misses and rewrites every retirement again.
    const flat = junkRetirementWrites(PATH, HTML)[1];
    const viaPostWalk = transformFlatRedirect({
      filePath: '/dist/cerca-lavoro-svizzera/ricerca-cookie-bern.html',
      distDir: '/dist',
      trimmedBase: 'https://frontaliereticino.ch',
      readSibling: () => HTML,
    });
    expect(flat.html).toBe(viaPostWalk);
  });

  it('normalizes the path form, with or without slashes', () => {
    const bare = junkRetirementWrites('cerca-lavoro-ticino/ricerca-cookie-bern', HTML);
    expect(bare.map((w) => w.rel)).toEqual([
      'cerca-lavoro-ticino/ricerca-cookie-bern/index.html',
      'cerca-lavoro-ticino/ricerca-cookie-bern.html',
    ]);
  });

  it('lowercases the path before deriving both filesystem halves', () => {
    const writes = junkRetirementWrites('/CERCA-LAVORO-TICINO/RICERCA-COOKIE-BERN/', HTML);
    expect(writes.map((w) => w.rel)).toEqual([
      'cerca-lavoro-ticino/ricerca-cookie-bern/index.html',
      'cerca-lavoro-ticino/ricerca-cookie-bern.html',
    ]);
  });

  it('never produces a `.html` dotfile for an empty path', () => {
    // `dist/.html` would be served for the DIRECTORY URL as
    // application/octet-stream, masking the real index.html.
    expect(junkRetirementWrites('/', HTML)).toEqual([]);
    expect(junkRetirementWrites('', HTML)).toEqual([]);
  });

  it('rejects dotfiles before deriving the flat sibling', () => {
    expect(junkRetirementWrites('/cerca-lavoro-ticino/ricerca-cookie-bern/.bar/', HTML)).toEqual([]);
  });

  it('rejects absolute URLs and traversal paths from external retirement data', () => {
    expect(junkRetirementWrites('https://evil.example/ricerca-cookie-bern/', HTML)).toEqual([]);
    expect(junkRetirementWrites('/cerca-lavoro-ticino/../ricerca-cookie-bern/', HTML)).toEqual([]);
  });

  it('tags both halves as retired, so a cache HIT re-plans neither', () => {
    // `landingPathFromDistRelative` maps `<path>.html` and
    // `<path>/index.html` to the SAME landing path: an untagged flat would
    // put the withdrawal back into the keyword-landing plan on every hit.
    const rels = junkRetirementWrites(PATH, HTML).map((w) => w.rel);
    expect(restoredKeywordLandingPaths(rels, rels)).toEqual([]);
    expect(restoredKeywordLandingPaths(rels, [rels[0]])).toEqual([
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
    ]);
  });
});

describe('assertRetirementsDisjointFromPlan — a withdrawal never lands on a live cluster (issue #7752)', () => {
  const RETIREMENTS = enumerateJunkRetirements([JUNK], new Map(), PUBLISHED);
  const LIVE_PLAN = [
    '/cerca-lavoro-svizzera/ricerca-infermiere-lugano/',
    '/cerca-lavoro-ticino/ricerca-infermiere-lugano/',
  ];

  it('throws and NAMES the path when a retirement overlaps a planned landing', () => {
    // The defect this guards: both sets feed `collector.add`, so an overlap
    // was resolved by write order (retirements first, clusters after) — the
    // withdrawal silently lost on the emit path and silently won on a cache
    // HIT, where the rel is tagged retired and the LIVE landing drops out of
    // the plan.
    const colliding = [...LIVE_PLAN, '/cerca-lavoro-svizzera/ricerca-cookie-bern/'];
    expect(() => assertRetirementsDisjointFromPlan(RETIREMENTS, colliding)).toThrow(
      /\/cerca-lavoro-svizzera\/ricerca-cookie-bern \(it::ricerca-cookie-bern\)/,
    );
  });

  it('compares the two path shapes normalized, not verbatim', () => {
    // `plannedPaths` takes the indexed-URL entries straight from the data
    // file; `enumerateJunkRetirements` re-slashes them. A collision must not
    // hide behind a missing trailing slash.
    expect(() =>
      assertRetirementsDisjointFromPlan(RETIREMENTS, ['/cerca-lavoro-ticino/ricerca-cookie-bern']),
    ).toThrow(/issue #7752/);
  });

  it('passes silently on the disjoint sets a healthy build produces', () => {
    // `buildClusterContext` returns null for a junk keyword, so no surviving
    // context shares a (locale, slug) with a retirement: the empty
    // intersection is the normal case, and the guard must not cost a build.
    expect(() => assertRetirementsDisjointFromPlan(RETIREMENTS, LIVE_PLAN)).not.toThrow();
    expect(() => assertRetirementsDisjointFromPlan([], LIVE_PLAN)).not.toThrow();
    expect(() => assertRetirementsDisjointFromPlan(RETIREMENTS, [])).not.toThrow();
  });
});

describe('prepareRetirementGuardInputs — shard ownership and normalisation (issue #7869)', () => {
  const IT_RETIREMENT = {
    locale: 'it' as const,
    slug: 'ricerca-cookie-bern',
    keyword: 'cookie',
    paths: ['/cerca-lavoro-ticino/ricerca-cookie-bern/'],
  };
  const EN_RETIREMENT = {
    locale: 'en' as const,
    slug: 'search-cookie-bern',
    keyword: 'cookie',
    paths: ['/en/find-jobs-ticino/search-cookie-bern/'],
  };

  it('normalises the complete plan but guards only the owned locale', () => {
    const inputs = prepareRetirementGuardInputs(
      [IT_RETIREMENT, EN_RETIREMENT],
      [
        'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-cookie-bern/?utm=source',
        '/en/find-jobs-ticino/search-cookie-bern/',
      ],
      (locale) => locale === 'it',
    );

    expect(inputs.normalizedPlannedPaths).toEqual([
      '/cerca-lavoro-ticino/ricerca-cookie-bern',
      '/en/find-jobs-ticino/search-cookie-bern',
    ]);
    expect(inputs.guardPlannedPaths).toEqual([
      '/cerca-lavoro-ticino/ricerca-cookie-bern',
    ]);
    expect(inputs.guardRetirements).toEqual([IT_RETIREMENT]);
  });

  it('does not fail for a collision on a locale this shard cannot write', () => {
    const inputs = prepareRetirementGuardInputs(
      [EN_RETIREMENT],
      ['/en/find-jobs-ticino/search-cookie-bern/'],
      (locale) => locale === 'it',
    );

    expect(() => assertRetirementsDisjointFromPlan(
      inputs.guardRetirements,
      inputs.guardPlannedPaths,
    )).not.toThrow();
  });
});

describe('restoredKeywordLandingPaths — a poisoned manifest fails the cache HIT (issue #7752)', () => {
  const LIVE = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
  const RETIRED = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';
  const RETIRED_FLAT = 'cerca-lavoro-svizzera/ricerca-cookie-bern.html';

  it('throws when a retired rel was written twice — a second writer produced it', () => {
    // `computeCacheKey` hashes the data inputs, not this plugin, so a manifest
    // from a build that predates the emit-path guard is still restorable.
    expect(() => restoredKeywordLandingPaths([LIVE, RETIRED, RETIRED], [RETIRED])).toThrow(
      /ricerca-cookie-bern/,
    );
  });

  it('does NOT fail the half-tagged pair of issue #7751 — that one re-plans by design', () => {
    // A flat sibling left out of `retiredFiles` shares the retired landing
    // path but is not a second writer: the documented behaviour is to put the
    // landing back in the plan, and this guard must not change it.
    expect(restoredKeywordLandingPaths([LIVE, RETIRED_FLAT], [RETIRED])).toContain(
      '/cerca-lavoro-svizzera/ricerca-cookie-bern',
    );
  });

  it('leaves the healthy manifest exactly as it was', () => {
    expect(restoredKeywordLandingPaths([LIVE, RETIRED, RETIRED_FLAT], [RETIRED, RETIRED_FLAT])).toEqual([
      '/cerca-lavoro-svizzera/ricerca-infermiere-lugano',
    ]);
  });

  it('rejects a v10 cache manifest so a pre-flat-retirement cache cannot restore', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-v10-'));
    const cacheDir = path.join(root, '.cache', 'related-search-clusters', 'old-key');
    const rel = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';
    fs.mkdirSync(path.join(cacheDir, 'files', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'files', rel), 'old retirement');
    fs.writeFileSync(
      path.join(cacheDir, 'manifest.json'),
      JSON.stringify({ version: 'v10', files: [rel], retiredFiles: [] }),
    );

    await expect(tryRestoreFromCache(root, path.join(root, 'dist'), 'old-key')).resolves.toBeNull();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('re-applies manifest retirements after an invalidated midway restore (issue #8071)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-midway-retirement-'));
    const dist = path.join(root, 'dist');
    const retirementPath = '/cerca-lavoro-svizzera/ricerca-cookie-bern/';
    const retirementHtml = buildJunkRetirementHtml('it');
    const retirementWrites = junkRetirementWrites(retirementPath, retirementHtml);
    const liveRel = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    for (const write of retirementWrites) {
      const file = path.join(dist, write.rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, write.html);
    }
    const liveFile = path.join(dist, liveRel);
    fs.mkdirSync(path.dirname(liveFile), { recursive: true });
    fs.writeFileSync(liveFile, '<html>live</html>');

    const key = 'midway-retirement';
    const retiredRels = retirementWrites.map((write) => write.rel);
    saveToCache(root, dist, key, [...retiredRels, liveRel], [], [], [], [], retiredRels);
    fs.rmSync(path.join(root, '.cache', 'related-search-clusters', key, 'files', liveRel));

    const dist2 = path.join(root, 'dist2');
    fs.mkdirSync(dist2, { recursive: true });
    await expect(tryRestoreFromCache(root, dist2, key)).resolves.toBeNull();

    // The invalid restore has already copied some files. The fallback must
    // overwrite the retired pair from the manifest, not trust whichever half
    // happened to land before the missing entry was observed.
    const manifestWrites = retiredManifestWrites(retiredRels);
    expect(manifestWrites.map((write) => write.rel)).toEqual(retiredRels);
    for (const write of manifestWrites) {
      expect(fs.readFileSync(path.join(dist2, write.rel), 'utf-8')).toBe(write.html);
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('retired manifest restore respects reserved job alias paths', () => {
  it('does not reapply an index or flat retirement output over a reserved alias', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-job-alias-reservation-'));
    const distDir = path.join(root, 'dist');
    const writes = junkRetirementWrites(
      '/cerca-lavoro-svizzera/ricerca-cookie-bern/',
      buildJunkRetirementHtml('it'),
    );
    const indexPath = path.join(distDir, writes[0].rel);
    resetSharedWriteRegistry();
    try {
      reserveJobAliasRedirectDir(path.dirname(indexPath));
      expect(reapplyRetiredManifestFiles(distDir, writes.map((write) => write.rel))).toBe(0);
      expect(writes.every((write) => !fs.existsSync(path.join(distDir, write.rel)))).toBe(true);
    } finally {
      resetSharedWriteRegistry();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('related-search cache respects reserved job alias paths', () => {
  it('waits for the jobs reservation before copying cache-hit aliases', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-job-alias-barrier-'));
    const sourceDist = path.join(root, 'source-dist');
    const reservedDist = path.join(root, 'reserved-dist');
    const aliasDir = 'cerca-lavoro-svizzera/ricerca-cookie-bern';
    const aliasIndex = `${aliasDir}/index.html`;
    const aliasFlat = `${aliasDir}.html`;
    const live = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    const key = 'reserved-job-alias-barrier';
    const previousFastBuild = process.env.FAST_BUILD;
    delete process.env.FAST_BUILD;
    resetSharedWriteRegistry();
    _resetJobsSeoPagesSignalForTests();
    const copyFileSpy = vi.spyOn(fs.promises, 'copyFile');
    try {
      for (const [rel, body] of [
        [aliasIndex, '<html>alias index</html>'],
        [aliasFlat, '<html>alias flat</html>'],
        [live, '<html>live cluster</html>'],
      ]) {
        const file = path.join(sourceDist, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body, 'utf-8');
      }
      expect(saveToCache(root, sourceDist, key, [aliasIndex, aliasFlat, live], [], [], [], [], [
        aliasIndex,
        aliasFlat,
      ])).toBe(3);

      registerJobsSeoPagesProducer();
      const restore = tryRestoreFromCacheAfterJobsFlush(root, reservedDist, key);
      expect(copyFileSpy).not.toHaveBeenCalled();

      // The producer reserves both static representations before releasing
      // the barrier, so tryRestoreFromCache sees the final build-scoped set.
      reserveJobAliasRedirectDir(path.join(reservedDist, aliasDir));
      resolveJobsSeoPagesFlushed();
      const restored = await restore;

      expect(copyFileSpy).toHaveBeenCalledTimes(1);
      expect(copyFileSpy.mock.calls[0][0]).toBe(path.join(
        root,
        '.cache',
        'related-search-clusters',
        key,
        'files',
        live,
      ));
      expect(restored).not.toBeNull();
      expect(restored!.files).toEqual([live]);
      expect(restored!.retiredFiles).toEqual([]);
      expect(restored!.emittedCount).toBe(1);
      expect(fs.existsSync(path.join(reservedDist, aliasIndex))).toBe(false);
      expect(fs.existsSync(path.join(reservedDist, aliasFlat))).toBe(false);
      expect(fs.existsSync(path.join(reservedDist, live))).toBe(true);
    } finally {
      copyFileSpy.mockRestore();
      resolveJobsSeoPagesFlushed();
      _resetJobsSeoPagesSignalForTests();
      resetSharedWriteRegistry();
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps cache misses off the jobs barrier', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-miss-jobs-barrier-'));
    _resetJobsSeoPagesSignalForTests();
    try {
      registerJobsSeoPagesProducer();
      await expect(tryRestoreFromCacheAfterJobsFlush(root, path.join(root, 'dist'), 'missing-key'))
        .resolves.toBeNull();
    } finally {
      resolveJobsSeoPagesFlushed();
      _resetJobsSeoPagesSignalForTests();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'without a registered producer', fastBuild: false, producer: false },
    { name: 'in FAST_BUILD', fastBuild: true, producer: true },
  ])('does not wait on a cache hit $name', async ({ fastBuild, producer }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-hit-no-jobs-barrier-'));
    const previousFastBuild = process.env.FAST_BUILD;
    const sourceDist = path.join(root, 'source-dist');
    const live = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    _resetJobsSeoPagesSignalForTests();
    if (fastBuild) process.env.FAST_BUILD = '1';
    else delete process.env.FAST_BUILD;
    try {
      const source = path.join(sourceDist, live);
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, '<html>live cluster</html>', 'utf-8');
      expect(saveToCache(root, sourceDist, 'no-jobs-barrier', [live], [], [], [], [])).toBe(1);
      if (producer) registerJobsSeoPagesProducer();

      const restored = await tryRestoreFromCacheAfterJobsFlush(
        root,
        path.join(root, 'dist'),
        'no-jobs-barrier',
      );
      expect(restored?.files).toEqual([live]);
      expect(fs.existsSync(path.join(root, 'dist', live))).toBe(true);
    } finally {
      resolveJobsSeoPagesFlushed();
      _resetJobsSeoPagesSignalForTests();
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('filters reserved index and flat outputs on cache HIT while keeping unreserved restores unchanged', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-job-alias-hit-'));
    const dist = path.join(root, 'source-dist');
    const aliasDir = 'cerca-lavoro-svizzera/ricerca-cookie-bern';
    const aliasIndex = `${aliasDir}/index.html`;
    const aliasFlat = `${aliasDir}.html`;
    const live = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    const key = 'reserved-job-alias-hit';
    resetSharedWriteRegistry();
    try {
      for (const [rel, body] of [
        [aliasIndex, '<html>alias index</html>'],
        [aliasFlat, '<html>alias flat</html>'],
        [live, '<html>live cluster</html>'],
      ]) {
        const file = path.join(dist, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body, 'utf-8');
      }
      expect(saveToCache(root, dist, key, [aliasIndex, aliasFlat, live], [], [], [], [], [
        aliasIndex,
        aliasFlat,
      ])).toBe(3);

      const reservedDist = path.join(root, 'reserved-dist');
      fs.mkdirSync(reservedDist, { recursive: true });
      reserveJobAliasRedirectDir(path.join(reservedDist, aliasDir));
      const restored = await tryRestoreFromCache(root, reservedDist, key);

      expect(restored).not.toBeNull();
      expect(restored!.files).toEqual([live]);
      expect(restored!.retiredFiles).toEqual([]);
      expect(restored!.emittedCount).toBe(1);
      expect(fs.readFileSync(path.join(reservedDist, live), 'utf-8')).toBe('<html>live cluster</html>');
      expect(fs.existsSync(path.join(reservedDist, aliasIndex))).toBe(false);
      expect(fs.existsSync(path.join(reservedDist, aliasFlat))).toBe(false);
      expect(restoredKeywordLandingPaths(restored!.files, restored!.retiredFiles ?? []))
        .toEqual(['/cerca-lavoro-svizzera/ricerca-infermiere-lugano']);

      resetSharedWriteRegistry();
      const unreservedDist = path.join(root, 'unreserved-dist');
      fs.mkdirSync(unreservedDist, { recursive: true });
      const unreserved = await tryRestoreFromCache(root, unreservedDist, key);

      expect(unreserved).not.toBeNull();
      expect(unreserved!.files).toEqual([aliasIndex, aliasFlat, live]);
      expect(unreserved!.emittedCount).toBe(3);
      expect(fs.existsSync(path.join(unreservedDist, aliasIndex))).toBe(true);
      expect(fs.existsSync(path.join(unreservedDist, aliasFlat))).toBe(true);
    } finally {
      resetSharedWriteRegistry();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not save reserved alias bytes or advertise reserved paths in the manifest', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-job-alias-save-'));
    const dist = path.join(root, 'dist');
    const aliasDir = 'cerca-lavoro-svizzera/ricerca-cookie-bern';
    const aliasIndex = `${aliasDir}/index.html`;
    const aliasFlat = `${aliasDir}.html`;
    const live = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    const key = 'reserved-job-alias-save';
    resetSharedWriteRegistry();
    try {
      reserveJobAliasRedirectDir(path.join(dist, aliasDir));
      for (const [rel, body] of [
        [aliasIndex, '<html>reserved alias index</html>'],
        [aliasFlat, '<html>reserved alias flat</html>'],
        [live, '<html>live cluster</html>'],
      ]) {
        const file = path.join(dist, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body, 'utf-8');
      }

      expect(saveToCache(root, dist, key, [aliasIndex, aliasFlat, live], [], [], [], [], [
        aliasIndex,
        aliasFlat,
      ])).toBe(1);

      const cacheDir = path.join(root, '.cache', 'related-search-clusters', key);
      const manifest = JSON.parse(fs.readFileSync(path.join(cacheDir, 'manifest.json'), 'utf-8')) as {
        files: string[];
        retiredFiles?: string[];
        emittedCount: number;
      };
      expect(manifest.files).toEqual([live]);
      expect(manifest.retiredFiles ?? []).toEqual([]);
      expect(manifest.emittedCount).toBe(1);
      expect(fs.existsSync(path.join(cacheDir, 'files', aliasIndex))).toBe(false);
      expect(fs.existsSync(path.join(cacheDir, 'files', aliasFlat))).toBe(false);
      expect(fs.existsSync(path.join(cacheDir, 'files', live))).toBe(true);
    } finally {
      resetSharedWriteRegistry();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('loadPreviouslyEmittedClusterKeys — the manifests are the emit record (issue #7753)', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-'));
  const cacheDir = path.join(rootDir, '.cache', 'related-search-clusters', 'abc123');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, 'manifest.json'),
    JSON.stringify({
      version: 1,
      files: [
        'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html',
        'cerca-lavoro-svizzera/ricerca-cookie-bern.html',
        'fr/trouver-emploi-tessin/recherche-infirmier-lugano/index.html',
        'index.html',
        'sitemap-search-clusters.xml',
      ],
      retiredFiles: [],
    }),
  );
  afterAll(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  it('counts the Svizzera AGGREGATE canonical, which the mirror parser skips', () => {
    // `parseClusterPathKey` excludes the aggregator on purpose (it is the
    // canonical, never a mirror). The publication question is the opposite
    // one, and the aggregate is where every cluster canonicalizes since #4400.
    expect(loadPreviouslyEmittedClusterKeys(rootDir)).toEqual(
      new Set(['it::ricerca-cookie-bern', 'fr::recherche-infirmier-lugano']),
    );
  });

  it('answers empty — never throws — when there is no cache to read', () => {
    // No evidence from this source is the conservative direction: the
    // candidate simply gets no withdrawal.
    expect(loadPreviouslyEmittedClusterKeys(path.join(rootDir, 'nope'))).toEqual(new Set());
  });

  it('ignores a manifest it cannot parse', () => {
    const broken = path.join(rootDir, '.cache', 'related-search-clusters', 'broken');
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, 'manifest.json'), '{ not json');
    expect(loadPreviouslyEmittedClusterKeys(rootDir).has('it::ricerca-cookie-bern')).toBe(true);
  });

  it('does not treat a legacy manifest without retiredFiles as publication evidence', () => {
    const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-legacy-'));
    const legacyDir = path.join(legacyRoot, '.cache', 'related-search-clusters', 'legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        files: ['cerca-lavoro-svizzera/ricerca-cookie-bern/index.html'],
      }),
    );

    expect(loadPreviouslyEmittedClusterKeys(legacyRoot)).toEqual(new Set());
    fs.rmSync(legacyRoot, { recursive: true, force: true });
  });

  it('fails instead of discarding evidence when a manifest rel collides', () => {
    const collisionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-collision-'));
    const collisionDir = path.join(collisionRoot, '.cache', 'related-search-clusters', 'collision');
    fs.mkdirSync(collisionDir, { recursive: true });
    const retired = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';
    fs.writeFileSync(
      path.join(collisionDir, 'manifest.json'),
      JSON.stringify({
        version: 'v17',
        files: [
          'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html',
          retired,
          retired,
        ],
        retiredFiles: [retired],
      }),
    );

    expect(() => loadPreviouslyEmittedClusterKeys(collisionRoot)).toThrow(/issue #7752/);
    fs.rmSync(collisionRoot, { recursive: true, force: true });
  });

  it('persists the current version as a string and keeps writer-format collisions fatal', () => {
    const writerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-current-writer-'));
    const dist = path.join(writerRoot, 'dist');
    const retired = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';
    const live = 'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html';
    try {
      for (const rel of [retired, live]) {
        fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
        fs.writeFileSync(path.join(dist, rel), `<html>${rel}</html>`);
      }
      saveToCache(writerRoot, dist, 'current-writer', [retired, live], [], [], [], [], [retired]);
      const manifestPath = path.join(
        writerRoot,
        '.cache',
        'related-search-clusters',
        'current-writer',
        'manifest.json',
      );
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(manifest.version).toBe('v17');
      manifest.files.push(retired);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));

      expect(() => loadPreviouslyEmittedClusterKeys(writerRoot)).toThrow(/issue #7752/);
    } finally {
      fs.rmSync(writerRoot, { recursive: true, force: true });
    }
  });

  it.each(['v10', 'v15', 'v16'])('quarantines a collision in a historical %s manifest', (version) => {
    const historicalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-historical-collision-'));
    const historicalDir = path.join(historicalRoot, '.cache', 'related-search-clusters', 'historical');
    fs.mkdirSync(historicalDir, { recursive: true });
    const retired = 'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html';
    fs.writeFileSync(
      path.join(historicalDir, 'manifest.json'),
      JSON.stringify({
        version,
        files: [
          'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html',
          retired,
          retired,
        ],
        retiredFiles: [retired],
      }),
    );

    expect(loadPreviouslyEmittedClusterKeys(historicalRoot)).toEqual(new Set());
    fs.rmSync(historicalRoot, { recursive: true, force: true });
  });

  it('does not quarantine a non-collision error from a historical manifest', () => {
    const malformedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-historical-malformed-'));
    const malformedDir = path.join(malformedRoot, '.cache', 'related-search-clusters', 'malformed');
    fs.mkdirSync(malformedDir, { recursive: true });
    fs.writeFileSync(
      path.join(malformedDir, 'manifest.json'),
      JSON.stringify({ version: 'v10', files: [42, 42], retiredFiles: [42] }),
    );

    try {
      expect(() => loadPreviouslyEmittedClusterKeys(malformedRoot)).toThrow(TypeError);
    } finally {
      fs.rmSync(malformedRoot, { recursive: true, force: true });
    }
  });

  it('does not count a WITHDRAWAL document as evidence of publication', () => {
    // `retiredFiles ⊆ files`, so reading `files` raw would make the evidence
    // self-confirming on the very population the gate excludes: a pre-fix
    // build that synthesised a bogus withdrawal for a never-published
    // candidate would prove that candidate "published" on the next build.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsc-cache-retired-'));
    const dir = path.join(root, '.cache', 'related-search-clusters', 'k1');
    fs.mkdirSync(dir, { recursive: true });
    const retired = [
      'cerca-lavoro-svizzera/ricerca-cookie-bern/index.html',
      'cerca-lavoro-ticino/ricerca-cookie-bern/index.html',
    ];
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        files: [
          ...retired,
          'cerca-lavoro-svizzera/ricerca-infermiere-lugano/index.html',
        ],
        retiredFiles: retired,
      }),
    );
    const keys = loadPreviouslyEmittedClusterKeys(root);
    expect(keys.has('it::ricerca-cookie-bern')).toBe(false);
    // A real landing in the same manifest still counts.
    expect(keys.has('it::ricerca-infermiere-lugano')).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
