import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CROSS_SECTION_MAX_LINKS,
  CROSS_SECTION_MIN_SCORE,
  RELATED_TOTAL_MAX,
  pickCrossSectionRelated,
  tokenize,
  type CrossSectionCandidate,
  type CrossSectionSource,
} from '../packages/articles/engine/relatedArticlesIndex';
import {
  buildKeywordProfile,
  createContentKeywordMatcher,
  scoreSharedKeywords,
} from '../packages/articles/engine/shared/contentKeywordMatcher.mjs';
import { matchContentLinks } from '../packages/articles/engine/shared/contentLinkVocabulary.mjs';

const cantonSource: CrossSectionSource = {
  articleId: 'ti-1',
  section: 'canton-ti',
  locale: 'it',
  title: 'Cassa malati in Ticino: come scegliere la franchigia',
  excerpt: 'Premi e franchigia della cassa malati per chi lavora in Ticino.',
};

const national = (over: Partial<CrossSectionCandidate> & { title?: string; href?: string } = {}): CrossSectionCandidate => ({
  articleId: over.articleId ?? 'fr-1',
  section: over.section ?? 'frontaliere',
  datePub: over.datePub ?? '2026-11-20',
  indexable: over.indexable,
  locales: over.locales ?? {
    it: {
      title: over.title ?? 'Cassa malati frontalieri: la franchigia giusta nel 2027',
      excerpt: 'Premi, franchigia e cassa malati: come scegliere.',
      href: over.href ?? '/blog/cassa-malati-2027/',
    },
    en: {
      title: 'Health insurance: choosing the deductible in 2027',
      excerpt: 'Premiums and deductible explained for cross-border workers.',
      href: '/en/blog/health-insurance-2027/',
    },
  },
});

describe('pickCrossSectionRelated', () => {
  it('links a canton article to a pertinent national article by shared keyword', () => {
    const links = pickCrossSectionRelated(cantonSource, [national()]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ articleId: 'fr-1', section: 'frontaliere', href: '/blog/cassa-malati-2027/' });
    expect(links[0].shared).toContain('e:health');
    expect(links[0].score).toBeGreaterThanOrEqual(CROSS_SECTION_MIN_SCORE);
  });

  it('emits nothing when no candidate clears the relevance floor (never a filler)', () => {
    const offTopic = national({ title: 'Traffico ai valichi: code di sabato', href: '/blog/code/' });
    offTopic.locales.it!.excerpt = 'Le attese del fine settimana.';
    const siteWords = national({ articleId: 'fr-2', title: 'Frontalieri in Ticino: novita della settimana', href: '/blog/novita/' });
    expect(pickCrossSectionRelated(cantonSource, [offTopic, siteWords])).toEqual([]);
    expect(pickCrossSectionRelated(cantonSource, [])).toEqual([]);
  });

  it('does not count words that name the whole site as shared keywords', () => {
    const source = { ...cantonSource, title: 'Frontalieri Ticino Svizzera lavoro novita' };
    const cand = national({ title: 'Frontalieri Ticino Svizzera lavoro novita', href: '/blog/x/' });
    expect(pickCrossSectionRelated(source, [cand])).toEqual([]);
  });

  it('excludes noindex, non-canonical, same-section and external destinations', () => {
    expect(pickCrossSectionRelated(cantonSource, [national({ indexable: false })])).toEqual([]);
    const nonCanonical = national();
    nonCanonical.locales.it = { ...nonCanonical.locales.it!, canonical: '/blog/altra-pagina/' };
    expect(pickCrossSectionRelated(cantonSource, [nonCanonical])).toEqual([]);
    expect(pickCrossSectionRelated(cantonSource, [national({ section: 'canton-ti' })])).toEqual([]);
    expect(pickCrossSectionRelated(cantonSource, [national({ href: 'https://example.com/x/' })])).toEqual([]);
  });

  it('keeps the four languages coherent: same-locale version only', () => {
    const en = pickCrossSectionRelated(
      { ...cantonSource, locale: 'en', title: 'Health insurance in Ticino: choosing the deductible', excerpt: 'Premiums and deductible explained.' },
      [national()],
    );
    expect(en).toHaveLength(1);
    expect(en[0].href).toBe('/en/blog/health-insurance-2027/');
    expect(en[0].title).toMatch(/Health insurance/);
    expect(pickCrossSectionRelated({ ...cantonSource, locale: 'de', title: 'Krankenversicherung im Tessin: die Franchise' }, [national()])).toEqual([]);
  });

  it('caps links per article and takes at most one per target section', () => {
    const cands = [
      national({ articleId: 'a', href: '/blog/a/' }),
      national({ articleId: 'b', href: '/blog/b/', datePub: '2026-11-25' }),
      national({ articleId: 'c', section: 'svizzera', href: '/svizzera/c/' }),
      national({ articleId: 'd', section: 'canton-gr', href: '/gr/d/' }),
    ];
    const links = pickCrossSectionRelated(cantonSource, cands);
    expect(links.length).toBeLessThanOrEqual(CROSS_SECTION_MAX_LINKS);
    expect(new Set(links.map((l) => l.section)).size).toBe(links.length);
    expect(links.find((l) => l.section === 'frontaliere')?.articleId).toBe('b');
  });

  it('is deterministic whatever the input order', () => {
    const cands = [
      national({ articleId: 'a', href: '/blog/a/' }),
      national({ articleId: 'c', section: 'svizzera', href: '/svizzera/c/' }),
    ];
    expect(pickCrossSectionRelated(cantonSource, cands)).toEqual(pickCrossSectionRelated(cantonSource, [...cands].reverse()));
  });

  it('keeps total related items within the ceiling', () => {
    expect(RELATED_TOTAL_MAX).toBe(7);
    expect(CROSS_SECTION_MAX_LINKS).toBeLessThanOrEqual(2);
  });
});

