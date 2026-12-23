/**
 * Every profession name our pages save in an alert, in the four locales, must
 * be recognised by the matcher and widened to the synonyms of that profession.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildProfessionRoleLabel } from '@/build-plugins/professionLandingsCopy';
import {
  ALL_CANTON_PROFESSION_IDS,
  PROFESSION_IDS,
  PROFESSION_LOCALES,
  professionRoleKeywordAny,
} from '@/build-plugins/professionLandingsData';
import { buildAlertProfile, scoreJobForAlert } from '@/services/jobAlertMatching.mjs';
import { expandAlertKeywords } from '@/services/jobAlertProfessionNames.mjs';
import { PROFESSION_TAXONOMY, taxonomyEntry } from '@/scripts/lib/profession-taxonomy.mjs';

const pluginSource = (name: string) => readFileSync(resolve(__dirname, '..', 'build-plugins', name), 'utf8');

/** `{ it: '…', en: '…', de: '…', fr: '…' }` literals on the lines that match. */
function localeLiterals(source: string, linePattern: RegExp) {
  return source.split('\n')
    .filter((line) => linePattern.test(line))
    .map((line) => PROFESSION_LOCALES.map((locale) => {
      const value = line.match(new RegExp(`\\b${locale}: '([^']+)'`))?.[1];
      if (!value) throw new Error(`no ${locale} literal in: ${line.trim()}`);
      return value;
    }));
}

/** As saved by the alert link: professionLandingsPlugin strips the "/-pflegerin" ending. */
const cardLabel = (label: string) => label.replace(/\/[\-\wÀ-ÿ]+/g, '').replace(/\s+/g, ' ').trim();

const expand = (keyword: string) => expandAlertKeywords([keyword.toLowerCase()]);
// Aliases hidden inside ordinary words, which a newly recognised name does not bring in.
const EMBEDDED = ['oss', 'arbeiter'];
const aliasesOf = (id: string) => taxonomyEntry(id)!.aliases.filter((alias) => !EMBEDDED.includes(alias));
const PLUMBER = ['idraulico', 'installatore sanitario', 'plumber'];

describe('profession names saved by our pages', () => {
  const professionPages = [
    ...ALL_CANTON_PROFESSION_IDS.flatMap((id) => PROFESSION_LOCALES.map(
      (locale) => [professionRoleKeywordAny(locale, id), id] as const,
    )),
    ...PROFESSION_IDS.flatMap((id) => PROFESSION_LOCALES.map(
      (locale) => [cardLabel(buildProfessionRoleLabel(locale, id)), id] as const,
    )),
  ];

  it('covers every page id with a taxonomy entry', () => {
    const known = new Set(PROFESSION_TAXONOMY.map((entry) => entry.id));
    expect(ALL_CANTON_PROFESSION_IDS.filter((id) => !known.has(id))).toEqual([]);
  });

  it.each(professionPages)('widens "%s" to the synonyms of %s', (keyword, id) => {
    expect(expand(keyword)).toEqual(expect.arrayContaining(aliasesOf(id)));
  });

  // Sector pages: the profession each one names (care homes are a sector, not one).
  const SECTOR_PAGE_IDS: Record<string, string> = {
    infermiere: 'infermiere',
    educatore: 'educatore',
    autista: 'autista',
    receptionist: 'receptionist',
    pasticciere: 'pasticcere',
  };
  const sectorRows = localeLiterals(pluginSource('jobSectorPagesPlugin.ts'), /^\s*alertKeyword: \{ it:/)
    .filter(([it]) => it !== 'case anziani');

  it.each(sectorRows)('widens the sector page words %s / %s / %s / %s', (...words) => {
    const id = SECTOR_PAGE_IDS[words[0]];
    expect(id).toBeDefined();
    for (const word of words) expect(expand(word)).toEqual(expect.arrayContaining(aliasesOf(id)));
  });

  const [nurses, oss, healthcare] = localeLiterals(
    pluginSource('nursingLandingsPlugin.ts'),
    /^\s*(nurses|oss|'healthcare-ticino'): \{ it: '[^']+', en: '[^']+', de: '[^']+', fr: '[^']+' \},$/,
  );

  it('widens the nursing page words', () => {
    for (const word of nurses) expect(expand(word)).toEqual(expect.arrayContaining(aliasesOf('infermiere')));
    const [it, en, de, fr] = oss;
    for (const word of [it, en]) expect(expand(word)).toEqual(expect.arrayContaining(aliasesOf('oss')));
    for (const word of [de, fr]) expect(expand(word)).toEqual(expect.arrayContaining(aliasesOf('assistente-cura')));
  });

  it('keeps the healthcare page words away from the plumber', () => {
    expect(healthcare[0]).toBe('sanità');
    for (const word of [...healthcare, 'sanita', 'sanità Ticino']) {
      for (const alias of PLUMBER) expect(expand(word)).not.toContain(alias);
    }
  });

  it('keeps "sanitario" for who is looking for a plumber', () => {
    expect(expand('sanitario')).toEqual(expect.arrayContaining(aliasesOf('idraulico')));
    expect(expand('installatore sanitario')).toEqual(expect.arrayContaining(aliasesOf('idraulico')));
  });

  it.each(['healthcare-assistant', 'assistant-soins', 'Fachperson Gesundheit', 'worker', 'Industriearbeiter'])(
    'does not widen "%s" to a word hidden inside ordinary ones',
    (keyword) => {
      for (const alias of EMBEDDED) expect(expand(keyword)).not.toContain(alias);
    },
  );

  it('leaves the expansion of already known keywords as it was', () => {
    expect(expand('operatore socio sanitario')).toContain('oss');
    expect(expand('operaio')).toContain('arbeiter');
  });

  it('reads generic extra names only as the whole keyword', () => {
    expect(expand('social worker')).not.toContain('operaio');
    expect(expand('case worker')).not.toContain('operaio');
    expect(expand('law clerk')).not.toContain('impiegato');
    expect(expand('worker 100% w/m/d')).toContain('operaio');
  });
});

describe('profession names through the alert matcher', () => {
  const job = (title: string, extra: Record<string, unknown> = {}) => ({
    id: title, title, titleByLocale: {}, description: '', canton: 'BE', location: 'Bern', ...extra,
  });
  const matches = (keyword: string, candidate: object) => scoreJobForAlert(
    candidate, buildAlertProfile({ keywords: [keyword] }),
  ) > 0;

  it.each([
    ['Krankenpfleger', 'Dipl. Pflegefachperson HF'],
    ['infermiere', 'Krankenpfleger 80%'],
    ['Erzieher', 'Educatore di scuola dell’infanzia'],
    ['logopaede', 'Logopädin 60%'],
    ['ernaehrungsberater', 'Ernährungsberaterin'],
    ['healthcare-assistant', 'Operatrice sociosanitaria'],
    ['employé', 'Impiegata di commercio'],
  ])('a "%s" alert finds "%s"', (keyword, title) => {
    expect(matches(keyword, job(title))).toBe(true);
  });

  it('a "sanità" alert finds healthcare listings and not plumbers', () => {
    expect(matches('sanità', job('Farmacista', { category: 'healthcare' }))).toBe(true);
    expect(matches('sanità', job('Installatore sanitario'))).toBe(false);
    expect(matches('sanitario', job('Installatore sanitario'))).toBe(true);
  });
});
