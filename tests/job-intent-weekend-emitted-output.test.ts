import { describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { JSDOM } from 'jsdom';
import { jobsSeoPagesPlugin } from '../build-plugins/jobsSeoPagesPlugin';
import { resolveCantonSection } from '../build-plugins/shared/cantonSection';
import { getJobIntentLandingSlug } from '../build-plugins/jobIntentLanding';
import { resolve } from 'node:path';

import { EDITORIAL_BELOW_FLOOR_BRIDGE_COPY } from '../build-plugins/jobEditorialLanding';

describe('weekend intent threshold in the emitted site', () => {
  it.each([4, 5])('renders four locales with %i qualifying weekend jobs', async (count) => {
    const root = mkdtempSync(resolve(tmpdir(), 'job-weekend-floor-'));
    try {
      const dist = resolve(root, 'dist');
      mkdirSync(dist);
      mkdirSync(resolve(root, 'data'));
      symlinkSync(resolve('scripts'), resolve(root, 'scripts'), 'dir');
      copyFileSync(resolve('data/canton-url-slugs.json'), resolve(root, 'data/canton-url-slugs.json'));
      writeFileSync(resolve(dist, 'index.html'), '<html><head></head><body><div id="root"></div></body></html>');
      const now = new Date().toISOString();
      const jobs = Array.from({ length: 6 }, (_, index) => ({
        id: `weekend-audit-${index}`,
        slug: `weekend-audit-${index}`,
        title: `Specialista amministrativo ${index}`,
        company: 'Example SA',
        canton: 'TI',
        location: 'Lugano',
        datePosted: now,
        crawledAt: now,
        url: `https://example.test/vacancies/${index}/`,
        description: `${index < count ? 'Disponibilità a lavorare nel weekend.' : 'I turni si svolgono nei giorni feriali.'} Posizione senza esperienza. Inserimento in un gruppo che gestisce le pratiche amministrative, assicura le risposte ai clienti e prepara la documentazione aziendale.`,
      }));
      writeFileSync(resolve(root, 'data/jobs.json'), JSON.stringify(jobs));
      await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

      const sitemap = readdirSync(dist)
        .filter((name) => /^sitemap-.*\.xml$/.test(name))
        .map((name) => readFileSync(resolve(dist, name), 'utf8'))
        .join('\n');
      const locales = ['it', 'en', 'de', 'fr'] as const;
      const origin = 'https://frontaliereticino.ch';
      const hubPath = (locale: typeof locales[number]) => `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, 'TI')}/`;
      const weekendPath = (locale: typeof locales[number]) => `${hubPath(locale)}${getJobIntentLandingSlug(locale, 'weekend')}/`;

      for (const locale of locales) {
        const target = hubPath(locale);
        const route = weekendPath(locale);
        const document = (path: string) => new JSDOM(readFileSync(resolve(dist, `.${path}index.html`), 'utf8')).window.document;
        const page = document(route);
        const related = document(`${target}${getJobIntentLandingSlug(locale, 'without-experience')}/`);
        expect(page.documentElement.lang).toBe(locale);
        const robots = page.querySelector('meta[name="robots"]')?.getAttribute('content');
        const canonical = page.querySelector('link[rel="canonical"]')?.getAttribute('href');
        if (count === 4) {
          const copy = EDITORIAL_BELOW_FLOOR_BRIDGE_COPY[locale];
          expect(robots).toBe('noindex,follow');
          expect(canonical).toBe(origin + target);
          expect(existsSync(resolve(dist, `.${target}index.html`))).toBe(true);
          expect(page.title).toBe(copy.title);
          expect(page.querySelector('main p')?.textContent).toContain(copy.description);
          expect(page.querySelector(`main a[href="${target}"]`)?.textContent).toBe(copy.ctaLabel);
          expect(page.querySelector('link[rel="alternate"][hreflang]')).toBeNull();
          expect(sitemap).not.toContain(origin + route);
          expect(related.querySelector(`a[href="${route}"], a[href="${origin + route}"]`)).toBeNull();
        } else {
          expect(robots).toMatch(/^index,follow/);
          expect(canonical).toBe(origin + route);
          for (const alternate of locales) {
            expect(page.querySelector(`link[rel="alternate"][hreflang="${alternate}"]`)?.getAttribute('href')).toBe(origin + weekendPath(alternate));
          }
          expect(page.querySelector('link[rel="alternate"][hreflang="x-default"]')?.getAttribute('href')).toBe(origin + weekendPath('it'));
          expect(sitemap).toContain(origin + route);
          expect(related.querySelector(`a[href="${route}"], a[href="${origin + route}"]`)).not.toBeNull();
          for (const job of jobs.slice(0, count)) {
            expect(page.querySelector('main')?.textContent).toContain(job.title);
          }
          expect(page.querySelector('main')?.textContent).not.toContain(jobs[5].title);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
