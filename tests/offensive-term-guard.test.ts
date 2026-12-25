/**
 * K7: offensive machine translations in job titles and slugs.
 * Fixtures are invented; they reproduce the SHAPE of the real cases (harmless
 * source title, offensive translation), not production records.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OFFENSIVE_CONCEPTS,
  findOffensiveTerms,
  hasOffensiveTerm,
  introducedOffensiveTerms,
  introducesOffensiveTerm,
} from '../scripts/lib/offensive-term-guard.mjs';
import { translationRejectionReason } from '../scripts/lib/translation-quality.mjs';
import { assessTranslationCandidateQualityV2 } from '../scripts/lib/translation-candidate-quality-v2.mjs';
import {
  buildLocaleSlugClaims,
  fingerprintJob,
  firstFreeLocaleSlug,
  formatOffensiveRepairLog,
  getOffensiveRepairStats,
  hardenJobLocaleFields,
  isLowQualityLocalizedSlug,
  isLowQualityLocalizedTitle,
  repairOffensiveJobLocales,
  repairOffensiveJobsInPlace,
  resetOffensiveRepairStats,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { mayReplacePublishedSlug } from '../scripts/lib/published-slug-stability.mjs';

describe('offensive-term-guard: whole tokens, per language', () => {
  it.each([
    ['Murder aid', 'en'],
    ['Mordbeihilfe', 'de'],
    ['Aide au meurtre', 'fr'],
    ['Aiuto omicidio', 'it'],
    ['Haird-Sperme/euse 60-100%', 'fr'],
    ['Logopaedin pedophile', 'en'],
    ['Pädophile Logopäden', 'de'],
    ['Profes. HES stronzo', 'it'],
    ['Profes. HES Arsch', 'de'],
    ['Scheiße', 'de'],
    ['aide-au-meurtre-sample-sa-bellinzona', 'fr'],
    ['mord-sample-sa-locarno-74126938', 'de'],
  ])('flags %s (%s)', (text, locale) => {
    expect(hasOffensiveTerm(text, locale)).toBe(true);
  });

  it.each([
    // the false positives the diagnosis excluded
    ['Customer Analytics Officer', 'en'],
    ['Data Analyst', 'en'],
    ['Analisi dei dati', 'it'],
    ['Analytikerin Labor', 'de'],
    ['customer-analytics-officer-sample-sa-lugano', 'en'],
    ['Occupational therapist', 'en'],
    ['Responsabile nazionale', 'it'],
    ['Computer technician', 'en'],
    ['Zimmerdame', 'de'],
    ['Churer Spital', 'de'],
    ['Terrorismus Prävention', 'de'],
    ['Folter Prävention', 'de'],
    ['Sexuelle Gesundheit', 'de'],
    ['Pharmacodynamics (PD)', 'en'],
    ['Prof. Ass. Management', 'en'],
    ['Pute Metzgerei', 'de'],
    ['Service en retard', 'fr'],
    ['Aiuto muratore', 'it'],
    ['Assistant to the director', 'en'],
    ['Pharmacien assistant', 'fr'],
  ])('does not flag %s (%s)', (text, locale) => {
    expect(hasOffensiveTerm(text, locale)).toBe(false);
  });

  it('normalizes NFC/NFD and accents before comparing', () => {
    expect(hasOffensiveTerm('Pädophile'.normalize('NFD'), 'de')).toBe(true);
    expect(hasOffensiveTerm('SCHEISSE', 'de')).toBe(true);
    expect(findOffensiveTerms('Murder', 'en')).toEqual(['murder']);
  });

  it('answers plain ASCII text exactly like the token comparison', () => {
    const terms = OFFENSIVE_CONCEPTS.flatMap(({ stems = [], forms = {} }) => [...stems, ...Object.values(forms).flat()]);
    const texts = terms.flatMap((term) => [
      term, term.toUpperCase(), `x ${term}`, `${term}-sample-sa`, `a-${term}-b`, `a/${term}.`, `x${term}`, `${term}x`, `${term}1`, `1${term}`, `(${term})`, `a_${term}_b`,
    ]).concat(['', ' ', '-', 'aiuto-muratore-sample-sa-lugano-123', 'Customer Analytics Officer', 'a\nmord']);
    for (const text of texts) {
      for (const locale of ['it', 'en', 'de', 'fr', '', undefined]) {
        // The trailing accented letter is its own token: it only turns the shortcut off.
        expect(findOffensiveTerms(text, locale), `${locale}: ${text}`).toEqual(findOffensiveTerms(`${text} è`, locale));
        for (const source of ['', 'Ispettore omicidi']) {
          expect(introducedOffensiveTerms(text, locale ?? '', source), `${locale}: ${text} <- ${source}`)
            .toEqual(introducedOffensiveTerms(`${text} è`, locale ?? '', source));
        }
      }
    }
    expect(findOffensiveTerms(undefined)).toEqual([]);
  });

  it('a term the employer title carries is not introduced by the translation', () => {
    expect(introducesOffensiveTerm('Murder aid', 'en', 'Aiuto muratore')).toBe(true);
    expect(introducesOffensiveTerm('Murder investigator', 'en', 'Ermittler Mord')).toBe(false);
    expect(introducedOffensiveTerms('Murder inspector', 'en', 'Ispettore omicidi')).toEqual([]);
  });
});

describe('generation: a translation that introduces an offensive term is rejected', () => {
  it('translationRejectionReason refuses it only when the locale is given', () => {
    expect(translationRejectionReason('Aiuto muratore', 'Murder aid', { locale: 'en' })).toBe('offensive-term');
    // titles are short: the description floors may still apply, the offensive rule must not
    expect(translationRejectionReason('Aiuto muratore', 'Bricklayer assistant', { locale: 'en' })).not.toBe('offensive-term');
    expect(translationRejectionReason('Customer Analytics Officer', 'Responsable analytics client', { locale: 'fr' })).not.toBe('offensive-term');
    expect(translationRejectionReason('Aiuto muratore', 'Murder aid')).not.toBe('offensive-term');
  });

  it('the v2 candidate gate blocks the title', () => {
    const base = { field: 'title', sourceLang: 'it', targetLang: 'en', protectedTokens: [] };
    const bad = assessTranslationCandidateQualityV2({ ...base, sourceText: 'Aiuto muratore', candidateText: 'Murder aid' });
    expect(JSON.stringify(bad)).toContain('title.offensive_term');
    const ok = assessTranslationCandidateQualityV2({ ...base, sourceText: 'Aiuto muratore', candidateText: 'Bricklayer assistant' });
    expect(JSON.stringify(ok)).not.toContain('title.offensive_term');
  });

  it('isLowQualityLocalized* judge title and slug when given the locale and the source', () => {
    expect(isLowQualityLocalizedTitle('Murder aid', { locale: 'en', sourceText: 'Aiuto muratore' })).toBe(true);
    expect(isLowQualityLocalizedTitle('Murder aid')).toBe(false);
    expect(isLowQualityLocalizedSlug('murder-aid-sample-sa-bellinzona', { locale: 'en', sourceText: 'Aiuto muratore' })).toBe(true);
    expect(isLowQualityLocalizedSlug('customer-analytics-officer-sample-sa-lugano', { locale: 'en', sourceText: 'Customer Analytics Officer' })).toBe(false);
  });
});

function pemsaLikeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sample-aaaa00000001',
    title: 'Aiuto muratore',
    slug: 'aiuto-muratore-sample-sa-bellinzona',
    company: 'Sample SA',
    companyKey: 'sample',
    location: 'Bellinzona',
    addressLocality: 'Bellinzona',
    sourceLang: 'it',
    titleByLocale: {
      it: 'Aiuto muratore',
      en: 'Murder aid',
      de: 'Mordbeihilfe',
      fr: 'Aide au meurtre',
    },
    slugByLocale: {
      it: 'aiuto-muratore-sample-sa-bellinzona',
      en: 'murder-aid-sample-sa-bellinzona',
      de: 'mordbeihilfe-sample-sa-bellinzona',
      fr: 'aide-au-meurtre-sample-sa-bellinzona',
    },
    // the real record carried the source slug here (a stale bridge): it must
    // leave the list once it becomes the current slug, or it would ping-pong
    previousSlugsByLocale: {
      en: ['aiuto-muratore-sample-sa-bellinzona'],
      de: ['aiuto-muratore-sample-sa-bellinzona'],
      fr: ['aiuto-muratore-sample-sa-bellinzona'],
    },
    previousSlugs: ['aiuto-muratore-sample-sa-bellinzona'],
    ...overrides,
  };
}

describe('repairOffensiveJobLocales: records that already carry the translation', () => {
  it('reverts title and slug to the source language, old slug becomes a one-hop 301, no chain', () => {
    const job: any = pemsaLikeJob();
    resetOffensiveRepairStats();
    const result = repairOffensiveJobLocales(job);
    expect(result).toEqual({ titles: 3, slugs: 3 });
    for (const locale of ['en', 'de', 'fr']) {
      expect(job.titleByLocale[locale]).toBe('Aiuto muratore');
      expect(job.slugByLocale[locale]).toBe('aiuto-muratore-sample-sa-bellinzona');
    }
    expect(job.previousSlugsByLocale.en).toEqual(['murder-aid-sample-sa-bellinzona']);
    expect(job.previousSlugsByLocale.de).toEqual(['mordbeihilfe-sample-sa-bellinzona']);
    expect(job.previousSlugsByLocale.fr).toEqual(['aide-au-meurtre-sample-sa-bellinzona']);
    // no self redirect, no chain: the current slug is never its own previous slug
    for (const locale of ['en', 'de', 'fr']) {
      expect(job.previousSlugsByLocale[locale]).not.toContain(job.slugByLocale[locale]);
    }
    expect(job.needsRetranslation).toBe(true);
    expect(formatOffensiveRepairLog(getOffensiveRepairStats())).toBe('offensive_repair: 1 records, 3 slugs');
  });

  it('is idempotent', () => {
    const job: any = pemsaLikeJob();
    repairOffensiveJobLocales(job);
    const snapshot = JSON.stringify(job);
    expect(repairOffensiveJobLocales(job)).toEqual({ titles: 0, slugs: 0 });
    expect(JSON.stringify(job)).toBe(snapshot);
  });

  it('repairs only the slot that is offensive (German source, French title)', () => {
    const job: any = {
      id: 'sample-bbbb00000002',
      title: 'Coiffeur/euse 60-100%',
      slug: 'coiffeur-euse-60-100-sample-coiffure-sampletown-ee9d049c',
      slugDisambiguator: 'ee9d049c',
      company: 'Sample Coiffure',
      location: 'Sampletown',
      sourceLang: 'de',
      titleByLocale: {
        de: 'Coiffeur/euse 60-100%',
        fr: 'Haird-Sperme/euse 60-100%',
        it: 'Parrucchiere/a 60-100%',
        en: 'Hairdresser 60-100%',
      },
      slugByLocale: {
        de: 'coiffeur-euse-60-100-sample-coiffure-sampletown-ee9d049c',
        fr: 'haird-sperme-euse-60-100-sample-coiffure-sampletown-ee9d049c',
        it: 'parrucchiere-a-60-100-sample-coiffure-sampletown-ee9d049c',
        en: 'hairdresser-60-100-sample-coiffure-sampletown-ee9d049c',
      },
    };
    expect(repairOffensiveJobLocales(job)).toEqual({ titles: 1, slugs: 1 });
    expect(job.titleByLocale.fr).toBe('Coiffeur/euse 60-100%');
    expect(job.slugByLocale.fr).toBe('coiffeur-euse-60-100-sample-coiffure-sampletown-ee9d049c');
    expect(job.previousSlugsByLocale.fr).toEqual(['haird-sperme-euse-60-100-sample-coiffure-sampletown-ee9d049c']);
    expect(job.titleByLocale.en).toBe('Hairdresser 60-100%');
    expect(job.slugByLocale.it).toBe('parrucchiere-a-60-100-sample-coiffure-sampletown-ee9d049c');
  });

  it('title already clean but slug offensive: the slug is re-derived from the title', () => {
    const job: any = {
      id: 'sample-cccc00000003',
      title: 'Customer Analytics Officer',
      slug: 'customer-analytics-officer-sample-banca-lugano',
      company: 'Sample Banca',
      location: 'Lugano',
      sourceLang: 'en',
      titleByLocale: {
        en: 'Customer Analytics Officer',
        it: 'Customer Analytics Officer',
        de: 'Customer Analytics Officer',
        fr: 'Customer Analytics Officer',
      },
      slugByLocale: {
        en: 'customer-analytics-officer-sample-banca-lugano',
        it: 'customer-anal-officer-sample-banca-lugano',
        de: 'customer-analytics-officer-sample-banca-lugano',
        fr: 'customer-analytics-officer-sample-banca-lugano',
      },
    };
    expect(repairOffensiveJobLocales(job)).toEqual({ titles: 0, slugs: 1 });
    expect(job.slugByLocale.it).toBe('customer-analytics-officer-sample-banca-lugano');
    expect(job.previousSlugsByLocale.it).toEqual(['customer-anal-officer-sample-banca-lugano']);
  });

  it('no false positive on Analytics / Analyst records', () => {
    const job: any = {
      id: 'sample-dddd00000004',
      title: 'Data Analyst',
      company: 'Sample SA',
      location: 'Lugano',
      sourceLang: 'en',
      titleByLocale: { en: 'Data Analyst', it: 'Analista dati', de: 'Datenanalyst', fr: 'Analyste de donnees' },
      slugByLocale: {
        en: 'data-analyst-sample-sa-lugano',
        it: 'analista-dati-sample-sa-lugano',
        de: 'datenanalyst-sample-sa-lugano',
        fr: 'analyste-de-donnees-sample-sa-lugano',
      },
    };
    const snapshot = JSON.stringify(job);
    expect(repairOffensiveJobLocales(job)).toEqual({ titles: 0, slugs: 0 });
    expect(JSON.stringify(job)).toBe(snapshot);
  });

  it('a translation that mirrors an offensive term of the employer title is left alone', () => {
    const job: any = pemsaLikeJob({
      title: 'Ermittler Mord',
      titleByLocale: { de: 'Ermittler Mord', en: 'Murder investigator', it: 'Investigatore omicidi', fr: 'Enqueteur meurtre' },
      slugByLocale: { de: 'ermittler-mord-sample-sa-bellinzona', en: 'murder-investigator-sample-sa-bellinzona', it: 'investigatore-omicidi-sample-sa-bellinzona', fr: 'enqueteur-meurtre-sample-sa-bellinzona' },
      sourceLang: 'de',
    });
    expect(repairOffensiveJobLocales(job)).toEqual({ titles: 0, slugs: 0 });
  });

  it('collision: the fallback slug never takes another posting\'s route in the same locale', () => {
    const a: any = pemsaLikeJob();
    const b: any = pemsaLikeJob({
      id: 'sample-eeee00000005',
      slug: 'altro-annuncio-sample-sa-bellinzona',
      title: 'Altro annuncio',
      titleByLocale: { it: 'Altro annuncio', en: 'Other ad', de: 'Andere Anzeige', fr: 'Autre annonce' },
      // b already serves a's source slug in English
      slugByLocale: {
        it: 'altro-annuncio-sample-sa-bellinzona',
        en: 'aiuto-muratore-sample-sa-bellinzona',
        de: 'andere-anzeige-sample-sa-bellinzona',
        fr: 'autre-annonce-sample-sa-bellinzona',
      },
      previousSlugsByLocale: {},
      previousSlugs: [],
    });
    const claims = buildLocaleSlugClaims([a, b]);
    repairOffensiveJobLocales(a, { claims });
    expect(a.slugByLocale.en).not.toBe('aiuto-muratore-sample-sa-bellinzona');
    expect(a.slugByLocale.en).toMatch(/^aiuto-muratore-sample-sa-bellinzona-[0-9a-f]{8}$/);
    // de/fr have no collision: plain source slug
    expect(a.slugByLocale.de).toBe('aiuto-muratore-sample-sa-bellinzona');
    expect(a.previousSlugsByLocale.en).toContain('murder-aid-sample-sa-bellinzona');
    expect(b.slugByLocale.en).toBe('aiuto-muratore-sample-sa-bellinzona');
  });

  it('collision: base and the 8/12/16-char hash suffixes all taken -> a free slug, stable across runs', () => {
    const base = 'aiuto-muratore-sample-sa-bellinzona';
    const hash = createHash('sha1').update('sample-aaaa00000001').digest('hex');
    const taken = [base, ...[8, 12, 16].map((n) => `${base}-${hash.slice(0, n)}`)];
    const squatters = taken.map((slug, i) => ({
      id: `sample-squatter-${i}`,
      slug: `squatter-${i}`,
      slugByLocale: { en: slug },
    }));
    const run = () => {
      const a: any = pemsaLikeJob({ previousSlugsByLocale: {}, previousSlugs: [] });
      repairOffensiveJobLocales(a, { claims: buildLocaleSlugClaims([a, ...squatters]) });
      return a.slugByLocale.en;
    };
    const first = run();
    expect(taken).not.toContain(first);
    expect(first).toBe(`${base}-${hash.slice(0, 16)}-2`);
    expect(run()).toBe(first);
    // the helper keeps going while the counter candidates are taken too
    const claims = buildLocaleSlugClaims([
      ...squatters,
      { id: 'sample-squatter-9', slug: 's9', slugByLocale: { en: `${base}-${hash.slice(0, 16)}-2` } },
    ]);
    expect(firstFreeLocaleSlug(claims, 'en', base, 'sample-aaaa00000001')).toBe(`${base}-${hash.slice(0, 16)}-3`);
  });

  it('repairOffensiveJobsInPlace covers expired records without id or sourceLang', () => {
    const expired = [{
      slug: 'aiuto-muratore-sample-sa-lugano-e09d893f',
      title: 'Aiuto muratore',
      company: 'Sample SA',
      location: 'Lugano',
      titleByLocale: { it: 'Aiuto muratore', en: 'Murder aid', de: 'Mordbeihilfe', fr: 'Aide au meurtre' },
      slugByLocale: {
        it: 'aiuto-muratore-sample-sa-lugano-e09d893f',
        en: 'murder-aid-sample-sa-lugano-ee236903',
        de: 'mordbeihilfe-sample-sa-lugano-45708d8b',
        fr: 'aide-au-meurtre-sample-sa-lugano-06f025bc',
      },
    }];
    expect(repairOffensiveJobsInPlace(expired)).toEqual({ records: 1, slugs: 3, titles: 3 });
    const e: any = expired[0];
    // the expired sitemap/archive read slugByLocale: every locale now carries the source slug
    expect(Object.values(e.slugByLocale)).toEqual(Array(4).fill('aiuto-muratore-sample-sa-lugano-e09d893f'));
    expect(e.previousSlugsByLocale.fr).toEqual(['aide-au-meurtre-sample-sa-lugano-06f025bc']);
  });
});

describe('the exception to published-slug stability', () => {
  it('an offensive slug may be replaced even when served; a harmless served slug may not', () => {
    // no served-URL ledger: the conservative reading, "the slice slug is published"
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = path.join(os.tmpdir(), `k7-no-ledger-${process.pid}.json`);
    const job = pemsaLikeJob();
    const identity = { company: 'Sample SA', location: 'Bellinzona' };
    expect(mayReplacePublishedSlug('murder-aid-sample-sa-bellinzona', identity, { job, locale: 'en' })).toBe(true);
    // same identity-bearing slug, no offensive term: still frozen by the stability rule
    expect(mayReplacePublishedSlug('bricklayer-assistant-sample-sa-bellinzona', identity, { job, locale: 'en' })).toBe(false);
  });
});

const tmpFiles: string[] = [];
const previousLedgerOverride = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
afterEach(() => {
  if (previousLedgerOverride === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = previousLedgerOverride;
  delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  for (const f of tmpFiles.splice(0)) {
    try { fs.unlinkSync(f); } catch { /* gone */ }
  }
});

