/**
 * Salary-intent profession×canton landings (#4461) — routing, enumeration,
 * eligible-id parity, render invariants, below-floor bridge and self-map.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as np from 'node:path';

import {
  SALARY_PROFESSION_CANTON_ROUTES,
  SALARY_PROFESSION_ELIGIBLE_IDS,
  listAllSalaryProfessionCantonPaths,
  parseSalaryProfessionCantonPath,
  isSalaryProfessionCantonPath,
  buildSalaryProfessionCantonPath,
} from '../build-plugins/salaryProfessionCantonData';
import { PROFESSION_CANTON_KEYS, buildProfessionCantonPath } from '../build-plugins/professionCantonData';
import { PROFESSION_LOCALES } from '../build-plugins/professionLandingsData';
import {
  renderSalaryProfessionCantonPage,
  emitSalaryProfessionCantonPages,
  salaryReferenceSource,
} from '../build-plugins/salaryProfessionCantonPages';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { renderProfessionCantonPage } from '../build-plugins/professionCantonLandings';
import { _resetProfessionJobsAggregateCache, type FeaturedJob, type ProfessionJobsSnapshot } from '../build-plugins/professionJobsAggregate';
import { resolveSearchConsoleCompatTarget } from '../build-plugins/searchConsoleCompat';
import {
  buildSalaryProfessionLinkItems,
  buildHubSpokeItems,
  renderHubSpokeBlock,
} from '../build-plugins/salaryProfessionCantonLinksPlugin';
import { parsePath } from '../services/router';
import medians from '../data/profession-salary-medians.json' with { type: 'json' };

const PRESET = {
  id: 'infermiere',
  label: { it: 'Infermiere', en: 'Nurse', de: 'Pflegefachperson', fr: 'Infirmier·ère' },
  medianSalaryChf: 75250,
};

const FEATURED: FeaturedJob = {
  id: 'job-1',
  title: 'Infermiere/a diplomato/a',
  titleByLocale: { it: 'Infermiere/a diplomato/a', en: 'Registered Nurse' },
  company: 'Klinik Hirslanden',
  companyKey: 'hirslanden',
  companyDomain: 'hirslanden.ch',
  city: 'Zürich',
  addressLocality: 'Zürich',
  canton: 'ZH',
  contract: 'permanent',
  salaryMin: 82000,
  salaryMax: 98000,
  postedDate: '2026-07-10',
  daysAgo: 3,
  slug: 'klinik-hirslanden-infermiere-zurigo-abc123',
  slugByLocale: { it: 'klinik-hirslanden-infermiere-zurigo-abc123' },
  employmentType: 'FULL_TIME',
  url: 'https://hirslanden.ch/apply/1',
};

const SNAP: ProfessionJobsSnapshot = {
  liveCount: 14,
  fresh30Count: 6,
  medianSalaryChf: 90000,
  featured: [FEATURED],
  topEmployers: [{ name: 'Klinik Hirslanden', count: 5 }],
};

describe('salaryProfessionCantonData — enumeration + eligible-id parity', () => {
  it('eligible ids match the real median presets in profession-salary-medians.json', () => {
    const presetIds = (medians as { presets: Array<{ id: string }> }).presets.map((p) => p.id).sort();
    expect([...SALARY_PROFESSION_ELIGIBLE_IDS].sort()).toEqual(presetIds);
    expect(SALARY_PROFESSION_ELIGIBLE_IDS.length).toBe(8);
  });

  it('enumerates 23 non-TI cantons × 8 eligible professions × 4 locales = 736 routes', () => {
    expect(PROFESSION_CANTON_KEYS.length).toBe(23);
    expect(SALARY_PROFESSION_CANTON_ROUTES.length).toBe(736);
    expect(SALARY_PROFESSION_CANTON_ROUTES.length).toBe(
      PROFESSION_CANTON_KEYS.length * SALARY_PROFESSION_ELIGIBLE_IDS.length * PROFESSION_LOCALES.length,
    );
    expect(listAllSalaryProfessionCantonPaths().length).toBe(736);
  });

  it('never enumerates Ticino (inherited exclusion)', () => {
    expect(PROFESSION_CANTON_KEYS).not.toContain('TI');
    expect(SALARY_PROFESSION_CANTON_ROUTES.some((p) => /-ticino\//.test(p) || /-tessin\//.test(p))).toBe(false);
  });

  it('every route has a trailing slash and round-trips through parse', () => {
    for (const p of SALARY_PROFESSION_CANTON_ROUTES) {
      expect(p).toMatch(/\/$/);
      const parsed = parseSalaryProfessionCantonPath(p);
      expect(parsed).toBeTruthy();
      expect(parsed!.path).toBe(p);
      expect(isSalaryProfessionCantonPath(p)).toBe(true);
    }
  });

  it('builds the expected per-locale slug shape (profession-then-canton)', () => {
    expect(buildSalaryProfessionCantonPath('it', 'ZH', 'infermiere')).toBe('/stipendio-infermiere-zurigo/');
    expect(buildSalaryProfessionCantonPath('en', 'ZH', 'infermiere')).toBe('/en/salary-nurse-zurich/');
    expect(buildSalaryProfessionCantonPath('de', 'GE', 'ingegnere')).toBe('/de/gehalt-ingenieur-genf/');
    expect(buildSalaryProfessionCantonPath('fr', 'GE', 'assistente-sociale')).toBe('/fr/salaire-assistant-social-geneve/');
  });

  it('rejects non-matching paths', () => {
    expect(isSalaryProfessionCantonPath('/stipendi-zurigo/')).toBe(false); // canton-wide hub
    expect(isSalaryProfessionCantonPath('/lavoro-zurigo-infermiere/')).toBe(false); // job-intent family
    expect(isSalaryProfessionCantonPath('/stipendio-infermiere-ticino/')).toBe(false); // TI excluded
  });
});

describe('salaryProfessionCanton — router integration', () => {
  it('parsePath returns stats + salary-compare + staticOverlay for the family', () => {
    for (const p of SALARY_PROFESSION_CANTON_ROUTES.slice(0, 40)) {
      const { route } = parsePath(p);
      expect(route.staticOverlay).toBe(true);
      expect(route.activeTab).toBe('stats');
      expect(route.statsSubTab).toBe('salary-compare');
    }
  });
});

describe('salaryProfessionCanton — render', () => {
  it('renders an indexable salary page with net estimate, cross-canton table, hreflang and job structured data', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const { html, words } = renderSalaryProfessionCantonPage({
        locale, cantonKey: 'ZH', id: 'infermiere', preset: PRESET, snapshot: SNAP, distDir: '',
      });
      expect(words).toBeGreaterThanOrEqual(50);
      // Scaled gross median for ZH (75250 × 7502/5708 ≈ 99'000).
      expect(html).toMatch(/9[0-9]['’, ]?[0-9]{3}/);
      expect(html).toMatch(/hreflang=["']?x-default["']?/);
      expect(html).not.toMatch(/\bdark:[a-z-]/);
      // The salary hub links to detail pages; JobPosting stays on those details.
      expect(html).not.toContain('"@type":"JobPosting"');
      expect(html).toContain('"@type":"ItemList"');
      // Cross-link to the localized job-intent page (jobs live there, plan §4.2).
      expect(html).toContain(buildProfessionCantonPath(locale, 'ZH', 'infermiere'));
    }
  });

  it.each([
    ['it', 'infermiere', 'Quanto guadagna un infermiere nel Canton Zurigo:'],
    ['it', 'psicologo', 'Quanto guadagna uno psicologo nel Canton Zurigo:'],
    ['it', 'ostetrica', 'Quanto guadagna un’ostetrica nel Canton Zurigo:'],
    ['en', 'infermiere', 'How much a nurse earns in Canton Zürich:'],
    ['de', 'infermiere', 'Lohn als Pflegefachperson im Kanton Zürich:'],
    ['fr', 'infermiere', 'Salaire d’infirmier·ère dans le canton de Zurich :'],
  ] as const)('names the profession inside the %s description as a sentence does (%s)', (locale, id, expected) => {
    const preset = (medians as unknown as { presets: (typeof PRESET)[] }).presets.find((entry) => entry.id === id)!;
    const { html } = renderSalaryProfessionCantonPage({ locale, cantonKey: 'ZH', id, preset, snapshot: SNAP, distDir: '' });
    const description = /<meta name="?description"? content="([^"]*)"/.exec(html)![1];
    expect(description.startsWith(expected), description).toBe(true);
    expect(description.length).toBeLessThanOrEqual(150);
  });

  it('renders featured jobs as shared cards, so they get the save bookmark', () => {
    const { html } = renderSalaryProfessionCantonPage({
      locale: 'it', cantonKey: 'ZH', id: 'infermiere', preset: PRESET, snapshot: SNAP, distDir: '',
    });

    // The page HTML is minified: attribute quotes may be dropped.
    expect(html).toMatch(/class="?jc-card/);
    expect(html).toMatch(new RegExp(`data-job-save="?${FEATURED.id}`));
  });

  it.each(['en', 'de', 'fr'] as const)(
    'uses the master fallback in both the job card and ItemList URL when %s slug is missing or blank',
    (locale) => {
      const masterSlug = 'master-nurse-route';
      for (const slugByLocale of [{}, { [locale]: '   ' }]) {
        const featured = { ...FEATURED, slug: masterSlug, slugByLocale };
        const { html } = renderSalaryProfessionCantonPage({
          locale,
          cantonKey: 'ZH',
          id: 'infermiere',
          preset: PRESET,
          snapshot: { ...SNAP, featured: [featured] },
          distDir: '',
        });
        const expectedPath = buildCanonicalJobDetailPath(locale, 'ZH', masterSlug);
        expect(html.split(expectedPath)).toHaveLength(3);
      }
    },
  );

  it('recovers a real title when the source field contains an AI translation narrative', () => {
    const pollutedSnapshot: ProfessionJobsSnapshot = {
      ...SNAP,
      featured: [{
        ...FEATURED,
        // The card shows the title in the page's language (`titleByLocale.it`,
        // owner decision 2026-11-10), so that is the field whose AI narrative
        // must be recovered.
        titleByLocale: {
          it: 'I need to see the current job data and verify the employer details before I can provide a complete Italian translation: **Assistente vendite 80%** However, the translation breaks down because the source context does not include enough information about the employer or location.',
        },
      }],
    };
    const { html } = renderSalaryProfessionCantonPage({
      locale: 'it', cantonKey: 'ZH', id: 'infermiere', preset: PRESET, snapshot: pollutedSnapshot, distDir: '',
    });

    expect(html).toContain('Assistente vendite 80%');
    expect(html).not.toContain('I need to see the current job data');
    expect(html).not.toContain('translation breaks down');
    expect(html).not.toContain('**');
  });
});

describe('professionCantonLandings — job-intent → salary-intent cross-link (plan §4.2)', () => {
  const JOBSNAP = {
    liveCount: 12,
    fresh30Count: 5,
    medianSalaryChf: 84000,
    featured: [],
    topEmployers: [{ name: 'Ospedale Regionale', count: 6 }],
  };
  it('links to the salary page for an eligible profession, and NOT for a non-eligible one', () => {
    const eligible = renderProfessionCantonPage({ locale: 'it', cantonKey: 'ZH', id: 'infermiere', snapshot: JOBSNAP, distDir: '' });
    expect(eligible.html).toContain(buildSalaryProfessionCantonPath('it', 'ZH', 'infermiere'));

    const nonEligible = renderProfessionCantonPage({ locale: 'it', cantonKey: 'ZH', id: 'autista', snapshot: JOBSNAP, distDir: '' });
    expect(nonEligible.html).not.toContain('/stipendio-autista-zurigo/');
  });
});

describe('emitSalaryProfessionCantonPages — below-floor bridge + sitemap hygiene', () => {
  it('bridges every below-floor pair to the canton salary-stats hub (empty corpus)', async () => {
    _resetProfessionJobsAggregateCache();
    const tmp = fs.mkdtempSync(np.join(os.tmpdir(), 'salaryprof-bridge-'));
    try {
      fs.mkdirSync(np.join(tmp, 'data'), { recursive: true });
      fs.writeFileSync(np.join(tmp, 'data', 'jobs.json'), '[]', 'utf-8');
      // Provide the real presets so the "no preset" branch isn't the reason for bridging.
      fs.writeFileSync(np.join(tmp, 'data', 'profession-salary-medians.json'), JSON.stringify(medians), 'utf-8');
      const distDir = np.join(tmp, 'dist');
      fs.mkdirSync(distDir, { recursive: true });

      const res = await emitSalaryProfessionCantonPages({ rootDir: tmp, distDir });

      expect(res.pagesWritten).toBe(0);
      expect(res.emittedPaths.length).toBe(0);
      expect(res.bridgesWritten).toBe(
        PROFESSION_CANTON_KEYS.length * SALARY_PROFESSION_ELIGIBLE_IDS.length * PROFESSION_LOCALES.length,
      );

      const canonicalPath = buildSalaryProfessionCantonPath('de', 'ZH', 'infermiere');
      const bridgeFile = np.join(distDir, canonicalPath.replace(/^\/+/, ''), 'index.html');
      expect(fs.existsSync(bridgeFile)).toBe(true);
      const html = fs.readFileSync(bridgeFile, 'utf-8');
      expect(html).toContain('<meta name="robots" content="noindex,follow">');
      expect(html).toContain('<link rel="canonical" href="https://frontaliereticino.ch/de/gehaelter-zurich/">');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      _resetProfessionJobsAggregateCache();
    }
  });

  it('prunes the family <loc> from the sitemap index when zero pages are emitted, leaving siblings intact', async () => {
    _resetProfessionJobsAggregateCache();
    const tmp = fs.mkdtempSync(np.join(os.tmpdir(), 'salaryprof-zeroemit-'));
    try {
      fs.mkdirSync(np.join(tmp, 'data'), { recursive: true });
      fs.writeFileSync(np.join(tmp, 'data', 'jobs.json'), '[]', 'utf-8');
      const distDir = np.join(tmp, 'dist');
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(np.join(distDir, 'sitemap-salary-profession-cantons.xml'), '<urlset/>', 'utf-8');
      fs.writeFileSync(
        np.join(distDir, 'sitemap.xml'),
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          '  <sitemap>\n    <loc>https://frontaliereticino.ch/sitemap-salary-profession-cantons.xml</loc>\n    <lastmod>2026-06-01</lastmod>\n  </sitemap>\n' +
          '  <sitemap>\n    <loc>https://frontaliereticino.ch/sitemap-salary-stats.xml</loc>\n    <lastmod>2026-06-01</lastmod>\n  </sitemap>\n' +
          '</sitemapindex>\n',
        'utf-8',
      );

      const res = await emitSalaryProfessionCantonPages({ rootDir: tmp, distDir });
      expect(res.pagesWritten).toBe(0);

      const idx = fs.readFileSync(np.join(distDir, 'sitemap.xml'), 'utf-8');
      expect(idx).not.toContain('sitemap-salary-profession-cantons.xml');
      expect(idx).toContain('sitemap-salary-stats.xml');
      expect(fs.existsSync(np.join(distDir, 'sitemap-salary-profession-cantons.xml'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      _resetProfessionJobsAggregateCache();
    }
  });
});

describe('salaryProfessionCanton — internal-links de-orphaning + hub→spoke', () => {
  const emitted = [
    buildSalaryProfessionCantonPath('it', 'ZH', 'infermiere'),
    buildSalaryProfessionCantonPath('it', 'ZH', 'ingegnere'),
    buildSalaryProfessionCantonPath('en', 'GE', 'infermiere'),
  ];

  it('groups emitted paths per-locale for the sitemap-page block (BFS reachability)', () => {
    const byLocale = buildSalaryProfessionLinkItems(emitted);
    expect(byLocale.it.length).toBe(2);
    expect(byLocale.en.length).toBe(1);
    expect(byLocale.it.every((i) => i.href.startsWith('/stipendio-'))).toBe(true);
  });

  it('groups emitted paths per-(locale,canton) for the hub→spoke block (plan §4.2)', () => {
    const groups = buildHubSpokeItems(emitted);
    const zh = groups.get('it::ZH');
    expect(zh).toBeTruthy();
    expect(zh!.items.length).toBe(2);
    const block = renderHubSpokeBlock('it', 'Zurigo', zh!.items);
    expect(block).toContain('data-salary-profession-spokes');
    expect(block).toContain('Zurigo');
    expect(block).toContain('/stipendio-infermiere-zurigo/');
    // Empty canton → no block (never inject a stray heading).
    expect(renderHubSpokeBlock('it', 'Zurigo', [])).toBe('');
  });
});

describe('searchConsoleCompat — salary-intent self-map', () => {
  it('resolves an enumerated salary-intent path to itself (noindex bridge / live page always at same URL)', () => {
    const p = buildSalaryProfessionCantonPath('it', 'ZH', 'infermiere');
    const res = resolveSearchConsoleCompatTarget(p.replace(/\/$/, ''));
    expect(res).toBeTruthy();
    expect(res!.canonicalPath).toBe(p);
    expect(res!.kind).toBe('legacy');
  });
});

describe('salary page: source and method sentence', () => {
  it('names the source and the month, and admits possible estimates on files without provenance', () => {
    const legacy = salaryReferenceSource('it', { measuredAt: '2026-07-16T23:05:07.079Z' });
    expect(legacy).toContain('luglio 2026');
    expect(legacy).toContain('può essere stimata');
    const reported = salaryReferenceSource('de', { salarySource: 'reported', salarySamples: 7, measuredAt: '2026-12-01T00:00:00Z' });
    expect(reported).toContain('7 Tessiner Stelleninseraten');
    expect(reported).not.toContain('Schätzungen');
    expect(salaryReferenceSource('en', {})).not.toContain('(');
    expect(salaryReferenceSource('fr', {})).toContain('Frontaliere Ticino');
  });

  it('describes the net as the ESTV tax burden it uses, not as a withholding tariff', () => {
    const source = fs.readFileSync(np.resolve(process.cwd(), 'build-plugins/salaryProfessionCantonPages.ts'), 'utf-8');
    expect(source).not.toMatch(/tariffe ESTV|ESTV 2024 tariffs|ESTV-Tarife|barèmes ESTV/);
    for (const words of ["carico fiscale 2024 pubblicato dall'ESTV", '2024 tax burden published by the ESTV', 'veröffentlichte Steuerbelastung 2024', 'charge fiscale 2024 publiée par l’ESTV']) {
      expect(source).toContain(words);
    }
  });
});
