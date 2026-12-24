# crawler-runner: i crawler degli annunci su Cloud Run Jobs (europe-west6)

Sostituisce l'esecuzione dei 25 workflow `crawler-group-NN` nelle Actions
dell'account sospeso. Il codice dei crawler resta qui, nel sito; l'immagine
contiene solo le dipendenze (`npm ci` completo) e Chromium.

## Come gira
Job `crawler-wave`: 25 task, un gruppo per task (`GROUP = CLOUD_RUN_TASK_INDEX + 1`).
1. `wave-state.mjs` fissa uno SHA del sito per tutta l'ondata (`crawler_waves/<execution>`
   in Firestore, creato con precondizione `exists:false` dal primo task; `SITE_CODE_COMMIT`
   vince su `origin/main`).
2. Clone sparse **solo dei file che servono al gruppo** (niente `/*` con esclusioni): clone parziale
   senza blob, albero dello SHA (`git ls-tree`, solo metadati), poi `scripts/ci/crawler-runner-closure.mjs`
   calcola a giri la chiusura di import del gruppo (radici fisse + `scripts/...` citati nel suo
   workflow), i dati condivisi letti dai crawler e i file dati dei soli membri (slice attiva,
   archivio scaduto e shard, summary, spec prospector). Ogni giro scarica i file scoperti
   (`git sparse-checkout set` con path esatti) finche' `pending` e' vuoto. Il log `MISURE-CHECKOUT`
   riporta durata del clone, oggetti git (byte scaricati), albero di lavoro e picco di memoria prima
   dei crawler.
   **Prova che non manca niente:** `fs-trace.mjs` (`NODE_OPTIONS --import`) registra gli ENOENT e gli
   `existsSync` falsi sotto `data/`, `scripts/`, `functions/`, `build-plugins/`, `packages/`...;
   a fine task `runner-gaps.mjs` li confronta con l'albero dello SHA: ogni path che esiste nel
   repository e manca dal checkout e' una lacuna e in shadow il task esce 6 con l'elenco
   (`RUNNER_GAP <file|dir> <path>` e `gaps-<NN>.json` nel bucket). In modo commit lo stesso controllo
   gira PRIMA della consegna (`crawler-group-launcher.mjs run --gap-check`, dopo i crawler e prima del
   filtro dei timestamp e di `git-commit-data.sh --group-batch`): con una lacuna niente commit, niente
   finalizzatore, niente ledger, exit 6. Una lacuna si aggiunge a
   `SHARED_DATA_PATHS` / `FIXED_CODE_ROOTS`, non si ignora. Gli elenchi di cartella parziali
   (`RUNNER_PARTIAL_LISTING`) sono informativi.
3. Remote Config con il token del metadata server (`REMOTE_CONFIG_ACCESS_TOKEN`).
4. `crawler-wave-plan.mjs`: membri dovuti (fascia 1 dovuta da 24 h / numero di avvii VM meno 8 h di slack;
   fasce 2 e 4 solo per override; almeno uno per gruppo; il gruppo di quarantena esegue tutto).
5. `crawler-group-launcher.mjs run`: esegue i passi del workflow generato (stessi `run:`,
   stessi `env:`), relay spento, e in modo `commit` filtra le slice "solo timestamp"
   (`crawler-wave-diff.mjs`, battito 24 h / 72 h / 5 giorni), poi
   `git-commit-data.sh --group-batch`, finalizzatore e ledger. Le consegne di un gruppo sono al massimo due:
   la prima quando ha finito il 90% dei membri (per eccesso; sotto i 10 membri coincide col gruppo), la
   seconda alla fine coi soli rimasti. Se la prima fallisce, la seconda porta tutto; finalizzatore e ledger
   restano uno per gruppo.

## Modi
- `WAVE_MODE=shadow` (default): niente PAT, niente lease, niente push. Le uscite vanno in
  `gs://frontaliere-ticino-crawler/shadow/<execution>/<NN>/` (`data.tgz`, `state.tgz`, `result.json`).
- `WAVE_MODE=commit`: PAT del sito da Remote Config, lease `ci_leases/crawler-group-live-NN`
  (TTL 6 h), uno o due commit di gruppo con le guardie di sempre.

## Chiamante e token
`cloud-run:frontaliere-ticino/crawler-wave`; `callerRunId` = secondi epoch della creazione dell'ondata seguiti
dal suffisso dell'esecuzione (5 caratteri base 36) scritto in decimale a 8 cifre: 18 cifre, codifica iniettiva
dell'esecuzione (altri nomi: `9` + secondi + byte a 3 cifre); token `<callerRunId>-1`, uguale per i 25 gruppi (il delivery gate raggruppa
il ledger per token).

## Costruire l'immagine
`infra/crawler-runner/build.sh` (Cloud Build; contesto = solo questa cartella + i file di dipendenza).

