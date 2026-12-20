#!/usr/bin/env bash
# Entrypoint di un task del Cloud Run Job `crawler-wave` (europe-west6).
# Un task = un gruppo crawler: GROUP = CLOUD_RUN_TASK_INDEX + 1 (GROUP_OVERRIDE vince).
#
# Variabili (tutte opzionali):
#   WAVE_MODE          shadow (default) | commit
#   GROUP_OVERRIDE     NN, per girare un gruppo con --tasks 1
#   SITE_CODE_COMMIT   SHA del sito da usare (altrimenti origin/main, fissato dal primo task)
#   CRAWLER_RUNNER_SKIP_GROUPS  lista NN,NN di gruppi delegati a un altro job (es. 01 su
#                      `crawler-wave-large`, 4 vCPU/16 Gi): il task esce 0 subito, prima di clone,
#                      lease, crawl, commit e ledger; vuota/assente = nessun cambiamento
#   CRAWLER_RUNNER_DELEGATE_TO  nome del job che li esegue (solo per il messaggio di log)
#   CRAWLER_RUNNER_ONLY_MEMBERS slug,slug del gruppo da eseguire comunque (rilancio mirato, ignora fascia e backoff)
#   CRAWLER_BUCKET     default frontaliere-ticino-crawler
# Mai `set -x`: l'ambiente contiene secret caricati da Remote Config.
set -euo pipefail

