/**
 * pdfReport.ts — Calculator paywall PDF report generator (E2)
 *
 * Generates a client-side PDF that summarises a user's Italy-vs-Switzerland
 * simulation. Uses jsPDF (already in the stack, lazy-imported to keep the
 * critical-path bundle lean) to produce:
 *   - Header with brand + site URL + generation date
 *   - Key metric table (netto IT, netto CH, differenza annua, carico fiscale %,
 *     contributi sociali)
 *   - Footer disclaimer
 *
 * Returns a Blob so callers can either email it (via the Cloud Function
 * `sendCalculatorReport`) or trigger a direct download.
 */

import type { SimulationResult, SimulationInputs } from '../types';

export interface CalculatorSimulationSnapshot {
  result: SimulationResult;
  inputs: SimulationInputs;
  locale?: string;
  generatedAt?: Date;
}

const BRAND_URL = 'https://frontaliereticino.ch';
const BRAND_NAME = 'Frontaliere Ticino';
const DISCLAIMER =
  'Report generato automaticamente a scopo informativo. I valori sono stime basate sui dati forniti e non costituiscono consulenza fiscale.';

const safeNumber = (value: number | undefined | null, fallback = 0): number => {
  if (value === null || value === undefined) return fallback;
  if (!Number.isFinite(value)) return fallback;
  return value;
};

const formatCHF = (value: number): string =>
  `CHF ${Math.round(Math.abs(safeNumber(value))).toLocaleString('it-IT')}`;

const formatEUR = (value: number): string =>
  `€ ${Math.round(Math.abs(safeNumber(value))).toLocaleString('it-IT')}`;

const formatPercent = (value: number): string => `${safeNumber(value).toFixed(1)}%`;

/**
 * Compute effective tax burden as a share of gross income.
 * Returns 0 when gross income is missing/zero (defensive default).
 */
function computeTaxBurdenPct(gross: number, taxes: number, social: number): number {
  const g = safeNumber(gross);
  if (g <= 0) return 0;
  const denominator = Math.abs(g);
  const burden = (Math.abs(safeNumber(taxes)) + Math.abs(safeNumber(social))) / denominator;
  return burden * 100;
}

export interface CalculatorPdfMetrics {
  netIT_EUR: number;
  netCH_CHF: number;
  diffAnnuaCHF: number;
  taxBurdenITPct: number;
  taxBurdenCHPct: number;
  socialIT_EUR: number;
  socialCH_CHF: number;
}

export function computeCalculatorPdfMetrics(snapshot: CalculatorSimulationSnapshot): CalculatorPdfMetrics {
  const { result } = snapshot;
  const ch = result?.chResident;
  const it = result?.itResident;
  const exchangeRate = safeNumber(result?.exchangeRate, 1);

  const netCH_CHF = safeNumber(ch?.netIncomeAnnual);
  // itResident amounts are stored in CHF (see TaxBreakdownItem usage in ResultsView).
  // The UI converts to EUR via exchangeRate for display.
  const netIT_EUR = Math.round(safeNumber(it?.netIncomeAnnual) * exchangeRate);
  const socialCH_CHF = Math.abs(safeNumber(ch?.socialContributions));
  const socialIT_EUR = Math.round(Math.abs(safeNumber(it?.socialContributions)) * exchangeRate);
  const diffAnnuaCHF = safeNumber(result?.savingsCHF);

  const taxBurdenCHPct = computeTaxBurdenPct(
    safeNumber(ch?.grossIncome),
    safeNumber(ch?.taxes),
    safeNumber(ch?.socialContributions),
  );
  const taxBurdenITPct = computeTaxBurdenPct(
    safeNumber(it?.grossIncome),
    safeNumber(it?.taxes),
    safeNumber(it?.socialContributions),
  );

  return {
    netIT_EUR,
    netCH_CHF,
    diffAnnuaCHF,
    taxBurdenITPct,
    taxBurdenCHPct,
    socialIT_EUR,
    socialCH_CHF,
  };
}

/**
 * Generate a Blob containing the calculator PDF report.
 * Uses jsPDF (lazy-imported). The email parameter is embedded in the footer
 * so the recipient knows which address it was sent to.
 */
