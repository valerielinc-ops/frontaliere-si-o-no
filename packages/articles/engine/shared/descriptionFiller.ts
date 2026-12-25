/**
 * La coda generica delle descrizioni troppo corte («Scopri guide pratiche…»)
 * non va sotto un lutto o un incidente. Decide il build, una volta per
 * articolo, e lo scrive nell'HTML statico: il client legge quel verdetto e non
 * riclassifica, cosi' DOM e HTML non possono dire cose diverse.
 */
export const NO_DESC_FILLER_META = 'ft-no-desc-filler';

/** Il tag che il build mette nella testa; il contenuto e' l'id dell'articolo. */
export function noDescFillerTag(articleId: string): string {
  return `<meta name="${NO_DESC_FILLER_META}" content="${articleId.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
}

/**
 * Il verdetto scritto nell'HTML statico vale solo per l'articolo che nomina:
 * dopo una navigazione lato client la testa e' ancora quella della prima pagina.
 */
export function hasStaticNoDescFiller(
  doc: { querySelector(selector: string): { getAttribute(name: string): string | null } | null },
  articleId: string,
): boolean {
  return doc.querySelector(`meta[name="${NO_DESC_FILLER_META}"]`)?.getAttribute('content') === articleId;
}

/**
 * Il tetto passato al clamp del sito scende alla lunghezza del testo, cosi' il
 * suo pavimento (`min(120, tetto)`) e' gia' raggiunto e non si aggiunge nulla.
 */
export function articleDescriptionBudget(description: string, max: number, noFiller: boolean): number {
  if (!noFiller) return max;
  const length = String(description || '').replace(/\s+/g, ' ').trim().length;
  return Math.min(max, length);
}
