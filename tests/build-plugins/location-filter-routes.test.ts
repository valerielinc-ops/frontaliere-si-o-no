import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  parseLocationFilterSlug,
  releaseLocationFilterRoutes,
  resolveLocationFilterRoute,
} from '../../build-plugins/shared/locationFilterRoutes';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'ZH'] };
});

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const destination = (locale: 'it' | 'en' | 'de' | 'fr', url: string): string | null => {
  const place = parseLocationFilterSlug(url.split('/').filter(Boolean).at(-1)!);
  return place && resolveLocationFilterRoute(locale, url, place).destination;
};

describe('location filter slugs', () => {
  it.each([
    ['localita-lugano', '/cerca-lavoro-ticino/lugano/'],
    ['standort-zurich', '/cerca-lavoro-zurigo/zurich/'],
    ['location-aarau-aargau', '/cerca-lavoro-argovia/aarau/'],
    ['localite-ag-aarau', '/cerca-lavoro-argovia/aarau/'],
    ['localita-bellinzona-switzerland', '/cerca-lavoro-ticino/bellinzona/'],
    ['standort-6850-mendrisio', '/cerca-lavoro-ticino/mendrisio/'],
    // Biel/Bienne is one municipality with one hub.
    ['localite-bienne', '/cerca-lavoro-berna/biel-bienne/'],
    // A canton has a job board, not a city hub.
    ['localita-vallese', '/cerca-lavoro-vallese/'],
    // Same name in several cantons: no guess.
    ['localita-buchs', '/cerca-lavoro-svizzera/'],
    ['localita-buchs-ag', '/cerca-lavoro-argovia/buchs/'],
  ])('%s leads to %s', (slug, expected) => {
    expect(destination('it', `/cerca-lavoro-ticino/${slug}`)).toBe(expected);
  });

  it.each([
    'location-manager-in-basel-beispiel-ag-basel-stadt',
    'location-responsible-r-maintenance-80-100-beispiel-spitex-bern-bern',
    'location-lead-roastery-coffee-bar-in-altstetten-beispiel-ag-zurich',
    'standort-maschinist-beispiel-martigny-1a2b3c4d',
    'localita-regionali-in-corporate-real-estate-beispiel-winterthur',
    'localita-bern-oder-zurich',
    'localita-barcelona',
    'localita-reinach-zh',
    'localita-responsable',
    'location-',
  ])('%s is not proved to be a place', (slug) => {
    expect(parseLocationFilterSlug(slug)).toBeNull();
  });

  it('follows the section and the language of the URL', () => {
    expect(destination('de', '/de/jobs-im-tessin/standort-zurich')).toBe('/de/jobs-in-zurich/zurich/');
    expect(destination('fr', '/fr/trouver-emploi-argovie/localite-buchs')).toBe('/fr/trouver-emploi-argovie/buchs/');
  });

  it('releases places only, and never a slug a posting owns', () => {
    const tracking = {
      'localita-lugano': { it: '/cerca-lavoro-ticino/localita-lugano', en: '/en/find-jobs-ticino/localita-lugano' },
      'localita-locarno': { it: '/cerca-lavoro-ticino/localita-locarno' },
      'location-manager-beispiel-ag-basel': { it: '/cerca-lavoro-basilea/location-manager-beispiel-ag-basel' },
    };
    const reserved = new Set<string>();
    const routes = releaseLocationFilterRoutes(tracking, reserved, (slug) => slug === 'localita-locarno');
    expect(routes.map((route) => [route.path, route.destination])).toEqual([
      ['/cerca-lavoro-ticino/localita-lugano', '/cerca-lavoro-ticino/lugano/'],
      ['/en/find-jobs-ticino/localita-lugano', '/en/find-jobs-ticino/lugano/'],
    ]);
    expect(Object.keys(tracking)).toEqual(['localita-locarno', 'location-manager-beispiel-ag-basel']);
    expect([...reserved]).toEqual(['localita-lugano']);
  });
});

