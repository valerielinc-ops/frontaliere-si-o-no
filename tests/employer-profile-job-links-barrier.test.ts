import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAttr, scanMarkupStartTags } from '../scripts/lib/html-attr.mjs';
import { hasSelfCanonical } from '../build-plugins/shared/sitemapCanonicalContract';
import { buildFlatBridgeFromSibling } from '../build-plugins/flatHtmlRedirectPlugin';

import { employerProfileJobLinksPlugin } from '../build-plugins/employerProfileJobLinksPlugin';
import {
  _resetJobsSeoPagesSignalForTests,
  registerJobsSeoPagesProducer,
  resolveEmployerProfilesFlushed,
  resolveJobsSeoPagesFlushed,
  setJobSitemapAllowlist,
  type EmittedEmployerProfile,
} from '../build-plugins/shared/buildSignals';

// Keep the real TI writer but avoid the thousands of unrelated canton hubs.
vi.mock('../build-plugins/shared/cantonSection', async (importOriginal) => ({
  ...await importOriginal<typeof import('../build-plugins/shared/cantonSection')>(),
  ALL_CANTON_CODES: ['TI'],
}));

describe('employer profile job links completion barrier', () => {
  it('waits for jobs SEO before checking dist created during closeBundle', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'employer-profile-links-barrier-'));
    const previousFastBuild = process.env.FAST_BUILD;
    const previousSkip = process.env.SKIP_EMPLOYER_PROFILE_PAGES;
    const activePath = '/cerca-lavoro-ticino/active-job/';
    const stalePath = '/cerca-lavoro-ticino/stale-job/';
    const profile: EmittedEmployerProfile = {
      locale: 'it',
      path: 'aziende/acme/',
      label: 'Acme',
      indexable: true,
      companyKey: 'acme',
    };
    let pluginRun: Promise<void> | undefined;
    let finished = false;
    delete process.env.FAST_BUILD;
    delete process.env.SKIP_EMPLOYER_PROFILE_PAGES;
    _resetJobsSeoPagesSignalForTests();
    registerJobsSeoPagesProducer();

    try {
      const plugin = employerProfileJobLinksPlugin(root) as { closeBundle: () => Promise<void> };
      pluginRun = plugin.closeBundle().then(() => { finished = true; });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);

      const profilePath = path.join(root, 'dist', profile.path, 'index.html');
      fs.mkdirSync(path.dirname(profilePath), { recursive: true });
      fs.writeFileSync(profilePath, [
        '<ul>',
        `<li><article class="jc-card"><a href="${stalePath}">Stale</a></article></li>`,
        `<li><article class="jc-card"><a href="${activePath}">Active</a></article></li>`,
        '</ul>',
      ].join(''));
      setJobSitemapAllowlist(new Set([`https://frontaliereticino.ch${activePath}`]));
      resolveEmployerProfilesFlushed([profile]);
      resolveJobsSeoPagesFlushed();
      await pluginRun;
      pluginRun = undefined;

      const filtered = fs.readFileSync(profilePath, 'utf-8');
      expect(filtered).toContain(activePath);
      expect(filtered).not.toContain(stalePath);
    } finally {
      resolveEmployerProfilesFlushed([profile]);
      resolveJobsSeoPagesFlushed();
      if (pluginRun) await pluginRun.catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      if (previousSkip === undefined) delete process.env.SKIP_EMPLOYER_PROFILE_PAGES;
      else process.env.SKIP_EMPLOYER_PROFILE_PAGES = previousSkip;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  it('returns in FAST_BUILD without waiting for an absent jobs producer', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'employer-profile-links-fast-build-'));
    const previousFastBuild = process.env.FAST_BUILD;
    delete process.env.FAST_BUILD;
    process.env.FAST_BUILD = '1';
    _resetJobsSeoPagesSignalForTests();
    try {
      const plugin = employerProfileJobLinksPlugin(root) as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      _resetJobsSeoPagesSignalForTests();
    }
  });
});

