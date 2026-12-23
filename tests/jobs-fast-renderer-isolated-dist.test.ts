import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertHubUpdateSelection,
  buildFastLaneExpectedPagePlan,
  buildFastLaneHubVisibleJobIdsByLocale,
  buildFastPublishStateRecords,
  checkJobPageContracts,
  estimateFastBatchPages,
  fastShardOriginUrl,
  prepareSitemapUpdates,
  previousJobSitemapEntriesToRemove,
  publishPreparedFastBatch,
  validateFirstPartyAssets,
  readPropagatedFastBatch,
  verifyPublishedDetails,
  verifyPublishedSitemaps,
} from '../scripts/publish-jobs-fast.mjs';
import {
  ACTIVE_JOB_PAGE_LOCALES,
  buildActiveJobPathOwners,
  localizedActiveJobSlug,
} from '../build-plugins/shared/activeJobPageSelection';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';

import {
  fetchFastPageGeneration,
  probeFastPagesOrigin,
  propagateFastShards,
  stampFastShardPages,
} from '../scripts/lib/jobs-fast-pages-propagation.mjs';

const roots: string[] = [];
const controlledEnvNames = [
  'BUILD_LOCALE',
  'BUILD_STAGE',
  'FAST_BUILD',
  'JOBPOSTING_COVERAGE_OUT',
  'JOBS_FAST_DIST_DIR',
  'JOBS_FAST_RESULT_FILE',
  'JOBS_SEO_FALLBACK_WORKERS',
  'JOBS_SEO_SAMPLE',
] as const;
let previousEnv: Record<(typeof controlledEnvNames)[number], string | undefined>;
let resetJobsSeoSignal: (() => void) | undefined;
let resetLocaleJobsSplitSignal: (() => void) | undefined;

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function makeRoot(job: Record<string, unknown>, expiredJobs: unknown[] = []): { root: string; distDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-fast-isolated-render-'));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const appDistDir = path.join(root, 'dist');
  const distDir = path.join(root, '.fast-dist');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(appDistDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });
  fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
  fs.copyFileSync(
    path.resolve('data/canton-url-slugs.json'),
    path.join(dataDir, 'canton-url-slugs.json'),
  );
  fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify([job]));
  fs.writeFileSync(path.join(dataDir, 'expired-jobs.json'), JSON.stringify(expiredJobs));
  fs.writeFileSync(path.join(dataDir, 'employer-profiles.json'), JSON.stringify({ profiles: [], belowFloor: [] }));
  fs.writeFileSync(
    path.join(appDistDir, 'index.html'),
    '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>',
  );
  return { root, distDir };
}