it('the build publishes a location filter as a job list, not as an archived job', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'location-filter-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const section = '/cerca-lavoro-ticino';
  const lostJob = 'standort-maschinist-beispiel-martigny-1a2b3c4d';
  const paths = (slug: string) => ({
    it: `${section}/${slug}`,
    en: `/en/find-jobs-ticino/${slug}`,
    de: `/de/jobs-im-tessin/${slug}`,
    fr: `/fr/trouver-emploi-tessin/${slug}`,
  });
  const read = (urlPath: string): string => fs.readFileSync(path.join(dist, urlPath, 'index.html'), 'utf8');
  try {
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    const slug = 'contabile-esempio-lugano';
    // Only postings with a real job description get a link (the sitemap rule):
    // the full one is the oldest, behind more thin ones than the list has room for.
    const text = [
      'Gestisci la contabilità generale della sede, registri le fatture dei fornitori e controlli i pagamenti in scadenza.',
      'Prepari le chiusure mensili, riconcili i conti bancari e segui la dichiarazione periodica dell\'imposta sul valore aggiunto.',
      'Collabori con il team amministrativo, raccogli i dati per il bilancio annuale e rispondi alle domande dei revisori esterni.',
      'Cerchiamo una persona con diploma commerciale, almeno tre anni di esperienza in un ruolo simile e buona conoscenza dei fogli di calcolo.',
      'Offriamo un contratto a tempo indeterminato, orario flessibile, formazione continua e un ufficio vicino alla stazione.',
      'Completano il profilo precisione, autonomia, riservatezza e la capacità di spiegare i numeri ai colleghi degli altri reparti.',
    ].join(' ');
    const job = (id: string, title: string, jobSlug: string, description: string, crawled: number) => ({
      id, slug: jobSlug, slugByLocale: { it: jobSlug, en: jobSlug, de: jobSlug, fr: jobSlug },
      url: `https://ats.example/job/${id}/`, title, company: 'Esempio SA', companyKey: 'esempio',
      location: 'Lugano', addressLocality: 'Lugano', canton: 'TI', sourceLang: 'it',
      description, descriptionByLocale: { it: description },
      datePosted: daysAgo(crawled + 1), crawledAt: daysAgo(crawled), postingDateSource: 'reported',
    });
    const thin = Array.from({ length: 12 }, (_, i) => job(`thin-${i}`, `Impiegato Prova ${i}`, `impiegato-prova-${i}-lugano`, 'Candidati online.', 1));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([...thin, job('active-1', 'Contabile Esempio', slug, text, 5)]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    // The GSC import wrote all of them, places and real postings alike.
    fs.writeFileSync(path.join(data, 'orphan-indexed-job-slugs.json'), JSON.stringify(['localita-lugano', 'localita-zurich', lostJob]));
    // The older bridge publishes the same kind of URL from its own GSC export.
    const bridgeHub = (citySlug: string, displayName: string) => ({
      locale: 'it', citySlug, displayName, kind: 'matched', jobCount: 7,
      url: `https://frontaliereticino.ch${section}/localita-${citySlug}/`,
    });
    fs.writeFileSync(path.join(data, 'gsc-location-hubs.json'), JSON.stringify({
      generatedAt: daysAgo(1), sources: [], counts: {}, hubs: [bridgeHub('lugano', 'Lugano'), bridgeHub('orselina', 'Orselina')],
    }));
    writeAllKnownJobSlugs({ 'localita-lugano': paths('localita-lugano'), [lostJob]: paths(lostJob) }, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'it');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    // Registry entry, on the board of its own canton: the list itself.
    const lugano = read(`${section}/localita-lugano`);
    expect(lugano).toContain('Offerte di lavoro a Lugano');
    expect(lugano).toContain(`/${slug}/`);
    expect(lugano).not.toContain('/impiegato-prova-');
    expect(lugano).toMatch(/rel="?canonical"? href="?https:\/\/frontaliereticino\.ch\/cerca-lavoro-ticino\/lugano\//);
    expect(lugano).not.toContain('noindex');
    // The SPA opens the archived-job view, not the filter, when this seed exists.
    expect(lugano).not.toContain('__EXPIRED_JOB_DATA__');
    // Orphan-file entry, on another canton's board: forwarded to its city hub.
    const zurich = read(`${section}/localita-zurich`);
    expect(zurich).toContain('url=https://frontaliereticino.ch/cerca-lavoro-zurigo/zurich/');
    expect(zurich).not.toContain('__EXPIRED_JOB_DATA__');
    for (const hub of [`${section}/lugano`, '/cerca-lavoro-zurigo/zurich']) expect(read(hub)).toBeTruthy();
    // A lost posting whose title starts with "Standort" stays in the archive.
    expect(read(`${section}/${lostJob}`)).toContain('noindex');
    // One owner per URL. The page is claimed when it is queued, so the bridge
    // stays away even while the file is not on disk; it keeps its own URLs.
    fs.rmSync(path.join(dist, section, 'localita-lugano/index.html'));
    const { locationHubBridgePlugin } = await import('../../build-plugins/locationHubBridgePlugin');
    await (locationHubBridgePlugin(root).closeBundle as unknown as { handler: () => Promise<void> }).handler();
    expect(fs.existsSync(path.join(dist, section, 'localita-lugano/index.html'))).toBe(false);
    expect(read(`${section}/localita-orselina`)).toContain('Orselina');
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
