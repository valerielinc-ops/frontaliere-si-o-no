import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { getFaqTranslation } from '../services/seo/faq-translations';

const site = 'https://frontaliereticino.ch';
const jobsPath = '/cerca-lavoro-ticino/';
const salaryPath = '/statistiche/confronta-stipendi/';
const locales = [
  ['it', '/mercato-lavoro-ticino/'],
  ['en', '/en/ticino-job-market/'],
  ['de', '/de/tessiner-arbeitsmarkt/'],
  ['fr', '/fr/marche-travail-tessin/'],
] as const;

interface Question {
  name: string;
  acceptedAnswer: { text: string };
}

it('renders the sixth job FAQ with its local market report and keeps the salary FAQ tied to the 2024 survey', async () => {
  const sitemap = readFileSync('public/sitemap-pages.xml', 'utf8');
  const blocks = [jobsPath, salaryPath].map(path =>
    sitemap.match(/<url>[\s\S]*?<\/url>/g)?.find(block => block.includes(`<loc>${site}${path}</loc>`)));
  expect(blocks.every(Boolean)).toBe(true);
  const destination = mkdtempSync(join(tmpdir(), 'work-faq-static-'));
  try {
    mkdirSync(join(destination, 'public'));
    mkdirSync(join(destination, 'dist'));
    mkdirSync(join(destination, 'services/seo'), { recursive: true });
    writeFileSync(join(destination, 'public/sitemap-pages.xml'), `<urlset>${blocks.join('')}</urlset>`);
    copyFileSync('services/seo/seo-pages.ts', join(destination, 'services/seo/seo-pages.ts'));
    copyFileSync('services/jobDataNormalization.ts', join(destination, 'services/jobDataNormalization.ts'));
    const closeBundle = staticPagesPlugin(destination).closeBundle as () => Promise<void>;
    await closeBundle();

    for (const [index, block] of blocks.entries()) {
      for (const [locale, marketPath] of locales) {
        const route = block!.match(new RegExp(`hreflang="${locale}" href="${site}([^"]+)"`))?.[1];
        expect(route).toBeDefined();
        const html = readFileSync(join(destination, 'dist', route!, 'index.html'), 'utf8');
        const document: Document = new JSDOM(html).window.document;
        const faq = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
          .map(script => JSON.parse(script.textContent ?? ''))
          .find(schema => schema['@type'] === 'FAQPage');
        const entries = faq.mainEntity as Question[];
        const expected = index === 0 ? entries.slice(0, 6) : entries.slice(0, 5);
        const visible = Array.from(document.querySelectorAll('dl'))
          .find(dl => dl.querySelector('dt')?.textContent === expected[0].name);
        const terms = Array.from(visible?.querySelectorAll('dt') ?? []);
        expect(terms.map(term => term.textContent)).toEqual(expected.map(entry => entry.name));
        expect(terms.map(term => term.nextElementSibling?.textContent))
          .toEqual(expected.map(entry => entry.acceptedAnswer.text));

        const entry = index === 0 ? expected[5] : expected[0];
        expect(entry.name).not.toContain('2026');
        if (index === 0) {
          expect(terms[5].nextElementSibling?.querySelector('a')?.getAttribute('href')).toBe(site + marketPath);
          if (locale !== 'it') {
            expect(getFaqTranslation('Quali sono le offerte di lavoro più richieste in Ticino nel 2026?', locale)?.q)
              .toBe(entry.name);
          }
        } else {
          expect(entry.acceptedAnswer.text).toMatch(/2024[\s\S]+5[., ]708/);
          if (locale !== 'it') {
            expect(getFaqTranslation('Quali sono gli stipendi medi in Ticino nel 2026?', locale)?.q)
              .toBe(entry.name);
          }
        }
      }
    }
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
});