log() { printf '[crawler-entry %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
die() { log "ERRORE: $*"; exit "${2:-1}"; }

START_EPOCH=$(date +%s)
TASK_INDEX="${CLOUD_RUN_TASK_INDEX:-0}"
# GROUP_OVERRIDE e CRAWLER_RUNNER_ONLY_MEMBERS sono per un lancio con `--tasks 1`: con piu' task ognuno rieseguirebbe lo
# stesso gruppo (il lease di gruppo e' per esecuzione, non per task) e pubblicherebbe commit e ledger duplicati.
TASK_COUNT="${CLOUD_RUN_TASK_COUNT:-1}"
[[ "$TASK_COUNT" =~ ^[0-9]+$ ]] || die "CLOUD_RUN_TASK_COUNT non numerico: $TASK_COUNT" 2
if [ "$TASK_COUNT" -gt 1 ]; then
  [ -z "${GROUP_OVERRIDE:-}" ] || die "GROUP_OVERRIDE=$GROUP_OVERRIDE con $TASK_COUNT task: lancia con --tasks 1 (ogni task rifarebbe lo stesso gruppo)" 2
  [ -z "${CRAWLER_RUNNER_ONLY_MEMBERS:-}" ] || die "CRAWLER_RUNNER_ONLY_MEMBERS con $TASK_COUNT task: lancia con --tasks 1 (ogni task rifarebbe gli stessi membri)" 2
fi
GROUP="${GROUP_OVERRIDE:-$(printf '%02d' $((TASK_INDEX + 1)))}"
[[ "$GROUP" =~ ^(0[1-9]|1[0-9]|2[0-5])$ ]] || die "gruppo non valido: $GROUP" 2
MODE="${WAVE_MODE:-shadow}"
[[ "$MODE" == shadow || "$MODE" == commit ]] || die "WAVE_MODE non valido: $MODE" 2
export WAVE_MODE="$MODE"
# Gruppi delegati ad altro job: uscita pulita PRIMA di ogni effetto (ne' wave-state, ne' clone, ne' lease,
# ne' launcher: quindi nessun report di fallimento e nessuna riga di ledger, il gruppo non e' ne' fallito
# ne' mancante). Una lista malformata e' un errore di configurazione, non un ignorato silenzioso.
SKIP_LIST="${CRAWLER_RUNNER_SKIP_GROUPS:-}"
SKIP_LIST="${SKIP_LIST// /}"
if [[ -n "$SKIP_LIST" ]]; then
  IFS=',' read -r -a SKIP_ITEMS <<< "$SKIP_LIST"
  GROUP_DELEGATED=0
  for skip_item in "${SKIP_ITEMS[@]}"; do
    [[ "$skip_item" =~ ^(0[1-9]|1[0-9]|2[0-5])$ ]] || die "CRAWLER_RUNNER_SKIP_GROUPS non valido: $SKIP_LIST" 2
    [[ "$skip_item" == "$GROUP" ]] && GROUP_DELEGATED=1
  done
  if [[ "$GROUP_DELEGATED" == 1 ]]; then
    log "RUNNER_GROUP_DELEGATED gruppo=$GROUP delegato a ${CRAWLER_RUNNER_DELEGATE_TO:-crawler-wave-large} (CRAWLER_RUNNER_SKIP_GROUPS=$SKIP_LIST): niente clone ne' crawl, commit o ledger in questo task"
    exit 0
  fi
fi
export CLOUD_RUN_EXECUTION="${CLOUD_RUN_EXECUTION:-local-$(date +%s)}"
WAVE_ID="$CLOUD_RUN_EXECUTION"
BUCKET="${CRAWLER_BUCKET:-frontaliere-ticino-crawler}"
export GOOGLE_CLOUD_PROJECT="${GOOGLE_CLOUD_PROJECT:-frontaliere-ticino}"
WORK="${WORK_DIR:-/work}"
mkdir -p "$WORK"
export RUNNER_TEMP="$WORK/runner-temp"   # fuori dal checkout: i receipt lo pretendono
mkdir -p "$RUNNER_TEMP"
STATE_DIR="$RUNNER_TEMP/crawler-generation/group-$GROUP"

metadata_token() {
  curl -fsS -H 'Metadata-Flavor: Google' \
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | jq -r .access_token
}
# BEGIN upload-redazione
# Ogni file caricato nel bucket passa dal filtro di redact-secrets.mjs (credenziali in URL, header
# Authorization, token GitHub, valori letterali delle variabili segrete): una traccia diagnostica di git o
# l'errore di un crawler non possono piu' portare un segreto fuori dal task. Se il filtro fallisce il file NON
# viene caricato (fail-closed). Unica eccezione: gli archivi .tgz, che non si filtrano a flusso e vanno
# impacchettati con pack_logs (filtro sulla cartella PRIMA di tar) o contengono solo dati pubblici del sito.
REDACT_SECRETS="${CRAWLER_REDACT_SECRETS:-/opt/crawler-runner/redact-secrets.mjs}"
gcs_put_raw() { # file object content-type: carica cosi' com'e' (solo per gcs_put)
  curl -fsS -X POST -H "Authorization: Bearer $(metadata_token)" -H "Content-Type: ${3:-application/octet-stream}" \
    --data-binary "@$1" "https://storage.googleapis.com/upload/storage/v1/b/$BUCKET/o?uploadType=media&name=$2" >/dev/null
}
gcs_put() { # file object content-type
  local clean rc=0
  case "$2" in *.tgz) gcs_put_raw "$1" "$2" "${3:-}"; return ;; esac
  clean="$(mktemp "$RUNNER_TEMP/upload-clean.XXXXXX")" || return 1
  if env -u NODE_OPTIONS node "$REDACT_SECRETS" < "$1" > "$clean"; then gcs_put_raw "$clean" "$2" "${3:-}" || rc=$?; else rc=1; log "filtro delle credenziali fallito: $2 NON caricato"; fi
  rm -f "$clean"
  return "$rc"
}
pack_logs() { # destinazione.tgz: oscura le credenziali nei log del task e poi li impacchetta (niente tar se il filtro fallisce)
  env -u NODE_OPTIONS node "$REDACT_SECRETS" --in-place "$RUNNER_TEMP/crawler-generation" 2>/dev/null \
    && tar -czf "$1" -C "$RUNNER_TEMP" "crawler-generation" 2>/dev/null
}
# END upload-redazione
gcs_get() { # object file
  curl -fsS -H "Authorization: Bearer $(metadata_token)" \
    "https://storage.googleapis.com/storage/v1/b/$BUCKET/o/$(printf '%s' "$1" | jq -sRr @uri)?alt=media" -o "$2"
}

