# crawler-vm: l'ondata crawler su una VM spot

Alternativa a basso costo al Cloud Run Job `crawler-wave`: **stessa immagine, stesso
`crawler-entry.sh`, stessi gruppi 01..25**. Un task Cloud Run diventa un `docker run`; l'orchestratore
(`run-wave.mjs`) emula solo le variabili che l'entry legge (`CLOUD_RUN_TASK_INDEX`, `CLOUD_RUN_EXECUTION`,
`CLOUD_RUN_JOB`, `CLOUD_RUN_TASK_COUNT`) e `WAVE_MODE`. Niente nell'immagine o nell'entry cambia.
Il job `crawler-wave` e lo Scheduler `crawler-wave-daily` restano come riserva.

## Milano, con ripiego svizzero (dal 2026-12-23)
La VM sta in `europe-west8-c` (c3-highmem-8 spot). Bucket, registro immagini e job `crawler-wave` restano in
`europe-west6`. La VM di Zurigo, spenta dal 23-12, e' stata eliminata il 26-12-2026 col suo disco dopo sei ondate
complete a Milano: non teneva stato, che sta tutto nel bucket.
- **Ritorno a Zurigo**: `CRAWLER_VM_ZONE=europe-west6-a infra/crawler-runner/vm/provision.sh` ricrea la VM e ripunta i due
  Scheduler; il ripiego si spegne da solo, perche' dipende dalla zona (`boot.sh` la passa in `VM_ZONE`).
- **Siti che rifiutano l'IP italiano**: nessun elenco. Il launcher segnala un membro in due casi
  (`scripts/lib/crawler-egress-suspects.mjs`): e' fallito con un rifiuto di rete nel log e ha annunci
  pubblicati; oppure, qualunque sia l'uscita, non ha letto annunci o ne ha letti meta' o meno di quelli
  dell'ultimo giro accettato. `run-wave.mjs` rilancia dal job `crawler-wave` solo quei membri (`--tasks 1`,
  `WAVE_MODE=commit`, `SITE_CODE_COMMIT` dell'ondata, una volta per gruppo e per ondata) e lo scrive nello
  stato dell'ondata (`groups.NN.egressFallback`).
  **Sosta**: se il lancio svizzero termina pulito (uscita 0, nessun esito di guasto, riepilogo riscritto) e
  non legge piu' di Milano, scrive `vm/egress/<slug>.json` e per 7 giorni il solo calo non rilancia quel
  membro. Un lancio svizzero guasto (anche solo una riga di 429, 5xx o rete nel log, con qualunque conteggio) non mette in sosta; il rifiuto di rete
  ignora questa sosta.
  **Sosta totale**: al secondo lancio svizzero di fila che non legge un annuncio piu' di Milano, comunque sia finito,
  il membro non riparte per nessun motivo per 3 giorni, poi per 7 (`blockedUntil`). Un lancio utile azzera il conto.
  Per riprovare subito un membro si cancella `vm/egress/<slug>.json`. `"egressFallback": false` in `config.json` lo spegne.
- **Costo noto**: un membro bloccato fa comunque il suo tentativo a Milano (per `stadt-zuerich` fino al
  watchdog di 1800 s). Dal 23 al 26-12, prima della sosta totale, 86 lanci svizzeri su 115 non hanno portato annunci.
- **Prima misura** (ondata shadow del 23-12, 7 gruppi): da `www.stadt-zuerich.ch` nessuna risposta e da
  `locarnofestival.ch` 403 sul robots.txt, entrambi raggiungibili da un datacenter di Zurigo.

## Perche' (misurato dal catalogo SKU, europe-west6, CHF)
Spot E2: core 0,011114/h, RAM 0,001487/GiB·h, e2-standard-4 = 0,0683/h; disco balanced 0,108/GB·mese.
Cloud Run Jobs a 2 vCPU / 8Gi: 0,187/h. A parita' di risorse la VM costa circa 5,5 volte meno.

