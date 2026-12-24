#!/usr/bin/env node
/**
 * Refresh the Swiss minimum-wage dataset used by
 * `build-plugins/minimumWageLandingsPlugin.ts` (#4479, epic #4478).
 *
 * Two families of binding minimum wages relevant to a frontaliere:
 *   1. CANTONAL statutory minimum wages — Switzerland has NO national minimum
 *      wage; only a handful of cantons legislated one (GE, BS, JU, NE, TI).
 *   2. CCL / GAV sector minimums — collective agreements with binding minimum
 *      wages that cover the whole country regardless of canton (edilizia,
 *      ristorazione, pulizie, personale interinale).
 *
 * Why a script (not a hand-written JSON)
 * --------------------------------------
 * The numbers are hand-curated from the official cantonal / social-partner
 * sources (there is no free public API for cantonal minimum wages), but keeping
 * them in ONE embedded table makes the annual refresh a single-file edit and
 * lets the script derive the monthly estimate deterministically (hourly × 182,
 * i.e. 42 h/week × 52 / 12) so the committed JSON is always internally
 * consistent. Same generator pattern as scripts/update-bfs-salary-by-age.mjs.
 *
 * Refresh cadence: ANNUAL. Cantonal minimum wages are indexed to the consumer
 * price index every 1 January; CCL minimums change with each contract round.
 * Re-run once a year (bump YEAR + the values) after the cantons publish the new
 * indexed figures:
 *
 *     node scripts/update-minimum-wage-dataset.mjs
 *
 * Output: data/seo/swiss-minimum-wage.json (committed).
 */

import fs from 'node:fs';
import np from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = np.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = np.resolve(__dirname, '..', 'data', 'seo', 'swiss-minimum-wage.json');

const YEAR = 2027;
const CCL_REFERENCE_YEAR = 2026;

// Weekly hours used to derive the indicative gross monthly figure from the
// hourly minimum: 42 h/week × 52 weeks / 12 months = 182.
const MONTHLY_FACTOR = (42 * 52) / 12;

/**
 * Cantonal statutory minimum wages (CHF/hour, gross).
 * Sorted highest → lowest is done at build time; order here is by introduction.
 * `hourlyMin`/`hourlyMax` are equal for a single-value canton and a real range
 * for Ticino (the LSM sets a band per economic branch).
 */
