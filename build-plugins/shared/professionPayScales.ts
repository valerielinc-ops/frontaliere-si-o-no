import type { ProfessionId, ProfessionLocale } from '../professionLandingsData';
import { CLINICS, PAY_SOURCES, ROCA, type PayFigure } from '../nursingPayFigures';
import { frenchOf, withEnglishArticle, withItalianArticle } from './roleGrammar';

/**
 * Pay scales published for the profession itself. The sector median says what
 * a whole industry earns; for these professions a collective agreement states
 * the amounts for the job, so the page gives both.
 */

type Localized = Readonly<Record<ProfessionLocale, string>>;

const NUMBER_LOCALE = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' } as const;
const chf = (locale: ProfessionLocale, amount: number): string => `CHF ${amount.toLocaleString(NUMBER_LOCALE[locale])}`;

/**
 * Monthly minimums of the agreement for the Swiss electrical trade, Annex 5c.
 * Federal Council decree of 11 December 2025, in force from 1 January 2026 to
 * 31 December 2029; the decree of 3 December 2026 leaves the table unchanged.
 * The 13th salary (Art. 18) is a full month and comes on top.
 */
export const ELECTRICAL_TRADE_YEARS = [2026, 2027, 2028, 2029] as const;
export const ELECTRICAL_TRADE_MINIMUMS = {
  /** One amount only: the table has no step for years of experience. */
  teamLeader: { start: [5600, 5700, 5700, 5800] },
  installer: { start: [4500, 4600, 4600, 4700], experienced: [5000, 5100, 5100, 5200] },
  assembler: { start: [4300, 4400, 4400, 4500], experienced: [4700, 4800, 4800, 4900] },
  otherTraining: { start: [4300, 4400, 4400, 4500], experienced: [4600, 4700, 4700, 4800] },
  untrained: { start: [4200, 4300, 4300, 4400], experienced: [4500, 4600, 4600, 4700] },
} as const;
const decreeUrl = (language: 'it' | 'de' | 'fr') =>
  `https://www.seco.admin.ch/dam/${language}/sd-web/9onbUo37FKhp/elektrobranche_verl_aend_11_12_2025_${language}.pdf`;
/** The decree has no English version. */
export const ELECTRICAL_TRADE_DECREE_URL: Localized = {
  it: decreeUrl('it'), en: decreeUrl('de'), de: decreeUrl('de'), fr: decreeUrl('fr'),
};

const inYear: Record<ProfessionLocale, (amount: string, year: number) => string> = {
  it: (amount, year) => `${amount} nel ${year}`,
  en: (amount, year) => `${amount} in ${year}`,
  de: (amount, year) => `${amount} im Jahr ${year}`,
  fr: (amount, year) => `${amount} en ${year}`,
};
const AND: Localized = { it: ' e ', en: ' and ', de: ' und ', fr: ' et ' };

/**
 * The amount of the build year and, when it changes, the one of the next: a
 * page built in December is still online in January.
 */
function amountsByYear(locale: ProfessionLocale, amounts: readonly number[], index: number): string {
  const shown = amounts[index + 1] !== undefined && amounts[index + 1] !== amounts[index] ? [index, index + 1] : [index];
  return shown.map((i) => inYear[locale](chf(locale, amounts[i]), ELECTRICAL_TRADE_YEARS[i])).join(AND[locale]);
}