## Risorse e job (misurato)
- Progetto `frontaliere-ticino`, regione `europe-west6`; job `crawler-wave`, service account
  `crawler-runner` (senza chiavi JSON), immagine `crawler/crawler-runner:<12 hex di sha256 dei file che entrano nell'immagine>`: dipendenze, `Dockerfile` (base `node:22-bookworm-slim` fissata per digest) e i file copiati. Un tag non viene mai riscritto con un contenuto diverso; il job usa comunque il digest.
- `--tasks 25 --parallelism 8 --cpu 2 --max-retries 0 --task-timeout 21000s`.
- **Memoria: 8Gi, non 4Gi.** Il filesystem di un task Cloud Run Job e' in memoria: il clone sparse
  della ricetta di produzione porta circa 3,9 GB di `data/` (di cui `data/jobs` 2,0 GB e
  `data/all-known-job-slugs` 0,83 GB) e con 4Gi il `git checkout` e' stato ucciso (exit 137, esecuzione
  `crawler-wave-xllfs`); con 8Gi il picco cgroup misurato fino alla fine del gruppo 25 e' 6,38 GB
  (`crawler-wave-m6twg`). La ricetta ridotta (sopra) e il tetto di parallelismo
  (`CRAWLER_RUNNER_MAX_PARALLEL_CAP`, default 4, massimo 8 nel codice: e' il valore operativo per i
  gruppi che nel workflow chiedono 4 o piu', quindi il gruppo 24 passa da 8 a 4 e con la variabile a 8 i
  gruppi da 4 salgono a 8; i gruppi 15 e 16 restano a 3) servono a restare entro 8Gi. Alzarlo solo dove il
  picco di memoria misurato resta sotto l'85% del limite.
- Scheduler `crawler-wave-daily` (`0 21 * * *` UTC, `jobs:run` con OAuth del service account): nasce in pausa.

- Credenziali nei log: il `GITHUB_PAT` non entra mai in un argv ne' in un URL di git. `crawler-entry.sh` lo passa come `extraheader` da ambiente (`GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`, `crawler_git_auth_env`; `MAIN_PUSH_AUTH_CHANNEL=env` ordina a `scripts/lib/configure-main-push-auth.sh` di non riscrivere `origin`), e ogni file caricato nel bucket (e ogni log del container sulla VM) passa da `redact-secrets.mjs`. `CRAWLER_RUNNER_GIT_TRACE=1` (traccia delle prestazioni di git in `commit-logs/<ondata>/<gruppo>/git-perf.log`) ora e' sicuro, ma va riacceso solo per una diagnosi e rispento dopo.