export async function generateCalculatorPdfReport(
  snapshot: CalculatorSimulationSnapshot,
  email: string,
): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTableMod = await import('jspdf-autotable');
  const autoTable = autoTableMod.default;

  const doc = new jsPDF();
  const metrics = computeCalculatorPdfMetrics(snapshot);
  const generatedAt = snapshot.generatedAt ?? new Date();

  // Header band
  doc.setFillColor(30, 41, 59);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text(BRAND_NAME, 14, 14);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(203, 213, 225);
  doc.text(BRAND_URL, 14, 21);
  doc.text(`Generato: ${generatedAt.toLocaleDateString('it-IT')}`, 14, 27);

  // Title
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('Il tuo confronto Italia-Svizzera', 14, 46);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text(`Inviato a: ${email}`, 14, 52);

  // Metric table
  const body = [
    ['Netto annuo (residente Italia)', formatEUR(metrics.netIT_EUR)],
    ['Netto annuo (residente Svizzera)', formatCHF(metrics.netCH_CHF)],
    ['Differenza annua', formatCHF(metrics.diffAnnuaCHF)],
    ['Carico fiscale Italia', formatPercent(metrics.taxBurdenITPct)],
    ['Carico fiscale Svizzera', formatPercent(metrics.taxBurdenCHPct)],
    ['Contributi sociali Italia', formatEUR(metrics.socialIT_EUR)],
    ['Contributi sociali Svizzera', formatCHF(metrics.socialCH_CHF)],
  ];

  autoTable(doc, {
    startY: 60,
    head: [['Indicatore', 'Valore']],
    body,
    theme: 'grid',
    headStyles: {
      fillColor: [37, 99, 235],
      fontSize: 11,
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 110, fontStyle: 'bold', textColor: [30, 41, 59] },
      1: { halign: 'right', textColor: [30, 64, 175] },
    },
    styles: {
      fontSize: 10,
      cellPadding: 5,
    },
  });

  // Footer disclaimer
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(DISCLAIMER, 14, 280, { maxWidth: 180 });

  return doc.output('blob');
}

// ─── Shared helpers ────────────────────────────────────────────────────────

/**
 * Convert a PDF Blob to the raw base64 string expected by the
 * sendCalculatorReport Cloud Function (strips the data-URL prefix).
 */
export function pdfBlobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('invalid_reader_result'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('file_reader_error'));
    reader.readAsDataURL(blob);
  });
}

// ─── LAMal vs SSN breakeven report (health comparator mini-tool) ───────────

export interface LamalSsnSnapshot {
  incomeCHF: number;
  age: number;
  franchiseCHF: number;
  /** Cheapest real LAMal premium (standard model) for the recorded country of residence and premium year. */
  lamalMonthlyCHF: number;
  lamalAnnualCHF: number;
  cheapestInsurer: string;
  premiumYear?: number;
  residenceCountry?: string;
  premiumSourceUrl?: string;
  /** Annual frontier-worker SSN contribution range, after EUR limits (DM 14 November 2025; fixed amount from 2027). */
  ssnMinCHF: number;
  ssnMaxCHF: number;
  /** Regional SSN rate (%) at which LAMal and SSN cost the same. */
  breakevenPct: number | null;
  /** Dal 2027: importo mensile regionale (EUR) a cui i due costi si equivalgono. */
  breakevenMonthlyEUR?: number | null;
  /** Vero dal 2027, quando il contributo e' un importo fisso e non una quota del salario. */
  fixedSsn?: boolean;
  verdict: 'lamal' | 'ssn' | 'depends';
  generatedAt?: Date;
}

const lamalSsnDisclaimer = (fixedSsn: boolean) =>
  `Report generato automaticamente a scopo informativo. Stime basate sui premi UFSP/BAG (modello standard, senza infortuni) e sul contributo SSN, dovuto dai soli vecchi frontalieri (i nuovi non lo pagano), ${fixedSsn ? 'dal 2027 importo fisso di 30-150 EUR/mese deciso dalla Regione, su 12 mesi e senza la quota per i familiari a carico (legge di bilancio 2027)' : '3-6% del netto con limiti di 30-200 EUR/mese, su 12 mesi (DM 14 novembre 2025)'}. Non e iscrizione volontaria SSN: verificare requisiti e attuazione regionale. Non costituisce consulenza. Opzione SSN: domanda formale al Cantone entro tre mesi per gli aventi diritto. Un nuovo esercizio, ad esempio dopo nascita di un figlio per chi aveva LAMal, va verificato con Cantone e ASL.`;

