/**
 * Who publishes the CHF→EUR `currentRate` written in the SSG snapshot.
 *
 * `config/exchange_rate` is written by the app (`saveFirestoreRate` in
 * services/exchangeRateService.ts) with the rate the `getExchangeRate` function
 * reads from TwelveData. The history series comes from Frankfurter
 * (scripts/update-exchange-history.mjs), which combines several central banks:
 * it is not the ECB reference rate.
 */

/**
 * @param {{rate?: unknown, source?: unknown} | null | undefined} config
 *   the `config/exchange_rate` document, if it could be read
 * @param {number} seriesRate last point of the history series
 * @param {(rate: number) => boolean} isPlausibleRate
 * @returns {{currentRate: number, source: 'twelvedata' | 'frankfurter' | 'firestore'}}
 *   `firestore` = a stored rate with no recorded provider: the page names none.
 */
export function resolveSnapshotRate(config, seriesRate, isPlausibleRate) {
  const liveRate = Number(config?.rate);
  if (!isPlausibleRate(liveRate)) return { currentRate: seriesRate, source: 'frankfurter' };
  return { currentRate: liveRate, source: config.source === 'twelvedata' ? 'twelvedata' : 'firestore' };
}

/**
 * The provider a page may name next to the snapshot rate, from the snapshot `source`.
 * The app, the static exchange pages, the salary tiles and `llms.txt` all ask here.
 *
 * @param {string | undefined} source
 * @returns {'twelvedata' | 'frankfurter' | null} null: not recorded, name nobody.
 */
export function snapshotRateProvider(source) {
  return source === 'twelvedata' || source === 'frankfurter' ? source : null;
}
