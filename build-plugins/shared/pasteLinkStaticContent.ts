/**
 * Static body of «Candidati con un link» (it/en/de/fr): /candidati-con-un-link/,
 * /en/apply-with-a-link/, /de/mit-link-bewerben/, /fr/postuler-avec-un-lien/.
 *
 * Why. `staticPagesPlugin` renders one static HTML file per sitemap URL. A page
 * without editorial of its own got the generic fallback, which says «ogni
 * strumento è gratuito, non richiede registrazione»: false here (a paid link,
 * sign-in needed). The page therefore carries its own text, in all four locales.
 *
 * Facts and where they come from:
 *  - three steps, sign-in to have the posting read, one-off price, refund
 *    rule, which links are accepted and which are not:
 *    components/community/PasteLinkApplicationPage.tsx and the
 *    `jobBoard.pasteLink.*` strings (subtitle, linkHelp, signInPrompt,
 *    termsSummary, reason.login_required / list_page / closed / not_switzerland);
 *  - after the payment the page of the order asks for the CV
 *    (AssistedApplicationUpload, mounted by the same page).
 * No promise of an interview or a job, on purpose.
 *
 * Consumers: `staticPagesPlugin.ts` (editorial chain of buildPage). Guarded by
 * tests/paste-link-static-content.test.ts.
 */

import { formatAssistedApplicationPrice } from '../../services/assistedApplicationPrice';
import { SECTION_LEGACY_TI_PATH } from './cantonSection';

export type PasteLinkLocale = 'it' | 'en' | 'de' | 'fr';

/** Italian source path (no trailing slash) of the page. */
export const PASTE_LINK_ITALIAN_PATH = '/candidati-con-un-link';

/** Localized paths the copy links to (all seeded sitemap URLs). */
const PATHS: Record<'jobs' | 'concierge', Record<PasteLinkLocale, string>> = {
  jobs: SECTION_LEGACY_TI_PATH,
  concierge: {
    it: '/automatizza-ricerca-lavoro-svizzera/',
    en: '/en/automate-job-search-switzerland/',
    de: '/de/arbeitssuche-schweiz-automatisieren/',
    fr: '/fr/automatiser-recherche-emploi-suisse/',
  },
};

/** Every href the copy emits, for the link-resolution test. */
export const PASTE_LINK_LINKED_PATHS: readonly string[] = Object.values(PATHS).flatMap((byLocale) => Object.values(byLocale));

const H2 = (text: string) => `<h2 class="s-o3IET6">${text}</h2>`;
const A = (href: string, label: string) => `<a class="s-U9K6Vf" href="${href}">${label}</a>`;