function writeTmp(name: string, value: unknown) {
  const file = path.join(os.tmpdir(), `${name}-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf-8');
  tmpFiles.push(file);
  return file;
}

describe('hardenJobLocaleFields: offensive_repair', () => {
  it('repairs a served and registry-pinned offensive slug (the pin and stability do not block it)', () => {
    const job: any = pemsaLikeJob({ url: 'https://example.invalid/job/aiuto-muratore-1' });
    const registryPath = writeTmp('slug-registry-k7', {
      [fingerprintJob(job)]: {
        canonicalSlug: 'aiuto-muratore-sample-sa-bellinzona',
        slugByLocale: { ...job.slugByLocale },
      },
    });
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryPath;
    const jobsPath = writeTmp('harden-k7', [job]);

    const res = hardenJobLocaleFields({ dataJobsPath: jobsPath });
    expect(res.changed).toBe(true);
    const out = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'))[0];
    for (const locale of ['en', 'de', 'fr']) {
      expect(out.slugByLocale[locale]).toBe('aiuto-muratore-sample-sa-bellinzona');
      expect(out.titleByLocale[locale]).toBe('Aiuto muratore');
      expect(out.previousSlugsByLocale[locale]).not.toContain(out.slugByLocale[locale]);
    }
    expect(out.previousSlugsByLocale.en).toContain('murder-aid-sample-sa-bellinzona');
    expect(out.previousSlugsByLocale.de).toContain('mordbeihilfe-sample-sa-bellinzona');
    expect(out.previousSlugsByLocale.fr).toContain('aide-au-meurtre-sample-sa-bellinzona');
    expect(getOffensiveRepairStats().slugs).toBeGreaterThanOrEqual(3);
  });
});