log "task $TASK_INDEX/${CLOUD_RUN_TASK_COUNT:-1} gruppo=$GROUP modo=$MODE ondata=$WAVE_ID"

# 1. SHA unico dell'ondata (crawler_waves/<execution> in Firestore).
eval "$(node /opt/crawler-runner/wave-state.mjs resolve)"
export WAVE_NUMERIC_ID WAVE_SITE_COMMIT
log "sito allo SHA ${WAVE_SITE_COMMIT} (id numerico ondata ${WAVE_NUMERIC_ID}, documento creato da questo task: ${WAVE_CREATED_BY_THIS_TASK})"

# 2. Clone sparse del sito allo SHA: solo i file che servono al gruppo.
#    Il filesystem del task e' in memoria e conta nel limite, il budget e' a byte scaricati:
#    niente `/*` con esclusioni. La chiusura di import dei crawler del gruppo + i dati letti
#    (condivisi e per chiave dei membri) si calcola a giri con scripts/ci/crawler-runner-closure.mjs:
#    clone parziale senza blob, albero dello SHA (solo metadati), poi a ogni giro si scaricano i
#    file scoperti. Il remote NON porta credenziali: il PAT entra solo in modo commit, dopo.
mem_mb() { # byte -> MiB, o n/d
  case "${1:-}" in ''|*[!0-9]*) printf 'n/d' ;; *) printf '%s' $(( $1 / 1048576 )) ;; esac
}
cg_read() { # memory.peak|memory.current: cgroup v2, altrimenti il corrispondente v1
  local v1
  case "$1" in memory.peak) v1=memory/memory.max_usage_in_bytes ;; memory.current) v1=memory/memory.usage_in_bytes ;; *) v1="$1" ;; esac
  cat "/sys/fs/cgroup/$1" 2>/dev/null || cat "/sys/fs/cgroup/$v1" 2>/dev/null || echo n/d
}
SITE_URL="https://github.com/valerielinc-ops/frontaliere-si-o-no.git"
# BEGIN git-auth
# Autenticazione di git senza che il token compaia in un argv o in un URL: un `extraheader` per github.com
# passato dall'AMBIENTE (GIT_CONFIG_COUNT/KEY_n/VALUE_n, git >= 2.31), la stessa forma di actions/checkout.
# Ne' `git remote set-url` ne' `git push <url>` portano il PAT, quindi non lo vedono ne' la traccia delle
# prestazioni di git (GIT_TRACE_PERFORMANCE registra l'argv di ogni comando) ne' `ps`. Non scrive su disco:
# .git/config resta senza credenziali. MAIN_PUSH_AUTH_CHANNEL=env dice a scripts/lib/configure-main-push-auth.sh
# (chiamato da git-commit-data.sh a ogni push) di non riscrivere origin con il token.
crawler_git_auth_env() { # PAT [prefisso-url, default https://github.com/]
  local basic idx scope="${2:-https://github.com/}"
  basic="$(printf 'x-access-token:%s' "$1" | base64 | tr -d '\n')"
  idx="${GIT_CONFIG_COUNT:-0}"
  export "GIT_CONFIG_KEY_${idx}=http.${scope}.extraheader"
  export "GIT_CONFIG_VALUE_${idx}=AUTHORIZATION: basic ${basic}"
  export GIT_CONFIG_COUNT=$((idx + 1))
  export MAIN_PUSH_AUTH_CHANNEL=env
}
# END git-auth
retry() { local n=0; until "$@"; do n=$((n + 1)); [ "$n" -ge 3 ] && return 1; log "tentativo $n fallito: $*; riprovo tra $((n * 30))s"; sleep $((n * 30)); done; }
TREE="$RUNNER_TEMP/tree.txt"
CLONE_T0=$(date +%s)
cd "$WORK"
rm -rf site
retry git clone --filter=blob:none --no-checkout --depth 50 --quiet "$SITE_URL" site
cd site
git config advice.detachedHead false
# Niente gc ne' manutenzione in background nel checkout del runner: il suo filesystem e' in memoria e
# conta nel limite, e un `gc --auto`/`maintenance run --auto` dopo i fetch del download minimo rallenta
# i `git fetch` successivi (il finalizzatore ha 30 s: C1 del 2026-12-14 e' uscito con remote_fetch_failed).
git config gc.auto 0
git config maintenance.auto false
git config fetch.writeCommitGraph false
# Diagnosi dei tempi di git (opt-in, solo per diagnosi): CRAWLER_RUNNER_GIT_TRACE=1 salva la traccia delle
# prestazioni di ogni comando git del task (anche quelli lanciati dal finalizzatore) e la carica nel bucket a
# fine task. La traccia registra gli argv, ma il token non ne ha piu' (crawler_git_auth_env) e il file passa
# comunque dal filtro delle credenziali in gcs_put.
if [ "${CRAWLER_RUNNER_GIT_TRACE:-0}" = 1 ]; then export GIT_TRACE_PERFORMANCE="$RUNNER_TEMP/git-perf.log"; fi
git sparse-checkout init --no-cone
# Giro 0: solo lo strumento della chiusura, il workflow del gruppo e package.json.
printf '%s\n' "/scripts/ci/crawler-runner-closure.mjs" "/.github/workflows/crawler-group-$GROUP.yml" "/package.json" \
  | git sparse-checkout set --no-cone --stdin