const CANTONS = [
  {
    id: 'ge',
    code: 'GE',
    name: { it: 'Ginevra', en: 'Geneva', de: 'Genf', fr: 'Genève' },
    hourlyMin: 24.73,
    hourlyMax: 24.73,
    effectiveFrom: `${YEAR}-01-01`,
    previous: { year: YEAR - 1, hourlyMin: 24.59, hourlyMax: 24.59 },
    since: 2020,
    law: {
      it: 'Legge sull’ispezione e le relazioni di lavoro (LIRT)',
      en: 'Act on labour inspection and industrial relations (LIRT)',
      de: 'Gesetz über die Arbeitsinspektion und die Arbeitsbeziehungen (LIRT)',
      fr: 'Loi sur l’inspection et les relations du travail (LIRT)',
    },
    source: 'République et canton de Genève — Office cantonal de l’inspection et des relations du travail (OCIRT)',
    sourceUrl: 'https://www.ge.ch/document/exemples-application-du-salaire-minimum',
    note: {
      it: 'È il salario minimo legale più alto della Svizzera (e tra i più alti al mondo), indicizzato ogni anno al rincaro. Introdotto dopo il voto popolare del 2020.',
      en: 'The highest statutory minimum wage in Switzerland (and one of the highest in the world), indexed to inflation every year. Introduced after the 2020 popular vote.',
      de: 'Der höchste gesetzliche Mindestlohn der Schweiz (und einer der höchsten weltweit), jährlich an die Teuerung angepasst. Eingeführt nach der Volksabstimmung 2020.',
      fr: 'Le salaire minimum légal le plus élevé de Suisse (et l’un des plus élevés au monde), indexé chaque année sur le renchérissement. Introduit après la votation populaire de 2020.',
    },
  },
  {
    id: 'bs',
    code: 'BS',
    name: { it: 'Basilea Città', en: 'Basel-Stadt', de: 'Basel-Stadt', fr: 'Bâle-Ville' },
    hourlyMin: 22.50,
    hourlyMax: 22.50,
    effectiveFrom: `${YEAR}-01-01`,
    previous: { year: YEAR - 1, hourlyMin: 22.20, hourlyMax: 22.20 },
    since: 2022,
    law: {
      it: 'Legge sul salario minimo di Basilea Città',
      en: 'Basel-Stadt Minimum Wage Act',
      de: 'Gesetz über den Mindestlohn (Basel-Stadt)',
      fr: 'Loi sur le salaire minimum (Bâle-Ville)',
    },
    source: 'Kanton Basel-Stadt — Amt für Wirtschaft und Arbeit (AWA)',
    sourceUrl: 'https://www.bs.ch/ls/node/28904',
    note: {
      it: 'In vigore dal 1° luglio 2022 dopo il voto popolare del 2021, con alcune eccezioni (agricoltura, tirocinio, apprendistato).',
      en: 'In force since 1 July 2022 following the 2021 popular vote, with a few exceptions (agriculture, internships, apprenticeships).',
      de: 'In Kraft seit 1. Juli 2022 nach der Volksabstimmung 2021, mit einigen Ausnahmen (Landwirtschaft, Praktika, Lehre).',
      fr: 'En vigueur depuis le 1er juillet 2022 après la votation de 2021, avec quelques exceptions (agriculture, stages, apprentissage).',
    },
  },
  {
    id: 'ju',
    code: 'JU',
    name: { it: 'Giura', en: 'Jura', de: 'Jura', fr: 'Jura' },
    hourlyMin: 21.40,
    hourlyMax: 21.40,
    effectiveFrom: '2024-07-01',
    since: 2018,
    law: {
      it: 'Legge sul salario minimo cantonale',
      en: 'Cantonal Minimum Wage Act',
      de: 'Gesetz über den kantonalen Mindestlohn',
      fr: 'Loi portant introduction d’un salaire minimum cantonal',
    },
    source: 'République et Canton du Jura — Service des arts et métiers et du travail',
    sourceUrl: 'https://www.jura.ch/fr/Autorites/Administration/DES/Economie-et-Emploi-SEE/Conditions-de-travail/Conditions-de-travail/Salaires-minimaux.html',
    note: {
      it: 'Uno dei primi cantoni ad adottare un salario minimo legale. Il Governo cantonale può adeguarlo al costo della vita e al mercato del lavoro; l’importo attuale vale dal 1° luglio 2024. Non si applica ai rami con un CCL di obbligatorietà generale che fissa un minimo.',
      en: 'One of the first cantons to adopt a statutory minimum wage. The cantonal government may adjust it to the cost of living and the labour market; the current rate applies since 1 July 2024. It does not apply to branches with a generally binding collective agreement that sets a minimum.',
      de: 'Einer der ersten Kantone mit gesetzlichem Mindestlohn. Die Kantonsregierung kann ihn an Lebenskosten und Arbeitsmarkt anpassen; der heutige Ansatz gilt seit dem 1. Juli 2024. Er gilt nicht für Branchen mit allgemeinverbindlichem GAV, der einen Mindestlohn festlegt.',
      fr: 'L’un des premiers cantons à adopter un salaire minimum légal. Le Gouvernement cantonal peut l’adapter au coût de la vie et au marché du travail; le montant actuel s’applique depuis le 1er juillet 2024. Il ne vaut pas pour les branches soumises à une CCT étendue prévoyant un salaire minimum.',
    },
  },
  {
    id: 'ne',
    code: 'NE',
    name: { it: 'Neuchâtel', en: 'Neuchâtel', de: 'Neuenburg', fr: 'Neuchâtel' },
    hourlyMin: 21.52,
    hourlyMax: 21.52,
    effectiveFrom: `${YEAR}-01-01`,
    previous: {
      year: YEAR - 1,
      hourlyMin: 21.35,
      hourlyMax: 21.35,
      // «Pour l’année 2026, le salaire minimum de base se monte à 21.35 CHF/heure», p. 1.
      sourceUrl: 'https://www.ne.ch/sites/default/files/2026-02/SEMP_salaireminimum_archives_1.pdf',
    },
    since: 2017,
    law: {
      it: 'Legge cantonale sull’occupazione (LEmpl)',
      en: 'Cantonal Employment Act (LEmpl)',
      de: 'Kantonales Beschäftigungsgesetz (LEmpl)',
      fr: 'Loi sur l’emploi et l’assurance-chômage (LEmpl)',
    },
    source: 'République et Canton de Neuchâtel — Service de l’emploi',
    sourceUrl: 'https://www.ne.ch/communiques-de-presse/informations-breves-de-la-seance-du-conseil-detat-du-25-novembre-2026',
    note: {
      it: 'Primo cantone svizzero a introdurre un salario minimo legale (2017), fissato appena sopra la soglia delle prestazioni complementari. Dal 1° gennaio 2027 il minimo specifico per agricoltura, viticoltura e orticoltura è CHF 18.30/h.',
      en: 'The first Swiss canton to introduce a statutory minimum wage (2017), set just above the supplementary-benefits threshold. The separate minimum for agriculture, viticulture and horticulture is CHF 18.30/h from 1 January 2027.',
      de: 'Erster Schweizer Kanton mit gesetzlichem Mindestlohn (2017), knapp über der Schwelle der Ergänzungsleistungen. Für Landwirtschaft, Weinbau und Gartenbau gilt ab 1. Januar 2027 der gesonderte Mindestlohn von CHF 18.30/h.',
      fr: 'Premier canton suisse à instaurer un salaire minimum légal (2017), fixé juste au-dessus du seuil des prestations complémentaires. Dès le 1er janvier 2027, le minimum propre à l’agriculture, à la viticulture et à l’horticulture est de CHF 18.30/h.',
    },
  },
  {
    id: 'ti',
    code: 'TI',
    name: { it: 'Ticino', en: 'Ticino', de: 'Tessin', fr: 'Tessin' },
    hourlyMin: 20.50,
    hourlyMax: 21.00,
    effectiveFrom: `${YEAR}-01-01`,
    previous: {
      year: YEAR - 1,
      hourlyMin: 20.00,
      hourlyMax: 20.50,
      // Decreto esecutivo dell’11 dicembre 2025 (BU 2025, 364), allegato, pag. 1.
      sourceUrl: 'https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/11921',
    },
    since: 2021,
    law: {
      it: 'Legge sul salario minimo cantonale (LSM)',
      en: 'Cantonal Minimum Wage Act (LSM)',
      de: 'Gesetz über den kantonalen Mindestlohn (LSM)',
      fr: 'Loi sur le salaire minimum cantonal (LSM)',
    },
    source: 'Repubblica e Cantone Ticino — Divisione dell’economia (Ufficio dell’ispettorato del lavoro)',
    sourceUrl: 'https://www4.ti.ch/dfe/de/usml/salariominimo/salario-minimo-cantonale/',
    note: {
      it: 'Applicato progressivamente dal dicembre 2021; è fissato in una fascia (a seconda del ramo economico) ed è il minimo ordinario più basso tra i cinque cantoni. Per i frontalieri è il riferimento più importante, dato che il Ticino concentra la maggior parte dei posti di frontiera.',
      en: 'Phased in from December 2021; set as a band (depending on the economic sector) and the lowest ordinary statutory minimum among the five cantons. It is the key reference for cross-border workers, since Ticino concentrates most frontier jobs.',
      de: 'Ab Dezember 2021 schrittweise eingeführt; als Bandbreite (je nach Branche) festgelegt und der tiefste ordentliche Mindestlohn der fünf Kantone. Für Grenzgänger die wichtigste Referenz, da das Tessin die meisten Grenzgängerstellen konzentriert.',
      fr: 'Introduit progressivement dès décembre 2021 ; fixé sous forme de fourchette (selon la branche) et le plus bas minimum légal ordinaire des cinq cantons. C’est la référence principale pour les frontaliers, le Tessin concentrant la plupart des emplois frontaliers.',
    },
  },
];