/**
 * Generate a Blob containing the LAMal-vs-SSN breakeven PDF report.
 * Same visual language as the calculator report; jsPDF lazy-imported.
 */
export async function generateLamalSsnPdfReport(
  snapshot: LamalSsnSnapshot,
  email: string,
): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTableMod = await import('jspdf-autotable');
  const autoTable = autoTableMod.default;

  const doc = new jsPDF();
  const generatedAt = snapshot.generatedAt ?? new Date();

  // Header band
  doc.setFillColor(30, 41, 59);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text(BRAND_NAME, 14, 14);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(203, 213, 225);
  doc.text(BRAND_URL, 14, 21);
  doc.text(`Generato: ${generatedAt.toLocaleDateString('it-IT')}`, 14, 27);

  // Title
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('Il tuo confronto LAMal vs SSN', 14, 46);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text(`Inviato a: ${email}`, 14, 52);
  if (snapshot.premiumSourceUrl) {
    doc.textWithLink('Fonte premi: UFSP / Priminfo UE/AELS/UK', 14, 58, { url: snapshot.premiumSourceUrl });
  }

  const fixedSsn = snapshot.fixedSsn ?? false;
  const breakeven = fixedSsn
    ? snapshot.breakevenMonthlyEUR == null ? null : `${Math.round(snapshot.breakevenMonthlyEUR)} EUR/mese`
    : snapshot.breakevenPct === null ? null : formatPercent(snapshot.breakevenPct);
  const breakevenLabel = breakeven ?? 'Nessun cambio di convenienza nel range previsto';
  const verdictLabel =
    snapshot.verdict === 'lamal'
      ? 'LAMal: costo non superiore al SSN stimato'
      : snapshot.verdict === 'ssn'
        ? 'SSN: costo non superiore alla LAMal stimata'
        : `Dipende ${fixedSsn ? "dall'importo regionale" : "dall'aliquota regionale"} (break-even: ${breakevenLabel})`;

  const body = [
    ...(snapshot.residenceCountry ? [['Paese di residenza', snapshot.residenceCountry]] : []),
    ...(snapshot.premiumYear ? [['Anno premi UFSP', String(snapshot.premiumYear)]] : []),
    ['Reddito annuo netto', formatCHF(snapshot.incomeCHF)],
    ['Età', String(Math.round(snapshot.age))],
    ['Franchigia LAMal', formatCHF(snapshot.franchiseCHF)],
    [`Premio LAMal più economico (${snapshot.cheapestInsurer})`, `${formatCHF(snapshot.lamalMonthlyCHF)}/mese`],
    ['Costo LAMal annuo stimato', formatCHF(snapshot.lamalAnnualCHF)],
    [fixedSsn ? 'Contributo SSN minimo (30 EUR/mese)' : 'Contributo SSN minimo dopo limiti', formatCHF(snapshot.ssnMinCHF)],
    [fixedSsn ? 'Contributo SSN massimo (150 EUR/mese)' : 'Contributo SSN massimo dopo limiti', formatCHF(snapshot.ssnMaxCHF)],
    [fixedSsn ? 'Importo di break-even' : 'Aliquota di break-even', breakevenLabel],
    ['Verdetto', verdictLabel],
  ];

  autoTable(doc, {
    startY: 60,
    head: [['Indicatore', 'Valore']],
    body,
    theme: 'grid',
    headStyles: {
      fillColor: [37, 99, 235],
      fontSize: 11,
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 110, fontStyle: 'bold', textColor: [30, 41, 59] },
      1: { halign: 'right', textColor: [30, 64, 175] },
    },
    styles: {
      fontSize: 10,
      cellPadding: 5,
    },
  });

  // Footer disclaimer
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(lamalSsnDisclaimer(fixedSsn), 14, 276, { maxWidth: 180 });

  return doc.output('blob');
}
