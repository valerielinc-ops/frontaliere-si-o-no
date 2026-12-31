// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  medimeoWorkplaceContinuityRoutes, prepareMedimeoWorkplaceHolds,
} from '../scripts/lib/medimeo-workplace-hold.mjs';
import { isWorkplaceHoldPage } from '../build-plugins/shared/workplaceHoldPage.mjs';
import { isIntentionalJobBoardNoindexPage } from '../scripts/validate-page-seo-quality.mjs';
import { readAllAttr, readAttr, readMetaContent, readTagByAttr } from '../scripts/lib/html-attr.mjs';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';
// @ts-expect-error Worker module has no separate type declaration.
import worker from '../infra/cloudflare-worker/locale-router.js';

vi.mock('../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'BS', 'SO'] };
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const owner = {
  id: 'medimeo-edd2b251dd18',
  url: 'https://medimeo.ch/job/oberaerztin-oberarzt-psychiatrie-privatklinik-80-100-eine-neue-klinik-von-anfang-an-mitpraegen-3858/',
  company: 'Medimeo AG', companyKey: 'medimeo', slug: 'psychiatrie-vakanz',
  slugByLocale: { it: 'psichiatria', en: 'psychiatry', de: 'psychiatrie', fr: 'psychiatrie-fr' },
  canton: 'BS',
};
const description = 'Unsere Filiale sucht eine erfahrene Fachperson für administrative Aufgaben. Sie beraten die Kundschaft und unterstützen das Team bei der Verwaltung, der Terminplanung und der Koordination. Wir bieten eine gründliche Einführung, planbare Arbeitszeiten, Schulungen für Ihre berufliche Entwicklung und die Möglichkeit, sich im Betrieb weiterzuentwickeln. Bewerberinnen und Bewerber bringen mehrere Jahre Erfahrung mit.';

it('emits and serves exact neutral pages for a held source through the SSG and Worker', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'medimeo-workplace-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  try {
    const [held] = prepareMedimeoWorkplaceHolds([owner], { unresolved: [owner.url] });
    const routes = medimeoWorkplaceContinuityRoutes([held]);
    expect(routes.length).toBeGreaterThanOrEqual(4);
    fs.mkdirSync(path.join(data, 'jobs', 'by-crawler'), { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(data, 'jobs', 'by-crawler', 'medimeo.json'), JSON.stringify({ jobs: [held] }));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{
      ...owner, id: 'unrelated-active', company: 'Independent AG', companyKey: 'independent',
      url: 'https://independent.example/jobs/office/', canton: 'SO', slug: 'unrelated-office',
      slugByLocale: {}, title: 'Bürofachperson', location: 'Olten', sourceLang: 'de',
      description, datePosted: daysAgo(2), crawledAt: daysAgo(1),
    }]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    // As in production: the published routes of the held vacancy stay in the
    // slug registry, so the expired sweep also has a page for each of them.
    const registry: Record<string, Record<string, string>> = {};
    for (const { locale, path: route } of routes) {
      const slug = route.split('/').filter(Boolean).at(-1)!;
      (registry[slug] ??= {})[locale] = route.replace(/\/$/, '');
    }
    writeAllKnownJobSlugs(registry, root);
    vi.stubEnv('BUILD_LOCALE', '');
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const pages = new Map<string, string>();
    for (const route of routes) {
      const html = fs.readFileSync(path.join(dist, route.path, 'index.html'), 'utf8');
      expect(readAllAttr(html, 'data-workplace-hold-owner')).toEqual([route.ownerId]);
      expect(readAllAttr(html, 'href')).toContain(route.sourceUrl);
      expect(readAttr(readTagByAttr(html, 'rel', 'canonical'), 'href')).toBe(`https://frontaliereticino.ch${route.path}`);
      expect(readMetaContent(html, 'robots').split(',').map((part) => part.trim())).toContain('noindex');
      expect(readMetaContent(html, 'description')).not.toBe('');
      expect(isIntentionalJobBoardNoindexPage(html)).toBe(true);
      expect(isWorkplaceHoldPage(html)).toBe(true);
      // Without the directive the page is a normal one again: no exemption.
      expect(isWorkplaceHoldPage(html.replace(/noindex/g, 'index'))).toBe(false);
      expect(html).not.toContain('__EXPIRED_JOB_DATA__');
      expect(html).not.toContain('JobPosting');
      pages.set(route.path, html);
    }
    const route = routes.find(({ locale }) => locale === 'en')!;
    const expected = pages.get(route.path);
    const leaf = route.path.split('/').filter(Boolean).at(-1);
    const requests: URL[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      requests.push(url);
      if (url.hostname.startsWith('origin-') && leaf && url.pathname.split('/').includes(leaf)) {
        return new Response(expected, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('not found', { status: 404 });
    });
    const context = { waitUntil() {} } as unknown as ExecutionContext;
    const response = await worker.fetch(new Request('https://frontaliereticino.ch' + route.path), {}, context);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(expected);
    expect(requests.some((url) => url.pathname.includes('/edge/expired-jobs/'))).toBe(false);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
