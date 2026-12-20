/**
 * Tests for F3b — Orphan-query cluster landings.
 *
 * Coverage:
 *   - Path builders + parsing (IT/EN/DE/FR).
 *   - Clustering script output shape + gates (≥5 impressions, known-slug skip).
 *   - Job-matching predicate (role + region overlap).
 *   - Build plugin quality gates (≥3 matching jobs → indexable, ≥50 words → indexable).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readAllKnownJobSlugs,
  knownSlugsStoreExists,
} from '../scripts/lib/all-known-job-slugs-store.mjs';
import { SKIP_LIVE_DATA } from './helpers/live-data';

import {
  buildOrphanLandingHubPath,
  buildOrphanLandingHubUrl,
  buildNursingOrphanCanonicalBridge,
  renderOrphanLandingHubHreflang,
  DEFAULT_MAX_LANDINGS,
  resolveMaxOrphanLandings,
  __renderOrphanLandingPage,
  loadAllJobs,
} from '../build-plugins/orphanQueryLandingPlugin';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { searchSalaryMedian, buildSalaryAnswer } from '../build-plugins/shared/searchSalaryAnswer';

import {
  ORPHAN_LANDING_LOCALES,
  ORPHAN_LANDING_SECTION,
  ORPHAN_LANDING_LOCALE_PREFIX,
  buildOrphanLandingPath,
  parseOrphanLandingPath,
  buildOrphanLandingRoutes,
  filterMatchingJobs,
  selectOrphanLandingJobs,
  jobMatchesCluster,
  median,
  topCounts,
  type OrphanQueryCluster,
  type OrphanCountableJob,
} from '../build-plugins/orphanQueryData';
import {
  buildNursingLandingPath,
  resolveNursingOrphanQueryTarget,
} from '../build-plugins/nursingLandingsData';
import { detectLocale, tokenize } from '../scripts/lib/query-tokenizer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ─── Path helpers ────────────────────────────────────────────
describe('orphanQueryData — path helpers', () => {
  it('expands the default demand cohort without changing the page-quality gates', () => {
    expect(DEFAULT_MAX_LANDINGS).toBe(5000);
  });

  it('allows smaller preview caps but never exceeds the safety ceiling', () => {
    expect(resolveMaxOrphanLandings(250)).toBe(250);
    expect(resolveMaxOrphanLandings(0)).toBe(DEFAULT_MAX_LANDINGS);
    expect(resolveMaxOrphanLandings(DEFAULT_MAX_LANDINGS + 1)).toBe(DEFAULT_MAX_LANDINGS);
  });

  it('exposes exactly 4 locales', () => {
    expect(ORPHAN_LANDING_LOCALES).toEqual(['it', 'en', 'de', 'fr']);
  });

  it('maps each locale to a distinct section slug', () => {
    const sections = Object.values(ORPHAN_LANDING_SECTION);
    expect(new Set(sections).size).toBe(sections.length);
    expect(ORPHAN_LANDING_SECTION.it).toBe('ricerca');
    expect(ORPHAN_LANDING_SECTION.en).toBe('search');
    expect(ORPHAN_LANDING_SECTION.de).toBe('suche');
    expect(ORPHAN_LANDING_SECTION.fr).toBe('recherche');
  });

  it('builds a canonical trailing-slash path per locale', () => {
    expect(buildOrphanLandingPath('it', 'chauffeur-jobs')).toBe('/ricerca/chauffeur-jobs/');
    expect(buildOrphanLandingPath('en', 'chauffeur-jobs')).toBe('/en/search/chauffeur-jobs/');
    expect(buildOrphanLandingPath('de', 'chauffeur-jobs')).toBe('/de/suche/chauffeur-jobs/');
    expect(buildOrphanLandingPath('fr', 'chauffeur-jobs')).toBe('/fr/recherche/chauffeur-jobs/');
  });

  it('parses a URL path back to (locale, slug)', () => {
    expect(parseOrphanLandingPath('/ricerca/chauffeur-jobs/')).toEqual({ locale: 'it', slug: 'chauffeur-jobs' });
    expect(parseOrphanLandingPath('/en/search/nursing-jobs-ticino/')).toEqual({ locale: 'en', slug: 'nursing-jobs-ticino' });
    expect(parseOrphanLandingPath('/de/suche/stellen-tessin/')).toEqual({ locale: 'de', slug: 'stellen-tessin' });
    expect(parseOrphanLandingPath('/fr/recherche/emploi-tessin/')).toEqual({ locale: 'fr', slug: 'emploi-tessin' });
  });

  it('returns null for unrelated paths', () => {
    expect(parseOrphanLandingPath('/')).toBeNull();
    expect(parseOrphanLandingPath('/cerca-lavoro-ticino/chauffeur-jobs/')).toBeNull();
    expect(parseOrphanLandingPath('/ricerca/')).toBeNull();
    expect(parseOrphanLandingPath('/ricerca/a/b/')).toBeNull();
  });

  it('produces distinct prefixes per locale', () => {
    const prefixes = Object.values(ORPHAN_LANDING_LOCALE_PREFIX);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it('builds hub hreflang URLs without collapsing https:// and includes x-default', () => {
    expect(buildOrphanLandingHubPath('it')).toBe('/ricerca/');
    expect(buildOrphanLandingHubPath('en')).toBe('/en/search/');
    expect(buildOrphanLandingHubPath('de')).toBe('/de/suche/');
    expect(buildOrphanLandingHubPath('fr')).toBe('/fr/recherche/');
    expect(buildOrphanLandingHubUrl('fr')).toBe('https://frontaliereticino.ch/fr/recherche/');

    const html = renderOrphanLandingHubHreflang({
      it: true,
      en: true,
      de: true,
      fr: true,
    });

    expect(html.match(/rel="alternate"/g)).toHaveLength(5);
    expect(html).toContain('hreflang="x-default" href="https://frontaliereticino.ch/ricerca/"');
    expect(html).toContain('hreflang="de" href="https://frontaliereticino.ch/de/suche/"');
    expect(html).toContain('hreflang="en" href="https://frontaliereticino.ch/en/search/"');
    expect(html).not.toContain('https:/frontaliereticino.ch');
  });

  it('keeps sparse expanded-cohort pages enriched but noindex', () => {
    const cluster = makeCluster('it', 'assistente-mensa-lugano', 12, ['assist'], ['lugano']);
    const knownSlugsByLocale = new Map(
      ORPHAN_LANDING_LOCALES.map((locale) => [locale, new Set<string>()]),
    );
    knownSlugsByLocale.get('it')?.add(cluster.canonicalSlug);

    const rendered = __renderOrphanLandingPage({
      cluster,
      matchingJobs: [],
      strings: {},
      knownSlugsByLocale,
    });

    expect(rendered.indexable).toBe(false);
    expect(rendered.html).toMatch(/<meta(?=[^>]*\bname=["']?robots["']?)(?=[^>]*\bcontent=["']?noindex,follow)/i);
    expect(rendered.html).toContain('FAQ');
    expect(rendered.html).toContain('assistente mensa lugano');
    expect(rendered.wordCount).toBeGreaterThanOrEqual(50);
  });

  it('uses the shared canonical job path for cards and ItemList URLs in every locale', () => {
    const jobs = [
      activeJob({
        canton: 'ZH',
        // The explicit canton must win over a misleading nearby location.
        location: 'Lugano',
        addressLocality: 'Lugano',
        slug: 'zh-canonical-job',
        slugByLocale: {
          it: 'offerta-zurigo',
          en: 'zurich-job',
          de: 'stelle-zuerich',
          fr: 'emploi-zurich',
        },
      }),
      activeJob({
        canton: 'TI',
        location: 'Zurich',
        addressLocality: 'Zurich',
        slug: 'ti-canonical-job',
        slugByLocale: {
          it: 'offerta-ticino',
          en: 'ticino-job',
          de: 'stelle-tessin',
          fr: 'emploi-tessin',
        },
      }),
    ];

    for (const locale of ORPHAN_LANDING_LOCALES) {
      const rendered = __renderOrphanLandingPage({
        cluster: makeCluster(locale, 'canonical-job-links', 20, ['job'], []),
        matchingJobs: jobs,
        strings: {},
        knownSlugsByLocale: new Map(
          ORPHAN_LANDING_LOCALES.map((candidate) => [candidate, new Set<string>()]),
        ),
      });

      for (const job of jobs) {
        const slug = job.slugByLocale?.[locale] || job.slug || '';
        const expectedPath = buildCanonicalJobDetailPath(locale, job, slug);
        const expectedUrl = `https://frontaliereticino.ch${expectedPath}`;
        expect(rendered.html).toContain(`href="${expectedPath}"`);
        expect(rendered.html).toContain(`"url":"${expectedUrl}"`);
        expect(expectedPath).toMatch(/\/$/);
      }
    }
  });

  // Regression guard for the per-locale matrix-build hreflang bug (deploy
  // 27923956556): on a non-it shard the hub call site used to derive
  // availability from the emit-gated `indexableByLocale`, so en/de/fr hubs
  // collapsed to 2 entries (their own locale + x-default) and failed
  // audit-hreflang. The renderer itself is correct — a FULL availability map
  // must always yield 5 entries — and the plugin now ALWAYS passes the full
  // (ungated) map. This pins the renderer's full-map contract so a future
  // refactor cannot quietly reintroduce a partial map at the call site.
  it('emits the full 4-locale + x-default set whenever every locale has clusters (shard contract)', () => {
    const html = renderOrphanLandingHubHreflang({ it: true, en: true, de: true, fr: true });
    expect(html.match(/rel="alternate"/g)).toHaveLength(5);
    for (const loc of ['it', 'en', 'de', 'fr'] as const) {
      expect(html).toContain(`hreflang="${loc}"`);
    }
    expect(html).toContain('hreflang="x-default"');
  });

  // All-or-nothing contract: if ANY locale has zero indexable orphan clusters
  // site-wide (reachable when a locale's clusters all fall under
  // MIN_MATCHING_JOBS/MIN_INDEXABLE_WORDS), the renderer must emit '' — NOT a
  // partial set. A partial 3-locale + x-default block (4 entries, 3 declared)
  // trips audit-hreflang `[tooFew]`, the same gate this plugin fixes. Mirrors
  // the leaf `renderPage` `hasFullCluster` gate.
  it('emits nothing when any locale has no indexable clusters (no partial set)', () => {
    expect(renderOrphanLandingHubHreflang({ it: true, en: true, de: true, fr: false })).toBe('');
    expect(renderOrphanLandingHubHreflang({ it: true, en: false, de: false, fr: false })).toBe('');
    expect(renderOrphanLandingHubHreflang({ it: false, en: false, de: false, fr: false })).toBe('');
  });

  it('buildOrphanLandingRoutes emits one route per cluster', () => {
    const clusters: OrphanQueryCluster[] = [
      makeCluster('it', 'chauffeur-jobs', 20, ['chauffeur'], ['svizzera']),
      makeCluster('de', 'chauffeur-jobs', 15, ['chauffeur'], ['svizzera']),
    ];
    const routes = buildOrphanLandingRoutes(clusters);
    expect(routes).toHaveLength(2);
    expect(routes[0].path).toBe('/ricerca/chauffeur-jobs/');
    expect(routes[1].path).toBe('/de/suche/chauffeur-jobs/');
  });
});

describe('nursing orphan-query alignment', () => {
  it('classifies the shared "jobs" English query as EN from its nursing signal', () => {
    const tokens = tokenize('nursing jobs');
    expect(detectLocale(tokens)).toBe('en');
  });

  it('resolves the historical orphan cluster to the existing EN nursing landing', () => {
    const target = resolveNursingOrphanQueryTarget('nursing jobs', 'nursing-jobs');
    expect(target).toEqual({
      locale: 'en',
      id: 'nurses',
      path: buildNursingLandingPath('en', 'nurses'),
    });
  });

  it('emits a noindex canonical bridge instead of a second nursing landing', () => {
    const target = resolveNursingOrphanQueryTarget('nursing jobs', 'nursing-jobs');
    expect(target).not.toBeNull();
    const html = buildNursingOrphanCanonicalBridge(target!);
    expect(html).toContain('<meta name="robots" content="noindex,follow">');
    expect(html).toContain('<link rel="canonical" href="https://frontaliereticino.ch/en/nursing-jobs-switzerland/">');
    expect(html).toContain('http-equiv="refresh" content="0; url=https://frontaliereticino.ch/en/nursing-jobs-switzerland/"');
  });
});

describe('orphan landing canonical job links', () => {
  it.each(ORPHAN_LANDING_LOCALES)(
    'links T6 cards and ItemList directly to canonical T5 details in %s without first-match ambiguity',
    (locale) => {
      // Same localized slug in two cantons is ambiguous by slug alone. Each
      // emitted target must retain its own job context when resolving the path.
      const localizedSlug = ' shared-canonical-job ';
      const matchingJobs = [
        activeJob({
          title: 'Nurse in Ticino',
          canton: 'TI',
          location: 'Lugano',
          slug: 'shared-canonical-job',
          slugByLocale: { [locale]: localizedSlug },
        }),
        activeJob({
          title: 'Nurse in Zürich',
          canton: 'ZH',
          location: 'Zürich',
          slug: 'shared-canonical-job',
          slugByLocale: { [locale]: localizedSlug },
        }),
      ];
      const expectedHrefs = matchingJobs.map((job) => {
        const slug = String(job.slugByLocale?.[locale] || '').trim()
          || String(job.slug || '').trim();
        return `https://frontaliereticino.ch${buildCanonicalJobDetailPath(locale, job, slug)}`;
      });
      expect(expectedHrefs[0]).not.toBe(expectedHrefs[1]);

      const rendered = __renderOrphanLandingPage({
        cluster: makeCluster(locale, 'nurse-jobs-switzerland', 30, ['nurs'], ['switzerland']),
        matchingJobs,
        strings: {},
        knownSlugsByLocale: new Map(
          ORPHAN_LANDING_LOCALES.map((itemLocale) => [itemLocale, new Set<string>()]),
        ),
      });

      expect(expectedHrefs.every((href) => href.endsWith('/'))).toBe(true);
      const cardHrefs = Array.from(rendered.html.matchAll(
        /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi,
      )).map(([, doubleQuoted, singleQuoted, unquoted]) => doubleQuoted || singleQuoted || unquoted)
        .filter((href) => href?.includes('shared-canonical-job/'));
      expect(cardHrefs).toEqual(expectedHrefs.map((href) => new URL(href).pathname));

      const itemLists = Array.from(rendered.html.matchAll(
        /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
      )).map(([, payload]) => JSON.parse(payload!));
      const jobItemList = itemLists.find((schema) => schema['@type'] === 'ItemList');
      expect(jobItemList).toBeDefined();
      expect(jobItemList!.itemListElement.map((item: { url: string }) => item.url)).toEqual(expectedHrefs);
    },
  );
});

// ─── Job matching ────────────────────────────────────────────
describe('orphanQueryData — job matching', () => {
  const cluster: OrphanQueryCluster = makeCluster('it', 'chauffeur-svizzera', 30, ['chauffeur'], ['svizzera']);

  it('matches a job whose title contains the role token', () => {
    const job = activeJob({ title: 'Chauffeur Kat. C', addressLocality: 'Brunegg' });
    expect(jobMatchesCluster(job, cluster)).toBe(true);
  });

  it('requires the complete profession and ignores salary/search filler', () => {
    const c = makeCluster('it', 'stipendio-specialista-delle-dogane-svizzera', 30,
      ['dogan', 'specialist', 'stipendi'], ['svizzera']);
    const customs = activeJob({ title: 'Specialista dogana e sicurezza dei confini' });
    const medical = activeJob({ title: 'Specialista medico psichiatria' });
    const assistant = activeJob({ title: 'Assistente medico' });
    expect(jobMatchesCluster(customs, c)).toBe(true);
    expect(jobMatchesCluster(medical, c)).toBe(false);
    expect(jobMatchesCluster(assistant, c)).toBe(false);
    expect(jobMatchesCluster(activeJob({ title: 'Dog specialist' }), c)).toBe(false);
    expect(filterMatchingJobs([medical, assistant, customs], c, 15)).toEqual([customs]);
    const software = makeCluster('en', 'software-engineer-salary', 30,
      ['softwar', 'engineer', 'salary'], ['switzerland']);
    expect(jobMatchesCluster(activeJob({ title: 'Software Engineer' }), software)).toBe(true);
    expect(jobMatchesCluster(activeJob({ title: 'Mechanical Engineer' }), software)).toBe(false);
  });

  it.each([['HR Manager', ['hr', 'manager']], ['IT Support', ['it', 'support']]] as const)('matches short exact acronyms: %s', (title, roles) => {
    const c = makeCluster('it', 'short-role', 10, [...roles], []);
    expect(jobMatchesCluster(activeJob({ title }), c)).toBe(true);
  });

  it('does not use the preposition in as the informatics profession', () => {
    const c = makeCluster('it', 'specialista-informatica', 10, ['specialist', 'informatic'], []);
    expect(jobMatchesCluster(activeJob({ title: 'Specialista in neurologia' }), c)).toBe(false);
    expect(jobMatchesCluster(activeJob({ title: 'Specialista informatica' }), c)).toBe(true);
  });

  it('does not match a job whose title has no role overlap', () => {
    const job = activeJob({ title: 'Pastry Chef', addressLocality: 'Lugano' });
    expect(jobMatchesCluster(job, cluster)).toBe(false);
  });

  it('requires locale-specific descriptions (>=50 words) for activity', () => {
    const job = activeJob({ title: 'Chauffeur Kat. C' });
    // Override description to be too short for EN
    job.descriptionByLocale = { en: 'short' };
    expect(jobMatchesCluster(job, { ...cluster, locale: 'en' })).toBe(false);
  });

  it('respects region gate when cluster has specific cities (not catch-all svizzera/ticino)', () => {
    const c: OrphanQueryCluster = makeCluster('it', 'infermiere-lugano', 12, ['infermier'], ['lugano']);
    const luganoJob = activeJob({ title: 'Infermiere', location: 'Lugano', addressLocality: 'Lugano' });
    const luzernJob = activeJob({ title: 'Infermiere', location: 'Luzern', addressLocality: 'Luzern' });
    expect(jobMatchesCluster(luganoJob, c)).toBe(true);
    expect(jobMatchesCluster(luzernJob, c)).toBe(false);
  });

  it('geo-query (generic role + named city) matches by locality, not by title token', () => {
    // "lavoro stabio svizzera" — role token is the generic word "lavoro".
    // Must surface Stabio jobs regardless of their title, and must NOT surface
    // jobs in another Swiss locality (the broad "svizzera" token alone must not
    // satisfy the geo gate). Regression for the wrong-city doorway bug.
    const c: OrphanQueryCluster = makeCluster('it', 'lavoro-stabio-svizzera', 30, ['lavor'], ['stabio', 'svizzera']);
    const stabioJob = activeJob({ title: 'Operatore di produzione', location: 'Stabio', addressLocality: 'Stabio' });
    const zurichJob = activeJob({ title: 'Operatore di produzione', location: 'Zürich', addressLocality: 'Zürich' });
    expect(jobMatchesCluster(stabioJob, c)).toBe(true);
    expect(jobMatchesCluster(zurichJob, c)).toBe(false);
  });

  it('geo-query with a city-only region (no broad token) still matches by locality', () => {
    const c: OrphanQueryCluster = makeCluster('it', 'lavoro-mendrisio', 20, ['lavor'], ['mendrisio']);
    const mendrisioJob = activeJob({ title: 'Magazziniere', location: 'Mendrisio', addressLocality: 'Mendrisio' });
    const luganoJob = activeJob({ title: 'Magazziniere', location: 'Lugano', addressLocality: 'Lugano' });
    expect(jobMatchesCluster(mendrisioJob, c)).toBe(true);
    expect(jobMatchesCluster(luganoJob, c)).toBe(false);
  });

  it('city gate is prefix-only: a short city token does NOT bleed a foreign city sharing its prefix', () => {
    // Region 'manno' (TI) must NOT match a job in 'Männedorf' (ZH). The old
    // bidirectional fuzzy matcher sliced 'mannedorf'→'mann' and accepted
    // 'manno'.startsWith('mann'); the locality gate requires the job location to
    // actually begin with the searched city.
    const geo: OrphanQueryCluster = makeCluster('it', 'lavoro-manno', 20, ['lavor'], ['manno']);
    const mannoJob = activeJob({ title: 'Magazziniere', location: 'Manno', addressLocality: 'Manno' });
    const maennedorfJob = activeJob({ title: 'Magazziniere', location: 'Männedorf', addressLocality: 'Männedorf' });
    expect(jobMatchesCluster(mannoJob, geo)).toBe(true);
    expect(jobMatchesCluster(maennedorfJob, geo)).toBe(false);

    // Same guard on the profession+city branch (role token is specific).
    const prof: OrphanQueryCluster = makeCluster('it', 'magazziniere-manno', 20, ['magazzinier'], ['manno']);
    expect(jobMatchesCluster(mannoJob, prof)).toBe(true);
    expect(jobMatchesCluster(maennedorfJob, prof)).toBe(false);
  });

  it('profession + named city + broad token: broad does NOT override the city gate', () => {
    const c: OrphanQueryCluster = makeCluster('it', 'lavoro-oss-a-stabio-svizzera', 15, ['lavor', 'oss'], ['stabio', 'svizzera']);
    const ossStabio = activeJob({ title: 'OSS operatore socio sanitario', location: 'Stabio', addressLocality: 'Stabio' });
    const ossLugano = activeJob({ title: 'OSS operatore socio sanitario', location: 'Lugano', addressLocality: 'Lugano' });
    expect(jobMatchesCluster(ossStabio, c)).toBe(true);
    expect(jobMatchesCluster(ossLugano, c)).toBe(false);
  });

  it('broad-only region (svizzera/ticino) keeps site-wide coverage', () => {
    const c: OrphanQueryCluster = makeCluster('it', 'chauffeur-ticino', 30, ['chauffeur'], ['ticino']);
    const anywhere = activeJob({ title: 'Chauffeur Kat. C', location: 'Brunegg', addressLocality: 'Brunegg' });
    expect(jobMatchesCluster(anywhere, c)).toBe(true);
  });

  it('filterMatchingJobs returns at most `limit` jobs sorted by postedDate desc', () => {
    const jobs: OrphanCountableJob[] = Array.from({ length: 10 }).map((_, i) =>
      activeJob({
        title: 'Chauffeur Kat. C',
        addressLocality: 'Brunegg',
        postingDateSource: 'reported',
        postedDate: new Date(Date.now() - (10 - i) * 86400000).toISOString(),
      }),
    );
    const out = filterMatchingJobs(jobs, cluster, 5);
    expect(out).toHaveLength(5);
    const dates = out.map((j) => j.postedDate);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});

// ─── Small helpers ───────────────────────────────────────────
describe('selectOrphanLandingJobs — explicit Ticino coverage (GEO audit 2026-10-31)', () => {
  const architect = (canton: string, location: string, slug: string) =>
    activeJob({
      title: 'Architetto',
      titleByLocale: { it: 'Architetto', en: 'Architect', de: 'Architekt', fr: 'Architecte' },
      canton,
      location,
      addressLocality: location,
      slug,
    });
  const ticinoQuery = makeCluster('it', 'offerte-di-lavoro-architetto-ticino', 30, ['architett'], ['ticino']);

  it('keeps broader matches indexable and distinguishes Ticino from wider Swiss coverage', () => {
    const jobs = [architect('ZH', 'Zurigo', 'a'), architect('BE', 'Berna', 'b'), architect('VD', 'Losanna', 'c'), architect('TI', 'Lugano', 'd')];
    const selected = selectOrphanLandingJobs(jobs, ticinoQuery, 15, 3);
    expect(selected.regionRelevant).toBe(true);
    expect(selected.jobs).toHaveLength(4);
    expect(selected.regionCoverage).toEqual({
      region: 'ticino',
      regionMatchCount: 1,
      outsideRegionMatchCount: 3,
      unresolvedRegionMatchCount: 0,
      totalMatchCount: 4,
      resultScope: 'broader',
    });

    const rendered = __renderOrphanLandingPage({
      cluster: ticinoQuery,
      matchingJobs: selected.jobs,
      regionRelevant: selected.regionRelevant,
      regionCoverage: selected.regionCoverage,
      strings: {},
      knownSlugsByLocale: new Map(ORPHAN_LANDING_LOCALES.map((locale) => [locale, new Set<string>()])),
    });
    expect(rendered.indexable).toBe(true);
    expect(rendered.html).toMatch(/data-orphan-region-coverage=(?:"ticino"|ticino)/);
    expect(rendered.html).toContain('Ticino: 1; fuori dal Ticino: 3 (4 totali)');
    expect(rendered.html).toContain('quelle verificate in Ticino sono sotto soglia');
    expect(rendered.regionCoverageWordCount).toBeGreaterThan(20);
    expect(rendered.regionCoverageResultScope).toBe('broader');

    const roleTokens = { it: 'architett', en: 'architect', de: 'architekt', fr: 'architect' } as const;
    const addedWordsByLocale = ORPHAN_LANDING_LOCALES.map((locale) => {
      const clusterForLocale = makeCluster(locale, `architect-ticino-${locale}`, 30, [roleTokens[locale]], ['ticino']);
      const selectedForLocale = selectOrphanLandingJobs(jobs, clusterForLocale, 15, 3);
      const page = __renderOrphanLandingPage({
        cluster: clusterForLocale,
        matchingJobs: selectedForLocale.jobs,
        regionRelevant: selectedForLocale.regionRelevant,
        regionCoverage: selectedForLocale.regionCoverage,
        strings: {},
        knownSlugsByLocale: new Map(ORPHAN_LANDING_LOCALES.map((candidate) => [candidate, new Set<string>()])),
      });
      expect(page.indexable, locale).toBe(true);
      return page.regionCoverageWordCount;
    });
    const averageAddedCoverageWords = addedWordsByLocale.reduce((sum, count) => sum + count, 0) / addedWordsByLocale.length;
    expect(averageAddedCoverageWords).toBeGreaterThan(20);
    console.info(`[orphan Ticino coverage] ${ORPHAN_LANDING_LOCALES.length} locale pages indexable with wider matches; ${averageAddedCoverageWords.toFixed(1)} average coverage words added per page`);
  });

  it('with enough jobs in Ticino the page shows only those', () => {
    const jobs = [architect('ZH', 'Zurigo', 'a'), architect('TI', 'Lugano', 'b'), architect('TI', 'Bellinzona', 'c'), architect('TI', 'Locarno', 'd')];
    const selected = selectOrphanLandingJobs(jobs, ticinoQuery, 15, 3);
    expect(selected.regionRelevant).toBe(true);
    expect(selected.jobs.map((job) => job.slug).sort()).toEqual(['b', 'c', 'd']);
    expect(selected.regionCoverage).toMatchObject({
      regionMatchCount: 3,
      outsideRegionMatchCount: 1,
      totalMatchCount: 4,
      resultScope: 'ticino',
    });
  });

  it('looks past the limit: recent jobs elsewhere do not hide jobs in Ticino', () => {
    const elsewhere = Array.from({ length: 5 }, (_, i) => architect('ZH', 'Zurigo', `zh-${i}`));
    const jobs = [...elsewhere, architect('TI', 'Lugano', 'x'), architect('TI', 'Lugano', 'y'), architect('TI', 'Lugano', 'z')];
    const selected = selectOrphanLandingJobs(jobs, ticinoQuery, 3, 3);
    expect(selected.regionRelevant).toBe(true);
    expect(selected.jobs.map((job) => job.slug).sort()).toEqual(['x', 'y', 'z']);
  });

  it('keeps the minimum match gate when the wider result set is still too small', () => {
    const jobs = [architect('ZH', 'Zurigo', 'a'), architect('TI', 'Lugano', 'b')];
    const selected = selectOrphanLandingJobs(jobs, ticinoQuery, 15, 3);
    expect(selected.regionRelevant).toBe(false);
    expect(selected.regionCoverage).toMatchObject({ totalMatchCount: 2, resultScope: 'broader' });
  });

  it('keeps unknown locations out of the Ticino and outside-Ticino counts', () => {
    const jobs = [
      architect('TI', 'Lugano', 'ti'),
      architect('', 'Sede non verificata', 'unknown-a'),
      architect('', 'Sede non verificata', 'unknown-b'),
      architect('', 'Sede non verificata', 'unknown-c'),
      architect('XX', 'Lugano', 'conflicting-canton'),
    ];
    const selected = selectOrphanLandingJobs(jobs, ticinoQuery, 15, 3);
    expect(selected.regionRelevant).toBe(true);
    expect(selected.regionCoverage).toMatchObject({
      regionMatchCount: 1,
      outsideRegionMatchCount: 0,
      unresolvedRegionMatchCount: 4,
      totalMatchCount: 5,
      resultScope: 'broader',
    });
    const rendered = __renderOrphanLandingPage({
      cluster: ticinoQuery,
      matchingJobs: selected.jobs,
      regionRelevant: selected.regionRelevant,
      regionCoverage: selected.regionCoverage,
      strings: {},
      knownSlugsByLocale: new Map(ORPHAN_LANDING_LOCALES.map((locale) => [locale, new Set<string>()])),
    });
    expect(rendered.indexable).toBe(true);
    expect(rendered.html).toContain('Ticino: 1; fuori dal Ticino: 0; cantone non verificato: 4');
  });

  it('leaves a nationwide query alone', () => {
    const c = makeCluster('it', 'architetto-svizzera', 30, ['architett'], ['svizzera']);
    const selected = selectOrphanLandingJobs([architect('ZH', 'Zurigo', 'a')], c, 15, 3);
    expect(selected).toEqual({ jobs: [expect.objectContaining({ slug: 'a' })], regionRelevant: true });
  });

  it('lets a city in the query decide over the Ticino token', () => {
    const c = makeCluster('it', 'architetto-lugano-ticino', 30, ['architett'], ['lugano', 'ticino']);
    const selected = selectOrphanLandingJobs([architect('TI', 'Lugano', 'a')], c, 15, 3);
    expect(selected.regionRelevant).toBe(true);
  });
});

describe('orphanQueryData — helpers', () => {
  it('median returns 0 for empty / all-zero input', () => {
    expect(median([])).toBe(0);
    expect(median([0, 0, 0])).toBe(0);
  });

  it('median handles odd + even lengths', () => {
    expect(median([10, 20, 30])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25);
  });

  it('topCounts sorts by frequency desc and caps at n', () => {
    const res = topCounts(['a', 'a', 'b', 'c', 'b', 'a', 'd'], 2);
    expect(res).toEqual([
      { name: 'a', count: 3 },
      { name: 'b', count: 2 },
    ]);
  });

  it('topCounts ignores empty/undefined names', () => {
    expect(topCounts(['x', '', undefined, null, 'x'], 5)).toEqual([{ name: 'x', count: 2 }]);
  });
});

// ─── Clustering script contract ─────────────────────────────
describe('cluster-orphan-queries.mjs — deterministic output', () => {
  const inputPath = path.join(ROOT, 'data', 'gsc-orphan-queries.json');
  // FUORI dal repository. Questo caso ESEGUE lo script, e lo script scrive:
  // puntarlo al percorso canonico faceva riscrivere un file TRACCIATO a ogni
  // `npm test`, lasciando il working tree sporco di un diff di cron che non
  // c'entra con ciò su cui si sta lavorando — e che un `git add -A` in una
  // sessione agent porta dentro una PR qualsiasi. È successo il 2026-09-04.
  const outputPath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-clusters-')),
    'gsc-orphan-queries-clusters.json',
  );

  it('rispetta GSC_ORPHAN_CLUSTERS_OUT e non tocca il file tracciato', () => {
    // La regressione da impedire non e' un output sbagliato, e' un EFFETTO
    // COLLATERALE: prima, eseguire questo caso riscriveva
    // data/gsc-orphan-queries-clusters.json nel working tree. Il test passava
    // lo stesso, quindi nulla lo segnalava — se ne accorgeva l'agente dopo, con
    // un file di cron finito nello stage di una PR che non c'entrava.
    const tracked = path.join(ROOT, 'data', 'gsc-orphan-queries-clusters.json');
    const before = fs.existsSync(tracked) ? fs.readFileSync(tracked, 'utf-8') : null;
    const redirect = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-guard-')), 'out.json');

    execFileSync('node', ['scripts/cluster-orphan-queries.mjs'], {
      cwd: ROOT,
      stdio: 'pipe',
      env: {
        ...process.env,
        GSC_ORPHAN_CLUSTERS_OUT: redirect,
        // In CI l'override vuole un opt-in esplicito: senza, lo script scrive
        // il percorso canonico (scripts/lib/resolve-output-path.mjs).
        GSC_ORPHAN_CLUSTERS_OUT_ALLOW_CI: '1',
      },
    });

    expect(fs.existsSync(redirect), 'lo script ha ignorato GSC_ORPHAN_CLUSTERS_OUT').toBe(true);
    const after = fs.existsSync(tracked) ? fs.readFileSync(tracked, 'utf-8') : null;
    expect(after, 'lo script ha scritto il file TRACCIATO nonostante il redirect').toBe(before);
  });

  // Dato vivo: i cluster nascono da data/gsc-orphan-queries.json, lo snapshot GSC che il cron riscrive.
  it.skipIf(SKIP_LIVE_DATA)('produces a valid clusters file when run against the repo data', () => {
    if (!fs.existsSync(inputPath)) {
      // Missing input is OK in CI — plugin degrades gracefully.
      return;
    }
    execFileSync('node', ['scripts/cluster-orphan-queries.mjs'], {
      cwd: ROOT,
      stdio: 'pipe',
      env: { ...process.env, GSC_ORPHAN_CLUSTERS_OUT: outputPath, GSC_ORPHAN_CLUSTERS_OUT_ALLOW_CI: '1' },
    });
    const parsed = JSON.parse(fs.readFileSync(outputPath, 'utf-8'));
    expect(parsed).toHaveProperty('generatedAt');
    expect(parsed).toHaveProperty('clusters');
    expect(Array.isArray(parsed.clusters)).toBe(true);

    for (const c of parsed.clusters) {
      // ≥5 cumulative impressions (hard gate — thin-content safety lives
      // downstream in the build plugin via MIN_MATCHING_JOBS + word count)
      expect(c.totalImpressions).toBeGreaterThanOrEqual(5);
      // Must carry identifying metadata
      expect(typeof c.canonicalQuery).toBe('string');
      expect(typeof c.canonicalSlug).toBe('string');
      expect(c.canonicalSlug.length).toBeGreaterThan(0);
      expect(ORPHAN_LANDING_LOCALES).toContain(c.locale);
      // Queries array non-empty
      expect(Array.isArray(c.queries)).toBe(true);
      expect(c.queries.length).toBeGreaterThan(0);
    }

    // Cluster IDs unique
    const ids = parsed.clusters.map((c: { clusterId: string }) => c.clusterId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Dato vivo: incrocia i cluster GSC con il registro data/all-known-job-slugs/**, entrambi riscritti dai cron.
  it.skipIf(SKIP_LIVE_DATA)('skips clusters whose canonical slug collides with a known job slug', () => {
    // La condizione e' ancorata a `inputPath`, non a `outputPath`: quest'ultimo
    // vive in os.tmpdir() e lo scrive il caso precedente, che salta esattamente
    // quando manca lo stesso `inputPath`. Guardare l'output significherebbe
    // trasformare quella skip in un verde silenzioso proprio sulla regressione
    // che questo caso esiste per intercettare (collisione slug cluster↔job =
    // doorway duplicato indicizzato). Le due skip sono la stessa skip.
    if (!fs.existsSync(inputPath) || !knownSlugsStoreExists(ROOT)) return;
    expect(
      fs.existsSync(outputPath),
      'i cluster non sono stati prodotti: il guard anti-collisione non ha nulla da verificare',
    ).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(outputPath, 'utf-8'));
    const known = readAllKnownJobSlugs(ROOT);
    const knownKeys = new Set(Object.keys(known || {}));
    for (const c of parsed.clusters) {
      expect(knownKeys.has(c.canonicalSlug)).toBe(false);
    }
  });
});

// ─── Fixture helpers ─────────────────────────────────────────

function makeCluster(
  locale: 'it' | 'en' | 'de' | 'fr',
  slug: string,
  impressions: number,
  roleTokens: string[],
  regionTokens: string[],
): OrphanQueryCluster {
  return {
    clusterId: `${locale}-${slug}`,
    locale,
    canonicalQuery: slug.replace(/-/g, ' '),
    canonicalSlug: slug,
    roleTokens,
    regionTokens,
    totalImpressions: impressions,
    totalClicks: 0,
    queries: [{ query: slug.replace(/-/g, ' '), clicks: 0, impressions }],
  };
}

function activeJob(partial: Partial<OrphanCountableJob>): OrphanCountableJob {
  const longDescription = 'This job description contains more than fifty words so that the activity gate passes during the filterMatchingJobs invocation; it describes the role, the responsibilities, the benefits, the requirements, the schedule, the compensation bracket, the ideal candidate profile, and the onboarding process along with details about training, tenure, mobility, equipment, relocation, and career development pathways.';
  return {
    title: 'Generic Role',
    company: 'Acme AG',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postedDate: '2026-04-18',
    description: longDescription,
    descriptionByLocale: {
      it: longDescription,
      en: longDescription,
      de: longDescription,
      fr: longDescription,
    },
    slug: 'generic-role-acme',
    ...partial,
  };
}

describe('orphan landing active-detail inventory', () => {
  it('derives count, salary and ItemList from live stable winners that own the locale route', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-live-inventory-'));
    const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
    const salaryJob = (
      id: string,
      min: number,
      datePosted: string,
      slug: string,
      title: string,
      extra: Partial<OrphanCountableJob> = {},
    ): OrphanCountableJob => activeJob({
      id,
      title,
      company: `Clinic ${id}`,
      canton: 'TI',
      location: 'Lugano',
      addressLocality: 'Lugano',
      datePosted,
      slug,
      slugByLocale: { it: slug },
      salarySource: 'reported',
      salaryMin: min,
      salaryMax: min + 20_000,
      currency: 'CHF',
      ...extra,
    });
    const expiredStale = salaryJob('expired-pair', 980_000, daysAgo(1), 'nurse-expired-stale', 'Nurse expired stale', {
      expiredAt: daysAgo(1),
    });
    const expiredSurvivor = salaryJob('expired-pair', 50_000, daysAgo(30), 'nurse-expired-current', 'Nurse expired survivor');
    const retiredStale = salaryJob('retired-pair', 970_000, daysAgo(1), 'nurse-retired-stale', 'Nurse retired stale', {
      sourceIdentity: 'url:https://www.air-zermatt.ch/en/service/vacancies/paramedic-with-some-airport-duty-100-571',
    });
    const retiredSurvivor = salaryJob('retired-pair', 60_000, daysAgo(20), 'nurse-retired-current', 'Nurse retired survivor');
    const duplicateOlder = salaryJob('duplicate-pair', 960_000, daysAgo(30), 'nurse-duplicate-old', 'Nurse duplicate old');
    const duplicateWinner = salaryJob('duplicate-pair', 70_000, daysAgo(2), 'nurse-duplicate-current', 'Nurse duplicate current');
    const routeCollisionOlder = salaryJob('route-old', 950_000, daysAgo(30), 'nurse-shared-route', 'Nurse collision old');
    const routeCollisionWinner = salaryJob('route-new', 80_000, daysAgo(3), 'nurse-shared-route', 'Nurse collision current');
    const extra = salaryJob('extra', 90_000, daysAgo(4), 'nurse-extra', 'Nurse extra');
    const expiredOnly = salaryJob('expired-only', 940_000, daysAgo(1), 'nurse-expired-only', 'Nurse expired only', {
      expiredAt: daysAgo(1),
    });
    const writeRows = (relativePath: string, jobs: OrphanCountableJob[]): void => {
      const target = path.join(root, relativePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(jobs));
    };

    try {
      // Put duplicate candidates in different producer files: stable winner
      // ordering, rather than file order, must choose the published record.
      writeRows('data/jobs.json', [expiredStale, retiredStale, duplicateOlder, routeCollisionOlder, expiredOnly]);
      writeRows('data/jobs/by-crawler/clinic.json', [expiredSurvivor, retiredSurvivor, duplicateWinner, routeCollisionWinner, extra]);

      const jobsByLocale = loadAllJobs(root);
      const cluster = {
        ...makeCluster('it', 'nurse-lugano-salary', 20, ['nurs'], ['lugano']),
        canonicalQuery: 'nurse Lugano salary',
      };
      const jobs = selectOrphanLandingJobs(jobsByLocale.get('it') ?? [], cluster, 15, 3).jobs;
      const rendered = __renderOrphanLandingPage({
        cluster,
        matchingJobs: jobs,
        strings: {},
        knownSlugsByLocale: new Map(),
      });
      const median = searchSalaryMedian(jobs);

      expect(rendered.matchingJobsCount).toBe(5);
      expect(median).toBe(80_000);
      expect(rendered.html).toContain(buildSalaryAnswer('it', `CHF ${median.toLocaleString('de-CH')}`));
      expect(rendered.html).toContain('Nurse expired survivor');
      expect(rendered.html).toContain('Nurse retired survivor');
      expect(rendered.html).toContain('Nurse duplicate current');
      expect(rendered.html).toContain('Nurse collision current');
      expect(rendered.html).not.toContain('Nurse expired stale');
      expect(rendered.html).not.toContain('Nurse retired stale');
      expect(rendered.html).not.toContain('Nurse duplicate old');
      expect(rendered.html).not.toContain('Nurse collision old');
      expect(rendered.html).not.toContain('Nurse expired only');
      expect(rendered.html).not.toContain('/nurse-duplicate-old/');
      expect(rendered.html).toContain('/nurse-duplicate-current/');

      const schemas = Array.from(rendered.html.matchAll(
        /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
      )).map(([, payload]) => JSON.parse(payload!));
      const itemList = schemas.find((schema) => schema['@type'] === 'ItemList');
      expect(itemList?.numberOfItems).toBe(5);
      const itemNames = itemList?.itemListElement.map((item: { name: string }) => item.name) ?? [];
      expect(itemNames).toContain('Nurse duplicate current');
      expect(itemNames).toContain('Nurse collision current');
      expect(itemNames).not.toContain('Nurse collision old');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
