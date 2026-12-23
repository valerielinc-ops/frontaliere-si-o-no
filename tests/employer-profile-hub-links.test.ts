import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { linkEmployerProfilesAndHubs } from '../build-plugins/employerProfileJobLinksPlugin';
import { hasMixedEmployerKeys } from '../build-plugins/shared/employerProfileRecords.mjs';
import type { EmittedEmployerJobHub, EmittedEmployerProfile } from '../build-plugins/shared/buildSignals';
import { readAttr, scanMarkupStartTags } from '../scripts/lib/html-attr.mjs';

// Two cantons are enough to give one employer two job pages.
vi.mock('../build-plugins/shared/cantonSection', async (importOriginal) => ({
  ...await importOriginal<typeof import('../build-plugins/shared/cantonSection')>(),
  ALL_CANTON_CODES: ['TI', 'ZH'],
}));

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
const BASE = 'https://frontaliereticino.ch';
const EOC = 'eoc-ente-ospedaliero-cantonale';
const MARKER = /data-employer-reciprocal-links/gu;

let dist: string;
beforeEach(() => { dist = fs.mkdtempSync(path.join(os.tmpdir(), 'employer-hub-links-')); });
afterEach(() => { fs.rmSync(dist, { recursive: true, force: true }); });

const indexFile = (route: string) => path.join(dist, route, 'index.html');
const flatFile = (route: string) => path.join(dist, route.replace(/\/$/u, '') + '.html');
const read = (route: string) => fs.readFileSync(indexFile(route), 'utf-8');
const hrefs = (html: string) => scanMarkupStartTags(html, 'a').map(({ raw }) => readAttr(raw, 'href'));

function writePage(route: string, { robots = 'index,follow', flat = false } = {}) {
  const html = `<!doctype html><html><head><meta name="robots" content="${robots}"><link rel="canonical" href="${BASE}${route}"></head>`
    + '<body><div id="root"></div><main class="seo-static-content company-hub-page"><h1>Pagina</h1></main><footer></footer></body></html>';
  fs.mkdirSync(path.dirname(indexFile(route)), { recursive: true });
  fs.writeFileSync(indexFile(route), html);
  if (flat) fs.writeFileSync(flatFile(route), html);
  return html;
}

const profile = (slug: string, label: string, extra: Partial<EmittedEmployerProfile> = {}): EmittedEmployerProfile => {
  const locale = extra.locale ?? 'it';
  return {
    locale,
    path: `${locale === 'it' ? '' : `/${locale}`}/aziende/${slug}/`,
    label,
    indexable: true,
    companyKey: slug,
    ...extra,
  };
};
const hub = (slug: string, canton: string, route: string, extra: Partial<EmittedEmployerJobHub> = {}): EmittedEmployerJobHub => ({
  locale: 'it', canton, slug, path: route, companyKey: slug, ...extra,
});

