/**
 * Canale delle candidature spontanee (scheda 18a): un dato separato dagli
 * annunci. Una voce spontanea scartata da un crawler finisce nel sidecar
 * `data/spontaneous-channels/by-crawler/`, mai fra i posti; un record per
 * datore; verifica ogni 30 giorni, due verifiche fallite = `inactive`.
 *
 * Tutti i datori, nomi e URL qui sono inventati.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHANNEL_STATUS,
  MAX_FAILED_VERIFICATIONS,
  VERIFY_INTERVAL_DAYS,
  applyVerification,
  buildCompactChannels,
  createSightingBuffer,
  flushSpontaneousChannels,
  isVerificationDue,
  normalizeChannelUrl,
  pendingSpontaneousSightings,
  readAllSidecars,
  recordSpontaneousChannel,
  resetSpontaneousSightings,
  spontaneousChannelsDir,
  titleLangOf,
  verifyChannelUrl,
  verifyDueChannels,
} from '../scripts/lib/spontaneous-channels.mjs';
import { run as runVerifyScript } from '../scripts/verify-spontaneous-channels.mjs';

const NOW = new Date('2027-03-10T09:00:00.000Z');
const daysAfter = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000);

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'spontaneous-channels-'));
}

const sighting = (overrides: Record<string, unknown> = {}) => ({
  company: 'Clinica Esempio SA',
  companyKey: 'clinica-esempio',
  title: 'Candidatura spontanea',
  url: 'https://jobs.clinica-esempio.example/apply/spontanea',
  canton: 'ti',
  location: 'Lugano',
  sourceCrawler: 'clinica-esempio',
  ...overrides,
});

function htmlResponse(status: number, body = '', url = '') {
  const response = new Response(status === 204 ? null : body, { status, headers: { 'content-type': 'text/html' } });
  if (url) Object.defineProperty(response, 'url', { value: url });
  return response;
}

describe('recordSpontaneousChannel', () => {
  it('annota un solo avvistamento per datore e crawler, con chiave employerCapKey', () => {
    const buffer = createSightingBuffer();
    expect(recordSpontaneousChannel(sighting({ url: 'https://jobs.clinica-esempio.example/apply/b' }), { buffer })).toBe(true);
    expect(recordSpontaneousChannel(sighting({ url: 'https://jobs.clinica-esempio.example/apply/a' }), { buffer })).toBe(true);
    const [only, ...rest] = pendingSpontaneousSightings({ buffer });
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      employerKey: 'clinica-esempio-sa',
      canton: 'TI',
      titleLang: 'it',
      // a parita' di datore vince l'URL minore: l'esito non dipende dall'ordine del feed
      url: 'https://jobs.clinica-esempio.example/apply/a',
    });
  });

  it('distingue datori diversi che condividono la companyKey di un aggregatore', () => {
    const buffer = createSightingBuffer();
    recordSpontaneousChannel(sighting({ company: 'Alfa SA', companyKey: 'ipersonal', sourceCrawler: 'ipersonal' }), { buffer });
    recordSpontaneousChannel(sighting({ company: 'Beta SA', companyKey: 'ipersonal', sourceCrawler: 'ipersonal', url: 'https://beta.example/spontan' }), { buffer });
    expect(pendingSpontaneousSightings({ buffer }).map((item) => item.employerKey).sort()).toEqual(['alfa-sa', 'beta-sa']);
  });

  it.each([
    ['http', 'http://jobs.clinica-esempio.example/apply'],
    ['aggregatore noto', 'https://www.jobs.ch/it/offerte/1234/'],
    ['credenziali', 'https://utente:segreto@jobs.clinica-esempio.example/apply'],
    ['indirizzo IP', 'https://10.0.0.5/apply'],
    ['host interno', 'https://intranet.local/apply'],
    ['vuoto', ''],
  ])('rifiuta un link non ufficiale: %s', (_label, url) => {
    const buffer = createSightingBuffer();
    expect(recordSpontaneousChannel(sighting({ url }), { buffer })).toBe(false);
    expect(pendingSpontaneousSightings({ buffer })).toEqual([]);
  });

  it('rifiuta un datore ignoto o un crawler senza nome valido', () => {
    const buffer = createSightingBuffer();
    expect(recordSpontaneousChannel(sighting({ company: '', companyKey: '' }), { buffer })).toBe(false);
    expect(recordSpontaneousChannel(sighting({ sourceCrawler: '../x' }), { buffer })).toBe(false);
  });

  it('toglie frammento e parametri di tracciamento dal link', () => {
    expect(normalizeChannelUrl('https://jobs.clinica-esempio.example/apply?id=7&utm_source=x#top'))
      .toBe('https://jobs.clinica-esempio.example/apply?id=7');
  });

  it('riconosce la lingua del titolo dal vocabolario', () => {
    expect(titleLangOf('Spontanbewerbung als Pflegefachfrau')).toBe('de');
    expect(titleLangOf('Candidature spontanée')).toBe('fr');
    expect(titleLangOf('Candidatura spontanea')).toBe('it');
    expect(titleLangOf('Unsolicited application')).toBe('en');
  });
});

describe('flushSpontaneousChannels', () => {
  it('scrive il sidecar del crawler con stato pending e non tocca i file senza avvistamenti', () => {
    const dir = path.join(tmpRoot(), 'by-crawler');
    const buffer = createSightingBuffer();
    expect(flushSpontaneousChannels('clinica-esempio', { dir, now: NOW, buffer })).toMatchObject({ written: false, reason: 'no-sightings' });
    expect(fs.existsSync(dir)).toBe(false);

    recordSpontaneousChannel(sighting(), { buffer });
    recordSpontaneousChannel(sighting({ company: 'Altro SA', sourceCrawler: 'altro' }), { buffer });
    expect(flushSpontaneousChannels('clinica-esempio', { dir, now: NOW, buffer })).toMatchObject({ written: true, count: 1 });
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'clinica-esempio.json'), 'utf8'));
    expect(written.channels).toEqual([expect.objectContaining({
      employerKey: 'clinica-esempio-sa',
      status: CHANNEL_STATUS.PENDING,
      firstSeenAt: NOW.toISOString(),
      lastVerifiedAt: null,
      sourceCrawler: 'clinica-esempio',
    })]);
    // l'avvistamento di un altro crawler resta in memoria per la sua slice
    expect(pendingSpontaneousSightings({ buffer }).map((item) => item.sourceCrawler)).toEqual(['altro']);
  });

  it('un secondo giro non riscrive ne\' sposta firstSeenAt; un feed vuoto non toglie nulla', () => {
    const dir = path.join(tmpRoot(), 'by-crawler');
    const buffer = createSightingBuffer();
    recordSpontaneousChannel(sighting(), { buffer });
    flushSpontaneousChannels('clinica-esempio', { dir, now: NOW, buffer });
    const file = path.join(dir, 'clinica-esempio.json');
    const before = fs.readFileSync(file, 'utf8');

    recordSpontaneousChannel(sighting(), { buffer });
    expect(flushSpontaneousChannels('clinica-esempio', { dir, now: daysAfter(NOW.toISOString(), 3), buffer })).toMatchObject({ written: false, reason: 'unchanged' });
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    // nessun avvistamento (feed guasto o senza voci spontanee): il sidecar resta com'e'
    expect(flushSpontaneousChannels('clinica-esempio', { dir, now: daysAfter(NOW.toISOString(), 9), buffer }).written).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('un canale inactive rivisto con lo stesso link riparte solo dopo 30 giorni; con un link nuovo subito', () => {
    const dir = path.join(tmpRoot(), 'by-crawler');
    const buffer = createSightingBuffer();
    recordSpontaneousChannel(sighting(), { buffer });
    flushSpontaneousChannels('clinica-esempio', { dir, now: NOW, buffer });
    const file = path.join(dir, 'clinica-esempio.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    stored.channels[0] = { ...stored.channels[0], status: CHANNEL_STATUS.INACTIVE, verifyFailures: 2, lastCheckedAt: NOW.toISOString() };
    fs.writeFileSync(file, JSON.stringify(stored));

    recordSpontaneousChannel(sighting(), { buffer });
    flushSpontaneousChannels('clinica-esempio', { dir, now: daysAfter(NOW.toISOString(), 5), buffer });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).channels[0].status).toBe(CHANNEL_STATUS.INACTIVE);

    recordSpontaneousChannel(sighting(), { buffer });
    flushSpontaneousChannels('clinica-esempio', { dir, now: daysAfter(NOW.toISOString(), VERIFY_INTERVAL_DAYS + 1), buffer });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).channels[0].status).toBe(CHANNEL_STATUS.PENDING);

    stored.channels[0].status = CHANNEL_STATUS.INACTIVE;
    fs.writeFileSync(file, JSON.stringify(stored));
    recordSpontaneousChannel(sighting({ url: 'https://jobs.clinica-esempio.example/apply/nuova' }), { buffer });
    flushSpontaneousChannels('clinica-esempio', { dir, now: daysAfter(NOW.toISOString(), 6), buffer });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).channels[0]).toMatchObject({
      status: CHANNEL_STATUS.PENDING,
      url: 'https://jobs.clinica-esempio.example/apply/nuova',
    });
  });
});

describe('verifica e scadenza', () => {
  const pending = {
    employerKey: 'clinica-esempio-sa',
    url: 'https://jobs.clinica-esempio.example/apply/spontanea',
    status: CHANNEL_STATUS.PENDING,
    verifyFailures: 0,
    lastCheckedAt: null,
    lastVerifiedAt: null,
  };

  it('200 con una pagina che parla di candidatura spontanea = active', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(200, '<h1>Candidatura spontanea</h1>', pending.url));
    const verdict = await verifyChannelUrl(pending.url, { fetchImpl });
    expect(verdict.outcome).toBe('ok');
    expect(applyVerification(pending, verdict, { now: NOW })).toMatchObject({
      status: CHANNEL_STATUS.ACTIVE,
      lastVerifiedAt: NOW.toISOString(),
      verifyFailures: 0,
    });
  });

  it('una pagina senza candidatura spontanea o un 404 sono fallimenti veri', async () => {
    expect((await verifyChannelUrl(pending.url, { fetchImpl: async () => htmlResponse(200, '<h1>Home</h1>', pending.url) })).outcome).toBe('failed');
    expect((await verifyChannelUrl(pending.url, { fetchImpl: async () => htmlResponse(404, 'x', pending.url) })).outcome).toBe('failed');
  });

  it('un redirect verso un aggregatore o fuori da https non vale', async () => {
    const toAggregator = async () => htmlResponse(200, 'Candidatura spontanea', 'https://www.jobs.ch/it/x/');
    expect(await verifyChannelUrl(pending.url, { fetchImpl: toAggregator })).toMatchObject({ outcome: 'failed', reason: 'redirect-not-allowed' });
  });

  it('rete, 429 e 5xx sono transitori: non contano e non spengono il canale', async () => {
    expect((await verifyChannelUrl(pending.url, { fetchImpl: async () => { throw new Error('boom'); } })).outcome).toBe('transient');
    expect((await verifyChannelUrl(pending.url, { fetchImpl: async () => htmlResponse(429) })).outcome).toBe('transient');
    const record = { ...pending, status: CHANNEL_STATUS.ACTIVE, verifyFailures: 1 };
    const next = applyVerification(record, { outcome: 'transient', reason: 'http-503' }, { now: NOW });
    expect(next).toMatchObject({ status: CHANNEL_STATUS.ACTIVE, verifyFailures: 1, lastCheckedAt: NOW.toISOString() });
  });

  it(`${MAX_FAILED_VERIFICATIONS} verifiche fallite = inactive`, () => {
    const active = { ...pending, status: CHANNEL_STATUS.ACTIVE, lastVerifiedAt: NOW.toISOString(), lastCheckedAt: NOW.toISOString() };
    const failed = { outcome: 'failed' as const, reason: 'http-404' };
    const once = applyVerification(active, failed, { now: daysAfter(NOW.toISOString(), 30) });
    expect(once).toMatchObject({ status: CHANNEL_STATUS.ACTIVE, verifyFailures: 1 });
    const twice = applyVerification(once, failed, { now: daysAfter(NOW.toISOString(), 31) });
    expect(twice).toMatchObject({ status: CHANNEL_STATUS.INACTIVE, verifyFailures: 2 });
  });

  it('scadenza: pending subito, active dopo 30 giorni, dopo un fallimento dopo 24 ore, inactive mai', () => {
    expect(isVerificationDue(pending, { now: NOW })).toBe(true);
    const active = { ...pending, status: CHANNEL_STATUS.ACTIVE, lastVerifiedAt: NOW.toISOString(), lastCheckedAt: NOW.toISOString() };
    expect(isVerificationDue(active, { now: daysAfter(NOW.toISOString(), 29) })).toBe(false);
    expect(isVerificationDue(active, { now: daysAfter(NOW.toISOString(), 30) })).toBe(true);
    const failedOnce = { ...active, verifyFailures: 1 };
    expect(isVerificationDue(failedOnce, { now: new Date(NOW.getTime() + 23 * 3_600_000) })).toBe(false);
    expect(isVerificationDue(failedOnce, { now: new Date(NOW.getTime() + 24 * 3_600_000) })).toBe(true);
    expect(isVerificationDue({ ...active, status: CHANNEL_STATUS.INACTIVE }, { now: daysAfter(NOW.toISOString(), 90) })).toBe(false);
  });

  it('verifyDueChannels controlla solo i canali dovuti, a ritmo basso e con un tetto per giro', async () => {
    const root = tmpRoot();
    const dir = spontaneousChannelsDir(root);
    const buffer = createSightingBuffer();
    for (const n of ['uno', 'due', 'tre']) {
      recordSpontaneousChannel(sighting({ company: `Datore ${n} SA`, companyKey: n, url: `https://${n}.example/spontanea`, sourceCrawler: 'gruppo-prova' }), { buffer });
    }
    flushSpontaneousChannels('gruppo-prova', { dir, now: NOW, buffer });

    const sleep = vi.fn(async () => {});
    const fetchImpl = vi.fn(async (url: string) => htmlResponse(200, 'Candidatura spontanea', url));
    const first = await verifyDueChannels({ dir, now: NOW, max: 2, delayMs: 2500, fetchImpl, sleep });
    expect(first).toMatchObject({ checked: 2, ok: 2 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1); // niente attesa prima della prima richiesta
    expect(sleep).toHaveBeenCalledWith(2500);

    // il terzo e' ancora pending e dovuto; i due verificati no, per 30 giorni
    const second = await verifyDueChannels({ dir, now: daysAfter(NOW.toISOString(), 1), max: 5, delayMs: 2500, fetchImpl, sleep });
    expect(second.checked).toBe(1);
    const statuses = readAllSidecars(dir)[0].channels.map((c: { status: string }) => c.status);
    expect(statuses).toEqual([CHANNEL_STATUS.ACTIVE, CHANNEL_STATUS.ACTIVE, CHANNEL_STATUS.ACTIVE]);
  });
});

describe('file compatto', () => {
  const rec = (overrides: Record<string, unknown>) => ({
    employerKey: 'alfa-sa', companyKey: 'alfa', company: 'Alfa SA', url: 'https://alfa.example/spontanea', canton: 'TI',
    location: '', titleLang: 'it', sourceCrawler: 'a', firstSeenAt: NOW.toISOString(), lastVerifiedAt: NOW.toISOString(),
    status: CHANNEL_STATUS.ACTIVE, verifyFailures: 0, lastCheckedAt: NOW.toISOString(), ...overrides,
  });

  it('un record per datore, solo canali active, senza campi interni', () => {
    const compact = buildCompactChannels([
      { channels: [rec({ sourceCrawler: 'b', lastVerifiedAt: '2027-01-01T00:00:00.000Z' }), rec({ employerKey: 'beta-sa', status: CHANNEL_STATUS.PENDING }), rec({ employerKey: 'gamma-sa', status: CHANNEL_STATUS.INACTIVE })] },
      { channels: [rec({ sourceCrawler: 'a' })] },
    ]);
    expect(compact.count).toBe(1);
    expect(compact.channels[0]).toMatchObject({ employerKey: 'alfa-sa', sourceCrawler: 'a', status: 'active' });
    expect(compact.channels[0]).not.toHaveProperty('verifyFailures');
  });

  it('lo script scrive il file compatto e non sostituisce un file pubblicato con uno vuoto per assenza di sidecar', async () => {
    const root = tmpRoot();
    const dir = spontaneousChannelsDir(root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ version: 1, sourceCrawler: 'a', channels: [rec({})] }));
    await runVerifyScript(['--build-only'], { root });
    const target = path.join(root, 'data', 'spontaneous-channels.json');
    expect(JSON.parse(fs.readFileSync(target, 'utf8')).count).toBe(1);

    const emptyRoot = tmpRoot();
    fs.mkdirSync(path.join(emptyRoot, 'data'), { recursive: true });
    fs.writeFileSync(path.join(emptyRoot, 'data', 'spontaneous-channels.json'), '{"count":1}\n');
    await runVerifyScript(['--build-only'], { root: emptyRoot });
    expect(fs.readFileSync(path.join(emptyRoot, 'data', 'spontaneous-channels.json'), 'utf8')).toBe('{"count":1}\n');
  });
});

describe('i crawler: la voce spontanea va al canale e non fra i posti', () => {
  beforeEach(() => resetSpontaneousSightings());
  afterEach(() => {
    resetSpontaneousSightings();
    vi.unstubAllGlobals();
  });

  it('JobPublish (Rehaklinik Bellikon): nessuna spontanea fra i posti, un record per datore', async () => {
    const feed = fs.readFileSync(path.join(__dirname, 'fixtures', 'reha-bellikon', 'feed-rkb.xml'), 'utf8');
    const detail = fs.readFileSync(path.join(__dirname, 'fixtures', 'reha-bellikon', 'detail-chur.html'), 'utf8');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(String(url).includes('/feed/v2/website/rkb') ? feed : detail, { status: 200, headers: { 'content-type': 'text/html' } })));
    const { fetchAllRehaBellikonJobs } = await import('../scripts/lib/reha-bellikon-job-parser.mjs');

    const jobs = await fetchAllRehaBellikonJobs();

    expect(jobs.map((job: { title: string }) => job.title)).toEqual(['Gruppenleiter/in berufliche Eingliederung Chur']);
    expect(jobs.some((job: { title: string }) => /spontan/i.test(job.title))).toBe(false);
    const sightings = pendingSpontaneousSightings();
    expect(sightings).toHaveLength(1); // due voci spontanee, un solo datore
    expect(sightings[0]).toMatchObject({ employerKey: 'rehaklinik-bellikon', url: expect.stringMatching(/^https:\/\/job\.rehabellikon\.ch\/apply\//) });
  });

  it('Faulhaber (HR4YOU): la candidatura spontanea resta fuori dai posti ed entra nel canale', async () => {
    const { fetchAllFaulhaberJobs } = await import('../scripts/lib/faulhaber-job-parser.mjs');
    const listing = JSON.stringify({
      JoboffersCount: 1,
      Joboffers: [{
        Id: 23370,
        JobofferName: 'Candidatura spontanea',
        LocationName: 'CH - Croglio',
        IsUnsolicitedApps: false,
        JobofferUrl: '/HPv3.Jobs/faulhaber/stellenangebot/23370/Candidatura-spontanea',
      }],
    });
    const fetchHtmlImpl = vi.fn(async () => listing);

    const jobs = await fetchAllFaulhaberJobs({ fetchHtmlImpl, fetchJinaImpl: vi.fn() });

    expect(jobs).toEqual([]);
    expect(pendingSpontaneousSightings()).toEqual([
      expect.objectContaining({
        employerKey: 'faulhaber',
        url: 'https://jobs.faulhaber.com/HPv3.Jobs/faulhaber/stellenangebot/23370/Candidatura-spontanea',
        titleLang: 'it',
        sourceCrawler: 'faulhaber',
      }),
    ]);
  });

  it('Umantis: Initiativbewerbung resta fuori dall\'elenco dei posti e va al canale; "(a) Initiativ" no', async () => {
    const { parseNewerUiListing } = await import('../scripts/lib/umantis-listing-common.mjs');
    const html = `<table>
      <tr class="table-as-list__contentrow1"><td><a href="/Vacancies/9001/Description/1">Initiativbewerbung</a></td></tr>
      <tr class="table-as-list__contentrow2"><td><a href="/Vacancies/9002/Description/1">Pflegefachperson (a) Initiativ</a></td></tr>
      <tr class="table-as-list__contentrow1"><td><a href="/Vacancies/9003/Description/1">Fachperson Betrieb 80-100%</a></td></tr>
    </table>`;
    const dropped: Array<{ id: string; title: string }> = [];

    const entries = parseNewerUiListing(html, { onSpontaneous: (entry: { id: string; title: string }) => dropped.push(entry) });

    expect(entries.map((entry: { title: string }) => entry.title)).toEqual(['Fachperson Betrieb 80-100%']);
    expect(dropped).toEqual([{ id: '9001', title: 'Initiativbewerbung' }]);
  });

  it('Refline: il link di candidatura spontanea non e\' un posto e viene segnalato al chiamante', async () => {
    const { parseReflineAnchorListing } = await import('../scripts/lib/refline-common.mjs');
    const html = `
      <a href="https://jobs.example-refline.ch/clinica/0001/pub/11/index.html">Medico assistente</a>
      <a href="https://jobs.example-refline.ch/clinica/0002/pub/12/index.html">Candidatura spontanea</a>`;
    const seen: Array<{ url: string; title: string }> = [];
    // lo scarto per URL richiede 'spontan' nell'URL: qui il titolo non basta, come prima
    const jobs = parseReflineAnchorListing(html, { listingHost: 'jobs.example-refline.ch', tenant: 'clinica', onSpontaneous: (e: { url: string; title: string }) => seen.push(e) });
    expect(jobs.map((job: { title: string }) => job.title)).toEqual(['Medico assistente', 'Candidatura spontanea']);
    expect(seen).toEqual([]);

    const withUrl = html.replace('/0002/pub/12/', '/spontaneous/pub/12/');
    const jobs2 = parseReflineAnchorListing(withUrl, { listingHost: 'jobs.example-refline.ch', tenant: 'clinica', onSpontaneous: (e: { url: string; title: string }) => seen.push(e) });
    expect(jobs2.map((job: { title: string }) => job.title)).toEqual(['Medico assistente']);
    expect(seen).toEqual([{ url: 'https://jobs.example-refline.ch/clinica/spontaneous/pub/12/index.html', title: 'Candidatura spontanea' }]);
  });

  it('codice comune dei crawler dedicati: una spontanea non entra nei posti e va al canale', async () => {
    const { getMergeExclusionReasons, mergeAndDeduplicate } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = path.join(tmpRoot(), 'slug-registry.json');
    const job = (title: string, id: string) => ({
      id,
      title,
      company: 'Casa Esempio SA',
      companyKey: 'casa-esempio',
      location: 'Lugano',
      canton: 'TI',
      url: `https://careers.casa-esempio.example/job/${id}`,
      slug: `${id}-casa-esempio-lugano`,
      slugByLocale: { it: `${id}-casa-esempio-lugano` },
      description: 'D'.repeat(200),
      sourceLang: 'it',
    });
    expect(getMergeExclusionReasons(job('Candidatura spontanea', 'a1'), cfg)).toContain('spontaneous_application');
    expect(getMergeExclusionReasons(job('Infermiere 80%', 'a2'), cfg)).not.toContain('spontaneous_application');

    const result = mergeAndDeduplicate([], [job('Candidatura spontanea', 'a1'), job('Infermiere 80%', 'a2')], cfg);

    expect(result.merged.map((j: { title: string }) => j.title)).toEqual(['Infermiere 80%']);
    expect(pendingSpontaneousSightings()).toEqual([
      expect.objectContaining({ employerKey: 'casa-esempio-sa', url: 'https://careers.casa-esempio.example/job/a1' }),
    ]);
    delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  });
});

describe('cablaggio del sidecar nella consegna dei crawler', () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  it('il writer di slice svuota gli avvistamenti del crawler prima di chiudere, mai dentro la slice dei posti', () => {
    const source = read('scripts/assemble-jobs-dataset.mjs');
    const writer = source.slice(source.indexOf('export function writeJobsCrawlerSlice'), source.indexOf('function publishedSliceForSummary'));
    expect(writer).toContain('flushSpontaneousChannels(crawlerKey');
    expect(writer.indexOf('flushSpontaneousChannels(crawlerKey')).toBeLessThan(writer.indexOf('Wrote jobs slice'));
  });

  it('il commit del crawler porta solo il suo sidecar, il runner lo scarica e lo shadow lo raccoglie', async () => {
    expect(read('scripts/lib/git-commit-data.sh')).toContain('data/spontaneous-channels/by-crawler/${SLICE_BASENAME}');
    expect(read('infra/crawler-runner/crawler-entry.sh')).toContain('spontaneous-channels/by-crawler');
    const { memberDataPaths } = await import('../scripts/ci/crawler-runner-closure.mjs');
    const tree = ['data/spontaneous-channels/by-crawler/faulhaber.json', 'data/spontaneous-channels/by-crawler/altro.json'];
    expect(memberDataPaths(['faulhaber'], new Set(tree), tree)).toEqual(['data/spontaneous-channels/by-crawler/faulhaber.json']);
  });
});
