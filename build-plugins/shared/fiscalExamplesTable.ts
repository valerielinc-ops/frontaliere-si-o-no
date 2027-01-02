import {
  FISCAL_EXAMPLES_AGE,
  FISCAL_EXAMPLES_FX,
  FISCAL_EXAMPLES_YEAR,
  buildFiscalExamples,
  type FiscalExampleId,
  type FiscalExampleRow,
} from '../../services/fiscalExamples';
import { FISCAL_PARAMS_UPDATED_AT } from '../../services/contentDates';
import { formatInteger } from '../../services/seo/simulationFaq';
import { formatUpdatedDate, type LandingLocale } from './humanDate';

/**
 * Tabella «lordo CHF -> netto annuo» delle pagine di simulazione. Le cifre escono
 * dal motore (`buildFiscalExamples`) al momento del build: nessun numero e'
 * scritto a mano in questo file.
 */

interface TableCopy {
  readonly heading: string;
  readonly caption: string;
  readonly headers: readonly [string, string, string, string, string];
  readonly profiles: Record<FiscalExampleId, string>;
  readonly assumptions: (fx: string, age: number, date: string) => string;
}

const COPY: Record<LandingLocale, TableCopy> = {
  it: {
    heading: 'Esempi: quanto resta di uno stipendio lordo in CHF',
    caption: `Otto profili di nuovo frontaliere entro 20 km, tariffa Ticino ${FISCAL_EXAMPLES_YEAR}`,
    headers: ['Profilo', 'Lordo CHF', 'Tariffa', 'Netto annuo CHF', 'Netto annuo EUR'],
    profiles: {
      'single-40': 'Single, nessun figlio',
      'single-60': 'Single, nessun figlio',
      'single-80': 'Single, nessun figlio',
      'single-100': 'Single, nessun figlio',
      'married-single-income-80': 'Coniugato, un solo reddito',
      'married-dual-income-2kids-80': 'Coniugato, due redditi, 2 figli',
      'married-single-income-2kids-80': 'Coniugato, un solo reddito, 2 figli',
      'lone-parent-1kid-60': 'Genitore solo, 1 figlio',
    },
    assumptions: (fx, age, date) =>
      `Ipotesi: nuovo frontaliere con comune entro i 20 km, ${age} anni, 12 mensilità, nessun premio sanitario né spesa, figli minorenni, addizionale IRPEF al 2%, cambio ${fx} CHF/EUR (cambio illustrativo fisso, senza data di mercato), imposta alla fonte dalla tariffa ufficiale del Ticino ${FISCAL_EXAMPLES_YEAR} (codici R, S, T, U), assegni familiari di 2.580 CHF per figlio nella base della tariffa, LPP sul salario coordinato (minimo legale: molte casse assicurano di più). Stime senza arrotondamento a 5 centesimi né variante con imposta di culto. Parametri aggiornati al ${date}.`,
  },
  en: {
    heading: 'Examples: what is left of a gross salary in CHF',
    caption: `Eight new cross-border worker profiles within 20 km, Ticino ${FISCAL_EXAMPLES_YEAR} tariff`,
    headers: ['Profile', 'Gross CHF', 'Tariff', 'Annual net CHF', 'Annual net EUR'],
    profiles: {
      'single-40': 'Single, no children',
      'single-60': 'Single, no children',
      'single-80': 'Single, no children',
      'single-100': 'Single, no children',
      'married-single-income-80': 'Married, one income',
      'married-dual-income-2kids-80': 'Married, two incomes, 2 children',
      'married-single-income-2kids-80': 'Married, one income, 2 children',
      'lone-parent-1kid-60': 'Single parent, 1 child',
    },
    assumptions: (fx, age, date) =>
      `Assumptions: new cross-border worker living in a municipality within 20 km, age ${age}, 12 monthly salaries, no health premium or expenses, minor children, 2% IRPEF surcharge, exchange rate ${fx} CHF/EUR (a fixed illustrative rate, with no market date), withholding tax from the official Ticino ${FISCAL_EXAMPLES_YEAR} tariff (codes R, S, T, U), family allowances of CHF 2,580 per child in the tariff base, LPP on the coordinated salary (legal minimum: many pension funds insure more). Estimates without rounding to 5 centimes and without the church-tax variant. Parameters updated on ${date}.`,
  },
  de: {
    heading: 'Beispiele: was vom Bruttolohn in CHF übrig bleibt',
    caption: `Acht Profile neuer Grenzgänger innerhalb von 20 km, Tessiner Tarif ${FISCAL_EXAMPLES_YEAR}`,
    headers: ['Profil', 'Brutto CHF', 'Tarif', 'Jahresnetto CHF', 'Jahresnetto EUR'],
    profiles: {
      'single-40': 'Ledig, keine Kinder',
      'single-60': 'Ledig, keine Kinder',
      'single-80': 'Ledig, keine Kinder',
      'single-100': 'Ledig, keine Kinder',
      'married-single-income-80': 'Verheiratet, ein Einkommen',
      'married-dual-income-2kids-80': 'Verheiratet, zwei Einkommen, 2 Kinder',
      'married-single-income-2kids-80': 'Verheiratet, ein Einkommen, 2 Kinder',
      'lone-parent-1kid-60': 'Alleinerziehend, 1 Kind',
    },
    assumptions: (fx, age, date) =>
      `Annahmen: neuer Grenzgänger mit Wohnsitz in einer Gemeinde innerhalb von 20 km, ${age} Jahre, 12 Monatslöhne, keine Krankenkassenprämie und keine Ausgaben, minderjährige Kinder, IRPEF-Zuschlag 2 %, Kurs ${fx} CHF/EUR (fester Beispielkurs, ohne Marktdatum), Quellensteuer nach dem offiziellen Tessiner Tarif ${FISCAL_EXAMPLES_YEAR} (Codes R, S, T, U), Familienzulagen von CHF 2.580 pro Kind in der Tarifbasis, BVG auf dem koordinierten Lohn (gesetzliches Minimum: viele Kassen versichern mehr). Schätzungen ohne Rundung auf 5 Rappen und ohne Variante mit Kirchensteuer. Parameter aktualisiert am ${date}.`,
  },
  fr: {
    heading: 'Exemples : ce qu\'il reste d\'un salaire brut en CHF',
    caption: `Huit profils de nouveaux frontaliers à moins de 20 km, barème tessinois ${FISCAL_EXAMPLES_YEAR}`,
    headers: ['Profil', 'Brut CHF', 'Barème', 'Net annuel CHF', 'Net annuel EUR'],
    profiles: {
      'single-40': 'Célibataire, sans enfant',
      'single-60': 'Célibataire, sans enfant',
      'single-80': 'Célibataire, sans enfant',
      'single-100': 'Célibataire, sans enfant',
      'married-single-income-80': 'Marié, un seul revenu',
      'married-dual-income-2kids-80': 'Marié, deux revenus, 2 enfants',
      'married-single-income-2kids-80': 'Marié, un seul revenu, 2 enfants',
      'lone-parent-1kid-60': 'Parent seul, 1 enfant',
    },
    assumptions: (fx, age, date) =>
      `Hypothèses : nouveau frontalier résidant dans une commune à moins de 20 km, ${age} ans, 12 mensualités, aucune prime maladie ni dépense, enfants mineurs, additionnelle IRPEF de 2 %, taux ${fx} CHF/EUR (taux illustratif fixe, sans date de marché), impôt à la source selon le barème officiel du Tessin ${FISCAL_EXAMPLES_YEAR} (codes R, S, T, U), allocations familiales de CHF 2 580 par enfant dans la base du barème, LPP sur le salaire coordonné (minimum légal : beaucoup de caisses assurent davantage). Estimations sans arrondi à 5 centimes et sans la variante avec impôt ecclésiastique. Paramètres mis à jour le ${date}.`,
  },
};

