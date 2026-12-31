import { expect, it, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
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
  ['digitam', '<article class="lcn-ruolo"><a class="lcn-ruolo-a" href="posizione-ruolo-digitale"></a><h3>Ruolo digitale</h3></article>', 1, '<section id="ruolo"><p>' + body + '</p></section>'],
  ['croce-rossa-sottoceneri', '<div class="pwr-sec"><h2>Stiamo cercando le seguenti figure:</h2><div class="pwr-accordion"><span class="pwr-accordion__title">Ruolo di terapia</span><span class="pwr-accordion__desc"><p>' + body + '</p></span></div></div>', 1, ''],
  ['villa-castagnola', '<div><div><h2>Posizioni vacanti</h2></div><div><div><h3>Ruolo notturno</h3><div><p>' + body + '</p></div></div></div></div>', 1, ''],
  ['fornoni', '<h2 class="section-main-title">Posizioni aperte</h2><div class="vc_row"><h2 class="section-main-title">Ruolo tecnico</h2><div class="wpb_text_column"><p>' + body + '</p></div></div>', 1, ''],
  ['dionea', '<main><p>Per rinforzare il nostro team nella sede di Lugano cerchiamo:</p><p><strong>Ruolo ambientale</strong></p><p>' + body + '</p></main>', 1, ''],
  ['ferrari-industria', '<div class="_text"><h2 class="wp-block-heading">Ruolo commerciale</h2><p>' + body + '</p></div>', 1, ''],
  ['spinelli', '<div class="accordion"><div class="accordion__header"><h2>Posizioni aperte</h2></div><div class="accordion__content"><h2>n. 1 Ruolo elettrico</h2></div><div class="accordion__footer"><p>' + body + '</p></div></div><div class="accordion"><div class="accordion__header"><h2>Apprendistato</h2></div><div class="accordion__content"><h2>Ruolo di apprendistato</h2></div></div>', 1, ''],
  ['alvad', '<p>Per potenziare l\'amministrazione necessitiamo di:</p><p><strong>-Ruolo amministrativo (grado d\'impiego: 80 – 100%)</strong></p><p>' + body + '</p><p>Verrà data risposta solo ai candidati idonei.</p><p><strong>Stage 52 settimane</strong></p><p>' + body + '</p><p>Verrà data risposta solo ai candidati idonei.</p>', 2, ''],
  ['asutto', '<article class="sutto-careers-job-card"><h3>Ruolo elettrico</h3><a class="sutto-link" href="https://asutto.com/it-it/lavora-con-noi?job_id=7"></a></article>', 1, '<div class="sutto-careers-detail__description"><p>' + body + '</p></div>'],
  ['sensibile', '<section><div><h2>Il Centro sta cercando:</h2></div><div class="margin-bottom"><div class="career12_title-wrapper"><h3>Un/Una Ruolo riabilitativo</h3></div></div><div class="w-richtext"><p>' + body + '</p></div></section>', 1, ''],
  ['nefrocure', '<h4><span>Intro. <strong><span>&gt; Ruolo medico specializzato (con numero) &lt;</span></strong> ' + body + '</span></h4>', 1, ''],
] as const;

it('requires the official Croce Rossa vacancy region before declaring an empty board', async () => {
  const board = (content: string) => `<main id="main-content">
    <div class="dnd-section"><h1>Lavora con noi</h1></div>
    <div class="dnd-section dnd_area-row-1-padding"><div class="row-fluid">${content}</div></div>
    <div class="dnd-section"><div class="pwr-sec-cta">
      <h4>Candidatura spontanea</h4><p>Le posizioni vacanti, pubblicate in alto in questa pagina.</p>
    </div></div>
  </main>`;
  const read = (html: string) => fetchEmployerJobs('croce-rossa-sottoceneri', {
    fetchSource: async () => new Response(html),
  });

  expect(isAuthoritativeEmptySnapshot(await read(board('')))).toBe(true);
  expect(isAuthoritativeEmptySnapshot(await read(board('<p>Annuncio con un nuovo formato</p>')))).toBe(false);
  expect(isAuthoritativeEmptySnapshot(await read(board('').replace('pubblicate in alto', 'da verificare')))).toBe(false);
  expect(isAuthoritativeEmptySnapshot(await read('<h1>Lavora con noi</h1>'))).toBe(false);
});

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
  if (key === 'alvad') expect(jobs.map((job) => job.title)).toEqual(['Ruolo amministrativo (grado d\'impiego: 80 – 100%)', 'Stage 52 settimane']);
  if (key === 'spinelli') expect(jobs[0].title).toBe('Ruolo elettrico');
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

