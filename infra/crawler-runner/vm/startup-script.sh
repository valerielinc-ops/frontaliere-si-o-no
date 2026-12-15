#!/bin/bash
# Metadata `startup-script` di crawler-vm: scarica boot.sh dal bucket e lo lancia come unita'
# systemd transiente (`crawler-wave.service`), cosi' lo startup-script termina subito e il lavoro
# di ore non dipende da `google-startup-scripts.service`.
set -u
BUCKET=frontaliere-ticino-crawler
STATE=/mnt/stateful_partition/crawler
mkdir -p "$STATE/vm"
T="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')"
curl -fsS -H "Authorization: Bearer $T" "https://storage.googleapis.com/storage/v1/b/$BUCKET/o/vm%2Fboot.sh?alt=media" -o "$STATE/vm/boot.sh" || exit 1
systemctl reset-failed crawler-wave.service 2>/dev/null || true
systemd-run --unit=crawler-wave --description="Ondata crawler (crawler-vm)" --property=TimeoutStartSec=infinity /bin/bash "$STATE/vm/boot.sh"
