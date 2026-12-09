#!/usr/bin/env bash
# Tiene UNA sola chiave viva per famiglia di cache Actions, dopo un salvataggio.
#
# Perche'. Le cache sono immutabili e la loro chiave contiene il digest del
# manifest (jobs-seo-html-<locale>-<digest>-<fingerprint>) o il run id
# (og-jobs-...-<run_id>): ogni deploy ne crea una nuova e le vecchie restano
# fino allo sfratto LRU. Con ~4 GiB a chiave e 4 lingue, il picco di un deploy
# e' 2x il regime e lo sfratto colpisce una chiave che il deploy dopo cerca
# esatta (`Cache not found for input keys: jobs-seo-html-fr-...`, una gamba
# rifa' il render da zero, +1.000-2.000 s).
#
# Contratto (variabili d'ambiente, nessun argomento):
#   PRUNE_PREFIX  prefisso della famiglia, es. `jobs-seo-html-fr-` (deve finire
#                 con `-`, almeno 8 caratteri: mai un prefisso generico)
#   PRUNE_KEEP    chiave esatta appena salvata: l'unica che resta
#   PRUNE_REF     ref della run (`refs/heads/main`): si toccano solo le cache
#                 di quel ref, mai quelle di altri branch o PR
#   GH_REPO, GH_TOKEN  per `gh api` (serve `actions: write`)
#
# Sicurezza. Non cancella NULLA se la chiave da tenere non e' presente sul ref:
# un salvataggio fallito in silenzio (actions/cache/save non fallisce il passo)
# non deve lasciare la lingua senza cache. Esce sempre 0: e' igiene del pool,
# mai un gate di build. Bash 3.2: niente array associativi.
set -uo pipefail

prefix="${PRUNE_PREFIX:-}"
keep="${PRUNE_KEEP:-}"
ref="${PRUNE_REF:-}"

case "$prefix" in
  *-) ;;
  *) echo "::warning::prune-actions-cache: PRUNE_PREFIX '${prefix}' non termina con '-', salto"; exit 0 ;;
esac
if [ "${#prefix}" -lt 8 ] || [[ "$prefix" == *[!A-Za-z0-9._-]* ]]; then
  echo "::warning::prune-actions-cache: PRUNE_PREFIX '${prefix}' non valido, salto"
  exit 0
fi
if [ -z "$keep" ] || [[ "$keep" != "$prefix"* ]]; then
  echo "::warning::prune-actions-cache: la chiave da tenere non e' sotto il prefisso '${prefix}', salto"
  exit 0
fi
if [[ ! "$ref" =~ ^refs/(heads|tags)/.+ ]]; then
  echo "::warning::prune-actions-cache: ref '${ref}' non supportato, salto"
  exit 0
fi

if ! rows="$(gh api --paginate -X GET "repos/${GH_REPO}/actions/caches" \
    -f "key=${prefix}" -f "ref=${ref}" -f per_page=100 \
    --jq '.actions_caches[] | [.id, .key, .size_in_bytes] | @tsv')"; then
  echo "::warning::prune-actions-cache: lettura delle cache '${prefix}*' fallita, non cancello nulla"
  exit 0
fi

found_keep=0
while IFS=$'\t' read -r id key size; do
  [ -n "${id:-}" ] || continue
  [ "$key" = "$keep" ] && found_keep=1
done <<< "$rows"
if [ "$found_keep" -ne 1 ]; then
  echo "::warning title=Cache non potata (${prefix})::la chiave appena salvata '${keep}' non risulta su ${ref}: non cancello le precedenti"
  exit 0
fi

# The HTML manifest publisher uses this to avoid pairing with a missing save.
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'keep_present=true\n' >> "$GITHUB_OUTPUT" || exit 0
fi

deleted=0; freed=0
while IFS=$'\t' read -r id key size; do
  [ -n "${id:-}" ] || continue
  [ "$key" = "$keep" ] && continue
  [[ "$key" == "$prefix"* ]] || continue
  if gh api -X DELETE "repos/${GH_REPO}/actions/caches/${id}" >/dev/null; then
    deleted=$((deleted + 1)); freed=$((freed + size))
    echo "[prune-actions-cache] deleted ${key} ($((size / 1048576)) MiB)"
  else
    echo "::warning::prune-actions-cache: cancellazione di ${key} (id ${id}) fallita"
  fi
done <<< "$rows"

msg="${prefix}* su ${ref}: tenuta ${keep}, cancellate ${deleted} chiavi vecchie, $((freed / 1048576)) MiB liberati"
echo "[prune-actions-cache] ${msg}"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "- prune-actions-cache: ${msg}" >> "$GITHUB_STEP_SUMMARY"
fi
exit 0