async function loadBuildModules() {
  vi.resetModules();
  const [jobRenderer, employerRenderer, signals, inventory, canton] = await Promise.all([
    import('../build-plugins/jobsSeoPagesPlugin'),
    import('../build-plugins/employerProfilePagesPlugin'),
    import('../build-plugins/shared/buildSignals'),
    import('../services/jobBoardInventory'),
    import('../build-plugins/shared/cantonSection'),
  ]);
  resetJobsSeoSignal = signals._resetJobsSeoPagesSignalForTests;
  resetLocaleJobsSplitSignal = signals._resetLocaleJobsSplitSignalForTests;
  return { jobRenderer, employerRenderer, signals, inventory, canton };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetJobsSeoSignal?.();
  resetLocaleJobsSplitSignal?.();
  resetJobsSeoSignal = undefined;
  resetLocaleJobsSplitSignal = undefined;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  for (const name of controlledEnvNames) {
    const value = previousEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Every file of a fast-lane render of `job`, plus its receipt. */
async function renderFastFiles(job: Record<string, unknown> & { id: string }): Promise<Record<string, string>> {
  const { root, distDir } = makeRoot(job);
  const receiptFile = path.join(root, 'tmp', 'render-receipt.json');
  process.env.JOBS_FAST_DIST_DIR = distDir;
  process.env.JOBS_FAST_RESULT_FILE = receiptFile;
  const { jobRenderer, employerRenderer, inventory, canton } = await loadBuildModules();
  // As in the publisher: the job renderer waits for the employer metadata.
  await employerRenderer.employerProfilePagesPlugin(root, { metadataOnlySlugs: [] }).closeBundle();
  const visible = buildFastLaneHubVisibleJobIdsByLocale(
    [inventory.normalizeListingIdentity(job)], [job.id], '',
    { buildCanonicalJobDetailPath, resolveJobCanton: canton.resolveJobCanton },
  );
  const renderer = jobRenderer.jobsSeoPagesPlugin(root, {
    activeJobIds: [job.id],
    fastLaneRetryHubs: [{ path: '/cerca-lavoro-zurigo/', canton: 'ZH', locale: 'it' }],
    fastLaneVisibleJobIdsByLocale: visible,
    fastLaneDistDir: distDir,
    fastLane: true,
    fastLaneResultFile: receiptFile,
  });
  await (renderer.closeBundle as () => Promise<void>).call(renderer);
  const files: Record<string, string> = { receipt: fs.readFileSync(receiptFile, 'utf8') };
  for (const file of fs.readdirSync(distDir, { recursive: true }) as string[]) {
    const absolute = path.join(distDir, file);
    if (fs.statSync(absolute).isFile()) files[file] = fs.readFileSync(absolute, 'utf8');
  }
  return files;
}

describe('fast publisher isolated renderer dist', () => {
  // The publish state ignores these fields (jobs-fast-publish-state.mjs): if one of
  // them ever reached a fast-lane file, its change would never be published.
  it('renders the same files with and without slug history', async () => {
    previousEnv = Object.fromEntries(controlledEnvNames.map((name) => [name, process.env[name]])) as typeof previousEnv;
    for (const name of controlledEnvNames) delete process.env[name];
    process.env.JOBS_SEO_FALLBACK_WORKERS = '0';
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      const text = 'La posizione richiede esperienza professionale, precisione e capacità organizzative. Il team offre formazione continua, un contratto stabile e condizioni trasparenti. La persona selezionata collaborerà con il gruppo di lavoro e gestirà le attività quotidiane nel rispetto delle procedure aziendali. Lavorerà con i reparti interni, seguirà le procedure di qualità e comunicherà con colleghi e responsabili.';
      const base = {
        id: 'fast-history-parity',
        slug: 'storico-attuale-it',
        slugByLocale: { it: 'storico-attuale-it', en: 'storico-attuale-en', de: 'storico-attuale-de', fr: 'storico-attuale-fr' },
        title: 'Specialista amministrativo',
        titleByLocale: { it: 'Specialista amministrativo', en: 'Administrative specialist', de: 'Verwaltungsspezialist', fr: 'Spécialiste administratif' },
        company: 'Esempio Storico AG',
        companyKey: 'esempio-storico',
        canton: 'ZH',
        category: 'admin',
        location: 'Zürich',
        addressLocality: 'Zürich',
        postalCode: '8001',
        streetAddress: 'Bahnhofstrasse 1',
        description: text,
        descriptionByLocale: { it: text, en: `EN ${text}`, de: `DE ${text}`, fr: `FR ${text}` },
        employmentType: 'FULL_TIME',
        contract: 'full-time',
        url: 'https://example.test/careers/fast-history-parity/',
        postingDateSource: 'reported',
        datePosted: daysAgo(2),
        postedDate: daysAgo(2),
        firstSeenAt: daysAgo(3),
        crawledAt: daysAgo(1),
      };
      const without = await renderFastFiles(base);
      const withHistory = await renderFastFiles({
        ...base,
        previousSlugs: ['storico-vecchio-it'],
        previousSlugsByLocale: { it: ['storico-vecchio-it'], en: ['storico-vecchio-en'], de: ['storico-vecchio-de'] },
        previousSlugCantonByLocale: { en: { 'storico-vecchio-en': 'TI' } },
      });
      const receipt = JSON.parse(without.receipt);
      expect(receipt.pages).toHaveLength(4);
      // Job lists travel in the receipt, so the comparison covers them too.
      expect(receipt.hubUpdates).toContainEqual(
        expect.objectContaining({ path: '/cerca-lavoro-zurigo/', grid: expect.stringContaining('storico-attuale-it') }),
      );
      expect(withHistory).toEqual(without);
      expect(JSON.stringify(withHistory)).not.toContain('storico-vecchio');
      // The comparison does see a field that is rendered.
      const renamed = await renderFastFiles({ ...base, slugByLocale: { ...base.slugByLocale, en: 'storico-nuovo-en' } });
      expect(renamed).not.toEqual(without);
    } finally {
      vi.useRealTimers();
    }
  }, 60_000); // three full renders

  it.each([false, true])('validates a publisher batch without a full slug map (pending German translation: %s)', async (pendingGerman) => {
    previousEnv = Object.fromEntries(controlledEnvNames.map((name) => [name, process.env[name]])) as typeof previousEnv;
    for (const name of controlledEnvNames) delete process.env[name];
    process.env.JOBS_SEO_FALLBACK_WORKERS = '0';

    const job = {
      id: 'fast-publish-runtime-active',
      slug: 'fast-publish-runtime-master',
      slugByLocale: {
        it: 'fast-publish-runtime-master',
        en: 'fast-publish-runtime-en',
        de: 'fast-publish-runtime-de',
        fr: 'fast-publish-runtime-fr',
      },
      previousSlugs: ['fast-publish-runtime-previous'],
      previousSlugsByLocale: { en: ['fast-publish-runtime-previous-en'] },
      title: 'Specialista amministrativo',
      titleByLocale: {
        it: 'Specialista amministrativo',
        en: 'Administrative specialist',
        de: 'Verwaltungsspezialist',
        fr: 'Spécialiste administratif',
      },
      company: 'Fast Publisher Runtime Example AG',
      companyKey: 'fast-publisher-runtime-example',
      canton: 'ZH',
      category: 'admin',
      location: 'Zürich',
      addressLocality: 'Zürich',
      postalCode: '8001',
      streetAddress: 'Bahnhofstrasse 1',
      description: 'La posizione richiede esperienza professionale, precisione e capacità organizzative. Il team offre formazione continua, un contratto stabile e condizioni trasparenti. La persona selezionata collaborerà con il gruppo di lavoro e gestirà le attività quotidiane nel rispetto delle procedure aziendali. Lavorerà con i reparti interni, seguirà le procedure di qualità, contribuirà alla pianificazione dei progetti e comunicherà con colleghi e responsabili. Sono richieste affidabilità, autonomia e disponibilità a imparare. L’azienda mette a disposizione strumenti adeguati, un ambiente collaborativo e colloqui periodici per accompagnare lo sviluppo professionale.',
      descriptionByLocale: {
        it: 'La posizione richiede esperienza professionale, precisione e capacità organizzative. Il team offre formazione continua, un contratto stabile e condizioni trasparenti. La persona selezionata collaborerà con il gruppo di lavoro e gestirà le attività quotidiane nel rispetto delle procedure aziendali. Lavorerà con i reparti interni, seguirà le procedure di qualità, contribuirà alla pianificazione dei progetti e comunicherà con colleghi e responsabili. Sono richieste affidabilità, autonomia e disponibilità a imparare. L’azienda mette a disposizione strumenti adeguati, un ambiente collaborativo e colloqui periodici per accompagnare lo sviluppo professionale.',
        en: 'The role requires professional experience, precision, and strong organizational skills. The team offers continued training, a stable contract, and transparent conditions.',
        de: 'Die Stelle erfordert Berufserfahrung, Genauigkeit und Organisationstalent. Das Team bietet Weiterbildung, einen unbefristeten Vertrag und transparente Bedingungen.',
        fr: 'Le poste demande une expérience professionnelle, de la précision et un bon sens de l’organisation. L’équipe propose une formation continue, un contrat stable et des conditions transparentes.',
      },
      employmentType: 'FULL_TIME',
      contract: 'full-time',
      salaryMin: 70000,
      salaryMax: 90000,
      url: 'https://example.test/careers/fast-publish-runtime-active/',
      postingDateSource: 'reported',
      datePosted: daysAgo(2),
      postedDate: daysAgo(2),
      firstSeenAt: daysAgo(3),
      crawledAt: daysAgo(1),
    };
    if (pendingGerman) {
      const description = 'Für diese Stelle suchen wir eine zuverlässige Person mit Erfahrung in der Verwaltung. Sie bearbeiten Anfragen, pflegen die internen Unterlagen und koordinieren Termine. Dabei arbeiten Sie eng mit den anderen Abteilungen zusammen. Wir bieten eine gründliche Einarbeitung und unterstützen Ihre berufliche Weiterbildung. Sie bringen eine abgeschlossene Ausbildung sowie gute Kenntnisse der üblichen Büroanwendungen mit und arbeiten sorgfältig, selbstständig und gerne im Team.';
      Object.assign(job, {
        needsRetranslation: true,
        sourceLang: 'de',
        firstSeenAt: daysAgo(2),
        title: job.titleByLocale.de,
        description,
        descriptionByLocale: { ...job.descriptionByLocale, it: description, de: description },
      });
    }
    const { root, distDir } = makeRoot(job);
    if (!pendingGerman) {
      const companyJobs = [job, ...[1, 2].map((n) => ({
        ...job,
        id: `${job.id}-peer-${n}`,
        slug: `${job.slug}-peer-${n}`,
        slugByLocale: {},
        title: `Ruolo complementare ${n}`,
        url: `https://example.test/careers/fast-publish-runtime-peer-${n}/`,
      }))];
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(companyJobs));
      fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
    }
    const receiptFile = path.join(root, 'tmp', 'render-receipt.json');
    process.env.JOBS_FAST_DIST_DIR = distDir;
    process.env.JOBS_FAST_RESULT_FILE = receiptFile;

    const { jobRenderer, employerRenderer, signals, inventory, canton } = await loadBuildModules();
    const batchIds = [job.id];
    // large-dataset-read-ok: this test writes one job or three jobs into its temporary root
    const inputJobs = JSON.parse(fs.readFileSync(path.join(root, 'data', 'jobs.json'), 'utf8'));
    const validJobs = inputJobs.map(inventory.normalizeListingIdentity);
    const helpers = {
      buildCanonicalJobDetailPath,
      resolveJobCanton: canton.resolveJobCanton,
    };
    const pathOwners = buildActiveJobPathOwners(
      validJobs,
      ACTIVE_JOB_PAGE_LOCALES,
      helpers.resolveJobCanton,
      localizedActiveJobSlug,
    );
    const expectedPagePlan = buildFastLaneExpectedPagePlan(validJobs, batchIds, helpers, pathOwners);
    const fastLaneVisibleJobIdsByLocale = buildFastLaneHubVisibleJobIdsByLocale(
      validJobs,
      batchIds,
      '',
      helpers,
    );

    await employerRenderer.employerProfilePagesPlugin(root, {
      metadataOnlySlugs: ['fast-publisher-runtime-example-ag'],
    }).closeBundle();

    const mapPath = path.resolve(distDir, 'data', 'jobs-slug-map.json');
    const mapAccesses: string[] = [];
    const existsSync = fs.existsSync.bind(fs);
    const readFileSync = fs.readFileSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((filePath) => {
      if (path.resolve(String(filePath)) === mapPath) {
        mapAccesses.push('existsSync');
        return false;
      }
      return existsSync(filePath);
    });
    vi.spyOn(fs, 'readFileSync').mockImplementation((filePath, options) => {
      if (path.resolve(String(filePath)) === mapPath) {
        mapAccesses.push('readFileSync');
        throw new Error('fast lane attempted to read the full-build Worker slug map');
      }
      return readFileSync(filePath, options as BufferEncoding);
    });

    const retryHubs = [{ path: '/cerca-lavoro-ticino/', canton: 'TI', locale: 'it' }] as const;
    const renderer = jobRenderer.jobsSeoPagesPlugin(root, {
      activeJobIds: batchIds,
      fastLaneRetryHubs: retryHubs,
      fastLaneVisibleJobIdsByLocale,
      fastLaneDistDir: distDir,
      fastLane: true,
      fastLaneResultFile: receiptFile,
    });
    await (renderer.closeBundle as () => Promise<void>).call(renderer);

    expect(mapAccesses).toEqual([]);
    expect(existsSync(mapPath)).toBe(false);
    await expect(signals.jobsSeoPagesFlushed).resolves.toBeUndefined();

    const fullBuildSitemapLocs = signals.getJobSitemapAllowlist();
    expect(fullBuildSitemapLocs).not.toBeNull();
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    await checkJobPageContracts(receipt, expectedPagePlan, fullBuildSitemapLocs);
    const estimatedPages = estimateFastBatchPages(
      [{ id: job.id, job }],
      (id: string) => expectedPagePlan.pagesById.get(id).length,
      (jobs: (typeof job)[]) => jobRenderer.planFastLaneHubUpdates(jobs, retryHubs),
    );
    expect(estimatedPages).toBe(receipt.pages.length + receipt.hubUpdates.length);
    expect(receipt.hubUpdates).toContainEqual(expect.objectContaining(retryHubs[0]));
    if (!pendingGerman) {
      expect(signals.getEmittedJobCategoryHubLocs()).toContain(
        'https://frontaliereticino.ch/cerca-lavoro-zurigo/categoria-amministrazione/',
      );
    }


    if (!pendingGerman) {
      // Feed the rendered dry-run sample through the production publishing order.
      const apex = "https://frontaliereticino.ch";
      const serve = new Map<string, string>();
      const calls: string[] = [];
      const hub = receipt.hubUpdates.find((update: { kind: string; canton: string }) =>
        update.kind === "canton-list" && update.canton === "ZH");
      expect(hub.grid).toContain('class="jc-link"');
      hub.grid = hub.grid.replace('</section>', '<img src="/images/brands/example.png"></section>');
      const stagedHub = `<html><head></head><body>${hub.grid}</body></html>`;
      await assertHubUpdateSelection(hub, stagedHub);
      const full = { ...receipt, hubUpdates: [hub] };
      expect(await validateFirstPartyAssets(full, distDir, async () => new Response(null))).toEqual([]);

      const empty = '<?xml version="1.0"?><urlset></urlset>';
      const index = '<?xml version="1.0"?><sitemapindex>' + receipt.sitemapEntries
        .flatMap((entry: { variants: { cantonSlug: string; locale: string }[] }) => entry.variants)
        .map(({ cantonSlug, locale }: { cantonSlug: string; locale: string }) =>
          `<sitemap><loc>${apex}/sitemap-jobs-${cantonSlug}-${locale}.xml</loc></sitemap>`).join('') + '</sitemapindex>';
      const planSitemaps = (selected: typeof full) => prepareSitemapUpdates(
        selected, path.join(root, 'test-publish'), [], new Map(), {}, fullBuildSitemapLocs,
        new Set(), empty, async (url: string) => url.endsWith('/sitemap-index.xml') ? index : empty,
      );
      const pendingHubs = new Set<string>();
      const savedJobs = new Set<string>();
      const fetchPublished = async (url: string) => {
        const html = serve.get(new URL(url).pathname);
        if (html === undefined) throw new Error(`Fixture not published: ${url}`);
        return html;
      };
      const timedOutPage = { id: 'pending-second-offer', path: '/waiting/offer/', locale: 'it' };
      const scopeForRoute = (route: string) => ({
        section: route.startsWith('/waiting/') ? 'waiting' : 'zurigo', locale: 'it',
      });
      const oldPosting = '<head></head><body>older deployment</body>';
      const simulate = (failHub: boolean, retry = false, loseLease = false, corrupt = false) => {
        const hubUpdates = loseLease ? [hub, { ...hub, path: '/second-hub/' }] : [hub];
        const plan = { ...full, pages: retry ? [] : [...full.pages, timedOutPage], hubUpdates };
        const staged = new Map<string, ReturnType<typeof stampFastShardPages>[number]>();
        const withCdn = stagedHub.replace('src="/images/brands/', 'src="https://cdn.frontaliereticino.ch/images/brands/');
        const hubHtml = failHub ? withCdn.replaceAll('class="jc-link"', 'class="other"') : withCdn;
        let now = 0;
        let oldOriginResponses = 0;
        let oldPublicResponses = 0;
        let selected = plan;
        let stateRecords: ReturnType<typeof buildFastPublishStateRecords> = [];
        const verified = (url: string) => fetchFastPageGeneration(url, staged.get(new URL(url).pathname)!.marker, {
          assertHealthy: () => {},
          wait: async () => {},
          fetchText: async (url: string) => {
            if (oldPublicResponses++ === 0) return oldPosting;
            return fetchPublished(url);
          },
        });
        return publishPreparedFastBatch({
          assertWriterHealthy: () => {
            if (loseLease && calls.includes('verify-hub')) throw new Error('writer lease lost');
          },
          queueHubs: async () => { calls.push('queue'); pendingHubs.add(hub.path); },
          writeShards: async () => {
            calls.push('shards');
            const pages = [{ route: hub.path, html: hubHtml }];
            if (!retry) for (const page of receipt.pages) {
              const html = fs.readFileSync(path.join(distDir, page.path.slice(1), 'index.html'), 'utf8');
              pages.push({ route: page.path, html });
            }
            const stamped = stampFastShardPages(pages);
            const alreadyStamped = pages.map(({ route }, index) => ({ route, html: stamped[index].html }));
            expect(stampFastShardPages(alreadyStamped)).toEqual(stamped);
            if (pages.length > 1) {
              const changed = [...pages.slice(0, -1), { ...pages.at(-1)!, html: pages.at(-1)!.html + ' ' }];
              expect(stampFastShardPages(changed)[0].marker).not.toBe(stamped[0].marker);
            }
            pages.forEach(({ route }, index) => {
              const page = stamped[index];
              staged.set(route, corrupt ? { ...page, html: page.html.replaceAll('JobPosting', 'BrokenPosting') } : page);
            });
            const origin = fastShardOriginUrl('zurigo', 'it', hub.path, 'zurigo-hash-v1');
            return [
              { key: 'zurigo:it', pushedAt: 0, sentinels: [{ url: origin, marker: staged.get(hub.path)!.marker }] },
              ...(retry ? [] : [{ key: 'waiting:it', pushedAt: 0, sentinels: [{ url: new URL(timedOutPage.path, origin).href, marker: 'never-ready' }] }]),
            ];
          },
          purgeShards: (pushes) => propagateFastShards(pushes, {
            assertHealthy: () => {},
            now: () => now,
            wait: async (ms: number) => { now += ms; if (ms === 30_000) calls.push('settled'); },
            timeoutMs: 100,
            pollMs: 10,
            probe: (url: string, marker: string, timeout: number) => probeFastPagesOrigin(url, marker, timeout, async (target: URL) => {
              expect(target.searchParams.get('_jobs_fast')).toBeTruthy();
              const page = staged.get(target.pathname);
              const old = !page || oldOriginResponses++ < 2;
              const cached = page && oldOriginResponses === 3;
              return new Response(old ? oldPosting : page!.html, {
                headers: { 'x-cache': cached ? 'HIT' : 'MISS', age: cached ? '7' : '0' },
              });
            }),
            purge: async ({ key }: { key: string }) => {
              expect(oldOriginResponses).toBe(4);
              expect(key).toBe('zurigo:it');
              calls.push('purge');
              for (const [route, { html }] of staged) serve.set(route, html);
            },
          }),
          verifyDetails: async (readyScopes: Set<string>) => {
            calls.push('verify-details');
            const timedOut = new Set(readyScopes.has('waiting:it') ? [] : ['waiting:it']);
            const ready = await readPropagatedFastBatch(plan, timedOut, scopeForRoute, verified);
            selected = ready.receipt;
            if (!retry) {
              expect(ready.deferredIds).toEqual(new Set([timedOutPage.id]));
              const candidates = [job.id, timedOutPage.id].map((id) => ({ id, hash: id }));
              const discovered = new Set(candidates.map(({ id }) => id));
              stateRecords = buildFastPublishStateRecords(candidates, discovered, selected, ready.deferredIds);
            }
            return {
              ...await verifyPublishedDetails(selected, distDir, (url: string) => ready.liveHtml.get(url)),
              hubUpdates: selected.hubUpdates,
            };
          },
          writeSitemaps: async () => {
            calls.push('sitemaps');
            if (retry) return;
            const sitemapPayload = await planSitemaps(selected);
            expect(sitemapPayload.updates.size).toBeGreaterThan(0);
            for (const [pathname, xml] of sitemapPayload.updates) serve.set(pathname, xml);
            await verifyPublishedSitemaps(sitemapPayload, fetchPublished);
          },
          saveJobs: async () => {
            calls.push('state');
            for (const record of stateRecords) savedJobs.add(record.id);
          },
          verifyHub: async (update: typeof hub) => {
            calls.push('verify-hub');
            await assertHubUpdateSelection(update, await fetchPublished(apex + update.path));
          },
          acknowledgeHubs: async (paths: string[]) => {
            calls.push('ack'); for (const route of paths) pendingHubs.delete(route);
          },
        });
      };
      const first = await simulate(true);
      expect(first.verifiedHubs).toEqual([]);
      expect(savedJobs).toEqual(new Set([job.id]));
      expect(pendingHubs).toEqual(new Set([hub.path]));
      expect(calls).toEqual(['queue', 'shards', 'purge', 'settled', 'verify-details', 'sitemaps', 'state', 'verify-hub']);

      const retried = await simulate(false, true);
      expect(retried.verifiedHubs).toEqual([hub.path]);
      expect(pendingHubs.size).toBe(0);

      calls.length = 0;
      await expect(simulate(false, true, true)).rejects.toThrow('writer lease lost');
      expect(calls.filter(call => call === 'verify-hub')).toHaveLength(1);
      expect(calls).not.toContain('ack');
      expect(pendingHubs).toEqual(new Set([hub.path]));

      calls.length = 0;
      await expect(simulate(false, false, false, true)).rejects.toThrow('live JobPosting contract failed');
      expect(calls).not.toContain('sitemaps');
      expect(calls).not.toContain('state');
    }

    if (!pendingGerman) {
      const italianPage = receipt.pages.find((page: { locale: string }) => page.locale === 'it');
      const html = fs.readFileSync(path.join(distDir, italianPage.path.slice(1), 'index.html'), 'utf8');
      expect(html).toContain('href="/aziende/fast-publisher-runtime-example-ag/"');
      expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);
    }

    if (pendingGerman) {
      const indexRobotsMeta = /(<meta name=(?:"robots"|robots) content=")index\b/;
      const italianPage = receipt.pages.find((page: { locale: string }) => page.locale === 'it');
      const germanPage = receipt.pages.find((page: { locale: string }) => page.locale === 'de');
      const italianHtml = fs.readFileSync(path.join(distDir, italianPage.path.slice(1), 'index.html'), 'utf8');
      expect(italianHtml).toMatch(indexRobotsMeta);
      expect(fullBuildSitemapLocs?.has(`https://frontaliereticino.ch${italianPage.path}`)).toBe(false);
      expect(receipt.sitemapEntries).toMatchObject([{
        loc: `https://frontaliereticino.ch${germanPage.path}`,
        variants: [{ locale: 'de', loc: `https://frontaliereticino.ch${germanPage.path}`, alternates: [], changefreq: 'daily' }],
      }]);
      const germanLoc = `https://frontaliereticino.ch${germanPage.path}`;
      expect(receipt.pendingNewJobLocs).toEqual([germanLoc]);
      expect(receipt.sitemapEntries[0].newJobBlocks).toEqual([{
        loc: germanLoc,
        block: expect.stringContaining(`<loc>${germanLoc}</loc>`),
      }]);

      const germanVariant = receipt.sitemapEntries[0].variants.find(
        (variant: { locale: string }) => variant.locale === 'de',
      );
      const emptyJobsXml = '<?xml version="1.0"?><urlset></urlset>';
      const deShard = `/sitemap-jobs-${germanVariant.cantonSlug}-de.xml`;
      const sitemapIndex = `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://frontaliereticino.ch/sitemap-jobs.xml</loc></sitemap><sitemap><loc>https://frontaliereticino.ch${deShard}</loc></sitemap></sitemapindex>`;
      const preparedSitemaps = await prepareSitemapUpdates(
        receipt,
        path.join(root, 'test-publish-de-primary'),
        [],
        new Map(),
        {},
        fullBuildSitemapLocs,
        new Set(),
        emptyJobsXml,
        async (url: string) => url.endsWith('/sitemap-index.xml') ? sitemapIndex : emptyJobsXml,
      );
      expect(preparedSitemaps.updates.has('/sitemap-jobs.xml')).toBe(false);
      expect(preparedSitemaps.updates.get(deShard)).toContain(`<loc>${germanLoc}</loc>`);

      await expect(checkJobPageContracts(
        { ...receipt, pages: structuredClone(receipt.pages), sitemapEntries: [] },
        expectedPagePlan,
        fullBuildSitemapLocs,
      )).rejects.toThrow(`sitemap-eligible offer page is missing from the jobs sitemap receipt: ${germanPage.path}`);

      const receiptWithoutPrimaryLoc = {
        ...receipt,
        sitemapEntries: receipt.sitemapEntries.map((entry: Record<string, unknown>) => {
          const { loc: _loc, ...withoutLoc } = entry;
          return withoutLoc;
        }),
      };
      await expect(checkJobPageContracts(
        receiptWithoutPrimaryLoc,
        expectedPagePlan,
        fullBuildSitemapLocs,
      )).rejects.toThrow('[jobs-fast] sitemap receipt contains an invalid canonical URL');

      await expect(checkJobPageContracts(
        {
          ...receipt,
          sitemapEntries: receipt.sitemapEntries.map((entry: Record<string, unknown>) => ({ ...entry, loc: ' ' })),
        },
        expectedPagePlan,
        fullBuildSitemapLocs,
      )).rejects.toThrow('[jobs-fast] sitemap receipt contains an invalid canonical URL');

      const italianLoc = `https://frontaliereticino.ch${italianPage.path}`;
      const receiptWithUnallowlistedItalianRoute = {
        ...receipt,
        sitemapEntries: [{
          loc: italianLoc,
          variants: [{ locale: 'de', loc: germanLoc }],
        }],
      };
      await expect(checkJobPageContracts(
        receiptWithUnallowlistedItalianRoute,
        expectedPagePlan,
        fullBuildSitemapLocs,
      )).rejects.toThrow(`sitemap receipt route is outside the full-build locale allowlist: ${italianLoc}`);

      const germanFile = path.join(distDir, germanPage.path.slice(1), 'index.html');
      const germanHtml = fs.readFileSync(germanFile, 'utf8');
      expect(germanHtml).toMatch(indexRobotsMeta);
      fs.writeFileSync(germanFile, germanHtml.replace(indexRobotsMeta, '$1noindex'));
      await expect(checkJobPageContracts(receipt, expectedPagePlan, fullBuildSitemapLocs))
        .rejects.toThrow('noindex offer page is present in the jobs sitemap receipt');
    }
    expect(receipt.schema).toBe('jobs-fast-render/v1');
    expect(receipt.requestedIds).toEqual(batchIds);
    expect(receipt.pages.length).toBeGreaterThan(0);
    expect(receipt.pages.length).toBe(expectedPagePlan.pagesById.get(job.id)?.length);

    for (const locale of ['en', 'de', 'fr'] as const) {
      const legacyLocaleRoute = buildCanonicalJobDetailPath(locale, job, job.slug, 'ZH');
      expect(fs.existsSync(path.join(distDir, legacyLocaleRoute.slice(1), 'index.html'))).toBe(false);
    }
    const legacyTiRoute = buildCanonicalJobDetailPath('it', job, job.slug, 'TI');
    expect(fs.existsSync(path.join(distDir, legacyTiRoute.slice(1), 'index.html'))).toBe(false);
    const previousSlugRoute = buildCanonicalJobDetailPath('it', job, job.previousSlugs[0], 'ZH');
    expect(fs.existsSync(path.join(distDir, previousSlugRoute.slice(1), 'index.html'))).toBe(false);
    const previousLocaleSlugRoute = buildCanonicalJobDetailPath('en', job, job.previousSlugsByLocale.en[0], 'ZH');
    expect(fs.existsSync(path.join(distDir, previousLocaleSlugRoute.slice(1), 'index.html'))).toBe(false);
  });

  it('keeps the non-fast full-build Worker-map loader valid and fail-closed', async () => {
    previousEnv = Object.fromEntries(controlledEnvNames.map((name) => [name, process.env[name]])) as typeof previousEnv;
    for (const name of controlledEnvNames) delete process.env[name];
    const { root, distDir } = makeRoot({});
    const { jobRenderer } = await loadBuildModules();
    const mapPath = path.join(distDir, 'data', 'jobs-slug-map.json');

    expect(() => jobRenderer.readFinalWorkerSlugMap(distDir)).toThrow(
      '[job-alias-redirect-gate] final Worker slug map is missing before bridge classification',
    );
    fs.mkdirSync(path.dirname(mapPath), { recursive: true });
    fs.writeFileSync(mapPath, '{invalid');
    expect(() => jobRenderer.readFinalWorkerSlugMap(distDir)).toThrow(
      '[job-alias-redirect-gate] final Worker slug map is not valid JSON',
    );
    fs.writeFileSync(mapPath, '{}');
    expect(() => jobRenderer.readFinalWorkerSlugMap(distDir)).toThrow(
      '[job-alias-redirect-gate] final Worker slug map is not an array',
    );
    fs.writeFileSync(mapPath, '[]');
    expect(jobRenderer.readFinalWorkerSlugMap(distDir)).toEqual([]);
  });

  it.each([false, true])('rebuilds the allowlist without detail pages (hub retry: %s)', async (retryHub) => {
    previousEnv = Object.fromEntries(controlledEnvNames.map((name) => [name, process.env[name]])) as typeof previousEnv;
    for (const name of controlledEnvNames) delete process.env[name];
    process.env.JOBS_SEO_FALLBACK_WORKERS = '0';

    const job = {
      id: 'fast-publish-sitemap-maintenance',
      slug: 'fast-publish-sitemap-maintenance',
      title: 'Specialista amministrativo',
      company: 'Sitemap Maintenance Example AG',
      companyKey: 'sitemap-maintenance-example',
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      postalCode: '8001',
      streetAddress: 'Bahnhofstrasse 1',
      description: 'La posizione richiede esperienza professionale, precisione e capacità organizzative. Il team offre formazione continua, un contratto stabile e condizioni trasparenti. La persona selezionata collaborerà con il gruppo di lavoro e gestirà le attività quotidiane nel rispetto delle procedure aziendali. Lavorerà con i reparti interni, seguirà le procedure di qualità, contribuirà alla pianificazione dei progetti e comunicherà con colleghi e responsabili. Sono richieste affidabilità, autonomia e disponibilità a imparare. L’azienda mette a disposizione strumenti adeguati, un ambiente collaborativo e colloqui periodici per accompagnare lo sviluppo professionale.',
      employmentType: 'FULL_TIME',
      contract: 'full-time',
      salaryMin: 70000,
      salaryMax: 90000,
      url: 'https://example.test/careers/fast-publish-sitemap-maintenance/',
      datePosted: daysAgo(2),
      postedDate: daysAgo(2),
      firstSeenAt: daysAgo(3),
      crawledAt: daysAgo(1),
    };
    const { root, distDir } = makeRoot(job);
    const receiptFile = path.join(root, 'tmp', 'render-receipt.json');
    process.env.JOBS_FAST_DIST_DIR = distDir;
    process.env.JOBS_FAST_RESULT_FILE = receiptFile;

    const { jobRenderer, signals } = await loadBuildModules();
    signals.resolveEmployerProfilesFlushed([]);
    const wantedHub = { path: '/cerca-lavoro-zurigo/', canton: 'ZH', locale: 'it' } as const;
    const renderer = jobRenderer.jobsSeoPagesPlugin(root, {
      activeJobIds: [],
      fastLaneVisibleJobIdsByLocale: { it: [], en: [], de: [], fr: [] },
      fastLaneDistDir: distDir,
      fastLane: true,
      fastLaneSitemapOnly: !retryHub,
      fastLaneRetryHubs: retryHub ? [wantedHub] : [],
      fastLaneResultFile: receiptFile,
    });
    await (renderer.closeBundle as () => Promise<void>).call(renderer);

    await expect(signals.jobsSeoPagesFlushed).resolves.toBeUndefined();
    const fullBuildSitemapLocs = signals.getJobSitemapAllowlist();
    expect(fullBuildSitemapLocs).not.toBeNull();
    const fullBuildLocs = fullBuildSitemapLocs ?? new Set<string>();
    const expectedCanonicalLocs = ACTIVE_JOB_PAGE_LOCALES.map((locale) =>
      `https://frontaliereticino.ch${buildCanonicalJobDetailPath(
        locale,
        job,
        localizedActiveJobSlug(job, locale),
        'ZH',
      )}`,
    );
    expect([...fullBuildLocs]).toEqual(expect.arrayContaining(expectedCanonicalLocs));
    expect(previousJobSitemapEntriesToRemove(
      expectedCanonicalLocs.map((loc) => new URL(loc).pathname),
      new Set(),
      fullBuildLocs,
    )).toEqual([]);
    expect(JSON.parse(fs.readFileSync(receiptFile, 'utf8'))).toEqual({
      schema: 'jobs-fast-render/v1',
      requestedIds: [],
      pages: [],
      sitemapEntries: [],
      pendingNewJobLocs: [],
      hubUpdates: retryHub ? [expect.objectContaining(wantedHub)] : [],
    });
  });

});