/** True for the Italian source path of the page, in any slash form. */
export function isPasteLinkStaticPage(italianPath: string): boolean {
  return String(italianPath || '').split(/[?#]/)[0].replace(/\/+$/, '') === PASTE_LINK_ITALIAN_PATH;
}

const EDITORIAL: Record<PasteLinkLocale, (p: { jobs: string; concierge: string }) => string[]> = {
  it: (p) => [
    H2('Come funziona'),
    'Hai trovato un annuncio di lavoro in Svizzera su un altro sito? Da qui ti candidi in tre passi.',
    '1. Incolli il link dell’annuncio e lo facciamo leggere. Serve l’accesso con il tuo account, per proteggere il servizio dagli abusi.',
    '2. Controlli i dati che abbiamo letto (ruolo, azienda, luogo e stato dell’annuncio) e, se è quello giusto, vai avanti.',
    `3. Paghi ${formatAssistedApplicationPrice('it')} e carichi il tuo CV: noi prepariamo la candidatura per quell’annuncio.`,
    H2('Quanto costa'),
    `Il prezzo è di ${formatAssistedApplicationPrice('it')} per ogni link, con un pagamento unico. Se l’annuncio chiude prima che la candidatura sia avviata, ti rimborsiamo; dopo l’avvio non è rimborsabile. Una candidatura preparata non garantisce né un colloquio né un’assunzione.`,
    H2('Quali link vanno bene'),
    'Va bene la pagina pubblica di un singolo annuncio per un lavoro in Svizzera, sul sito del datore di lavoro o di un portale. Non vanno bene le pagine che chiedono l’accesso (LinkedIn e Indeed: incolla il link del datore di lavoro), le pagine con l’elenco di più annunci, gli annunci chiusi e i posti fuori dalla Svizzera.',
    `Prima di incollare un link puoi anche guardare gli ${A(p.jobs, 'annunci già presenti nella nostra lista')} oppure leggere ${A(p.concierge, 'come funziona il servizio di candidature assistite')}.`,
  ],
  en: (p) => [
    H2('How it works'),
    'Found a job posting in Switzerland on another site? From here you apply in three steps.',
    '1. You paste the link of the posting and we read it. You need to sign in with your account: this protects the service from abuse.',
    '2. You check the details we read (role, company, place and status of the posting) and, if it is the right one, you continue.',
    `3. You pay ${formatAssistedApplicationPrice('en')} and upload your CV: we prepare the application for that posting.`,
    H2('What it costs'),
    `The price is ${formatAssistedApplicationPrice('en')} per link, paid once. If the posting closes before the application has started, we refund you; once it has started, it is not refundable. A prepared application guarantees neither an interview nor a job.`,
    H2('Which links work'),
    'The public page of a single posting for a job in Switzerland works, on an employer’s site or on a job portal. These do not work: pages that require you to sign in (LinkedIn and Indeed: paste the employer’s link instead), pages listing several postings, closed postings and jobs outside Switzerland.',
    `Before you paste a link you can also browse the ${A(p.jobs, 'postings already in our list')} or read ${A(p.concierge, 'how the assisted application service works')}.`,
  ],
  de: (p) => [
    H2('So funktioniert es'),
    'Du hast auf einer anderen Seite eine Stellenanzeige in der Schweiz gefunden? Von hier aus bewirbst du dich in drei Schritten.',
    '1. Du fügst den Link der Anzeige ein und wir lesen sie. Dafür musst du dich mit deinem Konto anmelden: Das schützt den Dienst vor Missbrauch.',
    '2. Du prüfst die gelesenen Daten (Stelle, Unternehmen, Ort und Status der Anzeige) und machst weiter, wenn es die richtige Anzeige ist.',
    `3. Du zahlst ${formatAssistedApplicationPrice('de')} und lädst deinen Lebenslauf hoch: Wir bereiten die Bewerbung für diese Anzeige vor.`,
    H2('Was es kostet'),
    `Der Preis beträgt ${formatAssistedApplicationPrice('de')} pro Link, einmal bezahlt. Schliesst die Anzeige, bevor die Bewerbung gestartet ist, erstatten wir den Betrag; nach dem Start ist keine Erstattung möglich. Eine vorbereitete Bewerbung garantiert weder ein Gespräch noch eine Anstellung.`,
    H2('Welche Links funktionieren'),
    'Die öffentliche Seite einer einzelnen Anzeige für eine Stelle in der Schweiz funktioniert, auf der Seite des Arbeitgebers oder eines Portals. Nicht funktionieren Seiten, die eine Anmeldung verlangen (LinkedIn und Indeed: füge stattdessen den Link des Arbeitgebers ein), Seiten mit mehreren Anzeigen, geschlossene Anzeigen und Stellen ausserhalb der Schweiz.',
    `Bevor du einen Link einfügst, kannst du auch die ${A(p.jobs, 'bereits vorhandenen Stellenanzeigen')} ansehen oder lesen, ${A(p.concierge, 'wie der Dienst für unterstützte Bewerbungen funktioniert')}.`,
  ],
  fr: (p) => [
    H2('Comment ça marche'),
    'Tu as trouvé une offre d’emploi en Suisse sur un autre site ? Depuis ici, tu postules en trois étapes.',
    '1. Tu colles le lien de l’offre et nous la lisons. Il faut te connecter avec ton compte : cela protège le service contre les abus.',
    '2. Tu vérifies les données lues (poste, entreprise, lieu et statut de l’offre) et, si c’est la bonne offre, tu continues.',
    `3. Tu paies ${formatAssistedApplicationPrice('fr')} et tu envoies ton CV : nous préparons la candidature pour cette offre.`,
    H2('Combien ça coûte'),
    `Le prix est de ${formatAssistedApplicationPrice('fr')} par lien, payé une seule fois. Si l’offre ferme avant le début de la candidature, nous te remboursons ; une fois la candidature commencée, le paiement n’est plus remboursable. Une candidature préparée ne garantit ni un entretien ni une embauche.`,
    H2('Quels liens conviennent'),
    'La page publique d’une seule offre pour un poste en Suisse convient, sur le site de l’employeur ou d’un portail. Ne conviennent pas : les pages qui demandent une connexion (LinkedIn et Indeed : colle plutôt le lien de l’employeur), les pages avec plusieurs offres, les offres fermées et les postes hors de Suisse.',
    `Avant de coller un lien, tu peux aussi consulter les ${A(p.jobs, 'offres déjà présentes dans notre liste')} ou lire ${A(p.concierge, 'comment fonctionne le service de candidatures assistées')}.`,
  ],
};

/** Page-specific editorial blocks of the page in `locale`. */
export function renderPasteLinkEditorial(locale: PasteLinkLocale): string[] {
  return EDITORIAL[locale]({ jobs: PATHS.jobs[locale], concierge: PATHS.concierge[locale] });
}