retry git fetch --depth 50 --quiet origin "$WAVE_SITE_COMMIT"
git ls-tree -r --name-only "$WAVE_SITE_COMMIT" > "$TREE"
git checkout --detach --quiet "$WAVE_SITE_COMMIT"
ln -s /opt/site-deps/node_modules node_modules
git config user.name "frontaliere-automation[bot]"
git config user.email "frontaliere-automation[bot]@users.noreply.github.com"
[ -f scripts/ci/crawler-runner-closure.mjs ] || die "lo SHA $WAVE_SITE_COMMIT non ha scripts/ci/crawler-runner-closure.mjs: usa uno SHA con la PR del runner" 2
git_mib() { echo $(( $(du -sk .git/objects | cut -f1) / 1024 )); }
PEAK_PHASE0="$(cg_read memory.peak)"; GIT_MIB_PHASE0=$(git_mib)
log "checkout giro 0: $(find . -path ./.git -prune -o -path ./node_modules -prune -o -type f -print | wc -l | tr -d ' ') file, albero $(wc -l < "$TREE" | tr -d ' ') path, oggetti git ${GIT_MIB_PHASE0} MiB, picco memoria $(mem_mb "$PEAK_PHASE0") MiB"
CLOSURE_ROUNDS=0
while :; do
  CLOSURE_ROUNDS=$((CLOSURE_ROUNDS + 1))
  [ "$CLOSURE_ROUNDS" -le 40 ] || die "la chiusura non converge dopo 40 giri" 4
  node scripts/ci/crawler-runner-closure.mjs --group "$GROUP" --tree "$TREE" --root . > "$RUNNER_TEMP/closure-$GROUP.json"
  PENDING="$(jq '.pending | length' "$RUNNER_TEMP/closure-$GROUP.json")"
  [ "$PENDING" = 0 ] && break
  jq -r '.sparse[]' "$RUNNER_TEMP/closure-$GROUP.json" > "$RUNNER_TEMP/sparse-$GROUP.txt"
  retry bash -c 'git sparse-checkout set --no-cone --stdin < "$1"' _ "$RUNNER_TEMP/sparse-$GROUP.txt"
