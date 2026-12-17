/**
 * Static body of «Candidati con un link» (it/en/de/fr): /candidati-con-un-link/,
 * /en/apply-with-a-link/, /de/mit-link-bewerben/, /fr/postuler-avec-un-lien/.
 *
 * Why. `staticPagesPlugin` renders one static HTML file per sitemap URL. A page
 * without editorial of its own got the generic fallback, which says «ogni
 * strumento è gratuito, non richiede registrazione»: false here (2,99 € a link,
 * sign-in needed). The page therefore carries its own text, in all four locales.
 *
 * Facts and where they come from:
 *  - three steps, sign-in to have the posting read, price 2,99 € once, refund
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

/**
 * First line of the page while PASTE_LINK_APPLICATION is off: the page is indexable (sitemap, no noindex), so
 * it must not say the service can be used. The rest of the copy is written in the future tense for the same
 * reason. Both go away in the PR that turns the switch on (the Novità PR): restore the present-tense copy
 * (patch kept by the owner as 26c-testo-aperto.patch) and delete this constant.
 */
export const NOT_OPEN_YET: Record<PasteLinkLocale, string> = {
  it: 'Questo servizio non è ancora aperto: da questa pagina non puoi ancora inviare un link.',
  en: 'This service is not open yet: you cannot send a link from this page yet.',
  de: 'Dieser Dienst ist noch nicht geöffnet: Von dieser Seite aus kannst du noch keinen Link senden.',
  fr: 'Ce service n’est pas encore ouvert : tu ne peux pas encore envoyer de lien depuis cette page.',
};