it('Grotto pubblica tutto il testo della pagina, non solo offerta e primo paragrafo del profilo', async () => {
  const page = '<nav>Menu Prenota</nav><article class="sa"><h2>Lavora con noi</h2>'
    + '<p>Per i due locali cerchiamo nuove persone, per tutto l’anno o per la stagione.</p>'
    + '<p>Posizioni aperte</p><ul><li>Ruolo in sala</li><li>Ruolo in cucina</li></ul>'
    + '<p>Cosa offriamo</p><ul><li>' + body + '</li></ul>'
    + '<p>Chi cerchiamo</p><p>Persone puntuali e organizzate.</p>'
    + '<p>Per il ruolo in cucina serve un attestato di cuoco.</p>'
    + '<p>Come candidarti</p><p>I colloqui si svolgono in presenza.</p><p> </p></article><footer>Privacy</footer>';
  const jobs = await fetchEmployerJobs('grotto-ca-nostra', { fetchSource: async () => new Response(page) });
  expect(jobs.map((job) => job.title)).toEqual(['Ruolo in sala', 'Ruolo in cucina']);
  for (const { description } of jobs) {
    for (const passage of [
      'Per i due locali cerchiamo', 'Ruolo in sala', 'La persona collabora', 'Persone puntuali',
      'serve un attestato di cuoco', 'I colloqui si svolgono in presenza',
    ]) expect(description).toContain(passage);
    expect(description).not.toMatch(/Menu Prenota|Privacy/);
  }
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

it('ignora le regole CSS inline che jsdom non sa leggere', () => {
  const html = '<style>@import url(//fonts.example.test/css?family=A&#038;subset=latin);</style >'
    + '<h2 class="section-main-title">Posizioni aperte</h2><div class="vc_row"><h2 class="section-main-title">Ruolo tecnico</h2><div class="wpb_text_column"><p>' + body + '</p></div></div>';
  expect(parseEmployerListings('fornoni', html)).toHaveLength(1);
});

it('Ferrari, Dionea e Villa Castagnola fermano il corpo al ruolo successivo', () => {
  const split = (key: string, html: string) => parseEmployerListings(key, html);
  expect(split('ferrari-industria', '<div class="_text"><h2 class="wp-block-heading">Ruolo A</h2><p>desc A</p><h2 class="wp-block-heading">Ruolo B</h2><p>desc B</p></div>')
    .map((row: { title: string; body: string }) => [row.title, row.body])).toEqual([['Ruolo A', 'desc A'], ['Ruolo B', 'desc B']]);
  expect(split('dionea', '<main><p>Per rinforzare il nostro team nella sede di Lugano cerchiamo:</p><p><strong>Ruolo A</strong><strong> 80% (f/m)</strong></p><p>desc A</p><p><strong>Il tuo profilo:</strong></p><p>profilo A</p><p><strong>Ruolo B 100% (f/m)</strong></p><p>desc B</p></main>')
    .map((row: { title: string; body: string }) => [row.title, row.body])).toEqual([
    ['Ruolo A 80% (f/m)', 'desc A\nIl tuo profilo:\nprofilo A'], ['Ruolo B 100% (f/m)', 'desc B'],
  ]);
  expect(split('villa-castagnola', '<div><div><h2>Posizioni vacanti</h2></div><div><div><h3>Ruolo A</h3><div><p>desc A</p></div></div><div><h3>Ruolo B</h3><div><p>desc B</p></div></div></div></div>')
    .map((row: { title: string; body: string }) => [row.title, row.body])).toEqual([['Ruolo A', 'desc A'], ['Ruolo B', 'desc B']]);
});

it('toglie solo gli elementi style veri, non il testo `<style>` dentro uno script', () => {
  const html = '<script>const sample = "<style>";</script><div class="_text"><h2 class="wp-block-heading">Ruolo A</h2><p>desc A</p></div><style>.x{}</style >';
  expect(parseEmployerListings('ferrari-industria', html).map((row: { title: string }) => row.title)).toEqual(['Ruolo A']);
});

it('non perde il markup quando `<style>` compare come testo in una textarea o in un commento', () => {
  const html = '<!-- <style> --><textarea><style></textarea><div class="_text"><h2 class="wp-block-heading">Ruolo A</h2><p>desc A</p></div><style>.x{}</style>';
  expect(parseEmployerListings('ferrari-industria', html).map((row: { title: string }) => row.title)).toEqual(['Ruolo A']);
});

it.each([
  ['ingene', '<ul class="fusion-checklist"><li><a href="/wp/annuncio-ruolo.pdf">Ruolo di progetto</a></li><li><a href="/wp/altro.html">Non un PDF</a></li></ul>', 'https://ingene.ch/wp/annuncio-ruolo.pdf', 'Ruolo di progetto'],
  ['regazzi', '<a href="/assets/Stellenangebote/ruolo.pdf"><span>Ruolo tecnico (100%)</span></a><a href="/assets/Datenschutz.pdf">Privacy</a>', 'https://www.regazzi.ch/assets/Stellenangebote/ruolo.pdf', 'Ruolo tecnico (100%)'],
  ['ofima', '<div class="dfd-info-box"><div class="info-box-title">Ruolo di impianto</div><a class="full-box-link" href="https://www.ofima.ch/wp-content/uploads/ruolo.pdf"></a></div><div class="dfd-info-box"><div class="info-box-title">Informativa privacy per candidati</div><a class="full-box-link" href="https://www.ofima.ch/wp-content/uploads/informativa-privacy.pdf"></a></div>', 'https://www.ofima.ch/wp-content/uploads/ruolo.pdf', 'Ruolo di impianto'],
] as const)('%s legge solo gli annunci PDF del proprio elenco', (key, html, url, title) => {
  expect(parseEmployerListings(key, html)).toEqual([expect.objectContaining({ url, title })]);
  expect(EMPLOYERS[key].pdf).toBe(true);
});

// #23363: ofible.ch answered the crawler VM with a 301 to its own listing.
it('segue il 301 solo verso lo stesso indirizzo con la barra finale', async () => {
  const config = EMPLOYERS.ofible;
  const answers = (location: string) => vi.fn(async (input: URL) => {
    if (input.pathname === '/robots.txt') return new Response('', { status: 404 });
    if (input.href === config.url) return new Response(null, { status: 301, headers: { location } });
    return new Response('pagina');
  });
  const same = answers(config.url + '/');
  const fetchSame = createEmployerFetch(config, { fetchImpl: same, sleep: async () => {} });
  expect(await (await fetchSame(config.url)).text()).toBe('pagina');
  expect(same).toHaveBeenCalledTimes(3);
  // another page of the same site, or another host, is not the listing
  for (const elsewhere of [new URL('/', config.url).href, new URL('/news', config.url).href, 'https://altro-host.example/lavora-con-noi/']) {
    const request = answers(elsewhere);
    await expect(createEmployerFetch(config, { fetchImpl: request, sleep: async () => {} })(config.url), elsewhere)
      .rejects.toThrow('HTTP 301 → ' + elsewhere);
    expect(request).toHaveBeenCalledTimes(2);
  }
});
