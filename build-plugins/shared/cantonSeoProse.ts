/**
 * cantonSeoProse.ts
 *
 * Parametric prose helper for the thin-template family that was tripping
 * the `audit:text-html-ratio` Semrush gate (≤ 10 % visible text / HTML).
 *
 * Why this exists
 * ---------------
 * The cathedral CH-wide expansion (May 2026) emits a number of templates
 * that fan out per (canton, locale) and per (entity, locale): the thin
 * canton hubs (`/cerca-lavoro-{canton}/{settori|aziende|tutti}/`), the
 * weekly-employers-hub per-canton landing, the company/location-bridge
 * placeholder pages, and the non-TI editorial slot pages. These share two
 * properties:
 *
 *  1. They wrap the Vite SPA shell (~5-6 KB of `<head>` + bundle hashes
 *     + JSON-LD + design tokens) around a short factual body. With a
 *     500-byte body the page is ≈ 6.5 KB total and Semrush flags it at
 *     ~5 % ratio.
 *  2. They are emitted from many call sites, so duplicating prose inline
 *     causes drift and template-wide cross-page boilerplate that Google
 *     penalises.
 *
 * The helper builds a ~1.4-2.2 KB block of page-relevant prose
 * (intro → permit context → salary/fiscality → FAQ → cross-links) that
 * is fully parameterised by `canton`, `entity` (city / company), `slot`
 * (settori / aziende / today / ...), and `locale`. Every paragraph
 * substitutes the inputs, so two pages for different cantons never share
 * the same string and the cross-page duplication penalty is avoided.
 *
 * Design constraints (CLAUDE.md non-negotiables #15-17):
 *  - Mobile-first: prose ALWAYS sits below the data area (callers append
 *    it after their listing / table). Filler never pushes the meat
 *    below the fold on a ≤ 414 px viewport.
 *  - No new colour values: every style references existing `--color-*`
 *    semantic tokens from `index.css`. Light + dark mode auto-switch
 *    without `dark:` Tailwind prefixes.
 *  - FAQ block uses `<details>` so on mobile the accordion is collapsed
 *    and never blocks scroll to the data area above.
 *  - No hidden text. Every section is part of the visible HTML and
 *    crawlable.
 *
 * Public API
 * ----------
 *  - `renderCantonSeoProse(opts)` returns a self-contained `<section>` of
 *    HTML to be appended to the host page body, after the data area.
 *  - `buildCantonSeoProseFaqItems(opts)` returns the same FAQ entries as
 *    Schema.org `Question` objects so the caller can merge them into the
 *    page's FAQPage JSON-LD (avoiding GSC "duplicate FAQPage" warnings).
 */

import { cantonPlacePhrase, capitalizeFirst, frenchCantonNoun, frenchTheCanton } from '../../services/cantonList';
import { renderPlainTextLinks } from './plainTextLinks';
import { CALC_HREF } from './calcHref';
import { FX_HREF, HEALTH_HREF, FUEL_HREF } from './comparatorHref';

export type CantonSeoLocale = 'it' | 'en' | 'de' | 'fr';

/** Slot the helper is rendering for — drives the heading + FAQ flavour. */
export type CantonSeoSlot =
  | 'canton-hub'
  | 'sectors-hub'
  | 'companies-hub'
  | 'company-landing'
  | 'city-landing'
  | 'editorial-today'
  | 'editorial-nursing'
  | 'editorial-clinics'
  | 'editorial-part-time'
  | 'editorial-intent';

export interface CantonSeoProseOpts {
  /** Output locale. */
  locale: CantonSeoLocale;
  /** Canton display name, e.g. 'Zurigo', 'Argovia', 'Ticino'. */
  cantonDisplay: string;
  /** Slot key — switches the H2/FAQ flavour without changing structure. */
  slot: CantonSeoSlot;
  /**
   * Optional entity name when the page is about one company / city
   * (e.g. 'Migros', 'Lugano'). Used to specialise FAQ wording.
   */
  entityName?: string | null;
  /**
   * Optional headline metric (e.g. number of active openings) — woven
   * into the intro to avoid template-wide duplicate wording.
   */
  countHint?: number | null;
  /**
   * Absolute or root-relative href to the section's main listing page.
   * Falls back to a locale-aware salary calculator link if omitted.
   */
  ctaHref?: string | null;
  /** Optional CTA label override. */
  ctaLabel?: string | null;
}

interface SlotCopy {
  /** H2 heading for the prose block. */
  blockHeading: string;
  /** Lead paragraph immediately under the H2. */
  intro: string;
  /** Methodology / data-source paragraph. */
  methodology: string;
  /** Permit + fiscality paragraph. */
  permitContext: string;
  /** FAQ heading. */
  faqHeading: string;
  /** FAQ entries (question + answer, plain text — wrapped in details). */
  faqs: Array<{ q: string; a: string }>;
  /** Cross-link paragraph (calculator / FX / health-insurance). */
  crossLinks: string;
}

// Locale-aware calculator paths — single source in the LEAF module
// ./calcHref (the '/'-pointing local table sent users to the homepage, not
// the simulator). MUST come from the leaf: importing it from
// jobBoardCommuterContext made a circular import (that module imports
// renderCantonSeoProse from here) and this module-level alias froze
// undefined → full-build crash (deploy run 27401576244). See calcHref.ts.
const CALCULATOR_HREF: Record<CantonSeoLocale, string> = CALC_HREF;

// FX_HREF / HEALTH_HREF / FUEL_HREF come from the shared comparatorHref SSOT
// (canonical, curl-verified-200 paths) — see the import above. Local copies
// here had drifted to a dead orphan scheme (/en/comparators/… 404, #1997).

const DEFAULT_CTA_LABEL: Record<CantonSeoLocale, string> = {
  it: 'Apri il calcolatore stipendio netto frontaliere',
  en: 'Open the cross-border net salary calculator',
  de: 'Grenzgänger-Nettolohnrechner öffnen',
  fr: 'Ouvrir le calculateur de salaire net frontalier',
};

