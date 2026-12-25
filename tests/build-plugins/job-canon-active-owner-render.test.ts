import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, expect, vi } from 'vitest';
import { captureJobCanonActiveOwners, jobCanonOwnerHandoff } from '../../build-plugins/shared/jobCanonActiveOwners';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';
import { makeKey, saveWinners } from '../../services/previousSlugWinners';
import { jobCanonV2ShardKey } from '../../services/jobSlugShards';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'BE', 'SG'] };
});

const description = 'Unsere Verwaltung sucht eine erfahrene Fachperson für das Dossiermanagement. Das Team arbeitet eng mit der Personalabteilung zusammen und begleitet die Mitarbeitenden im gesamten Bewerbungsprozess. Die Aufgaben umfassen die Planung, die Bearbeitung von Anfragen, die administrative Unterstützung und die Zusammenarbeit mit verschiedenen internen Stellen.';
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const route = (slug: string) => buildCanonicalJobDetailPath('de', 'BE', slug);
const preparedJob = (id: string, slug: string, url: string, title: string) => ({
  id, slug, url, title,
  titleByLocale: { it: title, de: title, en: title, fr: title },
  slugByLocale: { de: slug, it: 'it-' + slug, en: 'en-' + slug, fr: 'fr-' + slug },
  company: 'Owner Admission Example AG',
  companyKey: 'owner-admission-example',
  location: 'Bern',
  canton: 'BE',
  addressLocality: 'Bern',
  postalCode: '3011',
  streetAddress: 'Marktgasse 1',
  streetAddressSource: 'listing-source',
  description, descriptionByLocale: { it: description, de: description, en: description, fr: description },
  datePosted: daysAgo(2), crawledAt: daysAgo(1), postingDateSource: 'reported',
  employmentType: 'FULL_TIME',
  salaryMin: 70000, salaryMax: 90000,
});

