import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'VS', 'SG', 'ZH', 'BL', 'BE'] };
});

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const description = (marker: string): string => `${marker} In der Filiale beraten Sie die Kundschaft an der Fleischtheke, bereiten Bestellungen vor und sorgen für die Einhaltung der Hygienevorschriften. Sie arbeiten eng mit dem Team zusammen und übernehmen auch die Bewirtschaftung des Sortiments sowie die Ausbildung der Lernenden.`;

// Archive rows as most crawlers wrote them: a place, no `canton`.
const archivedRow = (slug: string, location: string, marker: string) => ({
  id: `archive-${slug}`,
  slug,
  slugByLocale: { it: slug, en: slug, de: slug, fr: slug },
  url: `https://ats.example/job/${slug}/`,
  title: `Metzgerin ${marker}`,
  company: 'Fleisch Beispiel AG',
  companyKey: 'fleisch-beispiel',
  location,
  addressLocality: location,
  sourceLang: 'de',
  description: description(marker),
  descriptionByLocale: { de: description(marker) },
  datePosted: daysAgo(18), crawledAt: daysAgo(6), expiredAt: daysAgo(2), postingDateSource: 'reported',
});

it('renders the archived text of rows without canton only when the place names one canton', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-location-canton-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const sion = 'metzgerin-fleisch-beispiel-sion';
  const wilSg = 'metzgerin-fleisch-beispiel-wil-sg';
  const wil = 'metzgerin-fleisch-beispiel-wil';
  const moved = 'metzgerin-fleisch-beispiel-aesch-bl';
  const visp = 'metzgerin-fleisch-beispiel-visp';
  // «Biel» is not the register's name for the town: only their own slug proves these rows.
  const biel = 'metzgerin-fleisch-beispiel-biel';
  const bielMoved = 'fleischfachkraft-fleisch-beispiel-biel';
  const route = (canton: string, slug: string) => buildCanonicalJobDetailPath('de', canton, slug);
  const routes = (canton: string, slug: string) => Object.fromEntries(
    (['it', 'en', 'de', 'fr'] as const).map((locale) => [locale, buildCanonicalJobDetailPath(locale, canton, slug)]),
  );
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{
      ...archivedRow('bueroleitung-fleisch-beispiel-bern', 'Bern', 'AKTIV'), expiredAt: undefined, canton: 'BE',
      // Long enough to have a page of its own, so other pages may link to it.
      titleByLocale: { de: 'Metzgerin AKTIV' },
      description: `${description('AKTIV')} ${description('AKTIV')}`,
      descriptionByLocale: { de: `${description('AKTIV')} ${description('AKTIV')}` },
      datePosted: daysAgo(2), crawledAt: daysAgo(1),
    }]));
    // One row through data/expired-jobs.json, the others through a crawler slice
    // with no memory budget, so their pages come from the disk overflow.
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([archivedRow(sion, 'Sion', 'SITTENTEXT')]));
    const slice = path.join(slices, 'example.json');
    const sliceBody = JSON.stringify([archivedRow(wilSg, 'Wil SG', 'WILSGTEXT'), archivedRow(wil, 'Wil', 'WILTEXT'), archivedRow(moved, 'Aesch BL', 'AESCHTEXT'), archivedRow(visp, 'Visp', 'VISPTEXT'),
      { ...archivedRow(biel, 'Biel', 'BIELTEXT'), canton: 'BE' }, { ...archivedRow(bielMoved, 'Biel', 'BIELMOVEDTEXT'), canton: 'BE' }]);
    fs.writeFileSync(slice, sliceBody);
    writeAllKnownJobSlugs({
      [sion]: routes('VS', sion),
      [wilSg]: routes('SG', wilSg),
      [wil]: routes('SG', wil),
      [moved]: routes('ZH', moved),
      [biel]: routes('BE', biel),
      [bielMoved]: routes('ZH', bielMoved),
      // Registered in German: the other languages point to a translated address.
      [visp]: { ...routes('VS', 'macellaia-fleisch-beispiel-visp'), de: route('VS', visp) },
    }, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'de');
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const file = (canton: string, slug: string): string => path.join(dist, route(canton, slug), 'index.html');

    for (const [canton, slug, marker] of [['VS', sion, 'SITTENTEXT'], ['SG', wilSg, 'WILSGTEXT'], ['VS', visp, 'VISPTEXT'], ['BE', biel, 'BIELTEXT']] as const) {
      const html = fs.readFileSync(file(canton, slug), 'utf8');
      expect(html).toContain(`Metzgerin ${marker}`);
      expect(html).toContain('Einhaltung der Hygienevorschriften');
    }
    // The first token of "Wil SG" names a Zurich municipality: never there.
    expect(fs.existsSync(file('ZH', wilSg))).toBe(false);
    // A homonym without a canton keeps its URL, without a posting it cannot prove.
    expect(fs.existsSync(file('ZH', wil))).toBe(false);
    const placeholder = fs.readFileSync(file('SG', wil), 'utf8');
    expect(placeholder).not.toContain('WILTEXT');
    expect(placeholder).not.toContain('Einhaltung der Hygienevorschriften');
    // It lists what is open now, says nothing about the lost posting and stays out of the index.
    expect(placeholder).toContain('<h1 data-job-landing="">Stellen in der Schweiz: offene Angebote</h1>');
    expect(placeholder).toContain('>Metzgerin AKTIV</a> — Fleisch Beispiel AG, Bern</li>');
    expect(placeholder).toMatch(/<meta name="?robots"? content="?noindex/);
    // The registry serves this slug in another section: its page stays there.
    expect(fs.existsSync(file('BL', moved))).toBe(false);
    expect(fs.readFileSync(file('ZH', moved), 'utf8')).not.toContain('AESCHTEXT');
    // A recorded canton does move it: the old address redirects (expired-own-slug-served-routes).
    expect(fs.existsSync(file('ZH', bielMoved))).toBe(false);
    expect(fs.readFileSync(file('BE', bielMoved), 'utf8')).toContain('BIELMOVEDTEXT');
    // The build fills the canton in memory only.
    expect(fs.readFileSync(slice, 'utf8')).toBe(sliceBody);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