const EDITORIAL: Record<PasteLinkLocale, (p: { jobs: string; concierge: string }) => string[]> = {
  it: (p) => [
    NOT_OPEN_YET.it,
    H2('Come funzionerà'),
    'Hai trovato un annuncio di lavoro in Svizzera su un altro sito? Quando il servizio sarà aperto potrai candidarti con un link in tre passi.',
    '1. Incollerai il link dell’annuncio e lo faremo leggere. Servirà l’accesso con il tuo account, per proteggere il servizio dagli abusi.',
    '2. Controllerai i dati che avremo letto (ruolo, azienda, luogo e stato dell’annuncio) e, se è quello giusto, andrai avanti.',
    '3. Pagherai 2,99 € e caricherai il tuo CV: noi prepareremo la candidatura per quell’annuncio.',
    H2('Quanto costerà'),
    'Il prezzo sarà di 2,99 € per ogni link, con un pagamento unico. Se l’annuncio chiuderà prima che la candidatura sia avviata, ti rimborseremo; dopo l’avvio non sarà rimborsabile. Una candidatura preparata non garantisce né un colloquio né un’assunzione.',
    H2('Quali link andranno bene'),
    'Andrà bene la pagina pubblica di un singolo annuncio per un lavoro in Svizzera, sul sito del datore di lavoro o di un portale. Non andranno bene le pagine che chiedono l’accesso (LinkedIn e Indeed: dovrai incollare il link del datore di lavoro), le pagine con l’elenco di più annunci, gli annunci chiusi e i posti fuori dalla Svizzera.',
    `Nel frattempo puoi guardare gli ${A(p.jobs, 'annunci già presenti nella nostra lista')} oppure leggere ${A(p.concierge, 'come funziona il servizio di candidature assistite')}.`,
  ],
  en: (p) => [
    NOT_OPEN_YET.en,
    H2('How it will work'),
    'Found a job posting in Switzerland on another site? Once the service is open, you will be able to apply with a link in three steps.',
    '1. You will paste the link of the posting and we will read it. You will need to sign in with your account: this protects the service from abuse.',
    '2. You will check the details we read (role, company, place and status of the posting) and, if it is the right one, you will continue.',
    '3. You will pay €2.99 and upload your CV: we will prepare the application for that posting.',
    H2('What it will cost'),
    'The price will be €2.99 per link, paid once. If the posting closes before the application has started, we will refund you; once it has started, it will not be refundable. A prepared application guarantees neither an interview nor a job.',
    H2('Which links will work'),
    'The public page of a single posting for a job in Switzerland will work, on an employer’s site or on a job portal. These will not work: pages that require you to sign in (LinkedIn and Indeed: you will paste the employer’s link instead), pages listing several postings, closed postings and jobs outside Switzerland.',
    `In the meantime you can browse the ${A(p.jobs, 'postings already in our list')} or read ${A(p.concierge, 'how the assisted application service works')}.`,
  ],
  de: (p) => [
    NOT_OPEN_YET.de,
    H2('So wird es funktionieren'),
    'Du hast auf einer anderen Seite eine Stellenanzeige in der Schweiz gefunden? Sobald der Dienst geöffnet ist, wirst du dich in drei Schritten mit einem Link bewerben können.',
    '1. Du wirst den Link der Anzeige einfügen und wir werden sie lesen. Dafür musst du dich mit deinem Konto anmelden: Das schützt den Dienst vor Missbrauch.',
    '2. Du wirst die gelesenen Daten prüfen (Stelle, Unternehmen, Ort und Status der Anzeige) und weitermachen, wenn es die richtige Anzeige ist.',
    '3. Du wirst 2,99 € zahlen und deinen Lebenslauf hochladen: Wir werden die Bewerbung für diese Anzeige vorbereiten.',
    H2('Was es kosten wird'),
    'Der Preis wird 2,99 € pro Link betragen, einmal bezahlt. Schliesst die Anzeige, bevor die Bewerbung gestartet ist, werden wir den Betrag erstatten; nach dem Start wird nichts mehr erstattet. Eine vorbereitete Bewerbung garantiert weder ein Gespräch noch eine Anstellung.',
    H2('Welche Links funktionieren werden'),
    'Funktionieren wird die öffentliche Seite einer einzelnen Anzeige für eine Stelle in der Schweiz, auf der Seite des Arbeitgebers oder eines Portals. Nicht funktionieren werden Seiten, die eine Anmeldung verlangen (LinkedIn und Indeed: dort wirst du stattdessen den Link des Arbeitgebers einfügen), Seiten mit mehreren Anzeigen, geschlossene Anzeigen und Stellen ausserhalb der Schweiz.',
    `Bis dahin kannst du die ${A(p.jobs, 'bereits vorhandenen Stellenanzeigen')} ansehen oder lesen, ${A(p.concierge, 'wie der Dienst für unterstützte Bewerbungen funktioniert')}.`,
  ],
  fr: (p) => [
    NOT_OPEN_YET.fr,
    H2('Comment ça marchera'),
    'Tu as trouvé une offre d’emploi en Suisse sur un autre site ? Quand le service sera ouvert, tu pourras postuler avec un lien en trois étapes.',
    '1. Tu colleras le lien de l’offre et nous la lirons. Il faudra te connecter avec ton compte : cela protège le service contre les abus.',
    '2. Tu vérifieras les données lues (poste, entreprise, lieu et statut de l’offre) et, si c’est la bonne offre, tu continueras.',
    '3. Tu paieras 2,99 € et tu enverras ton CV : nous préparerons la candidature pour cette offre.',
    H2('Combien ça coûtera'),
    'Le prix sera de 2,99 € par lien, payé une seule fois. Si l’offre ferme avant le début de la candidature, nous te rembourserons ; une fois la candidature commencée, le paiement ne sera plus remboursable. Une candidature préparée ne garantit ni un entretien ni une embauche.',
    H2('Quels liens conviendront'),
    'La page publique d’une seule offre pour un poste en Suisse conviendra, sur le site de l’employeur ou d’un portail. Ne conviendront pas : les pages qui demandent une connexion (LinkedIn et Indeed : tu colleras plutôt le lien de l’employeur), les pages avec plusieurs offres, les offres fermées et les postes hors de Suisse.',
    `En attendant, tu peux consulter les ${A(p.jobs, 'offres déjà présentes dans notre liste')} ou lire ${A(p.concierge, 'comment fonctionne le service de candidatures assistées')}.`,
  ],
};

/** Page-specific editorial blocks of the page in `locale`. */
export function renderPasteLinkEditorial(locale: PasteLinkLocale): string[] {
  return EDITORIAL[locale]({ jobs: PATHS.jobs[locale], concierge: PATHS.concierge[locale] });
}