/**
 * Main CCL / GAV sector minimum wages (see each record’s reference year). These are binding minimums
 * (declared universally applicable or agreed by the social partners) that apply
 * across cantons — the practical floor for the sectors that employ the most
 * frontalieri. Amounts are the published minimums; `unit` distinguishes monthly
 * (13× where a 13th salary is contractual) from hourly figures.
 */
const CCLS = [
  {
    id: 'edilizia',
    sector: {
      it: 'Edilizia principale',
      en: 'Construction (main sector)',
      de: 'Bauhauptgewerbe',
      fr: 'Construction (gros œuvre)',
    },
    cclName: 'Contratto nazionale mantello edilizia (CNM / LMV)',
    scope: {
      it: 'Nazionale, di obbligatorietà generale',
      en: 'National, universally applicable',
      de: 'National, allgemeinverbindlich',
      fr: 'National, force obligatoire',
    },
    rows: [
      {
        label: { it: 'Senza conoscenze professionali (classe C)', en: 'No trade knowledge (class C)', de: 'Ohne Fachkenntnisse (Klasse C)', fr: 'Sans connaissances professionnelles (classe C)' },
        amount: '4’747',
        unit: 'month',
      },
      {
        label: { it: 'Con conoscenze professionali (classe B)', en: 'With trade knowledge (class B)', de: 'Mit Fachkenntnissen (Klasse B)', fr: 'Avec connaissances professionnelles (classe B)' },
        amount: '5’184',
        unit: 'month',
      },
      {
        label: { it: 'Lavoratore edile specializzato (classe A)', en: 'Construction specialist (class A)', de: 'Bau-Facharbeiter (Klasse A)', fr: 'Ouvrier qualifié de la construction (classe A)' },
        amount: '5’621',
        unit: 'month',
      },
      {
        label: { it: 'Specializzato con tirocinio (classe Q)', en: 'Apprenticed specialist (class Q)', de: 'Gelernter Bau-Facharbeiter (Klasse Q)', fr: 'Ouvrier qualifié avec apprentissage (classe Q)' },
        amount: '5’830',
        unit: 'month',
      },
    ],
    source: 'CNM / LMV 2026, Anhang 4, p. 34–35 (gav-service)',
    sourceUrl: 'https://www.gav-service.ch/contract/downloadfile?documentid=69437',
    note: {
      it: 'Minimi mensili dal 1° gennaio 2026 della zona salariale «verde», in cui l’allegato 4 colloca il Ticino, di obbligatorietà generale dal 1° aprile 2026; in altre zone sono più alti. Per le classi B e C la tariffa oraria del Ticino è però quella della zona «blu» (CHF 30.25 e 27.35). Si aggiunge la 13a mensilità.',
      en: 'Monthly minimums from 1 January 2026 for the “green” wage zone, where Appendix 4 places Ticino, generally binding from 1 April 2026; other zones are higher. For classes B and C, however, Ticino’s hourly rate is the “blue” zone one (CHF 30.25 and 27.35). A 13th salary is added.',
      de: 'Monatsminima ab 1. Januar 2026 der Lohnzone «grün», der Anhang 4 das Tessin zuordnet, allgemeinverbindlich ab 1. April 2026; andere Zonen liegen höher. In den Klassen B und C gilt für das Tessin beim Stundenlohn jedoch die Zone «blau» (CHF 30.25 und 27.35). Dazu kommt der 13. Monatslohn.',
      fr: 'Minimums mensuels dès le 1er janvier 2026 de la zone «verte», où l’annexe 4 place le Tessin, de force obligatoire dès le 1er avril 2026; les autres zones sont plus élevées. Pour les classes B et C, le tarif horaire du Tessin est toutefois celui de la zone «bleue» (CHF 30.25 et 27.35). Un 13e salaire s’ajoute.',
    },
  },
  {
    id: 'ristorazione',
    referenceYear: YEAR,
    previousYear: CCL_REFERENCE_YEAR,
    sector: {
      it: 'Alberghi e ristorazione',
      en: 'Hotels and catering',
      de: 'Gastgewerbe',
      fr: 'Hôtellerie-restauration',
    },
    cclName: 'Contratto collettivo nazionale di lavoro alberghi/ristorazione (L-GAV)',
    scope: {
      it: 'Nazionale, di obbligatorietà generale',
      en: 'National, universally applicable',
      de: 'National, allgemeinverbindlich',
      fr: 'National, force obligatoire',
    },
    rows: [
      {
        label: { it: 'Senza formazione', en: 'Without vocational training', de: 'Ohne Berufslehre', fr: 'Sans formation' },
        amount: '3’735',
        previousAmount: '3’713',
        unit: 'month',
      },
      {
        label: { it: 'Con AFC (attestato di capacità)', en: 'With federal VET diploma (EFZ)', de: 'Mit EFZ', fr: 'Avec CFC' },
        amount: '4’555',
        previousAmount: '4’528',
        unit: 'month',
      },
      {
        label: { it: 'Stage', en: 'Internship', de: 'Praktikum', fr: 'Stage' },
        amount: '2’404',
        previousAmount: '2’390',
        unit: 'month',
      },
    ],
    source: 'L-GAV — Contratto collettivo nazionale di lavoro per il settore alberghiero e della ristorazione',
    sourceUrl: 'https://l-gav.ch/fileadmin/user_upload/261122_Einlageblatt_2027_I.pdf',
    note: {
      it: 'Minimi lordi mensili su 13 mensilità. I minimi dell’art. 10 valgono di regola dal 1° gennaio 2027. Se il lavoro stagionale in un’azienda stagionale inizia prima del 31 dicembre, si possono concordare i minimi precedenti fino alla stagione estiva 2027. Il minimo per i praticanti è riservato ai casi dell’art. 11.',
      en: 'Gross monthly minimums based on 13 salary payments. Article 10 rates generally apply from 1 January 2027. For seasonal contracts at seasonal establishments with work starting before 31 December, the previous rates may be agreed until the 2027 summer season. The internship minimum applies to eligible interns under Article 11.',
      de: 'Brutto-Monatsminima bei 13 Monatslöhnen. Die Ansätze nach Art. 10 gelten grundsätzlich ab 1. Januar 2027. Bei Saisonverträgen in Saisonbetrieben mit Arbeitsbeginn vor dem 31. Dezember können bis zur Sommersaison 2027 die bisherigen Ansätze vereinbart werden. Der Praktikantenlohn gilt nach den Voraussetzungen von Art. 11.',
      fr: 'Minimums mensuels bruts sur 13 salaires. Les montants de l’art. 10 s’appliquent en principe dès le 1er janvier 2027. Pour les contrats saisonniers dans les établissements saisonniers avec prise d’activité avant le 31 décembre, les montants précédents peuvent être convenus jusqu’à la saison d’été 2027. Le minimum des stagiaires s’applique selon les conditions de l’art. 11.',
    },
  },
  {
    id: 'pulizie',
    sector: {
      it: 'Settore della pulizia',
      en: 'Cleaning sector',
      de: 'Reinigungsbranche',
      fr: 'Secteur du nettoyage',
    },
    cclName: 'CCL per il personale delle imprese di pulizia e facility services del Cantone Ticino',
    scope: {
      it: 'Canton Ticino, di obbligatorietà generale fino al 30 giugno 2027',
      en: 'Canton of Ticino, generally binding until 30 June 2027',
      de: 'Kanton Tessin, allgemeinverbindlich bis 30. Juni 2027',
      fr: 'Canton du Tessin, force obligatoire jusqu’au 30 juin 2027',
    },
    rows: [
      {
        label: { it: 'Pulizie ordinarie I', en: 'Routine cleaning I', de: 'Unterhaltsreinigung I', fr: 'Nettoyage courant I' },
        amount: '18.50',
        unit: 'hour',
      },
      {
        label: { it: 'Pulizie ordinarie II (con formazione)', en: 'Routine cleaning II (trained)', de: 'Unterhaltsreinigung II (mit Ausbildung)', fr: 'Nettoyage courant II (avec formation)' },
        amount: '19.00',
        unit: 'hour',
      },
      {
        label: { it: 'Con certificato CFP (2 anni)', en: 'With two-year VET certificate', de: 'Mit EBA (2 Jahre)', fr: 'Avec AFP (2 ans)' },
        amount: '20.00',
        unit: 'hour',
      },
      {
        label: { it: 'Con attestato AFC (3 anni)', en: 'With federal VET diploma (3 years)', de: 'Mit EFZ (3 Jahre)', fr: 'Avec CFC (3 ans)' },
        amount: '21.20',
        unit: 'hour',
      },
    ],
    source: 'CCL pulizie e facility services Ticino, registro service-cct',
    sourceUrl: 'https://service-cct.ch/gav/918501/version/7/vertrag/12415',
    note: {
      it: 'Tabella dal 1° gennaio 2026, senza indennità di vacanze, festivi e 13a. Nella Svizzera tedesca vale un altro contratto, con minimi diversi. Alcune categorie ticinesi stanno sotto il salario minimo cantonale: per sapere quale importo si applica valgono le regole della LSM, comprese quelle transitorie.',
      en: 'Table from 1 January 2026, excluding holiday, public-holiday and 13th-salary supplements. German-speaking Switzerland has a different agreement with different minimums. Some Ticino categories are below the cantonal minimum wage: the cantonal act, including its transitional rules, decides which amount applies.',
      de: 'Tabelle ab 1. Januar 2026, ohne Ferien-, Feiertags- und 13.-Monatslohn-Zuschläge. In der Deutschschweiz gilt ein anderer Vertrag mit anderen Mindestlöhnen. Einige Tessiner Kategorien liegen unter dem kantonalen Mindestlohn: Welcher Betrag gilt, richtet sich nach dem kantonalen Gesetz samt Übergangsregeln.',
      fr: 'Grille dès le 1er janvier 2026, sans les suppléments pour vacances, jours fériés et 13e salaire. La Suisse alémanique a une autre convention avec d’autres minimums. Certaines catégories tessinoises sont sous le salaire minimum cantonal: la loi cantonale, dispositions transitoires comprises, détermine le montant applicable.',
    },
  },
  {
    id: 'interinali',
    referenceYear: YEAR,
    previousYear: CCL_REFERENCE_YEAR,
    sector: {
      it: 'Personale interinale (prestito di personale)',
      en: 'Temporary agency work (staff leasing)',
      de: 'Personalverleih (Temporärarbeit)',
      fr: 'Travail temporaire (location de services)',
    },
    cclName: 'Contratto collettivo prestito di personale (GAV Personalverleih)',
    scope: {
      it: 'Nazionale, di obbligatorietà generale',
      en: 'National, universally applicable',
      de: 'National, allgemeinverbindlich',
      fr: 'National, force obligatoire',
    },
    rows: [
      {
        label: { it: 'Non qualificato, Ticino', en: 'Unskilled, Ticino', de: 'Ungelernt, Tessin', fr: 'Non qualifié, Tessin' },
        amount: '19.39',
        previousAmount: '18.92',
        unit: 'hour',
      },
      {
        label: { it: 'Qualificato, Ticino', en: 'Skilled, Ticino', de: 'Gelernt, Tessin', fr: 'Qualifié, Tessin' },
        amount: '24.18',
        previousAmount: '24.03',
        unit: 'hour',
      },
      {
        label: { it: 'Non qualificato, zona normale', en: 'Unskilled, standard areas', de: 'Ungelernt, Normallohngebiet', fr: 'Non qualifié, région normale' },
        amount: '21.35',
        previousAmount: '21.22',
        unit: 'hour',
      },
      {
        label: { it: 'Qualificato, zona normale', en: 'Skilled, standard areas', de: 'Gelernt, Normallohngebiet', fr: 'Qualifié, région normale' },
        amount: '26.02',
        previousAmount: '25.86',
        unit: 'hour',
      },
      {
        label: { it: 'Non qualificato, zona ad alto salario', en: 'Unskilled, high-wage areas', de: 'Ungelernt, Hochlohngebiet', fr: 'Non qualifié, région à hauts salaires' },
        amount: '22.53',
        previousAmount: '22.39',
        unit: 'hour',
      },
      {
        label: { it: 'Qualificato, zona ad alto salario', en: 'Skilled, high-wage areas', de: 'Gelernt, Hochlohngebiet', fr: 'Qualifié, région à hauts salaires' },
        amount: '27.78',
        previousAmount: '27.62',
        unit: 'hour',
      },
    ],
    source: 'swissstaffing — Merkblatt Mindestlöhne GAVP 2027',
    sourceUrl: 'https://www.swissstaffing.ch/docs/de/Rechtsdienst/merkblaetter/20261105_Merkblatt_MIndestlohn_2027_D.pdf',
    note: {
      it: 'Salario orario di base, senza vacanze, festivi e 13a. I minimi 2027 valgono solo da quando il Consiglio federale li dichiara di obbligatorietà generale; fino ad allora restano quelli 2026. Se per l’azienda utilizzatrice vale un contratto collettivo di obbligatorietà generale, contano i suoi salari.',
      en: 'Base hourly wage, excluding holiday, public-holiday and 13th-salary supplements. The 2027 minimums apply only once the Federal Council declares them generally binding; until then the 2026 ones remain. Where a generally binding agreement covers the client company, its wage rules count.',
      de: 'Basisstundenlohn ohne Ferien, Feiertage und 13. Monatslohn. Die Mindestlöhne 2027 gelten erst ab der Allgemeinverbindlicherklärung durch den Bundesrat; bis dahin bleiben jene von 2026. Gilt für den Einsatzbetrieb ein allgemeinverbindlicher GAV, zählen dessen Lohnregeln.',
      fr: 'Salaire horaire de base, sans vacances, jours fériés ni 13e salaire. Les minimums 2027 ne s’appliquent qu’après leur extension par le Conseil fédéral; d’ici là ceux de 2026 restent valables. Si une CCT étendue couvre l’entreprise locataire, ses règles salariales comptent.',
    },
  },
];