it('links the canonical EOC profile and TI offers in the four locales of the same build', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eoc-reciprocal-'));
  const dist = path.join(root, 'dist');
  const data = path.join(root, 'data');
  const locales = ['it', 'en', 'de', 'fr'] as const;
  const eoc = 'eoc-ente-ospedaliero-cantonale';
  const description = 'Cerchiamo una persona qualificata per assistere gli utenti durante le visite ambulatoriali. Il lavoro comprende accoglienza, cura della documentazione, organizzazione degli appuntamenti e collaborazione con le altre unità. Il contratto prevede un orario a tempo pieno in sede a Lugano e un periodo di affiancamento strutturato. La candidatura comprende una presentazione scritta, un colloquio con i responsabili e una visita agli ambulatori.';
  const jobs = Array.from({ length: 5 }, (_, index) => {
    const title = `Assistente ambulatoriale ${index + 1}`;
    const slug = `assistente-${index + 1}-eoc-lugano`;
    return {
      id: `eoc-fixture-${index + 1}`, slug, title,
      slugByLocale: Object.fromEntries(locales.map((locale) => [locale, `${locale}-${slug}`])),
      titleByLocale: Object.fromEntries(locales.map((locale) => [locale, title])),
      descriptionByLocale: Object.fromEntries(locales.map((locale) => [locale, description])),
      description, canton: 'TI', location: 'Lugano', addressLocality: 'Lugano',
      datePosted: new Date(Date.now() - 86_400_000).toISOString(),
      crawledAt: new Date().toISOString(),
      company: 'EOC – Ente Ospedaliero Cantonale', companyKey: eoc, companyDomain: 'eoc.ch',
      url: `https://www.eoc.ch/jobs/${index + 1}`,
      employmentType: 'FULL_TIME', postingDateSource: 'reported',
    };
  });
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
    const { employerProfileJobLinksPlugin: linksPlugin } = await import('../build-plugins/employerProfileJobLinksPlugin');
    const signals = await import('../build-plugins/shared/buildSignals');
    const { releaseJobsJson } = await import('../build-plugins/shared/loadJobsJson');
    const profilesProducer = employerProfilePagesPlugin(root);
    const splitProducer = localeJobsSplitPlugin(root);
    const jobsProducer = jobsSeoPagesPlugin(root);
    const build = async () => {
      (profilesProducer.buildStart as () => void)();
      (splitProducer.buildStart as () => void)();
      (jobsProducer.buildStart as () => void)();
      signals.setJobSitemapAllowlist(null);
      await (profilesProducer.closeBundle as () => Promise<void>)();
      (splitProducer.closeBundle as () => void)();
      await (jobsProducer.closeBundle as () => Promise<void>)();
    };
    await build();

    const profiles = await signals.employerProfilesFlushed;
    const hubs = signals.getEmittedEmployerJobHubs();
    expect(hubs.map(({ locale }) => locale).sort()).toEqual([...locales].sort());
    const destinationLinks = linksPlugin(root).closeBundle as () => Promise<void>;
    const files = (route: string) => [path.join(dist, route, 'index.html'), path.join(dist, route.replace(/\/$/u, '') + '.html')];
    const routePairs = locales.map((locale) => ({
      locale,
      profile: profiles.find((item) => item.locale === locale && item.companyKey === eoc && item.attestedEocIdentity)!.path,
      hub: hubs.find((item) => item.locale === locale)!.path,
    }));
    const alias = path.join(dist, 'cerca-lavoro-ticino', 'azienda-eoc-alias', 'index.html');
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    const originalHub = fs.readFileSync(files(routePairs[0].hub)[0], 'utf-8');
    fs.writeFileSync(alias, originalHub);

    const baseline = new Map(routePairs.flatMap(({ profile, hub }) => [...files(profile), files(hub)[0]])
      .map((file) => [file, fs.readFileSync(file, 'utf-8')]));
    const [it, en, de] = routePairs;
    const [italianIndex, italianFlat] = files(it.hub);
    const [englishIndex, englishFlat] = files(en.hub);
    const [germanProfile] = files(de.profile);
    // TI preserves both legacy shapes: redirect flat when present, otherwise
    // no flat. Model the existing keep-list output with the real bridge builder.
    expect(fs.existsSync(englishFlat)).toBe(false);
    const italianBridge = buildFlatBridgeFromSibling(originalHub, `https://frontaliereticino.ch${it.hub}`);
    fs.writeFileSync(italianFlat, italianBridge);
    // A noindex canonical, a missing locale and an alias each suppress both
    // directions of that pair, even if the other endpoint is still healthy.
    fs.writeFileSync(italianIndex, baseline.get(italianIndex)!.replace('</head>',
      '<meta name="robots" content="noindex,follow"></head>'));
    fs.unlinkSync(englishIndex);
    const wrongCanonical = baseline.get(germanProfile)!.replace(
      /<link\b[^>]*\brel=(?:"canonical"|'canonical'|canonical)(?=[\s>])[^>]*>/iu,
      '<link rel="canonical" href="https://frontaliereticino.ch/aziende/another-employer/">');
    expect(hasSelfCanonical(wrongCanonical, `https://frontaliereticino.ch${de.profile}`)).toBe(false);
    fs.writeFileSync(germanProfile, wrongCanonical);
    await destinationLinks();
    for (const file of [
      italianIndex, ...files(it.profile), ...files(en.profile),
      files(de.hub)[0], ...files(de.profile),
    ]) expect(fs.readFileSync(file, 'utf-8'), file).not.toContain('data-employer-reciprocal-links');
    for (const [file, html] of baseline) fs.writeFileSync(file, html, 'utf-8');

    await destinationLinks();
    const output = new Map<string, string>();
    for (const { locale, profile, hub } of routePairs) {
      for (const [route, other] of [[profile, hub], [hub, profile]]) {
        const copies = (route === profile ? files(route) : [files(route)[0]]).map((file) => {
          const html = fs.readFileSync(file, 'utf-8');
          output.set(file, html);
          expect(hasSelfCanonical(html, `https://frontaliereticino.ch${route}`), file).toBe(true);
          const links = scanMarkupStartTags(html, 'a').filter(({ raw }) => readAttr(raw, 'href') === other);
          expect(links, file).toHaveLength(1);
          expect(html.match(/data-employer-reciprocal-links/gu), file).toHaveLength(1);
          return html;
        });
        if (route === profile) expect(copies[0]).toBe(copies[1]);
      }
      const hubHtml = output.get(files(hub)[0])!;
      const profileHtml = output.get(files(profile)[0])!;
      expect(hubHtml.match(/<h1[^>]*>([^<]*)<\/h1>/u)?.[1]).not.toBe(profileHtml.match(/<h1[^>]*>([^<]*)<\/h1>/u)?.[1]);
      expect(hubHtml, locale).toMatch(/<h1[^>]*>(?:Offerte di lavoro|EOC job openings|Offene Stellen|Offres d’emploi)/u);
      const offerTitles = {
        it: 'Offerte di lavoro EOC in Ticino', en: 'EOC job openings in Ticino',
        de: 'Offene Stellen beim EOC im Tessin', fr: 'Offres d’emploi de l’EOC au Tessin',
      } as const;
      const expectedTitle = offerTitles[locale];
      const title = (html: string) => html.match(/<title>([^<]*)<\/title>/u)?.[1];
      const description = (html: string) => scanMarkupStartTags(html, 'meta')
        .find(({ raw }) => readAttr(raw, 'name') === 'description')?.raw;
      expect(title(hubHtml), locale).toContain(expectedTitle);
      expect(title(profileHtml), locale).not.toContain(expectedTitle);
      const hubDescription = description(hubHtml);
      expect(hubDescription, locale).toMatch(/Ente Ospedaliero Cantonale.*(?:Ticino|Tessin)/u);
      expect(hubDescription, locale).not.toBe(description(profileHtml));
    }
    expect(fs.readFileSync(alias, 'utf-8')).toBe(originalHub);
    expect(fs.readFileSync(italianFlat, 'utf-8')).toBe(italianBridge);
    expect(fs.existsSync(englishFlat)).toBe(false);

    await destinationLinks();
    for (const [file, html] of output) expect(fs.readFileSync(file, 'utf-8')).toBe(html);

    // A same-key employer outside Ticino invalidates the national identity
    // without changing the bona fide Ticino offers or their canonical hub.
    const conflictingJob = {
      ...jobs[0],
      id: 'eoc-homonym-zurich',
      slug: 'assistente-eoc-zurich',
      slugByLocale: Object.fromEntries(locales.map((locale) => [locale, `${locale}-assistente-eoc-zurich`])),
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      companyDomain: 'other-employer.example',
      url: 'https://other-employer.example/jobs/1',
    };
    for (const [file, html] of baseline) fs.writeFileSync(file, html, 'utf-8');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([...jobs, conflictingJob]));
    releaseJobsJson(root);
    await build();
    expect(signals.getEmittedEmployerJobHubs().map(({ path }) => path).sort()).toEqual(
      routePairs.map(({ hub }) => hub).sort(),
    );
    for (const { profile, hub } of routePairs) {
      for (const route of [profile, hub]) {
        const file = files(route)[0];
        const html = fs.readFileSync(file, 'utf-8');
        expect(hasSelfCanonical(html, `https://frontaliereticino.ch${route}`), file).toBe(true);
        expect(html, file).not.toMatch(/<meta[^>]+name="robots"[^>]+content="noindex/iu);
        expect(html, file).not.toContain('data-employer-reciprocal-links');
      }
    }
    await destinationLinks();
    for (const file of baseline.keys()) {
      expect(fs.readFileSync(file, 'utf-8'), file).not.toContain('data-employer-reciprocal-links');
    }
    const currentProfiles = await signals.employerProfilesFlushed;
    expect(currentProfiles.filter(({ path, indexable }) => indexable && routePairs.some(({ profile }) => profile === path)))
      .toHaveLength(locales.length);
    expect(currentProfiles.some(({ attestedEocIdentity }) => attestedEocIdentity)).toBe(false);

    // Skip resolves this generation's promise, even with previous HTML still on disk.
    vi.stubEnv('SKIP_EMPLOYER_PROFILE_PAGES', '1');
    (profilesProducer.buildStart as () => void)();
    await (profilesProducer.closeBundle as () => Promise<void>)();
    expect(await signals.employerProfilesFlushed).toEqual([]);
    vi.stubEnv('SKIP_EMPLOYER_PROFILE_PAGES', undefined);

    // Use clean national HTML from the same EOC fixture and attest it again
    // in this generation, leaving the previous TI canonicals on disk.
    for (const { profile } of routePairs) {
      for (const file of files(profile)) fs.writeFileSync(file, baseline.get(file)!, 'utf-8');
    }
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(jobs));
    releaseJobsJson(root);
    (profilesProducer.buildStart as () => void)();
    await (profilesProducer.closeBundle as () => Promise<void>)();
    expect((await signals.employerProfilesFlushed)
      .filter(({ indexable, attestedEocIdentity }) => indexable && attestedEocIdentity)
      .map(({ path }) => path).sort()).toEqual(routePairs.map(({ profile }) => profile).sort());
    expect(signals.getEmittedEmployerJobHubs().map(({ path }) => path).sort()).toEqual(
      routePairs.map(({ hub }) => hub).sort(),
    );
    for (const { hub } of routePairs) {
      expect(hasSelfCanonical(fs.readFileSync(files(hub)[0], 'utf-8'), `https://frontaliereticino.ch${hub}`)).toBe(true);
    }

    // This TI generation flushes with no newly attested hubs.
    signals.registerJobsSeoPagesProducer();
    signals.resolveJobsSeoPagesFlushed();
    await destinationLinks();
    for (const file of baseline.keys()) {
      expect(fs.readFileSync(file, 'utf-8'), file).not.toContain('data-employer-reciprocal-links');
    }
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