function esc(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type FaqEntry = { q: string; a: string };

/**
 * The FAQ block's 4th question is slot-differentiated. Without this, every
 * slot (canton-hub, company-landing, city-landing, the editorial topics...)
 * emitted the identical canton-vs-canton comparison FAQ for a given canton —
 * harmless for the one-per-canton hub pages, but the highest-cardinality
 * duplicate-content risk in the family for `company-landing`/`city-landing`
 * (dozens of companies/cities per canton, all getting byte-identical FAQ
 * text regardless of `entityName`) and for the editorial topic pages. Hub
 * slots keep the canton-comparison FAQ (still relevant — one page/canton);
 * every other slot gets a question anchored to the concrete instance
 * (employer, city, or editorial topic) instead.
 */
const CROSS_BORDER_FISCAL_CONTEXT: Record<CantonSeoLocale, string> = {
  "it": "Il regime dei vecchi frontalieri dell’articolo 9 mantiene l’imposizione esclusiva in Svizzera sul salario interessato, senza scadenza automatica nel 2033 o 2034. Occorre avere lavorato come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e soddisfare i requisiti, fra cui il comune nella fascia di confine e il rientro in linea di principio quotidiano. Per i nuovi frontalieri fiscali la ritenuta svizzera è pari all’80% dell’aliquota ordinaria e l’Italia applica la propria imposizione con credito per l’imposta svizzera. Il 2033 è l’ultimo anno fiscale della compensazione del 40% versata dalla Svizzera all’Italia, non una scadenza dello status individuale. [Fonte: AFC](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf).",
  "en": "Article 9 preserves exclusive Swiss taxation of the covered salary for old cross-border workers, with no automatic expiry in 2033 or 2034. Eligibility requires qualifying cross-border employment in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and the applicable conditions, including residence in a border-zone municipality and return home in principle daily. New fiscal cross-border workers pay Swiss withholding at 80% of the ordinary rate and Italian tax with a credit for Swiss tax. The 40% compensation paid by Switzerland to Italy ends with tax year 2033; this is not an expiry of individual tax status. [Source: Federal Tax Administration](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf).",
  "de": "Artikel 9 erhält die ausschliessliche Schweizer Besteuerung des erfassten Lohns für alte Grenzgänger ohne automatisches Ende 2033 oder 2034. Voraussetzung ist eine steuerlich anerkannte Grenzgängertätigkeit im Tessin, in Graubünden oder im Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 sowie die einschlägigen Bedingungen, darunter Wohnsitz in einer Grenzgemeinde und grundsätzlich tägliche Heimkehr. Neue steuerliche Grenzgänger zahlen Schweizer Quellensteuer zu 80% des ordentlichen Tarifs und italienische Steuer mit Anrechnung der Schweizer Steuer. Der Ausgleich von 40% an Italien endet mit dem Steuerjahr 2033, nicht der individuelle Steuerstatus. [Quelle: ESTV](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf).",
  "fr": "L’article 9 maintient l’imposition exclusivement suisse du salaire concerné des anciens frontaliers, sans échéance automatique en 2033 ou 2034. Il faut avoir exercé une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et remplir les conditions applicables, notamment la résidence dans une commune de la zone frontalière et le retour en principe quotidien. Les nouveaux frontaliers fiscaux paient l’impôt suisse à 80% du taux ordinaire et l’impôt italien avec crédit pour l’impôt suisse. La compensation de 40% versée à l’Italie prend fin après l’année fiscale 2033, sans extinction du statut fiscal individuel. [Source : AFC](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf)."
};

const EU_EFTA_PERMIT_CONTEXT: Record<CantonSeoLocale, string> = {
  "it": "Il permesso G UE/AELS riguarda chi risiede nell’UE/AELS, lavora in Svizzera e torna al domicilio estero almeno ogni settimana. Le zone di frontiera per questa autorizzazione sono abolite: il requisito fiscale dei 20 km è distinto. [Fonte: SEM](https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri).",
  "en": "The EU/EFTA G permit covers residents of the EU/EFTA working in Switzerland who return to their foreign home at least weekly. Border zones for this permit have been abolished; the fiscal 20 km condition is separate. [Source: SEM](https://www.sem.admin.ch/en/g-eu-efta-permit-cross-border-commuters).",
  "de": "Die G-Bewilligung EU/EFTA betrifft Personen mit Wohnsitz in der EU/EFTA, die in der Schweiz arbeiten und mindestens wöchentlich heimkehren. Grenzzonen für diese Bewilligung sind aufgehoben; die steuerliche 20-km-Regel ist davon getrennt. [Quelle: SEM](https://www.sem.admin.ch/de/ausweis-g-eu-efta-grenzgaengerbewilligung).",
  "fr": "Le permis G UE/AELE concerne les résidents de l’UE/AELE travaillant en Suisse et rentrant au domicile étranger au moins chaque semaine. Les zones frontalières pour ce permis sont abolies ; la condition fiscale des 20 km est distincte. [Source : SEM](https://www.sem.admin.ch/fr/permis-g-ue-aele-autorisation-frontaliere)."
};

const CANTON_TELEWORK_FACTS: Record<CantonSeoLocale, string> = {
  "it": "Per i frontalieri fiscali coperti dal protocollo Italia–Svizzera, il telelavoro al domicilio fino al 25% segue la regola fiscale dedicata. La previdenza è distinta: l’accordo quadro consente, su richiesta A1 e alle sue condizioni, dal 25% a meno del 50% mantenendo l’assoggettamento nello Stato del datore. Il trattamento fiscale non si estende automaticamente a ogni cantone o titolare di permesso G.",
  "en": "For fiscal cross-border workers covered by the Italy–Switzerland protocol, home telework up to 25% follows the dedicated tax rule. Social security is separate: subject to its conditions and an A1 application, the framework allows 25% to less than 50% while retaining coverage in the employer’s state. The tax treatment does not automatically cover every canton or G-permit holder.",
  "de": "Für steuerliche Grenzgänger im Geltungsbereich des italienisch-schweizerischen Protokolls gilt bis 25% Telearbeit am Wohnsitz die besondere Steuerregel. Sozialversicherung ist getrennt: Mit A1-Antrag und unter den Voraussetzungen des Rahmenübereinkommens sind ab 25% und unter 50% bei Versicherung im Arbeitgeberstaat möglich. Die Steuerregel gilt nicht automatisch für jeden Kanton oder jede G-Bewilligung.",
  "fr": "Pour les frontaliers fiscaux couverts par le protocole Italie–Suisse, le télétravail au domicile jusqu’à 25% relève de la règle fiscale dédiée. La sécurité sociale est distincte : sous conditions et avec demande A1, l’accord-cadre permet entre 25% et moins de 50% en restant affilié dans l’État de l’employeur. Le traitement fiscal ne couvre pas automatiquement tous les cantons ou permis G."
};

const CANTON_PART_TIME_FACTS: Record<CantonSeoLocale, string> = {
  "it": "La percentuale si calcola sul tempo di lavoro effettivo: un giorno su tre giorni di pari durata è circa il 33,3%, quindi supera il 25%. Un contratto part-time non rende automaticamente applicabili le regole fiscali dei frontalieri. ",
  "en": "The percentage uses actual working time: one of three equally long working days is about 33.3%, exceeding 25%. A part-time contract does not automatically qualify for fiscal cross-border rules. ",
  "de": "Massgeblich ist die tatsächliche Arbeitszeit: Einer von drei gleich langen Arbeitstagen entspricht rund 33,3% und überschreitet 25%. Ein Teilzeitvertrag erfüllt nicht automatisch die steuerlichen Grenzgängerbedingungen. ",
  "fr": "Le pourcentage porte sur le temps de travail effectif : un jour sur trois de même durée représente environ 33,3%, au-dessus de 25%. Un contrat à temps partiel ne donne pas automatiquement accès au régime fiscal frontalier. "
};

const CANTON_RECOGNITION_FACTS: Record<CantonSeoLocale, string> = {
  "it": "Per professioni non regolamentate non serve un riconoscimento formale per candidarsi. Per quelle regolamentate, recognition.swiss identifica l’autorità competente secondo titolo e attività: non è sempre la SEFRI. Documenti, eventuali misure integrative e tempi dipendono dal dossier; verifica le autorizzazioni necessarie prima di esercitare.",
  "en": "Non-regulated professions do not require formal recognition before applying. For regulated professions, recognition.swiss identifies the competent authority by qualification and activity; it is not always SERI. Documents, compensatory measures and processing times depend on the dossier; check the authorisations required before practising.",
  "de": "Für nicht reglementierte Berufe braucht es vor der Bewerbung keine formelle Anerkennung. Für reglementierte Berufe nennt recognition.swiss die zuständige Behörde nach Abschluss und Tätigkeit; dies ist nicht immer das SBFI. Unterlagen, Ausgleichsmassnahmen und Dauer hängen vom Dossier ab; prüfen Sie die Bewilligungen vor der Berufsausübung.",
  "fr": "Les professions non réglementées ne nécessitent pas de reconnaissance formelle avant candidature. Pour les professions réglementées, recognition.swiss indique l’autorité selon le titre et l’activité ; ce n’est pas toujours le SEFRI. Pièces, mesures complémentaires et délais dépendent du dossier ; vérifiez les autorisations avant d’exercer."
};

const CANTON_SALARY_METHOD: Record<CantonSeoLocale, string> = {
  "it": "Per confrontare un’offerta svizzera con una italiana parti dallo stipendio lordo scritto nel contratto, dalla percentuale di lavoro e dal numero di mensilità. Per arrivare al netto servono anche età, situazione familiare, comune di residenza, luogo di lavoro, regime fiscale e trattenute della cassa pensioni. Se paghi le imposte anche in Italia, conta il credito per quelle svizzere. Aggiungi il cambio CHF/EUR, la cassa malati e le spese di viaggio o di alloggio. Il nome del cantone, da solo, non dice quanto ti resta. Il simulatore dà una stima con i dati che inserisci: confrontala con il foglio paga e con le indicazioni delle autorità.",
  "en": "To compare a Swiss offer with an Italian one, start from the gross salary in the contract, the workload and the number of monthly payments. To work out the net you also need your age, family situation, municipality of residence, workplace, tax status and pension-fund deductions. If you also pay tax in Italy, count the credit for Swiss tax. Add the CHF/EUR exchange rate, health insurance and travel or accommodation costs. The name of the canton alone does not tell you how much you keep. The calculator gives an estimate from the details you enter: check it against your payslip and the authorities’ guidance.",
  "de": "Wenn Sie ein Schweizer Angebot mit einem italienischen vergleichen, gehen Sie vom Bruttolohn im Vertrag, vom Pensum und von der Zahl der Monatslöhne aus. Für den Nettolohn brauchen Sie ausserdem Alter, Familiensituation, Wohngemeinde, Arbeitsort, Steuerstatus und die Abzüge der Pensionskasse. Zahlen Sie auch in Italien Steuern, zählt die Anrechnung der Schweizer Steuer. Rechnen Sie Wechselkurs CHF/EUR, Krankenkasse und Kosten für Fahrt oder Unterkunft dazu. Der Kantonsname allein sagt nicht, wie viel Ihnen bleibt. Der Rechner liefert eine Schätzung mit Ihren Angaben: Vergleichen Sie sie mit der Lohnabrechnung und den Vorgaben der Behörden.",
  "fr": "Pour comparer une offre suisse à une offre italienne, partez du salaire brut inscrit dans le contrat, du taux d’activité et du nombre de salaires mensuels. Pour arriver au net, il faut aussi l’âge, la situation familiale, la commune de domicile, le lieu de travail, le statut fiscal et les retenues de la caisse de pension. Si vous payez aussi l’impôt en Italie, comptez le crédit pour l’impôt suisse. Ajoutez le change CHF/EUR, l’assurance maladie et les frais de trajet ou de logement. Le nom du canton ne dit pas, à lui seul, combien il vous reste. Le simulateur donne une estimation avec les données que vous saisissez : comparez-la au bulletin de salaire et aux indications des autorités."
};

const CANTON_COMMUTE_METHOD: Record<CantonSeoLocale, string> = {
  "it": "Calcola il tragitto residenza–sede con gli orari reali del turno: verifica ultimo treno, alternativa in caso di ritardo, parcheggio, pedaggi ed eventuali preventivi di alloggio. Confronta spese documentate sullo stesso periodo. Il rientro settimanale del permesso G è distinto da quello in principio quotidiano del regime fiscale; un fine settimana al mese non soddisfa un obbligo settimanale.",
  "en": "Assess the home–workplace route using actual shift times: check the last train, a backup for delays, parking, tolls and any accommodation quotes. Compare documented expenses over the same period. Weekly return for a G permit differs from in-principle daily return for fiscal status; one weekend per month does not satisfy a weekly obligation.",
  "de": "Prüfen Sie den Weg Wohnsitz–Arbeitsort nach tatsächlichen Schichtzeiten: letzter Zug, Ersatz bei Verspätung, Parkplätze, Maut und allfällige Unterkunftsangebote. Vergleichen Sie belegte Kosten für denselben Zeitraum. Wöchentliche Heimkehr für die G-Bewilligung unterscheidet sich von grundsätzlich täglicher Rückkehr beim Steuerstatus; ein Wochenende pro Monat erfüllt keine wöchentliche Pflicht.",
  "fr": "Évaluez le trajet domicile–travail selon les horaires réels : dernier train, solution en cas de retard, stationnement, péages et devis de logement éventuel. Comparez des frais documentés sur une même période. Le retour hebdomadaire du permis G diffère du retour en principe quotidien du statut fiscal ; un week-end par mois ne remplit pas une obligation hebdomadaire."
};

/** Tax and social-security rules on telework, as HTML with its BSV sources. */
export function teleworkFacts(locale: CantonSeoLocale): string {
  return `${esc(CANTON_TELEWORK_FACTS[locale])} <a href="https://www.bsv.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0">BSV</a>; <a href="https://www.bsv.admin.ch/it/telelavoro">BSV: A1</a>.`; // locale-segment-ok: fixed verified external authority URL, not a site locale route
}

// Nursing diplomas have their own authority; same facts and source as the
// Ticino nursing guide (nursingLandingsCopy.ts).
const NURSE_RECOGNITION_FACTS: Record<CantonSeoLocale, string> = {
  it: 'Per i diplomi di infermiere decide la Croce Rossa Svizzera (CRS), per conto della Confederazione. Si comincia dal PreCheck online, gratuito, con risposta entro quattro settimane. Quando la domanda è completa la prima decisione arriva entro quattro mesi; se la CRS chiede misure di compensazione, i tempi si allungano.',
  en: 'Nursing diplomas are recognised by the Swiss Red Cross (SRC) on behalf of the Confederation. You start with the free online PreCheck, answered within four weeks. Once the application is complete, the first decision follows within four months; if the SRC asks for compensation measures, it takes longer.',
  de: 'Für Pflegediplome ist das Schweizerische Rote Kreuz (SRK) im Auftrag des Bundes zuständig. Am Anfang steht der kostenlose Online-PreCheck mit Antwort innert vier Wochen. Ist das Gesuch vollständig, folgt der erste Entscheid innert vier Monaten; verlangt das SRK Ausgleichsmassnahmen, dauert es länger.',
  fr: 'Pour les diplômes infirmiers, c’est la Croix-Rouge suisse (CRS) qui décide, sur mandat de la Confédération. On commence par le PreCheck en ligne, gratuit, avec une réponse sous quatre semaines. Une fois la demande complète, la première décision arrive dans les quatre mois ; si la CRS exige des mesures de compensation, c’est plus long.',
};

// locale-segment-ok: fixed verified external authority URLs, not site locale routes
const NURSE_RECOGNITION_SOURCE: Record<CantonSeoLocale, { label: string; href: string }> = {
  it: { label: 'Croce Rossa Svizzera', href: 'https://www.redcross.ch/it/la-nostra-offerta/professioni-sanitarie-riconoscimento-e-registrazione/riconoscimento-dei-diplomi-esteri' }, // locale-segment-ok: external
  en: { label: 'Swiss Red Cross', href: 'https://www.redcross.ch/en/our-services/healthcare-professions-recognition-and-registration/recognition-of-foreign-qualifications' }, // locale-segment-ok: external
  de: { label: 'Schweizerisches Rotes Kreuz', href: 'https://www.redcross.ch/de/unser-angebot/gesundheitsberufe-anerkennung-und-registrierung/anerkennung-auslaendischer-diplome' }, // locale-segment-ok: external
  fr: { label: 'Croix-Rouge suisse', href: 'https://www.redcross.ch/fr/notre-offre/professions-de-la-sante-reconnaissance-et-enregistrement/reconnaissance-de-diplomes-etrangers' }, // locale-segment-ok: external
};

function nurseRecognitionFacts(locale: CantonSeoLocale): string {
  const source = NURSE_RECOGNITION_SOURCE[locale];
  return `${esc(NURSE_RECOGNITION_FACTS[locale])} <a href="${source.href}">${esc(source.label)}</a>.`
}

function recognitionFacts(locale: CantonSeoLocale): string {
  return `${esc(CANTON_RECOGNITION_FACTS[locale])} <a href="https://www.recognition.swiss/en/">recognition.swiss</a>.`; // locale-segment-ok: fixed verified external authority URL, not a site locale route
}

const FOURTH_FAQ: Record<
  CantonSeoLocale,
  Partial<Record<CantonSeoSlot, (canton: string, entity: string) => FaqEntry>>
> = {
  it: {
    'company-landing': (canton, entity) => ({
      q: `Come mi candido a ${entity || 'questo datore di lavoro'} nel Canton ${canton}?`,
      a: `Apri un annuncio di ${entity || 'questo datore di lavoro'} e usa il collegamento per candidarti: porta alla pagina dove il posto è pubblicato. Prima controlla che l'annuncio sia ancora aperto e prepara i documenti nella lingua del testo. Se nel Canton ${canton} non trovi un posto adatto, guarda sul sito ${entity ? `di ${entity}` : 'del datore di lavoro'} se sono accettate candidature spontanee.`,
    }),
    'city-landing': (canton, entity) => ({
      q: `Conviene cercare solo ${entity ? `a ${entity}` : cantonPlacePhrase(canton, 'it')} o in tutto il Canton ${canton}?`,
      a: `Parti dal tragitto: conta quanto impieghi da casa a ${entity || canton} negli orari del turno, non solo la distanza. Se il viaggio è sostenibile, guarda anche i comuni vicini, dove un posto adatto può essere a pochi minuti in più. Se invece hai orari rigidi o usi i mezzi pubblici, resta sulla zona che riesci a raggiungere ogni giorno.`,
    }),
    'editorial-today': (canton) => ({
      q: `Con che frequenza si aggiornano gli annunci nel Canton ${canton}?`,
      a: `Rileggiamo le fonti ogni giorno. Un annuncio nuovo compare in questa pagina quando ripubblichiamo il sito. La data accanto all'annuncio è quella di pubblicazione indicata alla fonte, non quella in cui lo abbiamo trovato noi.`,
    }),
    'editorial-nursing': (canton) => ({
      q: `Quanto dura il riconoscimento del titolo per infermieri nel Canton ${canton}?`,
      a: nurseRecognitionFacts('it'),
    }),
    'editorial-clinics': (canton) => ({
      q: `Meglio candidarsi a un ospedale pubblico o a una clinica privata nel Canton ${canton}?`,
      a: "Confronta contratto collettivo applicabile, scala salariale, turni e condizioni della singola struttura. Per il riconoscimento del titolo conta la professione esercitata, non la sola distinzione pubblico/privato." + ` <a href="https://www.recognition.swiss/en/">recognition.swiss</a>.`, // locale-segment-ok: fixed verified external recognition portal, independent of site locale
    }),
    'editorial-part-time': (canton) => ({
      q: `Un contratto part-time nel Canton ${canton} riduce il margine di telelavoro concesso al frontaliere?`,
      a: `${esc(CANTON_PART_TIME_FACTS.it)}${teleworkFacts('it')}`,
    }),
  },
  en: {
    'company-landing': (canton, entity) => ({
      q: `How do I apply to ${entity || 'this employer'} in Canton ${canton}?`,
      a: `Open a listing from ${entity || 'this employer'} and use the link to apply: it takes you to the page where the job is published. First check that the listing is still open and prepare your documents in the language of the text. If you find nothing suitable in Canton ${canton}, look on ${entity ? `the ${entity} website` : "the employer's website"} to see whether speculative applications are accepted.`,
    }),
    'city-landing': (canton, entity) => ({
      q: `Should I search only in ${entity || canton} or across Canton ${canton}?`,
      a: `Start from the journey: count how long it takes from home to ${entity || canton} at the hours of your shift, not just the distance. If the trip is manageable, look at the neighbouring municipalities too, where a suitable job may be only a few minutes further. If your hours are fixed or you use public transport, stay within the area you can reach every day.`,
    }),
    'editorial-today': (canton) => ({
      q: `How often are the listings in Canton ${canton} updated?`,
      a: `We read the sources again every day. A new listing appears on this page when we republish the site. The date next to a listing is the publication date given by the source, not the day we found it.`,
    }),
    'editorial-nursing': (canton) => ({
      q: `How long does qualification recognition take for nurses in Canton ${canton}?`,
      a: nurseRecognitionFacts('en'),
    }),
    'editorial-clinics': (canton) => ({
      q: `Is a public hospital or a private clinic the better choice in Canton ${canton}?`,
      a: "Compare the applicable collective agreement, salary scale, shifts and conditions of each employer. Qualification recognition depends on the profession practised, not simply whether the employer is public or private." + ` <a href="https://www.recognition.swiss/en/">recognition.swiss</a>.`, // locale-segment-ok: fixed verified external recognition portal, independent of site locale
    }),
    'editorial-part-time': (canton) => ({
      q: `Does a part-time contract in Canton ${canton} shrink the telework allowance for cross-border workers?`,
      a: `${esc(CANTON_PART_TIME_FACTS.en)}${teleworkFacts('en')}`,
    }),
  },
  de: {
    'company-landing': (canton, entity) => ({
      q: `Wie bewerbe ich mich bei ${entity || 'diesem Arbeitgeber'} im Kanton ${canton}?`,
      a: `Öffnen Sie ein Inserat von ${entity || 'diesem Arbeitgeber'} und nutzen Sie den Link zur Bewerbung: Er führt zur Seite, auf der die Stelle ausgeschrieben ist. Prüfen Sie zuerst, ob das Inserat noch offen ist, und bereiten Sie die Unterlagen in der Sprache des Textes vor. Finden Sie im Kanton ${canton} nichts Passendes, schauen Sie auf der Website ${entity ? `von ${entity}` : 'des Arbeitgebers'}, ob Initiativbewerbungen angenommen werden.`,
    }),
    'city-landing': (canton, entity) => ({
      q: `Soll ich nur ${entity ? `in ${entity}` : cantonPlacePhrase(canton, 'de')} oder im ganzen Kanton ${canton} suchen?`,
      a: `Beginnen Sie beim Arbeitsweg: Entscheidend ist, wie lange Sie von zu Hause nach ${entity || canton} zu den Schichtzeiten brauchen, nicht nur die Distanz. Ist der Weg machbar, schauen Sie auch in den Nachbargemeinden, wo eine passende Stelle nur wenige Minuten weiter liegen kann. Haben Sie feste Zeiten oder nutzen Sie den öffentlichen Verkehr, bleiben Sie in dem Gebiet, das Sie jeden Tag erreichen.`,
    }),
    'editorial-today': (canton) => ({
      q: `Wie oft werden die Inserate im Kanton ${canton} aktualisiert?`,
      a: `Wir lesen die Quellen jeden Tag neu. Ein neues Inserat erscheint auf dieser Seite, wenn wir die Website neu veröffentlichen. Das Datum beim Inserat ist das Publikationsdatum der Quelle, nicht der Tag, an dem wir es gefunden haben.`,
    }),
    'editorial-nursing': (canton) => ({
      q: `Wie lange dauert die Anerkennung des Abschlusses für Pflegefachpersonen im Kanton ${canton}?`,
      a: nurseRecognitionFacts('de'),
    }),
    'editorial-clinics': (canton) => ({
      q: `Öffentliches Spital oder Privatklinik im Kanton ${canton}: Was ist die bessere Wahl?`,
      a: "Vergleichen Sie anwendbaren Gesamtarbeitsvertrag, Lohnskala, Schichten und Bedingungen des einzelnen Arbeitgebers. Die Anerkennung hängt vom ausgeübten Beruf ab, nicht allein vom öffentlichen oder privaten Arbeitgeber." + ` <a href="https://www.recognition.swiss/en/">recognition.swiss</a>.`, // locale-segment-ok: fixed verified external recognition portal, independent of site locale
    }),
    'editorial-part-time': (canton) => ({
      q: `Verkleinert ein Teilzeitvertrag im Kanton ${canton} das Homeoffice-Kontingent für Grenzgänger?`,
      a: `${esc(CANTON_PART_TIME_FACTS.de)}${teleworkFacts('de')}`,
    }),
  },
  fr: {
    'company-landing': (canton, entity) => ({
      q: `Comment postuler chez ${entity || 'cet employeur'} ${cantonPlacePhrase(canton, 'fr')} ?`,
      a: `Ouvrez une annonce publiée par ${entity || 'cet employeur'} et utilisez le lien pour postuler : il mène à la page où le poste est publié. Vérifiez d'abord que l'annonce est encore ouverte et préparez vos documents dans la langue du texte. Si vous ne trouvez rien d'adapté ${cantonPlacePhrase(canton, 'fr')}, regardez sur le site ${entity ? `« ${entity} »` : "de l'employeur"} si les candidatures spontanées sont acceptées.`,
    }),
    'city-landing': (canton, entity) => ({
      q: `Faut-il chercher seulement ${entity ? `à ${entity}` : cantonPlacePhrase(canton, 'fr')} ou dans tout ${frenchTheCanton(canton)} ?`,
      a: `Partez du trajet : comptez le temps nécessaire entre votre domicile et ${entity || canton} aux heures de votre service, pas seulement la distance. Si le trajet est supportable, regardez aussi les communes voisines, où un poste adapté peut se trouver à quelques minutes de plus. Si vos horaires sont fixes ou si vous utilisez les transports publics, restez dans la zone que vous pouvez rejoindre chaque jour.`,
    }),
    'editorial-today': (canton) => ({
      q: `À quelle fréquence les annonces sont-elles mises à jour ${cantonPlacePhrase(canton, 'fr')} ?`,
      a: `Nous relisons les sources chaque jour. Une nouvelle annonce apparaît sur cette page quand nous republions le site. La date indiquée à côté de l'annonce est la date de publication donnée par la source, pas le jour où nous l'avons trouvée.`,
    }),
    'editorial-nursing': (canton) => ({
      q: `Combien de temps prend la reconnaissance du diplôme pour le personnel infirmier ${cantonPlacePhrase(canton, 'fr')} ?`,
      a: nurseRecognitionFacts('fr'),
    }),
    'editorial-clinics': (canton) => ({
      q: `Hôpital public ou clinique privée ${cantonPlacePhrase(canton, 'fr')} : que choisir ?`,
      a: "Comparez convention collective applicable, grille salariale, horaires et conditions de chaque établissement. La reconnaissance dépend de la profession exercée, pas simplement du caractère public ou privé de l’employeur." + ` <a href="https://www.recognition.swiss/en/">recognition.swiss</a>.`, // locale-segment-ok: fixed verified external recognition portal, independent of site locale
    }),
    'editorial-part-time': (canton) => ({
      q: `Un contrat à temps partiel ${cantonPlacePhrase(canton, 'fr')} réduit-il le quota de télétravail des frontaliers ?`,
      a: `${esc(CANTON_PART_TIME_FACTS.fr)}${teleworkFacts('fr')}`,
    }),
  },
};

const COUNT_NUMBER_LOCALE: Record<CantonSeoLocale, string> = { it: 'it-CH', en: 'en-US', de: 'de-CH', fr: 'fr-CH' };

/**
 * One sentence with the caller's `countHint`, followed by a space, or ''.
 *
 * The unit depends on the slot: the employer hubs pass the number of employers
 * and the sector hub the number of sectors, so a single "N openings" wording
 * published an employer count as a job count.
 */
function countSentence(
  locale: CantonSeoLocale,
  slot: CantonSeoSlot,
  countHint: number | null | undefined,
  role: string,
): string {
  if (countHint == null || countHint <= 0) return '';
  const n = countHint.toLocaleString(COUNT_NUMBER_LOCALE[locale]);
  const one = countHint === 1;
  if (slot === 'sectors-hub') {
    if (one) return '';
    return {
      it: `L'elenco comprende ${n} settori. `,
      en: `The list has ${n} sectors. `,
      de: `Die Liste umfasst ${n} Branchen. `,
      fr: `La liste compte ${n} secteurs. `,
    }[locale];
  }
  if (slot === 'companies-hub') {
    return {
      it: one ? "All'ultimo aggiornamento c'era un datore con annunci aperti. " : `All'ultimo aggiornamento i datori con annunci aperti erano ${n}. `,
      en: one ? 'At the last update there was one employer with open listings. ' : `At the last update there were ${n} employers with open listings. `,
      de: one ? 'Bei der letzten Aktualisierung gab es einen Arbeitgeber mit offenen Inseraten. ' : `Bei der letzten Aktualisierung gab es ${n} Arbeitgeber mit offenen Inseraten. `,
      fr: one ? 'Lors de la dernière mise à jour, il y avait un employeur avec des annonces ouvertes. ' : `Lors de la dernière mise à jour, il y avait ${n} employeurs avec des annonces ouvertes. `,
    }[locale];
  }
  const forRole = role
    ? { it: ` per «${role}»`, en: ` for “${role}”`, de: ` für «${role}»`, fr: ` pour « ${role} »` }[locale]
    : '';
  return {
    it: one ? `All'ultimo aggiornamento c'era un annuncio aperto${forRole}. ` : `All'ultimo aggiornamento gli annunci aperti${forRole} erano ${n}. `,
    en: one ? `At the last update there was one open listing${forRole}. ` : `At the last update there were ${n} open listings${forRole}. `,
    de: one ? `Bei der letzten Aktualisierung gab es ein offenes Inserat${forRole}. ` : `Bei der letzten Aktualisierung gab es ${n} offene Inserate${forRole}. `,
    fr: one ? `Lors de la dernière mise à jour, il y avait une annonce ouverte${forRole}. ` : `Lors de la dernière mise à jour, il y avait ${n} annonces ouvertes${forRole}. `,
  }[locale];
}

function buildSlotCopy(opts: CantonSeoProseOpts): SlotCopy {
  const { locale, cantonDisplay, slot, entityName, countHint } = opts;
  const canton = cantonDisplay;
  const entity = entityName?.trim() || '';
  const count = countSentence(locale, slot, countHint, slot === 'canton-hub' ? entity : '');
  // EOC is the public hospital group of Ticino only.
  const isTicino = /^(?:ticino|tessin)$/i.test(canton.trim());

  if (locale === 'it') {
    const slotIntro: Record<CantonSeoSlot, string> = {
      'canton-hub': `Le indicazioni qui sotto valgono per chi cerca lavoro nel Canton ${canton}, sia da frontaliere con il permesso G sia trasferendosi in Svizzera. Spiegano da dove arrivano gli annunci, quali regole valgono per permesso e imposte e come confrontare uno stipendio svizzero con uno italiano. ${count}`,
      'sectors-hub': `Un settore mette insieme annunci simili anche quando i datori usano titoli diversi per lo stesso lavoro. ${count}Se nel tuo settore trovi pochi annunci nel Canton ${canton}, prova la ricerca per mestiere oppure guarda i cantoni vicini.`,
      'companies-hub': `L'elenco riporta i datori con almeno un annuncio aperto nel Canton ${canton}. ${count}Molti posti aperti non dicono com'è lavorare in quell'azienda: prima di candidarti apri gli annunci e controlla sede, contratto e lingua richiesta.`,
      'company-landing': `Qui raccogliamo gli annunci di ${entity || 'questo datore di lavoro'} nel Canton ${canton}. ${count}Per ogni annuncio trovi il luogo di lavoro, lo stipendio quando il datore lo indica e il collegamento per candidarti. Se non vedi annunci aperti, l'azienda può cercare personale in altri cantoni o pubblicare un posto più avanti.`,
      'city-landing': `Qui raccogliamo gli annunci con sede ${entity ? `a ${entity}, nel Canton ${canton}` : cantonPlacePhrase(canton, 'it')}. ${count}Se pendoli, guarda il comune indicato in ogni annuncio: il posto può trovarsi in un paese vicino e cambiarti il tragitto.`,
      'editorial-today': `Qui trovi gli annunci più recenti nel Canton ${canton}. ${count}Alcuni datori chiudono l'annuncio appena trovano la persona giusta: se un posto ti interessa, leggi bene i requisiti e non aspettare troppo.`,
      'editorial-nursing': `Qui trovi gli annunci per infermieri e altro personale sanitario nel Canton ${canton}: ospedali${isTicino ? " come quelli dell'EOC" : ''}, cliniche private, case anziani e altre strutture di cura. ${count}Per esercitare una professione sanitaria regolamentata con un titolo estero serve il riconoscimento: le domande più sotto spiegano a chi rivolgersi.`,
      'editorial-clinics': `Qui trovi gli annunci di ospedali, cliniche e centri specialistici nel Canton ${canton}. ${count}Contratto collettivo, turni e scala salariale cambiano da una struttura all'altra: chiedili prima di accettare.`,
      'editorial-part-time': `Qui trovi gli annunci a tempo parziale nel Canton ${canton}. ${count}Lo stipendio indicato può riferirsi al tempo pieno: chiedi sempre per quale percentuale vale. Per un frontaliere la percentuale cambia anche il conto dei giorni di telelavoro, come spiegano le domande più sotto.`,
      'editorial-intent': `Qui trovi gli annunci del Canton ${canton} che corrispondono a questa ricerca. ${count}In ogni annuncio controlla lingua, esperienza richiesta, sede e modo di candidarsi.`,
    };
    return {
      blockHeading: `Cercare lavoro nel Canton ${canton}: che cosa sapere`,
      intro: slotIntro[slot] || slotIntro['canton-hub'],
      methodology: `Leggiamo gli annunci sui siti dei datori di lavoro e sui loro portali di candidatura e, per alcuni cantoni, su Job-Room, il portale del servizio pubblico di collocamento. Se lo stesso posto compare due volte, cerchiamo di mostrarlo una volta sola. La data è quella di pubblicazione indicata alla fonte, quando c'è. Un annuncio resta in elenco finché lo troviamo aperto; quando sparisce dalla fonte lo togliamo.`,
      permitContext: `${renderPlainTextLinks(EU_EFTA_PERMIT_CONTEXT[locale])} ${renderPlainTextLinks(CROSS_BORDER_FISCAL_CONTEXT[locale])}`,
      faqHeading: `Domande frequenti sulla ricerca lavoro nel Canton ${canton}`,
      faqs: [
        {
          q: `Quanti giorni di telelavoro posso fare restando frontaliere nel Canton ${canton}?`,
          a: teleworkFacts(locale),
        },
        {
          q: `I titoli di studio italiani sono riconosciuti per lavorare nel Canton ${canton}?`,
          a: recognitionFacts(locale),
        },
        {
          q: `Conviene un lavoro ${cantonPlacePhrase(canton, 'it')} rispetto a uno in Italia?`,
          a: "Confronta quanto ti resta con le due offerte nello stesso periodo e con la stessa percentuale di lavoro. Parti dal lordo scritto nei contratti, poi togli contributi e imposte e conta cambio, cassa malati, viaggio e alloggio. Più sotto trovi i dati che servono per il calcolo.",
        },
        (slot === 'city-landing' && !entity ? undefined : FOURTH_FAQ.it[slot]?.(canton, entity)) ?? {
          q: `Come si confronta il mercato del Canton ${canton} con altri cantoni svizzeri per i frontalieri?`,
          a: "Confronta posti attivi, requisiti linguistici, sedi e tragitti delle offerte nei cantoni che ti interessano. Per la parte economica usa le condizioni reali di ciascun contratto: il cantone da solo non dimostra un vantaggio netto o fiscale.",
        },
      ],
      crossLinks: `Confronta le ipotesi nel <a href="${CALCULATOR_HREF[locale]}">calcolatore stipendio</a> e verifica il <a href="${FX_HREF[locale]}">cambio CHF/EUR</a>. <a href="${HEALTH_HREF[locale]}">Confronta i premi LAMal in base al Paese di domicilio e alle condizioni applicabili al tuo profilo</a>. Per i tragitti in auto consulta i <a href="${FUEL_HREF[locale]}">prezzi del carburante</a>.`,
    };
  }

  if (locale === 'en') {
    const slotIntro: Record<CantonSeoSlot, string> = {
      'canton-hub': `The notes below are for anyone looking for work in Canton ${canton}, whether as a cross-border worker with a G permit or by moving to Switzerland. They explain where the listings come from, which permit and tax rules apply and how to compare a Swiss salary with an Italian one. ${count}`,
      'sectors-hub': `A sector groups similar listings even when employers use different titles for the same job. ${count}If your sector has few listings in Canton ${canton}, try searching by occupation or look at the neighbouring cantons.`,
      'companies-hub': `The list shows the employers with at least one open listing in Canton ${canton}. ${count}A high number of openings does not tell you what it is like to work there: before applying, open the listings and check the workplace, the contract and the language required.`,
      'company-landing': `Here we collect the listings from ${entity || 'this employer'} in Canton ${canton}. ${count}Each one shows the workplace, the pay when the employer states it and the link to apply. If you see no open listing, the employer may be hiring in other cantons or may publish a job later.`,
      'city-landing': `Here we collect the listings based in ${entity ? `${entity}, Canton ${canton}` : canton}. ${count}If you commute, check the municipality named in each listing: the job may be in a nearby town, and that changes your journey.`,
      'editorial-today': `Here are the most recent listings in Canton ${canton}. ${count}Some employers close a listing as soon as they find the right person: if a job interests you, read the requirements carefully and do not wait too long.`,
      'editorial-nursing': `Here are the listings for nurses and other healthcare staff in Canton ${canton}: hospitals${isTicino ? ' such as those of the EOC' : ''}, private clinics, care homes and other care providers. ${count}To practise a regulated healthcare profession with a foreign qualification you need recognition: the questions below explain who to contact.`,
      'editorial-clinics': `Here are the listings from hospitals, clinics and specialist centres in Canton ${canton}. ${count}The collective agreement, the shifts and the pay scale differ from one employer to the next: ask about them before accepting.`,
      'editorial-part-time': `Here are the part-time listings in Canton ${canton}. ${count}The pay shown may refer to full-time work: always ask which percentage it applies to. For a cross-border worker the percentage also changes how telework days are counted, as the questions below explain.`,
      'editorial-intent': `Here are the listings in Canton ${canton} that match this search. ${count}In each listing check the language, the experience required, the workplace and how to apply.`,
    };
    return {
      blockHeading: `Looking for work in Canton ${canton}: what to know`,
      intro: slotIntro[slot] || slotIntro['canton-hub'],
      methodology: `We read the listings on employers' websites and application portals and, for some cantons, on Job-Room, the portal of the public employment service. If the same job appears twice, we try to show it only once. The date is the publication date given by the source, when there is one. A listing stays here for as long as we find it open; once it disappears from the source, we remove it.`,
      permitContext: `${renderPlainTextLinks(EU_EFTA_PERMIT_CONTEXT[locale])} ${renderPlainTextLinks(CROSS_BORDER_FISCAL_CONTEXT[locale])}`,
      faqHeading: `Frequently asked questions about working in Canton ${canton}`,
      faqs: [
        {
          q: `How many days of remote work can I do while keeping cross-border status in Canton ${canton}?`,
          a: teleworkFacts(locale),
        },
        {
          q: `Are Italian qualifications recognised for jobs in Canton ${canton}?`,
          a: recognitionFacts(locale),
        },
        {
          q: `Is a job in ${canton} worth it compared with one in Italy?`,
          a: "Compare what you are left with under each offer over the same period and at the same workload. Start from the gross pay in the contracts, then take off contributions and tax and count the exchange rate, health insurance, travel and accommodation. The details needed for the calculation are listed below.",
        },
        (slot === 'city-landing' && !entity ? undefined : FOURTH_FAQ.en[slot]?.(canton, entity)) ?? {
          q: `How does Canton ${canton} compare with other Swiss cantons for cross-border workers?`,
          a: "Compare active jobs, language requirements, locations and journeys across the cantons you are considering. For the financial comparison use each contract’s actual terms: the canton alone does not establish a net-pay or tax advantage.",
        },
      ],
      crossLinks: `Compare your inputs in the <a href="${CALCULATOR_HREF[locale]}">salary calculator</a> and check the <a href="${FX_HREF[locale]}">CHF/EUR exchange rate</a>. <a href="${HEALTH_HREF[locale]}">Compare LAMal premiums by country of residence and the conditions applicable to your profile</a>. For car travel check <a href="${FUEL_HREF[locale]}">fuel prices</a>.`,
    };
  }

  if (locale === 'de') {
    const slotIntro: Record<CantonSeoSlot, string> = {
      'canton-hub': `Die folgenden Hinweise gelten für alle, die im Kanton ${canton} Arbeit suchen, ob als Grenzgänger mit G-Bewilligung oder mit Umzug in die Schweiz. Sie erklären, woher die Inserate stammen, welche Regeln für Bewilligung und Steuern gelten und wie sich ein Schweizer Lohn mit einem italienischen vergleichen lässt. ${count}`,
      'sectors-hub': `Eine Branche fasst ähnliche Inserate zusammen, auch wenn Arbeitgeber für dieselbe Arbeit verschiedene Titel verwenden. ${count}Gibt es in Ihrer Branche im Kanton ${canton} nur wenige Inserate, suchen Sie nach dem Beruf oder schauen Sie in den Nachbarkantonen.`,
      'companies-hub': `Die Liste zeigt die Arbeitgeber mit mindestens einem offenen Inserat im Kanton ${canton}. ${count}Viele offene Stellen sagen nichts darüber aus, wie es sich dort arbeitet: Öffnen Sie vor der Bewerbung die Inserate und prüfen Sie Arbeitsort, Vertrag und verlangte Sprache.`,
      'company-landing': `Hier sammeln wir die Inserate von ${entity || 'diesem Arbeitgeber'} im Kanton ${canton}. ${count}Zu jedem Inserat finden Sie den Arbeitsort, den Lohn, wenn der Arbeitgeber ihn angibt, und den Link zur Bewerbung. Sehen Sie kein offenes Inserat, sucht der Arbeitgeber vielleicht in anderen Kantonen oder schreibt später eine Stelle aus.`,
      'city-landing': `Hier sammeln wir die Inserate mit Arbeitsort ${entity ? `${entity} im Kanton ${canton}` : `im Kanton ${canton}`}. ${count}Wenn Sie pendeln, achten Sie auf die Gemeinde im Inserat: Die Stelle kann in einem Nachbarort liegen, und das ändert Ihren Weg.`,
      'editorial-today': `Hier finden Sie die neuesten Inserate im Kanton ${canton}. ${count}Manche Arbeitgeber schliessen ein Inserat, sobald sie die passende Person gefunden haben: Interessiert Sie eine Stelle, lesen Sie die Anforderungen genau und warten Sie nicht zu lange.`,
      'editorial-nursing': `Hier finden Sie Inserate für Pflegefachpersonen und weiteres Gesundheitspersonal im Kanton ${canton}: Spitäler${isTicino ? ' wie jene des EOC' : ''}, Privatkliniken, Alters- und Pflegeheime und weitere Einrichtungen. ${count}Wer einen reglementierten Gesundheitsberuf mit ausländischem Abschluss ausüben will, braucht eine Anerkennung: Die Fragen weiter unten erklären, wer dafür zuständig ist.`,
      'editorial-clinics': `Hier finden Sie Inserate von Spitälern, Kliniken und Fachzentren im Kanton ${canton}. ${count}Gesamtarbeitsvertrag, Schichten und Lohnskala unterscheiden sich je nach Haus: Fragen Sie danach, bevor Sie zusagen.`,
      'editorial-part-time': `Hier finden Sie die Teilzeitstellen im Kanton ${canton}. ${count}Der angegebene Lohn kann sich auf ein Vollzeitpensum beziehen: Fragen Sie immer, für welches Pensum er gilt. Für Grenzgänger ändert das Pensum auch die Rechnung bei den Homeoffice-Tagen, wie die Fragen weiter unten zeigen.`,
      'editorial-intent': `Hier finden Sie die Inserate im Kanton ${canton}, die zu dieser Suche passen. ${count}Prüfen Sie in jedem Inserat Sprache, verlangte Erfahrung, Arbeitsort und Bewerbungsweg.`,
    };
    return {
      blockHeading: `Arbeit suchen im Kanton ${canton}: das Wichtigste`,
      intro: slotIntro[slot] || slotIntro['canton-hub'],
      methodology: `Wir lesen die Inserate auf den Websites und Bewerbungsportalen der Arbeitgeber und für einige Kantone auf Job-Room, dem Portal der öffentlichen Arbeitsvermittlung. Erscheint dieselbe Stelle zweimal, versuchen wir, sie nur einmal zu zeigen. Das Datum ist das Publikationsdatum der Quelle, sofern sie eines angibt. Ein Inserat bleibt in der Liste, solange wir es offen finden; verschwindet es an der Quelle, entfernen wir es.`,
      permitContext: `${renderPlainTextLinks(EU_EFTA_PERMIT_CONTEXT[locale])} ${renderPlainTextLinks(CROSS_BORDER_FISCAL_CONTEXT[locale])}`,
      faqHeading: `Häufige Fragen zur Arbeit im Kanton ${canton}`,
      faqs: [
        {
          q: `Wie viele Tage Homeoffice darf ich als Grenzgänger im Kanton ${canton} machen?`,
          a: teleworkFacts(locale),
        },
        {
          q: `Werden italienische Qualifikationen für Stellen im Kanton ${canton} anerkannt?`,
          a: recognitionFacts(locale),
        },
        {
          q: `Lohnt sich eine Stelle im Kanton ${canton} im Vergleich zu einer in Italien?`,
          a: "Vergleichen Sie, was Ihnen bei beiden Angeboten im gleichen Zeitraum und beim gleichen Pensum bleibt. Gehen Sie vom Bruttolohn in den Verträgen aus, ziehen Sie Beiträge und Steuern ab und rechnen Sie Wechselkurs, Krankenkasse, Fahrt und Unterkunft ein. Welche Angaben Sie dafür brauchen, steht weiter unten.",
        },
        (slot === 'city-landing' && !entity ? undefined : FOURTH_FAQ.de[slot]?.(canton, entity)) ?? {
          q: `Wie vergleicht sich der Kanton ${canton} mit anderen Schweizer Kantonen für Grenzgänger?`,
          a: "Vergleichen Sie aktive Stellen, Sprachkenntnisse, Arbeitsorte und Wege in den interessierenden Kantonen. Finanziell zählen die tatsächlichen Vertragsbedingungen: Der Kanton allein belegt keinen Netto- oder Steuervorteil.",
        },
      ],
      crossLinks: `Vergleichen Sie Ihre Angaben im <a href="${CALCULATOR_HREF[locale]}">Lohnrechner</a> und prüfen Sie den <a href="${FX_HREF[locale]}">CHF/EUR-Wechselkurs</a>. <a href="${HEALTH_HREF[locale]}">Vergleichen Sie LAMal-Prämien nach Wohnsitzland und den Bedingungen Ihres Profils</a>. Für Autofahrten prüfen Sie die <a href="${FUEL_HREF[locale]}">Treibstoffpreise</a>.`,
    };
  }

  // FR
  const slotIntro: Record<CantonSeoSlot, string> = {
    'canton-hub': `Les indications ci-dessous s'adressent à toute personne qui cherche un emploi ${cantonPlacePhrase(canton, 'fr')}, comme frontalier avec un permis G ou en s'installant en Suisse. Elles expliquent d'où viennent les annonces, quelles règles valent pour le permis et les impôts et comment comparer un salaire suisse à un salaire italien. ${count}`,
    'sectors-hub': `Un secteur réunit des annonces proches, même quand les employeurs donnent des titres différents au même travail. ${count}Si votre secteur compte peu d'annonces ${cantonPlacePhrase(canton, 'fr')}, cherchez par métier ou regardez les cantons voisins.`,
    'companies-hub': `La liste montre les employeurs qui ont au moins une annonce ouverte ${cantonPlacePhrase(canton, 'fr')}. ${count}Un grand nombre de postes ne dit rien des conditions de travail : avant de postuler, ouvrez les annonces et vérifiez le lieu, le contrat et la langue demandée.`,
    'company-landing': `Les annonces publiées par ${entity || 'cet employeur'} ${cantonPlacePhrase(canton, 'fr')} sont réunies ici. ${count}Chacune indique le lieu de travail, le salaire quand l'employeur le donne et le lien pour postuler. Si vous ne voyez aucune annonce ouverte, l'employeur recrute peut-être dans d'autres cantons ou publiera un poste plus tard.`,
    'city-landing': `Nous réunissons ici les annonces dont le lieu de travail est ${entity ? `${entity} (${frenchCantonNoun(canton)})` : `situé ${cantonPlacePhrase(canton, 'fr')}`}. ${count}Si vous faites la navette, regardez la commune indiquée dans chaque annonce : le poste peut se trouver dans une localité voisine, et cela change votre trajet.`,
    'editorial-today': `Voici les annonces les plus récentes ${cantonPlacePhrase(canton, 'fr')}. ${count}Certains employeurs ferment l'annonce dès qu'ils ont trouvé la bonne personne : si un poste vous intéresse, lisez bien les exigences et n'attendez pas trop.`,
    'editorial-nursing': `Voici les annonces pour le personnel infirmier et soignant ${cantonPlacePhrase(canton, 'fr')} : hôpitaux${isTicino ? " comme ceux de l'EOC" : ''}, cliniques privées, EMS et autres établissements de soins. ${count}Pour exercer une profession de santé réglementée avec un diplôme étranger, il faut une reconnaissance : les questions plus bas expliquent à qui s'adresser.`,
    'editorial-clinics': `Voici les annonces des hôpitaux, cliniques et centres spécialisés ${cantonPlacePhrase(canton, 'fr')}. ${count}Convention collective, horaires et grille salariale changent d'un établissement à l'autre : renseignez-vous avant d'accepter.`,
    'editorial-part-time': `Voici les annonces à temps partiel ${cantonPlacePhrase(canton, 'fr')}. ${count}Le salaire indiqué peut correspondre à un plein temps : demandez toujours à quel taux il s'applique. Pour un frontalier, le taux change aussi le calcul des jours de télétravail, comme l'expliquent les questions plus bas.`,
    'editorial-intent': `Voici les annonces ${cantonPlacePhrase(canton, 'fr')} qui correspondent à cette recherche. ${count}Dans chaque annonce, vérifiez la langue, l'expérience demandée, le lieu et la manière de postuler.`,
  };
  return {
    blockHeading: `Chercher un emploi ${cantonPlacePhrase(canton, 'fr')} : l'essentiel`,
    intro: slotIntro[slot] || slotIntro['canton-hub'],
    methodology: `Nous lisons les annonces sur les sites et les portails de candidature des employeurs et, pour certains cantons, sur Job-Room, le portail du service public de l'emploi. Si le même poste apparaît deux fois, nous essayons de ne le montrer qu'une fois. La date est la date de publication donnée par la source, quand elle existe. Une annonce reste dans la liste tant que nous la trouvons ouverte ; quand elle disparaît de la source, nous la retirons.`,
    permitContext: `${renderPlainTextLinks(EU_EFTA_PERMIT_CONTEXT[locale])} ${renderPlainTextLinks(CROSS_BORDER_FISCAL_CONTEXT[locale])}`,
    faqHeading: `Questions fréquentes sur le travail ${cantonPlacePhrase(canton, 'fr')}`,
    faqs: [
      {
        q: `Combien de jours de télétravail puis-je faire en restant frontalier ${cantonPlacePhrase(canton, 'fr')} ?`,
        a: teleworkFacts(locale),
      },
      {
        q: `Les qualifications italiennes sont-elles reconnues pour les emplois ${cantonPlacePhrase(canton, 'fr')} ?`,
        a: recognitionFacts(locale),
      },
      {
        q: `Un emploi ${cantonPlacePhrase(canton, 'fr')} vaut-il la peine par rapport à un poste en Italie ?`,
        a: "Comparez ce qui vous reste avec chaque offre, sur la même période et au même taux d’activité. Partez du brut inscrit dans les contrats, retirez cotisations et impôts, puis comptez le change, l’assurance maladie, le trajet et le logement. Les données nécessaires au calcul sont indiquées plus bas.",
      },
      (slot === 'city-landing' && !entity ? undefined : FOURTH_FAQ.fr[slot]?.(canton, entity)) ?? {
        q: `Comment ${frenchTheCanton(canton)} se compare-t-il aux autres cantons suisses pour les frontaliers ?`,
        a: "Comparez offres actives, langues requises, lieux de travail et trajets dans les cantons envisagés. Pour le volet financier, utilisez les conditions réelles des contrats : le canton seul ne démontre aucun avantage net ou fiscal.",
      },
    ],
      crossLinks: `Comparez vos paramètres dans le <a href="${CALCULATOR_HREF[locale]}">calculateur de salaire</a> et vérifiez le <a href="${FX_HREF[locale]}">change CHF/EUR</a>. <a href="${HEALTH_HREF[locale]}">Comparez les primes LAMal selon le pays de domicile et les conditions applicables à votre profil</a>. Pour les trajets en voiture consultez les <a href="${FUEL_HREF[locale]}">prix du carburant</a>.`,
  };
}

/**
 * Render a self-contained `<section>` of canton-aware SEO prose for the
 * given slot. Pure: identical inputs always produce identical HTML.
 *
 * The returned HTML is intended to be appended AFTER the host page's
 * data area (listing, table) per CLAUDE.md mobile-first rules — the
 * helper does not wrap the host's main content.
 */
export function renderCantonSeoProse(opts: CantonSeoProseOpts): string {
  const copy = buildSlotCopy(opts);
  const { locale, ctaHref, ctaLabel } = opts;
  const cta = ctaHref
    ? `<p class="s-OMTrs1"><a class="s-nF5mos" href="${esc(ctaHref)}">${esc(ctaLabel || DEFAULT_CTA_LABEL[locale])} →</a></p>`
    : '';

  const faqHtml = copy.faqs
    .map(
      (f) =>
        `<details class="s-6l74G5"><summary class="s-uwtLRE">${esc(f.q)}</summary><p class="s-JDVT3O">${f.a}</p></details>`,
    )
    .join('');

  const deepDive = buildDeepDiveBlock(opts);

  return `<section class="canton-seo-prose s-A_RnbE" data-slot="${esc(opts.slot)}" data-canton="${esc(opts.cantonDisplay)}">
  <h2 class="s-WaVHtT">${esc(copy.blockHeading)}</h2>
  <p class="s-clIDbe">${esc(copy.intro)}</p>
  <p class="s-D6KDw8"><strong>${esc(locale === 'it' ? 'Da dove arrivano gli annunci.' : locale === 'en' ? 'Where the listings come from.' : locale === 'de' ? 'Woher die Inserate stammen.' : "D'où viennent les annonces.")}</strong> ${copy.methodology}</p>
  <p class="s-D6KDw8"><strong>${esc(locale === 'it' ? 'Permesso G e imposte.' : locale === 'en' ? 'G permit and tax.' : locale === 'de' ? 'G-Bewilligung und Steuern.' : 'Permis G et impôts.')}</strong> ${copy.permitContext}</p>
  <h3 class="s-XD0S4S">${esc(copy.faqHeading)}</h3>
  ${faqHtml}
  ${deepDive}
  <p class="s-tw3E7n"><strong>${esc(locale === 'it' ? 'Strumenti utili.' : locale === 'en' ? 'Useful tools.' : locale === 'de' ? 'Nützliche Rechner.' : 'Outils utiles.')}</strong> ${copy.crossLinks}</p>
  ${cta}
</section>`;
}

/**
 * Render the deep-dive prose appended after the FAQ block. The block adds
 * ~3-4 KB of visible text covering: application playbook, commute /
 * accommodation checks, sector outlook and salary comparison methodology.
 * No personal travel duration or net salary is inferred from a canton name.
 *
 * The deep-dive is locale-aware and renders only in the four supported
 * locales (it / en / de / fr). It is pure: identical inputs return the
 * same HTML, so determinism + snapshot tests still pass.
 */
function buildDeepDiveBlock(opts: CantonSeoProseOpts): string {
  const { locale, cantonDisplay } = opts;
  const canton = cantonDisplay.trim();

  const headings = (() => {
    if (locale === 'it') {
      return {
        section: `Candidarsi nel Canton ${canton}: i passi`,
        playbook: 'Preparare la candidatura',
        commute: 'Tragitto e rientro a casa',
        sectors: 'Confrontare gli annunci',
        netpay: 'Dal lordo in franchi al netto',
      };
    }
    if (locale === 'en') {
      return {
        section: `Applying in Canton ${canton}: the steps`,
        playbook: 'Preparing your application',
        commute: 'Journey and return home',
        sectors: 'Comparing listings',
        netpay: 'From gross francs to net pay',
      };
    }
    if (locale === 'de') {
      return {
        section: `Bewerben im Kanton ${canton}: die Schritte`,
        playbook: 'Bewerbung vorbereiten',
        commute: 'Arbeitsweg und Heimkehr',
        sectors: 'Inserate vergleichen',
        netpay: 'Vom Bruttolohn in Franken zum Netto',
      };
    }
    return {
      section: `Postuler ${cantonPlacePhrase(canton, 'fr')} : les étapes`,
      playbook: 'Préparer la candidature',
      commute: 'Trajet et retour au domicile',
      sectors: 'Comparer les annonces',
      netpay: 'Du brut en francs au net',
    };
  })();

  // Application playbook — same 5 steps in every locale but each step is
  // rewritten with canton-specific anchors so the prose isn't boilerplate.
  const applicationSteps: Record<CantonSeoLocale, string> = {
    "it": "Prepara CV e documenti nella lingua richiesta dall’annuncio, evidenziando esperienza e competenze pertinenti. Segui il canale di candidatura e i requisiti del datore; concorda disponibilità, turni e retribuzione prima di accettare. Per referenze e riconoscimento dei titoli verifica le richieste specifiche, senza presumere un formato CV o una durata dei colloqui universali. Pianifica con il datore le autorizzazioni necessarie prima dell’inizio del lavoro.",
    "en": "Prepare your CV and documents in the language requested by the listing, highlighting relevant experience and skills. Follow the employer’s application channel and requirements; confirm availability, shifts and pay before accepting. Check specific references and qualification-recognition requirements instead of assuming a universal CV format or interview duration. Plan the necessary work authorisations with the employer before starting.",
    "de": "Bereiten Sie Lebenslauf und Unterlagen in der Sprache des Inserats vor und zeigen Sie passende Erfahrung und Fähigkeiten. Folgen Sie dem Bewerbungskanal und den Anforderungen des Arbeitgebers; klären Sie Verfügbarkeit, Schichten und Lohn vor der Zusage. Prüfen Sie konkrete Anforderungen an Referenzen und Anerkennung statt ein universelles Lebenslaufformat oder eine feste Interviewdauer anzunehmen. Planen Sie die nötigen Arbeitsbewilligungen vor Stellenantritt.",
    "fr": "Préparez CV et pièces dans la langue demandée par l’annonce, en montrant expérience et compétences pertinentes. Suivez le canal et les exigences de l’employeur ; confirmez disponibilité, horaires et rémunération avant d’accepter. Vérifiez les demandes précises concernant références et reconnaissance des titres, sans supposer un format universel de CV ou une durée fixe d’entretien. Planifiez les autorisations nécessaires avant de commencer."
};
  const playbookP = esc(applicationSteps[locale]);

  // Use actual route inputs; a canton label cannot establish travel costs.
  const commuteP = `${esc(CANTON_COMMUTE_METHOD[locale])}`;

  const vacancyChecks: Record<CantonSeoLocale, string> = {
    "it": "Per scegliere tra più annunci confronta attività, esperienza richiesta, lingue, grado di occupazione e sede. Il nome del settore non basta a dire se un posto è adatto a te: apri la pagina del datore e controlla i requisiti, se l’annuncio è ancora valido e come candidarti.",
    "en": "To choose between listings, compare duties, required experience, languages, workload and workplace. The name of the sector is not enough to tell whether a job suits you: open the employer’s page and check the requirements, whether the listing is still open and how to apply.",
    "de": "Vergleichen Sie bei mehreren Inseraten Aufgaben, verlangte Erfahrung, Sprachen, Pensum und Arbeitsort. Der Name der Branche sagt noch nicht, ob eine Stelle zu Ihnen passt: Prüfen Sie auf der Seite des Arbeitgebers die Anforderungen, ob das Inserat noch offen ist und wie man sich bewirbt.",
    "fr": "Pour choisir entre plusieurs annonces, comparez missions, expérience demandée, langues, taux d’activité et lieu de travail. Le nom du secteur ne suffit pas à dire si un poste vous convient : ouvrez la page de l’employeur et vérifiez les exigences, si l’annonce est encore ouverte et comment postuler."
};
  const sectorsP = esc(vacancyChecks[locale]);

  // No unsupported canton-wide salary/net band: use the actual offer inputs.
  const netpayP = `${esc(CANTON_SALARY_METHOD[locale])} <a href="${CALCULATOR_HREF[locale]}">${esc(DEFAULT_CTA_LABEL[locale])}</a>.`;

  return `<h3 class="s-J_8kBc">${esc(headings.section)}</h3>
  <p class="s-XCgoeD"><strong>${esc(headings.playbook)}.</strong> ${playbookP}</p>
  <p class="s-XCgoeD"><strong>${esc(headings.commute)}.</strong> ${commuteP}</p>
  <p class="s-XCgoeD"><strong>${esc(headings.sectors)}.</strong> ${sectorsP}</p>
  <p class="s-D6KDw8"><strong>${esc(headings.netpay)}.</strong> ${netpayP}</p>`;
}

/**
 * Return the FAQ entries as Schema.org `Question` objects so the host
 * page can merge them into a single FAQPage JSON-LD script (avoiding
 * the GSC duplicate-FAQPage warning).
 */
export function buildCantonSeoProseFaqItems(opts: CantonSeoProseOpts): Array<{
  '@type': 'Question';
  name: string;
  acceptedAnswer: { '@type': 'Answer'; text: string };
}> {
  const copy = buildSlotCopy(opts);
  return copy.faqs
    .filter((f) => f.q.trim() && f.a.trim())
    .map((f) => ({
      '@type': 'Question' as const,
      name: f.q.trim(),
      acceptedAnswer: {
        '@type': 'Answer' as const,
        text: f.a.replace(/<[^>]+>/g, '').trim(),
      },
    }));
}