const filler = (i: number, title: string): CrossSectionCandidate => ({
  articleId: `pool-${i}`,
  section: 'frontaliere',
  datePub: '2026-01-01',
  locales: { it: { title, href: `/blog/pool-${i}/` } },
});

describe('relevance: specific subject, not the skeleton of a templated title', () => {
  const jobs = ['ottico', 'piastrellista', 'elettricista', 'idraulico', 'falegname', 'muratore', 'cuoco', 'barista', 'cameriere',
    'infermiere', 'dentista', 'veterinario', 'architetto', 'geometra', 'meccanico', 'carrozziere', 'giardiniere', 'panettiere',
    'macellaio', 'parrucchiere'];
  const templated = jobs.map((job, i) => filler(i, `Lavorare come ${job} in Ticino: stipendio, requisiti e riconoscimento titolo`));
  const source = (job: string): CrossSectionSource => ({
    articleId: 'src', section: 'svizzera', locale: 'it',
    title: `Lavorare come ${job} in Ticino: stipendio, requisiti e riconoscimento titolo`,
    excerpt: 'Stipendio medio, permesso G e riconoscimento del titolo.',
  });

  it('does not link two articles that share only the words of a title model', () => {
    // the model words recur in 20 of the candidates: they are computed as template from the pool
    expect(pickCrossSectionRelated(source('tipografo'), templated)).toEqual([]);
    expect(pickCrossSectionRelated(source('ottico'), templated)).toEqual([]);
  });

  it('filters a title template repeated throughout a five-document locale pool', () => {
    expect(pickCrossSectionRelated(source('ottico'), templated.slice(0, 5))).toEqual([]);
  });

  it('filters five copies of the same headline when only the template is shared', () => {
    const copies = Array.from({ length: 5 }, (_, i) => filler(i, templated[0].locales.it!.title));
    expect(pickCrossSectionRelated(source('ottico'), copies)).toEqual([]);
  });

  it('requires evidence outside a repeated headline even with a shared title entity', () => {
    const copies = Array.from({ length: 5 }, (_, i) => national({
      articleId: `health-${i}`, href: `/blog/health-${i}/`,
    }));
    expect(pickCrossSectionRelated(cantonSource, copies)).toHaveLength(1);
    const sourceWithoutIndependentContext = { ...cantonSource, excerpt: cantonSource.title };
    expect(pickCrossSectionRelated(sourceWithoutIndependentContext, copies)).toEqual([]);
  });

  it('uses the same excerpt evidence for typographic variants of a repeated headline', () => {
    const copies = Array.from({ length: 5 }, (_, i) => national({
      articleId: `health-${i}`, href: `/blog/health-${i}/`,
      title: i === 0 ? 'Cassa malati frontalieri — la franchigia giusta  nel 2027!' : undefined,
    }));
    expect(pickCrossSectionRelated(cantonSource, copies)).toHaveLength(1);
    expect(pickCrossSectionRelated({ ...cantonSource, excerpt: cantonSource.title }, copies)).toEqual([]);
  });

  it('uses excerpt corroboration when a two-document pool filters shared context', () => {
    const source: CrossSectionSource = {
      articleId: 'src', section: 'svizzera', locale: 'it',
      title: 'Cassa malati in Ticino: scegliere la franchigia',
      excerpt: 'Rimborso e fisioterapia aiutano a confrontare i premi annuali.',
    };
    const reducedPool = [
      national({
        articleId: 'pool-health-1', section: 'frontaliere', href: '/blog/health-1/',
        title: 'Cassa malati frontalieri: franchigia e premio nel 2027',
      }),
      national({
        articleId: 'pool-health-2', section: 'canton-ti', href: '/blog/health-2/',
        title: 'Cassa malati in Ticino: confronto della franchigia',
      }),
    ];
    reducedPool[0].locales.it!.excerpt = 'Rimborso e fisioterapia per cure e premi annuali.';
    reducedPool[1].locales.it!.excerpt = 'Rimborso e fisioterapia durante le cure e il confronto dei premi.';

    const links = pickCrossSectionRelated(source, reducedPool);
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.articleId)).toEqual(expect.arrayContaining(['pool-health-1', 'pool-health-2']));
  });

  it('does not count a word covered by a title entity as independent excerpt evidence', () => {
    const copies = Array.from({ length: 5 }, (_, i) => national({
      articleId: `health-${i}`, href: `/blog/health-${i}/`,
      title: 'Cassa malati frontalieri: scegliere la franchigia assicurativa',
    }));
    for (const candidate of copies) candidate.locales.it!.excerpt = 'Cassa.';
    const src = { ...cantonSource, title: 'Cassa malati in Ticino: la franchigia assicurativa', excerpt: 'Cassa.' };
    expect(pickCrossSectionRelated(src, copies)).toEqual([]);
  });

  it('treats a shared subject in one document as evidence rather than a template', () => {
    const topic = 'Cassa malati: fisioterapia riabilitativa';
    const src = { ...cantonSource, title: topic, excerpt: undefined };
    expect(pickCrossSectionRelated(src, [filler(0, topic)]).map((link) => link.articleId)).toEqual(['pool-0']);
  });

  it('retains a subject shared by only part of a five-document locale pool', () => {
    const topic = 'Cassa malati: fisioterapia riabilitativa';
    const src = { ...cantonSource, title: topic, excerpt: undefined };
    const unrelated = templated.slice(0, 4);
    expect(pickCrossSectionRelated(src, [...unrelated, filler(99, topic)]).map((link) => link.articleId)).toEqual(['pool-99']);
  });

  it('retains the terms of a minority topic in the locale pool', () => {
    const topic = 'Cassa malati: fisioterapia riabilitativa';
    const cluster = Array.from({ length: 12 }, (_, i) => filler(i, topic));
    const unrelated = Array.from({ length: 188 }, (_, i) => filler(i + 12, `Viabilita stradale itinerario${i}`));
    const src = { ...cantonSource, title: topic, excerpt: undefined };
    expect(pickCrossSectionRelated(src, [...cluster, ...unrelated]).map((link) => link.articleId)).toEqual(['pool-0']);
  });

  it('filters a recurring title template even in a mixed locale pool', () => {
    const unrelated = Array.from({ length: 180 }, (_, i) => filler(i + 20, `Viabilita stradale itinerario${i}`));
    expect(pickCrossSectionRelated(source('ottico'), [...templated, ...unrelated])).toEqual([]);
  });

  it('preserves the stricter template cutoff at the scale of a published locale pool', () => {
    const model = templated.slice(0, 12);
    const unrelated = Array.from({ length: 3430 }, (_, i) => filler(i + 20, `Viabilita stradale itinerario${i}`));
    expect(pickCrossSectionRelated(source('ottico'), [...model, ...unrelated])).toEqual([]);
  });

  it('still links on a subject shared beyond the model', () => {
    const real = filler(99, 'Permesso G per apprendisti: tirocinio e permesso di lavoro in Ticino');
    real.locales.it!.excerpt = 'Apprendisti, tirocinio e permesso G.';
    const src: CrossSectionSource = { articleId: 'src', section: 'svizzera', locale: 'it',
      title: 'Apprendisti frontalieri: il permesso G per il tirocinio', excerpt: 'Il tirocinio con permesso G.' };
    const links = pickCrossSectionRelated(src, [...templated, real]);
    expect(links.map((l) => l.articleId)).toEqual(['pool-99']);
  });

  it('keeps an ambiguous alias out unless the context is pension-related', () => {
    const credit = national({ articleId: 'bank', title: "Crédit Agricole, l'Italia secondo pilastro della banca", href: '/blog/bank/' });
    const lpp = national({ articleId: 'lpp', title: 'Prelievo del secondo pilastro LPP per frontalieri: regole', href: '/blog/lpp/' });
    lpp.locales.it!.excerpt = 'Prelievo del capitale LPP e tassazione.';
    const src: CrossSectionSource = { articleId: 'src', section: 'svizzera', locale: 'it',
      title: 'Secondo pilastro LPP: guida al prelievo', excerpt: 'Prelievo del capitale LPP.' };
    expect(pickCrossSectionRelated(src, [credit]).map((l) => l.articleId)).toEqual([]);
    expect(pickCrossSectionRelated(src, [credit, lpp]).map((l) => l.articleId)).toEqual(['lpp']);
    const match = (title: string) => buildKeywordProfile({ title }, { match: matchContentLinks, locale: 'it', tokenize });
    expect(match("L'Italia secondo pilastro della banca").entities.has('pension')).toBe(false);
    expect(match('Il secondo pilastro LPP').entities.has('pension')).toBe(true);
  });

  it('needs more than one entity and one word: a lone shared token is not a link', () => {
    const lone = national({ title: 'Cassa malati: tutele per mamme', href: '/blog/lone/' });
    lone.locales.it!.excerpt = 'Informazioni varie.';
    const src = { ...cantonSource, title: 'Cassa malati e pensione: tutele', excerpt: 'Dettagli sulla scelta.' };
    expect(pickCrossSectionRelated(src, [lone])).toEqual([]);
  });
});

