// The gate behind these helpers was verified once, by aiming it at a live
// defect: it named the six articles a browser was dropping. Then production
// healed and that check stopped being reproducible — a gate whose correctness
// cannot be re-established on demand decays into decoration. These pin the
// three decisions that actually decide its verdict.
import { describe, it, expect } from 'vitest';
import {
  renderedSlugs, idsInRegistryChunk, registryArticleCountInChunk, newestDateInRegistryChunk,
  slugRegistryInChunk, reverseSlugRegistry,
  missingFromClient, divergentSurfaces,
  divergenceVerdict,
} from '../scripts/lib/hydratedParity.mjs';

const card = (href: string) =>
  `<a href="${href}" aria-label="x" class="ssg-art-card"><h3>t</h3></a>`;

describe('renderedSlugs — only the grid, and only its cards', () => {
  const hub = '/articoli-frontaliere/';

  it('reads the cards the SSG wrote', () => {
    const html = `<div class="ssg-article-grid">${card('/articoli-frontaliere/uno-due-tre/')}${card('/articoli-frontaliere/quattro-cinque/')}</div>`;
    expect(renderedSlugs(html, hub).sort()).toEqual(['quattro-cinque', 'uno-due-tre']);
  });

  it('ignores article links outside a card — nav, footer, related rails', () => {
    const html = `<div class="ssg-article-grid">${card('/articoli-frontaliere/in-griglia/')}</div>`
      + '<a href="/articoli-frontaliere/nel-footer/">altro</a>';
    expect(renderedSlugs(html, hub)).toEqual(['in-griglia']);
  });

  it('does not care about attribute order', () => {
    const html = '<div class="ssg-article-grid"><a class="ssg-art-card" data-x="1" href="/articoli-frontaliere/ordine-diverso/">t</a></div>';
    expect(renderedSlugs(html, hub)).toEqual(['ordine-diverso']);
  });

  it('returns nothing when the grid is absent, so the caller can hard-fail', () => {
    // An empty set must never read as "nothing to compare, all good".
    expect(renderedSlugs('<html><body>no grid</body></html>', hub)).toEqual([]);
  });

  it('is locale-aware through the hub path', () => {
    const html = `<div class="ssg-article-grid">${card('/de/schweiz-artikel/ein-artikel-hier/')}</div>`;
    expect(renderedSlugs(html, '/de/schweiz-artikel/')).toEqual(['ein-artikel-hier']);
    expect(renderedSlugs(html, '/articoli-frontaliere/')).toEqual([]);
  });
});

describe('idsInRegistryChunk — ids out of minified JS', () => {
  it('reads every entry the bundler emitted', () => {
    const chunk = 'const u=[{id:"primo-articolo",category:"fiscale"},{id:"secondo",date:"2026"}];';
    expect([...idsInRegistryChunk(chunk)].sort()).toEqual(['primo-articolo', 'secondo']);
  });

  it('is total on junk', () => {
    expect(idsInRegistryChunk('').size).toBe(0);
    expect(idsInRegistryChunk(undefined as unknown as string).size).toBe(0);
  });

  it('counts rows even if a malformed bundle repeats an id', () => {
    expect(registryArticleCountInChunk('const a=[{id:"one"},{id:"one"}];')).toBe(2);
  });
});

describe('newestDateInRegistryChunk — publication boundary for the overlay window', () => {
  it('uses article publication dates and ignores updatedAt dates', () => {
    const chunk = 'const a=[{id:"older",date:"2026-01-02",updatedAt:"2026-12-30"},'
      + '{id:"newer",date:"2026-11-04"}];';
    expect(newestDateInRegistryChunk(chunk)).toBe('2026-11-04');
  });

  it('returns null when the registry exposes no article dates', () => {
    expect(newestDateInRegistryChunk('const a=[{id:"a"}];')).toBeNull();
  });
});

describe('slugRegistryInChunk — the live router is the handoff identity source', () => {
  it('reverses a localized slug when the publisher API has not caught up', () => {
    const registry = slugRegistryInChunk(
      'var n={"article-id":{it:"article-it",en:"article-en",de:"article-rückkehr",fr:"article-fr"}};',
    );
    const { reverse: deReverse, ambiguous } = reverseSlugRegistry(registry, 'de');
    expect(deReverse).toEqual({ 'article-rückkehr': 'article-id' });
    expect(missingFromClient(['article-rückkehr'], deReverse, new Set(['article-id']))).toEqual([]);
    expect(ambiguous).toEqual(new Set());
  });

  it('does not resolve an ambiguous live slug by choosing the first id', () => {
    const registry = slugRegistryInChunk(
      'var n={"one":{it:"one",en:"same-en",de:"one-de",fr:"one-fr"},"two":{it:"two",en:"same-en",de:"two-de",fr:"two-fr"}};',
    );
    const { reverse: enReverse, ambiguous } = reverseSlugRegistry(registry, 'en');
    expect(enReverse).toEqual({});
    expect(ambiguous).toEqual(new Set(['same-en']));
    expect(missingFromClient(['same-en'], enReverse, new Set(['one', 'two']))).toEqual(['same-en']);
  });
});

