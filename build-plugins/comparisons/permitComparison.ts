import { DEFAULT_INPUTS } from '../../constants';
import { calculateSimulation } from '../../services/calculationService';
import { FISCAL_EXAMPLES_AGE, FISCAL_EXAMPLES_FX } from '../../services/fiscalExamples2026';
import { formatInteger } from '../../services/seo/simulationFaq';
import {
  comparisonHeading,
  comparisonParagraph,
  isComparisonPath,
  renderComparisonSources,
  renderComparisonTable,
  type ComparisonLocale,
  type ComparisonSource,
} from './comparisonTable';

export const PERMIT_COMPARISON_PATH = '/guida-frontaliere/confronta-permesso-g-vs-b';
const YEAR = 2026;
/** Lordi annui della tabella; il secondo è quello citato nel verdetto. */
export const PERMIT_GROSS_CHF = [60000, 80000, 100000] as const;
const HEADLINE_GROSS_CHF = 80000;

export interface PermitNetRow {
  readonly grossCHF: number;
  readonly netGWithinCHF: number;
  readonly netGOverCHF: number;
  readonly netBCHF: number;
}

/**
 * Netto annuo G e B a parità di lordo, dal motore: single senza figli, nuovo
 * frontaliere, tariffa alla fonte 2026, senza premio di cassa malati né spese.
 */
export function buildPermitNetRows(): PermitNetRow[] {
  return PERMIT_GROSS_CHF.map((grossCHF) => {
    const simulate = (distanceZone: 'WITHIN_20KM' | 'OVER_20KM') =>
      calculateSimulation({
        ...DEFAULT_INPUTS,
        annualIncomeCHF: grossCHF,
        healthInsuranceCHF: 0,
        age: FISCAL_EXAMPLES_AGE,
        frontierWorkerType: 'NEW',
        distanceZone,
        customExchangeRate: FISCAL_EXAMPLES_FX,
        ticinoWithholdingTaxYear: YEAR,
      });
    const within = simulate('WITHIN_20KM');
    const over = simulate('OVER_20KM');
    return {
      grossCHF,
      netGWithinCHF: within.itResident.netIncomeAnnual,
      netGOverCHF: over.itResident.netIncomeAnnual,
      netBCHF: within.chResident.netIncomeAnnual,
    };
  });
}

interface Figures {
  readonly gross: string;
  readonly within: string;
  readonly over: string;
  readonly b: string;
  readonly gap: string;
}

interface Copy {
  readonly heading: string;
  readonly verdict: (f: Figures) => string;
  readonly caption: string;
  readonly columns: readonly [string, string, string, string, string];
  readonly assumptions: (fx: string) => string;
  readonly rulesHeading: string;
  readonly rulesCaption: string;
  readonly rulesColumns: readonly [string, string, string];
  readonly rules: readonly (readonly [string, string, string])[];
  readonly more: string;
  readonly sources: readonly ComparisonSource[];
}

const AFC_FAQ = 'https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf';
const TI_LAMAL = 'https://www4.ti.ch/dss/ias/prestazioni-e-contributi/scheda/p/s/dettaglio/assicurazione-malattia-obbligatoria-lamal';
const link = (href: string, label: string): string => `<a class="s-OsohZU" href="${href}">${label}</a>`;

