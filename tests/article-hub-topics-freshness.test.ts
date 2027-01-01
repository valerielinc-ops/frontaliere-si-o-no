import { describe, expect, it } from 'vitest';
import { topicIndexCountProblem } from '../scripts/check-article-hub-landings.mjs';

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
});
