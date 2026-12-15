#!/usr/bin/env bash
# Segnala il guasto di un gruppo che nessun processo ha potuto segnalare (OOM del container,
# timeout del gruppo, uscita dell'entry prima del launcher). Gira nell'immagine crawler, lanciato
# da run-wave.mjs, SOLO in modo commit. Apre la issue con gli stessi titolo, label, priorita' e gate
# di scripts/ci/crawler-wave-report.mjs (buildGroupReport) e lo stesso creatore di issue dei crawler.
# Mai `set -x`: l'ambiente contiene il PAT caricato da Remote Config.
set -euo pipefail
log() { printf '[report-fault %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
[ "${WAVE_MODE:-}" = commit ] || { log "modo ${WAVE_MODE:-?}: nessuna issue"; exit 0; }
[[ "${WAVE_SITE_COMMIT:-}" =~ ^[0-9a-f]{40}$ ]] || { log "SHA del sito assente"; exit 2; }
WORK="$(mktemp -d /tmp/report-fault.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
git clone --filter=blob:none --no-checkout --depth 1 --quiet https://github.com/valerielinc-ops/frontaliere-si-o-no.git site
cd site
git config advice.detachedHead false
git sparse-checkout init --no-cone
printf '%s\n' /scripts /packages /package.json | git sparse-checkout set --no-cone --stdin
git fetch --depth 1 --quiet origin "$WAVE_SITE_COMMIT"
git checkout --detach --quiet "$WAVE_SITE_COMMIT"
ln -s /opt/site-deps/node_modules node_modules
TOKEN="$(curl -fsS -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | jq -r .access_token)"
export REMOTE_CONFIG_PROJECT_ID="${GOOGLE_CLOUD_PROJECT:-frontaliere-ticino}" REMOTE_CONFIG_ACCESS_TOKEN="$TOKEN"
unset GITHUB_ENV
eval "$(node scripts/load-rc-env.mjs)" || true
unset REMOTE_CONFIG_ACCESS_TOKEN TOKEN
[ -n "${GITHUB_PAT:-}" ] || { log "GITHUB_PAT assente da Remote Config: issue NON aperta"; exit 3; }
export GH_TOKEN="$GITHUB_PAT" GH_REPO="valerielinc-ops/frontaliere-si-o-no"
node /state/vm/report-fault.mjs
