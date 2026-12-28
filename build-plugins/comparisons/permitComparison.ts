import { FISCAL_EXAMPLES_AGE } from '../../services/fiscalExamples2026';
import { formatInteger } from '../../services/seo/simulationFaq';
import { PERMIT_YEAR as YEAR, permitBreakEvenCopy, permitNets, type PermitTextFigures } from '../shared/permitBreakEven';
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
/** Lordi annui della tabella; il secondo è l'esempio citato nel verdetto, non una soglia. */
export const PERMIT_GROSS_CHF = [60000, 80000, 100000] as const;
const HEADLINE_GROSS_CHF = 80000;

export interface PermitNetRow {
  readonly grossCHF: number;
  readonly netGWithinCHF: number;
  readonly netGOverCHF: number;
  readonly netBCHF: number;
}

/** Netto annuo G (comune dell'elenco o fuori) e B a parità di lordo, prima della cassa malati, dallo stesso calcolo delle pagine /calcola-stipendio/. */
export function buildPermitNetRows(): PermitNetRow[] {
  return PERMIT_GROSS_CHF.map((grossCHF) => {
    const within = permitNets(grossCHF, 'WITHIN_20KM');
    return { grossCHF, netGWithinCHF: within.g, netGOverCHF: permitNets(grossCHF, 'OVER_20KM').g, netBCHF: within.b };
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
  readonly caption: (fx: string) => string;
  readonly columns: readonly [string, string, string, string, string];
  readonly breakEven: (f: PermitTextFigures) => string;
  readonly assumptions: string;
  readonly rulesHeading: string;
  readonly rulesCaption: string;
  readonly rulesColumns: readonly [string, string, string];
  readonly rules: (f: PermitTextFigures) => readonly (readonly [string, string, string])[];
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
      `<strong>Un esempio: con CHF ${gross} lordi nel ${YEAR} restano CHF ${b} con il permesso B e CHF ${within} con il permesso G se abiti in un comune dell’elenco dei comuni di confine (CHF ${over} se il tuo comune non c’è).</strong> È un verdetto solo fiscale: il B lascia CHF ${gap} in più all’anno, ma prima di affitto e cassa malati. Questi due costi non sono nel conto perché cambiano per comune, assicuratore e famiglia. Sottrai i tuoi prima di decidere.`,
    caption: (fx) => `Netto annuo ${YEAR} in CHF con permesso G e con permesso B, prima della cassa malati; cambio fisso degli esempi 1 CHF = ${fx} €`,
    columns: ['Lordo annuo', 'G, comune nell’elenco', 'G, comune fuori dall’elenco', 'B', 'Differenza B − G nell’elenco'],
    breakEven: (f) =>
      `<strong>Non c’è uno stipendio soglia valido per tutti.</strong> Con il permesso B paghi la LAMal di chi abita in Ticino: ${f.premium} CHF al mese per un adulto con franchigia 300, dal modello con telemedicina allo standard (UFSP ${YEAR}). Se da frontaliere resti nel servizio sanitario italiano, un single va in pari con un lordo ${f.single}. Se da frontaliere hai scelto la LAMal, ${f.premiumItaly} CHF al mese per chi abita in Italia, il pareggio scende: ${f.singleLamal}. Con coniuge e 2 figli nel servizio sanitario italiano va ${f.family}. L’affitto svizzero lo sposta più in alto.`,
    assumptions:
      `Ipotesi della tabella: single senza figli, ${FISCAL_EXAMPLES_AGE} anni, nuovo frontaliere, imposta alla fonte del Ticino ${YEAR}. Il cambio è quello fisso degli esempi fiscali del sito, non quello del giorno. Esclusi cassa malati, affitto e trasporti. Il vecchio frontaliere che abita in un comune dell’elenco paga le imposte solo in Svizzera: il suo netto prima della cassa malati è pari a quello del permesso B.`,
    rulesHeading: 'Cosa cambia oltre alle tasse',
    rulesCaption: 'Permesso G e permesso B: residenza, imposte, cassa malati e spostamenti',
    rulesColumns: ['Aspetto', 'Permesso G (frontaliere)', 'Permesso B (residente)'],
    rules: (f) => [
      ['Residenza', 'Italia o altro Stato estero', 'Svizzera'],
      ['Imposte sul salario svizzero', '80% dell’imposta alla fonte svizzera per i nuovi frontalieri nei comuni dell’elenco, 100% fuori; poi IRPEF in Italia con credito', 'Imposta alla fonte svizzera; dove richiesto, tassazione ordinaria'],
      ['Cassa malati', `Servizio sanitario italiano, se chiedi l’esenzione al Cantone entro tre mesi; altrimenti LAMal per chi abita in Italia, ${f.premiumItaly} CHF al mese`, `LAMal di chi abita in Svizzera: in Ticino ${f.premium} CHF al mese, adulto, franchigia 300`],
      ['Casa', 'Affitto italiano: confronta annunci simili nello stesso periodo', 'Affitto svizzero: confronta annunci simili nello stesso periodo'],
      ['Spostamenti', 'Tratta transfrontaliera, da calcolare sui giorni in sede', 'Tragitto locale'],
    ],
    more: `Il conto con la cassa malati è nelle pagine per chi abita ${link('/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km/', 'in un comune dell’elenco')} o ${link('/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km/', 'in un comune fuori dall’elenco')}. Per diritti e procedure leggi ${link('/articoli-frontaliere/permesso-b-vs-g-differenze/', 'le differenze tra permesso B e permesso G')}.`,
    sources: [
      { label: 'AFC, domande frequenti sull’accordo con l’Italia', url: AFC_FAQ },
      { label: 'Canton Ticino, assicurazione malattia obbligatoria', url: TI_LAMAL },
      { label: 'UFSP, premi della cassa malati', url: 'https://www.priminfo.admin.ch/it/praemien' },
    ],
  },
  en: {
    heading: 'G or B permit: net pay on the same gross salary',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>One example: on CHF ${gross} gross in ${YEAR} you keep CHF ${b} with a B permit and CHF ${within} with a G permit if you live in a listed border municipality (CHF ${over} if your municipality is not on the list).</strong> This verdict covers tax only: the B permit leaves CHF ${gap} more per year, but before rent and health insurance. Those two costs are left out because they vary by municipality, insurer and family. Subtract your own before deciding.`,
    caption: (fx) => `Annual net pay ${YEAR} in CHF with a G permit and with a B permit, before health insurance; fixed example rate CHF 1 = €${fx}`,
    columns: ['Annual gross', 'G, listed municipality', 'G, not on the list', 'B', 'Difference B − G on the list'],
    breakEven: (f) =>
      `<strong>No single salary threshold works for everyone.</strong> With a B permit you pay LAMal as a Ticino resident: CHF ${f.premium} per month for an adult with a 300 deductible, from the telemedicine model to the standard model (FOPH ${YEAR}). If you stay in the Italian health service as a cross-border worker, a single person breaks even at ${f.single} gross. If you chose LAMal as a cross-border worker, CHF ${f.premiumItaly} per month for people living in Italy, break-even falls to ${f.singleLamal}. With a spouse and 2 children in the Italian health service it is ${f.family}. Swiss rent pushes it higher.`,
    assumptions:
      `Table assumptions: single, no children, aged ${FISCAL_EXAMPLES_AGE}, new cross-border worker, Ticino tax at source ${YEAR}. The exchange rate is the fixed one used in this site’s tax examples, not today’s rate. Health insurance, rent and transport are excluded. An “old” cross-border worker living in a listed municipality is taxed only in Switzerland, so net pay before health insurance equals the B permit figure.`,
    rulesHeading: 'What changes besides tax',
    rulesCaption: 'G permit and B permit: residence, tax, health insurance and commuting',
    rulesColumns: ['Aspect', 'G permit (cross-border worker)', 'B permit (resident)'],
    rules: (f) => [
      ['Residence', 'Italy or another country outside Switzerland', 'Switzerland'],
      ['Tax on the Swiss salary', '80% of Swiss tax at source for new cross-border workers in listed municipalities, 100% elsewhere; then Italian income tax with a credit', 'Swiss tax at source; ordinary assessment where required'],
      ['Health insurance', `Italian health service, if you ask the canton for an exemption within three months; otherwise LAMal for people living in Italy, CHF ${f.premiumItaly} per month`, `LAMal for people living in Switzerland: in Ticino CHF ${f.premium} per month, adult, 300 deductible`],
      ['Housing', 'Italian rent: compare similar listings from the same period', 'Swiss rent: compare similar listings from the same period'],
      ['Commuting', 'Cross-border route, to be costed on your days in the office', 'Local journey'],
    ],
    more: `The figures with health insurance are on the pages for people living ${link('/en/calculate-salary/permit-g-vs-b-comparison-within-20km/', 'in a listed municipality')} or ${link('/en/calculate-salary/permit-g-vs-b-comparison-over-20km/', 'outside the listed municipalities')}. For rights and procedures, read ${link('/en/cross-border-articles/permit-b-vs-g-differences/', 'the differences between the B and G permits')}.`,
    sources: [
      { label: 'Swiss Federal Tax Administration, FAQ on the agreement with Italy (Italian)', url: AFC_FAQ },
      { label: 'Canton Ticino, compulsory health insurance (Italian)', url: TI_LAMAL },
      { label: 'FOPH, health insurance premiums', url: 'https://www.priminfo.admin.ch/en/praemien' },
    ],
  },
  de: {
    heading: 'Bewilligung G oder B: der Nettolohn bei gleichem Brutto',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>Ein Beispiel: Von CHF ${gross} brutto bleiben ${YEAR} mit der Bewilligung B CHF ${b} und mit der Bewilligung G CHF ${within}, wenn Sie in einer Grenzgemeinde der Liste wohnen (CHF ${over}, wenn Ihre Gemeinde nicht auf der Liste steht).</strong> Der Vergleich ist rein steuerlich: Mit B bleiben CHF ${gap} mehr im Jahr, aber vor Miete und Krankenkasse. Diese beiden Kosten fehlen in der Rechnung, weil sie von Gemeinde, Versicherer und Familie abhängen. Ziehen Sie Ihre eigenen Beträge ab, bevor Sie entscheiden.`,
    caption: (fx) => `Jahresnetto ${YEAR} in CHF mit Bewilligung G und mit Bewilligung B, vor Krankenkasse; fester Beispielkurs 1 CHF = ${fx} €`,
    columns: ['Jahresbrutto', 'G, Gemeinde auf der Liste', 'G, nicht auf der Liste', 'B', 'Differenz B − G auf der Liste'],
    breakEven: (f) =>
      `<strong>Einen Schwellenlohn, der für alle gilt, gibt es nicht.</strong> Mit der Bewilligung B zahlen Sie die KVG-Prämie für Wohnsitz im Tessin: CHF ${f.premium} im Monat für Erwachsene mit Franchise 300, vom Telemedizin- bis zum Standardmodell (BAG ${YEAR}). Wer als Grenzgänger im italienischen Gesundheitsdienst bleibt, ist als ledige Person bei ${f.single} brutto gleichauf. Wer als Grenzgänger die KVG gewählt hat, CHF ${f.premiumItaly} im Monat für Wohnsitz in Italien, ist schon bei ${f.singleLamal} gleichauf. Mit Ehepartner und 2 Kindern im italienischen Gesundheitsdienst liegt der Punkt bei ${f.family}. Die Schweizer Miete verschiebt ihn nach oben.`,
    assumptions:
      `Annahmen der Tabelle: ledig, keine Kinder, ${FISCAL_EXAMPLES_AGE} Jahre alt, neuer Grenzgänger, Tessiner Quellensteuer ${YEAR}. Der Wechselkurs ist der feste Kurs der Steuerbeispiele dieser Website, nicht der Tageskurs. Krankenkasse, Miete und Fahrkosten sind nicht enthalten. Alte Grenzgänger, die in einer Gemeinde der Liste wohnen, zahlen nur in der Schweiz Steuern: Ihr Netto vor Krankenkasse entspricht dem der Bewilligung B.`,
    rulesHeading: 'Was sich ausser den Steuern ändert',
    rulesCaption: 'Bewilligung G und Bewilligung B: Wohnsitz, Steuern, Krankenkasse und Arbeitsweg',
    rulesColumns: ['Aspekt', 'Bewilligung G (Grenzgänger)', 'Bewilligung B (Aufenthalt)'],
    rules: (f) => [
      ['Wohnsitz', 'Italien oder ein anderer Staat ausserhalb der Schweiz', 'Schweiz'],
      ['Steuern auf dem Schweizer Lohn', '80 % der Schweizer Quellensteuer für neue Grenzgänger in den Gemeinden der Liste, sonst 100 %; danach italienische Einkommenssteuer mit Anrechnung', 'Schweizer Quellensteuer; wo vorgeschrieben, ordentliche Veranlagung'],
      ['Krankenkasse', `Italienischer Gesundheitsdienst, wenn Sie innert drei Monaten beim Kanton die Befreiung beantragen; sonst KVG für Wohnsitz in Italien, CHF ${f.premiumItaly} im Monat`, `KVG für Wohnsitz in der Schweiz: im Tessin CHF ${f.premium} im Monat, Erwachsene, Franchise 300`],
      ['Wohnen', 'Italienische Miete: ähnliche Inserate aus demselben Zeitraum vergleichen', 'Schweizer Miete: ähnliche Inserate aus demselben Zeitraum vergleichen'],
      ['Arbeitsweg', 'Strecke über die Grenze, nach den Tagen am Arbeitsort zu berechnen', 'Lokaler Weg'],
    ],
    more: `Die Rechnung mit der Krankenkasse finden Sie auf den Seiten für Wohnorte ${link('/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km/', 'in einer Gemeinde der Liste')} oder ${link('/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km/', 'ausserhalb der Liste')}. Rechte und Abläufe erklärt der Artikel ${link('/de/grenzgaenger-artikel/unterschiede-permesso-b-g/', 'Unterschiede zwischen den Bewilligungen B und G')}.`,
    sources: [
      { label: 'ESTV, Fragen und Antworten zum Abkommen mit Italien (Italienisch)', url: AFC_FAQ },
      { label: 'Kanton Tessin, obligatorische Krankenversicherung (Italienisch)', url: TI_LAMAL },
      { label: 'BAG, Krankenkassenprämien', url: 'https://www.priminfo.admin.ch/de/praemien' },
    ],
  },
  fr: {
    heading: 'Permis G ou B : le salaire net pour un même brut',
    verdict: ({ gross, within, over, b, gap }) =>
      `<strong>Un exemple : sur CHF ${gross} bruts en ${YEAR}, il reste CHF ${b} avec le permis B et CHF ${within} avec le permis G si vous habitez dans une commune frontalière de la liste (CHF ${over} si votre commune n’y est pas).</strong> Ce verdict est uniquement fiscal : le permis B laisse CHF ${gap} de plus par an, mais avant le loyer et l’assurance maladie. Ces deux coûts ne sont pas comptés, car ils varient selon la commune, l’assureur et la famille. Déduisez les vôtres avant de décider.`,
    caption: (fx) => `Salaire net annuel ${YEAR} en CHF avec le permis G et avec le permis B, avant l’assurance maladie ; change fixe des exemples 1 CHF = ${fx} €`,
    columns: ['Brut annuel', 'G, commune de la liste', 'G, hors de la liste', 'B', 'Différence B − G dans la liste'],
    breakEven: (f) =>
      `<strong>Aucun salaire seuil ne vaut pour tout le monde.</strong> Avec le permis B, vous payez la LAMal des personnes domiciliées au Tessin : ${f.premium} CHF par mois pour un adulte avec franchise 300, du modèle avec télémédecine au modèle standard (OFSP ${YEAR}). Si vous restez au service de santé italien comme frontalier, un célibataire arrive à l’équilibre avec un brut ${f.single}. Si vous avez choisi la LAMal comme frontalier, ${f.premiumItaly} CHF par mois pour les personnes domiciliées en Italie, l’équilibre descend : ${f.singleLamal}. Avec conjoint et 2 enfants au service de santé italien, il va ${f.family}. Le loyer suisse le relève.`,
    assumptions:
      `Hypothèses du tableau : célibataire sans enfant, ${FISCAL_EXAMPLES_AGE} ans, nouveau frontalier, impôt à la source du Tessin ${YEAR}. Le change est celui, fixe, des exemples fiscaux du site, pas celui du jour. L’assurance maladie, le loyer et les transports sont exclus. L’ancien frontalier qui habite dans une commune de la liste n’est imposé qu’en Suisse : son net avant l’assurance maladie est égal à celui du permis B.`,
    rulesHeading: 'Ce qui change en dehors des impôts',
    rulesCaption: 'Permis G et permis B : résidence, impôts, assurance maladie et trajets',
    rulesColumns: ['Aspect', 'Permis G (frontalier)', 'Permis B (résident)'],
    rules: (f) => [
      ['Résidence', 'Italie ou un autre État hors de Suisse', 'Suisse'],
      ['Impôts sur le salaire suisse', '80 % de l’impôt à la source suisse pour les nouveaux frontaliers des communes de la liste, 100 % ailleurs ; puis impôt italien sur le revenu avec crédit', 'Impôt à la source suisse ; taxation ordinaire lorsqu’elle est requise'],
      ['Assurance maladie', `Service de santé italien, si vous demandez l’exemption au canton dans les trois mois ; sinon LAMal des personnes domiciliées en Italie, ${f.premiumItaly} CHF par mois`, `LAMal des personnes domiciliées en Suisse : au Tessin ${f.premium} CHF par mois, adulte, franchise 300`],
      ['Logement', 'Loyer italien : comparez des annonces similaires de la même période', 'Loyer suisse : comparez des annonces similaires de la même période'],
      ['Trajets', 'Trajet transfrontalier, à calculer selon les jours sur site', 'Trajet local'],
    ],
    more: `Le calcul avec l’assurance maladie figure sur les pages pour les personnes habitant ${link('/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km/', 'dans une commune de la liste')} ou ${link('/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km/', 'hors de la liste')}. Pour les droits et les démarches, lisez ${link('/fr/articles-frontalier/differences-permis-b-g/', 'les différences entre le permis B et le permis G')}.`,
    sources: [
      { label: 'AFC, questions et réponses sur l’accord avec l’Italie (en italien)', url: AFC_FAQ },
      { label: 'Canton du Tessin, assurance maladie obligatoire (en italien)', url: TI_LAMAL },
      { label: 'OFSP, primes d’assurance maladie', url: 'https://www.priminfo.admin.ch/fr/praemien' },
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
  const breakEven = permitBreakEvenCopy(locale, 'WITHIN_20KM');
  return [
    comparisonHeading(copy.heading),
    comparisonParagraph(copy.verdict(headline)),
    renderComparisonTable({
      id: 'permit-net-comparison',
      caption: copy.caption(breakEven.fx),
      columns: copy.columns,
      rows: rows.map((f) => [f.gross, f.within, f.over, f.b, f.gap]),
    }),
    comparisonParagraph(copy.breakEven(breakEven)),
    comparisonParagraph(copy.assumptions),
    comparisonHeading(copy.rulesHeading),
    renderComparisonTable({ id: 'permit-rules-comparison', caption: copy.rulesCaption, columns: copy.rulesColumns, rows: copy.rules(breakEven) }),
    comparisonParagraph(copy.more),
    renderComparisonSources(locale, copy.sources),
  ];
}
