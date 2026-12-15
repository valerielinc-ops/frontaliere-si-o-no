#!/bin/bash
# Bootstrap della VM spot `crawler-vm` (Container-Optimized OS). Lanciato dal metadata
# `startup-script` come unita' systemd transiente (`crawler-wave.service`), a ogni avvio:
#   1. scarica da gs://<bucket>/vm/ config.json, run-wave.mjs, report-fault.{sh,mjs};
#   2. fa il pull dell'immagine crawler indicata (per digest) in config.json;
#   3. esegue l'orchestratore nell'immagine stessa, col socket di docker;
#   4. a orchestratore finito (ondata completa, niente da fare o errore) spegne la VM.
# Attributo di istanza `no-shutdown=1`: salta lo spegnimento (debug a mano). Un tetto di 15 ore
# spegne comunque la VM se qualcosa si pianta.
# Mai `set -x`: nessun segreto passa di qui, ma l'abitudine resta.
set -uo pipefail
BUCKET="${CRAWLER_BUCKET:-frontaliere-ticino-crawler}"
STATE=/mnt/stateful_partition/crawler
REGISTRY=europe-west6-docker.pkg.dev
export DOCKER_CONFIG="$STATE/docker-config"
WORK=/var/lib/docker/crawler-work   # /mnt/stateful_partition e' noexec: i task lavorano su una cartella eseguibile
mkdir -p "$STATE/vm" "$WORK" "$DOCKER_CONFIG"
log() { printf '[crawler-vm-boot %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
meta() { curl -fsS -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/$1"; }

finish() {
  local code=$?
  if [ "$(meta instance/attributes/no-shutdown 2>/dev/null)" = 1 ]; then log "no-shutdown=1: VM lasciata accesa (uscita $code)"; exit "$code"; fi
  log "spegnimento (uscita $code)"
  sync
  shutdown -h now
}
trap finish EXIT

token() { meta instance/service-accounts/default/token | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'; }
fetch() { # oggetto destinazione
  local n=0 t
  until t="$(token)" && curl -fsS -H "Authorization: Bearer $t" \
      "https://storage.googleapis.com/storage/v1/b/$BUCKET/o/$(printf '%s' "$1" | sed 's#/#%2F#g')?alt=media" -o "$2"; do
    n=$((n + 1)); [ "$n" -ge 5 ] && return 1; sleep $((n * 10))
  done
}

for f in config.json run-wave.mjs report-fault.sh report-fault.mjs; do
  fetch "vm/$f" "$STATE/vm/$f" || { log "download di vm/$f fallito"; exit 10; }
done
IMAGE="$(sed -n 's/.*"image"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$STATE/vm/config.json" | head -1)"
OVERRIDE_IMAGE="$(meta instance/attributes/wave-overrides 2>/dev/null | sed -n 's/.*"image"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
[ -n "$OVERRIDE_IMAGE" ] && IMAGE="$OVERRIDE_IMAGE"
[ -n "$IMAGE" ] || { log "image assente da config.json"; exit 11; }
log "immagine: $IMAGE"

# Il disco e' persistente: svuota le cartelle di lavoro di un'ondata morta a meta' (spot).
rm -rf "$WORK"; mkdir -p "$WORK"

t="$(token)"
printf '%s' "$t" | docker login -u oauth2accesstoken --password-stdin "https://$REGISTRY" >/dev/null 2>&1 || { log "docker login fallito"; exit 12; }
unset t
n=0
until docker pull --quiet "$IMAGE" >/dev/null; do n=$((n + 1)); [ "$n" -ge 4 ] && { log "docker pull fallito"; exit 13; }; sleep $((n * 20)); done
docker image prune -af --filter "until=168h" >/dev/null 2>&1 || true

log "avvio dell'orchestratore"
timeout --signal=TERM --kill-after=120 54000 docker run --rm --name crawler-orchestrator --network host --init \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$STATE:/state" -v "$WORK:/work-root" \
  -e HOST_STATE="$STATE" -e STATE_DIR=/state -e HOST_WORK="$WORK" -e WORK_ROOT=/work-root -e CRAWLER_BUCKET="$BUCKET" \
  --entrypoint node "$IMAGE" /state/vm/run-wave.mjs
code=$?
log "orchestratore uscito con $code"
exit "$code"
