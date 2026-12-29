/**
 * Frontaliere-relevant prose blocks injected into the job-board listing
 * pages (paginated listings + recency hubs).
 *
 * Why this exists
 * ----------------
 * The Apr 2026 audit caught the paginated job listings (`/cerca-lavoro-ticino/pagina-2/`,
 * `/{locale}/find-jobs-ticino/page-3/`) at a 3-4 % visible-text/HTML ratio
 * because the body was just <h1> + one-line description + a list of 50 job
 * cards (lots of structured markup, very little prose). Semrush flags any
 * page below 10 %.
 *
 * The fix is to add COHERENT page-relevant content (CLAUDE.md non-negotiable
 * rule "Never accept thin content"): methodology paragraph, frontaliere
 * context (G-permit, withholding tax, LAMal vs SSN), and FAQ entries that
 * help the reader. To avoid template-wide duplication (Google penalty), the
 * prose is rotated deterministically by `pageNum % VARIANT_COUNT` so each
 * paginated page gets a distinct angle.
 *
 * No hidden text, no `display:none`, no boilerplate that repeats verbatim
 * across pages — Google penalises that. All prose uses the semantic colour
 * tokens from `index.css` (var(--color-body), var(--color-heading)) so it
 * works in both light and dark mode.
 */

import { CALC_HREF as SHARED_CALC_HREF } from './calcHref';
import { FX_HREF, HEALTH_HREF } from './comparatorHref';
import { SALARY_ESTIMATE_SUFFIX } from './salaryEstimateSuffix';

export type ListingProseLocale = 'it' | 'en' | 'de' | 'fr';

interface ListingProseVariant {
  /** Methodology paragraph: explains how the listing is curated. */
  methodology: string;
  /** Frontaliere-context paragraph: ties the listing to the cross-border use case. */
  context: string;
  /** Cross-link paragraph: nudges the reader to related comparators / calculator. */
  crossLinks: string;
  /** 3-FAQ block; rendered as <details><summary>. */
  faq: ReadonlyArray<{ question: string; answer: string }>;
  /** Practical example using inputs the reader can verify. */
  scenario: string;
}

interface ListingProseLabels {
  sectionHeading: string;
  faqHeading: string;
}

const LABELS: Record<ListingProseLocale, ListingProseLabels> = {
  it: {
    sectionHeading: 'Come usare al meglio le offerte di lavoro frontaliere',
    faqHeading: 'Domande frequenti sulle offerte di lavoro in Ticino',
  },
  en: {
    sectionHeading: 'How to make the most of cross-border job listings',
    faqHeading: 'Frequently asked questions about jobs in Ticino',
  },
  de: {
    sectionHeading: 'So holen Sie das Beste aus den Tessiner Stellenangeboten heraus',
    faqHeading: 'Häufige Fragen zu Jobs im Tessin für Grenzgänger',
  },
  fr: {
    sectionHeading: 'Comment tirer le meilleur des offres pour frontaliers',
    faqHeading: 'Questions fréquentes sur les emplois au Tessin',
  },
};

// ── Calculator + comparator slugs (locale-aware) ────────────────────
// Mirror of services/router.ts slug tables — kept inline here so the
// build plugin doesn't pull in the SPA router. If router slugs ever drift
// these strings need to follow.
// Re-exported single source (jobBoardCommuterContext) — the old local table
// pointed at '/' and sent users to the homepage instead of the simulator.
const CALC_HREF: Record<ListingProseLocale, string> = SHARED_CALC_HREF;
// FX_HREF / HEALTH_HREF come from the shared comparatorHref SSOT (canonical,
// curl-verified-200). Local copies had drifted to a dead orphan scheme (#1997).

const CALC_LABEL: Record<ListingProseLocale, string> = {
  it: 'calcolatore stipendio netto frontaliere',
  en: 'net cross-border salary calculator',
  de: 'Netto-Grenzgänger-Lohnrechner',
  fr: 'calculateur de salaire net frontalier',
};
const FX_LABEL: Record<ListingProseLocale, string> = {
  it: 'comparatore cambio CHF/EUR',
  en: 'CHF/EUR exchange comparator',
  de: 'CHF/EUR-Wechselkurs-Vergleich',
  fr: 'comparateur de change CHF/EUR',
};
const HEALTH_LABEL: Record<ListingProseLocale, string> = {
  it: 'comparatore casse malati LAMal',
  en: 'LAMal health-insurance comparator',
  de: 'LAMal-Krankenkassen-Vergleich',
  fr: 'comparateur des caisses maladie LAMal',
};

// ── Variant table ───────────────────────────────────────────────────
// Three angles per locale: compare pay, plan the commute, prepare an application.

