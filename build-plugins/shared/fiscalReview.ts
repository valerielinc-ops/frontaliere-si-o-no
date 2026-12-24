/**
 * Pagine fiscali rilette sulle fonti ufficiali il 24 dicembre 2026.
 *
 * Entra in elenco solo una pagina il cui testo è stato letto e corretto in
 * tutte e quattro le lingue. Chi la modifica nel merito la rilegge e aggiorna
 * la data, oppure la toglie da qui: la riga è una dichiarazione su quel testo.
 * Il revisore è l'organizzazione; non si attribuisce a persone.
 */
export const FISCAL_REVIEW_DATE = '2026-12-24';

/** Percorsi italiani, senza barra finale, delle pagine statiche rilette. */
const REVIEWED_STATIC_PATHS: ReadonlySet<string> = new Set([
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026',
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027',
  '/guida-frontaliere/imposta-alla-fonte-ticino-tabelle-a-b-c-h',
]);

/** Voci di `data/faq-hub` la cui pagina singola è stata riletta. */
const REVIEWED_FAQ_IDS: ReadonlySet<string> = new Set([
  'fisco-franchigia-10000-euro',
  'fisco-guida-completa-tassazione-2026',
  'fisco-dichiarazione-redditi-pf-2026',
  'fisco-imposta-fonte-aliquote-ticino',
]);

const LINE: Record<string, string> = {
  it: 'Verificato sulle fonti ufficiali il 24 dicembre 2026 da Frontaliere Ticino',
  en: 'Checked against official sources on 24 December 2026 by Frontaliere Ticino',
  de: 'Am 24. Dezember 2026 von Frontaliere Ticino anhand amtlicher Quellen geprüft',
  fr: 'Vérifié sur les sources officielles le 24 décembre 2026 par Frontaliere Ticino',
};

export function isReviewedStaticPath(italianPath: string): boolean {
  return REVIEWED_STATIC_PATHS.has(italianPath.replace(/\/+$/, ''));
}

export function isReviewedFaqEntry(entryId: string): boolean {
  return REVIEWED_FAQ_IDS.has(entryId);
}

export function fiscalReviewLineHtml(locale: string): string {
  return `<p class="s-22zpHk" data-fiscal-review="${FISCAL_REVIEW_DATE}">${LINE[locale] ?? LINE.it}</p>`;
}

/** Proprietà schema.org da aggiungere al nodo della pagina riletta. */
export function fiscalReviewLd(baseUrl: string) {
  return {
    lastReviewed: FISCAL_REVIEW_DATE,
    reviewedBy: {
      '@type': 'Organization',
      '@id': `${baseUrl}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${baseUrl}/`,
    },
  };
}
