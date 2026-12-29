import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { staticPagesPlugin } from '../../build-plugins/staticPagesPlugin';
import { getCantonDetailNavBlocks, setCantonDetailNavBlocks } from '../../build-plugins/shared/buildSignals';
import { resolveCantonSection, SECTION_LEGACY_TI_PATH, type CantonLocale } from '../../build-plugins/shared/cantonSection';

const BASE_URL = 'https://frontaliereticino.ch';
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const ROOT_PATHS = SECTION_LEGACY_TI_PATH;

describe('staticPagesPlugin canton detail navigation producer', () => {
  afterEach(() => setCantonDetailNavBlocks(null));

  it('publishes detail blocks for all four locales even when translated TI pages use other editorial branches', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canton-detail-producer-'));
    try {
      fs.mkdirSync(path.join(root, 'public'), { recursive: true });
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.mkdirSync(path.join(root, 'services/seo'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
      fs.copyFileSync('services/seo/seo-pages.ts', path.join(root, 'services/seo/seo-pages.ts'));
      for (const source of [
        'services/jobDataNormalization.ts',
        'services/seoService.ts',
        'services/seo-blog.ts',
        'services/seo-landing.ts',
        'services/seo/seo-blog.ts',
        'services/seo/seo-blog-ch.ts',
      ]) {
        const target = path.join(root, source);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, '');
      }
      fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(Array.from({ length: 3 }, (_, index) => ({
        id: `fixture-zurich-${index + 1}`, canton: 'ZH', location: 'Zürich', company: 'Fixture Zürich AG',
      }))));
      const alternateTags = LOCALES
        .map((locale) => `<xhtml:link rel="alternate" hreflang="${locale}" href="${BASE_URL}${ROOT_PATHS[locale]}" />`)
        .join('');
      fs.writeFileSync(
        path.join(root, 'public/sitemap-pages.xml'),
        `<urlset><url><loc>${BASE_URL}${ROOT_PATHS.it}</loc>${alternateTags}</url></urlset>`,
      );

      const closeBundle = staticPagesPlugin(root).closeBundle as () => Promise<void>;
      await closeBundle();

      const blocks = getCantonDetailNavBlocks();
      expect(blocks).not.toBeNull();
      expect(Object.keys(blocks ?? {}).sort()).toEqual([...LOCALES].sort());
      for (const locale of LOCALES) {
        const section = resolveCantonSection(locale, 'ZH');
        const localePrefix = locale === 'it' ? '' : `${locale}/`;
        expect(blocks?.[locale], locale).toContain('Fixture Zürich AG');
        expect(blocks?.[locale], locale).toContain(`/${localePrefix}${section}/`);
        expect(blocks?.[locale], locale).toContain(locale === 'it'
          ? 'Esplora i cantoni in dettaglio'
          : locale === 'en'
            ? 'Explore cantons in detail'
            : locale === 'de'
              ? 'Kantone im Detail erkunden'
              : 'Explorer les cantons en détail');
      }
      const tiHtml = fs.readFileSync(path.join(root, 'dist', ROOT_PATHS.it.slice(1), 'index.html'), 'utf-8');
      expect(tiHtml).toContain('Esplora per cantone svizzero');
      expect(tiHtml).not.toContain('Esplora i cantoni in dettaglio');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
