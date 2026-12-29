import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { TOTAL_PROFESSIONS, TOTAL_SECTORS } from '@/data/salaryData';
import { LSE_WAGES, type LseLocale } from '@/build-plugins/shared/lseWages';
import { ticinoSectorWagesTableHtml } from '@/build-plugins/shared/ticinoSectorWagesTable';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

describe('salary comparison page', () => {
  it('announces as many professions and sectors as the comparison has', () => {
    const meta = read('services/seo/seo-pages.ts');
    expect(meta).toContain(`${TOTAL_PROFESSIONS} Professioni × ${TOTAL_SECTORS} Settori`);
    expect(meta).toContain(`${TOTAL_PROFESSIONS} professioni in ${TOTAL_SECTORS} settori`);
    expect(read('build-plugins/staticPagesPlugin.ts')).toContain(`${TOTAL_PROFESSIONS} professioni in ${TOTAL_SECTORS} settori`);
    const translations = read('services/seo/entity-translations.ts');
    expect(translations).toContain(`${TOTAL_PROFESSIONS} professions across ${TOTAL_SECTORS} sectors`);
    expect(translations).toContain(`${TOTAL_PROFESSIONS} Berufen in ${TOTAL_SECTORS} Sektoren`);
    expect(translations).toContain(`${TOTAL_PROFESSIONS} professions dans ${TOTAL_SECTORS} secteurs`);
  });

  it.each(['it', 'en', 'de', 'fr'] as LseLocale[])('shows only published medians in the static table (%s)', (locale) => {
    const html = ticinoSectorWagesTableHtml(locale);
    const ticino = LSE_WAGES.regions.ticino;
    const shown = [...html.matchAll(/<tr><td[^>]*>[^<]+<\/td><td[^>]*>([^<]+)<\/td>/g)].map((m) => Number(m[1].replace(/\D/g, '')));
    expect(shown).toEqual([ticino.total, ...Object.values(ticino.sectors).map((s) => s.chf).sort((a, b) => b - a)]);
    expect(html).toContain(String(LSE_WAGES.year));
    expect(html).toContain('bfs.admin.ch');
  });
});