const VARIANTS: Record<ListingProseLocale, ReadonlyArray<ListingProseVariant>> = {
  it: [
    {
      methodology: 'Raccogliamo offerte dai siti e dalle pagine carriera dei datori di lavoro, da Job-Room della SECO e dal portale dei concorsi del Cantone Ticino. Per leggere un annuncio insieme alla sua fonte, cerca il titolo e il nome del datore. Controlla che la sede citata nella descrizione corrisponda al luogo in cui lavoreresti.',
      context: 'Per confrontare due retribuzioni, parti dal lordo annuo e dalla percentuale di impiego. Chiedi quante mensilità sono previste e quali importi dipendono da turni o premi. Se vivi in Italia e rientri nel regime dei nuovi frontalieri, si applica la tassazione concorrente. La Svizzera trattiene l’imposta alla fonte e l’Italia tassa lo stipendio, riconoscendo un credito per l’imposta pagata in Svizzera secondo le regole applicabili. Tieni separate le spese del tragitto quando confronti il budget con quello del tuo lavoro attuale.',
      crossLinks: `Se hai un lordo indicato nell’offerta, prova il <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a>. Con il <a class="s-IjpSYt" href="${FX_HREF.it}">${FX_LABEL.it}</a> puoi valutare quanto cambia il budget in euro quando converti il salario.`,
      faq: [
        {
          question: 'Come confronto un lordo mensile con uno annuo?',
          answer: 'Chiedi quante mensilità sono comprese e quali componenti sono fisse. Riporta entrambi gli importi allo stesso periodo e confronta il carico orario.',
        },
        {
          question: 'Che cosa significa la dicitura accanto allo stipendio?',
          answer: `Se la scheda mostra ${SALARY_ESTIMATE_SUFFIX.it}, il compenso è stimato. Chiedi al datore quale fascia è prevista per il ruolo e se include le indennità.`,
        },
        {
          question: 'Quali dati mi servono per una stima del netto?',
          answer: 'Tieni a portata di mano il lordo, il luogo di lavoro e il comune di residenza. Verifica il regime fiscale applicabile e chiedi quali trattenute compariranno in busta paga.',
        },
      ],
      scenario: 'Se un’offerta indica il lordo mensile e l’altra quello annuo, chiedi il totale annuo fisso per entrambe. Confronta poi il netto stimato e tieni a parte le spese che cambierebbero con il nuovo lavoro.',
    },
    {
      methodology: 'Per tornare a un’offerta che ti interessa, annota titolo, sede e nome del datore di lavoro. Su una pagina dedicata alle offerte recenti, usa il periodo come primo filtro e controlla la scadenza o le istruzioni nella fonte quando prepari la candidatura. Sulle pagine successive puoi proseguire il confronto con altri annunci.',
      context: 'Quando scegli fra due sedi in Ticino, prova a ricostruire il percorso da casa al posto di lavoro. Il comune è un punto di partenza. L’indirizzo esatto, gli orari dei turni e l’ultimo tratto a piedi possono cambiare la scelta fra auto e mezzi pubblici. Chiedi anche in quali giorni devi essere in sede.',
      crossLinks: `Confronta lo stipendio stimato nel <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a> e valuta a parte il costo del tragitto. Se il tuo budget è in euro, controlla anche il <a class="s-IjpSYt" href="${FX_HREF.it}">${FX_LABEL.it}</a>.`,
      faq: [
        {
          question: 'Come verifico se il tragitto è compatibile con i turni?',
          answer: 'Controlla il percorso negli orari in cui viaggeresti. Con i mezzi pubblici verifica coincidenze e ultima corsa. In auto considera anche parcheggio e attesa al valico.',
        },
        {
          question: 'Quali costi inserisco nel confronto mensile?',
          answer: 'Conta i giorni in sede e i viaggi di andata e ritorno. Considera carburante, pedaggi, parcheggio e manutenzione oppure abbonamento e biglietti per le tratte aggiuntive.',
        },
        {
          question: 'Che cosa chiedo se il luogo di lavoro è generico?',
          answer: 'Chiedi l’indirizzo operativo, la frequenza degli spostamenti fra sedi e gli orari di presenza. Se è previsto il telelavoro, chiarisci da dove potrai svolgerlo.',
        },
      ],
      scenario: 'Per confrontare due offerte, prova a pianificare per ciascuna un giorno con ingresso presto e uno con uscita tardi. Usa gli stessi criteri per i due tragitti e verifica anche il rientro in caso di ritardo.',
    },
    {
      methodology: 'La descrizione dell’offerta aiuta a capire che cosa il datore cerca prima di aprire il modulo di candidatura. Leggi le mansioni e distingui i requisiti obbligatori da quelli preferenziali. Tieni una nota con il titolo esatto, il riferimento dell’annuncio quando c’è e i documenti richiesti.',
      context: 'Se vivi in Italia e stai valutando un impiego in Ticino, chiedi al datore con chi chiarire la richiesta del permesso e gli adempimenti prima dell’inizio. Controlla la lingua richiesta, gli eventuali documenti per una qualifica professionale e il luogo effettivo di lavoro. Questi dettagli aiutano a capire se puoi iniziare alla data proposta.',
      crossLinks: `Per organizzare il budget puoi usare il <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a> e confrontare i premi svizzeri con il <a class="s-IjpSYt" href="${HEALTH_HREF.it}">${HEALTH_LABEL.it}</a>.`,
      faq: [
        {
          question: 'Come adatto il CV all’offerta?',
          answer: 'Metti in evidenza le esperienze che corrispondono alle mansioni descritte. Per ciascuna, indica il tuo contributo e un risultato concreto che puoi spiegare durante il colloquio.',
        },
        {
          question: 'Che cosa preparo se l’annuncio chiede una qualifica?',
          answer: 'Prendi nota del titolo richiesto e chiedi quali attestati o traduzioni servono. Se la professione è regolamentata, verifica la procedura presso l’autorità competente.',
        },
        {
          question: 'Che cosa verifico prima di inviare i documenti?',
          answer: 'Apri la fonte indicata nell’annuncio, cerca il riferimento della posizione e segui le istruzioni del datore. Conserva il titolo, la sede e una copia dei documenti inviati.',
        },
      ],
      scenario: 'Se l’annuncio distingue tra conoscenze richieste e preferenziali, rileggi il CV in quell’ordine. Collega prima le esperienze ai requisiti obbligatori e annota le domande da fare sulle mansioni e sulla sede.',
    },
  ],
  en: [
    {
      methodology: 'We collect vacancies from employer websites and careers pages, SECO’s Job-Room and the Canton of Ticino’s public vacancies portal. To check a listing against its source, look for the role title and employer name. Confirm that the workplace in the description is where you would actually be based.',
      context: 'Start a salary comparison with annual gross pay and working hours. Ask how many payments are made each year and whether any amounts depend on shifts or bonuses. If you live in Italy and qualify as a new frontier worker under the agreement, both countries tax your pay. Switzerland withholds tax and Italy taxes the salary, giving credit for the Swiss tax paid under the applicable rules. Keep commuting costs separate when comparing the offer with your current budget.',
      crossLinks: `If the offer gives gross pay, try the <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a>. Use the <a class="s-IjpSYt" href="${FX_HREF.en}">${FX_LABEL.en}</a> to see how converting your salary affects your budget in euros.`,
      faq: [
        {
          question: 'How do I compare monthly and annual gross pay?',
          answer: 'Ask how many payments are included and which amounts are fixed. Compare both offers over the same period and check the working hours.',
        },
        {
          question: 'What does the label next to the salary mean?',
          answer: `If the listing shows ${SALARY_ESTIMATE_SUFFIX.en}, the pay figure is an estimate. Ask the employer for the range for the role and whether it includes allowances.`,
        },
        {
          question: 'What do I need to estimate take-home pay?',
          answer: 'Have the gross pay, workplace and municipality of residence ready. Confirm the applicable tax treatment and ask what deductions will appear on your payslip.',
        },
      ],
      scenario: 'If one offer gives monthly gross pay and the other gives annual pay, ask for the fixed annual amount for both. Then compare estimated take-home pay and keep the expenses that would change with the new job separate.',
    },
    {
      methodology: 'To return to a vacancy, note the title, workplace and employer name. On a page of recent listings, use the time window as a first filter and check the deadline or instructions at the source when preparing your application. Continue to the following pages to compare more vacancies.',
      context: 'When choosing between two workplaces in Ticino, map the journey from home to each site. The municipality is a starting point. The exact address, shift times and final walk may affect whether driving or public transport suits you. Ask which days you would need to be on site.',
      crossLinks: `Compare estimated pay in the <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a> and work out travel costs separately. If you budget in euros, also check the <a class="s-IjpSYt" href="${FX_HREF.en}">${FX_LABEL.en}</a>.`,
      faq: [
        {
          question: 'How can I tell whether the commute fits my shifts?',
          answer: 'Check the route at the times you would actually travel. For public transport, check connections and the last service. For driving, allow for parking and the border crossing.',
        },
        {
          question: 'Which costs belong in the monthly comparison?',
          answer: 'Count days on site and return journeys. Include fuel, tolls, parking and maintenance, or a travel pass and tickets for additional legs.',
        },
        {
          question: 'What if the workplace is only given in general terms?',
          answer: 'Ask for the worksite address, how often you would travel between sites and when you need to be there. If remote work is offered, clarify where you can do it from.',
        },
      ],
      scenario: 'For each offer, plan a day with an early start and a day with a late finish. Use the same criteria for each journey and check how you would get home if delayed.',
    },
    {
      methodology: 'A vacancy description can show what the employer is looking for before you open the application form. Read the duties and distinguish required qualifications from preferred ones. Note the exact title, any vacancy reference and the documents requested.',
      context: 'If you live in Italy and are considering a job in Ticino, ask the employer whom to contact about the permit and the steps before starting. Check the language requirement, any documents needed for a professional qualification and where you would work. These details help you judge whether the proposed start date is realistic.',
      crossLinks: `To plan your budget, use the <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a> and compare Swiss insurance premiums with the <a class="s-IjpSYt" href="${HEALTH_HREF.en}">${HEALTH_LABEL.en}</a>.`,
      faq: [
        {
          question: 'How can I tailor my CV to the vacancy?',
          answer: 'Highlight experience relevant to the duties. Describe your contribution and a concrete result you can discuss in the interview.',
        },
        {
          question: 'What should I prepare if a qualification is required?',
          answer: 'Note the qualification and ask what certificates or translations are needed. For a regulated profession, check the procedure with the responsible authority.',
        },
        {
          question: 'What should I check before sending documents?',
          answer: 'Open the listed source, find the vacancy reference and follow the employer’s instructions. Keep the title, workplace and a copy of the documents you sent.',
        },
      ],
      scenario: 'If the listing separates essential and preferred skills, review your CV in that order. Match your experience to the essential requirements first, then note questions about the role and workplace.',
    },
  ],
  de: [
    {
      methodology: 'Wir sammeln Stellen von Websites und Karriereseiten der Arbeitgeber, von Job-Room des SECO und vom Stellenportal des Kantons Tessin. Wenn Sie ein Inserat mit der Quelle abgleichen möchten, suchen Sie nach Stellenbezeichnung und Arbeitgeber. Prüfen Sie, ob der genannte Standort Ihr tatsächlicher Arbeitsort wäre.',
      context: 'Vergleichen Sie zuerst den Jahresbruttolohn und das Arbeitspensum. Fragen Sie nach der Anzahl der Lohnzahlungen und danach, welche Beträge von Schichten oder Boni abhängen. Wenn Sie in Italien wohnen und nach dem Abkommen als neuer Grenzgänger gelten, besteuern beide Länder Ihren Lohn. Die Schweiz erhebt Quellensteuer. Italien besteuert den Lohn und rechnet die in der Schweiz gezahlte Steuer nach den geltenden Regeln an. Rechnen Sie die Kosten für den Arbeitsweg separat, wenn Sie Ihr Budget mit dem heutigen vergleichen.',
      crossLinks: `Wenn ein Angebot den Bruttolohn nennt, nutzen Sie den <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a>. Der <a class="s-IjpSYt" href="${FX_HREF.de}">${FX_LABEL.de}</a> hilft Ihnen zu prüfen, wie sich der Umtausch auf Ihr Budget in Euro auswirkt.`,
      faq: [
        {
          question: 'Wie vergleiche ich Monats- und Jahresbruttolohn?',
          answer: 'Fragen Sie nach der Anzahl der Zahlungen und den festen Lohnbestandteilen. Rechnen Sie beide Angebote auf denselben Zeitraum um und prüfen Sie die Arbeitszeit.',
        },
        {
          question: 'Was bedeutet der Hinweis neben dem Lohn?',
          answer: `Steht beim Lohn ${SALARY_ESTIMATE_SUFFIX.de}, handelt es sich um einen Schätzwert. Fragen Sie den Arbeitgeber nach der Lohnspanne und ob Zulagen darin enthalten sind.`,
        },
        {
          question: 'Welche Angaben brauche ich für eine Schätzung des Nettolohns?',
          answer: 'Halten Sie Bruttolohn, Arbeitsort und Wohngemeinde bereit. Prüfen Sie die anwendbare Besteuerung und fragen Sie nach den Abzügen auf der Lohnabrechnung.',
        },
      ],
      scenario: 'Nennt ein Angebot den Monatslohn und das andere den Jahreslohn, fragen Sie in beiden Fällen nach dem festen Jahresbetrag. Vergleichen Sie danach die Netto-Schätzungen und berechnen Sie getrennt, welche Ausgaben sich mit der neuen Stelle ändern würden.',
    },
    {
      methodology: 'Um ein Inserat wiederzufinden, notieren Sie Titel, Arbeitsort und Arbeitgeber. Nutzen Sie bei aktuellen Inseraten den Zeitraum als ersten Filter. Prüfen Sie bei der Vorbereitung der Bewerbung die Frist oder die Hinweise in der Quelle. Auf den folgenden Seiten können Sie weitere Angebote vergleichen.',
      context: 'Wenn Sie zwischen zwei Arbeitsorten im Tessin wählen, planen Sie den Weg von zu Hause zu jedem Standort. Die Gemeinde ist ein erster Anhaltspunkt. Adresse, Schichtzeiten und der letzte Fussweg können beeinflussen, ob Auto oder ÖV besser passen. Fragen Sie auch, an welchen Tagen Sie vor Ort sein müssen.',
      crossLinks: `Vergleichen Sie den geschätzten Lohn im <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a> und berechnen Sie die Fahrtkosten separat. Wenn Ihr Budget in Euro ist, prüfen Sie auch den <a class="s-IjpSYt" href="${FX_HREF.de}">${FX_LABEL.de}</a>.`,
      faq: [
        {
          question: 'Wie prüfe ich, ob der Arbeitsweg zu meinen Schichten passt?',
          answer: 'Prüfen Sie die Strecke zu Ihren tatsächlichen Reisezeiten. Achten Sie beim ÖV auf Anschlüsse und die letzte Verbindung, beim Auto auf Parkmöglichkeiten und Grenzübergang.',
        },
        {
          question: 'Welche Kosten gehören in den Monatsvergleich?',
          answer: 'Zählen Sie die Tage vor Ort und die Hin- und Rückfahrten. Berücksichtigen Sie Treibstoff, Maut, Parken und Unterhalt oder das Abo und Fahrkarten für zusätzliche Strecken.',
        },
        {
          question: 'Was frage ich, wenn der Arbeitsort ungenau ist?',
          answer: 'Fragen Sie nach der Adresse, nach Fahrten zwischen Standorten und nach den Präsenzzeiten. Falls Homeoffice angeboten wird, klären Sie, von wo Sie arbeiten dürfen.',
        },
      ],
      scenario: 'Planen Sie für jedes Angebot einen Tag mit frühem Beginn und einen mit spätem Feierabend. Vergleichen Sie die Wege mit denselben Kriterien und prüfen Sie auch die Heimfahrt bei Verspätungen.',
    },
    {
      methodology: 'Die Stellenbeschreibung zeigt, was der Arbeitgeber sucht, bevor Sie das Bewerbungsformular öffnen. Lesen Sie die Aufgaben und unterscheiden Sie Muss-Kriterien von erwünschten Qualifikationen. Notieren Sie den genauen Titel, eine allfällige Inseratenummer und die verlangten Unterlagen.',
      context: 'Wenn Sie in Italien wohnen und eine Stelle im Tessin prüfen, fragen Sie den Arbeitgeber nach der zuständigen Person für Bewilligung und Formalitäten vor Arbeitsbeginn. Klären Sie die verlangte Sprache, Unterlagen zum Berufsabschluss und den tatsächlichen Arbeitsort. Damit können Sie den vorgeschlagenen Eintrittstermin besser einschätzen.',
      crossLinks: `Für die Budgetplanung können Sie den <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a> verwenden und Schweizer Prämien im <a class="s-IjpSYt" href="${HEALTH_HREF.de}">${HEALTH_LABEL.de}</a> vergleichen.`,
      faq: [
        {
          question: 'Wie passe ich meinen Lebenslauf an die Stelle an?',
          answer: 'Heben Sie Erfahrungen hervor, die zu den Aufgaben passen. Beschreiben Sie Ihren Beitrag und ein konkretes Ergebnis, das Sie im Gespräch erläutern können.',
        },
        {
          question: 'Was bereite ich vor, wenn ein Abschluss verlangt wird?',
          answer: 'Notieren Sie den verlangten Abschluss und fragen Sie nach Zeugnissen oder Übersetzungen. Prüfen Sie bei einem reglementierten Beruf das Verfahren bei der zuständigen Stelle.',
        },
        {
          question: 'Was prüfe ich vor dem Versand der Unterlagen?',
          answer: 'Öffnen Sie die angegebene Quelle, suchen Sie die Referenz der Stelle und folgen Sie den Hinweisen des Arbeitgebers. Bewahren Sie Titel, Arbeitsort und eine Kopie der versandten Unterlagen auf.',
        },
      ],
      scenario: 'Wenn das Inserat Muss-Kriterien und erwünschte Kenntnisse trennt, prüfen Sie Ihren Lebenslauf in dieser Reihenfolge. Ordnen Sie zuerst Ihre Erfahrung den Muss-Kriterien zu und notieren Sie dann Fragen zu Aufgaben und Arbeitsort.',
    },
  ],
  fr: [
    {
      methodology: 'Nous recueillons les offres sur les sites et les pages carrières des employeurs, sur Job-Room du SECO et sur le portail des postes mis au concours par le canton du Tessin. Pour vérifier une annonce à la source, recherchez l’intitulé et le nom de l’employeur. Confirmez que le lieu indiqué correspond à votre futur site de travail.',
      context: 'Pour comparer deux rémunérations, partez du brut annuel et du taux d’activité. Demandez combien de versements sont prévus dans l’année et quels montants dépendent des horaires ou des primes. Si vous résidez en Italie et relevez du régime des nouveaux frontaliers, les deux pays imposent votre salaire. La Suisse prélève l’impôt à la source. L’Italie impose le salaire et impute l’impôt payé en Suisse selon les règles applicables. Comptez séparément les frais de trajet dans votre comparaison avec votre budget actuel.',
      crossLinks: `Si l’offre indique un salaire brut, utilisez le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a>. Le <a class="s-IjpSYt" href="${FX_HREF.fr}">${FX_LABEL.fr}</a> aide à déterminer l’effet de la conversion du salaire sur votre budget en euros.`,
      faq: [
        {
          question: 'Comment comparer un brut mensuel et un brut annuel ?',
          answer: 'Demandez combien de versements sont compris et quels montants sont fixes. Ramenez les deux offres à la même période et comparez le temps de travail.',
        },
        {
          question: 'Que signifie la mention à côté du salaire ?',
          answer: `Si le salaire porte la mention ${SALARY_ESTIMATE_SUFFIX.fr}, le montant est une estimation. Demandez à l’employeur la fourchette prévue pour le poste et si les indemnités sont incluses.`,
        },
        {
          question: 'Que faut-il pour estimer le salaire net ?',
          answer: 'Préparez le brut, le lieu de travail et la commune de résidence. Vérifiez le régime fiscal applicable et demandez quelles retenues apparaîtront sur la fiche de paie.',
        },
      ],
      scenario: 'Si une offre indique un brut mensuel et l’autre un brut annuel, demandez le montant annuel fixe pour chacune. Comparez ensuite le net estimé et calculez séparément les dépenses qui changeraient avec le nouvel emploi.',
    },
    {
      methodology: 'Pour retrouver une offre, notez son intitulé, son lieu de travail et son employeur. Sur une page d’annonces récentes, utilisez la période comme premier filtre, puis vérifiez le délai ou les consignes à la source quand vous préparez votre candidature. Parcourez les pages suivantes pour comparer d’autres offres.',
      context: 'Si vous hésitez entre deux sites au Tessin, tracez le trajet depuis votre domicile. La commune donne un premier repère. L’adresse exacte, les horaires de travail et le trajet final à pied peuvent changer le choix entre voiture et transports publics. Demandez aussi quels jours vous devrez être sur place.',
      crossLinks: `Comparez le salaire estimé dans le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a> et calculez les frais de trajet séparément. Si votre budget est en euros, consultez aussi le <a class="s-IjpSYt" href="${FX_HREF.fr}">${FX_LABEL.fr}</a>.`,
      faq: [
        {
          question: 'Comment vérifier si le trajet correspond à mes horaires ?',
          answer: 'Vérifiez l’itinéraire aux heures où vous voyagerez. En transports publics, regardez les correspondances et le dernier départ. En voiture, tenez compte du stationnement et du passage à la frontière.',
        },
        {
          question: 'Quels frais inclure dans la comparaison mensuelle ?',
          answer: 'Comptez les jours sur place et les allers-retours. Prévoyez carburant, péages, stationnement et entretien, ou l’abonnement et les billets pour les trajets supplémentaires.',
        },
        {
          question: 'Que demander si le lieu de travail reste vague ?',
          answer: 'Demandez l’adresse du site, la fréquence des déplacements entre sites et les horaires de présence. Si le télétravail est prévu, demandez d’où vous pourrez travailler.',
        },
      ],
      scenario: 'Pour chaque offre, planifiez une journée où vous commencez tôt et une autre où vous terminez tard. Utilisez les mêmes critères pour les deux trajets et vérifiez le retour en cas de retard.',
    },
    {
      methodology: 'La description d’un poste aide à comprendre les attentes de l’employeur avant d’ouvrir le formulaire de candidature. Lisez les missions et distinguez les exigences des qualifications souhaitées. Notez l’intitulé exact, la référence éventuelle et les pièces demandées.',
      context: 'Si vous habitez en Italie et envisagez un emploi au Tessin, demandez à l’employeur qui contacter pour le permis et les démarches avant l’entrée en poste. Vérifiez la langue demandée, les pièces liées à une qualification professionnelle et le lieu effectif de travail. Ces éléments aident à évaluer la date de début proposée.',
      crossLinks: `Pour préparer votre budget, utilisez le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a> et comparez les primes suisses dans le <a class="s-IjpSYt" href="${HEALTH_HREF.fr}">${HEALTH_LABEL.fr}</a>.`,
      faq: [
        {
          question: 'Comment adapter mon CV à l’offre ?',
          answer: 'Mettez en avant les expériences qui correspondent aux missions. Décrivez votre contribution et un résultat concret dont vous pourrez parler pendant l’entretien.',
        },
        {
          question: 'Que préparer si une qualification est demandée ?',
          answer: 'Notez le titre exigé et demandez quels certificats ou traductions fournir. Pour une profession réglementée, vérifiez la procédure auprès de l’autorité compétente.',
        },
        {
          question: 'Que vérifier avant d’envoyer mes documents ?',
          answer: 'Ouvrez la source indiquée, retrouvez la référence du poste et suivez les consignes de l’employeur. Conservez l’intitulé, le lieu de travail et une copie des documents envoyés.',
        },
      ],
      scenario: 'Si l’annonce distingue les compétences requises des compétences souhaitées, relisez votre CV dans cet ordre. Reliez d’abord votre expérience aux exigences et notez ensuite vos questions sur les missions et le lieu de travail.',
    },
  ],
};

