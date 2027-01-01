import { describe, expect, it } from 'vitest';
import { recentArticleCount, topicIndexCountProblem } from '../scripts/check-article-hub-landings.mjs';

function tile(count: number, label = 'Articoli') {
  return `<div class="s-tlbl">${label}</div> <div class="s-tval">${count}</div>`;
}

describe('Freschezza degli indici degli argomenti', () => {
  it.each([[4546, 4656, 110], [2932, 3067, 135]])(
    'rileva l’indice fermo a %i articoli contro %i dell’API',
    (count, total, difference) => {
      expect(topicIndexCountProblem(tile(count), 'it', total, difference - 1)).toContain(`API: ${total}`);
      expect(topicIndexCountProblem(tile(count), 'it', total, difference)).toBeNull();
    },
  );

  it('legge il contatore localizzato e rifiuta quelli mancanti o duplicati', () => {
    expect(topicIndexCountProblem(tile(10, 'Artikel').replaceAll('"', ''), 'de', 10, 0)).toBeNull();
    expect(topicIndexCountProblem(tile(10, 'Themen'), 'de', 10, 0)).toMatch(/assente/);
    expect(topicIndexCountProblem(tile(10) + tile(10), 'it', 10, 0)).toMatch(/ambiguo/);
  });

  it('conta tra i recenti solo gli articoli con una data verificata nella finestra', () => {
    const now = Date.now();
    const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
    const count = (date: string) => recentArticleCount([{ id: 'esempio', date }], now - 48 * 3_600_000, now);
    expect(count(hoursAgo(3))).toBe(1);
    expect(count(hoursAgo(60))).toBe(0);
    // Il corpus lascia vuota una data storica che non si può verificare.
    expect(count('')).toBe(0);
    expect(() => count('ieri')).toThrow(/esempio/);
    expect(() => count('2026-11-31')).toThrow(/2026-11-31/);
    expect(() => count('2026-13-45')).toThrow(/2026-13-45/);
    expect(() => count('2026-02-30T08:00:00Z')).toThrow(/2026-02-30/);
    expect(recentArticleCount([{ id: 'esempio', date: '2026-11-30T23:30:00-05:00' }], Date.parse('2026-12-01T00:00:00Z'), Date.parse('2026-12-02T00:00:00Z'))).toBe(1);
  });
});
