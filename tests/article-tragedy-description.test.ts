/**
 * Lutti e incidenti: la descrizione resta quella dell'articolo, senza il
 * riempitivo generico («Scopri guide pratiche…») in coda.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { renderArticlePages } from '../build-plugins/ogPagesPlugin';
import { hasStaticNoDescFiller } from '../packages/articles/engine/shared/descriptionFiller';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const ARTICLES = {
  'incidente-mortale-a2-motociclista': {
    title: 'Incidente mortale sulla A2: muore un motociclista',
    description: 'Un motociclista ha perso la vita sulla A2.',
  },
  'bus-navetta-mendrisio-orari': {
    title: 'Nuovo bus navetta a Mendrisio: gli orari',
    description: 'Dal lunedì parte la nuova navetta di Mendrisio.',
  },
};
const GENERIC_TAIL = /Scopri (?:guide pratiche|di più)|strumenti gratuiti/i;

type Page = { it: string; all: string[] };

/** Il `document` che il client interroga, letto dall'HTML statico. */
const staticDocument = (html: string) => ({
  querySelector(selector: string) {
    const name = /meta\[name="([^"]+)"\]/.exec(selector)?.[1];
    const content = new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(html)?.[1];
    return content === undefined ? null : { getAttribute: () => content };
  },
});

async function render(): Promise<Record<string, Page>> {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'article-tragedy-'));
  dirs.push(rootDir);
  const write = (file: string, body: string) => {
    const target = path.join(rootDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  };
  const ids = Object.keys(ARTICLES) as Array<keyof typeof ARTICLES>;
  write('data/blog-articles-data.ts', `const RAW_ARTICLES = [\n${ids
    .map((id) => `  { id: '${id}', category: 'cronaca', date: '2026-10-01' },`).join('\n')}\n];`);
  write('services/seo/seo-blog.ts', `export const entries = {\n${ids.map((id) => `  'blog-${id}': {
    title: ${JSON.stringify(ARTICLES[id].title)},
    description: ${JSON.stringify(ARTICLES[id].description)},
    canonicalPath: '/articoli-frontaliere/${id}/',
    structuredData: {"@context":"https://schema.org","@type":"Article","headline":${JSON.stringify(ARTICLES[id].title)}},
  },`).join('\n')}\n};`);
  write('services/routerBlogData.ts', `export const BLOG_SLUGS = ${JSON.stringify(
    Object.fromEntries(ids.map((id) => [id, { it: id, en: id, de: id, fr: id }])),
  )};`);
  const distDir = path.join(rootDir, 'dist');
  const { entries } = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
  const read = (file: string) => fs.readFileSync(path.join(distDir, file), 'utf8');
  return Object.fromEntries(entries.map((entry) => [
    path.basename(path.dirname(entry.paths.it)) || entry.paths.it,
    { it: read(entry.paths.it), all: Object.values(entry.paths as Record<string, string>).map(read) },
  ]));
}

const meta = (html: string, attribute: string) =>
  new RegExp(`<meta ${attribute} content="([^"]*)"`).exec(html)?.[1] ?? '';

describe('descrizioni di lutti e incidenti', () => {
  it('non aggiunge il riempitivo generico alla cronaca tragica, e lo lascia altrove', async () => {
    const pages = await render();
    const page = (id: string) => Object.entries(pages).find(([key]) => key.includes(id))?.[1].it ?? '';
    const tragic = page('incidente-mortale-a2-motociclista');
    const plain = page('bus-navetta-mendrisio-orari');
    const own = ARTICLES['incidente-mortale-a2-motociclista'].description;
    for (const attribute of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      // Resta ammesso il solo marcatore dell'anno («Aggiornato 2026.»).
      expect(meta(tragic, attribute).replace(/ Aggiornato 20\d{2}\.$/, ''), attribute).toBe(own);
      expect(meta(tragic, attribute), attribute).not.toMatch(GENERIC_TAIL);
    }
    expect(meta(plain, 'name="description"')).toMatch(GENERIC_TAIL);
  }, 300_000);

  it('il client legge dall’HTML lo stesso verdetto del build, in ogni lingua', async () => {
    const pages = await render();
    for (const id of Object.keys(ARTICLES)) {
      const page = Object.entries(pages).find(([key]) => key.includes(id))?.[1];
      expect(page?.all.length, id).toBe(4);
      for (const html of page?.all ?? []) {
        // Parita': il client non allunga esattamente dove il build non ha allungato.
        const filled = GENERIC_TAIL.test(meta(html, 'name="description"'));
        const noFiller = hasStaticNoDescFiller(staticDocument(html), id);
        expect(noFiller, id).toBe(id.startsWith('incidente-mortale'));
        if (noFiller) expect(filled, id).toBe(false);
        // Il verdetto di una pagina non vale per l'articolo aperto dopo.
        expect(hasStaticNoDescFiller(staticDocument(html), 'un-altro-articolo')).toBe(false);
      }
    }
  }, 300_000);

  it('il client non riclassifica', () => {
    const client = fs.readFileSync(new URL('../services/seoService.ts', import.meta.url), 'utf8');
    expect(client).toContain('hasStaticNoDescFiller(document, blogArticleId)');
    expect(client).not.toMatch(/isHumanTragedy|humanTragedy\.mjs/);
  });
});
