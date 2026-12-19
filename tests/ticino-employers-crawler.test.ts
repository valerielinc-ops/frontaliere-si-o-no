import { expect, it, vi } from 'vitest';
import {
  EMPLOYERS,
  buildEmployerJob,
  createEmployerFetch,
  fetchEmployerJobs,
  parseEmployerListings,
  parseEnergyVaultPostings,
} from '../scripts/lib/ticino-employers-job-parser.mjs';

const body = 'La persona collabora alla progettazione, verifica la qualità dei lavori e organizza le attività della propria squadra. '.repeat(5);
const fixtures = [
  ['grotto-ca-nostra', '<article class="sa"><p>Posizioni aperte</p><ul><li>Ruolo in sala</li><li>Ruolo in cucina</li></ul><p>Cosa offriamo</p><ul><li>' + body + '</li></ul></article>', 2, ''],
  ['isotech-ticino', '<div class="fusion-li-item-content"><h2><a href="/lavora-con-noi/ruolo/">Ruolo di posa</a></h2></div>', 1, '<main><div class="fusion-text-1">' + body + '</div></main>'],
  ['lifetech', '<h5 class="eltdf-accordion-title"><span class="eltdf-tab-title">Ruolo di officina</span></h5><div class="eltdf-accordion-content">' + body + '</div>', 1, ''],
  ['info-centro', '<section class="bg-coolGray-100"><a href="/lavora-con-noi/ruolo" aria-label="Ruolo ICT"></a><a href="/lavora-con-noi/form" aria-label="Candidatura spontanea"></a></section>', 1, '<main><div class="bodystyle prose">' + body + '</div></main>'],
  ['monte-tamaro', '<div class="column"><div class="text"><h2>Ruolo impianti</h2><p>' + body + '</p><h2>Ruolo parco</h2><p>' + body.replaceAll('lavori', 'sentieri') + '</p></div></div>', 2, ''],
  ['filippini-partner', '<div class="e-loop-item type-jobs"><div class="elementor-widget-theme-post-title"><h1>Ruolo di studio</h1></div><a href="/jobs/ruolo/">Dettagli</a></div><div class="e-loop-item type-jobs"><div class="elementor-widget-theme-post-title"><h1>Autocandidatura</h1></div><a href="/jobs/form/">Dettagli</a></div>', 1, '<main><div class="elementor-widget-theme-post-content">Per la sede di Biasca. ' + body + '</div></main>'],
  ['delea-angelo', '<div id="roles"><a class="jb-row" data-title="Ruolo in cantina" href="/a/careers/ruolo"></a></div>', 1, '<article class="jb-job"><script data-jb-html-source type="application/json">' + JSON.stringify('<p>' + body + '</p>') + '</script></article>'],
] as const;

