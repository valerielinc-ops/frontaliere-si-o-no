# crawler-runner: i crawler degli annunci su Cloud Run Jobs (europe-west6)

Sostituisce l'esecuzione dei 25 workflow `crawler-group-NN` nelle Actions
dell'account sospeso. Il codice dei crawler resta qui, nel sito; l'immagine
contiene solo le dipendenze (`npm ci` completo) e Chromium.

## Come gira
Job `crawler-wave`: 25 task, un gruppo per task (`GROUP = CLOUD_RUN_TASK_INDEX + 1`).
1. `wave-state.mjs` fissa uno SHA del sito per tutta l'ondata (`crawler_waves/<execution>`
   in Firestore, creato con precondizione `exists:false` dal primo task; `SITE_CODE_COMMIT`
   vince su `origin/main`).
2. Clone sparse (`sparse-paths.txt`, la ricetta di produzione, generata da
   `crawler-group-launcher.mjs sparse-paths` e verificata da un test).
3. Remote Config con il token del metadata server (`REMOTE_CONFIG_ACCESS_TOKEN`).
4. `crawler-wave-plan.mjs`: membri dovuti per fascia (top 100 ogni giorno, 101-300 ogni
   2, resto ogni 4; almeno uno per gruppo; il gruppo di quarantena esegue tutto).
5. `crawler-group-launcher.mjs run`: esegue i passi del workflow generato (stessi `run:`,
   stessi `env:`), relay spento, e in modo `commit` filtra le slice "solo timestamp"
   (`crawler-wave-diff.mjs`, battito 24 h / 72 h / 5 giorni), poi
   `git-commit-data.sh --group-batch`, finalizzatore e ledger.

## Modi
- `WAVE_MODE=shadow` (default): niente PAT, niente lease, niente push. Le uscite vanno in
  `gs://frontaliere-ticino-crawler/shadow/<execution>/<NN>/` (`data.tgz`, `state.tgz`, `result.json`).
- `WAVE_MODE=commit`: PAT del sito da Remote Config, lease `ci_leases/crawler-group-live-NN`
  (TTL 6 h), un commit di gruppo con le guardie di sempre.

## Chiamante e token
`cloud-run:frontaliere-ticino/crawler-wave`; `callerRunId` = secondi epoch della creazione
dell'ondata; token `<callerRunId>-1`, uguale per i 25 gruppi (il delivery gate raggruppa
il ledger per token).

## Costruire l'immagine
`infra/crawler-runner/build.sh` (Cloud Build; contesto = solo questa cartella + i file di dipendenza).