describe('cost: profiles are computed once per pool and locale', () => {
  it('serves a source from the inverted index in well under 20 ms', () => {
    const pool = Array.from({ length: 3000 }, (_, i) => filler(i, `Articolo numero ${i} su argomento${i % 400} e tema${i % 97}`));
    pool.push(national({ articleId: 'target' }));
    pickCrossSectionRelated(cantonSource, pool); // builds the index
    const started = performance.now();
    for (let i = 0; i < 50; i++) pickCrossSectionRelated({ ...cantonSource, articleId: `s${i}` }, pool);
    const perSource = (performance.now() - started) / 50;
    expect(perSource).toBeLessThan(20);
    expect(pickCrossSectionRelated(cantonSource, pool).map((l) => l.articleId)).toEqual(['target']);
  });
});

describe('keyword profile and score', () => {
  it('requires an anchor: a shared keyword visible in the target title', () => {
    const match = createContentKeywordMatcher([{ id: 'pension', aliases: { it: ['pensione'] } }]);
    const source = buildKeywordProfile({ title: 'La pensione in Svizzera' }, { match, locale: 'it', tokenize });
    const hidden = buildKeywordProfile({ title: 'Guida completa', excerpt: 'Tutto sulla pensione' }, { match, locale: 'it', tokenize });
    const result = scoreSharedKeywords(source, hidden);
    expect(result.shared).toContain('e:pension');
    expect(result.anchored).toBe(false);
  });

  it('caps loose token overlap so a long title cannot pass on words alone', () => {
    const t = 'ristrutturazione appartamento vecchio quartiere giardino terrazza';
    const a = buildKeywordProfile({ title: t }, { tokenize });
    const b = buildKeywordProfile({ title: t }, { tokenize });
    expect(scoreSharedKeywords(a, b).score).toBe(4);
  });
});

describe('render wiring', () => {
  const src = readFileSync(resolve(__dirname, '../packages/articles/engine/ogPagesPlugin.ts'), 'utf-8');
  it('takes the candidates as an explicit option and never imports the corpus', () => {
    expect(src).toMatch(/crossSectionCandidates\?: CrossSectionCandidate\[\]/);
    expect(src).not.toMatch(/from ['"][^'"]*frontaliere-articles/);
  });
  it('trims the same-section picks to the total ceiling', () => {
    expect(src).toMatch(/RELATED_TOTAL_MAX - \(hubItem \? 1 : 0\) - crossLinks\.length/);
  });
});
