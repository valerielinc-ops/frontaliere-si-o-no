/**
 * Output regression gate for the extracted job-detail HTML emitters
 * (Phase 1 of the L3 refactor — see `build-plugins/shared/jobDetailHtml/`).
 *
 * Three representative fixture jobs cover the gating branches each
 * emitter exposes:
 *   1. Canonical-rich job (highlights[] + featured + new + salary)
 *   2. No-canonical job (Relewant-style — bare keywords, no highlights)
 *   3. Featured + new + salary, no canonical, no postal code
 *
 * The previous coverage (`tests/seo/static-job-page-spa-alignment.test.ts`)
 * is a source-walker — it asserts the *syntactic shape* of the IIFE/emitter
 * source survives extraction. This file asserts the *rendered output* of
 * the new pure-TS emitters stays byte-stable as Phase 2 (SPA consumption)
 * lands. Follows the project convention of explicit toContain / toMatch
 * assertions (no vitest snapshot files — see other tests/seo/*.ts).
 */
import { describe, expect, it } from 'vitest';

import {
  renderHeroBadges,
  renderHighlightsChips,
  renderMobileActionBlock,
  renderRightRail,
  type JobDetailJob,
  type JobDetailRenderContext,
} from '../../build-plugins/shared/jobDetailHtml';

// Minimal HTML escaper mirroring the plugin's `esc` so the fixtures
// exercise the same encoding path. Kept inline (rather than importing
// `escHtml` from `../../build-plugins/shared/htmlEscape`) so the test
// is self-contained and a future renamed helper doesn't drag this
// regression gate with it.
const esc = (s: string): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const referralUrl = (raw: string): string => raw;
const foglioNoticeId = 'test-publication-1';
const foglioNoticeUrl = `https://www.amtsblattportal.ch/api/v1/publications/${foglioNoticeId}/pdf`;

function buildCtx(
  partial: Partial<JobDetailRenderContext> & {
    job: JobDetailJob;
    locale: JobDetailRenderContext['locale'];
  },
): JobDetailRenderContext {
  return {
    salaryText: '',
    salaryMin: NaN,
    canonicalUrl: 'https://frontaliereticino.ch/example/',
    addressLocality: '',
    addressRegion: '',
    postalCode: '',
    canonicalKeywords: [],
    localeLabels: {
      applyNow: 'Vai alla candidatura',
      quickDetails: 'Dettagli rapidi',
      location: 'Località',
      contract: 'Contratto',
    },
    referralUrl,
    esc,
    ...partial,
  } as JobDetailRenderContext;
}

describe('Foglio official-notice action', () => {
  it.each([
    ['it', 'Leggi l’avviso ufficiale'],
    ['en', 'Read the official notice'],
    ['de', 'Amtliche Bekanntmachung lesen'],
    ['fr', 'Lire l’avis officiel'],
  ] as const)('%s opens the signed PDF as a notice without application referral tracking', (locale, label) => {
    const html = renderMobileActionBlock(buildCtx({
      locale,
      job: {
        id: `foglio-ufficiale-ti-${foglioNoticeId}`,
        externalId: foglioNoticeId,
        companyKey: 'foglio-ufficiale-ti',
        url: foglioNoticeUrl,
      },
      referralUrl: (raw) => `${raw}?utm_source=frontaliereticino&utm_medium=referral`,
    }));

    expect(html).toContain(`href="${foglioNoticeUrl}"`);
    expect(html).not.toContain('utm_source=');
    expect(html).toContain('data-job-action="official-notice"');
    expect(html).toContain(label);
  });

  it('keeps a distinct HTTPS application URL and apply label', () => {
    const html = renderMobileActionBlock(buildCtx({
      locale: 'it',
      job: {
        id: `foglio-ufficiale-ti-${foglioNoticeId}`,
        externalId: foglioNoticeId,
        companyKey: 'foglio-ufficiale-ti',
        url: foglioNoticeUrl,
        applyUrl: 'https://www.ti.ch/concorsi/candidatura',
      },
      referralUrl: (raw) => `${raw}?utm_source=frontaliereticino`,
    }));

    expect(html).toContain('href="https://www.ti.ch/concorsi/candidatura?utm_source=frontaliereticino"');
    expect(html).toContain('data-job-action="application"');
    expect(html).toContain('Vai alla candidatura');
  });

  it('does not label explicit writing delivery as an HTTPS handoff', () => {
    const html = renderMobileActionBlock(buildCtx({
      locale: 'en',
      job: {
        id: `foglio-ufficiale-ti-${foglioNoticeId}`,
        externalId: foglioNoticeId,
        companyKey: 'foglio-ufficiale-ti',
        officialNoticeApplicationDelivery: 'writing',
        url: foglioNoticeUrl,
        applyUrl: 'https://www.ti.ch/concorsi/candidatura',
      },
      referralUrl: (raw) => `${raw}?utm_source=frontaliereticino`,
    }));

    expect(html).toContain(`href="${foglioNoticeUrl}"`);
    expect(html).not.toContain('utm_source=');
    expect(html).toContain('data-job-action="official-notice"');
    expect(html).toContain('Read the official notice');
  });

  it.each([
    ['it', 'Apri il portale ufficiale'],
    ['en', 'Open the official portal'],
    ['de', 'Offizielles Portal öffnen'],
    ['fr', 'Ouvrir le portail officiel'],
  ] as const)('%s opens the exact Lugano portal without application referral tracking', (locale, label) => {
    const html = renderMobileActionBlock({
      ...buildCtx({
        locale,
        job: {
          id: 'foglio-ufficiale-ti-62c70723-4780-4a22-b949-a178c7e714b9',
          externalId: '62c70723-4780-4a22-b949-a178c7e714b9',
          companyKey: 'foglio-ufficiale-ti',
          officialNoticeApplicationDelivery: 'electronically',
          validThrough: '2027-01-04T23:59:59.999Z',
          validThroughSource: 'source',
          url: 'https://www.amtsblattportal.ch/api/v1/publications/62c70723-4780-4a22-b949-a178c7e714b9/pdf',
        },
      }),
      now: new Date('2026-12-28T12:00:00.000Z'),
      referralUrl: (raw) => `${raw}?utm_source=frontaliereticino&utm_medium=referral`,
    });

    expect(html).toContain('href="https://egov.lugano.ch/it/services/3/candidatura-online"');
    expect(html).not.toContain('utm_source=');
    expect(html).toContain('data-job-action="official-portal"');
    expect(html).toContain(label);
  });
});

