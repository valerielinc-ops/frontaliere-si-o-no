/**
 * Due spec con la stessa pagina di partenza pubblicano gli stessi annunci. Il
 * candidato per sede (`datore@localita`) ne generava uno per ogni sede dello
 * stesso sito.
 */
import { describe, expect, it } from 'vitest';
import { createSourceClaims, onePerSource, specSourceKey } from '../scripts/lib/prospector/spec-source.mjs';
import { evaluatePromotion, selectForPromotion } from '../scripts/lib/prospector/promotion-gate.mjs';

const LISTING = 'https://www.example-agenzia.ch/offerte/';

const candidate = (over: Record<string, unknown> = {}) => ({
  key: 'example-agenzia@lugano',
  status: 'promoted',
  name: 'Example Agenzia SA',
  crawlerKey: 'example-agenzia-ch',
  mode: 'template',
  qualityContractVersion: 3,
  vacancyCount: 13,
  validationHistory: [15, 17].map((day) => ({
    at: `2026-09-${day}T10:00:00Z`,
    qualityContractVersion: 3,
    verdict: 'good',
    score: 1,
    sampled: 4,
    reachableRate: 1,
    titleMatchRate: 1,
    contentfulRate: 1,
    locationSourceRate: 1,
    distinctRate: 1,
    jobLikeRate: 1,
    jobLikeEvidenceRate: 1,
    employerIdentityRate: 1,
    employerIdentityMismatchCount: 0,
    logoFound: true,
    vacancyCount: 13,
  })),
  ...over,
});

describe('fonte di uno spec', () => {
  it('ignores scheme, www, trailing slash and seed order, keeps the query', () => {
    const key = specSourceKey({ seedUrls: [LISTING, 'https://example-agenzia.ch/de/'] });
    expect(specSourceKey({ seedUrls: ['http://example-agenzia.ch/de', 'https://example-agenzia.ch/offerte'] })).toBe(key);
    expect(specSourceKey({ seedUrls: ['https://portale.example.ch/jobs?tenant=a'] }))
      .not.toBe(specSourceKey({ seedUrls: ['https://portale.example.ch/jobs?tenant=b'] }));
    expect(specSourceKey({ seedUrls: ['non un indirizzo'] })).toBe('');
    expect(specSourceKey(null)).toBe('');
  });

  it('holds a twin only while the first crawler claims the listing', () => {
    const claims = createSourceClaims();
    claims.claim({ seedUrls: [LISTING], candidateKey: 'example-agenzia@lugano' }, 'example-agenzia-ch');
    const spec = { seedUrls: [LISTING] };
    expect(claims.twinOf(spec, { key: 'example-agenzia@locarno' })).toBe('example-agenzia-ch');
    // Il proprio spec, risintetizzato, non e' un doppione.
    expect(claims.twinOf(spec, { key: 'example-agenzia@lugano' })).toBe('');
    expect(claims.twinOf(spec, { key: 'altro', crawlerKey: 'example-agenzia-ch' })).toBe('');
    expect(claims.holds('example-agenzia-ch')).toBe(true);
    // Sparito il primo (spec non piu' rivendicato), il gemello torna in coda.
    expect(createSourceClaims().holds('example-agenzia-ch')).toBe(false);
  });

  it('blocks a candidate whose listing a production crawler already reads', () => {
    const sourceKeyFor = () => specSourceKey({ seedUrls: [LISTING] });
    expect(evaluatePromotion(candidate()).passed).toBe(true);

    const res = evaluatePromotion(candidate(), {
      sourceKeyFor,
      sourceOwners: new Map([[sourceKeyFor(), 'example-agenzia']]),
    });
    expect(res.passed).toBe(false);
    expect(res.checks.sourceFree).toBe(false);
    expect(res.reasons.join(' ')).toContain('example-agenzia');
  });

  it('promotes one crawler per listing out of the twins of a single run', () => {
    const twins = [
      candidate(),
      candidate({ key: 'example-agenzia@locarno', crawlerKey: 'example-agenzia-ch-2' }),
      candidate({ key: 'altro-datore@chiasso', crawlerKey: 'altro-datore-ch' }),
    ];
    const { promotable, blocked, capped } = selectForPromotion(twins, {
      sourceKeyFor: (key: string) => specSourceKey({
        seedUrls: [key.startsWith('example') ? LISTING : 'https://www.altro-datore.ch/jobs'],
      }),
    });
    expect(promotable.map((c) => c.crawlerKey).sort()).toHaveLength(2);
    expect(promotable.filter((c) => c.crawlerKey.startsWith('example'))).toHaveLength(1);
    expect(blocked).toHaveLength(1);
    expect(blocked[0].checks.sourceFree).toBe(false);
    expect(capped).toBe(0);
  });
});

describe('one spec per source in VALIDATE', () => {
  const spec = (companyKey: string, url = LISTING) => ({ companyKey, seedUrls: [url] });
  const rows: Record<string, { status: string; validationHistory?: { at: string; verdict: string }[] }> = {
    'a-nuovo': { status: 'synthesized' },
    'b-buono': { status: 'validated', validationHistory: [{ at: '2026-10-02T00:00:00Z', verdict: 'good' }] },
    'c-promosso': { status: 'promoted' },
    'd-vecchio': { status: 'validated', validationHistory: [{ at: '2026-10-01T00:00:00Z', verdict: 'weak' }] },
    'e-debole': { status: 'validated', validationHistory: [{ at: '2026-10-05T00:00:00Z', verdict: 'weak' }] },
  };
  const candidateFor = (item: { companyKey: string }) => rows[item.companyKey];
  const keys = (specs: { companyKey: string }[]) => specs.map((item) => item.companyKey);

  it('keeps the promoted one, then the good one, then the longest waiting', () => {
    const all = Object.keys(rows).map((key) => spec(key));
    expect(keys(onePerSource(all, { candidateFor }))).toEqual(['c-promosso']);
    expect(keys(onePerSource(all.filter((s) => s.companyKey !== 'c-promosso'), { candidateFor }))).toEqual(['b-buono']);
    expect(keys(onePerSource([spec('e-debole'), spec('d-vecchio')], { candidateFor }))).toEqual(['d-vecchio']);
  });

  it('lets the twin run while the representative is in backoff', () => {
    const chosen = onePerSource([spec('b-buono'), spec('d-vecchio')], {
      candidateFor, isDue: (item) => item.companyKey !== 'b-buono',
    });
    expect(keys(chosen)).toEqual(['d-vecchio']);
  });

  it('skips a source read in production, except to clear a promoted candidate', () => {
    const sourceOwners = new Map([[specSourceKey(spec('x')), 'x-in-produzione']]);
    expect(keys(onePerSource([spec('b-buono'), spec('c-promosso')], { candidateFor, sourceOwners })))
      .toEqual(['c-promosso']);
  });

  it('never merges different pages or specs without a readable source', () => {
    const specs = [spec('a-nuovo'), spec('b-buono', LISTING + '?sede=2'), { companyKey: 'd-vecchio', seedUrls: [] }];
    expect(keys(onePerSource(specs, { candidateFor }))).toEqual(['a-nuovo', 'b-buono', 'd-vecchio']);
  });
});