it.each(fixtures)('%s mantiene URL, corpi, locale e identità', async (key, listing, count, detail) => {
  const source = EMPLOYERS[key];
  const fetchSource = vi.fn(async (url: string) => new Response(url === source.url ? listing : detail));
  const jobs = await fetchEmployerJobs(key, { fetchSource });
  expect(jobs).toHaveLength(count);
  expect(fetchSource).toHaveBeenCalledTimes(1 + (detail ? count : 0));
  expect(new Set(jobs.map((job) => job.id)).size).toBe(count);
  expect(new Set(jobs.map((job) => job.url.split('#')[0])).size).toBe(count);
  for (const job of jobs) {
    expect(job).toMatchObject({
      companyKey: key,
      sourceLang: 'it',
      country: 'CH',
      canton: 'TI',
      titleByLocale: { it: job.title },
      descriptionByLocale: { it: job.description },
      slugByLocale: { it: job.slug },
    });
    expect(new URL(job.url).origin).toBe(new URL(source.url).origin);
    expect(job.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(job.description).toContain('La persona collabora');
    expect(job.datePosted).toBeFalsy();
  }
  if (key === 'monte-tamaro') {
    expect(jobs[0].description).not.toContain('sentieri');
    expect(jobs[1].description).toContain('sentieri');
  }
  if (key === 'filippini-partner') expect(jobs[0].location).toBe('Biasca');
});

it('OTAF prende solo la scheda aperta e proietta la scadenza dalla pagina HTML', () => {
  const year = new Date().getUTCFullYear() + 1;
  const html = '<div class="item-page"><div itemprop="articleBody"><h4>Annunci aperti</h4>'
    + '<p><a href="/storico.pdf"><br></a><a href="/vecchio.pdf">Ruolo chiuso</a> (chiusura: 10 gennaio ' + (year - 2) + ')</p>'
    + '<p><a href="/ruolo.pdf">Ruolo educativo</a> (chiusura: 15 gennaio ' + year + ')</p>'
    + '<h4>Archivio</h4><p><a href="/archivio.pdf">Ruolo storico</a></p></div></div>';
  const rows = parseEmployerListings('fondazione-otaf', html);
  expect(rows).toEqual([expect.objectContaining({ url: 'https://www.otaf.ch/ruolo.pdf', title: 'Ruolo educativo', validThrough: year + '-01-15' })]);
  const job = buildEmployerJob('fondazione-otaf', { ...rows[0], body });
  expect(job).toMatchObject({ location: 'Sorengo', canton: 'TI', validThrough: year + '-01-15' });
});

it('Energy Vault richiede il paese CH e mantiene il remoto senza cantone', () => {
  const posting = (id: string, country: string, location: string) => ({
    id, country, text: 'Technical role ' + id, categories: { location },
    hostedUrl: 'https://jobs.lever.co/EnergyVault/' + id,
    description: '<p>The team maintains site operations and evaluates the safety of each installation. '.repeat(7) + '</p>',
  });
  const rows = parseEnergyVaultPostings([
    posting('abc', 'CH', 'Lugano'), posting('def', 'CH', 'Switzerland (Remote)'),
    posting('ghi', 'US', 'Switzerland, FL'), posting('jkl', '', 'Lugano'),
    { ...posting('mno', 'CH', 'Lugano'), hostedUrl: 'https://jobs.lever.co/Other/mno' },
  ]);
  const jobs = rows.map((row) => buildEmployerJob('energy-vault', row));
  expect(jobs).toMatchObject([
    { canton: 'TI', country: 'CH', location: 'Lugano', sourceLang: 'en' },
    { canton: '', country: 'CH', location: 'Switzerland (Remote)', sourceLang: 'en' },
  ]);
});

it.each([['isotech-ticino', 6, 10_000], ['lifetech', 12, 12_000]] as const)(
  '%s applica il massimo tra il minimo configurato e Crawl-delay',
  async (key, robotsDelay, expectedGap) => {
    let now = 0;
    const calls: number[] = [];
    const config = EMPLOYERS[key];
    const fetchSource = createEmployerFetch(config, {
      clock: () => now,
      sleep: async (ms: number) => { now += ms; },
      fetchImpl: async () => {
        calls.push(now);
        return new Response('User-agent: *\nCrawl-delay: ' + robotsDelay + '\nDisallow: /vietato');
      },
    });
    await fetchSource(config.url);
    await fetchSource(config.url + 'dettaglio/');
    await expect(fetchSource(new URL('/vietato', config.url))).rejects.toThrow('robots.txt');
    expect(calls).toEqual([0, expectedGap, expectedGap * 2]);
  },
);

it('interrompe a robots 403 e ai redirect della pagina', async () => {
  const config = EMPLOYERS['grotto-ca-nostra'];
  const denied = vi.fn(async () => new Response('', { status: 403 }));
  await expect(createEmployerFetch(config, { fetchImpl: denied })(config.url)).rejects.toThrow('HTTP 403');
  expect(denied).toHaveBeenCalledTimes(1);
  let count = 0;
  const redirected = vi.fn(async (_url: URL, init: RequestInit) => {
    expect(init.redirect).toBe('manual');
    return new Response(null, { status: ++count === 1 ? 404 : 302 });
  });
  await expect(createEmployerFetch(config, { fetchImpl: redirected, sleep: async () => {} })(config.url)).rejects.toThrow('HTTP 302');
  expect(redirected).toHaveBeenCalledTimes(2);
});
