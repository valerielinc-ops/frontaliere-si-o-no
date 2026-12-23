/**
 * Voci del calendario fiscale e delle festività ticinesi, per gli anni verificati in
 * `italianTaxDeadlines.ts`. Le festività vengono dal catalogo ticinese, unica fonte del sito.
 */
import { HOLIDAY_CATALOGUE, easterSunday } from '../build-plugins/shared/ticinoHolidaysCatalog.mjs';
import { ITALIAN_TAX_DEADLINES, TAX_CALENDAR_YEARS, type TaxCalendarYear } from './italianTaxDeadlines';

export interface TaxDeadline {
 id: string;
 date: string; // YYYY-MM-DD
 title: string;
 description: string;
 category: 'irpef' | 'svizzera' | 'contributi' | 'dichiarazione' | 'altro' | 'festivo' | 'facoltativo';
 who: ('vecchio' | 'nuovo' | 'tutti')[];
 documents?: string[];
 penalty?: string;
 notes?: string;
}

type Translate = (key: string, params: Record<string, string | number>) => string;

/** Id del calendario → id del catalogo ticinese. */
const PUBLIC_HOLIDAYS = {
 h1: 'capodanno', h2: 'epifania', h3: 'san-giuseppe', h6: 'lunedi-angelo', h4: 'festa-lavoro',
 h7: 'ascensione', h8: 'lunedi-pentecoste', h9: 'corpus-domini', h10: 'pietro-paolo', h11: 'festa-nazionale',
 h12: 'assunzione', h13: 'ognissanti', h14: 'immacolata', h15: 'natale', h16: 'santo-stefano',
} as const;

function daysFromEaster(year: number, days: number): string {
 const date = easterSunday(year);
 date.setUTCDate(date.getUTCDate() + days);
 return date.toISOString().slice(0, 10);
}

/**
 * Scadenze di un anno. Italia: `ITALIAN_TAX_DEADLINES` e assegno unico (INPS, 30 giugno di ogni
 * anno). Svizzera: ricalcolo dell'imposta alla fonte entro il 31 marzo dell'anno dopo (Direttiva
 * ticinese UIF), disdetta della cassa malati ricevuta entro il 30 novembre (UFSP, LAMal art. 7),
 * versamenti 3a e riscatti entro il 31 dicembre.
 */
function deadlinesOf(year: TaxCalendarYear, t: Translate): TaxDeadline[] {
 const italian = ITALIAN_TAX_DEADLINES[year];
 const text = (key: string) => t(`calendar.${key}`, { year, prev: year - 1, next: year + 1 });
 // Gli id del 2026 restano quelli già salvati nella checklist dei lettori.
 const entry = (
  id: string,
  date: string,
  category: TaxDeadline['category'],
  extra: Pick<TaxDeadline, 'documents' | 'notes'> = {},
 ): TaxDeadline => ({
  id: year === 2026 ? id : `${id}-${year}`,
  date,
  title: text(`${id}.title`),
  description: text(`${id}.description`),
  category,
  who: ['tutti'],
  ...extra,
 });
 const optional = (id: string, date: string) => entry(id, date, 'facoltativo', { notes: text('hf.notes') });

 return [
  entry('d2', italian.cu, 'dichiarazione'),
  entry('d4', `${year}-03-31`, 'svizzera', { documents: ['Lohnausweis', text('d4.doc2')] }),
  entry('d5', italian.precompilata, 'dichiarazione', { documents: [text('d5.doc1')] }),
  entry('d17', italian.accontoImu, 'altro'),
  entry('d7', italian.saldo, 'irpef', { notes: text('d7.notes') }),
  entry('d15', `${year}-06-30`, 'altro', { notes: text('d15.notes') }),
  entry('d9', italian.saldoConMaggiorazione, 'irpef'),
  entry('d8', italian.modello730, 'dichiarazione', { documents: [text('d8.doc1'), text('d8.doc2')] }),
  entry('d11', italian.integrativo730, 'dichiarazione', { documents: [text('d11.doc1'), text('d11.doc2')] }),
  entry('d10', italian.redditiPF, 'dichiarazione', { documents: [text('d10.doc1')] }),
  entry('d12', italian.secondoAcconto, 'irpef'),
  entry('d14', `${year}-11-30`, 'svizzera', { notes: text('d14.notes') }),
  entry('d13', italian.saldoImu, 'altro'),
  entry('d16', `${year}-12-31`, 'svizzera'),

  ...Object.entries(PUBLIC_HOLIDAYS).map(([id, catalogueId]) => {
   const holiday = HOLIDAY_CATALOGUE.find(item => item.id === catalogueId);
   if (!holiday) throw new Error(`Festività assente dal catalogo ticinese: ${catalogueId}`);
   return entry(id, holiday.date(year), 'festivo');
  }),

  optional('hf1', `${year}-01-02`),
  optional('hf2', daysFromEaster(year, -48)),
  optional('hf3', daysFromEaster(year, -47)),
  optional('hf5', daysFromEaster(year, -2)),
  optional('hf4', daysFromEaster(year, -1)),
  optional('hf6', `${year}-12-31`),
 ];
}

export function getTaxCalendarDeadlines(t: Translate): TaxDeadline[] {
 return TAX_CALENDAR_YEARS.flatMap(year => deadlinesOf(year, t));
}

/** Prima le date ancora utili, in ordine; poi quelle passate, dalla più recente. */
export function splitByPast<T extends { date: string }>(items: readonly T[], today: string): { upcoming: T[]; past: T[] } {
 return {
  upcoming: items.filter(item => item.date >= today).sort((a, b) => a.date.localeCompare(b.date)),
  past: items.filter(item => item.date < today).sort((a, b) => b.date.localeCompare(a.date)),
 };
}
