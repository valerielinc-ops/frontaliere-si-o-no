/** The border-wait ranking while the latest week has too few verified readings. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

const state = vi.hoisted(() => ({ locale: 'it' }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  useLocale: () => [state.locale, () => {}],
}));
vi.mock('@/services/analytics', () => ({ Analytics: { trackChartInteraction: () => {} } }));

import InlineBorderWaitRanking from '@/components/blog/InlineBorderWaitRanking';
import { fetchBorderWaitRanking } from '@/services/borderWaitRankingService';
import { buildBorderWaitRankingArticle } from '../scripts/lib/border-wait-ranking-content.mjs';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const edition = (over: Record<string, unknown> = {}) => ({
  updatedAt: iso(1), windowDays: 7, waitQuality: 'live', weekStart: iso(8), weekEnd: iso(2),
  ranking: [
    { slug: 'gaggiolo', rank: 1, avgMinutes: 4, totalSamples: 40, trend: 'flat', deltaMinutes: 0 },
    { slug: 'ponte-tresa', rank: 2, avgMinutes: 16, totalSamples: 40, trend: 'worse', deltaMinutes: 12 },
  ],
  funFacts: null, movers: null, ...over,
});
const answer = (body: unknown, ok = true) => {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => body }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

beforeEach(() => { state.locale = 'it'; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('border-wait ranking service', () => {
  it('reads the edition the corpus publishes, not the abandoned copy under /data/', async () => {
    const fetchMock = answer(edition());
    expect(await fetchBorderWaitRanking()).toMatchObject({ weekEnd: iso(2) });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/articles-api\/border-wait-ranking\.json$/));
  });

  it('tells a suspended ranking from one that cannot be read', async () => {
    answer(edition({ suspended: true }));
    expect(await fetchBorderWaitRanking()).toBe('suspended');
    answer(edition({ waitQuality: undefined, weekEnd: iso(17) }));
    expect(await fetchBorderWaitRanking()).toBe('suspended');
    answer(edition({ weekEnd: iso(17) }));
    expect(await fetchBorderWaitRanking()).toBeNull();
    answer(null, false);
    expect(await fetchBorderWaitRanking()).toBeNull();
  });
});

describe('box inside the article', () => {
  it.each([
    ['it', 'Classifica sospesa: poche letture verificate'],
    ['en', 'Ranking suspended: too few verified readings'],
    ['de', 'Rangliste ausgesetzt: zu wenige geprüfte Messungen'],
    ['fr', 'Classement suspendu : trop peu de mesures vérifiées'],
  ])('says it is suspended and links the current waits (%s)', async (locale, title) => {
    state.locale = locale;
    answer(edition({ suspended: true }));
    render(<InlineBorderWaitRanking />);
    const box = await screen.findByTestId('inline-border-wait-ranking-suspended');
    expect(box.textContent).toContain(title);
    expect(box.querySelector('a')?.getAttribute('href')).toMatch(/^\//);
  });

  it('keeps the generic message for a failed request', async () => {
    answer(null, false);
    render(<InlineBorderWaitRanking />);
    expect((await screen.findByTestId('inline-border-wait-ranking-error')).textContent).toContain('Riprova più tardi');
  });
});

describe('text of the suspended article', () => {
  const build = (over: Record<string, unknown> = {}) => buildBorderWaitRankingArticle({
    ranking: edition().ranking, trend: {}, funFacts: null, weekStart: '2026-11-30', weekEnd: '2026-12-06',
    todayIso: '2026-12-23', suspended: true, ...over,
  } as unknown as Parameters<typeof buildBorderWaitRankingArticle>[0]);

  it('dates the old numbers and never presents them as this week', () => {
    const { content } = build() as { content: Record<string, { body1: string; body2: string; body4: string; faq: { a: string }[] }> };
    const page = [content.it.body1, content.it.body2, content.it.body4, ...content.it.faq.map(({ a }) => a)].join('\n');
    expect(content.it.body1).toContain('Classifica sospesa: poche letture verificate');
    expect(content.it.faq[0].a).toContain('30 novembre 2026 – 6 dicembre 2026');
    expect(page).not.toMatch(/questa settimana|settimana scorsa|ultimi 7 giorni/i);
    expect(content.it.body1).not.toContain('prima che cominciassimo a verificare');
  });

  it('says when the edition predates the verified readings, and refuses one without its week', () => {
    const { content } = build({ verified: false }) as { content: Record<string, { body1: string }> };
    expect(content.it.body1).toContain('prima che cominciassimo a verificare ogni lettura');
    expect(() => build({ weekEnd: undefined })).toThrow(/last published edition/);
  });
});