done
CLONE_SECONDS=$(( $(date +%s) - CLONE_T0 ))
PEAK_CHECKOUT="$(cg_read memory.peak)"; CUR_CHECKOUT="$(cg_read memory.current)"
log "MISURE-CHECKOUT gruppo=$GROUP durata_clone_s=${CLONE_SECONDS} giri_chiusura=${CLOSURE_ROUNDS} membri=$(jq -r .members "$RUNNER_TEMP/closure-$GROUP.json") file_codice=$(jq -r .stats.codeFiles "$RUNNER_TEMP/closure-$GROUP.json") file_dati=$(jq -r .stats.dataFiles "$RUNNER_TEMP/closure-$GROUP.json") file_su_disco=$(find . -path ./.git -prune -o -path ./node_modules -prune -o -type f -print | wc -l | tr -d ' ') oggetti_git_mib=$(git_mib) albero_di_lavoro_mib=$(( $(du -sk --exclude=.git --exclude=node_modules . | cut -f1) / 1024 )) picco_memoria_checkout_mib=$(mem_mb "$PEAK_CHECKOUT") memoria_corrente_mib=$(mem_mb "$CUR_CHECKOUT")"
# Prova che non manca niente: ogni accesso fallito sotto data/, scripts/, ... finisce in una traccia
# che a fine task si confronta con l'albero dello SHA (runner-gaps.mjs).
export FS_TRACE_ROOT="$WORK/site" FS_TRACE_DIR="$RUNNER_TEMP/fs-trace"
mkdir -p "$FS_TRACE_DIR"
# Tetto dello heap di V8 come sul runner di GitHub (16 GB -> 4 GB di default): in un container da 8 Gi Node
# parte con ~2 GB e un membro grande (coop, gruppo 01) muore con «JavaScript heap out of memory» dopo
# 138 minuti (C3, 2026-12-15, exit 134). Valore limitato a 6144 MB: il limite del task e' 8 Gi e il resto
# serve a git, a Chromium e agli altri membri.
NODE_HEAP_MB="${CRAWLER_RUNNER_NODE_MAX_OLD_SPACE_MB:-4096}"
case "$NODE_HEAP_MB" in ''|*[!0-9]*) die "CRAWLER_RUNNER_NODE_MAX_OLD_SPACE_MB non numerico: $NODE_HEAP_MB" 2 ;; esac
# Tetto: 75% del limite di memoria del container (8 Gi -> 6144 come prima; 16 Gi del job `crawler-wave-large` -> 12288),
# 6144 se il limite non e' leggibile o non e' plausibile: lascia sempre un quarto a buffer, stack e processi figli.
HEAP_CEIL_MB=6144
CG_LIMIT=""
for cg_file in /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory/memory.limit_in_bytes; do
  if [ -r "$cg_file" ]; then CG_LIMIT="$(cat "$cg_file" 2>/dev/null || true)"; break; fi
done
case "$CG_LIMIT" in
  ''|*[!0-9]*) ;;
  *) CG_CEIL_MB=$(( CG_LIMIT / 1048576 * 3 / 4 )); if [ "$CG_CEIL_MB" -ge 2048 ] && [ "$CG_CEIL_MB" -le 24576 ]; then HEAP_CEIL_MB=$CG_CEIL_MB; fi ;;
esac
[ "$NODE_HEAP_MB" -le "$HEAP_CEIL_MB" ] || NODE_HEAP_MB=$HEAP_CEIL_MB
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${NODE_HEAP_MB} --import=/opt/crawler-runner/fs-trace.mjs"
# Diagnosi dei tempi (opt-in): ogni riga dei crawler porta i secondi dall'avvio del suo processo.
if [ "${CRAWLER_RUNNER_LOG_TS:-0}" = 1 ]; then export NODE_OPTIONS="$NODE_OPTIONS --import=/opt/crawler-runner/console-ts.mjs"; fi

# 3. Credenziali: Remote Config con il token del metadata server (nessuna chiave).
export REMOTE_CONFIG_PROJECT_ID="$GOOGLE_CLOUD_PROJECT"
REMOTE_CONFIG_ACCESS_TOKEN="$(metadata_token)"
export REMOTE_CONFIG_ACCESS_TOKEN
unset GITHUB_ENV
eval "$(node scripts/load-rc-env.mjs)" || true
unset REMOTE_CONFIG_ACCESS_TOKEN
# Nessuna credenziale relay/GitHub OIDC viene ereditata dal runner. Il launcher
# abilita il relay solo per il runtime slug `axa`; il client richiede il token GCP
# al metadata server solo se una fetch diretta fallisce.
unset JOBS_SOURCE_RELAY_URL JOBS_SOURCE_RELAY_REQUIRED JOBS_SOURCE_RELAY_ID_TOKEN \
  JOBS_SOURCE_RELAY_GCP_AUTH ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
