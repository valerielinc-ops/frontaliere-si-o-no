/**
 * Curated micro-copy for SEO landings: empty-states + "see all jobs" CTAs.
 * Deterministic per-(id × locale) selection via hash so the same page
 * always renders the same string (no build-to-build flicker), but
 * different landings get variety.
 */

export type MicroCopyLocale = 'it' | 'en' | 'de' | 'fr';

export const EMPTY_FEATURED_JOBS: Record<MicroCopyLocale, ReadonlyArray<string>> = {
  it: [
    'Oggi non c’è nessuna offerta aperta. L’elenco si aggiorna ogni giorno.',
    'Nessun annuncio aperto in questo momento: guarda anche le altre offerte in Ticino.',
    'Al momento non abbiamo offerte per questa ricerca. Riprova nei prossimi giorni.',
  ],
  en: [
    'There is no open job today. The list is updated every day.',
    'No open listing right now: have a look at the other jobs in Ticino.',
    'We have no jobs for this search at the moment. Try again in the next few days.',
  ],
  de: [
    'Heute ist keine Stelle offen. Die Liste wird täglich aktualisiert.',
    'Zurzeit keine offene Anzeige: Schau dir auch die anderen Stellen im Tessin an.',
    'Für diese Suche haben wir im Moment keine Stellen. Versuche es in den nächsten Tagen wieder.',
  ],
  fr: [
    'Aucune offre ouverte aujourd’hui. La liste est mise à jour chaque jour.',
    'Pas d’annonce ouverte en ce moment : regardez aussi les autres offres au Tessin.',
    'Nous n’avons pas d’offres pour cette recherche pour l’instant. Réessayez dans les prochains jours.',
  ],
};

export const CTA_ALL_JOBS: Record<MicroCopyLocale, ReadonlyArray<(n: number) => string>> = {
  it: [
    (n) => `Vedi tutti i ${n} annunci →`,
    (n) => `Sfoglia i ${n} posti aperti →`,
    (n) => `Apri tutte le ${n} offerte →`,
  ],
  en: [
    (n) => `See all ${n} listings →`,
    (n) => `Browse ${n} openings →`,
    (n) => `Open all ${n} jobs →`,
  ],
  de: [
    (n) => `Alle ${n} Anzeigen anzeigen →`,
    (n) => `${n} offene Stellen durchstöbern →`,
    (n) => `Alle ${n} Jobs öffnen →`,
  ],
  fr: [
    (n) => `Voir les ${n} annonces →`,
    (n) => `Parcourir ${n} postes ouverts →`,
    (n) => `Ouvrir les ${n} offres →`,
  ],
};

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export function pickEmptyState(id: string, locale: MicroCopyLocale): string {
  const pool = EMPTY_FEATURED_JOBS[locale];
  return pool[hash(`${id}|${locale}`) % pool.length];
}

export function pickCtaAllJobs(id: string, locale: MicroCopyLocale, count: number): string {
  const pool = CTA_ALL_JOBS[locale];
  const tpl = pool[hash(`${id}|${locale}|cta`) % pool.length];
  return tpl(count);
}
