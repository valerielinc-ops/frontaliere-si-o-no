import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { NO_DESC_FILLER_META } from '../packages/articles/engine/shared/descriptionFiller';
import { showsNewsBanner } from '../services/newsBanner';

const pageOf = (tragicId: string | null) => ({
  querySelector: (selector: string) => (
    tragicId !== null && selector === `meta[name="${NO_DESC_FILLER_META}"]`
      ? { getAttribute: () => tragicId }
      : null
  ),
});

describe('riquadro «Notizia di attualità»', () => {
  it('invita alle guide solo dalle notizie', () => {
    expect(showsNewsBanner({ id: 'a', category: 'novita' }, pageOf(null))).toBe(true);
    expect(showsNewsBanner({ id: 'a', category: 'fisco' }, pageOf(null))).toBe(false);
  });

  it('tace sulle notizie di morte e violenza, secondo il verdetto scritto dalla build', () => {
    expect(showsNewsBanner({ id: 'incidente', category: 'novita' }, pageOf('incidente'))).toBe(false);
    // Il verdetto vale per la pagina che lo porta, non per l'articolo aperto dopo.
    expect(showsNewsBanner({ id: 'altro', category: 'novita' }, pageOf('incidente'))).toBe(true);
  });

  it("l'articolo usa questa regola", () => {
    const view = fs.readFileSync(new URL('../components/community/BlogArticles.tsx', import.meta.url), 'utf8');
    expect(view).toMatch(/showsNewsBanner\(article\) && \(/);
    expect(view.match(/blog\.newsBanner\.desc/g)).toHaveLength(1);
  });
});
