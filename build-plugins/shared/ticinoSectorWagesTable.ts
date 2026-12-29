/**
 * Official sector medians for the static page of the salary comparison.
 *
 * It replaces five hand-written «medians» without a source (IT 95.000 CHF
 * against 35.000 EUR and so on) that AI crawlers read as data. Values come from
 * the BFS earnings survey already used by the salary landings; Italy has no
 * comparable table by sector and region, so it is not in here.
 */
import { DIVISION_LABELS, LSE_WAGES, lseSourceUrl, sectorMedians, type LseLocale } from './lseWages';

const COPY: Record<LseLocale, { caption: (year: number) => string; sector: string; ticino: string; swiss: string; allSectors: string; note: string; source: string }> = {
  it: {
    caption: (year) => `Stipendi lordi mediani al mese per settore, ${year}`,
    sector: 'Settore', ticino: 'Ticino (CHF)', swiss: 'Svizzera (CHF)', allSectors: 'Tutti i settori',
    note: 'Posto a tempo pieno, tredicesima compresa per un dodicesimo. L’asterisco segna i valori che l’UST considera poco affidabili perché basati su pochi casi.',
    source: 'Fonte: Ufficio federale di statistica (UST), rilevazione della struttura dei salari',
  },
  en: {
    caption: (year) => `Median gross monthly pay by sector, ${year}`,
    sector: 'Sector', ticino: 'Ticino (CHF)', swiss: 'Switzerland (CHF)', allSectors: 'All sectors',
    note: 'Full-time job, one twelfth of the 13th salary included. An asterisk marks figures the FSO considers less reliable because they rest on few cases.',
    source: 'Source: Federal Statistical Office (FSO), Swiss earnings structure survey',
  },
  de: {
    caption: (year) => `Bruttomedianlöhne pro Monat nach Branche, ${year}`,
    sector: 'Branche', ticino: 'Tessin (CHF)', swiss: 'Schweiz (CHF)', allSectors: 'Alle Branchen',
    note: 'Vollzeitstelle, ein Zwölftel des 13. Monatslohns inbegriffen. Ein Sternchen steht bei Werten, die das BFS wegen weniger Fälle als wenig verlässlich bezeichnet.',
    source: 'Quelle: Bundesamt für Statistik (BFS), Lohnstrukturerhebung',
  },
  fr: {
    caption: (year) => `Salaires bruts médians par mois et par secteur, ${year}`,
    sector: 'Secteur', ticino: 'Tessin (CHF)', swiss: 'Suisse (CHF)', allSectors: 'Tous les secteurs',
    note: 'Poste à plein temps, un douzième du 13e salaire compris. L’astérisque signale les valeurs que l’OFS juge peu fiables car fondées sur peu de cas.',
    source: 'Source : Office fédéral de la statistique (OFS), enquête sur la structure des salaires',
  },
};

const NUMBER_LOCALE: Record<LseLocale, string> = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' };

export function ticinoSectorWagesTableHtml(locale: LseLocale): string {
  const copy = COPY[locale];
  const chf = (value: number) => value.toLocaleString(NUMBER_LOCALE[locale], { useGrouping: true });
  const national = LSE_WAGES.regions.switzerland;
  const cell = (value: { chf: number; limited: boolean } | undefined) => (value ? `${chf(value.chf)}${value.limited ? '*' : ''}` : '–');
  const row = (label: string, ticino: string, swiss: string) =>
    `<tr><td class="s-aVO1nD">${label}</td><td class="s-bgy2Ol">${ticino}</td><td class="s-bgy2Ol">${swiss}</td></tr>`;
  const rows = [
    row(copy.allSectors, chf(LSE_WAGES.regions.ticino.total), chf(national.total)),
    ...sectorMedians('ticino').map(([code, value]) => row(DIVISION_LABELS[code][locale], cell(value), cell(national.sectors[code]))),
  ].join('');
  return `<table class="s-VhqZBv"><caption>${copy.caption(LSE_WAGES.year)}</caption><thead><tr class="s-3WzZY3"><th class="s-NTotfT">${copy.sector}</th><th class="s-bgy2Ol">${copy.ticino}</th><th class="s-bgy2Ol">${copy.swiss}</th></tr></thead><tbody>${rows}</tbody></table><p class="s-tTvoK-">${copy.note} <a class="s-OsohZU" href="${lseSourceUrl(locale).sectors}" rel="noopener">${copy.source}</a>.</p>`;
}
