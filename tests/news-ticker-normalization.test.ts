import { describe, expect, it } from 'vitest';
import { normalizeNewsTicker } from '../services/newsTicker';

const localized = { it: 'esempio', en: 'example', de: 'beispiel', fr: 'exemple' };
const article = {
  id: 'example',
  date: new Date().toISOString(),
  title: localized,
  slug: localized,
};

describe('normalizeNewsTicker', () => {
  it('accepts the legacy array and schema 1 envelope', () => {
    expect(normalizeNewsTicker([article])).toEqual([article]);
    expect(normalizeNewsTicker({ schema: 1, articles: [article] })).toEqual([article]);
  });

  it.each([
    null,
    [],
    { articles: [article] },
    { schema: 2, articles: [article] },
    { schema: 1, articles: {} },
    { schema: 1, articles: [article, { ...article, title: null }] },
    { schema: 1, articles: [{ ...article, slug: { it: 'esempio' } }] },
  ].map((payload) => ({ payload })))('rejects invalid payload $payload', ({ payload }) => {
    expect(normalizeNewsTicker(payload)).toBeNull();
  });
});
