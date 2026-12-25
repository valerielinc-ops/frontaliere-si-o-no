import { describe, expect, it } from 'vitest';

import { SlugPartIndex } from '../build-plugins/shared/slugPartIndex';

const escaped = (slug: string) => slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** What the index replaces: every slug of the list tried in order. */
const scan = {
  firstBounded: (slugs: string[], text: string, from: number) => slugs.findIndex((slug, i) => i >= from && new RegExp(`(?:^|-)${escaped(slug)}(?:-|$)`).test(text)),
  firstInside: (slugs: string[], text: string, from: number) => slugs.findIndex((slug, i) => i >= from && text.includes(`-${slug}-`)),
  firstSuffix: (slugs: string[], text: string, from: number) => slugs.findIndex((slug, i) => i >= from && text.endsWith(slug)),
};

describe('SlugPartIndex', () => {
  it('matches whole words, and the first slug of the list wins', () => {
    const slugs = ['a-group', 'prada-group', 'prada', 'lugano', 'riva-san-vitale'];
    const index = new SlugPartIndex(slugs);
    expect(index.firstBounded('commesso-prada-group-lugano')).toBe(1);
    expect(index.firstBounded('prada-commesso')).toBe(2);
    expect(index.firstBounded('commesso-pradaccio')).toBe(-1);
    expect(index.firstInside('prada-lugano-commesso')).toBe(3);
    expect(index.firstInside('lugano-commesso')).toBe(-1);
    expect(index.firstSuffix('cuoco-riva-san-vitale')).toBe(4);
    // A suffix is not a word: that is how the places were always compared.
    expect(index.firstSuffix('cuoco-castellugano')).toBe(3);
    expect(index.firstSuffix('cuoco-lugano', 4)).toBe(-1);
  });

  it('finds what trying every slug finds, also with repeated, empty and unusual slugs', () => {
    let seed = 11;
    const random = (n: number) => { seed = (seed * 48271) % 0x7fffffff; return Math.floor((seed / 0x7fffffff) * n); };
    const words = ['a', 'b', 'ab', 'group', 'san', 'zürich', '', '-', 'c.d', 'x+'];
    const text = (max: number) => Array.from({ length: random(max + 1) }, () => words[random(words.length)]).join('-');
    for (let round = 0; round < 400; round++) {
      const slugs = Array.from({ length: 12 }, () => text(3));
      const index = new SlugPartIndex(slugs);
      for (let i = 0; i < 25; i++) {
        const value = text(7);
        const from = random(6);
        for (const method of ['firstBounded', 'firstInside', 'firstSuffix'] as const) {
          expect(index[method](value, from), JSON.stringify({ method, slugs, value, from })).toBe(scan[method](slugs, value, from));
        }
      }
    }
  });
});