const TOTAL_VARIANTS = VARIANTS.it.length;

function escAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pickVariant(locale: ListingProseLocale, seed: number): ListingProseVariant {
  const variants = VARIANTS[locale];
  const idx = ((seed % TOTAL_VARIANTS) + TOTAL_VARIANTS) % TOTAL_VARIANTS;
  return variants[idx];
}

/**
 * Render the prose section appended after the pagination nav on
 * `/cerca-lavoro-ticino/pagina-{N}/` and locale equivalents.
 *
 * `seed` is typically the page number — different page numbers receive
 * different prose (mod 3) so each indexed page has unique content.
 */
export function renderListingPaginationProse(
  locale: ListingProseLocale,
  seed: number,
): string {
  const v = pickVariant(locale, seed);
  const labels = LABELS[locale];

  // Each <p>/<h2>/<h3>/<details> element is unescaped because the prose
  // strings are author-controlled in this module (no user input flows in).
  // The cross-links contain anchor tags, so HTML escaping would break them.
  const faqHtml = v.faq
    .map(
      (f) =>
        `<details class="s-TdgkK3"><summary class="s-HBR0NM">${escAttr(f.question)}</summary><p class="s-bOIp6r">${escAttr(f.answer)}</p></details>`,
    )
    .join('');

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">${escAttr(labels.sectionHeading)}</h2>
  <p class="s-clIDbe">${v.methodology}</p>
  <p class="s-clIDbe">${v.context}</p>
  <p class="s-clIDbe">${v.crossLinks}</p>
  <p class="s--0PHnG"><strong class="s-MLbk8r">${escAttr(locale === 'it' ? 'Esempio' : locale === 'en' ? 'Example' : locale === 'de' ? 'Beispiel' : 'Exemple')}:</strong> ${v.scenario}</p>
  <h3 class="s-HoWkrF">${escAttr(labels.faqHeading)}</h3>
  ${faqHtml}
</section>`;
}

export function renderJobBoardListingDensityProse(
  locale: ListingProseLocale,
  opts: {
    subject: string;
    location: string;
    resultCount: number;
    companyCount: number;
    locationCount: number;
    pageLabel?: string;
  },
): string {
  const subject = escAttr(opts.subject || (locale === 'it' ? 'queste offerte' : locale === 'en' ? 'these listings' : locale === 'de' ? 'diese Stellen' : 'ces offres'));
  const location = escAttr(opts.location || (locale === 'de' ? 'Tessin' : 'Ticino'));
  const pageLabel = opts.pageLabel ? escAttr(opts.pageLabel) : '';
  const resultCount = Math.max(0, Math.trunc(opts.resultCount || 0));
  const companyCount = Math.max(0, Math.trunc(opts.companyCount || 0));
  const locationCount = Math.max(0, Math.trunc(opts.locationCount || 0));

  if (locale === 'it') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">Come valutare ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Questa selezione raccoglie ${resultCount} annunci collegati a ${subject} in ${location}, distribuiti su ${companyCount} aziende e ${locationCount} località operative. Prima di inviare il CV, confronta sempre tre segnali: stabilità del datore, distanza reale dal valico e coerenza fra mansione, livello richiesto e salario lordo indicato. Una posizione apparentemente più alta può perdere convenienza se richiede un tragitto quotidiano lungo o se il cambio CHF/EUR del tuo istituto applica uno spread elevato.</p>
  <p class="s-clIDbe">Per i frontalieri con Permesso G la lettura dell'annuncio non finisce alla retribuzione lorda. Nel netto entrano imposta alla fonte svizzera, AVS/AI/IPG, LPP, assicurazione infortuni, eventuale LAMal e conguaglio italiano secondo vecchio o nuovo accordo. Per questo le offerte vanno ordinate anche per qualità delle informazioni: sede precisa, percentuale di impiego, tipo di contratto, turni, reperibilità e modalità di candidatura diretta.</p>
  <p class="s-clIDbe">Quando una pagina contiene molti annunci simili, usa il titolo come primo filtro ma leggi anche azienda e luogo: la stessa mansione può cambiare molto tra Lugano, Mendrisio, Bellinzona, Locarno o un cantone oltre il Ticino. Le schede con sede chiara aiutano a stimare carburante, parcheggio, autostrada e tempo al confine; quelle con descrizione tecnica dettagliata sono di solito più affidabili per preparare una candidatura mirata.</p>
  <p class="s-clIDbe">Il metodo consigliato è semplice: salva gli annunci compatibili, confronta il netto stimato, verifica il tragitto agli orari dei turni, poi candidati prima sulle aziende che pubblicano requisiti concreti e link ufficiale. Se devi scegliere tra turni diversi, chiedi come viene comunicato l’orario e con quanto anticipo. Così la lista non resta una raccolta generica di offerte, ma diventa una short-list misurabile per decidere se il passaggio in Svizzera migliora davvero reddito, tempo e qualità di vita.</p>
</section>`;
  }

  if (locale === 'en') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">How to assess ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">This selection contains ${resultCount} listings related to ${subject} in ${location}, spread across ${companyCount} employers and ${locationCount} work locations. Before applying, compare three signals: employer stability, real commute from the border, and whether the role level matches the gross salary and responsibilities described. A higher salary can lose value if the daily route is long or if your CHF/EUR conversion carries a costly spread.</p>
  <p class="s-clIDbe">For cross-border workers on a G permit, the gross figure is only the starting point. Swiss withholding tax, AVS/AI/IPG, LPP pension contributions, accident insurance, possible LAMal coverage and the Italian tax adjustment all shape the real take-home amount. Strong listings make these checks easier because they state the workplace, workload percentage, contract type, shifts, on-call duties and the official application channel.</p>
  <p class="s-clIDbe">When a page includes many similar roles, use the job title as the first filter but read the company and location with the same care. The same occupation can mean very different routines in Lugano, Mendrisio, Bellinzona, Locarno or a canton beyond Ticino. Clear location data helps estimate fuel, parking, motorway fees and border time; detailed technical requirements usually signal a more serious hiring process.</p>
  <p class="s-clIDbe">A practical workflow is to shortlist suitable roles, compare estimated take-home pay, check the commute at shift times, then apply first to employers that publish concrete requirements and a direct official link. If an offer mentions shifts, ask how far in advance the employer shares the schedule. The listing page then becomes a measurable shortlist, not just a long feed of vacancies.</p>
