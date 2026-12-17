#!/usr/bin/env bash
# Costruisce e pubblica l'immagine dei crawler con Cloud Build.
#
#   infra/crawler-runner/build.sh [--print-tag]
#
# Il contesto caricato contiene SOLO i file di infra/crawler-runner/ e i tre file
# di dipendenza del sito (package.json, package-lock.json, .npmrc): il sito e'
# enorme e non va mai spedito a Cloud Build. Tag = primi 12 caratteri dello
# sha256 dei file che entrano nell'immagine (l'immagine non contiene codice del sito).
# Richiede gcloud autenticato sul progetto (CLOUDSDK_CONFIG gia' impostato).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PROJECT="${GCP_PROJECT:-frontaliere-ticino}"
REGION="${GCP_REGION:-europe-west6}"
REPOSITORY="${AR_REPOSITORY:-crawler}"
# Il tag identifica TUTTO cio' che entra nell'immagine: dipendenze, Dockerfile (con il digest della
# base) e i file copiati. Cosi' un tag non viene mai riscritto con un contenuto diverso.
TAG="$(cat "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/.npmrc" "$HERE/Dockerfile" "$HERE/crawler-entry.sh" "$HERE/wave-state.mjs" "$HERE/fs-trace.mjs" "$HERE/runner-gaps.mjs" "$HERE/console-ts.mjs" "$HERE/redact-secrets.mjs" | (shasum -a 256 2>/dev/null || sha256sum) | cut -c1-12)"
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/crawler-runner:$TAG"
if [ "${1:-}" = "--print-tag" ]; then echo "$TAG"; exit 0; fi

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/crawler-runner-ctx.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
cp "$HERE/Dockerfile" "$HERE/crawler-entry.sh" "$HERE/wave-state.mjs" "$HERE/fs-trace.mjs" "$HERE/runner-gaps.mjs" "$HERE/console-ts.mjs" "$HERE/redact-secrets.mjs" "$HERE/.gcloudignore" "$STAGE/"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/.npmrc" "$STAGE/"
echo "contesto: $(du -sk "$STAGE" | cut -f1) KiB, immagine $IMAGE"
gcloud builds submit "$STAGE" --project "$PROJECT" --region "$REGION" --tag "$IMAGE" \
  --machine-type e2-highcpu-8 --timeout 3000s --quiet
gcloud artifacts docker images describe "$IMAGE" --project "$PROJECT" --format='value(image_summary.digest)'
