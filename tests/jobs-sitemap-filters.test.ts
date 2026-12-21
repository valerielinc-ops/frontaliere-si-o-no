/**
 * sitemap-jobs.xml crawl-budget filters (seo/sitemap-crawl-budget).
 *
 * Lightweight unit tests for the shared filter predicate used by the sitemap
 * generator in `build-plugins/jobsSeoPagesPlugin.ts`. The generator itself is
 * a multi-thousand-line Vite plugin with filesystem side-effects, so these
 * fixtures exercise its eligibility contract without spawning a full build.
 *
 * The predicates under test:
 *   1. thin-content filter   — IT description must have >= 50 words
 *   2. needsRetranslation    — keep the source-locale IT canonical, skip jobs
 *                              whose IT copy is still pending translation
 *   3. locale indexability   — sitemap and HTML robots use the same localized
 *                              source-content and self-canonical decision
 *
 * Run: npx vitest run tests/jobs-sitemap-filters.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  isActiveJobLocaleIndexable,
  isActiveJobLocaleSitemapEligible,
  isActiveJobSitemapEligible,
  isActiveJobSitemapGroupCandidate,
  activeJobSitemapAlternates,
  isNewJobLocaleSitemapEligible,
  pendingTranslationSourceLocale,
  NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ,
  type ActiveJobSitemapCandidate,
  type ActiveJobSitemapLocale,
} from '../build-plugins/shared/activeJobSitemapEligibility';
import {
  NEW_JOBS_WINDOW_MS,
  createNewJobsCoverage,
  formatNewJobsCoverageLog,
  newJobFirstSeenIso,
  parseNewJobsSitemapBlocks,
  renderNewJobsSitemap,
  renderNewJobsSitemapEntry,
} from '../scripts/lib/new-jobs-sitemap.mjs';

interface SitemapJob extends ActiveJobSitemapCandidate {
  title?: string;
  company?: string;
  location?: string;
}

const descriptionWithWords = (count: number): string =>
  Array.from({ length: count }, (_, i) => `word${i}`).join(' ');

const INDEXABLE_DESC = descriptionWithWords(50);
const CANONICAL_URL = 'https://frontaliereticino.ch/en/find-jobs-zurich/example/';
const selfCanonicalDecision = {
  canonicalUrl: CANONICAL_URL,
  effectiveCanonicalUrl: CANONICAL_URL,
  hasIndexableRenderedBody: true,
  sourceDetailWordCount: 50,
};

describe('sitemap-jobs.xml eligibility filter', () => {
  it('includes a normal job with ≥50 words IT description', () => {
    const job: SitemapJob = {
      title: 'Infermiere',
      company: 'EOC',
      location: 'Bellinzona',
      description: INDEXABLE_DESC,
    };
    expect(isActiveJobSitemapEligible(job)).toBe(true);
  });

  it('excludes jobs with thin content (<50 words) — preserves FRO-278 behaviour', () => {
    const job: SitemapJob = {
      title: 'Short',
      company: 'Acme',
      location: 'Lugano',
      description: descriptionWithWords(49),
    };
    expect(isActiveJobSitemapEligible(job)).toBe(false);
  });

  it('excludes non-IT source jobs whose IT translation is still pending', () => {
    const job: SitemapJob = {
      title: 'Store Manager',
      company: 'Prada',
      location: 'Zurich',
      description: INDEXABLE_DESC,
      needsRetranslation: true,
      sourceLang: 'en',
    };
    expect(isActiveJobSitemapEligible(job)).toBe(false);
  });

  it('keeps an IT-source job when only its foreign-locale translations are pending', () => {
    const job: SitemapJob = {
      description: INDEXABLE_DESC,
      needsRetranslation: true,
      sourceLang: 'it',
    };
    expect(isActiveJobSitemapEligible(job)).toBe(true);
  });

  it('defaults a missing source language to IT while translations are pending', () => {
    const job: SitemapJob = {
      description: INDEXABLE_DESC,
      needsRetranslation: true,
    };
    expect(isActiveJobSitemapEligible(job)).toBe(true);
  });

  it('keeps jobs where needsRetranslation is falsy (undefined / false)', () => {
    const jobUndef: SitemapJob = {
      description: INDEXABLE_DESC,
    };
    const jobFalse: SitemapJob = {
      description: INDEXABLE_DESC,
      needsRetranslation: false,
    };
    expect(isActiveJobSitemapEligible(jobUndef)).toBe(true);
    expect(isActiveJobSitemapEligible(jobFalse)).toBe(true);
  });

  it('prefers descriptionByLocale.it over description when both exist', () => {
    const job: SitemapJob = {
      description: 'short',
      descriptionByLocale: { it: INDEXABLE_DESC },
    };
    expect(isActiveJobSitemapEligible(job)).toBe(true);
  });

  it('strips HTML tags before counting words (so HTML-heavy descriptions are judged by text density)', () => {
    const tagged = `<p><strong>Benefits</strong></p>${'<li>word</li>'.repeat(49)}<p>final</p>`;
    const job: SitemapJob = { description: tagged };
    expect(isActiveJobSitemapEligible(job)).toBe(true);
  });

  it('excludes a locale that the renderer classifies as noindex even when the Italian group is eligible', () => {
    const job: SitemapJob = {
      descriptionByLocale: {
        it: INDEXABLE_DESC,
      },
    };

    expect(isActiveJobSitemapEligible(job)).toBe(true);
    expect(isActiveJobLocaleIndexable(job, 'en', {
      ...selfCanonicalDecision,
      hasIndexableRenderedBody: false,
      sourceDetailWordCount: 49,
    })).toBe(false);
  });

  it('preserves the renderer body branch when localized content is indexable', () => {
    const job: SitemapJob = {
      descriptionByLocale: { it: INDEXABLE_DESC },
    };

    expect(isActiveJobLocaleIndexable(job, 'en', {
      ...selfCanonicalDecision,
      hasIndexableRenderedBody: true,
      sourceDetailWordCount: 1,
    })).toBe(true);
  });

  it('preserves indexability from complete aggregated canonical source content', () => {
    const job: SitemapJob = {
      descriptionByLocale: { it: INDEXABLE_DESC },
    };

    expect(isActiveJobLocaleIndexable(job, 'fr', {
      ...selfCanonicalDecision,
      hasIndexableRenderedBody: false,
      sourceDetailWordCount: 50,
    })).toBe(true);
  });

  it('keeps a fallback-only renderer page indexable without advertising an unproven locale', () => {
    const job: SitemapJob = {
      descriptionByLocale: { it: INDEXABLE_DESC },
    };
    const sourceBackedPrepass = {
      ...selfCanonicalDecision,
      hasIndexableRenderedBody: false,
      sourceDetailWordCount: 49,
    };
    const renderedFallbackDecision = {
      ...sourceBackedPrepass,
      sourceDetailWordCount: 50,
    };

    expect(isActiveJobLocaleSitemapEligible(job, 'de', sourceBackedPrepass)).toBe(false);
    expect(isActiveJobLocaleIndexable(job, 'de', renderedFallbackDecision)).toBe(true);
  });

  it('excludes a locale whose emitted detail canonical points elsewhere', () => {
    const job: SitemapJob = {
      descriptionByLocale: { it: INDEXABLE_DESC, en: INDEXABLE_DESC },
    };

    expect(isActiveJobLocaleIndexable(job, 'en', {
      canonicalUrl: CANONICAL_URL,
      effectiveCanonicalUrl: 'https://frontaliereticino.ch/en/companies/example/',
      hasIndexableRenderedBody: true,
      sourceDetailWordCount: 50,
    })).toBe(false);
  });

  it('keeps the existing IT-source pending-translation policy for indexable locale pages', () => {
    const job: SitemapJob = {
      descriptionByLocale: {
        it: INDEXABLE_DESC,
        en: INDEXABLE_DESC,
      },
      needsRetranslation: true,
      sourceLang: 'it',
    };

    expect(isActiveJobLocaleIndexable(job, 'it', {
      ...selfCanonicalDecision,
    })).toBe(true);
    expect(isActiveJobLocaleIndexable(job, 'en', selfCanonicalDecision)).toBe(true);
  });

  it('keeps locale robots indexable when the separate Italian sitemap group is below threshold', () => {
    const job: SitemapJob = {
      descriptionByLocale: {
        it: descriptionWithWords(49),
        en: INDEXABLE_DESC,
      },
    };

    expect(isActiveJobLocaleIndexable(job, 'en', selfCanonicalDecision)).toBe(true);
    expect(isActiveJobLocaleSitemapEligible(job, 'en', selfCanonicalDecision)).toBe(false);
  });

  it('keeps locale robots independent when the Italian sitemap translation is pending', () => {
    const job: SitemapJob = {
      descriptionByLocale: {
        it: INDEXABLE_DESC,
        de: INDEXABLE_DESC,
      },
      needsRetranslation: true,
      sourceLang: 'de',
    };

    expect(isActiveJobLocaleIndexable(job, 'de', selfCanonicalDecision)).toBe(true);
    // The Italian group is out, the page in the source language is not.
    expect(isActiveJobSitemapEligible(job)).toBe(false);
    expect(isActiveJobLocaleSitemapEligible(job, 'de', selfCanonicalDecision)).toBe(true);
    expect(isActiveJobLocaleSitemapEligible(job, 'it', selfCanonicalDecision)).toBe(false);
  });

  it('does not treat a keywords-only canonical record as prepass source evidence', () => {
    const source = readFileSync(
      new URL('../build-plugins/shared/activeJobLocaleIndexabilityEvidence.ts', import.meta.url),
      'utf8',
    );
    const start = source.indexOf('export function resolveSourceBackedLocaleIndexabilitySignals(');
    const end = source.indexOf('export function isActiveJobLocaleAdmitted(', start);
    const resolver = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(resolver).toContain('const canonicalLocale = canonicalLocaleHasSignal(canonicalLocaleRaw)');
    expect(resolver).toContain('cleanItems(canonicalLocale?.keywords, 8)');
    expect(resolver).not.toContain('cleanItems(canonicalLocaleRaw?.keywords, 8)');
  });
});

describe('pending translation: sitemap eligibility per locale', () => {
  const LOCALES: ActiveJobSitemapLocale[] = ['it', 'en', 'de', 'fr'];
  const NOW = Date.parse('2026-12-19T18:00:00.000Z');
  const url = (locale: string) => `https://frontaliereticino.ch/${locale === 'it' ? '' : `${locale}/`}jobs/${locale}-example/`;
  const decisionFor = (locale: string, overrides: Record<string, unknown> = {}) => ({
    canonicalUrl: url(locale),
    effectiveCanonicalUrl: url(locale),
    hasIndexableRenderedBody: true,
    sourceDetailWordCount: 50,
    ...overrides,
  });
  /** What the sitemap writer does for a job: one new-jobs row per listed locale. */
  function listedLocales(job: SitemapJob, decisions: Record<string, unknown> = {}): ActiveJobSitemapLocale[] {
    if (!isActiveJobSitemapGroupCandidate(job)) return [];
    return LOCALES.filter((locale) => isActiveJobLocaleSitemapEligible(
      job,
      locale,
      decisionFor(locale, (decisions[locale] as Record<string, unknown>) ?? {}),
    ));
  }
  function newJobsDocument(jobs: Array<{ job: SitemapJob & { firstSeenAt?: string }; decisions?: Record<string, unknown> }>) {
    const blocks: string[] = [];
    const coverage = createNewJobsCoverage();
    for (const { job, decisions } of jobs) {
      const firstSeen = newJobFirstSeenIso(job, NOW);
      if (!firstSeen) continue;
      const locales = listedLocales(job, decisions);
      if (locales.length === 0) {
        coverage.record({ listed: false, reason: isActiveJobSitemapGroupCandidate(job) ? 'noIndexableOwnedUrl' : 'thinDescription' });
        continue;
      }
      const sourceLocaleOnly = job.needsRetranslation === true && job.sourceLang !== 'it';
      // A group of one page has no hreflang annotation; a regular group keeps its mesh.
      const alternates = sourceLocaleOnly
        ? []
        : [
          ...locales.map((l) => ({ hreflang: l, href: url(l) })),
          { hreflang: 'x-default', href: url('it') },
        ];
      for (const l of locales) blocks.push(renderNewJobsSitemapEntry({ loc: url(l), alternates, lastmod: firstSeen }));
      coverage.record({ listed: true, sourceLocaleOnly });
    }
    return { xml: renderNewJobsSitemap(blocks), coverage: coverage.summary() };
  }
  const pendingDe = (firstSeenAt: string): SitemapJob & { firstSeenAt?: string } => ({
    descriptionByLocale: { it: INDEXABLE_DESC, de: INDEXABLE_DESC },
    needsRetranslation: true,
    sourceLang: 'de',
    firstSeenAt,
  });
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

  it('lists the de URL of a de job waiting for translation, in the shard rule and in new-jobs, and no other locale', () => {
    const job = pendingDe(hoursAgo(10));
    expect(pendingTranslationSourceLocale(job)).toBe('de');
    expect(listedLocales(job)).toEqual(['de']);

    const { xml, coverage } = newJobsDocument([{ job }]);
    const locs = parseNewJobsSitemapBlocks(xml).map((b) => /<loc>([^<]+)<\/loc>/.exec(b)![1]);
    expect(locs).toEqual([url('de')]);
    // No alternate toward a page whose body is not translated yet: no annotation at all.
    expect(xml).not.toContain(url('it'));
    expect(xml).not.toContain(url('en'));
    expect(xml).not.toContain(url('fr'));
    expect(xml).not.toContain('hreflang=');
    expect(coverage).toMatchObject({ inWindow: 1, listed: 1, sourceLocaleOnly: 1 });
  });

  it('keeps a de job seen more than 72h ago out of new-jobs (the regular shard rule still lists it)', () => {
    const job = pendingDe(new Date(NOW - NEW_JOBS_WINDOW_MS - 3_600_000).toISOString());
    expect(listedLocales(job)).toEqual(['de']);
    expect(newJobsDocument([{ job }]).xml).toBe('');
  });

  it('works for en and fr sources too, and defaults to Italian', () => {
    for (const sourceLang of ['en', 'fr'] as const) {
      const job: SitemapJob = { ...pendingDe(hoursAgo(1)), sourceLang, descriptionByLocale: { it: INDEXABLE_DESC, [sourceLang]: INDEXABLE_DESC } };
      expect(listedLocales(job)).toEqual([sourceLang]);
    }
    expect(pendingTranslationSourceLocale({ needsRetranslation: true, sourceLang: 'it' })).toBe('it');
    expect(pendingTranslationSourceLocale({ needsRetranslation: true })).toBe('it');
  });

  const fr = 'Nous recherchons une personne pour notre équipe. Vous assurez le suivi des dossiers et vous préparez les documents pour les clients. '.repeat(5);
  const itBody = 'La figura selezionata svolgerà le attività amministrative e gestirà le richieste degli utenti. Sono richieste competenze informatiche e almeno due anni di esperienza nella gestione delle pratiche. La persona collaborerà con gli altri uffici per migliorare la qualità del servizio e curerà la formazione dei nuovi colleghi. '.repeat(2);
  const en = 'We are looking for someone to join our team. You will work with our customers and prepare the documents for the new orders. '.repeat(5);
  const de = 'Wir suchen eine Person für unser Team. Sie betreuen die Kunden und bereiten die Unterlagen für die neuen Aufträge vor. '.repeat(5);
  const frenchJob: SitemapJob = {
    needsRetranslation: true,
    sourceLang: 'fr',
    titleByLocale: { it: 'Responsabile vendite', en: 'Sales Manager', fr: 'Responsable des ventes', de: 'Senior Software Engineer' },
    descriptionByLocale: { it: itBody, en, fr, de },
  };
  const alternatesFor = (job: SitemapJob, locales: ActiveJobSitemapLocale[]) =>
    activeJobSitemapAlternates(new Map(locales.map((locale) => [locale, url(locale)])), pendingTranslationSourceLocale(job), '');

  it('lists the German page with German prose even when its title is flagged as English', () => {
    const locales = listedLocales(frenchJob);
    expect(locales).toEqual(['it', 'en', 'de', 'fr']);
    expect(alternatesFor(frenchJob, locales)).toEqual([
      { hreflang: 'it', href: url('it') },
      { hreflang: 'en', href: url('en') },
      { hreflang: 'de', href: url('de') },
      { hreflang: 'fr', href: url('fr') },
      { hreflang: 'x-default', href: url('it') },
    ]);
    const withoutIt = listedLocales(frenchJob, { it: { effectiveCanonicalUrl: url('fr') } });
    expect(withoutIt).toEqual(['en', 'de', 'fr']);
    expect(alternatesFor(frenchJob, withoutIt).at(-1)).toEqual({ hreflang: 'x-default', href: url('fr') });
    expect(LOCALES.filter((locale) => isNewJobLocaleSitemapEligible(frenchJob, locale))).toEqual(['fr']);
  });

  it('rejects German prose in the Italian slot even when the Italian title is translated', () => {
    const job: SitemapJob = {
      needsRetranslation: true,
      sourceLang: 'de',
      titleByLocale: { it: 'Responsabile vendite' },
      descriptionByLocale: { it: de + ' Die Arbeit ist abwechslungsreich.', de },
    };
    expect(listedLocales(job)).toEqual(['de']);
  });

  it('rejects German prose in the English slot when the source is Italian', () => {
    const job: SitemapJob = {
      needsRetranslation: true,
      sourceLang: 'it',
      titleByLocale: { en: 'Sales Manager' },
      descriptionByLocale: { it: itBody, en: de },
    };
    expect(listedLocales(job)).toEqual(['it']);
  });

  it('excludes a well-translated English page from both sitemaps when the Italian source is thin', () => {
    const job = {
      needsRetranslation: true,
      sourceLang: 'it',
      titleByLocale: { en: 'Sales Manager' },
      descriptionByLocale: { it: descriptionWithWords(49), en },
      firstSeenAt: hoursAgo(1),
    };
    expect(isActiveJobSitemapGroupCandidate(job)).toBe(false);
    expect(isActiveJobLocaleSitemapEligible(job, 'en', decisionFor('en'))).toBe(false);
    expect(listedLocales(job)).toEqual([]);
    expect(isNewJobLocaleSitemapEligible(job, 'en')).toBe(false);
    expect(newJobsDocument([{ job }]).xml).toBe('');
  });

  it('accepts a shared short title when its description is translated', () => {
    const job = { ...frenchJob, titleByLocale: { it: 'Crew', en: 'Crew', de: 'Crew', fr: 'Crew' } };
    expect(listedLocales(job)).toEqual(['it', 'en', 'de', 'fr']);
  });

  it('records source and short descriptions as exclusions and title flags as diagnostics only', () => {
    const recordPendingContentDiagnostic = vi.fn();
    const check = (job: SitemapJob) => isActiveJobLocaleSitemapEligible(job, 'de', {
      ...decisionFor('de'),
      recordPendingContentDiagnostic,
    });
    expect(check(frenchJob)).toBe(true);
    expect(check({ ...frenchJob, descriptionByLocale: { fr, de: fr } })).toBe(false);
    expect(check({ ...frenchJob, descriptionByLocale: { fr, de: descriptionWithWords(49) } })).toBe(false);
    expect(recordPendingContentDiagnostic.mock.calls).toEqual([
      ['titleWouldExclude'], ['sourceDescription'], ['shortDescription'],
    ]);
  });

  it('produces the same sitemap rows for unflagged jobs as the previous Italian group rule', () => {
    const jobs: SitemapJob[] = [
      { ...frenchJob, needsRetranslation: false },
      { description: INDEXABLE_DESC, sourceLang: 'it' },
      { description: 'short' },
    ];
    const decisions = { de: { effectiveCanonicalUrl: url('it') } };
    const previousRows = jobs.map((job) => {
      if (!isActiveJobSitemapEligible(job)) return [];
      const locales = LOCALES.filter((locale) => isActiveJobLocaleIndexable(
        job, locale, decisionFor(locale, locale === 'de' ? decisions.de : {}),
      ));
      return [
        ...locales.map((locale) => ({ hreflang: locale, href: url(locale) })),
        { hreflang: 'x-default', href: url('it') },
      ];
    });
    expect(jobs.map((job) => alternatesFor(job, listedLocales(job, decisions)))).toEqual(previousRows);
  });

  it('lists nothing when the source-language page is not indexable or not self-canonical', () => {
    const job = pendingDe(hoursAgo(1));
    expect(listedLocales(job, { de: { hasIndexableRenderedBody: false, sourceDetailWordCount: 49 } })).toEqual([]);
    expect(listedLocales(job, { de: { effectiveCanonicalUrl: 'https://frontaliereticino.ch/de/companies/example/' } })).toEqual([]);
    const { xml, coverage } = newJobsDocument([{ job, decisions: { de: { effectiveCanonicalUrl: url('it') } } }]);
    expect(xml).toBe('');
    expect(coverage.excluded).toEqual({ noIndexableOwnedUrl: 1 });
  });

  it('measures the 50-word floor on the source-language text, never on the Italian copy', () => {
    const job: SitemapJob = {
      description: 'x',
      descriptionByLocale: { de: '', it: INDEXABLE_DESC },
      needsRetranslation: true,
      sourceLang: 'de',
    };
    const decision = { ...selfCanonicalDecision, hasIndexableRenderedBody: true, sourceDetailWordCount: 0 };
    expect(isActiveJobSitemapGroupCandidate(job)).toBe(false);
    expect(isActiveJobLocaleSitemapEligible(job, 'de', decision)).toBe(false);
    expect(isActiveJobLocaleSitemapEligible({ ...job, description: INDEXABLE_DESC }, 'de', decision)).toBe(true);
  });

  it('applies the same 50-word floor to the source text', () => {
    const thin: SitemapJob = { ...pendingDe(hoursAgo(1)), descriptionByLocale: { it: descriptionWithWords(49), de: descriptionWithWords(49) } };
    expect(isActiveJobSitemapGroupCandidate(thin)).toBe(false);
    expect(listedLocales(thin)).toEqual([]);
  });

  it('measure: at least 90% of the eligible jobs seen in the last 72h are listed', () => {
    const jobs = [
      ...Array.from({ length: 10 }, (_, i) => ({ job: pendingDe(hoursAgo(i + 1)) })),
      ...Array.from({ length: 10 }, (_, i) => ({ job: { descriptionByLocale: { it: INDEXABLE_DESC }, firstSeenAt: hoursAgo(i + 1) } as SitemapJob & { firstSeenAt?: string } })),
      { job: { description: 'short', firstSeenAt: hoursAgo(2) } as SitemapJob & { firstSeenAt?: string } },
    ];
    const { coverage } = newJobsDocument(jobs);
    const eligible = coverage.inWindow - (coverage.excluded.thinDescription ?? 0);
    expect(eligible).toBe(20);
    expect(coverage.listed / eligible).toBeGreaterThanOrEqual(0.9);
    expect(coverage.sourceLocaleOnly).toBe(10);
    expect(formatNewJobsCoverageLog(coverage)).toBe(
      '[new-jobs-sitemap] window=72h inWindow=21 eligible=20 listed=20 sourceLocaleOnly=10 excluded={thinDescription:1} pendingLocales={it:0,en:0,de:0,fr:0}',
    );
  });

  it('marks the source-only shard entry with a changefreq the regular detail entries never use', () => {
    expect(NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ).toBe('daily');
  });

  it('wires the writer: group candidate gate, source-only group, no Italian entry for it', () => {
    const source = readFileSync(new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url), 'utf8');
    expect(source).toContain('validJobs.filter(isActiveJobSitemapGroupCandidate)');
    expect(source).toContain('if (!hasItalian) return \'\';');
    expect(source).toContain('...(!hasItalian ? { changefreq: NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ } : {})');
    expect(source).toContain("changefreq: group.changefreq ?? 'weekly'");
    expect(source).toContain('formatNewJobsCoverageLog(newJobsCoverage.summary(), NEW_JOBS_WINDOW_HOURS)');
    const fastLaneEntries = source.slice(
      source.indexOf('const fastLaneSitemapEntries = activeJobsToRender.flatMap'),
      source.indexOf('const affectedCantons =', source.indexOf('const fastLaneSitemapEntries =')),
    );
    expect(fastLaneEntries).toContain('if (jobSitemapLocOwner.get(`${BASE_URL}${path}`) === job) paths.set(locale, path);');
    expect(fastLaneEntries).toContain('if (pendingNewJobLocOwner.get(`${BASE_URL}${path}`) === job) pendingPaths.set(locale, path);');
    expect(fastLaneEntries).toContain('buildNewJobSitemapRows(job, paths, pendingPaths, BASE_URL, newJobsSitemapNowMs)');
    expect(source).toContain('job, sitemapLocalePaths, pendingNewJobPaths, BASE_URL, newJobsSitemapNowMs,');
  });
});