</section>`;
  }

  if (locale === 'de') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">So bewerten Sie ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Diese Auswahl umfasst ${resultCount} Stellen rund um ${subject} in ${location}, verteilt auf ${companyCount} Arbeitgeber und ${locationCount} Arbeitsorte. Vor einer Bewerbung sollten drei Punkte geprüft werden: Stabilität des Arbeitgebers, tatsächlicher Weg ab Grenze und Verhältnis zwischen Aufgaben, Erfahrungsniveau und Bruttolohn. Ein höherer Lohn kann an Wert verlieren, wenn der tägliche Arbeitsweg lang ist oder der CHF/EUR-Wechselkurs hohe Spesen enthält.</p>
  <p class="s-clIDbe">Für Grenzgänger mit G-Bewilligung ist der Bruttolohn nur der Anfang. Quellensteuer, AHV/IV/EO, BVG, Unfallversicherung, mögliche LAMal-Prämien und der italienische Steuerausgleich bestimmen den realen Nettobetrag. Gute Inserate nennen deshalb Arbeitsort, Pensum, Vertragsform, Schichten, Pikettdienst und den direkten offiziellen Bewerbungsweg.</p>
  <p class="s-clIDbe">Wenn viele ähnliche Stellen auf einer Seite stehen, reicht der Titel als Filter nicht aus. Das gleiche Berufsbild kann in Lugano, Mendrisio, Bellinzona, Locarno oder in einem anderen Kanton einen sehr anderen Alltag bedeuten. Ein klarer Standort hilft bei der Schätzung von Treibstoff, Parkplatz, Autobahnkosten und Wartezeiten; konkrete technische Anforderungen sprechen meist für einen seriösen Recruiting-Prozess.</p>
  <p class="s-clIDbe">Sinnvoll ist eine kurze Arbeitsroutine: passende Inserate vormerken, den geschätzten Nettolohn vergleichen, den Arbeitsweg zu den Schichtzeiten prüfen und zuerst bei Arbeitgebern mit klaren Anforderungen und direktem Link bewerben. Sind Schichten vorgesehen, fragen Sie, wie früh der Einsatzplan bekannt gegeben wird. So wird aus der Liste eine belastbare Shortlist für die Entscheidung Schweiz oder Italien.</p>
</section>`;
  }

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">Comment évaluer ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Cette sélection regroupe ${resultCount} annonces liées à ${subject} à ${location}, réparties entre ${companyCount} employeurs et ${locationCount} lieux de travail. Avant de postuler, comparez trois signaux : solidité de l'employeur, trajet réel depuis la frontière et cohérence entre responsabilités, niveau demandé et salaire brut. Une rémunération plus élevée peut perdre de son intérêt si le trajet quotidien est long ou si le change CHF/EUR applique une marge importante.</p>
  <p class="s-clIDbe">Pour les frontaliers avec permis G, le brut suisse n'est qu'un point de départ. Impôt à la source, AVS/AI/APG, LPP, assurance accident, éventuelle LAMal et ajustement fiscal italien déterminent le revenu réellement disponible. Les annonces les plus utiles précisent donc le lieu, le taux d'activité, le type de contrat, les horaires, les astreintes et le canal officiel de candidature.</p>
  <p class="s-clIDbe">Lorsqu'une page contient de nombreux postes proches, utilisez le titre comme premier filtre mais lisez aussi l'entreprise et la localisation. Le même métier peut impliquer un quotidien très différent à Lugano, Mendrisio, Bellinzone, Locarno ou dans un autre canton. Une adresse claire aide à estimer carburant, stationnement, autoroute et attente à la frontière; des exigences techniques précises signalent souvent un recrutement plus fiable.</p>
  <p class="s-clIDbe">Pour préparer vos candidatures, retenez les offres compatibles, comparez le net estimé, vérifiez le trajet aux horaires de travail, puis postulez d'abord auprès des employeurs qui publient des critères concrets et un lien officiel direct. Si l’offre mentionne des équipes, demandez quand les horaires sont communiqués. La page devient ainsi une short-list mesurable, pas seulement un long flux d'annonces.</p>