/**
 * City minimum wages (CHF/hour, gross, without holiday and public-holiday pay).
 * The Federal Supreme Court upheld the Zurich and Winterthur ordinances on
 * 12 May 2026; both are in force from 2027 with an adaptation period to the end
 * of 2027.
 * `payableFrom` is the date from which employers actually have to pay it.
 */
const CITIES = [
  {
    id: 'luzern',
    name: { it: 'Lucerna (città)', en: 'Lucerne (city)', de: 'Stadt Luzern', fr: 'Ville de Lucerne' },
    hourly: 23.00,
    previous: { year: YEAR - 1, hourly: 22.75 },
    inForce: '2026-01-01',
    payableFrom: '2026-01-01',
    source: 'Stadt Luzern — Mindestlohn',
    sourceUrl: 'https://www.stadtluzern.ch/projekte/finanzen/80830',
  },
  {
    id: 'zuerich',
    name: { it: 'Zurigo (città)', en: 'Zurich (city)', de: 'Stadt Zürich', fr: 'Ville de Zurich' },
    hourly: 23.90,
    inForce: '2027-01-01',
    payableFrom: '2028-01-01',
    source: 'Stadt Zürich — Mindestlohn',
    sourceUrl: 'https://www.stadt-zuerich.ch/de/lebenslagen/unterstuetzung-und-beratung/finanzielle-unterstuetzung/mindestlohn.html',
  },
  {
    id: 'winterthur',
    name: { it: 'Winterthur (città)', en: 'Winterthur (city)', de: 'Stadt Winterthur', fr: 'Ville de Winterthour' },
    hourly: 24.70,
    inForce: '2027-01-01',
    payableFrom: '2028-01-01',
    source: 'Stadt Winterthur — Mindestlohn',
    sourceUrl: 'https://stadt.winterthur.ch/themen/arbeit-steuern-wirtschaft/arbeit-arbeitslosigkeit/mindestlohn-winterthur',
  },
];

