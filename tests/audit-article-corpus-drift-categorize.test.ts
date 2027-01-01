import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertReportObserved,
  categorizeLocaleVerdicts,
  checkPage,
  compareArticle,
  selectSample,
} from '../scripts/audit-article-corpus-drift.mjs';

const title = "L'accordo & le novità";
const excerpt = "L'accordo cambia le regole e introduce nuove scadenze.";
const paragraph = "L'accordo prevede una verifica dei documenti prima della domanda.";
const record = { locale: 'it', meta: { title, excerpt }, translations: { body1: paragraph } };
// Titolo e descrizione si confrontano solo dove vengono dai testi pubblicati: in italiano no.
const english = { ...record, locale: 'en' };
const dates = { date: '2026-04-01', updatedAt: '2026-04-04' };
const url = 'https://example.test/articoli/accordo/';

function page({ description = excerpt, text = paragraph, related = 'Una guida', full = excerpt } = {}) {
  const schema = {
    '@type': 'NewsArticle', description: full,
    datePublished: '2026-04-01T00:00:00+01:00', dateModified: '2026-04-04',
  };
  return `<html lang="it"><head><meta content="${description}" name="description">
    <script type="application/ld+json">${JSON.stringify(schema)}</script></head>
    <body><article><h1>L&rsquo;accordo &amp; le novità</h1><p>${text}</p>
    <section data-article-related="true"><p>${related}</p></section></article></body></html>`;
}

