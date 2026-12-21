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
      it: 'Uno dei primi cantoni ad adottare un salario minimo legale, indicizzato annualmente.',
      en: 'One of the first cantons to adopt a statutory minimum wage, indexed annually.',
      de: 'Einer der ersten Kantone mit gesetzlichem Mindestlohn, jährlich indexiert.',
      fr: 'L’un des premiers cantons à adopter un salaire minimum légal, indexé annuellement.',
    },
  },
  {
    id: 'ne',
    code: 'NE',
    name: { it: 'Neuchâtel', en: 'Neuchâtel', de: 'Neuenburg', fr: 'Neuchâtel' },
    hourlyMin: 21.52,
    hourlyMax: 21.52,
    effectiveFrom: `${YEAR}-01-01`,
    previous: { year: YEAR - 1, hourlyMin: 21.35, hourlyMax: 21.35 },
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
    previous: { year: YEAR - 1, hourlyMin: 20.00, hourlyMax: 20.50 },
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
        label: { it: 'Manovale (classe C)', en: 'Labourer (class C)', de: 'Bauarbeiter (Klasse C)', fr: 'Manœuvre (classe C)' },
        amount: '4’747',
        unit: 'month',
      },
      {
        label: { it: 'Con formazione (classe Q/A)', en: 'Skilled (class Q/A)', de: 'Gelernt (Klasse Q/A)', fr: 'Qualifié (classe Q/A)' },
        amount: '5’187',
        unit: 'month',
      },
    ],
    source: 'Società Svizzera Impresari Costruttori (SSIC/SBV) — CNM edilizia',
    sourceUrl: 'https://www.baumeister.ch/it/cnm',
    note: {
      it: 'I minimi variano per zona salariale e classe professionale; è previsto un 13° salario. Cifre lorde mensili indicative del ramo.',
      en: 'Minimums vary by wage zone and job class; a 13th salary applies. Indicative gross monthly figures for the sector.',
      de: 'Die Mindestlöhne variieren nach Lohnzone und Berufsklasse; ein 13. Monatslohn gilt. Indikative Brutto-Monatswerte der Branche.',
      fr: 'Les minimums varient selon la zone salariale et la classe professionnelle ; un 13e salaire s’applique. Montants mensuels bruts indicatifs de la branche.',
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
    cclName: 'Contratto collettivo per il settore della pulizia (GAV Reinigung)',
    scope: {
      it: 'Regionale (Svizzera tedesca / romanda), di obbligatorietà generale',
      en: 'Regional (German-/French-speaking Switzerland), universally applicable',
      de: 'Regional (Deutsch-/Westschweiz), allgemeinverbindlich',
      fr: 'Régional (Suisse alémanique/romande), force obligatoire',
    },
    rows: [
      {
        label: { it: 'Personale non qualificato', en: 'Unqualified staff', de: 'Ungelerntes Personal', fr: 'Personnel non qualifié' },
        amount: '20–24',
        unit: 'hour',
      },
      {
        label: { it: 'Con AFC (pulizia)', en: 'With federal VET diploma (cleaning)', de: 'Mit EFZ (Gebäudereinigung)', fr: 'Avec CFC (nettoyage)' },
        amount: '25.80',
        unit: 'hour',
      },
    ],
    source: 'Contratto collettivo di lavoro per il settore della pulizia (Allpura / sindacati)',
    sourceUrl: 'https://www.allpura.ch/',
    note: {
      it: 'Il minimo orario del personale non qualificato dipende dalla regione. Dove esiste un minimo cantonale, verifica quale tariffa si applica e le eccezioni o norme transitorie locali.',
      en: 'The unqualified hourly minimum depends on the region. Where there is a cantonal minimum, check the applicable rate and any local exceptions or transitional rules.',
      de: 'Der Stundenmindestlohn für Ungelernte hängt von der Region ab. In Kantonen mit gesetzlichem Mindestlohn sind der anwendbare Ansatz und die örtlichen Ausnahmen oder Übergangsregeln zu prüfen.',
      fr: 'Le minimum horaire du personnel non qualifié dépend de la région. En présence d’un minimum cantonal, il faut vérifier le taux applicable et les exceptions ou dispositions transitoires locales.',
    },
  },
  {
    id: 'interinali',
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
        label: { it: 'Non qualificato', en: 'Unskilled', de: 'Ungelernt', fr: 'Non qualifié' },
        amount: '21.22–22.39',
        unit: 'hour',
      },
      {
        label: { it: 'Qualificato', en: 'Skilled', de: 'Gelernt', fr: 'Qualifié' },
        amount: '25.86–27.62',
        unit: 'hour',
      },
    ],
    source: 'swissstaffing — GAV Personalverleih (prestito di personale)',
    sourceUrl: 'https://www.gavdienstleistung.ch/',
    note: {
      it: 'Il minimo dell’agenzia interinale segue una cascata: se il CCL dell’azienda utilizzatrice prevede un minimo più alto, si applica quello. Molti frontalieri iniziano con contratti interinali.',
      en: 'The agency minimum follows a cascade: if the client company’s own CCL sets a higher floor, that one applies. Many cross-border workers start on temporary agency contracts.',
      de: 'Der Verleih-Mindestlohn folgt einer Kaskade: Setzt der GAV des Einsatzbetriebs einen höheren Lohn, gilt dieser. Viele Grenzgänger beginnen mit Temporärverträgen.',
      fr: 'Le minimum de l’agence suit une cascade : si la CCT de l’entreprise locataire fixe un plancher plus élevé, c’est celui-ci qui s’applique. Beaucoup de frontaliers débutent en intérim.',
    },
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
        'Salari minimi vincolanti in Svizzera per i frontalieri: salari minimi legali cantonali (GE, BS, JU, NE, TI) e minimi dei principali contratti collettivi (edilizia, ristorazione, pulizie, personale interinale).',
      source:
        'Fonti ufficiali cantonali (leggi sul salario minimo di GE, BS, JU, NE, TI) e contratti collettivi nazionali/regionali (CNM edilizia, L-GAV ristorazione, GAV pulizia, GAV prestito di personale). Stima mensile = salario orario × 42 h/settimana × 52 / 12.',
      refreshScript: 'scripts/update-minimum-wage-dataset.mjs',
      refreshCadence: 'annual',
      year: YEAR,
      monthlyFactor: MONTHLY_FACTOR,
      generatedAt: new Date().toISOString().slice(0, 10),
    },
    cantons,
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