describe('missingFromClient — compares ids, never slugs', () => {
  // The trap this encodes: the URL slug and the registry id are different
  // strings on most evergreen articles and on every non-Italian URL. Comparing
  // them directly reports a healthy corpus as broken, which is exactly what
  // sent an earlier investigation after the wrong cause.
  const reverse = { 'stipendio-netto-frontaliere-2026': 'stipendio-netto-2026' };

  it('resolves the slug to its id before deciding', () => {
    const client = new Set(['stipendio-netto-2026']);
    expect(missingFromClient(['stipendio-netto-frontaliere-2026'], reverse, client)).toEqual([]);
  });

  it('reports the article when the client really lacks it, naming both', () => {
    const out = missingFromClient(['stipendio-netto-frontaliere-2026'], reverse, new Set());
    expect(out).toEqual(['stipendio-netto-frontaliere-2026 (id: stipendio-netto-2026)']);
  });

  it('treats an id-shaped URL as its own id', () => {
    expect(missingFromClient(['caso-delmastro-protesta-avs'], {}, new Set(['caso-delmastro-protesta-avs']))).toEqual([]);
    expect(missingFromClient(['caso-delmastro-protesta-avs'], {}, new Set())).toEqual(['caso-delmastro-protesta-avs']);
  });

  it('keeps an ambiguous slug unresolved even when its text is a client id', () => {
    expect(missingFromClient(
      ['slug-duplicato'],
      {},
      new Set(['slug-duplicato']),
      new Set(['slug-duplicato']),
    )).toEqual(['slug-duplicato']);
  });
});

describe('divergentSurfaces — the edge answering two ways', () => {
  it('flags a surface whose Origin copy is older than its bare copy', () => {
    const out = divergentSurfaces({
      'https://cdn/assets/App.js': {
        withOrigin: 'Wed, 05 Aug 2026 20:48:17 GMT',
        withoutOrigin: 'Thu, 06 Aug 2026 06:23:27 GMT',
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0].url).toContain('App.js');
  });

  it('says nothing when the two agree', () => {
    expect(divergentSurfaces({ u: { withOrigin: 'X', withoutOrigin: 'X' } })).toEqual([]);
  });

  it('does not invent divergence from a missing reading', () => {
    // A surface with no Last-Modified must not read as a mismatch.
    expect(divergentSurfaces({ u: { withOrigin: null, withoutOrigin: 'X' } })).toEqual([]);
    expect(divergentSurfaces({})).toEqual([]);
  });
});

describe('divergenceVerdict — the mechanism is not the outcome', () => {
  // This is the decision that cost #5279/#5280. Failing unconditionally on a
  // split edge made the gate red while every visitor saw a whole hub, and —
  // because the caller retries a red verdict 8× at 45s and this condition is
  // global and lives to the edge's max-age — turned 8 landings into ~44
  // minutes against a 15-minute job. It was cancelled before it could report.
  const split = [{ url: 'https://cdn/assets/blog-articles-data.js', withOrigin: 'A', withoutOrigin: 'B' }];

  it('warns when the overlay absorbed the stale chunk — the visitor lost nothing', () => {
    // Measured 2026-08-07: the browser's chunk was 18h old and lacked 9 of the
    // 100 rendered articles; the overlay supplied all 9.
    expect(divergenceVerdict({ divergent: split, missing: [] })).toBe('warn');
  });

  it('fails when an article was really lost — divergence is then the explanation', () => {
    expect(divergenceVerdict({ divergent: split, missing: ['frontalieri-ticino-aumento-2026'] })).toBe('fatal');
  });

  it('fails on demand, so the zone property can still be asserted directly', () => {
    expect(divergenceVerdict({ divergent: split, missing: [], strict: true })).toBe('fatal');
  });

  it('says nothing when the edge is not split, strict or not', () => {
    expect(divergenceVerdict({ divergent: [], missing: [], strict: true })).toBe('none');
    expect(divergenceVerdict({ divergent: [], missing: ['perso'] })).toBe('none');
  });

  it('is total on junk, so a probe that read nothing cannot fabricate a verdict', () => {
    expect(divergenceVerdict()).toBe('none');
    expect(divergenceVerdict({})).toBe('none');
  });
});