function round(n) {
  return Math.round(n);
}

function build() {
  const cantons = CANTONS.map((c) => ({
    ...c,
    year: YEAR,
    monthlyMin: round(c.hourlyMin * MONTHLY_FACTOR),
    monthlyMax: round(c.hourlyMax * MONTHLY_FACTOR),
  }));
  return {
    meta: {
      description:
        'Salari minimi vincolanti in Svizzera per i frontalieri: salari minimi legali cantonali (GE, BS, JU, NE, TI) e comunali (Lucerna, Zurigo, Winterthur) e minimi dei principali contratti collettivi (edilizia, ristorazione, pulizie, personale interinale).',
      source:
        'Fonti ufficiali cantonali (leggi sul salario minimo di GE, BS, JU, NE, TI) e contratti collettivi nazionali/regionali (CNM edilizia, L-GAV ristorazione, CCL pulizie Ticino, GAV prestito di personale). Stima mensile = salario orario × 42 h/settimana × 52 / 12.',
      refreshScript: 'scripts/update-minimum-wage-dataset.mjs',
      refreshCadence: 'annual',
      year: YEAR,
      monthlyFactor: MONTHLY_FACTOR,
      generatedAt: new Date().toISOString().slice(0, 10),
    },
    cantons,
    cities: CITIES.map((c) => ({ ...c, year: YEAR })),
    ccls: CCLS.map((ccl) => ({ referenceYear: CCL_REFERENCE_YEAR, ...ccl })),
  };
}

function main() {
  const data = build();
  fs.mkdirSync(np.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  console.log(
    `[minimum-wage] wrote ${data.cantons.length} cantons + ${data.ccls.length} CCLs for ${YEAR} → ${np.relative(process.cwd(), OUT_PATH)}`,
  );
}

main();