describe('jobDetailHtml emitters — output regression', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('%s keeps publication badges and mobile dates source-verified while preserving the CTA', (locale) => {
    const now = new Date();
    const recent = new Date(now.getTime() - 86400000).toISOString();
    for (const postingDateSource of [undefined, 'unknown', 'reported'] as const) {
      const ctx = buildCtx({ locale, job: { postingDateSource, postedDate: recent, crawledAt: now.toISOString(), url: 'https://example.com/apply' } });
      const hero = renderHeroBadges({ ...ctx, now });
      const mobile = renderMobileActionBlock({ ...ctx, now });
      expect(hero.includes('badge-new')).toBe(postingDateSource === 'reported');
      expect(mobile.includes('<dd>—</dd>')).toBe(postingDateSource !== 'reported');
      expect(mobile).toContain('href="https://example.com/apply"');
      expect(mobile).toContain('class="mab-cta"');
    }
  });
  describe('fixture 1: canonical-rich (featured + new + salary + highlights)', () => {
    const ctx = buildCtx({
      job: {
        slug: 'senior-engineer-acme-lugano',
        title: 'Senior Engineer',
        company: 'Acme SA',
        location: 'Lugano',
        canton: 'TI',
        category: 'technology',
        contract: 'full-time',
        featured: true,
        // 1 day ago — within the 7-day "Nuovo" window
        postingDateSource: 'reported',
        postedDate: new Date(Date.now() - 86400000).toISOString(),
        url: 'https://example.com/job/123',
      },
      locale: 'it',
      salaryMin: 90000,
      salaryText: 'CHF 90,000 - 120,000',
      addressLocality: 'Lugano',
      addressRegion: 'TI',
      postalCode: '6900',
      canonicalKeywords: ['typescript', 'react', 'node'],
      canonicalLocale: {
        highlights: [
          'Tech stack moderno',
          'Smart working ibrido',
          'Bonus annuale',
        ],
      },
    });

    it('hero badges include all three gates', () => {
      const html = renderHeroBadges(ctx);
      expect(html).toContain('class="hero-badges"');
      expect(html).toContain('badge-featured');
      expect(html).toContain('★ In evidenza');
      expect(html).toContain('badge-new');
      expect(html).toContain('Nuovo');
      expect(html).toContain('badge-salary');
      expect(html).toContain('CHF 90,000 - 120,000');
    });

    it('uses the explicit render clock for the new-job badge', () => {
      const fixedCtx = buildCtx({
        ...ctx,
        job: {
          ...ctx.job,
          featured: false,
          postingDateSource: 'reported',
          postedDate: '2026-09-12T12:00:00.000Z',
        },
      });
      const fixedClock = new Date('2026-09-18T12:00:00.000Z');
      expect(renderHeroBadges({ ...fixedCtx, now: fixedClock })).toContain('badge-new');
      expect(renderHeroBadges({ ...fixedCtx, now: new Date('2026-09-20T12:00:00.000Z') })).not.toContain('badge-new');
    });

    it('mobile action block emits CTA, location/contract/published tiles and salary line', () => {
      const html = renderMobileActionBlock(ctx);
      expect(html).toContain('class="mobile-action-block"');
      expect(html).toContain('class="mab-cta"');
      expect(html).toContain('Vai alla candidatura');
      expect(html).toContain('Lugano');
      // Same resolution as the JobPosting employmentType, localized.
      expect(html).toContain('<dd>Tempo pieno</dd>');
      expect(html).toContain('mab-salary');
      // Absolute posting day, never a relative "Ieri"/"N giorni fa".
      const day = String(ctx.job.postedDate).slice(0, 10);
      expect(html).toContain(`<dd><time datetime="${day}">`);
      expect(html).not.toContain('Ieri');
    });

    it('keeps the published date identical across build clocks', () => {
      const fixedClock = new Date('2026-09-18T12:00:00.000Z');
      const fixedCtx = buildCtx({
        ...ctx,
        job: {
          ...ctx.job,
          postingDateSource: 'reported',
          postedDate: '2026-09-16T12:00:00.000Z',
        },
      });
      const first = renderMobileActionBlock({ ...fixedCtx, now: fixedClock });
      const later = renderMobileActionBlock({ ...fixedCtx, now: new Date(fixedClock.getTime() + 3 * 86400000) });
      expect(later).toBe(first);
      expect(first).toContain('<dd><time datetime="2026-09-16">16 settembre 2026</time></dd>');
    });

    it('highlights prefers canonicalLocale.highlights over canonicalKeywords', () => {
      const html = renderHighlightsChips(ctx);
      expect(html).toContain('class="highlights"');
      expect(html).toContain('Tech stack moderno');
      // canonicalKeywords are NOT used when highlights is non-empty
      expect(html).not.toContain('typescript');
    });

    it('right rail emits all four cards (location, salary, sector, related)', () => {
      const html = renderRightRail(ctx);
      expect(html).toContain('class="job-detail-rail"');
      expect(html).toContain('class="rail-card"');
      // Location rows
      expect(html).toContain('Città');
      expect(html).toContain('Lugano');
      expect(html).toContain('Cantone');
      expect(html).toContain('CAP');
      expect(html).toContain('6900');
      // Salary card
      expect(html).toContain('rail-salary');
      // Sector card (technology → tecnologia in IT)
      expect(html).toContain('rail-sector');
      expect(html).toContain('tecnologia');
      // Related-search chips fed from canonicalKeywords
      expect(html).toContain('rail-chips');
      expect(html).toContain('typescript');
    });
  });

  describe('fixture 2: no canonical (Relewant-style, en locale)', () => {
    const ctx = buildCtx({
      job: {
        slug: 'system-engineer-relewant-chiasso',
        title: 'Senior System Engineer',
        company: 'Relewant',
        location: 'Chiasso',
        canton: 'TI',
        category: 'technology',
        contract: 'full-time',
        // 30 days ago — outside the "New" window
        postingDateSource: 'reported',
        postedDate: new Date(Date.now() - 30 * 86400000).toISOString(),
      },
      locale: 'en',
      salaryMin: NaN,
      salaryText: 'not specified',
      addressLocality: 'Chiasso',
      addressRegion: 'TI',
      postalCode: '6830',
      canonicalKeywords: ['azure', 'nutanix', 'vdi'],
      // No canonicalLocale.highlights — fallback to canonicalKeywords
    });

    it('hero badges emit nothing when no signal is true', () => {
      // featured=false, postedDate>7d, salary not finite → all three off
      expect(renderHeroBadges(ctx)).toBe('');
    });

    it('mobile action block omits the salary line when salaryMin is NaN', () => {
      const html = renderMobileActionBlock(ctx);
      expect(html).toContain('class="mobile-action-block"');
      // No salary line rendered (no `mab-salary` div)
      expect(html).not.toContain('mab-salary');
      // English labels propagate
      expect(html).toContain('Chiasso');
    });

    it('highlights falls back to canonicalKeywords when highlights is absent', () => {
      const html = renderHighlightsChips(ctx);
      expect(html).toContain('class="highlights"');
      expect(html).toContain('azure');
      expect(html).toContain('nutanix');
    });

    it('right rail omits the salary card when salaryMin is NaN', () => {
      const html = renderRightRail(ctx);
      expect(html).toContain('class="job-detail-rail"');
      expect(html).toContain('rail-card');
      // Salary card absent
      expect(html).not.toContain('rail-salary');
      // Sector still rendered (English label)
      expect(html).toContain('technology');
      // Related chips still present
      expect(html).toContain('rail-chips');
    });
  });

  describe('fixture 3: featured+new+salary, no canonical, no postal, fr locale', () => {
    const ctx = buildCtx({
      job: {
        slug: 'consultant-bigfour-geneve',
        title: 'Senior Consultant',
        company: 'BigFour',
        location: 'Genève',
        canton: 'GE',
        category: 'finance',
        contract: 'contract',
        featured: true,
        postingDateSource: 'reported',
        postedDate: new Date().toISOString(),
        url: 'https://bigfour.example/apply',
      },
      locale: 'fr',
      salaryMin: 130000,
      salaryText: 'CHF 130 000 - 180 000',
      addressLocality: 'Genève',
      addressRegion: 'GE',
      postalCode: '',
      canonicalKeywords: ['audit', 'IFRS'],
      localeLabels: {
        applyNow: 'Postuler',
        quickDetails: 'Détails',
        location: 'Lieu',
        contract: 'Contrat',
      },
    });

    it('hero badges show all three with French labels', () => {
      const html = renderHeroBadges(ctx);
      expect(html).toContain('★ En vedette');
      expect(html).toContain('Nouveau');
      expect(html).toContain('CHF 130 000 - 180 000');
    });

    it('mobile action block uses French labels and an absolute posting date', () => {
      const html = renderMobileActionBlock(ctx);
      expect(html).toContain('Postuler');
      expect(html).toContain('Détails');
      // Posted today → the absolute day, not "Aujourd'hui".
      const day = String(ctx.job.postedDate).slice(0, 10);
      expect(html).toContain(`<dd><time datetime="${day}">`);
      expect(html).not.toContain("Aujourd'hui");
    });

    it('right rail omits the postal row when postalCode is empty', () => {
      const html = renderRightRail(ctx);
      expect(html).toContain('Ville');
      expect(html).toContain('Genève');
      expect(html).toContain('Canton');
      // No postal row
      expect(html).not.toContain('Code postal');
      // Salary card present (finite salaryMin)
      expect(html).toContain('rail-salary');
      // Sector — finance → services financiers in fr
      expect(html).toContain('services financiers');
    });
  });

  describe('emitter contracts', () => {
    it('every emitter returns a string', () => {
      const minimal = buildCtx({
        job: {},
        locale: 'it',
      });
      expect(typeof renderHeroBadges(minimal)).toBe('string');
      expect(typeof renderMobileActionBlock(minimal)).toBe('string');
      expect(typeof renderHighlightsChips(minimal)).toBe('string');
      expect(typeof renderRightRail(minimal)).toBe('string');
    });

    // #9841: Helsana stamps its HQ CAP (8600 Dübendorf) on every vacancy.
    // The rail pairs the CAP with the city it prints, so a CAP that the
    // postal snapshot binds to another locality must be omitted, not shown
    // next to Chur or Lausanne. A CAP of the printed city, or one the
    // snapshot does not know, stays.
    it('right rail shows the CAP only when it belongs to the printed locality', () => {
      const railFor = (addressLocality: string, postalCode: string) => renderRightRail(buildCtx({
        job: { category: '' },
        locale: 'it',
        addressLocality,
        addressRegion: 'ZH',
        postalCode,
      }));
      for (const [city, cap] of [['Chur', '8600'], ['Lausanne', '8600'], ['Biel', '8600'], ['Zürich', '8600'], ['Bern', '6900'], ['Muri bei Bern', '3001']]) {
        const html = railFor(city, cap);
        expect(html, `${city} + ${cap}`).toContain(city);
        expect(html, `${city} + ${cap}`).not.toContain('<dt>CAP</dt>');
        expect(html, `${city} + ${cap}`).not.toContain(cap);
      }
      expect(railFor('Dübendorf', '8600')).toContain('<dt>CAP</dt><dd>8600</dd>');
      expect(railFor('Dübendorf-Stettbach', '8600')).toContain('<dt>CAP</dt><dd>8600</dd>');
      expect(railFor('Gossau SG', '9200')).toContain('<dt>CAP</dt><dd>9200</dd>');
      expect(railFor('Zürich', '8005')).toContain('<dt>CAP</dt><dd>8005</dd>');
    });

    it('right rail returns "" when every card would be empty', () => {
      const empty = buildCtx({
        job: { category: '' },
        locale: 'it',
        addressLocality: '',
        addressRegion: '',
        postalCode: '',
        salaryMin: NaN,
        canonicalKeywords: [],
      });
      expect(renderRightRail(empty)).toBe('');
    });

    it('highlights returns "" when both sources are empty', () => {
      const empty = buildCtx({
        job: {},
        locale: 'it',
        canonicalKeywords: [],
      });
      expect(renderHighlightsChips(empty)).toBe('');
    });
  });
});