function electricianParagraphs(locale: ProfessionLocale, year: number): string[] {
  const index = ELECTRICAL_TRADE_YEARS.findIndex((candidate) => candidate === year);
  // Outside the years of the decree there is no minimum to state.
  if (index < 0) return [];
  const at = (row: Exclude<keyof typeof ELECTRICAL_TRADE_MINIMUMS, 'teamLeader'>, step: 'start' | 'experienced') =>
    amountsByYear(locale, ELECTRICAL_TRADE_MINIMUMS[row][step], index);
  const teamLeader = amountsByYear(locale, ELECTRICAL_TRADE_MINIMUMS.teamLeader.start, index);
  const url = ELECTRICAL_TRADE_DECREE_URL[locale];
  if (locale === 'it') return [
    'Per gli elettricisti esistono anche i minimi di contratto. Il CCL del ramo svizzero elettrico è obbligatorio per le aziende che rientrano nel suo campo di applicazione, in tutta la Svizzera tranne Ginevra e Vallese: vale quindi anche in Ticino. Gli importi sono lordi al mese per il tempo pieno. La tredicesima, una mensilità intera, è in più.',
    `**Responsabile di team con certificato d’esame EIT.Swiss, o con equivalenza riconosciuta nel contratto dal datore di lavoro:** ${teamLeader}.`,
    `**Installatore elettricista AFC, o titolo estero con equivalenza ESTI/SEFRI:** ${at('installer', 'start')}. Dal 1° gennaio dopo un anno intero di esperienza nel ramo in Svizzera: ${at('installer', 'experienced')}.`,
    `**Elettricista di montaggio AFC, o titolo estero con equivalenza ESTI/SEFRI:** ${at('assembler', 'start')}. Dopo l’anno di esperienza: ${at('assembler', 'experienced')}.`,
    `**Titolo scolastico professionale o formazione tecnica estera nel settore elettrico:** ${at('otherTraining', 'start')}. Dopo l’anno di esperienza: ${at('otherTraining', 'experienced')}.`,
    `**Nessun titolo nel settore elettrico:** ${at('untrained', 'start')}. Dopo 2 anni di esperienza nel ramo: ${at('untrained', 'experienced')}. [Fonte: decreto del Consiglio federale dell’11 dicembre 2025, allegato 5c del CCL](${url})`,
  ];
  if (locale === 'en') return [
    'Electricians also have minimum wages set by agreement. The collective agreement for the Swiss electrical trade is binding on every company within its scope, across Switzerland except Geneva and Valais, so it applies in Ticino too. The amounts are gross per month for a full-time job. The 13th salary, one full month, comes on top.',
    `**Team leader with the EIT.Swiss examination certificate, or with an equivalence recognised by the employer in the contract:** ${teamLeader}.`,
    `**Electrical installer with the Swiss AFC certificate, or a foreign qualification recognised as equivalent by ESTI/SERI:** ${at('installer', 'start')}. From 1 January after one full year of experience in the trade in Switzerland: ${at('installer', 'experienced')}.`,
    `**Assembly electrician with the AFC certificate, or a foreign qualification recognised as equivalent by ESTI/SERI:** ${at('assembler', 'start')}. After the year of experience: ${at('assembler', 'experienced')}.`,
    `**Vocational school qualification or foreign technical training in the electrical field:** ${at('otherTraining', 'start')}. After the year of experience: ${at('otherTraining', 'experienced')}.`,
    `**No qualification in the electrical field:** ${at('untrained', 'start')}. After 2 years of experience in the trade: ${at('untrained', 'experienced')}. [Source: Federal Council decree of 11 December 2025, Annex 5c of the agreement, in German](${url})`,
  ];
  if (locale === 'de') return [
    'Für Elektriker gibt es zusätzlich vertragliche Mindestlöhne. Der GAV der Schweizerischen Elektrobranche ist für alle Betriebe in seinem Geltungsbereich verbindlich, in der ganzen Schweiz ausser Genf und Wallis, also auch im Tessin. Die Beträge sind Bruttolöhne pro Monat bei Vollzeit. Der 13. Monatslohn, ein ganzer Monatslohn, kommt dazu.',
    `**Teamleiter mit Prüfungszertifikat EIT.Swiss oder mit einer vom Arbeitgeber vertraglich anerkannten Gleichwertigkeit:** ${teamLeader}.`,
    `**Elektroinstallateur EFZ oder ausländischer Abschluss mit Gleichwertigkeitsbestätigung ESTI/SBFI:** ${at('installer', 'start')}. Ab dem 1. Januar nach einem vollen Jahr Branchenerfahrung in der Schweiz: ${at('installer', 'experienced')}.`,
    `**Montage-Elektriker EFZ oder ausländischer Abschluss mit Gleichwertigkeitsbestätigung ESTI/SBFI:** ${at('assembler', 'start')}. Nach dem Jahr Erfahrung: ${at('assembler', 'experienced')}.`,
    `**Schulischer Berufsabschluss oder ausländische technische Ausbildung im Elektrobereich:** ${at('otherTraining', 'start')}. Nach dem Jahr Erfahrung: ${at('otherTraining', 'experienced')}.`,
    `**Ohne Abschluss im Elektrobereich:** ${at('untrained', 'start')}. Nach 2 Jahren Branchenerfahrung: ${at('untrained', 'experienced')}. [Quelle: Bundesratsbeschluss vom 11. Dezember 2025, Anhang 5c GAV](${url})`,
  ];
  return [
    'Pour les électriciens, il existe aussi des salaires minimaux conventionnels. La CCT de la branche suisse de l’électricité s’impose à toutes les entreprises de son champ d’application, dans toute la Suisse sauf Genève et le Valais : elle vaut donc aussi au Tessin. Les montants sont bruts, par mois, à plein temps. Le 13e salaire, un mois entier, s’y ajoute.',
    `**Chef de chantier avec certificat d’examen EIT.Swiss, ou avec une équivalence reconnue par contrat par l’employeur :** ${teamLeader}.`,
    `**Installateur-électricien CFC, ou titre étranger avec équivalence ESTI/SEFRI :** ${at('installer', 'start')}. Dès le 1er janvier après une année entière d’expérience dans la branche en Suisse : ${at('installer', 'experienced')}.`,
    `**Électricien de montage CFC, ou titre étranger avec équivalence ESTI/SEFRI :** ${at('assembler', 'start')}. Après l’année d’expérience : ${at('assembler', 'experienced')}.`,
    `**Diplôme professionnel scolaire ou formation technique étrangère dans l’électricité :** ${at('otherTraining', 'start')}. Après l’année d’expérience : ${at('otherTraining', 'experienced')}.`,
    `**Sans titre dans l’électricité :** ${at('untrained', 'start')}. Après 2 ans d’expérience dans la branche : ${at('untrained', 'experienced')}. [Source : arrêté du Conseil fédéral du 11 décembre 2025, annexe 5c de la CCT](${url})`,
  ];
}

