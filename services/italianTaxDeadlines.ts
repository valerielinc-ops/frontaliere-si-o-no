/**
 * Scadenze italiane del 2026 (redditi 2025), usate dalla guida alla dichiarazione e dal
 * calendario fiscale.
 *
 * Fonti: istruzioni 730/2026 e istruzioni Redditi Persone fisiche 2026 (Agenzia delle Entrate).
 * Il 31 ottobre 2026 è sabato: il termine del modello Redditi passa al 2 novembre.
 */
export const ITALIAN_TAX_DEADLINES_2026 = {
 cu: '2026-03-16',
 precompilata: '2026-04-30',
 saldo: '2026-06-30',
 saldoConMaggiorazione: '2026-07-30',
 modello730: '2026-09-30',
 integrativo730: '2026-10-26',
 redditiPF: '2026-11-02',
 secondoAcconto: '2026-11-30',
} as const;

const MONTH_DAY = /^(\d{2})-(\d{2})$/;

/** Prossima occorrenza di una scadenza annuale «MM-GG», oggi compreso, in formato AAAA-MM-GG. */
export function nextYearlyDeadline(monthDay: string, now: Date = new Date()): string {
 if (!MONTH_DAY.test(monthDay)) throw new Error(`Data annuale non valida: ${monthDay}`);
 const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
 const thisYear = `${now.getFullYear()}-${monthDay}`;
 return thisYear >= today ? thisYear : `${now.getFullYear() + 1}-${monthDay}`;
}

/** Vera dal giorno dopo la scadenza: il giorno stesso è ancora utile. */
export function isDeadlinePast(isoDate: string, now: Date = new Date()): boolean {
 const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
 return isoDate < today;
}

/** «2 novembre 2026», «2. November 2026»: data scritta per intero nella lingua della pagina. */
export function formatDeadline(isoDate: string, locale: string): string {
 return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(`${locale}-CH`, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
