import { describe, expect, it } from 'vitest';

import { cantonLocative } from '@/build-plugins/shared/cantonLocative';
import { ALL_CANTON_CODES, resolveCantonSection } from '@/build-plugins/shared/cantonSection';
import { renderJobExploreLinks } from '@/build-plugins/shared/jobExploreLinks';
import { SECTOR_HUB_SLUG } from '@/build-plugins/shared/jobSectorPaths';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

describe('hub links of a job page', () => {
  it('sends a physiotherapist in Dietikon to the Zurich sector page', () => {
    const html = renderJobExploreLinks({ locale: 'it', jobCanton: 'ZH', sector: 'fisioterapisti' });
    expect(hrefs(html)).toEqual(['/cerca-lavoro-zurigo/fisioterapisti/']);
    expect(html).toContain('nel Canton Zurigo');
  });

  it('never leaves the job canton, in any locale', () => {
    for (const canton of ALL_CANTON_CODES) {
      for (const locale of LOCALES) {
        const prefix = locale === 'it' ? '' : `/${locale}`;
        const own = `${prefix}/${resolveCantonSection(locale, canton)}/${SECTOR_HUB_SLUG[locale].infermieri}/`;
        const [first, ...others] = hrefs(renderJobExploreLinks({ locale, jobCanton: canton, sector: 'infermieri' }));
        expect(first).toBe(own);
        // Ticino alone also promotes the same trade in three large markets.
        expect(others).toHaveLength(canton === 'TI' ? 3 : 0);
      }
    }
  });

  it('adds no pill row without a city or a sector', () => {
    expect(renderJobExploreLinks({ locale: 'de', jobCanton: 'ZH' })).toBe('');
  });
});

describe('cantonLocative', () => {
  it('reads naturally in the four languages', () => {
    expect(LOCALES.map((locale) => cantonLocative(locale, 'TI')))
      .toEqual(['in Ticino', 'in Ticino', 'im Tessin', 'au Tessin']);
    expect(LOCALES.map((locale) => cantonLocative(locale, 'AG')))
      .toEqual(['nel Canton Argovia', 'in the canton of Aargau', 'im Kanton Aargau', "dans le canton d'Argovie"]);
  });

  it('names the URL group of a half-canton and Switzerland for an unknown code', () => {
    expect(cantonLocative('fr', 'BS')).toBe('à Bâle');
    expect(cantonLocative('it', '_AGGREGATE_')).toBe('in Svizzera');
    expect(cantonLocative('de', 'XX')).toBe('in der Schweiz');
  });
});
