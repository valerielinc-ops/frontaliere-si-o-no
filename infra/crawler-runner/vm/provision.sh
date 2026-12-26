#!/usr/bin/env bash
# Crea le risorse GCP della VM crawler e allinea il tipo della VM esistente se spenta.
# Richiede un gcloud con poteri sul progetto.
#   CLOUDSDK_CONFIG=... infra/crawler-runner/vm/provision.sh
# Gli Scheduler nascono IN PAUSA: li accende il proprietario con `gcloud scheduler jobs resume`.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
P=frontaliere-ticino
R=europe-west6
# La VM dei crawler sta a Milano. Ritorno a Zurigo (la VM di la' e' stata eliminata il 26-12-2026: lo script la ricrea):
#   CRAWLER_VM_ZONE=europe-west6-a infra/crawler-runner/vm/provision.sh
# ripunta i due Scheduler; non serve ricreare niente.
Z="${CRAWLER_VM_ZONE:-europe-west8-c}"
case "$Z" in
  europe-west6-*) MACHINE=e2-highmem-8 ;;
  *) MACHINE=c3-highmem-8 ;;
esac
VM=crawler-vm
RUNNER_SA="crawler-runner@$P.iam.gserviceaccount.com"
STARTER_SA="crawler-vm-starter@$P.iam.gserviceaccount.com"
ROLE=crawlerVmStarter

# La ricerca deve riuscire: un errore di accesso non equivale a una VM assente.
instance="$(gcloud compute instances list --project=$P --zones=$Z --filter="name=$VM" --format=json)"
instance="$(jq -c --arg name "$VM" '.[] | select(.name == $name)' <<< "$instance")"
if [[ -n "$instance" ]]; then
  machine_type="$(jq -er '.machineType | split("/") | last' <<< "$instance")"
  if [[ "$machine_type" != "$MACHINE" ]]; then
    status="$(jq -er .status <<< "$instance")"
    if [[ "$status" != TERMINATED ]]; then
      printf 'Impossibile migrare %s da %s a %s: stato %s, richiesto TERMINATED.\n' "$VM" "$machine_type" "$MACHINE" "$status" >&2
      exit 1
    fi
    gcloud compute instances set-machine-type "$VM" --project=$P --zone=$Z --machine-type="$MACHINE"
  fi
fi

# 1. Service account che l'Scheduler usa per accendere la VM: SOLO compute.instances.start, SOLO su quell'istanza.
#    Ruolo custom con un unico permesso, legato alla policy dell'ISTANZA (non del progetto): `instanceAdmin.v1`
#    darebbe anche stop/delete/setMetadata/setServiceAccount, cioe' la presa del SA della VM.
gcloud iam service-accounts describe "$STARTER_SA" --project=$P >/dev/null 2>&1 \
  || gcloud iam service-accounts create crawler-vm-starter --project=$P --display-name="Accende crawler-vm (Cloud Scheduler)"
gcloud iam roles describe $ROLE --project=$P >/dev/null 2>&1 \
  || gcloud iam roles create $ROLE --project=$P --title="Crawler VM starter" \
       --description="Solo compute.instances.start; si lega all'istanza crawler-vm" --permissions=compute.instances.start --stage=GA

# 2. La VM: spot, STOP all'interruzione, 8 vCPU e 64 GB (5 gruppi da 9g con CAP 4), COS,
#    disco balanced 50 GB, IP esterno effimero. Scelta motivata nel README.
if [[ -z "$instance" ]]; then
  gcloud compute instances create $VM --project=$P --zone=$Z \
    --machine-type="$MACHINE" --provisioning-model=SPOT --instance-termination-action=STOP --maintenance-policy=TERMINATE \
    --image-family=cos-stable --image-project=cos-cloud --boot-disk-size=50GB --boot-disk-type=pd-balanced \
    --service-account="$RUNNER_SA" --scopes=cloud-platform \
    --metadata=google-logging-enabled=true,block-project-ssh-keys=true \
    --metadata-from-file=startup-script="$HERE/startup-script.sh" \
    --labels=purpose=crawler-wave
fi

# 3. Il solo permesso di accensione, sull'istanza.
gcloud compute instances add-iam-policy-binding $VM --zone=$Z --project=$P \
  --member="serviceAccount:$STARTER_SA" --role="projects/$P/roles/$ROLE" >/dev/null

# 4. Scheduler (IN PAUSA): `start` (09:00 e 21:00 UTC) accende la VM, `retry` (01:00 e 13:00 UTC) la riaccende se l'ondata e' incompleta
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
  if gcloud scheduler jobs describe "$name" --location=$R --project=$P >/dev/null 2>&1; then
    # Esistente: si ripunta solo sulla VM della zona scelta; orario e pausa restano come sono.
    gcloud scheduler jobs update http "$name" --location=$R --project=$P --uri="$START_URI" >/dev/null
    continue
  fi
  gcloud scheduler jobs create http "$name" --location=$R --project=$P --schedule="$cron" --time-zone="$SCHEDULE_TZ" \
    --uri="$START_URI" --http-method=POST --oauth-service-account-email="$STARTER_SA" \
    --oauth-token-scope=https://www.googleapis.com/auth/compute --attempt-deadline=60s \
    --max-retry-attempts=3 --min-backoff=60s --max-backoff=600s
  gcloud scheduler jobs pause "$name" --location=$R --project=$P
done

# 5. Ripiego svizzero: la VM lancia il job `crawler-wave` con override (gruppo e membri respinti dalla rete).
gcloud run jobs add-iam-policy-binding crawler-wave --project=$P --region=$R \
  --member="serviceAccount:$RUNNER_SA" --role=roles/run.jobsExecutorWithOverrides >/dev/null
