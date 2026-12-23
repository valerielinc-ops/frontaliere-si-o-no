/**
 * Scadenze italiane del 2026 e del 2027, usate dalla guida alla dichiarazione e dal calendario
 * fiscale. L'anno è quello in cui si paga o si dichiara (nel 2027: redditi 2026).
 *
 * Fonti 2026: istruzioni 730/2026 e istruzioni Redditi Persone fisiche 2026 (Agenzia delle Entrate).
 *  CU e 730 integrativo del 2026 seguono le stesse norme del 2027: 16 marzo; il 25 ottobre 2026 è domenica, quindi il 26.
 * Fonti 2027: i termini annuali di legge, letti su Normattiva nel testo in vigore dal 1.1.2027.
 *  - CU: D.P.R. 322/1998 art. 4 c. 6-quater (16 marzo).
 *  - Precompilata: D.Lgs. 141/2026 art. 66 (30 aprile).
 *  - IMU: L. 160/2019 art. 1 c. 762 (16 giugno e 16 dicembre).
 *  - Saldo e acconti: D.P.R. 435/2001 art. 17 (30 giugno, trentesimo giorno dopo con lo 0,40%, novembre).
 *  - 730 e 730 integrativo: D.M. 164/1999 art. 13 e 14 (30 settembre, 25 ottobre).
 *  - Redditi Persone fisiche: D.P.R. 322/1998 art. 2 (31 ottobre).
 *  - Sabato e festivi: D.L. 70/2011 art. 7 c. 1 lett. h (primo giorno lavorativo successivo).
 * Le istruzioni 2027 e le proroghe possono spostarle: il calendario lo dice al lettore.
 * Un anno nuovo si aggiunge qui dopo avere riletto le norme; il test ricalcola ogni data.
 */
export const ITALIAN_TAX_DEADLINES = {
 2026: {
  cu: '2026-03-16',
  precompilata: '2026-04-30',
  accontoImu: '2026-06-16',
  saldo: '2026-06-30',
  saldoConMaggiorazione: '2026-07-30',
  modello730: '2026-09-30',
  integrativo730: '2026-10-26',
  redditiPF: '2026-11-02',
  secondoAcconto: '2026-11-30',
  saldoImu: '2026-12-16',
 },
 2027: {
  cu: '2027-03-16',
  precompilata: '2027-04-30',
  accontoImu: '2027-06-16',
  saldo: '2027-06-30',
  saldoConMaggiorazione: '2027-07-30',
  modello730: '2027-09-30',
  integrativo730: '2027-10-25',
  redditiPF: '2027-11-02',
  secondoAcconto: '2027-11-30',
  saldoImu: '2027-12-16',
 },
} as const;

export type TaxCalendarYear = keyof typeof ITALIAN_TAX_DEADLINES;

export const TAX_CALENDAR_YEARS: readonly TaxCalendarYear[] = [2026, 2027];

const MONTH_DAY = /^(\d{2})-(\d{2})$/;

/** Data del calendario di chi legge, non quella UTC: dopo mezzanotte in Italia sarebbe ancora ieri. */
export function localIsoDate(now: Date): string {
 return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Prossima occorrenza di una scadenza annuale «MM-GG», oggi compreso, in formato AAAA-MM-GG. */
export function nextYearlyDeadline(monthDay: string, now: Date = new Date()): string {
 if (!MONTH_DAY.test(monthDay)) throw new Error(`Data annuale non valida: ${monthDay}`);
 const thisYear = `${now.getFullYear()}-${monthDay}`;
 return thisYear >= localIsoDate(now) ? thisYear : `${now.getFullYear() + 1}-${monthDay}`;
}

/** Vera dal giorno dopo la scadenza: il giorno stesso è ancora utile. */
export function isDeadlinePast(isoDate: string, now: Date = new Date()): boolean {
 return isoDate < localIsoDate(now);
}

/** Anno della dichiarazione da mostrare: passa al successivo dopo il secondo acconto di novembre. */
export function currentDeclarationYear(now: Date = new Date()): TaxCalendarYear {
 return TAX_CALENDAR_YEARS.find(year => !isDeadlinePast(ITALIAN_TAX_DEADLINES[year].secondoAcconto, now))
  ?? TAX_CALENDAR_YEARS[TAX_CALENDAR_YEARS.length - 1];
}

/** «2 novembre 2026», «2. November 2026»: data scritta per intero nella lingua della pagina. */
export function formatDeadline(isoDate: string, locale: string): string {
 return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(`${locale}-CH`, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
