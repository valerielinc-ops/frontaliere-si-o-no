import { describe, expect, it, vi } from 'vitest';
import { checkYearRollover, inspectPage } from '../scripts/check-year-rollover.mjs';

const YEAR = 2042;
const START = new Date(Date.UTC(YEAR, 0, 2, 12));
const OLD = YEAR - 1;
const SITE = 'https://frontaliereticino.ch';
const PILLAR = '/tasse-e-pensione/simula-terzo-pilastro/';
const links = ['de', 'fr', 'en'].map((lang) => `<link href="${SITE}/${lang}/test/" rel=alternate hreflang=${lang}>`).join('');
const html = (title: number, h1 = title, body = '', alternates = links) =>
  `<html><head><title>Guida ${title}</title><meta content="Guida fiscale ${title}" name=description>${alternates}</head>
  <body><h1>Guida ${h1}</h1>${body}</body></html>`;

function fixture({ unavailable = [] as string[], dataYear = YEAR } = {}) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (unavailable.includes(url)) throw new DOMException('Tempo scaduto', 'TimeoutError');
    if (url.startsWith('https://cdn.')) return Response.json({ year: dataYear });
    return new Response(html(YEAR, YEAR, '<p>CHF 7’777</p>'));
  });
}

describe('monitor di gennaio', () => {
  it('riconosce pagina aggiornata, vecchia e confronto tra due anni', () => {
    expect(inspectPage(html(YEAR), YEAR).reasons).toEqual([]);
    expect(inspectPage(html(OLD), YEAR).reasons).toEqual([`title, H1 o description citano ${OLD} senza ${YEAR}`]);
    expect(inspectPage(html(OLD, YEAR), YEAR).reasons).toEqual([]);
    expect(inspectPage(html(OLD, OLD, `<p>${YEAR}</p>`), YEAR).reasons).toHaveLength(1);
  });

  it.each(['7.777', "7'777", '7’777', '7 777', '7&nbsp;777', '7 777', '7,777', '7777'])(
    'riconosce il separatore in %s',
    (amount) => expect(inspectPage(html(YEAR, YEAR, `<p>CHF ${amount}</p>`), YEAR, 7777).reasons).toEqual([]),
  );

  it('non trova gli importi nei soli script o come sottostringa di numeri più grandi', () => {
    const content = '<script type="application/ld+json">{"amount":7777}</script><p>CHF 17.777</p><p>CHF 7.777.000</p>';
    expect(inspectPage(html(YEAR, YEAR, content), YEAR, 7777).reasons).toHaveLength(1);
  });

  it.each([
    new Date(Date.UTC(OLD, 11, 31, 22, 59)),
    new Date(Date.UTC(OLD, 11, 31, 23)),
    new Date(START.getTime() - 1),
  ])('prima della soglia non legge dati locali e non fa richieste (%s)', async (now) => {
    const fetchImpl = fixture();
    const loadPensionEdition = vi.fn();
    expect(await checkYearRollover({ now, fetchImpl, loadPensionEdition })).toMatchObject({
      status: 'too-early',
      report: expect.stringContaining('Troppo presto'),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(loadPensionEdition).not.toHaveBeenCalled();
  });

  it('legge i quattro URL puliti e tutti i dataset dalla soglia esatta', async () => {
    const fetchImpl = fixture();
    const loadPensionEdition = vi.fn(() => ({ year: YEAR, federal: { pillar3a: { maxWithLppCHF: 7777 } } }));
    const outcome = await checkYearRollover({ now: START, fetchImpl, paths: [PILLAR], pauseMs: 0, loadPensionEdition });
    expect(outcome).toMatchObject({ status: 'ok', insufficientCoverage: false });
    expect(loadPensionEdition).toHaveBeenCalledWith(YEAR);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      SITE + PILLAR,
      ...['de', 'fr', 'en'].map((lang) => `${SITE}/${lang}/test/`),
      `https://cdn.frontaliereticino.ch/data/health-premiums/${YEAR}.json`,
      `https://cdn.frontaliereticino.ch/data/health-premiums-eu/${YEAR}.json`,
      'https://cdn.frontaliereticino.ch/data/pension-parameters/latest.json',
    ]);
    expect(fetchImpl.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal && init.redirect === 'manual')).toBe(true);
  });

  it('accetta esattamente tre quarti ma fallisce se mancano due pagine su quattro', async () => {
    const options = { now: START, paths: ['/'], pauseMs: 0, loadPensionEdition: () => null };
    const failed = [`${SITE}/de/test/`, `${SITE}/fr/test/`];
    expect(await checkYearRollover({ ...options, fetchImpl: fixture({ unavailable: failed.slice(0, 1) }) }))
      .toMatchObject({ status: 'ok', insufficientCoverage: false, report: expect.stringContaining('3/4') });
    expect(await checkYearRollover({ ...options, fetchImpl: fixture({ unavailable: failed }) }))
      .toMatchObject({ status: 'error', insufficientCoverage: true, report: expect.stringContaining('2/4') });
  });

  it('conserva l’allarme se mancano le cifre locali, i dataset sono vecchi e la copertura è insufficiente', async () => {
    const result = await checkYearRollover({
      now: START,
      paths: [PILLAR],
      loadPensionEdition: () => ({ year: OLD, federal: { pillar3a: { maxWithLppCHF: 7777 } } }),
      fetchImpl: fixture({ unavailable: [SITE + PILLAR], dataYear: OLD }),
      pauseMs: 0,
    });
    expect(result).toMatchObject({ status: 'alarm', insufficientCoverage: true });
    expect(result.report).toContain(`Edizione previdenziale ${YEAR} assente`);
    expect(result.report).toContain(`health-premiums-eu/${YEAR}.json — il dataset non dichiara`);
    expect(result.report).toContain('pension-parameters/latest.json — il dataset non dichiara');
  });

  it('non segue hreflang esterni, con query, di un’altra lingua o ambigui', async () => {
    const alternatives =
      '<link href="https://example.invalid/de/test/" rel=alternate hreflang=de>' +
      '<link href="/fr/test/?v=1" rel=alternate hreflang=fr>' +
      '<link href="/de/test/" rel=alternate hreflang=en>' +
      '<link href="/en/test/" rel=alternate hreflang=en>' +
      '<link href="/en/conflict/" rel=alternate hreflang=en>';
    const fetchImpl = vi.fn(async (url: string) => url.startsWith('https://cdn.')
      ? Response.json({ year: YEAR })
      : new Response(html(YEAR, YEAR, '', alternatives)));
    const result = await checkYearRollover({ now: START, paths: ['/'], pauseMs: 0, fetchImpl, loadPensionEdition: () => null });
    expect(result).toMatchObject({ status: 'error', insufficientCoverage: true, report: expect.stringContaining('1/4') });
    expect(fetchImpl.mock.calls.filter(([url]) => !url.startsWith('https://cdn.'))).toEqual([[SITE + '/', expect.anything()]]);
  });
});