describe('Audit del corpus pubblicato', () => {
  it('verifica titolo, descrizione, date e corpo della pagina', () => {
    expect(compareArticle(record, page(), dates)).toEqual({ category: 'ok' });
    expect(compareArticle(english, page(), dates)).toEqual({ category: 'ok' });
  });

  it('non giudica titolo e descrizione italiani, che vengono dal record SEO', () => {
    const html = page({ description: 'Testo scritto per i motori di ricerca.' }).replace('le novità</h1>', 'altro</h1>');
    expect(compareArticle(record, html, dates)).toEqual({ category: 'ok' });
    expect(compareArticle(english, html, dates)).toMatchObject({
      category: 'content-mismatch', differences: [{ field: 'title' }, { field: 'description' }],
    });
  });

  it('rileva una descrizione vecchia anche se il JSON-LD è aggiornato', () => {
    const old = 'Le scadenze seguono ancora il calendario precedente.';
    expect(compareArticle(english, page({ description: old }), dates)).toEqual({
      category: 'content-mismatch', differences: [{ field: 'description', corpus: excerpt, page: old }],
    });
  });

  it('accetta il taglio per frase quando il JSON-LD conferma la descrizione completa', () => {
    const short = 'La guida illustra i documenti richiesti per presentare la domanda.';
    const full = short + ' Per presentare la domanda sono disponibili diversi canali e i dettagli dipendono dall’ente competente e dal tipo di procedura.';
    expect(compareArticle({ ...english, meta: { title, excerpt: full } },
      page({ description: short, full }), dates)).toEqual({ category: 'ok' });
  });

  it('riconosce l’aggiunta del marcatore annuale dopo un taglio per frase', () => {
    const short = 'La guida illustra i documenti richiesti per presentare la domanda.';
    const full = short + ' Per presentare la domanda sono disponibili diversi canali e i dettagli dipendono dall’ente competente e dal tipo di procedura.';
    const current = { ...english, meta: { title, excerpt: full } };
    const description = short + ' Updated for 2026. Explore practical guides, fresh data and useful tools.';
    expect(compareArticle(current, page({ description, full }), dates)).toEqual({ category: 'ok' });
    expect(compareArticle(current, page({ description, full: short }), dates))
      .toMatchObject({ category: 'content-mismatch', differences: [{ field: 'description' }] });
  });

  it('controlla il corpo anche quando manca l’estratto nel corpus', () => {
    const current = { ...english, meta: { title, excerpt: '' } };
    expect(compareArticle(current, page(), dates)).toEqual({ category: 'ok' });
    expect(compareArticle(current, page({ text: '' }), dates))
      .toMatchObject({ category: 'content-mismatch', differences: [{ field: 'paragraph' }] });
  });

  it('rileva un paragrafo mancante anche se compare tra i correlati', () => {
    expect(compareArticle(record, page({ text: '', related: paragraph }), dates)).toEqual({
      category: 'content-mismatch', differences: [{ field: 'paragraph', corpus: paragraph, page: '' }],
    });
  });

  it('ignora le differenze di entità, apostrofi, spazi, tag e correlati', () => {
    expect(compareArticle(record, page({
      text: 'L&#x2019;accordo prevede una <strong>verifica</strong>&nbsp;dei documenti prima della domanda.',
      description: excerpt.replace("'", '&#39;'),
      related: 'Un altro articolo',
    }), dates)).toEqual({ category: 'ok' });
  });

  it('confronta le date alla precisione esposta dalla pagina', () => {
    const html = page().replace('2026-04-01T00:00:00+01:00', '2026-04-01T06:00:00+02:00');
    expect(compareArticle(record, html, { ...dates, date: '2026-04-01T04:00:00.123Z' }))
      .toEqual({ category: 'ok' });
    // La pagina arrotonda al secondo, per eccesso o per difetto.
    expect(compareArticle(record, html, { ...dates, date: '2026-04-01T03:59:59.177Z' })).toEqual({ category: 'ok' });
    expect(compareArticle(record, html, { ...dates, date: '2026-04-01T04:05:00.000Z' }))
      .toMatchObject({ category: 'content-mismatch', differences: [{ field: 'datePublished' }] });
  });

  it('segnala la revisione solo quando la pagina è più vecchia del corpus', () => {
    expect(compareArticle(record, page(), { ...dates, updatedAt: '2026-03-20' })).toEqual({ category: 'ok' });
    expect(compareArticle(record, page(), { ...dates, updatedAt: '2026-04-05' }))
      .toMatchObject({ category: 'content-mismatch', differences: [{ field: 'dateModified' }] });
    expect(compareArticle(record, page().replace('"dateModified":"2026-04-04"', '"x":""'), dates))
      .toMatchObject({ category: 'content-mismatch', differences: [{ field: 'dateModified', page: '' }] });
  });

  it('legge le citazioni con enfasi irregolare come le rende la pagina', () => {
    const text = 'La linea ferroviaria offre una vista sul lago e sulle montagne.';
    const current = { ...record, translations: { body1: `>* *${text}\n\n> ** Orari** e collegamenti della linea ferroviaria regionale.` } };
    expect(compareArticle(current, page({
      text: `<em> </em>${text}</p><p><strong> Orari</strong> e collegamenti della linea ferroviaria regionale.`,
    }), dates)).toEqual({ category: 'ok' });
  });

  it('distingue un 404 da una risposta non accessibile', async () => {
    await expect(checkPage(async () => new Response(null, { status: 404 }), url, record, dates))
      .resolves.toEqual({ category: 'not-published', url, reason: 'HTTP 404' });
    await expect(checkPage(async () => new Response(null, { status: 503 }), url, record, dates))
      .resolves.toEqual({ category: 'fetch-or-liveness', url, reason: 'HTTP 503' });
  });

  it('rileva la lingua mancante quando il sito serve un’altra lingua', async () => {
    await expect(checkPage(async () => new Response(page().replace('lang="it"', 'lang="fr"')), url, record, dates))
      .resolves.toMatchObject({ category: 'not-published', reason: 'Lingua servita: fr' });
  });

  it('mantiene il verdetto peggiore e rifiuta i verdetti incompleti', () => {
    expect(categorizeLocaleVerdicts({ it: 'ok' })).toBe('fetch-or-liveness');
    expect(categorizeLocaleVerdicts({
      it: 'ok', en: 'not-published', de: 'content-mismatch', fr: 'fetch-or-liveness',
    })).toBe('content-mismatch');
  });

  it('rifiuta un campione vuoto anche quando l’altra sezione è popolata', () => {
    const sample = selectSample([], { sampleSize: 20 });
    expect(() => assertReportObserved({
      frontaliere: { corpusSize: 40, sampled: 1, results: [{ localeVerdicts: { it: 'ok' } }] },
      svizzera: { corpusSize: 0, sampled: sample.length, results: [] },
    })).toThrow(/zero articoli osservati.*svizzera/);
  });

  it('rifiuta un campione interamente illeggibile', () => {
    expect(() => assertReportObserved({
      frontaliere: { corpusSize: 40, sampled: 1, results: [{ localeVerdicts: { it: 'fetch-or-liveness' } }] },
    })).toThrow(/zero articoli osservati.*frontaliere/);
  });

  it('esclude le pubblicazioni future senza sostituire gli ID richiesti', () => {
    const registry = [{ id: 'attuale', date: '2026-01-01' }, { id: 'futuro', date: '2026-04-01' }];
    expect(selectSample(registry, { sampleSize: 20, onlyIds: ['futuro'] }, Date.parse('2026-03-01'))).toEqual([]);
  });
});

describe('Controllo separato di identità del rendering', () => {
  it('riserva la deroga di freschezza all’opzione esplicita di sola lettura', () => {
    const identity = readFileSync(new URL('../scripts/check-article-byte-identity.mjs', import.meta.url), 'utf8');
    const publisher = readFileSync(new URL('../scripts/publish-article-fast.mjs', import.meta.url), 'utf8');
    expect(identity).toContain("if (args.readOnlyAudit) publishArgs.push('--read-only-audit');");
    expect(publisher).toContain("else if (a === '--read-only-audit') out.readOnlyAudit = true;");
    expect(publisher).toContain('if (!args.readOnlyAudit) {');
    expect(publisher).toContain('corpus/client handoff is not publishable');
  });
});
