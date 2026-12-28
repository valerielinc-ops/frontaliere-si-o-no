/**
 * The one guide that answers «permesso G» in full (renewal, costs, duties).
 * The pages that explain the permit in passing — the work-permits guide, the
 * glossary term and the «lavoro» section page — send the reader there.
 */
type Locale = 'it' | 'en' | 'de' | 'fr';

/** Article id of the guide, for the callers that list an article only where it has a body. */
export const PERMIT_G_GUIDE_ID = 'g-bewilligung-leitfaden-grenzgaenger-2026';

const GUIDE: Record<Locale, { readonly href: string; readonly label: string; readonly before: string; readonly answer: string }> = {
  it: {
    href: '/articoli-frontaliere/permesso-g-guida-frontalieri-2026/',
    label: 'guida al permesso G',
    before: 'Rinnovo, costi e obblighi passo per passo:',
    answer: '<strong>Il permesso G è per chi lavora in Svizzera, abita all’estero e rientra a casa almeno una volta alla settimana.</strong> Per i cittadini UE/AELS vale cinque anni con un contratto a tempo indeterminato o superiore a un anno; con un contratto più breve dura quanto il contratto.',
  },
  en: {
    href: '/en/cross-border-articles/g-permit-cross-border-workers-guide-2026/',
    label: 'G permit guide',
    before: 'Renewal, costs and duties step by step:',
    answer: '<strong>The G permit is for people who work in Switzerland, live abroad and return home at least once a week.</strong> For EU/EFTA citizens it lasts five years with an open-ended contract or one longer than a year; with a shorter contract it lasts as long as the contract.',
  },
  de: {
    href: '/de/grenzgaenger-artikel/g-bewilligung-leitfaden-grenzgaenger-2026/',
    label: 'Leitfaden zur G-Bewilligung',
    before: 'Verlängerung, Kosten und Pflichten Schritt für Schritt:',
    answer: '<strong>Der Ausweis G ist für Personen, die in der Schweiz arbeiten, im Ausland wohnen und mindestens einmal pro Woche nach Hause zurückkehren.</strong> Für EU/EFTA-Bürger gilt er fünf Jahre bei einem unbefristeten Vertrag oder einem Vertrag über einem Jahr; bei einem kürzeren Vertrag so lange wie der Vertrag.',
  },
  fr: {
    href: '/fr/articles-frontalier/permis-g-guide-frontaliers-2026/',
    label: 'guide du permis G',
    before: 'Renouvellement, coûts et obligations étape par étape\u00a0:',
    answer: '<strong>Le permis G est destiné aux personnes qui travaillent en Suisse, habitent à l’étranger et rentrent chez elles au moins une fois par semaine.</strong> Pour les citoyens de l’UE/AELE, il est valable cinq ans avec un contrat à durée indéterminée ou de plus d’un an ; avec un contrat plus court, il dure autant que le contrat.',
  },
};

/** «Rinnovo, costi e obblighi passo per passo: guida al permesso G.» */
export function permitGGuideLinkHtml(locale: Locale): string {
  const { href, label, before } = GUIDE[locale];
  return `${before} <a class="s-OsohZU" href="${href}">${label}</a>.`;
}

/** Who the permit is for and how long it lasts, then the link to the guide. */
export function permitGAnswerHtml(locale: Locale): string {
  return `<p class="s-F2hp6o">${GUIDE[locale].answer} ${permitGGuideLinkHtml(locale)}</p>`;
}