const fmtInt = formatInteger;

function fmtFx(fx: number, locale: LandingLocale): string {
  const text = fx.toFixed(4);
  return locale === 'en' ? text : text.replace('.', ',');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Righe della tabella (dati del motore) per i test e per il renderer. */
export function fiscalExampleRows(): FiscalExampleRow[] {
  return buildFiscalExamples();
}

/**
 * Blocco HTML (heading, tabella, ipotesi, data dei parametri) per una lingua. Il
 * raggruppamento delle migliaia e' esplicito per non dipendere dai dati ICU del
 * runtime di build. `bare` omette il wrapper `<section>`: il blocco SEO di
 * /calcola-stipendio/ ricava i pannelli a scomparsa dai soli `<h2>` (collapsifySeoBlock).
 */
export function renderFiscalExamplesTable(locale: LandingLocale, options: { bare?: boolean } = {}): string {
  const copy = COPY[locale];
  const rows = fiscalExampleRows();
  const body = rows
    .map(
      (row) =>
        `<tr><th scope="row" style="text-align:left;font-weight:600;padding:8px 10px;border-bottom:1px solid var(--color-edge)">${escapeHtml(copy.profiles[row.id])}</th>` +
        `<td style="text-align:right;padding:8px 10px;border-bottom:1px solid var(--color-edge)">${fmtInt(row.grossCHF, locale)}</td>` +
        `<td style="text-align:center;padding:8px 10px;border-bottom:1px solid var(--color-edge)">${escapeHtml(row.tariff)}</td>` +
        `<td style="text-align:right;padding:8px 10px;border-bottom:1px solid var(--color-edge)">${fmtInt(row.netAnnualCHF, locale)}</td>` +
        `<td style="text-align:right;padding:8px 10px;border-bottom:1px solid var(--color-edge);font-weight:700">${fmtInt(row.netAnnualEUR, locale)}</td></tr>`,
    )
    .join('');
  const head = copy.headers
    .map((label, index) => `<th scope="col" style="text-align:${index === 0 ? 'left' : index === 2 ? 'center' : 'right'};padding:8px 10px;border-bottom:2px solid var(--color-edge)">${escapeHtml(label)}</th>`)
    .join('');
  const note = copy.assumptions(
    fmtFx(FISCAL_EXAMPLES_FX, locale),
    FISCAL_EXAMPLES_AGE,
    formatUpdatedDate(FISCAL_PARAMS_UPDATED_AT, locale),
  );
  // L'id resta quello delle pagine gia' pubblicate: l'app lo cerca nel loro `<main>`.
  const open = options.bare ? '' : '<section id="fiscal-examples-2026">';
  const close = options.bare ? '' : '</section>';
  return (
    open +
    `<h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">${escapeHtml(copy.heading)}</h2>` +
    `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:14px"><caption style="text-align:left;padding:0 0 8px;font-size:13px">${escapeHtml(copy.caption)}</caption>` +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
    `<p style="margin:10px 0 22px;font-size:13px;color:var(--color-subtle)">${escapeHtml(note)}</p>` +
    close
  );
}