type Range = { readonly min: PayFigure; readonly max: PayFigure };
/** Annual pay, 13th salary included, in the two Ticino agreements that publish a scale. */
const CARE_SCALES: Partial<Record<ProfessionId, { careHomes: Range; clinics: Range }>> = {
  infermiere: { careHomes: ROCA.nurse, clinics: CLINICS.nurse },
  oss: { careHomes: ROCA.oss, clinics: CLINICS.oss },
  fisioterapista: { careHomes: ROCA.physio, clinics: CLINICS.therapist },
};

function careParagraphs(locale: ProfessionLocale, role: string, { careHomes, clinics }: { careHomes: Range; clinics: Range }): string[] {
  const [homesMin, homesMax, clinicsMin, clinicsMax] = [careHomes.min, careHomes.max, clinics.min, clinics.max].map((figure) => chf(locale, figure.chf));
  const homesUrl = PAY_SOURCES[careHomes.min.source].url;
  const clinicsUrl = PAY_SOURCES[clinics.min.source].url;
  if (locale === 'it') return [
    `Due contratti ticinesi pubblicano la scala per il mestiere di ${role}. Nelle case per anziani con il CCL ROCA si va da ${homesMin} a ${homesMax} lordi all’anno (scala dal 1° gennaio 2025). Negli ospedali privati con il CCL di categoria si va da ${clinicsMin} a ${clinicsMax} (tabella dal 1° gennaio 2023). Sono importi per il tempo pieno, tredicesima compresa: la posizione dipende dalla classe e dagli anni di esperienza. L’Ente ospedaliero cantonale ha una scala propria. [Fonte: scala stipendi ROCA](${homesUrl}) · [Fonte: tabella degli istituti ospedalieri privati](${clinicsUrl})`,
  ];
  if (locale === 'en') return [
    `Two Ticino agreements publish the scale for ${role} jobs. Care homes under the ROCA agreement pay from ${homesMin} to ${homesMax} gross a year (scale from 1 January 2025). Private hospitals under their own agreement pay from ${clinicsMin} to ${clinicsMax} (table from 1 January 2023). These are full-time amounts with the 13th salary included: the position depends on class and years of experience. The public hospitals (EOC) have their own scale. [Source: ROCA pay scale, in Italian](${homesUrl}) · [Source: private hospitals table, in Italian](${clinicsUrl})`,
  ];
  if (locale === 'de') return [
    `Zwei Tessiner Verträge veröffentlichen die Lohnskala für den Beruf ${role}. In Altersheimen mit dem GAV ROCA reicht sie von ${homesMin} bis ${homesMax} brutto im Jahr (Skala ab 1. Januar 2025). In Privatspitälern mit eigenem GAV reicht sie von ${clinicsMin} bis ${clinicsMax} (Tabelle ab 1. Januar 2023). Es sind Beträge bei Vollzeit inklusive 13. Monatslohn: Die Einstufung hängt von Klasse und Erfahrungsjahren ab. Die öffentlichen Spitäler (EOC) haben eine eigene Skala. [Quelle: Lohnskala ROCA, italienisch](${homesUrl}) · [Quelle: Tabelle der Privatspitäler, italienisch](${clinicsUrl})`,
  ];
  return [
    `Deux conventions tessinoises publient l’échelle pour le métier ${frenchOf(role)}. Dans les maisons pour personnes âgées soumises à la CCT ROCA, elle va de ${homesMin} à ${homesMax} bruts par an (échelle dès le 1er janvier 2025). Dans les hôpitaux privés soumis à leur CCT, elle va de ${clinicsMin} à ${clinicsMax} (tableau dès le 1er janvier 2023). Ces montants valent à plein temps, 13e salaire compris : la position dépend de la classe et des années d’expérience. Les hôpitaux publics (EOC) ont leur propre échelle. [Source : échelle des salaires ROCA, en italien](${homesUrl}) · [Source : tableau des hôpitaux privés, en italien](${clinicsUrl})`,
  ];
}

/** Paragraphs with the pay of the job itself; none when no agreement publishes it. */
export function professionPayScaleParagraphs(
  locale: ProfessionLocale,
  id: ProfessionId,
  role: string,
  year = new Date().getUTCFullYear(),
): string[] {
  if (id === 'elettricista') return electricianParagraphs(locale, year);
  const care = CARE_SCALES[id];
  return care ? careParagraphs(locale, role, care) : [];
}

/** The salary section answers the question people search for. */
export function professionSalaryHeading(locale: ProfessionLocale, role: string): string {
  if (locale === 'it') return `Quanto guadagna ${withItalianArticle(role)} in Ticino?`;
  if (locale === 'en') return `How much does ${withEnglishArticle(role)} earn in Ticino?`;
  if (locale === 'de') return `Lohn als ${role} im Tessin`;
  return `Salaire ${frenchOf(role)} au Tessin`;
}