export CRAWLER_GENERATION_TOKEN="${WAVE_NUMERIC_ID}-1"
export DATA_PIPELINE_LEASE_OWNER="cloud-run:crawler-wave:${WAVE_ID}:${GROUP}"
export AI_CACHE_PATH=".cache/jobs-ai-cache.json"
# Tetto del parallelismo dei membri: la memoria del task e' condivisa da tutti i worker.
export CRAWLER_RUNNER_MAX_PARALLEL_CAP="${CRAWLER_RUNNER_MAX_PARALLEL_CAP:-4}"
mkdir -p .cache data/translation-cache

if [ "$MODE" = commit ]; then
  [ -n "${GITHUB_PAT:-}" ] || die "GITHUB_PAT assente da Remote Config: nessun crawler parte (modo commit)" 3
  # Il remoto resta senza credenziali (SITE_URL): il PAT passa solo dall'ambiente, mai da un argv o da un URL.
  git remote set-url origin "$SITE_URL"
  crawler_git_auth_env "$GITHUB_PAT"
  export GH_TOKEN="$GITHUB_PAT" GH_REPO="valerielinc-ops/frontaliere-si-o-no"
  export DATA_PIPELINE_LEASE=1            # lease globale dentro git-commit-data.sh; niente DATA_PIPELINE_LEASE_AUTH => modo Firestore/ADC
  age=$(( $(date +%s) - $(git log -1 --format=%ct HEAD) ))
  [ "$age" -le 21600 ] || log "ATTENZIONE: lo SHA del sito ha ${age}s; la base dei dati puo' essere vecchia (consigliato < 6 h)"
else
  # Shadow: nessun segreto di scrittura. Un push o una issue sono impossibili per costruzione.
  for v in $(compgen -e | grep -E '(^|_)PAT($|_)|^GH_|^GITHUB_|^CORPUS_GITHUB' || true); do unset "$v"; done
  unset DATA_PIPELINE_LEASE
fi
git config --unset-all credential.helper 2>/dev/null || true

# 4. Cache AI (ricostruibile): in lettura sempre, in scrittura solo in modo commit.
gcs_get "cache/jobs-ai-cache.json" "$AI_CACHE_PATH" 2>/dev/null && log "cache AI ripristinata" || log "cache AI assente (si ricostruisce)"

# 5. Lease di gruppo "vivo" (solo commit). In shadow non si acquisisce: non scrive niente sul sito.
if [ "$MODE" = commit ]; then
  node scripts/lib/crawler-group-lease.mjs acquire "$GROUP" 21600 || die "gruppo $GROUP gia' protetto da una lease viva (exit $?)" 3
fi
# Le lacune dello sparse si leggono anche quando il task muore prima della fine (p.es. un piano che non trova un file).
GAPS_DONE=""
gaps_report() {
  GAPS_DONE=1
  env -u NODE_OPTIONS node /opt/crawler-runner/runner-gaps.mjs --root "$WORK/site" --tree "$TREE" --trace "$FS_TRACE_DIR" \
    --logs "$RUNNER_TEMP/crawler-generation" --closure "$RUNNER_TEMP/closure-$GROUP.json" --out "$RUNNER_TEMP/gaps-$GROUP.json"
}
release_lease() {
  [ -n "$GAPS_DONE" ] || gaps_report || true
  [ "$MODE" = commit ] && node scripts/lib/crawler-group-lease.mjs release "$GROUP" || true
}
trap release_lease EXIT

