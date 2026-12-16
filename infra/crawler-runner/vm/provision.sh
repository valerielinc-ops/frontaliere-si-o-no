#!/usr/bin/env bash
# Crea le risorse GCP della VM crawler (una tantum; registro di cio' che esiste). Solo creazioni:
# nessuna risorsa esistente viene modificata o cancellata. Richiede un gcloud con poteri sul progetto.
#   CLOUDSDK_CONFIG=... infra/crawler-runner/vm/provision.sh
# Gli Scheduler nascono IN PAUSA: li accende il proprietario con `gcloud scheduler jobs resume`.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
P=frontaliere-ticino
R=europe-west6
Z=europe-west6-a
VM=crawler-vm
RUNNER_SA="crawler-runner@$P.iam.gserviceaccount.com"
STARTER_SA="crawler-vm-starter@$P.iam.gserviceaccount.com"
ROLE=crawlerVmStarter

# 1. Service account che l'Scheduler usa per accendere la VM: SOLO compute.instances.start, SOLO su quell'istanza.
#    Ruolo custom con un unico permesso, legato alla policy dell'ISTANZA (non del progetto): `instanceAdmin.v1`
#    darebbe anche stop/delete/setMetadata/setServiceAccount, cioe' la presa del SA della VM.
gcloud iam service-accounts describe "$STARTER_SA" --project=$P >/dev/null 2>&1 \
  || gcloud iam service-accounts create crawler-vm-starter --project=$P --display-name="Accende crawler-vm (Cloud Scheduler)"
gcloud iam roles describe $ROLE --project=$P >/dev/null 2>&1 \
  || gcloud iam roles create $ROLE --project=$P --title="Crawler VM starter" \
       --description="Solo compute.instances.start; si lega all'istanza crawler-vm" --permissions=compute.instances.start --stage=GA

# 2. La VM: spot, STOP all'interruzione, e2-highmem-4 (32 GB: 3 gruppi da 7g a parallelismo 8), COS,
#    disco balanced 50 GB, IP esterno effimero. Scelta motivata nel README (misure del 15-12).
gcloud compute instances describe $VM --zone=$Z --project=$P >/dev/null 2>&1 || \
gcloud compute instances create $VM --project=$P --zone=$Z \
  --machine-type=e2-highmem-4 --provisioning-model=SPOT --instance-termination-action=STOP --maintenance-policy=TERMINATE \
  --image-family=cos-stable --image-project=cos-cloud --boot-disk-size=50GB --boot-disk-type=pd-balanced \
  --service-account="$RUNNER_SA" --scopes=cloud-platform \
  --metadata=google-logging-enabled=true,block-project-ssh-keys=true \
  --metadata-from-file=startup-script="$HERE/startup-script.sh" \
  --labels=purpose=crawler-wave

# 3. Il solo permesso di accensione, sull'istanza.
gcloud compute instances add-iam-policy-binding $VM --zone=$Z --project=$P \
  --member="serviceAccount:$STARTER_SA" --role="projects/$P/roles/$ROLE" >/dev/null

# 4. Scheduler (IN PAUSA): `start` (21:00 UTC) accende la VM, `retry` (01:00 UTC) la riaccende se l'ondata e' incompleta
#    (spot interrotto). Il retry e' innocuo a ondata completa: la VM parte, lo vede e si spegne.
#    Gli orari stanno in UN solo file, schedule.json: lo legge anche il piano dei Mac residenziali
#    (scripts/lib/workday-wave-store.mjs) per sapere a che ora parte la prossima ondata.
SCHEDULE="$HERE/schedule.json"
SCHEDULE_TZ="$(jq -er .timeZone "$SCHEDULE")"
SCHEDULE_START="$(jq -er .start "$SCHEDULE")"
SCHEDULE_RETRY="$(jq -er .retry "$SCHEDULE")"
START_URI="https://compute.googleapis.com/compute/v1/projects/$P/zones/$Z/instances/$VM/start"
for spec in "crawler-vm-start|$SCHEDULE_START" "crawler-vm-retry|$SCHEDULE_RETRY"; do
  name="${spec%%|*}"; cron="${spec#*|}"
  gcloud scheduler jobs describe "$name" --location=$R --project=$P >/dev/null 2>&1 && continue
  gcloud scheduler jobs create http "$name" --location=$R --project=$P --schedule="$cron" --time-zone="$SCHEDULE_TZ" \
    --uri="$START_URI" --http-method=POST --oauth-service-account-email="$STARTER_SA" \
    --oauth-token-scope=https://www.googleapis.com/auth/compute --attempt-deadline=60s \
    --max-retry-attempts=3 --min-backoff=60s --max-backoff=600s
  gcloud scheduler jobs pause "$name" --location=$R --project=$P
done