const COPY: Record<ComparisonLocale, Copy> = {
  it: {
    heading: 'Permesso G o B: il netto a parità di lordo',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>Con CHF ${gross} lordi nel ${YEAR} restano CHF ${b} con il permesso B e CHF ${within} con il permesso G se vivi entro 20 km dal confine (CHF ${over} oltre 20 km).</strong> È un verdetto solo fiscale: il B lascia CHF ${gap} in più all’anno, ma prima di affitto e cassa malati in Svizzera. Questi due costi non sono nel conto perché cambiano per comune, assicuratore e famiglia. Sottrai i tuoi prima di decidere.`,
    caption: `Netto annuo ${YEAR} in CHF con permesso G e con permesso B`,
    columns: ['Lordo annuo', 'G entro 20 km', 'G oltre 20 km', 'B', 'Differenza B − G entro 20 km'],
    assumptions: (fx) =>
      `Ipotesi: single senza figli, ${FISCAL_EXAMPLES_AGE} anni, nuovo frontaliere, imposta alla fonte del Ticino ${YEAR}, cambio 1 CHF = ${fx} €. Esclusi premio di cassa malati, affitto e trasporti. Il vecchio frontaliere che vive entro 20 km paga le imposte solo in Svizzera: il suo netto è pari a quello del permesso B.`,
    rulesHeading: 'Cosa cambia oltre alle tasse',
    rulesCaption: 'Permesso G e permesso B: residenza, imposte, cassa malati e spostamenti',
    rulesColumns: ['Aspetto', 'Permesso G (frontaliere)', 'Permesso B (residente)'],
    rules: [
      ['Residenza', 'Italia o altro Stato estero', 'Svizzera'],
      ['Imposte sul salario svizzero', 'Nuovi frontalieri: 80% dell’imposta alla fonte svizzera entro 20 km, 100% oltre; poi IRPEF in Italia con credito', 'Imposta alla fonte svizzera; dove richiesto, tassazione ordinaria'],
      ['Cassa malati', 'Diritto di opzione per chi possiede i requisiti', 'Assicurazione svizzera secondo le regole per i residenti'],
      ['Casa', 'Affitto italiano: confronta annunci simili nello stesso periodo', 'Affitto svizzero: confronta annunci simili nello stesso periodo'],
      ['Spostamenti', 'Tratta transfrontaliera, da calcolare sui giorni in sede', 'Tragitto locale'],
    ],
    more: `Un esempio che conta anche trasporti e cassa malati è nelle pagine per chi vive ${link('/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km/', 'entro 20 km')} o ${link('/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km/', 'oltre 20 km')} dal confine. Per diritti e procedure leggi ${link('/articoli-frontaliere/permesso-b-vs-g-differenze/', 'le differenze tra permesso B e permesso G')}.`,
    sources: [
      { label: 'AFC, domande frequenti sull’accordo con l’Italia', url: AFC_FAQ },
      { label: 'Canton Ticino, assicurazione malattia obbligatoria', url: TI_LAMAL },
    ],
  },
  en: {
    heading: 'G or B permit: net pay on the same gross salary',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>On CHF ${gross} gross in ${YEAR} you keep CHF ${b} with a B permit and CHF ${within} with a G permit if you live within 20 km of the border (CHF ${over} beyond 20 km).</strong> This verdict covers tax only: the B permit leaves CHF ${gap} more per year, but before Swiss rent and health insurance. Those two costs are left out because they vary by municipality, insurer and family. Subtract your own before deciding.`,
    caption: `Annual net pay ${YEAR} in CHF with a G permit and with a B permit`,
    columns: ['Annual gross', 'G within 20 km', 'G beyond 20 km', 'B', 'Difference B − G within 20 km'],
    assumptions: (fx) =>
      `Assumptions: single, no children, aged ${FISCAL_EXAMPLES_AGE}, new cross-border worker, Ticino tax at source ${YEAR}, exchange rate CHF 1 = €${fx}. Health insurance, rent and transport are excluded. An “old” cross-border worker living within 20 km is taxed only in Switzerland, so the net pay equals the B permit figure.`,
    rulesHeading: 'What changes besides tax',
    rulesCaption: 'G permit and B permit: residence, tax, health insurance and commuting',
    rulesColumns: ['Aspect', 'G permit (cross-border worker)', 'B permit (resident)'],
    rules: [
      ['Residence', 'Italy or another country outside Switzerland', 'Switzerland'],
      ['Tax on the Swiss salary', 'New cross-border workers: 80% of Swiss tax at source within 20 km, 100% beyond; then Italian income tax with a credit', 'Swiss tax at source; ordinary assessment where required'],
      ['Health insurance', 'Right to choose the system if you meet the conditions', 'Swiss insurance under the rules for residents'],
      ['Housing', 'Italian rent: compare similar listings from the same period', 'Swiss rent: compare similar listings from the same period'],
      ['Commuting', 'Cross-border route, to be costed on your days in the office', 'Local journey'],
    ],
    more: `For an example that also counts transport and health insurance, see the pages for people living ${link('/en/calculate-salary/permit-g-vs-b-comparison-within-20km/', 'within 20 km')} or ${link('/en/calculate-salary/permit-g-vs-b-comparison-over-20km/', 'beyond 20 km')} of the border. For rights and procedures, read ${link('/en/cross-border-articles/permit-b-vs-g-differences/', 'the differences between the B and G permits')}.`,
    sources: [
      { label: 'Swiss Federal Tax Administration, FAQ on the agreement with Italy (Italian)', url: AFC_FAQ },
      { label: 'Canton Ticino, compulsory health insurance (Italian)', url: TI_LAMAL },
    ],
  },
  de: {
    heading: 'Bewilligung G oder B: der Nettolohn bei gleichem Brutto',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>Von CHF ${gross} brutto bleiben ${YEAR} mit der Bewilligung B CHF ${b} und mit der Bewilligung G CHF ${within}, wenn Sie höchstens 20 km von der Grenze entfernt wohnen (CHF ${over} bei mehr als 20 km).</strong> Der Vergleich ist rein steuerlich: Mit B bleiben CHF ${gap} mehr im Jahr, aber vor Schweizer Miete und Krankenkasse. Diese beiden Kosten fehlen in der Rechnung, weil sie von Gemeinde, Versicherer und Familie abhängen. Ziehen Sie Ihre eigenen Beträge ab, bevor Sie entscheiden.`,
    caption: `Jahresnetto ${YEAR} in CHF mit Bewilligung G und mit Bewilligung B`,
    columns: ['Jahresbrutto', 'G bis 20 km', 'G über 20 km', 'B', 'Differenz B − G bis 20 km'],
    assumptions: (fx) =>
      `Annahmen: ledig, keine Kinder, ${FISCAL_EXAMPLES_AGE} Jahre alt, neuer Grenzgänger, Tessiner Quellensteuer ${YEAR}, Wechselkurs 1 CHF = ${fx} €. Krankenkasse, Miete und Fahrkosten sind nicht enthalten. Alte Grenzgänger, die höchstens 20 km von der Grenze entfernt wohnen, zahlen nur in der Schweiz Steuern: Ihr Netto entspricht dem der Bewilligung B.`,
    rulesHeading: 'Was sich ausser den Steuern ändert',
    rulesCaption: 'Bewilligung G und Bewilligung B: Wohnsitz, Steuern, Krankenkasse und Arbeitsweg',
    rulesColumns: ['Aspekt', 'Bewilligung G (Grenzgänger)', 'Bewilligung B (Aufenthalt)'],
    rules: [
      ['Wohnsitz', 'Italien oder ein anderer Staat ausserhalb der Schweiz', 'Schweiz'],
      ['Steuern auf dem Schweizer Lohn', 'Neue Grenzgänger: 80 % der Schweizer Quellensteuer bis 20 km, 100 % darüber; danach italienische Einkommenssteuer mit Anrechnung', 'Schweizer Quellensteuer; wo vorgeschrieben, ordentliche Veranlagung'],
      ['Krankenkasse', 'Optionsrecht, wenn die Voraussetzungen erfüllt sind', 'Schweizer Versicherung nach den Regeln für Ansässige'],
      ['Wohnen', 'Italienische Miete: ähnliche Inserate aus demselben Zeitraum vergleichen', 'Schweizer Miete: ähnliche Inserate aus demselben Zeitraum vergleichen'],
      ['Arbeitsweg', 'Strecke über die Grenze, nach den Tagen am Arbeitsort zu berechnen', 'Lokaler Weg'],
    ],
    more: `Ein Beispiel mit Fahrkosten und Krankenkasse finden Sie auf den Seiten für Wohnorte ${link('/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km/', 'bis 20 km')} oder ${link('/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km/', 'über 20 km')} von der Grenze. Rechte und Abläufe erklärt der Artikel ${link('/de/grenzgaenger-artikel/unterschiede-permesso-b-g/', 'Unterschiede zwischen den Bewilligungen B und G')}.`,
    sources: [
      { label: 'ESTV, Fragen und Antworten zum Abkommen mit Italien (Italienisch)', url: AFC_FAQ },
      { label: 'Kanton Tessin, obligatorische Krankenversicherung (Italienisch)', url: TI_LAMAL },
    ],
  },
  fr: {
    heading: 'Permis G ou B : le salaire net pour un même brut',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>Sur CHF ${gross} bruts en ${YEAR}, il reste CHF ${b} avec le permis B et CHF ${within} avec le permis G si vous vivez à 20 km au plus de la frontière (CHF ${over} au-delà de 20 km).</strong> Ce verdict est uniquement fiscal : le permis B laisse CHF ${gap} de plus par an, mais avant le loyer et l’assurance maladie en Suisse. Ces deux coûts ne sont pas comptés, car ils varient selon la commune, l’assureur et la famille. Déduisez les vôtres avant de décider.`,
    caption: `Salaire net annuel ${YEAR} en CHF avec le permis G et avec le permis B`,
    columns: ['Brut annuel', 'G jusqu’à 20 km', 'G au-delà de 20 km', 'B', 'Différence B − G jusqu’à 20 km'],
    assumptions: (fx) =>
      `Hypothèses : célibataire sans enfant, ${FISCAL_EXAMPLES_AGE} ans, nouveau frontalier, impôt à la source du Tessin ${YEAR}, change 1 CHF = ${fx} €. L’assurance maladie, le loyer et les transports sont exclus. L’ancien frontalier qui vit à 20 km au plus de la frontière n’est imposé qu’en Suisse : son net est égal à celui du permis B.`,
    rulesHeading: 'Ce qui change en dehors des impôts',
    rulesCaption: 'Permis G et permis B : résidence, impôts, assurance maladie et trajets',
    rulesColumns: ['Aspect', 'Permis G (frontalier)', 'Permis B (résident)'],
    rules: [
      ['Résidence', 'Italie ou un autre État hors de Suisse', 'Suisse'],
      ['Impôts sur le salaire suisse', 'Nouveaux frontaliers : 80 % de l’impôt à la source suisse jusqu’à 20 km, 100 % au-delà ; puis impôt italien sur le revenu avec crédit', 'Impôt à la source suisse ; taxation ordinaire lorsqu’elle est requise'],
      ['Assurance maladie', 'Droit d’option si vous remplissez les conditions', 'Assurance suisse selon les règles pour les résidents'],
      ['Logement', 'Loyer italien : comparez des annonces similaires de la même période', 'Loyer suisse : comparez des annonces similaires de la même période'],
      ['Trajets', 'Trajet transfrontalier, à calculer selon les jours sur site', 'Trajet local'],
    ],
    more: `Un exemple qui compte aussi les transports et l’assurance maladie figure sur les pages pour les personnes vivant ${link('/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km/', 'à moins de 20 km')} ou ${link('/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km/', 'à plus de 20 km')} de la frontière. Pour les droits et les démarches, lisez ${link('/fr/articles-frontalier/differences-permis-b-g/', 'les différences entre le permis B et le permis G')}.`,
    sources: [
      { label: 'AFC, questions et réponses sur l’accord avec l’Italie (en italien)', url: AFC_FAQ },
      { label: 'Canton du Tessin, assurance maladie obligatoire (en italien)', url: TI_LAMAL },
    ],
  },
};