# 6. Membri dovuti (fasce) e lancio con lo stesso launcher dei workflow. In modo commit il launcher
#    esegue prima i crawler (commit di membro differiti), poi `--gap-check` (lacune dello sparse:
#    exit 6 = nessun commit di gruppo, nessun finalizzatore, nessun ledger), poi il filtro dei
#    timestamp e solo dopo la consegna `git-commit-data.sh --group-batch`.
mkdir -p "$STATE_DIR"
node scripts/ci/crawler-wave-plan.mjs --group "$GROUP" --json > "$RUNNER_TEMP/wave-plan-$GROUP.json"
DUE="$(jq -r '.due | join(",")' "$RUNNER_TEMP/wave-plan-$GROUP.json")"
# Rilancio mirato: CRAWLER_RUNNER_ONLY_MEMBERS=slug,slug esegue SOLO quei membri del gruppo, anche se la fascia o il
# backoff dicevano "non dovuto" (dopo una fix a un guasto condiviso, senza rifare il gruppo intero). Un membro che
# non appartiene al gruppo e' un errore di configurazione (exit 2), mai ignorato in silenzio.
ONLY_MEMBERS="${CRAWLER_RUNNER_ONLY_MEMBERS:-}"
ONLY_MEMBERS="${ONLY_MEMBERS// /}"
if [ -n "$ONLY_MEMBERS" ]; then
  # Solo slug [a-z0-9-] separati da virgole (niente glob, niente voci vuote), poi confronto LETTERALE con il roster:
  # nessun pattern di shell e nessuna espansione di nomi di file arriva al confronto.
  [[ "$ONLY_MEMBERS" =~ ^[a-z0-9-]+(,[a-z0-9-]+)*$ ]] \
    || die "CRAWLER_RUNNER_ONLY_MEMBERS: '$ONLY_MEMBERS' non e' una lista di slug [a-z0-9-] separati da virgole" 2
  IFS=',' read -r -a ONLY_LIST <<< "$ONLY_MEMBERS"
  for only_member in "${ONLY_LIST[@]}"; do
    jq -e --arg m "$only_member" '[.due[], (.skipped[] | .slug)] | any(. == $m)' "$RUNNER_TEMP/wave-plan-$GROUP.json" > /dev/null \
      || die "CRAWLER_RUNNER_ONLY_MEMBERS: $only_member non e' un membro del gruppo $GROUP" 2
  done
  DUE="$ONLY_MEMBERS"
  log "membri forzati da CRAWLER_RUNNER_ONLY_MEMBERS: $DUE"
fi
log "membri dovuti: $(jq -r '.due | length' "$RUNNER_TEMP/wave-plan-$GROUP.json") su $(jq -r '(.due | length) + (.skipped | length)' "$RUNNER_TEMP/wave-plan-$GROUP.json") (forzato: $(jq -r '.forced // "no"' "$RUNNER_TEMP/wave-plan-$GROUP.json"))"

RUN_START=$(date +%s)
set +e
/usr/bin/time -v -o "$RUNNER_TEMP/time-$GROUP.txt" \
  node scripts/ci/crawler-group-launcher.mjs run "$GROUP" \
    --mode "$MODE" --wave-id "$WAVE_NUMERIC_ID" --generation-token "$CRAWLER_GENERATION_TOKEN" \
    --state-dir "$RUNNER_TEMP" --due "$DUE" \
    --gap-check "env -u NODE_OPTIONS node /opt/crawler-runner/runner-gaps.mjs --root '$WORK/site' --tree '$TREE' --trace '$FS_TRACE_DIR' --logs '$RUNNER_TEMP/crawler-generation' --closure '$RUNNER_TEMP/closure-$GROUP.json' --out '$RUNNER_TEMP/gaps-$GROUP.json'" \
    --before-commit 'node scripts/ci/crawler-wave-diff.mjs'
RUN_EXIT=$?
set -e
RUN_SECONDS=$(( $(date +%s) - RUN_START ))
GAPS_EXIT=0
gaps_report || GAPS_EXIT=$?
MAX_RSS_KB="$(awk -F: '/Maximum resident set size/ {gsub(/ /,"",$2); print $2}' "$RUNNER_TEMP/time-$GROUP.txt" 2>/dev/null || echo n/d)"
CGROUP_PEAK="$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes 2>/dev/null || echo n/d)"
log "MISURE gruppo=$GROUP durata=${RUN_SECONDS}s uscita=${RUN_EXIT} maxrss_kb(processo piu' grande)=${MAX_RSS_KB} cgroup_peak_bytes=${CGROUP_PEAK}"
log "429 nei log dei membri: $(cat "$STATE_DIR"/*.log 2>/dev/null | grep -c -E '(^|[^0-9])429([^0-9]|$)' || true)"

