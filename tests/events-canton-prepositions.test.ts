// @vitest-environment node
/**
 * The canton agendas are written for the Ticino and adapted by substitution.
 * They used to glue «à» and «in» to any canton: «Événements à Grisons», «Eventi
 * in Grigioni». Same rule as `canton-preposition-callers.test.ts`, on the pages.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DIGESTS, renderDigestPage, renderHubPage, renderOtherEventsPage } from '../build-plugins/eventsSeoPagesPlugin';
import { TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { CANTON_CODES, getCantonLabel } from '../services/cantonList';

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: Locale[] = ['it', 'en', 'de', 'fr'];
const distDir = mkdtempSync(path.join(tmpdir(), 'events-prepositions-'));
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const event = (canton: string, comune: string) => ({
  id: `${canton}-1`, title: 'Concerto di prova', startDate: day(3), endDate: day(3), category: 'musica',
  canton, comune, placeName: comune, url: 'https://example.test/evento', source: 'test',
});

function pagesFor(canton: string, locale: Locale): Record<string, string> {
  const events = [event(canton, 'Borgo')] as never;
  const common = { locale, canton, events, dateStamp: day(0), weekendDays: new Set<string>(), distDir };
  const byComune = new Map([['Borgo', events]]) as never;
  const loose = [event(canton, '')] as never;
  return {
    hub: renderHubPage({ ...common, byComune, otherEvents: loose }).html,
    other: renderOtherEventsPage({ ...common, events: loose }).html,
    ...Object.fromEntries(DIGESTS.map((def) => [def.key, renderDigestPage({ ...common, def }).html])),
  };
}

const visible = (html: string) => {
  const main = html.slice(html.indexOf('<h1'), html.indexOf('</main>') > 0 ? html.indexOf('</main>') : undefined);
  const head = [...html.matchAll(/<title>([^<]*)|<meta name="description" content="([^"]*)/g)].map((m) => m[1] ?? m[2]).join(' . ');
  return `${head} . ${main.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')}`.replace(/&#39;/g, "'").replace(/\s+/g, ' ');
};

/** Prepositions no canton agenda may put straight before the bare name. */
const WRONG: Partial<Record<Locale, (name: string) => string[]>> = {
  fr: (name) => ['à', 'de', ...(name === 'Valais' ? [] : ['en'])].map((word) => `${word} ${name}`),
  it: (name) => ['a', 'di', ...(['Vallese', 'Argovia', 'Turgovia', 'Appenzello Interno', 'Appenzello Esterno'].includes(name) ? [] : ['in'])].map((word) => `${word} ${name}`),
};

describe('canton agendas name the canton as the language wants', () => {
  const cantons = CANTON_CODES.filter((code) => code !== 'TI');

  it.each(LOCALES)('%s: no glued preposition and no cut title for any canton', (locale) => {
    const failures: string[] = [];
    for (const canton of cantons) {
      const name = getCantonLabel(canton, locale);
      for (const [page, html] of Object.entries(pagesFor(canton, locale))) {
        const text = visible(html);
        for (const form of WRONG[locale]?.(name) ?? []) {
          // «canton de Vaud» and «Canton …» are the right forms.
          if (new RegExp(`(?<!canton )(?<![\\p{L}'’-])${form}(?![\\p{L}-])`, 'u').test(text)) failures.push(`${canton} ${page}: ${form}`);
        }
        if (/\b1 (?:eventi|events|Anlässe|événements)(?!\p{L})/u.test(text)) failures.push(`${canton} ${page}: plural after 1`);
        const title = html.match(/<title>([^<]*)/)?.[1] ?? '';
        if (title.length > TITLE_MAX_CHARS || /…|\.\.\.$/.test(title)) failures.push(`${canton} ${page}: ${title}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('writes the forms readers know', () => {
    expect(visible(pagesFor('GR', 'fr').hub)).toContain('Événements aux Grisons, commune par commune');
    expect(visible(pagesFor('GR', 'it').hub)).toContain('Eventi nei Grigioni, comune per comune');
    expect(visible(pagesFor('ZH', 'fr').hub)).toContain('Événements dans le canton de Zurich, commune par commune');
    expect(visible(pagesFor('VS', 'de').hub)).toContain('Veranstaltungen im Wallis, Gemeinde für Gemeinde');
  });
});
