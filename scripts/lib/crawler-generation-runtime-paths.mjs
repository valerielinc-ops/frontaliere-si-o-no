// Path del sito necessari ai workflow crawler eseguiti nel corpus: le chiusure
// degli import del finalizer, dell'entrypoint di admission eseguito dal gruppo,
// del client relay usato dai crawler e del lease helper invocato da
// git-commit-data.sh. Il generatore li dichiara e li hash-binda in ogni artifact
// di gruppo (scripts/generate-crawler-group-workflows.mjs) e il test confronta
// l'elenco con le chiusure reali lette da disco.
//
// Un import nuovo in uno di questi moduli cambia la chiusura senza che nessun
// import statico colleghi il test al modulo: per questo
// scripts/ci/run-related-tests.mjs seleziona quel test quando il diff tocca uno
// di questi path. La PR 11262 aveva aggiunto detail-failure-reuse-policy.mjs
// (importato da crawler-grace-policy.mjs) senza che il test girasse, e main e'
// rimasto rosso in latenza.
export const CRAWLER_GENERATION_RUNTIME_PATHS = Object.freeze([
  'functions/src/githubApiHeaders.js',
  'scripts/crawler-group-generation-finalizer.mjs',
  'scripts/lib/accumulator-byte-floor-guard.mjs',
  'scripts/lib/atomic-write-json.mjs',
  'scripts/lib/canonical-json-digest.mjs',
  'scripts/lib/cloud-run-credentials.mjs',
  'scripts/lib/bounded-response-body.mjs',
  'scripts/lib/crawler-generation-contract.mjs',
  'scripts/lib/crawler-generation-group-ids.mjs',
  'scripts/lib/crawler-generation-ledger.mjs',
  'scripts/lib/crawler-generation-receipt.mjs',
  'scripts/lib/crawler-generation-token.mjs',
  'scripts/lib/crawler-grace-policy.mjs',
  'scripts/lib/crawler-location-config.mjs',
  'scripts/lib/crawler-slice-integrity.mjs',
  'scripts/lib/detail-failure-reuse-policy.mjs',
  'scripts/lib/global-data-pipeline-lease.mjs',
  'scripts/lib/is-invoked-directly.mjs',
  'scripts/lib/job-identity.mjs',
  'scripts/lib/job-match-key.mjs',
  'scripts/lib/job-url-key.mjs',
  'scripts/lib/locale-map-diff.mjs',
  'scripts/lib/prospector/country-inventory.mjs',
  'scripts/lib/slug-history-journal.mjs',
  'scripts/lib/slug-preservation-guard.mjs',
  'scripts/lib/source-relay-admission.mjs',
  'scripts/lib/source-relay-fetch.mjs',
  'scripts/lib/stable-stringify.mjs',
  'scripts/lib/target-swiss-locations.mjs',
  'scripts/lib/transient-fetch.mjs',
]);

// Chiusura import del runtime observer copiato nel corpus. Il generatore usa
// questa lista per le tre sparse checkout immutabili; il test
// tests/crawler-generation-observer-workflow.test.ts la confronta con gli
// import reali, quindi un nuovo import non puo' restare fuori dal checkout.
export const CRAWLER_GENERATION_OBSERVER_RUNTIME_PATHS = Object.freeze([
  'data/canton-municipalities.json',
  'data/swiss-locality-postal-codes.json',
  'functions/src/githubApiHeaders.js',
  'scripts/crawler-generation-observer.mjs',
  'scripts/lib/accumulator-byte-floor-guard.mjs',
  'scripts/lib/atomic-write-json.mjs',
  'scripts/lib/canonical-json-digest.mjs',
  'scripts/lib/crawler-generation-contract.mjs',
  'scripts/lib/crawler-generation-group-ids.mjs',
  'scripts/lib/crawler-generation-ledger.mjs',
  'scripts/lib/crawler-generation-observer-report.mjs',
  'scripts/lib/crawler-generation-receipt.mjs',
  'scripts/lib/crawler-generation-token.mjs',
  'scripts/lib/crawler-grace-policy.mjs',
  'scripts/lib/crawler-location-config.mjs',
  'scripts/lib/crawler-slice-integrity.mjs',
  'scripts/lib/detail-failure-reuse-policy.mjs',
  'scripts/lib/github-actions-read-client.mjs',
  'scripts/lib/job-identity.mjs',
  'scripts/lib/job-match-key.mjs',
  'scripts/lib/job-url-key.mjs',
  'scripts/lib/locale-map-diff.mjs',
  'scripts/lib/prospector/country-inventory.mjs',
  'scripts/lib/slug-history-journal.mjs',
  'scripts/lib/slug-preservation-guard.mjs',
  'scripts/lib/stable-stringify.mjs',
  'scripts/lib/target-swiss-locations.mjs',
]);