## Come gira
1. Cloud Scheduler `crawler-vm-start` (`0 9,21 * * *` UTC) chiama `compute.instances.start` su `crawler-vm`.
2. Il metadata `startup-script` (`startup-script.sh`) scarica `boot.sh` dal bucket e lo lancia come unita'
   systemd `crawler-wave.service`. `boot.sh` scarica da `gs://frontaliere-ticino-crawler/vm/` `config.json`,
   `run-wave.mjs`, `report-fault.{sh,mjs}`, fa il pull dell'immagine (per digest) e lancia l'orchestratore
   DENTRO l'immagine, col socket di docker (Engine API, nessun CLI).
3. `run-wave.mjs` decide (`decideWave`): nuova ondata (finestre 09:00–09:59 e 21:00–21:59 UTC, gap minimo 11 h),
   ripresa di un'ondata incompleta piu' giovane di 8 h (retry), oppure niente. Poi lancia i gruppi con
   concorrenza K (`groupConcurrency`, 5 in `config.json`), piu' lunghi per primi (durate dell'ultima ondata in
   `vm/stats.json`), ciascuno `--memory` (9g da `config.json`, senza swap), timeout 21000 s, parallelismo dei membri 6
   (`CRAWLER_RUNNER_MAX_PARALLEL_CAP`, come il job Cloud Run; con 8 membri e 7g il gruppo 23 del 15-12 e' andato in OOM) e `JOBS_AI_LOCALIZATION_TIME_BUDGET_MS=300000` come sul job.
4. Finito l'ultimo gruppo (o a orchestratore uscito per qualunque motivo) `boot.sh` esegue `shutdown -h now`.
   Un tetto di 14 h (orchestratore) e 15 h (`timeout` in `boot.sh`) spegne comunque la VM.

Il piano dei membri dovuti NON si calcola nell'orchestratore: `crawler-entry.sh` esegue
`crawler-wave-plan.mjs` dal clone dello SHA dell'ondata, per gruppo, come su Cloud Run; ogni gruppo ha
almeno un membro dovuto, quindi si lanciano sempre tutti i gruppi configurati.

## Identita' dell'ondata
`WAVE_ID` = `crawler-wave-<minuti dall'epoca in base 36, 5 caratteri>` (`waveIdFor`): ha il formato di
un'esecuzione Cloud Run, quindi `wave-state.mjs` produce il token a 18 cifre, iniettivo, che il ledger e il
delivery gate gia' accettano (un nome piu' lungo darebbe un id oltre le 20 cifre dell'identita' di stazione).
SHA del sito, id numerico e token li fissa il primo task in `crawler_waves/<WAVE_ID>`, come su Cloud Run.
Il chiamante resta `cloud-run:frontaliere-ticino/crawler-wave`.

## Spot interrotto e retry
Stato in `gs://frontaliere-ticino-crawler/vm/waves/<WAVE_ID>.json` (scrittore unico: l'orchestratore) e
`vm/current.json`. Un gruppo `done` (uscita 0: in commit significa consegna, finalizzatore e ledger riusciti)
non si rilancia mai nella stessa ondata. Un gruppo `running` trovato al boot e' `interrupted` e si rilancia
con lo STESSO `WAVE_ID` (stesso SHA, stesso token, la lease `ci_leases/crawler-group-live-NN` e' dello stesso
proprietario e si rinnova); dopo `maxAttemptsPerGroup` (2) interruzioni e' `failed`. Un gruppo `failed` non si
rilancia da solo (`retryFailedGroups: false`): le guardie sono fail-closed e un secondo giro non le allenta.
Lo Scheduler `crawler-vm-retry` (`0 1,13 * * *`) riaccende la VM; a ondata completa la VM parte, lo vede e si spegne.
Lo stato e' in GCS e non in `crawler_waves`: quel documento lo crea il primo task con una precondizione
`exists:false` e non va toccato da un secondo scrittore.

## Segnalazione dei guasti
Il launcher dentro il container apre gia' le issue per membro e per fase di gruppo (`crawler-wave-report.mjs`).
L'orchestratore segnala solo cio' che nessun processo vede: container ucciso per memoria (137/OOMKilled), gruppo
fermato dal timeout, entry uscita con 1-4/125-127/134/137/139/143. Lo fa `report-fault.sh` in un container
dell'immagine (clone sparse di `/scripts` allo SHA dell'ondata, `GITHUB_PAT` da Remote Config con il token del
metadata server) riusando `buildGroupReport` e `createGithubIssue`: stesso titolo `Workflow Failure: Crawler
Group NN (sparse cross-repo execution)`, label `Bug`, priorita' 2, gate 3 in 96 h, dedup. Solo in modo `commit`.
Il link `Run:` dell'issue punta alla pagina della VM e al log del gruppo in `vm/waves/<WAVE_ID>/logs/NN.log`.
Residuo: le issue aperte dal launcher dentro il container hanno ancora il link alla console di Cloud Run
(`executionUrl`): da correggere in `crawler-wave-report.mjs` (filone F2).