</section>`;
}

/**
 * Render the methodology + extended FAQ block appended to the recency hubs
 * (`/cerca-lavoro-ticino/ultimi-3-giorni/`, etc.).
 *
 * Reuses the variant pool but prefers different prose than the pagination
 * pages so the recency hubs aren\'t a clone of `/pagina-2/`. The
 * `windowDays` parameter (1 or 3) seeds the rotation.
 */
export function renderRecencyHubProse(
  locale: ListingProseLocale,
  windowDays: number,
): string {
  // windowDays=3 → variant 1 (paginated context already shows variant 0 + 2 + 1
  // for the first three pages, so variant 1 + 2 are richest for recency hubs).
  // windowDays=1 → variant 2.
  const seed = windowDays === 1 ? 2 : 1;
  const v = pickVariant(locale, seed);
  const labels = LABELS[locale];

  const faqHtml = v.faq
    .map(
      (f) =>
        `<details class="s-TdgkK3"><summary class="s-HBR0NM">${escAttr(f.question)}</summary><p class="s-bOIp6r">${escAttr(f.answer)}</p></details>`,
    )
    .join('');

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">${escAttr(labels.sectionHeading)}</h2>
  <p class="s-clIDbe">${v.methodology}</p>
  <p class="s-clIDbe">${v.context}</p>
  <p class="s-clIDbe">${v.crossLinks}</p>
  <p class="s--0PHnG"><strong class="s-MLbk8r">${escAttr(locale === 'it' ? 'Esempio' : locale === 'en' ? 'Example' : locale === 'de' ? 'Beispiel' : 'Exemple')}:</strong> ${v.scenario}</p>
  <h3 class="s-HoWkrF">${escAttr(labels.faqHeading)}</h3>
  ${faqHtml}
</section>`;
}
