import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';

const PATH = '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio';

describe('Fox Town page: hours first, as published by Fox Town', () => {
  it('opens every locale with daily hours, early closings and closure days', () => {
    const entry = SECTION_EDITORIAL[PATH];
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const blocks = entry[locale];
      expect(blocks[0], locale).toMatch(/2026-2027/);
      expect(blocks[1], locale).toMatch(/11[:h]00.*19[:h]00/);
      expect(blocks[1], locale).toMatch(/24.*31/);
      expect(blocks[2], locale).toContain('https://www.foxtown.com/it/orari-di-apertura');
      expect(blocks.join(' '), locale).not.toMatch(/7[.,]7 ?%|20:00|21:00|tarda notte|until late/);
    }
  });

  it('keeps the FAQ answers on the same hours and VAT rate', () => {
    const italian = readFileSync(resolve('services/seo/seo-pages.ts'), 'utf8');
    const block = italian.slice(italian.indexOf("'outlet-fox-town-mendrisio': {"), italian.indexOf("'ponti-2026-ticino': {"));
    expect(block).toContain('il 24 e il 31 dicembre chiude alle 17:00');
    expect(block).not.toMatch(/7,7%|tarda notte/);
  });
});
