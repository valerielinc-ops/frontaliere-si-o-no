/**
 * Chi puo' firmare un manifest/ledger di generazione crawler.
 *
 * Fino al 2026-12 il chiamante era sempre un repository GitHub (`owner/repo`,
 * il workflow di gruppo nel corpus). Dal recupero del corpus i gruppi girano
 * anche come task del Cloud Run Job `crawler-wave`: il chiamante e'
 * `cloud-run:frontaliere-ticino/crawler-wave`, con
 *   - `callerRunId`   = id numerico dell'ondata (secondi epoch di
 *                       `crawler_waves/<execution>.createdAt`),
 *   - `generationToken` = `<callerRunId>-<tentativo>`, la STESSA grammatica
 *                       `<run_id>-<attempt>` di sempre e lo STESSO token per i
 *                       25 gruppi dell'ondata: il delivery gate raggruppa il
 *                       ledger per token e vuole tutti i gruppi sotto uno.
 * Il barrier GitHub (`evaluateCrawlerGenerationBarrier`) continua a pretendere
 * `CALLER_REPOSITORY`: i manifest cloud-run non entrano nell'osservatore GitHub,
 * entrano nel ledger e quindi nel delivery gate.
 */
export const CLOUD_RUN_CALLER_REPOSITORY = 'cloud-run:frontaliere-ticino/crawler-wave';
const GITHUB_REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isCrawlerCallerRepository(value) {
  return typeof value === 'string'
    && (GITHUB_REPOSITORY_RE.test(value) || value === CLOUD_RUN_CALLER_REPOSITORY);
}

export function isCloudRunCaller(value) {
  return value === CLOUD_RUN_CALLER_REPOSITORY;
}
