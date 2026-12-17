/**
 * Candidatura spontanea nella bozza: niente annuncio, quindi niente requisiti da leggere ne' da confrontare.
 * La lettera parte dal CV, dal ruolo desiderato e dalla pagina pubblica dell'azienda (il canale ufficiale).
 * Mai un riferimento a un annuncio che non esiste, mai un requisito inventato.
 */
import { sanitizeRequirements } from '../../../functions/src/assistedApplicationAiDraftCore.js';
import { isSpontaneousOrder } from '../../../functions/src/lib/spontaneousApplication.js';

export { isSpontaneousOrder };

const LETTER_LANGUAGES = new Set(['it', 'de', 'fr', 'en']);

/** Il testo che fa da «annuncio» alla bozza: il ruolo desiderato, poi la pagina pubblica del datore (se letta). */
export function spontaneousPostingText(order, posting = {}) {
  const role = String(order?.desiredRole || '').trim();
  const area = String(order?.desiredArea || '').trim();
  const head = [
    `Candidatura spontanea presso ${String(order?.companyName || '').trim()}: non c'è un annuncio.`,
    role ? `Ruolo desiderato dal candidato: ${role}` : '',
    area ? `Reparto o area: ${area}` : '',
  ].filter(Boolean).join('\n');
  const page = String(posting?.text || '').trim();
  return page ? `${head}\n\nPagina pubblica dell'azienda:\n${page}` : head;
}

/** Requisiti vuoti, nella forma che il resto della bozza si aspetta; la lingua e' quella del datore, se nota. */
export function spontaneousRequirements(order) {
  const language = String(order?.employerLanguage || '').toLowerCase();
  return sanitizeRequirements({
    postingLanguage: LETTER_LANGUAGES.has(language) ? language : '',
    roleTitle: String(order?.desiredRole || ''),
    requirements: [],
    languageRequirements: [],
    requestedDocuments: [],
    legitimacy: { specificity: 'mixed', contradictions: [], rolling: true },
  });
}

/** L'esito del confronto: non c'e' nulla da confrontare, e non si inventa un voto. */
export function spontaneousMatch() {
  return {
    matches: [],
    verdict: 'good',
    summaryIt: 'Candidatura spontanea: non c’è un annuncio con requisiti da confrontare con il CV.',
    checksIt: [],
    questions: [],
  };
}