# 7. Uscite.
if [ "$MODE" = shadow ]; then
  OUT="$RUNNER_TEMP/shadow-out"
  rm -rf "$OUT"; mkdir -p "$OUT"
  jq -r '.due[]' "$RUNNER_TEMP/wave-plan-$GROUP.json" > "$OUT/due-slugs.txt"
  # slice, summary, scaduti e ricevute dei membri dovuti; i log del gruppo.
  ( cd "$WORK/site" && git status --porcelain --untracked-files=all -- data | awk '{print $2}' | grep -E '^data/(jobs/by-crawler|jobs/expired/by-crawler|jobs-crawler-summaries|spontaneous-channels/by-crawler)/' > "$OUT/changed-paths.txt" || true )
  ( cd "$WORK/site" && tar -czf "$OUT/data.tgz" -T "$OUT/changed-paths.txt" 2>/dev/null || true )
  pack_logs "$OUT/state.tgz" || true
  cp "$RUNNER_TEMP/wave-plan-$GROUP.json" "$RUNNER_TEMP/time-$GROUP.txt" "$RUNNER_TEMP/gaps-$GROUP.json" "$RUNNER_TEMP/closure-$GROUP.json" "$OUT/" 2>/dev/null || true
  printf '{"group":"%s","waveId":"%s","numericId":"%s","siteCommit":"%s","exit":%s,"durationSeconds":%s,"maxRssKb":"%s","cgroupPeakBytes":"%s","checkoutPeakBytes":"%s","cloneSeconds":%s,"gapsExit":%s}\n' \
    "$GROUP" "$WAVE_ID" "$WAVE_NUMERIC_ID" "$WAVE_SITE_COMMIT" "$RUN_EXIT" "$RUN_SECONDS" "$MAX_RSS_KB" "$CGROUP_PEAK" "$PEAK_CHECKOUT" "$CLONE_SECONDS" "$GAPS_EXIT" > "$OUT/result.json"
  for f in data.tgz state.tgz result.json wave-plan-$GROUP.json time-$GROUP.txt due-slugs.txt changed-paths.txt gaps-$GROUP.json closure-$GROUP.json; do
    [ -f "$OUT/$f" ] && gcs_put "$OUT/$f" "shadow/$WAVE_ID/$GROUP/$f" && log "caricato gs://$BUCKET/shadow/$WAVE_ID/$GROUP/$f"
  done
else
  [ -s "$AI_CACHE_PATH" ] && gcs_put "$AI_CACHE_PATH" "cache/jobs-ai-cache.json" application/json || true
  pack_logs "$RUNNER_TEMP/state.tgz" && gcs_put "$RUNNER_TEMP/state.tgz" "commit-logs/$WAVE_ID/$GROUP/state.tgz" || true
fi

[ -s "$RUNNER_TEMP/git-perf.log" ] && gcs_put "$RUNNER_TEMP/git-perf.log" "$([ "$MODE" = shadow ] && echo shadow || echo commit-logs)/$WAVE_ID/$GROUP/git-perf.log" text/plain || true
log "fine task: uscita $RUN_EXIT, lacune $GAPS_EXIT, dopo $(( $(date +%s) - START_EPOCH ))s"
# Una lacuna dello sparse e' un fallimento in ogni modo: il crawler ha lavorato con dati diversi da quelli di
# produzione. In commit la consegna e' gia' stata bloccata dal controllo prima del commit (--gap-check);
# questo secondo controllo copre cio' che si legge dopo (finalizzatore, ledger).
if [ "$RUN_EXIT" -eq 0 ] && [ "$GAPS_EXIT" -ne 0 ]; then exit 6; fi
exit "$RUN_EXIT"
