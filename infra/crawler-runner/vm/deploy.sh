#!/usr/bin/env bash
# Pubblica i file della VM in gs://<bucket>/vm/ (la VM li scarica a ogni boot). Cambiare il digest
# dell'immagine, la concorrenza o il modo (shadow|commit) = modificare config.json e rilanciare questo.
#   CLOUDSDK_CONFIG=... infra/crawler-runner/vm/deploy.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUCKET="${CRAWLER_BUCKET:-frontaliere-ticino-crawler}"
for f in boot.sh config.json run-wave.mjs report-fault.sh report-fault.mjs; do
  gcloud storage cp --quiet "$HERE/$f" "gs://$BUCKET/vm/$f"
done
# Il filtro delle credenziali vive una cartella sopra (lo usa anche l'immagine) e sulla VM sta accanto a run-wave.mjs.
gcloud storage cp --quiet "$HERE/../redact-secrets.mjs" "gs://$BUCKET/vm/redact-secrets.mjs"
# Il job Cloud Run `crawler-wave` (ripiego svizzero e lanci mirati) gira con la stessa immagine della VM.
IMAGE="$(jq -er .image "$HERE/config.json")"
gcloud run jobs update crawler-wave --project=frontaliere-ticino --region=europe-west6 --image="$IMAGE" --quiet
echo "pubblicato in gs://$BUCKET/vm/ ($(grep -o '"mode"[^,]*' "$HERE/config.json"))"
