import { expect, it } from 'vitest';

import body from '../packages/articles/content/blog-body/it/netto-single-paga-ticino-2026';
import { validateScriptFacts } from '../scripts/lib/social-explainer-facts.mjs';
import { buildArticleSource, tidyForDisplay, withHook } from '../scripts/lib/social-explainer-script-article.mjs';
import example from './fixtures/social-explainer-article-run-50174480965.json';

it('normalizes text in nested card fields and preserves structured values', () => {
  const show = {
    title: 'Aliquota 1.1%',
    lines: ['2.5 CHF', 'Distanza 2.5 km', 'Misura 0.125 kg', '2.5CHF'],
    note: 'Tetto CHF 148200',
    rows: [{ text: 'Aliquota 1.1%, cap CHF 148200' }],
    items: ['148200 franchi', '€ 148200', '148200 euro', '148200 EUR'],
    value: 5.3,
  };
  const expected = {
    title: 'Aliquota 1,1%',
    lines: ['2,5 CHF', 'Distanza 2,5 km', 'Misura 0,125 kg', '2,5CHF'],
    note: 'Tetto CHF 148.200',
    rows: [{ text: 'Aliquota 1,1%, cap CHF 148.200' }],
    items: ['148.200 franchi', '€ 148.200', '148.200 euro', '148.200 EUR'],
    value: 5.3,
  };
  expect(tidyForDisplay(show)).toEqual(expected);
  expect(tidyForDisplay(expected)).toEqual(expected);
});

it('preserves years, dates, times, versions, article numbers, codes and Italian numbers', () => {
  const lines = [
    'Anni 2024 e 2026',
    'Date 16.12 e 1.1.2024',
    'Orari 18.30 e 18:30',
    'Versione 2.5 e v2.5.1',
    'Versione 2.5 CHF',
    'Art. 12345 e articolo 9a',
    'Codici 730, B2, A2, ZH148200 e B2.5 (CHF 148200B)',
    'CAP 20100',
    '1,1%, 2,5 CHF, 1.250 CHF, CHF 148.200 e € 148.200,50',
  ];
  expect(tidyForDisplay(lines)).toEqual(lines);
});

it('formats a replacement hook card while keeping its spoken wording', () => {
  const hook = 'Aliquota 1.1%, tetto CHF 148200';
  const swapped = withHook(example, [hook], 0)!;
  expect(swapped.scenes[0].say).toBe(hook);
  expect(swapped.scenes[0].show.title).toBe('Aliquota 1,1%, tetto CHF 148.200');
});

it('preserves the source facts and the spoken text of the complete script from run 50174480965', () => {
  const translations = Object.fromEntries(Object.entries(body).map(([key, value]) => [key.split('.').at(-1), value]));
  const source = buildArticleSource({ translations })!;
  expect(source).toBeTruthy();
  const normalized = {
    ...example,
    scenes: example.scenes.map((scene) => ({ ...scene, show: tidyForDisplay(scene.show) })),
  };
  expect(normalized.scenes.map((scene) => scene.say)).toEqual(example.scenes.map((scene) => scene.say));
  expect(normalized.scenes[1].show.note).toBe('Aliquota 1,1%');
  expect(normalized.scenes[7].show.rows?.[1].text).toBe('Aliquota 1,1%, cap CHF 148.200');
  const before = validateScriptFacts(example, source.text);
  const after = validateScriptFacts(normalized, source.text);
  expect(before.errors).toEqual([]);
  expect(after).toEqual(before);
});