it('writes the admitted exact bridge and the exact restored archive in the stock SSG callback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-owner-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const old = 'protected-be-previous';
  const owner = {
    ...preparedJob('z-owner', 'owner-master', 'https://ats.example/job/1420504833/', 'Verwaltungsleitung Original'),
    slugByLocale: { it: 'owner-master', en: 'owner-master', de: 'owner-canonical', fr: 'owner-master' },
  };
  const rival = {
    ...preparedJob('a-rival', 'rival-canonical', 'https://ats.example/job/1382572533/', 'Buchhaltungsleitung Konkurrent'),
    previousSlugsByLocale: { de: [old] },
  };
  const archived = {
    ...preparedJob('z-archive', 'protected-archive-bern', 'https://ats.example/job/1482572533/', 'Leitung Originalarchiv'),
    datePosted: daysAgo(18), crawledAt: daysAgo(6), expiredAt: daysAgo(2),
  };
  const archiveRival = {
    ...preparedJob('a-archive-rival', 'archive-rival-canonical', archived.url, 'Leitung Fremdarchiv'),
    previousSlugsByLocale: { de: [archived.slug] },
  };
  const source = 'a'.repeat(40);
  const generation = '123456789';
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    const jobs = [{ ...owner, previousSlugsByLocale: { de: [old] } }, rival, archiveRival];
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(jobs));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([archived]));
    writeAllKnownJobSlugs({ [archived.slug]: { de: route(archived.slug) } }, root);
    saveWinners(path.join(data, 'previous-slug-winners.json'), {
      [makeKey('BE', 'de', old)]: {
        canton: 'BE', winnerJobIdentifier: rival.id, winnerCanonical: rival.slug,
        candidatesCount: 2, score: 1, decidedAt: daysAgo(1), lastSeenAt: daysAgo(1),
      },
    });
    const raw = path.join(root, 'source-fixture.json');
    fs.writeFileSync(raw, JSON.stringify([
      { ...owner, slugByLocale: { de: old } },
      { ...rival, canton: 'SG', slugByLocale: { de: old } },
      { ...archived, expiredAt: undefined },
    ]));
    const snapshot = captureJobCanonActiveOwners([raw], source, generation, 'b'.repeat(40));
    fs.writeFileSync(path.join(root, jobCanonOwnerHandoff), snapshot);
    vi.stubEnv('BUILD_LOCALE', 'de');
    vi.stubEnv('GITHUB_SHA', source);
    vi.stubEnv('DEPLOY_BUILD_ID', generation);
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_REQUIRED', '1');
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_SHA256', createHash('sha256').update(snapshot).digest('hex'));
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const read = (slug: string): string => fs.readFileSync(path.join(dist, route(slug), 'index.html'), 'utf8');
    const previousHtml = read(old);
    expect(previousHtml).toContain(`href="https://frontaliereticino.ch${route(owner.slugByLocale.de)}"`);
    expect(previousHtml).not.toContain(rival.title);
    const masterBridgeHtml = read(owner.slug);
    expect(masterBridgeHtml).toContain(owner.title);
    expect(masterBridgeHtml).toMatch(/<meta\s+name=["']?robots["']?\s+content=["']?noindex,follow["']?/i);
    expect(masterBridgeHtml).toContain(`window.__BRIDGE_TARGET_SLUG__="${owner.slugByLocale.de}"`);
    // The ad page shows the trail its JSON-LD declares: home, canton, city, ad.
    const ownerHtml = read(owner.slugByLocale.de);
    // The page is minified: quotes around simple attribute values are optional.
    const trail = /<nav [^>]*aria-label=["']?breadcrumb["']?[^>]*>([\s\S]*?)<\/nav>/.exec(ownerHtml)?.[1] ?? '';
    expect([...trail.matchAll(/href=["']?([^"'\s>]+)/g)].map((match) => match[1])).toEqual(['/de/', '/de/jobs-in-bern/', '/de/jobs-in-bern/bern/']);
    expect(trail).toMatch(/<span aria-current=["']?page["']?>/);
    expect(trail).toContain(`>${owner.title}</span>`);
    expect(ownerHtml).toContain('"item":"https://frontaliereticino.ch/de/jobs-in-bern/bern/"');
    const archiveHtml = read(archived.slug);
    expect(archiveHtml).toContain(`href="https://frontaliereticino.ch${route(archived.slug)}"`);
    expect(archiveHtml).toContain(archived.title);
    expect(archiveHtml).not.toContain(archiveRival.title);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

it('leaves unwritten exactly the master-slug addresses that the job-canon map redirects', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-master-redirect-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  // Neither URL names a single posting, so no physical copy is written at the
  // master slug. The second master slug names a trade its record no longer has.
  const careers = (id: string, master: string, current: string) => ({
    ...preparedJob(id, master, `https://careers.example/open-positions/${id}.pdf`, 'Sachbearbeiter Dossiers'),
    titleByLocale: { it: 'Impiegato dossier', de: 'Sachbearbeiter Dossiers' },
    slugByLocale: { it: master, de: current, en: 'en-' + current, fr: 'fr-' + current },
  });
  const redirected = careers('careers-dossier', 'impiegato-dossier-bern', 'sachbearbeiter-dossiers-bern');
  const kept = careers('careers-other', 'contabile-bern', 'sachbearbeiter-archiv-bern');
  const source = 'a'.repeat(40);
  const generation = '123456789';
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([redirected, kept]));
    // The registry still names the Ticino section: the self-heal writes a page
    // there unless the address is redirected. A registry path in the job's own
    // canton is already left to the Worker.
    const registered = (slug: string) => buildCanonicalJobDetailPath('de', 'TI', slug);
    writeAllKnownJobSlugs({
      [redirected.slug]: { de: registered(redirected.slug) },
      [kept.slug]: { de: registered(kept.slug) },
    }, root);
    const raw = path.join(root, 'source-fixture.json');
    fs.writeFileSync(raw, JSON.stringify([redirected, kept]));
    const snapshot = captureJobCanonActiveOwners([raw], source, generation, 'b'.repeat(40));
    fs.writeFileSync(path.join(root, jobCanonOwnerHandoff), snapshot);
    vi.stubEnv('BUILD_LOCALE', '');
    vi.stubEnv('GITHUB_SHA', source);
    vi.stubEnv('DEPLOY_BUILD_ID', generation);
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_REQUIRED', '1');
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_SHA256', createHash('sha256').update(snapshot).digest('hex'));
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    const { jobCanonRedirectMapPlugin } = await import('../../build-plugins/jobCanonRedirectMapPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    await (jobCanonRedirectMapPlugin(root).closeBundle as () => Promise<void>)();
    log.mockRestore();
    const written = (slug: string): boolean => fs.existsSync(path.join(dist, registered(slug), 'index.html'));
    const published = (slug: string): string | undefined => {
      const shard = path.join(dist, 'job-canon/v2', jobCanonV2ShardKey(slug) + '.json');
      return fs.existsSync(shard) ? JSON.parse(fs.readFileSync(shard, 'utf8'))[slug]?.alias?.de : undefined;
    };
    expect([written(redirected.slug), published(redirected.slug)]).toEqual([false, route(redirected.slugByLocale.de)]);
    expect([written(kept.slug), published(kept.slug)]).toEqual([true, undefined]);
    expect(logs.filter((line) => line.includes('master-slug redirects:'))).toEqual([
      expect.stringMatching(/planned=3 self-heal stubs skipped=1 planMs=\d+ claimsMs=\d+ candidates=\d+ /),
    ]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

it('leaves no address without a page or a redirect when each locale builds on its own leg', async () => {
  const careers = (id: string, master: string, current: string) => ({
    ...preparedJob(id, master, `https://careers.example/open-positions/${id}.pdf`, 'Sachbearbeiter Dossiers'),
    titleByLocale: { it: 'Impiegato dossier', de: 'Sachbearbeiter Dossiers' },
    slugByLocale: { it: master, de: current, en: 'en-' + current, fr: 'fr-' + current },
  });
  // Redirected; kept because the old slug names another trade; kept because a
  // second posting used the same address before.
  const redirected = careers('careers-dossier', 'impiegato-dossier-bern', 'sachbearbeiter-dossiers-bern');
  const kept = careers('careers-other', 'contabile-bern', 'sachbearbeiter-archiv-bern');
  const shared = careers('careers-shared', 'impiegato-dossier-thun', 'sachbearbeiter-dossiers-thun');
  const rival = {
    ...careers('careers-rival', 'impiegato-archivio-thun', 'sachbearbeiter-register-thun'),
    previousSlugsByLocale: { en: [shared.slug], de: [shared.slug], fr: [shared.slug] },
  };
  // Not planned: a closed posting of another advertisement used the old address.
  const taken = careers('careers-taken', 'impiegato-dossier-biel', 'sachbearbeiter-dossiers-biel');
  const closed = {
    ...preparedJob('careers-closed', taken.slug, 'https://careers.example/open-positions/closed.pdf', 'Buchhalter'),
    expiredAt: '2026-12-01T00:00:00.000Z',
  };
  const jobs = [redirected, kept, shared, rival, taken];
  const masters = [redirected.slug, kept.slug, shared.slug, taken.slug];
  const registered = (locale: 'it' | 'en' | 'de' | 'fr', slug: string) => buildCanonicalJobDetailPath(locale, 'TI', slug);
  const source = 'a'.repeat(40);
  const generation = '123456789';
  const roots: string[] = [];
  const written: Record<string, boolean> = {};
  const plans: string[] = [];
  let aliases: Record<string, Partial<Record<string, string>>> = {};
  try {
    for (const leg of ['en', 'de', 'fr', 'it'] as const) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `job-master-leg-${leg}-`));
      roots.push(root);
      const data = path.join(root, 'data');
      const dist = path.join(root, 'dist');
      fs.mkdirSync(data);
      fs.mkdirSync(dist);
      fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
      fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
      fs.writeFileSync(path.join(dist, 'index.html'),
        '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
      fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(jobs));
      fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([closed]));
      writeAllKnownJobSlugs(Object.fromEntries(masters.map((slug) => [slug, {
        it: registered('it', slug), en: registered('en', slug), de: registered('de', slug), fr: registered('fr', slug),
      }])), root);
      const raw = path.join(root, 'source-fixture.json');
      fs.writeFileSync(raw, JSON.stringify(jobs));
      const snapshot = captureJobCanonActiveOwners([raw], source, generation, 'b'.repeat(40));
      fs.writeFileSync(path.join(root, jobCanonOwnerHandoff), snapshot);
      vi.stubEnv('BUILD_LOCALE', leg);
      vi.stubEnv('GITHUB_SHA', source);
      vi.stubEnv('DEPLOY_BUILD_ID', generation);
      vi.stubEnv('JOB_CANON_ACTIVE_OWNER_REQUIRED', '1');
      vi.stubEnv('JOB_CANON_ACTIVE_OWNER_SHA256', createHash('sha256').update(snapshot).digest('hex'));
      // Each leg is its own process in the deploy.
      vi.resetModules();
      const log = vi.spyOn(console, 'log').mockImplementation((...args) => {
        const line = args.join(' ');
        if (line.includes('master-slug redirects:')) plans.push(`${/planned=\d+/.exec(line)![0]} ${/archived=\d+/.exec(line)![0]}`);
      });
      const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
      const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
      const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
      const { jobCanonRedirectMapPlugin } = await import('../../build-plugins/jobCanonRedirectMapPlugin');
      await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
      (localeJobsSplitPlugin(root).closeBundle as () => void)();
      await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
      await (jobCanonRedirectMapPlugin(root).closeBundle as () => Promise<void>)();
      log.mockRestore();
      for (const slug of masters) {
        written[`${leg} ${slug}`] = fs.existsSync(path.join(dist, registered(leg, slug), 'index.html'));
        const shard = path.join(dist, 'job-canon/v2', jobCanonV2ShardKey(slug) + '.json');
        // Only the `it` leg owns the Worker map.
        expect(fs.existsSync(path.join(dist, 'job-canon'))).toBe(leg === 'it');
        if (leg === 'it' && fs.existsSync(shard)) aliases[slug] = JSON.parse(fs.readFileSync(shard, 'utf8'))[slug]?.alias ?? {};
      }
    }
    // The four legs plan the same list from the same snapshot.
    expect(plans).toEqual(Array(4).fill('planned=3 archived=3'));
    for (const locale of ['en', 'de', 'fr'] as const) {
      for (const slug of masters) {
        expect(written[`${locale} ${slug}`] || Boolean(aliases[slug]?.[locale]), `${locale} ${slug}`).toBe(true);
      }
      expect(written[`${locale} ${redirected.slug}`], locale).toBe(false);
      expect(aliases[redirected.slug]?.[locale]).toBe(buildCanonicalJobDetailPath(locale, 'BE', redirected.slugByLocale[locale]));
      expect([written[`${locale} ${kept.slug}`], written[`${locale} ${shared.slug}`]], locale).toEqual([true, true]);
      // A written page may also have a redirect, used only on a miss: it must
      // lead to the same posting, never to another claimant of the name.
      for (const job of [kept, shared]) {
        const own = buildCanonicalJobDetailPath(locale, 'BE', job.slugByLocale[locale]).replace(/\/$/, '');
        expect((aliases[job.slug]?.[locale] ?? own).replace(/\/$/, ''), `${locale} ${job.slug}`).toBe(own);
      }
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
}, 600_000);

it('emits an archived translation repair when the registry points the clean slug to another canton', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-offensive-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const old = 'pedophile-exemple-12345';
  const clean = 'logopadin-exemple-bern-12345';
  const from = buildCanonicalJobDetailPath('fr', 'VS', old);
  const target = buildCanonicalJobDetailPath('fr', 'BE', clean);
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    const active = preparedJob('fixture-active', 'fixture-active-bern', 'https://example.invalid/jobs/33333', 'Büroleitung');
    const archived = {
      ...preparedJob('fixture-archive', clean, 'https://example.invalid/jobs/12345', 'Logopädin'),
      id: undefined,
      url: undefined,
      sourceIdentity: 'url:https://example.invalid/jobs/12345',
      sourceLang: 'de',
      titleByLocale: { de: 'Logopädin', fr: 'Pédophile' },
      slugByLocale: { de: clean, fr: old },
      expiredAt: daysAgo(2),
    };
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([active]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    const slice = path.join(slices, 'example.json');
    const { repairOffensiveJobsInPlace } = await import('../../scripts/lib/dedicated-crawler-common.mjs');
    expect(repairOffensiveJobsInPlace([archived], { preferSourceSlug: true }).slugs).toBe(1);
    fs.writeFileSync(slice, JSON.stringify([archived]));
    writeAllKnownJobSlugs({
      [old]: { fr: from },
      [clean]: { fr: buildCanonicalJobDetailPath('fr', 'VS', clean) },
    }, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'fr');
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    const { getExpiredOffensiveAliases } = await import('../../build-plugins/shared/buildSignals');
    const { expiredRouteLedgerKey } = await import('../../build-plugins/shared/expiredArchiveRoute');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    expect(getExpiredOffensiveAliases()?.get(expiredRouteLedgerKey('fr', old))).toBe(target);
    expect(fs.existsSync(path.join(dist, from, 'index.html'))).toBe(false);
    const html = fs.readFileSync(path.join(dist, target, 'index.html'), 'utf8');
    expect(html.match(/<h1[^>]*>[^<]+/i)?.[0]).toContain('Logopädin');
    expect(html.match(/<title>[^<]+/i)?.[0]).not.toMatch(/p[eé]dophil/i);
    expect(html).not.toContain(old);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

it.each([
  // The sweep breaks recency ties by slug: `en-…` comes before its French destination, `fr-…` after its English one.
  { shard: 'fr', source: 'en-recycling-bern', destination: 'fr-recycling-bern', order: 'source first' },
  { shard: 'en', source: 'fr-recycling-bern', destination: 'en-recycling-bern', order: 'destination first' },
] as const)('sends a slug of another language to the localized archive page instead of a stub in the wrong canton ($shard, $order)', async ({ shard, source, destination }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-cross-locale-alias-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  // The registry gave every slug one section per language: right for English, Ticino for the others.
  const registered = (english: string) => ({
    en: buildCanonicalJobDetailPath('en', 'BE', english),
    fr: buildCanonicalJobDetailPath('fr', 'TI', english),
  });
  const archivedRow = (id: string, role: string, canton: string) => ({
    ...preparedJob(id, `de-${role}-bern`, `https://example.invalid/jobs/${id}`, `Rolle ${role}`),
    slug: `it-${role}-bern`,
    slugByLocale: { it: `it-${role}-bern`, en: `en-${role}-bern`, de: `de-${role}-bern`, fr: `fr-${role}-bern` },
    canton,
    expiredAt: daysAgo(2),
  });
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([
      preparedJob('fixture-active', 'fixture-active-bern', 'https://example.invalid/jobs/44444', 'Büroleitung'),
    ]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify([
      archivedRow('fixture-recycling', 'recycling', 'BE'),
      // The recorded canton contradicts the recorded town: nothing proves a destination.
      archivedRow('fixture-contradictory', 'contradictory', 'SG'),
    ]));
    writeAllKnownJobSlugs({
      'en-recycling-bern': registered('en-recycling-bern'),
      // Both a destination (French) and a source (English): no slug order puts every source last.
      'fr-recycling-bern': {
        fr: buildCanonicalJobDetailPath('fr', 'BE', 'fr-recycling-bern'),
        en: buildCanonicalJobDetailPath('en', 'TI', 'fr-recycling-bern'),
      },
      'en-contradictory-bern': registered('en-contradictory-bern'),
      'fr-contradictory-bern': { fr: buildCanonicalJobDetailPath('fr', 'SG', 'fr-contradictory-bern') },
    }, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', shard);
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    const { getExpiredOffensiveAliases } = await import('../../build-plugins/shared/buildSignals');
    const { expiredRouteLedgerKey } = await import('../../build-plugins/shared/expiredArchiveRoute');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const aliases = getExpiredOffensiveAliases();
    const target = buildCanonicalJobDetailPath(shard, 'BE', destination);
    const page = (route: string) => path.join(dist, route, 'index.html');
    // Every shard registers both redirects, the one of its own language and the other.
    expect(aliases?.get(expiredRouteLedgerKey('fr', 'en-recycling-bern')))
      .toBe(buildCanonicalJobDetailPath('fr', 'BE', 'fr-recycling-bern'));
    expect(aliases?.get(expiredRouteLedgerKey('en', 'fr-recycling-bern')))
      .toBe(buildCanonicalJobDetailPath('en', 'BE', 'en-recycling-bern'));
    expect(fs.readFileSync(page(target), 'utf8')).toContain('Rolle recycling');
    // The origin must answer 404 on both sections, or the Worker never redirects.
    expect(fs.existsSync(page(buildCanonicalJobDetailPath(shard, 'TI', source)))).toBe(false);
    expect(fs.existsSync(page(buildCanonicalJobDetailPath(shard, 'BE', source)))).toBe(false);
    expect(aliases?.has(expiredRouteLedgerKey('en', 'en-recycling-bern'))).toBe(false);
    expect(aliases?.has(expiredRouteLedgerKey('fr', 'en-contradictory-bern'))).toBe(false);
    if (shard === 'fr') expect(fs.existsSync(page(registered('en-contradictory-bern').fr))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