## Dimensionamento

Il 19-12 il proprietario ha scelto come regime **e2-highmem-8 spot (64 GB) a 0,1841 CHF/h**, con cinque gruppi
in parallelo da 9g e `CRAWLER_RUNNER_MAX_PARALLEL_CAP=4`. Il 18-12 l'ondata `crawler-wave-hu5qa` ha completato
25/25 gruppi in 12.474 s di VM, con un picco di 7,78 GiB per gruppo. Il 17-12 con CAP 6 si erano verificati OOM.

Misure storiche del 15-12 (shadow, gruppi in parallelo):
| gruppo | parallelismo membri | durata | picco cgroup | macchina |
|---|---|---|---|---|
| 25 | 4 | 70 s | 0,93 GB | e2-standard-4, K=3 |
| 24 | 4 | 4.504 s (budget del membro) | 1,58 GB | idem |
| 07 | 8 | 6.150 s | 3,72 GB | e2-highmem-4, K=3, 9g |
| 03 | 8 | 12.928 s | 3,51 GB | idem |
| 01 | 8 | 12.897 s | 4,95 GB | idem |

Su Cloud Run gli stessi gruppi hanno picchi molto piu' alti (07: 4,47 GB a 4 membri, 7,82 GB a 8) perche' il filesystem
del task e' in memoria; sulla VM i dati stanno sul disco. La CPU e' sotto il 10% (media 5 minuti): il vincolo e' la
memoria, non i core. Prezzi spot E2 a Zurigo: core 0,011114 CHF/h, RAM 0,001487 CHF/GiB·h.
- e2-standard-4 (16 GB) 0,0683 CHF/h: con picchi fino a 4,95 GB (gruppo 01) e limite 9g entra 1 gruppo (2 x 9g = 18 GB > 16 GB).
- e2-highmem-4 (32 GB) 0,0920 CHF/h: 3 gruppi da 9g (27 GiB) + 2 GB dell'orchestratore entro i 32 GB; il limite era 7g finche' il gruppo 23 del 15-12 (picco cgroup 7,52 GB) non ha fatto uccidere 6 membri. Costo per slot 0,031 CHF/h contro 0,034.
- e2-standard-8 0,1365 CHF/h: i core in piu' non servono.
Stima iniziale (721 membri, fasce 1/2/4 giorni, parallelismo 8: 7-8 ore di VM, circa 20 CHF al mese piu' 5 di disco). Rimisurata il
17-12 (CRF_STIMA, simulatore validato a -2,5% su hu3f0): 728 membri tutti giornalieri = ondata di 4,7 h (range 3,9-5,8),
circa 0,43 CHF al giorno, 18,3 CHF al mese con il disco; con le fasce erano 14,6.

## Prove del 15-12 (misurato)
- Shadow: gruppi 25, 24 (parallelismo 4) e 07, 03, 01 (parallelismo 8, limite 9g, tre in parallelo): tutti exit 0, 0 lacune
  dello sparse, 0 errori di modulo. Confronto con `main` (dati consegnati da Cloud Run) con `compare.mjs`: jaccard 1,000 su
  tutte le slice del 07 tranne `svar-spitalverbund-ar` (0,947, +1 annuncio nuovo), 0,96-0,97 su due slice del 03,
  0,989 su `coop-ticino` (01); nessun gruppo perde membri sani oltre il 4%.
- Interruzione spot simulata (`instances stop` a meta' del gruppo 07, poi riavvio con `resumeWaveId`): i gruppi gia' `done`
  (25, 24) non sono stati rilanciati, il 07 e' ripartito con lo stesso `WAVE_ID` (tentativo 2).
- Commit del gruppo 25 (ondata `crawler-wave-hu1zn`): commit dati 933de77 e ledger 08863b0 su `main`, `valid:true`, token a 18
  cifre `179734388629955731-1`, chiamante `cloud-run:frontaliere-ticino/crawler-wave`. Durata 240 s dell'entry. Due tentativi
  precedenti sono rimasti fermi (CPU a riposo) per oltre 40 e 17 minuti senza output mentre F2 consegnava gruppi su
  Cloud Run: causa non provata (ipotesi: attesa del lease globale dei commit); il terzo tentativo, a coda libera, e' passato.
  Per capirlo l'orchestratore salva ora ogni 10 minuti la coda dei log del container in `vm/waves/<WAVE_ID>/logs/NN.live.log`.

## Risorse GCP (create da `provision.sh`)
- VM `crawler-vm`, europe-west8-c, c3-highmem-8 (8 vCPU, 64 GB), SPOT, `instance-termination-action=STOP`, Container-Optimized OS
  stabile, disco balanced 50 GB, IP esterno effimero (nessun Cloud NAT), SA `crawler-runner@` (stessi ruoli del
  job), `block-project-ssh-keys=true`. Il disco persistente tiene immagini docker e `/var/lib/docker/crawler-work`.
- SA `crawler-vm-starter@` col ruolo custom `projects/frontaliere-ticino/roles/crawlerVmStarter`
  (SOLO `compute.instances.start`), legato alla policy **dell'istanza** `crawler-vm`. Si e' scelto un ruolo
  custom e non `roles/compute.instanceAdmin.v1` perche' quest'ultimo darebbe anche stop, delete, setMetadata e
  setServiceAccount: chi lo avesse potrebbe eseguire codice con i ruoli del SA della VM.
- Scheduler `crawler-vm-start` (`0 9,21 * * *`) e `crawler-vm-retry` (`0 1,13 * * *`), **in pausa**.

## Configurazione e accensione
Stato: `config.json` ha `"mode": "commit"` e il digest del job `crawler-wave` (`62fe8772`, 15-12). La VM e gli
Scheduler `crawler-vm-start`/`crawler-vm-retry` restano spenti/in pausa finche' il proprietario non li accende; lo
Scheduler `crawler-wave-daily` (Cloud Run) resta in pausa. Il 20 dicembre 2026 il proprietario ha approvato
due ondate al giorno sulla sola VM spot, alle 09:00 e alle 21:00 UTC, con retry rispettivamente alle 13:00 e alle 01:00 UTC.
Gli orari dei job sono in `schedule.json`. Per i job esistenti si aggiornano i cron dopo aver pubblicato la configurazione della VM.
`config.json` (digest, `mode` `shadow|commit`, `groupConcurrency`, `memory`, limiti) si pubblica con `deploy.sh` e la VM
lo rilegge a ogni boot. Cambiare digest o modo = PR su questo file + `deploy.sh`.
Prima del deploy su una VM di tipo diverso, `provision.sh` la migra al tipo della sua zona solo da `TERMINATED` ed esce con errore negli altri stati.

### Runbook: la prima ondata completa in `commit`, a mano
Tutti i comandi con `CLOUDSDK_CONFIG` dedicata e il SA attivato; bucket `frontaliere-ticino-crawler`. La zona negli esempi e' `europe-west8-c`.
0. **Prima di partire**: (a) `crawler-wave-daily`, `crawler-vm-start`, `crawler-vm-retry` in `PAUSED`; (b) nessuna esecuzione
   Cloud Run di `crawler-wave`/`-large` in corso; (c) lease dei gruppi: una VM che trova la lease di un gruppo tenuta da un altro
   proprietario esce 3 senza crawlare (vedi sotto) e il gruppo resta `deferred`. Si leggono con
   `curl -H "Authorization: Bearer $(gcloud auth print-access-token)" "https://firestore.googleapis.com/v1/projects/frontaliere-ticino/databases/(default)/documents/ci_leases?pageSize=100"`
   (documenti `crawler-group-live-NN`: `owner`, `expiresAt`). Meglio partire quando nessuna e' viva.
1. **Pubblicare la config** (dopo il merge, da un checkout a `origin/main`): `infra/crawler-runner/vm/deploy.sh`. Copia SOLO
   `boot.sh`, `config.json`, `run-wave.mjs`, `report-fault.sh`, `report-fault.mjs` in `gs://.../vm/` (non `startup-script.sh` ne'
   `provision.sh`: il startup-script e' gia' nel metadata della VM). Richiede `storage.objects.create` sul bucket (il SA lo ha) e
   i file del checkout: verificare `git rev-parse HEAD` = `origin/main` e poi `gcloud storage cat gs://.../vm/config.json` (`mode`
   commit, digest `62fe8772`).
2. **Avviare un'ondata completa**: scrivere `/tmp/wo.json` con `{"forceNew":true,"registerCurrent":true}` ed eseguire
   `gcloud compute instances add-metadata crawler-vm --zone europe-west8-c --metadata-from-file wave-overrides=/tmp/wo.json`
   poi `gcloud compute instances start crawler-vm --zone europe-west8-c`.
   - Senza `groups` partono tutti i gruppi configurati (25 per default). `mode` e `image` vengono da `config.json`.
     `siteCodeCommit` omesso = lo SHA di `origin/main` fissato dal primo task. `forceNew` ignora finestra e gap di 11 h.
     `registerCurrent` scrive `vm/current.json` solo se l'ondata copre tutti i gruppi configurati e usa la stessa modalita'
     di `config.json` (vedi punto 5).
   - **Togliere subito l'override**: appena nei log compare l'evento `piano` (Cloud Logging o `vm/waves/<WAVE_ID>.json`), eseguire
     `gcloud compute instances remove-metadata crawler-vm --zone europe-west8-c --keys wave-overrides`. L'attributo e' letto solo
     all'avvio; se resta, OGNI avvio successivo (anche gli avvii delle 09:00 e delle 21:00 o il retry) aprirebbe un'altra ondata `forceNew`.
   - Spot interrotto: la VM resta `TERMINATED`; riprendere con `{"resumeWaveId":"<WAVE_ID>"}` come override (o, avendo usato
     `registerCurrent`, basta il retry/uno `start` entro 8 h: `decideWave` la vede incompleta e la riprende).
3. **Osservare senza SSH**: `<WAVE_ID>` e' in `vm/current.json` (ondata completa con `registerCurrent`) o `gcloud storage ls gs://.../vm/waves/`.
   - Stato: `gcloud storage cat gs://.../vm/waves/<WAVE_ID>.json`. Per gruppo: `status` (`pending|running|done|failed|interrupted|deferred`),
     `attempts`, `exit`, `seconds` (durata), `cgroupPeakBytes`/`maxRssKb` (picco di memoria), `membersDue` (dovuti/totali), `http429`,
     `cloneSeconds`, `code`, `failure`, `report` (issue aperta o no). A fine ondata `complete`, `completedAt`, `vmSeconds`.
   - Log: `vm/waves/<WAVE_ID>/logs/NN.log` a gruppo finito (coda di 4000 righe: `grep -E 'MISURE|lacun|membri dovuti|ERRORE'`) e
     `NN.live.log` ogni 10 minuti mentre gira. Cloud Logging: `gcloud logging read 'resource.type="gce_instance" AND jsonPayload.event:*' --freshness=2h`
     (eventi JSON dell'orchestratore: `decisione`, `piano`, `gruppo-start`, `gruppo-fine`, `fine`) e il journal `cos_journal`/`docker`.
   - **Lacune** dello sparse: exit 6 dell'entry (gruppo `failed`, `code: launcher-exit`) e righe `lacun` nel log; l'issue di gruppo le elenca.
   - **Esito di ogni boot** (anche `idle`, anche un boot di 15 s): `gcloud storage ls gs://.../vm/boots/` (nomi `<YYYYMMDDTHHMMSSZ>.json`, ordinabili)
     e `gcloud storage cat` dell'oggetto. L'orchestratore lo scrive subito dopo `decideWave` e lo chiude all'uscita:
     `{ t, action: idle|resume|new, reason, waveId, mode, manual, overrides (solo i nomi), image, endedAt, seconds, exitCode }`, e a ondata
     toccata anche `complete`, `groups` (stato per gruppo) e `vmSecondsQuestoBoot`. Letture: `action: idle` con `exitCode: 0` = boot corretto
     che non aveva niente da fare (il `reason` dice perche': `fuori-finestra-e-niente-da-riprendere`, `ondata-recente-gia-presente`);
     record SENZA `endedAt` = boot morto dopo la decisione (spot rimosso, kill); `action: null, reason: prima-della-decisione` = errore prima
     di decidere (config, GCS, override non valido; `error` ne riporta il messaggio); `exitCode: 143` = SIGTERM (spot).
     Se `boot.sh` esce con codice non zero scrive anche `<ts>-boot.json` (`source: boot.sh`, `stage`: `download|image|login|pull|orchestrator`,
     `exitCode`: 10 download, 11 immagine assente, 12 login, 13 pull, 124/137 tetto di tempo): niente `<ts>.json` corrispondente
     = l'orchestratore non e' mai partito. Nessun record ne' per l'uno ne' per l'altro = il boot e' morto prima di `boot.sh` o la
     scrittura GCS non e' riuscita (best-effort: le scritture hanno tetto di 20 s e non cambiano mai l'esito del boot; in quel caso
     l'evento `boot-record-non-scritto` compare in Cloud Logging). Niente segreti ne' env nel record.
4. **Costo reale dell'ondata**: ore di VM accesa = somma degli intervalli RUNNING. Da `gcloud compute operations list --filter="targetLink~crawler-vm"
   --format="table(operationType,startTime,endTime)" --sort-by=startTime`: inizio = `endTime` di `start`, fine = `startTime` di
   `guestTerminate` (lo spegnimento di `boot.sh`) o di `stop`; gli orari escono nel fuso locale, convertirli. Controprova: `vmSeconds`
   dello stato dell'ondata (somma dei boot) e `lastStartTimestamp`/`lastStopTimestamp` dell'istanza (solo l'ultimo ciclo).
   Costo = ore x 0,1841 CHF/h (e2-highmem-8 spot, calcolo al secondo) + disco 50 GB balanced = 5,4 CHF/mese (0,18 CHF/giorno, fisso: il disco
   costa anche a VM spenta) + IP esterno effimero (non misurato). Esempio misurato: `crawler-wave-hu5qa` (18-12), 12.474 s di VM, circa 0,64 CHF di calcolo.
   Regime mensile: dal 17-12 tutti i membri sono giornalieri (slack 8 h: un gruppo che chiude fino alle 05:00Z e' di nuovo dovuto
   alle 21:00Z). Il regime e' la media dei `vmSeconds` di almeno 3 ondate pianificate consecutive con tutti i membri dovuti (escluse
   le manuali di prova) x 30 x 0,1841/3600 + 5,4. Soglia del proprietario: 45 CHF/mese.
5. **Interazione con gli Scheduler**. Per registrare un'ondata manuale in `vm/current.json` servono `registerCurrent:true`,
   tutti i gruppi configurati, la stessa modalità di `config.json` e un avvio nella finestra delle 09:00 o delle 21:00 UTC.
   Negli altri casi il motivo è visibile in `vm/boots/` (`registerCurrentIgnoredReason`). Un recupero delle 09:05 può
   occupare lo slot del mattino e lascia quello delle 21:00 disponibile dopo 11 h e 55 min. Se resta incompleto,
   il retry delle 13:00 può riprenderlo entro 8 h. Lo stesso vale per il retry delle 01:00 dopo l'ondata serale.
   Per recuperare più tardi un'ondata incompleta, indicare il suo ID con `resumeWaveId`.
6. **Lease dei gruppi** (`ci_leases/crawler-group-live-NN`, TTL 6 h, proprietario `cloud-run:crawler-wave:<WAVE_ID>:<NN>`): `acquire`
   non aspetta (`waitMs` 0). Se la lease e' viva e di un altro proprietario (p.es. un'esecuzione Cloud Run), l'entry esce 3
   (`gia' protetto da una lease viva (exit 3)`) prima di crawlare. L'orchestratore classifica questa uscita `deferred`: nessuna
   issue, nessun `failed`, ondata incompleta, il gruppo si rilancia al retry/`resumeWaveId` e non entra in `vm/stats.json`.
   Un exit 3 per altra causa (`GITHUB_PAT` assente) resta `failed` e viene segnalato. Una lease dello STESSO `WAVE_ID` (ripresa dopo
   spot) si rinnova.

## Prove a mano
L'attributo di istanza `wave-overrides` (JSON) sovrascrive la configurazione e apre un'ondata manuale. Un esempio di
ondata parziale che lascia intatto `vm/current.json`: `{"forceNew":true,"mode":"shadow","groups":["25","24","07"],"siteCodeCommit":"<sha>"}`.
`{"resumeWaveId":"crawler-wave-xxxxx"}` riprende un'ondata. `no-shutdown=1` lascia la VM accesa. Poi
`gcloud compute instances start crawler-vm --zone europe-west8-c`. Log: Cloud Logging (`cos_journal`, `docker`)
e `gs://.../vm/waves/<WAVE_ID>/logs/NN.log`; le uscite shadow dell'entry in `gs://.../shadow/<WAVE_ID>/NN/`.

## Cache di CloakBrowser e ordine dei membri
- `cloakBrowserCache` (default `true`, in `config.json` si spegne con `false`): ogni container di gruppo monta
  `/var/lib/docker/cloakbrowser-cache` (accanto a `crawler-work`, che `boot.sh` svuota a ogni avvio, ma fuori da essa) su
  `/root/.cloakbrowser`. Il Chromium di CloakBrowser (214 MB, da cloakbrowser.dev) si scarica una volta per versione e non a
  ogni container: misurato su `locarno-film-festival` (15 s di crawl) 85 s, 777 s e 2417 s per lo stesso file in tre ondate.
  La cartella la crea docker al primo bind. Cambia `run-wave.mjs`, che la VM scarica dal bucket a ogni boot: serve
  `CLOUDSDK_CONFIG=... infra/crawler-runner/vm/deploy.sh` (scrive su `gs://.../vm/`, decisione del proprietario).
- Dentro un gruppo i membri partono in ordine di durata attesa decrescente (LPT, `scripts/ci/crawler-member-durations.json`) e
  mai piu' di `CRAWLER_GROUP_MAX_PARALLEL` senza risultato; `CRAWLER_LPT_LAUNCH=0` riporta tutti subito in ordine di roster.
- Ogni membro scrive righe `[step-timing] {json}` (passo, ora, ms dall'avvio del processo e dal passo precedente) e, se
  CloakBrowser parte, `cloakbrowser-launch` con i ms del launch (download incluso). `step5-localize-start|end` misura il passo localize-only.