describe('links between an employer profile and its own job pages', () => {
  it('lists every canton page of the employer and links each one back', () => {
    const acme = profile('officine-brentano', 'Officine Brentano & Figli');
    const lumen = profile('lumen-idee', 'Lumen Idee');
    const hubs = [
      hub('officine-brentano', 'ZH', '/cerca-lavoro-zurigo/azienda-officine-brentano/'),
      hub('officine-brentano', 'TI', '/cerca-lavoro-ticino/azienda-officine-brentano/'),
      hub('lumen-idee', 'ZH', '/cerca-lavoro-zurigo/azienda-lumen-idee/'),
    ];
    for (const { path: route } of [acme, lumen]) writePage(route, { flat: true });
    for (const { path: route } of hubs) writePage(route);

    const stats = linkEmployerProfilesAndHubs(dist, [acme, lumen], hubs);

    expect(stats.linkedPairs).toBe(3);
    expect(stats.updatedFiles).toBe(3 + 2 * 2);
    expect(hrefs(read(acme.path))).toEqual([
      '/cerca-lavoro-ticino/azienda-officine-brentano/',
      '/cerca-lavoro-zurigo/azienda-officine-brentano/',
    ]);
    expect(hrefs(read(lumen.path))).toEqual(['/cerca-lavoro-zurigo/azienda-lumen-idee/']);
    expect(fs.readFileSync(flatFile(acme.path), 'utf-8')).toBe(read(acme.path));
    expect(hrefs(read(hubs[0].path))).toEqual([acme.path]);
    expect(hrefs(read(hubs[1].path))).toEqual([acme.path]);
    expect(hrefs(read(hubs[2].path))).toEqual([lumen.path]);
    const html = read(acme.path);
    expect(html).toContain('Offerte di lavoro Officine Brentano &amp; Figli in Ticino');
    expect(html).toContain('Offerte di lavoro Officine Brentano &amp; Figli nel Canton Zurigo');
    expect(html.indexOf('data-employer-reciprocal-links')).toBeLessThan(html.indexOf('</main>'));

    // A second pass finds the same pairs and changes nothing.
    const again = linkEmployerProfilesAndHubs(dist, [acme, lumen], hubs);
    expect(again.linkedPairs).toBe(3);
    expect(again.updatedFiles).toBe(0);
    expect(read(acme.path)).toBe(html);
    expect(html.match(MARKER)).toHaveLength(1);
  });

  it.each([
    ['it', 'Offerte di lavoro Lumen Idee nel Canton Zurigo', 'Profilo di Lumen Idee'],
    ['en', 'Lumen Idee job openings in the canton of Zürich', 'Lumen Idee employer profile'],
    ['de', 'Offene Stellen bei Lumen Idee im Kanton Zürich', 'Arbeitgeberprofil: Lumen Idee'],
    ['fr', 'Offres d’emploi chez Lumen Idee dans le canton de Zurich', 'Profil employeur : Lumen Idee'],
  ] as const)('writes the anchors in %s', (locale, jobs, back) => {
    const owner = profile('lumen-idee', 'Lumen Idee', { locale });
    const page = hub('lumen-idee', 'ZH', `/${locale}/jobs-zh/lumen-idee/`, { locale });
    writePage(owner.path);
    writePage(page.path);
    linkEmployerProfilesAndHubs(dist, [owner], [page]);
    expect(read(owner.path)).toContain(`>${jobs} →</a>`);
    expect(read(page.path)).toContain(`>${back} →</a>`);
  });

  it('leaves both pages untouched when the identity or the page does not hold', () => {
    const cases: Array<{
      reason: string;
      owner: EmittedEmployerProfile;
      page: EmittedEmployerJobHub;
      profileRobots?: string;
      hubRobots?: string;
      skipHub?: boolean;
    }> = [
      // Same name, another employer: the slug matches, the crawler key does not.
      { reason: 'companyKeyMismatch', owner: profile('studio-faro', 'Studio Faro'), page: hub('studio-faro', 'ZH', '/zh/studio-faro/', { companyKey: 'studio-faro-zurigo' }) },
      // Same name and same canton: one page lists the ads of both employers.
      { reason: 'companyKeyMixed', owner: profile('bottega-nera', 'Bottega Nera'), page: hub('bottega-nera', 'TI', '/ti/bottega-nera/', { companyKeyMixed: true }) },
      { reason: 'companyKeyMissing', owner: profile('senza-chiave', 'Senza Chiave', { companyKey: null }), page: hub('senza-chiave', 'ZH', '/zh/senza-chiave/', { companyKey: null }) },
      { reason: 'profileNotIndexable', owner: profile('profilo-sottile', 'Profilo Sottile', { indexable: false }), page: hub('profilo-sottile', 'ZH', '/zh/profilo-sottile/') },
      // The profile exists in Italian only, the job page in German.
      { reason: 'profileNotIndexable', owner: profile('solo-italiano', 'Solo Italiano'), page: hub('solo-italiano', 'ZH', '/de/zh/solo-italiano/', { locale: 'de' }) },
      { reason: 'eocNotAttested', owner: profile(EOC, 'EOC', { attestedEocIdentity: true }), page: hub(EOC, 'TI', '/ti/eoc/') },
      { reason: 'pageNotLinkable', owner: profile('hub-noindex', 'Hub Noindex'), page: hub('hub-noindex', 'ZH', '/zh/hub-noindex/'), hubRobots: 'noindex,follow' },
      { reason: 'pageNotLinkable', owner: profile('profilo-noindex', 'Profilo Noindex'), page: hub('profilo-noindex', 'ZH', '/zh/profilo-noindex/'), profileRobots: 'noindex,follow' },
      { reason: 'pageNotLinkable', owner: profile('hub-assente', 'Hub Assente'), page: hub('hub-assente', 'ZH', '/zh/hub-assente/'), skipHub: true },
    ];
    const before = new Map<string, string>();
    for (const { owner, page, profileRobots, hubRobots, skipHub } of cases) {
      before.set(owner.path, writePage(owner.path, { robots: profileRobots }));
      if (!skipHub) before.set(page.path, writePage(page.path, { robots: hubRobots }));
    }
    const stats = linkEmployerProfilesAndHubs(dist, cases.map(({ owner }) => owner), cases.map(({ page }) => page));
    expect(stats.linkedPairs).toBe(0);
    expect(stats.updatedFiles).toBe(0);
    const expected: Record<string, number> = {};
    for (const { reason } of cases) expected[reason] = (expected[reason] ?? 0) + 1;
    expect(stats.excluded).toEqual(expected);
    for (const [route, html] of before) expect(read(route), route).toBe(html);
  });

  it('keeps the healthy canton when another one cannot be linked', () => {
    const owner = profile('officine-brentano', 'Officine Brentano');
    const healthy = hub('officine-brentano', 'TI', '/ti/officine-brentano/');
    const hidden = hub('officine-brentano', 'ZH', '/zh/officine-brentano/');
    writePage(owner.path);
    writePage(healthy.path);
    const untouched = writePage(hidden.path, { robots: 'noindex,follow' });
    const stats = linkEmployerProfilesAndHubs(dist, [owner], [healthy, hidden]);
    expect(stats.linkedPairs).toBe(1);
    expect(stats.excluded.pageNotLinkable).toBe(1);
    expect(hrefs(read(owner.path))).toEqual([healthy.path]);
    expect(read(hidden.path)).toBe(untouched);
  });
});

