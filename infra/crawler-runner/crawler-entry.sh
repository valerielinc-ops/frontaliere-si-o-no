#!/usr/bin/env bash
# Entrypoint di un task del Cloud Run Job `crawler-wave` (europe-west6).
# Un task = un gruppo crawler: GROUP = CLOUD_RUN_TASK_INDEX + 1 (GROUP_OVERRIDE vince).
#
# Variabili (tutte opzionali):
#   WAVE_MODE          shadow (default) | commit
#   GROUP_OVERRIDE     NN, per girare un gruppo con --tasks 1
#   SITE_CODE_COMMIT   SHA del sito da usare (altrimenti origin/main, fissato dal primo task)
#   CRAWLER_BUCKET     default frontaliere-ticino-crawler
# Mai `set -x`: l'ambiente contiene secret caricati da Remote Config.
set -euo pipefail

log() { printf '[crawler-entry %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
die() { log "ERRORE: $*"; exit "${2:-1}"; }

START_EPOCH=$(date +%s)
TASK_INDEX="${CLOUD_RUN_TASK_INDEX:-0}"
GROUP="${GROUP_OVERRIDE:-$(printf '%02d' $((TASK_INDEX + 1)))}"
[[ "$GROUP" =~ ^(0[1-9]|1[0-9]|2[0-5])$ ]] || die "gruppo non valido: $GROUP" 2
MODE="${WAVE_MODE:-shadow}"
[[ "$MODE" == shadow || "$MODE" == commit ]] || die "WAVE_MODE non valido: $MODE" 2
export WAVE_MODE="$MODE"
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
gcs_put() { # file object content-type
  curl -fsS -X POST -H "Authorization: Bearer $(metadata_token)" -H "Content-Type: ${3:-application/octet-stream}" \
    --data-binary "@$1" "https://storage.googleapis.com/upload/storage/v1/b/$BUCKET/o?uploadType=media&name=$2" >/dev/null
}
gcs_get() { # object file
  curl -fsS -H "Authorization: Bearer $(metadata_token)" \
    "https://storage.googleapis.com/storage/v1/b/$BUCKET/o/$(printf '%s' "$1" | jq -sRr @uri)?alt=media" -o "$2"
}

log "task $TASK_INDEX/${CLOUD_RUN_TASK_COUNT:-1} gruppo=$GROUP modo=$MODE ondata=$WAVE_ID"

# 1. SHA unico dell'ondata (crawler_waves/<execution> in Firestore).
eval "$(node /opt/crawler-runner/wave-state.mjs resolve)"
export WAVE_NUMERIC_ID WAVE_SITE_COMMIT
log "sito allo SHA ${WAVE_SITE_COMMIT} (id numerico ondata ${WAVE_NUMERIC_ID}, documento creato da questo task: ${WAVE_CREATED_BY_THIS_TASK})"

# 2. Clone sparse del sito allo SHA. Il remote NON porta credenziali: il PAT
#    entra solo in modo commit, dopo il clone (set-url piu' sotto).
SITE_URL="https://github.com/valerielinc-ops/frontaliere-si-o-no.git"
retry() { local n=0; until "$@"; do n=$((n + 1)); [ "$n" -ge 3 ] && return 1; log "tentativo $n fallito: $*; riprovo tra $((n * 30))s"; sleep $((n * 30)); done; }
cd "$WORK"
rm -rf site
retry git clone --filter=blob:none --no-checkout --depth 50 --quiet "$SITE_URL" site
cd site
git config advice.detachedHead false
git sparse-checkout init --no-cone
git sparse-checkout set --no-cone --stdin < /opt/crawler-runner/sparse-paths.txt
retry git fetch --depth 50 --quiet origin "$WAVE_SITE_COMMIT"
git checkout --detach --quiet "$WAVE_SITE_COMMIT"
ln -s /opt/site-deps/node_modules node_modules
git config user.name "frontaliere-automation[bot]"
git config user.email "frontaliere-automation[bot]@users.noreply.github.com"
log "checkout ok: $(git rev-parse --short HEAD), $(git ls-files | wc -l | tr -d ' ') file tracciati"

# 3. Credenziali: Remote Config con il token del metadata server (nessuna chiave).
export REMOTE_CONFIG_PROJECT_ID="$GOOGLE_CLOUD_PROJECT"
REMOTE_CONFIG_ACCESS_TOKEN="$(metadata_token)"
export REMOTE_CONFIG_ACCESS_TOKEN
unset GITHUB_ENV
eval "$(node scripts/load-rc-env.mjs)" || true
unset REMOTE_CONFIG_ACCESS_TOKEN
# Relay spento per costruzione: nessuna di queste variabili deve arrivare ai crawler.
unset JOBS_SOURCE_RELAY_URL JOBS_SOURCE_RELAY_REQUIRED JOBS_SOURCE_RELAY_ID_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
export CRAWLER_GENERATION_TOKEN="${WAVE_NUMERIC_ID}-1"
export DATA_PIPELINE_LEASE_OWNER="cloud-run:crawler-wave:${WAVE_ID}:${GROUP}"
export AI_CACHE_PATH=".cache/jobs-ai-cache.json"
mkdir -p .cache data/translation-cache

if [ "$MODE" = commit ]; then
  [ -n "${GITHUB_PAT:-}" ] || die "GITHUB_PAT assente da Remote Config: nessun crawler parte (modo commit)" 3
  git remote set-url origin "https://x-access-token:${GITHUB_PAT}@github.com/valerielinc-ops/frontaliere-si-o-no.git"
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
release_lease() { [ "$MODE" = commit ] && node scripts/lib/crawler-group-lease.mjs release "$GROUP" || true; }
trap release_lease EXIT

# 6. Membri dovuti (fasce) e lancio con lo stesso launcher dei workflow.
mkdir -p "$STATE_DIR"
node scripts/ci/crawler-wave-plan.mjs --group "$GROUP" --json > "$RUNNER_TEMP/wave-plan-$GROUP.json"
DUE="$(jq -r '.due | join(",")' "$RUNNER_TEMP/wave-plan-$GROUP.json")"
log "membri dovuti: $(jq -r '.due | length' "$RUNNER_TEMP/wave-plan-$GROUP.json") su $(jq -r '(.due | length) + (.skipped | length)' "$RUNNER_TEMP/wave-plan-$GROUP.json") (forzato: $(jq -r '.forced // "no"' "$RUNNER_TEMP/wave-plan-$GROUP.json"))"

RUN_START=$(date +%s)
set +e
/usr/bin/time -v -o "$RUNNER_TEMP/time-$GROUP.txt" \
  node scripts/ci/crawler-group-launcher.mjs run "$GROUP" \
    --mode "$MODE" --wave-id "$WAVE_NUMERIC_ID" --generation-token "$CRAWLER_GENERATION_TOKEN" \
    --state-dir "$RUNNER_TEMP" --due "$DUE" \
    --before-commit 'node scripts/ci/crawler-wave-diff.mjs'
RUN_EXIT=$?
set -e
RUN_SECONDS=$(( $(date +%s) - RUN_START ))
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
  ( cd "$WORK/site" && git status --porcelain --untracked-files=all -- data | awk '{print $2}' | grep -E '^data/(jobs/by-crawler|jobs/expired/by-crawler|jobs-crawler-summaries)/' > "$OUT/changed-paths.txt" || true )
  ( cd "$WORK/site" && tar -czf "$OUT/data.tgz" -T "$OUT/changed-paths.txt" 2>/dev/null || true )
  tar -czf "$OUT/state.tgz" -C "$RUNNER_TEMP" "crawler-generation" 2>/dev/null || true
  cp "$RUNNER_TEMP/wave-plan-$GROUP.json" "$RUNNER_TEMP/time-$GROUP.txt" "$OUT/" 2>/dev/null || true
  printf '{"group":"%s","waveId":"%s","numericId":"%s","siteCommit":"%s","exit":%s,"durationSeconds":%s,"maxRssKb":"%s","cgroupPeakBytes":"%s"}\n' \
    "$GROUP" "$WAVE_ID" "$WAVE_NUMERIC_ID" "$WAVE_SITE_COMMIT" "$RUN_EXIT" "$RUN_SECONDS" "$MAX_RSS_KB" "$CGROUP_PEAK" > "$OUT/result.json"
  for f in data.tgz state.tgz result.json wave-plan-$GROUP.json time-$GROUP.txt due-slugs.txt changed-paths.txt; do
    [ -f "$OUT/$f" ] && gcs_put "$OUT/$f" "shadow/$WAVE_ID/$GROUP/$f" && log "caricato gs://$BUCKET/shadow/$WAVE_ID/$GROUP/$f"
  done
else
  [ -s "$AI_CACHE_PATH" ] && gcs_put "$AI_CACHE_PATH" "cache/jobs-ai-cache.json" application/json || true
  tar -czf "$RUNNER_TEMP/state.tgz" -C "$RUNNER_TEMP" "crawler-generation" 2>/dev/null && gcs_put "$RUNNER_TEMP/state.tgz" "commit-logs/$WAVE_ID/$GROUP/state.tgz" || true
fi

log "fine task: uscita $RUN_EXIT dopo $(( $(date +%s) - START_EPOCH ))s"
exit "$RUN_EXIT"
