import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import '../build-plugins/articlesSiteShellBootstrap';
import { renderArticleHubPages } from '../packages/articles/engine/articleHubPagesPlugin';

it('renders evergreen fallback copy at the four canonical archive paths', async () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-fallback-'));
  try {
    fs.mkdirSync(path.join(fixtureRoot, 'services'), { recursive: true });
    fs.writeFileSync(
      path.join(fixtureRoot, 'services/routerBlogData.ts'),
      'export const BLOG_SLUGS = { sample: { it: "esempio", en: "example", de: "beispiel", fr: "exemple" } };',
    );
    const fallbackDir = path.join(fixtureRoot, 'out');
    const fallback = await renderArticleHubPages({
      rootDir: fixtureRoot, distDir: fallbackDir, section: 'frontaliere',
    });
    const expectedFallback = [
      ['it', 'articoli-frontaliere/tutti/', 'Quando conviene fare il frontaliere.', 'prezzi medi italiani 2026', '/calcola-stipendio/'],
      ['en', 'en/cross-border-articles/all/', 'When cross-border work pays off.', 'Italian 2026 average prices', '/en/calculate-salary/'],
      ['de', 'de/grenzgaenger-artikel/alle/', 'Wann sich die Arbeit als Grenzgänger lohnt.', 'italienischen Durchschnittspreisen 2026', '/de/gehalt-berechnen/'],
      ['fr', 'fr/articles-frontalier/tous/', 'Quand le travail frontalier en vaut la peine.', 'prix moyens italiens 2026', '/fr/calculer-salaire/'],
    ] as const;
    for (const [locale, route, title, fuelPriceBase, salaryUrl] of expectedFallback) {
      const file = `${route}index.html`;
      expect(fallback.pathsByLocale[locale]).toEqual([file]);
      const html = fs.readFileSync(path.join(fallbackDir, file), 'utf8');
      const closing = html.match(/<section[^>]*aria-labelledby="hubClosing">[\s\S]*?<\/section>/)?.[0];
      expect(closing).toContain(`<p class="s-SCZq3T">${title}`);
      expect(closing).toContain(fuelPriceBase);
      expect(closing).toContain(`href="${salaryUrl}"`);
      expect(closing?.match(/2026/g)).toHaveLength(1);
    }
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