it('a job board key is not another employer, a second crawler key is', () => {
  const ads = (...keys: Array<string | null>) => keys.map((companyKey) => ({ companyKey }));
  expect(hasMixedEmployerKeys(ads('officine-brentano', 'studio-faro'))).toBe(true);
  expect(hasMixedEmployerKeys(ads('seco-jobroom', 'officine-brentano', 'ksml', 'studio-faro'))).toBe(true);
  for (const board of ['seco-jobroom', 'ksml', 'spitex-ch']) {
    expect(hasMixedEmployerKeys(ads(board, 'officine-brentano', board)), board).toBe(false);
  }
  expect(hasMixedEmployerKeys(ads('officine-brentano', null, ' ', 'officine-brentano'))).toBe(false);
  expect(hasMixedEmployerKeys([])).toBe(false);
});

it('records the pairs from the real producers: two cantons, homonyms in and across cantons, a job board and a below-floor page', async () => {
  const root = dist;
  dist = path.join(root, 'dist');
  const data = path.join(root, 'data');
  const description = 'Cerchiamo una persona qualificata per seguire la produzione di piccole serie. Il lavoro comprende la preparazione delle macchine, il controllo delle misure, la cura della documentazione e la collaborazione con gli altri reparti. Il contratto prevede un orario a tempo pieno in sede e un periodo di affiancamento strutturato. La candidatura comprende una presentazione scritta, un colloquio con i responsabili e una visita al reparto.';
  const jobsFor = (company: string, companyKey: string, canton: 'TI' | 'ZH', count: number) =>
    Array.from({ length: count }, (_, index) => {
      const title = `Operatore di reparto ${index + 1}`;
      const slug = `operatore-${index + 1}-${companyKey}-${canton.toLowerCase()}`;
      const city = canton === 'TI' ? 'Lugano' : 'Winterthur';
      const each = <T,>(value: (locale: Locale) => T) => Object.fromEntries(LOCALES.map((locale) => [locale, value(locale)]));
      return {
        id: slug, slug, title, description, company, companyKey, canton, location: city, addressLocality: city,
        slugByLocale: each((locale) => `${locale}-${slug}`),
        titleByLocale: each(() => title),
        descriptionByLocale: each(() => description),
        companyDomain: `${companyKey}.example`,
        url: `https://${companyKey}.example/jobs/${canton}-${index + 1}`,
        datePosted: new Date(Date.now() - 86_400_000).toISOString(),
        crawledAt: new Date().toISOString(),
        employmentType: 'FULL_TIME', postingDateSource: 'reported',
      };
    });
  const jobs = [
    ...jobsFor('Officine Brentano', 'officine-brentano', 'TI', 5),
    ...jobsFor('Officine Brentano', 'officine-brentano', 'ZH', 4),
    ...jobsFor('Studio Faro', 'studio-faro', 'TI', 5),
    ...jobsFor('Studio Faro', 'studio-faro-zurigo', 'ZH', 3),
    ...jobsFor('Fonderia Sella', 'fonderia-sella', 'TI', 5),
    ...jobsFor('Fonderia Sella', 'fonderia-sella', 'ZH', 2),
    // Homonyms in the same canton, once per producer loop (Ticino, other cantons).
    ...jobsFor('Bottega Nera', 'bottega-nera', 'TI', 5),
    ...jobsFor('Bottega Nera', 'bottega-nera-lugano', 'TI', 3),
    ...jobsFor('Cantiere Lodi', 'cantiere-lodi', 'ZH', 5),
    ...jobsFor('Cantiere Lodi', 'cantiere-lodi-winterthur', 'ZH', 3),
    // Its own ads plus some read on the federal job board: one employer.
    ...jobsFor('Vetreria Alta', 'vetreria-alta', 'ZH', 4),
    ...jobsFor('Vetreria Alta', 'seco-jobroom', 'ZH', 2),
  ];
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(jobs));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', undefined);
    vi.stubEnv('FAST_BUILD', undefined);
    vi.stubEnv('SKIP_EMPLOYER_PROFILE_PAGES', undefined);
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    const { employerProfileJobLinksPlugin } = await import('../build-plugins/employerProfileJobLinksPlugin');
    const signals = await import('../build-plugins/shared/buildSignals');
    const profilesProducer = employerProfilePagesPlugin(root);
    const splitProducer = localeJobsSplitPlugin(root);
    const jobsProducer = jobsSeoPagesPlugin(root);
    for (const producer of [profilesProducer, splitProducer, jobsProducer]) (producer.buildStart as () => void)();
    signals.setJobSitemapAllowlist(null);
    await (profilesProducer.closeBundle as () => Promise<void>)();
    (splitProducer.closeBundle as () => void)();
    await (jobsProducer.closeBundle as () => Promise<void>)();

    const hubs = signals.getEmittedEmployerJobHubs();
    const recorded = hubs.filter(({ locale }) => locale === 'it')
      .map(({ canton, slug, companyKey, companyKeyMixed }) => `${canton} ${slug} ${companyKey}${companyKeyMixed ? ' mixed' : ''}`).sort();
    // The two-job Zurich page of Fonderia Sella is a noindex bridge, and the
    // company × city pages are not job pages of the employer: neither is here.
    expect(recorded).toEqual([
      'TI bottega-nera bottega-nera mixed',
      'TI fonderia-sella fonderia-sella',
      'TI officine-brentano officine-brentano',
      'TI studio-faro studio-faro',
      'ZH cantiere-lodi cantiere-lodi mixed',
      'ZH officine-brentano officine-brentano',
      'ZH studio-faro studio-faro-zurigo',
      'ZH vetreria-alta vetreria-alta',
    ]);
    expect(hubs).toHaveLength(recorded.length * LOCALES.length);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await (employerProfileJobLinksPlugin(root).closeBundle as () => Promise<void>)();
    const summary = log.mock.calls.flat().join('\n');
    log.mockRestore();
    expect(summary).toContain('Profile and job page pairs: 20 linked, 12 excluded');
    expect(summary).toContain('companyKeyMismatch 4');
    expect(summary).toContain('companyKeyMixed 8');

    const profiles = await signals.employerProfilesFlushed;
    const pathsOf = (slug: string, locale: Locale) => ({
      profile: profiles.find((item) => item.locale === locale && item.companyKey === slug)!.path,
      hubs: hubs.filter((item) => item.locale === locale && item.slug === slug),
    });
    for (const locale of LOCALES) {
      const own = pathsOf('officine-brentano', locale);
      const block = (route: string) => read(route).match(/<nav data-employer-reciprocal-links[\s\S]*?<\/nav>/u)?.[0] ?? '';
      expect(hrefs(block(own.profile)).sort()).toEqual(own.hubs.map(({ path: route }) => route).sort());
      for (const { path: route } of own.hubs) expect(hrefs(block(route)), route).toEqual([own.profile]);
      const faro = pathsOf('studio-faro', locale);
      const [ticino] = faro.hubs.filter(({ canton }) => canton === 'TI');
      const [homonym] = faro.hubs.filter(({ canton }) => canton === 'ZH');
      expect(hrefs(block(faro.profile))).toEqual([ticino.path]);
      expect(read(homonym.path)).not.toMatch(MARKER);
      for (const slug of ['bottega-nera', 'cantiere-lodi']) {
        const mixed = pathsOf(slug, locale);
        expect(mixed.hubs, slug).toHaveLength(1);
        for (const route of [mixed.profile, mixed.hubs[0].path]) expect(read(route), route).not.toMatch(MARKER);
      }
      const glass = pathsOf('vetreria-alta', locale);
      expect(hrefs(block(glass.profile))).toEqual([glass.hubs[0].path]);
    }
  } finally {
    vi.unstubAllEnvs();
    dist = root;
  }
}, 180_000);