/** Confronto fiscale G / B in testa alla guida; null sulle altre pagine. */
export function renderPermitComparison(italianPath: string, locale: ComparisonLocale): string[] | null {
  if (!isComparisonPath(italianPath, PERMIT_COMPARISON_PATH)) return null;
  const copy = COPY[locale];
  const rows = buildPermitNetRows().map((row): Figures => ({
    gross: formatInteger(row.grossCHF, locale),
    within: formatInteger(row.netGWithinCHF, locale),
    over: formatInteger(row.netGOverCHF, locale),
    b: formatInteger(row.netBCHF, locale),
    // Differenza fra i netti arrotondati, così la riga torna con le cifre che il lettore vede.
    gap: formatInteger(Math.round(row.netBCHF) - Math.round(row.netGWithinCHF), locale),
  }));
  const headline = rows[PERMIT_GROSS_CHF.indexOf(HEADLINE_GROSS_CHF)];
  const fx = FISCAL_EXAMPLES_FX.toLocaleString(locale === 'en' ? 'en-GB' : locale === 'de' ? 'de-DE' : `${locale}-${locale.toUpperCase()}`, { minimumFractionDigits: 4 });
  return [
    comparisonHeading(copy.heading),
    comparisonParagraph(copy.verdict(headline)),
    renderComparisonTable({
      id: 'permit-net-comparison',
      caption: copy.caption,
      columns: copy.columns,
      rows: rows.map((f) => [f.gross, f.within, f.over, f.b, f.gap]),
    }),
    comparisonParagraph(copy.assumptions(fx)),
    comparisonHeading(copy.rulesHeading),
    renderComparisonTable({ id: 'permit-rules-comparison', caption: copy.rulesCaption, columns: copy.rulesColumns, rows: copy.rules }),
    comparisonParagraph(copy.more),
    renderComparisonSources(locale, copy.sources),
  ];
}