- Heap di V8: `CRAWLER_RUNNER_NODE_MAX_OLD_SPACE_MB` (default 4096, tetto = 75% del limite di memoria del container: 6144 su 8 Gi, 12288 su 16 Gi; 6144 se il limite non e' leggibile) entra in `NODE_OPTIONS` come `--max-old-space-size`; senza, in un container da 8 Gi Node parte con ~2 GB e `coop` (gruppo 01) muore con «JavaScript heap out of memory». Il runner di GitHub (16 GB) ha 4 GB di default.

## Classificatore del modello (in ombra)
`scripts/lib/job-classifier.mjs` chiede al modello decisionale (`functions/src/lib/decisionModel.js`, uso `crawler`) solo
dove le regole dei crawler non decidono: categoria/livello generici o mancanti, lingua dubbia, titolo con indizio di
candidatura spontanea, pagina con indizio di chiusura, testo con indizio di residenza o permesso. Spento (`DECISION_USE_CRAWLER`
assente o `off`) non importa nulla e non tocca un file. Valori di Remote Config, tutti caricati da `scripts/load-rc-env.mjs`
sia su Actions sia qui: `DECISION_USE_CRAWLER` (`off|shadow|on`), `DECISION_CRAWLER_TASKS` (elenco di `spontaneous,closed,language,category,crossborder`,
vuoto di default), `DECISION_CRAWLER_MAX_CALLS` (200 per processo), `DECISION_API_ENABLED=1` e `DECISION_API_KEY`. Il codice del modello e
i suoi due file vicini arrivano nel task dalla chiusura degli import (`crawler-runner-closure.mjs` segue anche gli `import()` letterali).
Ogni compito senza suffisso eredita `DECISION_USE_CRAWLER`. I suffissi `:on` e `:shadow` sovrascrivono
la modalità del singolo compito quando l'interruttore generale è attivo. Con il generale a `off`
tutti i compiti sono spenti. Con il generale a `shadow`, ad esempio,
`language:on,category:on,crossborder,spontaneous,closed` attiva lingua e categoria (incluso il livello)
e lascia gli altri compiti in ombra. Se un compito è ripetuto vale l'ultima voce valida.
In `shadow` scrive su `decision_shadow` con l'account del job (credenziali ambientali) l'URL dell'annuncio, mai il testo; la cache per impronta
del testo sta nel file della cache AI, che il runner scrive solo in modo `commit`: in `shadow` un annuncio invariato viene richiesto di nuovo a ogni ondata.
Campione dei disaccordi da leggere a mano: `node scripts/crawler-classifier-samples.mjs` (50 per uso, sola lettura).

## Segnalazione dei guasti (issue GitHub)
Decisione del proprietario (15-12-2026): i sistemi di issue reporting dei vecchi workflow restano e le issue vanno su
`valerielinc-ops/frontaliere-si-o-no`. Solo in modo `commit` (in `shadow` `crawler-entry.sh` scarta ogni token: nessuna issue
e' possibile per costruzione). Token: `GITHUB_PAT` di Remote Config, che `crawler-entry.sh` esporta come `GH_TOKEN` con `GH_REPO`.
- **Per membro** (`Crawler Failure: Run <slug>`, label `Bug`, priorita' 2, gate 3 in 48 h con ledger): lo step del worker
  dei workflow, eseguito tale e quale dal launcher, con `scripts/lib/github-issue-creator.mjs` (dedup 🔁, riapertura 30 giorni).
  Il watchdog dell'aggregato apre la stessa issue per un membro fermato dal watchdog (exit 124/137).
- **Per gruppo** (`Workflow Failure: Crawler Group NN (sparse cross-repo execution)`, stesso titolo storico, `Bug`, priorita' 2):
  `scripts/ci/crawler-wave-report.mjs`, chiamato dal launcher dopo `runGroup`. Inneschi: launcher condiviso, lacune dello sparse
  (exit 6, senza gate), filtro pre-commit, commit di gruppo (42/44/46 contesa, 43, 143, altri), finalizzatore (senza gate),
  ledger, ledger `valid:false` con motivi diversi da `wait_failed` (senza gate), aggregato con stati mancanti, esiti sistemici
  o meta' dei membri falliti. Gate 3 in 48 h dove l'innesco puo' essere un blip. `--dry-run` stampa repo, titolo, label e corpo.
- Il link `Run:` dei corpi (`github.com/cloud-run:.../actions/runs/<id>`, un 404) e' riscritto da `github-issue-creator.mjs`
  nel link alle esecuzioni del job nella console.
- **Non coperto da questo codice**: un task ucciso senza che nessun processo giri (OOM del container, `--task-timeout` scaduto)
  o un `die` di `crawler-entry.sh` prima del clone. Li dovrebbe vedere il gate di consegna giornaliero
  (`crawler-generation-delivery-gate.yml`: gruppo senza voce di ledger = `token_missing`, poi `unreported-failure-issues`); per
  un'ondata che non parte affatto (Scheduler in pausa, job che fallisce all'avvio) manca ancora il watchdog della flotta
  (`scan-crawler-fleet-stall.mjs` viveva solo sul corpus sospeso): residuo dichiarato.

## Gruppi delegati a un altro job (`crawler-wave-large`)
Il post-processing di `coop` (gruppo 01, ~2100 job in memoria) ha superato gli 8 GiB (OOM, picco cgroup 8,07 GB il 15-12-2026), quindi
il gruppo 01 gira su un job gemello `crawler-wave-large` (4 vCPU / 16 GiB, un solo task) lanciato con `GROUP_OVERRIDE=01`.
- Sul job `crawler-wave` si imposta `CRAWLER_RUNNER_SKIP_GROUPS=01` (lista `NN,NN`; vuota/assente = nessun cambiamento): il task di
  quel gruppo scrive `RUNNER_GROUP_DELEGATED ...` ed esce 0 **prima** di wave-state, clone, lease e launcher, quindi non produce
  report di fallimento ne' righe di ledger. Una lista malformata e' `exit 2`. Il job gemello NON la imposta.
- Il gate di consegna legge `scripts/ci/crawler-group-delegation.json`: il gruppo delegato esce dai gruppi attesi del token
  dell'ondata (non e' ne' `not_persisted` ne' un gruppo inatteso) ed e' giudicato dalla sua riga di ledger piu' recente sotto
  QUALSIASI token (quella del job gemello); un guasto li' resta un guasto di consegna. Marker: `delegated=01:crawler-wave-large:<stato>`.
- Le due meta' (env sul job e file nel repo) vanno cambiate insieme: il test del repo verifica solo il file. Dal 15-12 il file e' vuoto (`"delegated": {}`): il gruppo 01 gira nell'ondata su `crawler-wave` (8 GiB, picco misurato 4,84-5,22 GB) e `crawler-wave-large` resta riserva.
- Guardia: `GROUP_OVERRIDE` o `CRAWLER_RUNNER_ONLY_MEMBERS` con `CLOUD_RUN_TASK_COUNT>1` e' `exit 2`: il lancio mirato vuole `gcloud run jobs execute ... --tasks 1`.
