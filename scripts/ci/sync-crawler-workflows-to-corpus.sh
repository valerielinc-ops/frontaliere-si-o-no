#!/usr/bin/env bash
set -euo pipefail

site_root=${GITHUB_WORKSPACE:-$(git rev-parse --show-toplevel)}
paused="$(node "$site_root/scripts/ci/lib/corpus-account-pause.mjs" --consolato-sync)"
if [ "$paused" != false ]; then
  echo '::error::legacy crawler workflow transport to the former corpus is paused' >&2
  exit 1
fi

: "${CORPUS_GITHUB_PAT:?CORPUS_GITHUB_PAT is required for the corpus transport}"
: "${GITHUB_SHA:?GITHUB_SHA is required for a deduplicated transport branch}"

target_repo=${CORPUS_REPOSITORY:-$(node "$site_root/scripts/lib/corpus-identity.mjs" fullName)}
target_owner=${target_repo%%/*}
target_name=${target_repo##*/}
target_url=${CRAWLER_SYNC_TARGET_URL:-https://github.com/${target_repo}.git}
branch_prefix=crawler-workflows-lockstep-
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

askpass="$work/askpass.sh"
cat > "$askpass" <<'ASKPASS'
#!/usr/bin/env bash
case "$1" in
  *Username*) printf '%s\n' x-access-token ;;
  *Password*) printf '%s\n' "$CORPUS_GITHUB_PAT" ;;
esac
ASKPASS
chmod 700 "$askpass"
export GIT_ASKPASS="$askpass" GIT_TERMINAL_PROMPT=0 GH_TOKEN="$CORPUS_GITHUB_PAT"

# Un'unica PR aperta e' il segnale di drift. Una run successiva continua quel
# branch; senza PR usa un branch deterministico per il commit sito, rendendo il
# retry della stessa consegna idempotente.
token_actor=$(gh api user --jq .login)
open_json=$(gh pr list --repo "$target_repo" --state open --limit 1000 \
  --json number,headRefName,baseRefName,headRepositoryOwner,headRepository,author,isCrossRepository \
  --jq "map(select(.headRefName | startswith(\"${branch_prefix}\")))")
open_count=$(printf '%s' "$open_json" | EXPECTED_OWNER="$target_owner" EXPECTED_NAME="$target_name" EXPECTED_AUTHOR="$token_actor" node -e '
let s=""; process.stdin.on("data", d => s += d).on("end", () => {
  const rows = JSON.parse(s);
  const valid = rows.filter(p => p.baseRefName === "main" &&
    p.headRepositoryOwner?.login === process.env.EXPECTED_OWNER &&
    p.headRepository?.name === process.env.EXPECTED_NAME &&
    p.author?.login === process.env.EXPECTED_AUTHOR &&
    p.isCrossRepository === false);
  if (valid.length !== rows.length) process.exit(3);
  console.log(valid.length);
})') || {
  echo '::error::crawler transport found a prefix-matching PR with unexpected base, owner, repository or author'
  exit 1
}
if [ "$open_count" -gt 1 ]; then
  echo "::error::found $open_count open crawler transport PRs; refusing to split or overwrite the signal"
  exit 1
fi
open_number=$(printf '%s' "$open_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[0]?.number??""))')
target_branch=$(printf '%s' "$open_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[0]?.headRefName??""))')
if [ -z "$target_branch" ]; then
  target_branch="${branch_prefix}${GITHUB_SHA:0:12}"
fi

git clone --filter=blob:none --no-checkout "$target_url" "$work/corpus"
cd "$work/corpus"
git sparse-checkout init --no-cone
git sparse-checkout set \
  '/.github/workflows/' \
  '/generator/data/crawler-cross-repo-contract.json' \
  '/generator/tests/crawler-cross-repo-artifacts.test.mjs' \
  '/scripts/ci/crawler-generation-observer-selector.mjs' \
  '/scripts/ci/lib/canonical-json-digest.mjs' \
  '/scripts/ci/lib/crawler-generation-group-ids.mjs' \
  '/scripts/ci/lib/crawler-generation-observer-report.mjs' \
  '/scripts/ci/lib/crawler-generation-token.mjs' \
  '/scripts/ci/lib/github-actions-read-client.mjs' \
  '/scripts/ci/loop-sync-manifest.json' \
  '/scripts/ci/translate-queue-recovery.mjs'
git checkout main
git config user.name 'Valerie Linc'
git config user.email 'valerielinc@gmail.com'

remote_branch_exists=false
superseded_number=''
if git ls-remote --exit-code --heads origin "$target_branch" >/dev/null 2>&1; then
  remote_branch_exists=true
  git fetch origin "$target_branch:refs/remotes/origin/$target_branch"
  git checkout -b "$target_branch" "origin/$target_branch"
  if ! git merge --no-edit origin/main; then
    # La consegna e' derivata: il preparatore la rigenera per intero dalle
    # sorgenti del sito sopra main del corpus. Un conflitto con main
    # (tipicamente `loop-sync-manifest.json`, che il corpus aggiorna da se')
    # fermava ogni consegna successiva per sempre: `set -e` usciva qui a ogni
    # run e la PR restava `has-conflicts` (corpus #2008, run 36798107355).
    # Si rigenera su una branch NUOVA nata da main — mai un force-push sulla
    # vecchia — e la PR in conflitto viene chiusa come superata prima di
    # aprire quella nuova, cosi' resta una sola PR di trasporto aperta.
    git merge --abort || true
    superseded_number="$open_number"
    superseded_branch="$target_branch"
    target_branch="${branch_prefix}${GITHUB_SHA:0:12}"
    if [ "$target_branch" = "$superseded_branch" ]; then
      target_branch="${target_branch}-rebuilt"
    fi
    if git ls-remote --exit-code --heads origin "$target_branch" >/dev/null 2>&1; then
      echo "::error::branch di rigenerazione $target_branch gia' presente sul corpus: niente sovrascrittura"
      exit 1
    fi
    echo "::warning::branch di trasporto $superseded_branch in conflitto con main del corpus: rigenero la consegna su $target_branch da origin/main."
    git checkout -b "$target_branch" origin/main
    remote_branch_exists=false
    open_number=''
  fi
else
  git checkout -b "$target_branch"
fi

# Chiude la PR di trasporto superata dalla rigenerazione (solo se ce n'era una).
close_superseded_transport_pr() {
  local reason="$1"
  [ -n "$superseded_number" ] || return 0
  gh pr close "$superseded_number" --repo "$target_repo" --delete-branch --comment "$reason"
}

# Guardia di consegna: dopo la copia, l'artifact `translate-pending.yml` nel
# checkout del corpus deve coincidere con quello dichiarato dal contratto e
# contenere i gate richiesti. Una consegna verde non lascia un mirror stantio.
assert_translate_pending_artifact() {
  node "$site_root/scripts/ci/translate-watchdog-pin.mjs" \
    --assert-artifact "$site_root/.github/corpus-workflows" "$PWD"
}

# Il corpus tiene un pin sul blob di `translate-pending.yml` nel runtime del suo
# watchdog (`TARGET_WORKFLOW_BLOB_SHA`). Il pin si rinfresca nello stesso commit
# della consegna, ma solo se era coerente col workflow che il corpus aveva prima
# (branch di trasporto o main): i due blob si leggono PRIMA che il preparatore
# sovrascriva il file.
watchdog_runtime=scripts/ci/translate-queue-recovery.mjs
translate_workflow=.github/workflows/translate-pending.yml
pin_state="$work/watchdog-pin"
branch_translate_blob=$(git rev-parse -q --verify "HEAD:$translate_workflow" || true)
main_translate_blob=$(git rev-parse -q --verify "origin/main:$translate_workflow" || true)

node "$site_root/scripts/ci/prepare-crawler-workflow-corpus-sync.mjs" \
  "$site_root/.github/corpus-workflows" "$PWD"
assert_translate_pending_artifact
node "$site_root/scripts/ci/translate-watchdog-pin.mjs" \
  --refresh "$PWD" "$pin_state" "$branch_translate_blob" "$main_translate_blob"
pin_status=$(cat "$pin_state/status")
git show origin/main:scripts/ci/loop-sync-manifest.json | \
  node "$site_root/scripts/ci/prepare-crawler-workflow-corpus-sync.mjs" \
    --assert-manifest-delta "$PWD/scripts/ci/loop-sync-manifest.json" "$PWD/$watchdog_runtime"
if [ -f "$watchdog_runtime" ]; then
  git add -- "$watchdog_runtime"
fi
git add -- \
  .github/workflows/crawler-group-*.yml \
  .github/workflows/crawler-generation-observer-shadow.yml \
  .github/workflows/translate-pending.yml \
  generator/data/crawler-cross-repo-contract.json \
  generator/tests/crawler-cross-repo-artifacts.test.mjs \
  scripts/ci/crawler-generation-observer-selector.mjs \
  scripts/ci/lib/canonical-json-digest.mjs \
  scripts/ci/lib/crawler-generation-group-ids.mjs \
  scripts/ci/lib/crawler-generation-observer-report.mjs \
  scripts/ci/lib/crawler-generation-token.mjs \
  scripts/ci/lib/github-actions-read-client.mjs \
  scripts/ci/loop-sync-manifest.json

expected_transport_paths=$(node - "$PWD/generator/data/crawler-cross-repo-contract.json" <<'NODE'
const fs = require('node:fs');
const contract = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const paths = [
  ...contract.artifacts.map(({ file }) => `.github/workflows/${file}`),
  ...contract.observers.map(({ target }) => target),
  'generator/data/crawler-cross-repo-contract.json',
  'scripts/ci/loop-sync-manifest.json',
  // Solo la riga del pin: lo impone `--describe` sul delta completo.
  'scripts/ci/translate-queue-recovery.mjs',
];
process.stdout.write(paths.join('\n'));
NODE
)

assert_transport_paths() {
  local bad
  bad=$(git diff "$@" --name-only | EXPECTED_TRANSPORT_PATHS="$expected_transport_paths" node -e '
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const expected = new Set((process.env.EXPECTED_TRANSPORT_PATHS ?? "").split("\n").filter(Boolean));
  const bad = input.split(/\r?\n/).filter(Boolean).filter((file) => !expected.has(file));
  process.stdout.write(bad.join("\n"));
  process.exitCode = bad.length > 0 ? 1 : 0;
});
' || true)
  if [ -n "$bad" ]; then
    echo '::error::crawler transport staged a path outside the contract allowlist'
    printf '%s\n' "$bad" | sed 's/^/  offending: /'
    exit 1
  fi
}

assert_transport_paths --cached
deleted=$(git diff --cached --diff-filter=D --name-only)
if [ -n "$deleted" ]; then
  echo '::error::crawler transport refuses artifact deletion; source may be truncated'
  printf '%s\n' "$deleted" | sed 's/^/  deleting: /'
  exit 1
fi

if ! git diff --cached --quiet; then
  if [ "$pin_status" = refreshed ]; then
    git commit -m "Lockstep crawler workflows with frontaliere-si-o-no@${GITHUB_SHA:0:8}" \
      -m "Refresh translate watchdog pin (TARGET_WORKFLOW_BLOB_SHA) to the delivered translate-pending.yml."
  else
    git commit -m "Lockstep crawler workflows with frontaliere-si-o-no@${GITHUB_SHA:0:8}"
  fi
else
  echo 'Delivery commit already exists on the remote branch; ensuring its PR after a prior partial failure.'
fi

# Il guard decisivo è sull'INTERO delta della branch, non solo sullo staged di
# questa run: una branch orfana/PR preesistente non può contrabbandare file che
# il preparatore di oggi non ha toccato. Il test dedicato è un observer hashato
# e trasportato; nessun altro path corpus è ammesso. L'unico file corpus-only
# nell'allowlist è il runtime del watchdog translate, e solo per la riga del
# suo pin: `--describe` fallisce se il delta della branch contiene altro.
assert_transport_paths origin/main...HEAD
if git show "origin/main:$watchdog_runtime" > "$pin_state/base-runtime.mjs" 2>/dev/null; then
  :
else
  rm -f "$pin_state/base-runtime.mjs"
fi
node "$site_root/scripts/ci/translate-watchdog-pin.mjs" --describe "$PWD" "$pin_state"
full_deleted=$(git diff --diff-filter=D --name-only origin/main...HEAD)
if [ -n "$full_deleted" ]; then
  echo '::error::crawler transport branch contains deletions in its complete delta'
  printf '%s\n' "$full_deleted" | sed 's/^/  deleting: /'
  exit 1
fi

# Il no-op arriva soltanto DOPO il guard completo: una branch con payload già
# allineato ma un file estraneo non può sfruttare questa uscita per restare verde.
if git diff --quiet origin/main...HEAD; then
  echo 'Crawler workflow corpus transport already in sync on main.'
  # main contiene gia' tutto: una PR in conflitto non ha piu' niente da
  # consegnare e resterebbe aperta per sempre.
  close_superseded_transport_pr "♻️ Trasporto crawler gia' allineato su \`main\`: questa PR era in conflitto con main e, rigenerata, non porta piu' alcun delta. Chiusa dal sync del sito (zero-Claude)."
  exit 0
fi

# Solo dopo aver validato l'intero delta locale. Una branch remota contaminata
# viene quindi rifiutata senza mutare né la branch né la PR esistente.
if [ "$remote_branch_exists" = false ] || ! git diff --quiet "origin/$target_branch" HEAD; then
  git push -u origin "HEAD:$target_branch"
else
  echo 'Remote delivery branch already contains this commit; ensuring its PR.'
fi

body="$work/pr-body.md"
cat > "$body" <<'BODY'
## Implementato

- in questa PR: aggiorna esclusivamente i file di trasporto effettivamente presenti nel diff della branch; l'allowlist fail-closed impedisce di includere gemelli già allineati o path estranei.
- in questa PR: la branch di consegna viene aggiornata senza push su `main`; test, review automatica e auto-merge `## LGTM` del corpus restano obbligatori prima che la schedulazione cambi.
BODY
# Riga calcolata sul delta della branch, non su questa run: resta nel body
# anche quando la PR viene aperta da un retry successivo al commit.
cat "$pin_state/implemented.md" >> "$body"
cat >> "$body" <<'BODY'

## Non implementato (ancora)

- in questa PR, per scelta: nessun dato del corpus, engine o host viene copiato; il trasporto resta limitato ai file elencati dal diff e validati dall'allowlist. **Motivo:** questo job trasferisce solo gli artifact di workflow autorizzati e non altera il runtime del corpus, salvo la sola riga del pin `TARGET_WORKFLOW_BLOB_SHA` del watchdog translate quando dichiarata sopra. **Prossimo passo:** mantenere l'allowlist aggiornata quando cambia il contratto di trasporto.
- blocked: il ciclo autonomo del corpus deve completare la review della HEAD e apporre `## LGTM`; fino ad allora non è autorizzato alcun merge diretto o manuale.
BODY
cat "$pin_state/pending.md" >> "$body"

set +e
node "$site_root/scripts/ci/pr-body-check-gate.mjs" --body-file "$body"
gate_status=$?
set -e
if [ "$gate_status" -eq 2 ]; then
  echo '::error::crawler transport body PR non conforme; scrittura bloccata'
  exit 2
elif [ "$gate_status" -ne 0 ]; then
  echo "::error::crawler transport body PR non verificabile (gate exit $gate_status); branch gia' pushato, nessuna PR scritta"
  exit "$gate_status"
fi

# Prima della PR nuova: con due PR di trasporto aperte il run successivo si
# rifiuta di proseguire («refusing to split»). Se la create fallisce, il run
# dopo trova la branch rigenerata e la recupera come orfana.
close_superseded_transport_pr "♻️ Superata: questa PR di trasporto era in conflitto con \`main\` del corpus. La consegna e' stata rigenerata da \`main\` su \`$target_branch\` in una PR nuova. Chiusa dal sync del sito (zero-Claude)."

head_ref=$(git rev-parse --abbrev-ref HEAD)
if [ -n "$open_number" ]; then
  # Non riscrivere il body: review finding, Closes e contesto aggiunti dopo la
  # creazione appartengono all'orchestratore e devono sopravvivere agli schedule.
  # Fanno eccezione le sole sezioni delimitate del pin, che descrivono il diff
  # di QUESTA consegna: un ritrasporto che cambia il pin le deve seguire
  # (corpus PR 2066: body col pin `bb1c1e69…`, diff con `befa1307…`).
  echo "Crawler workflow transport PR #$open_number already open; branch updated, body kept except its watchdog pin sections."
  current_body="$work/pr-body-current.md"
  updated_body="$work/pr-body-updated.md"
  if ! gh pr view "$open_number" --repo "$target_repo" --json body --jq .body > "$current_body"; then
    # exit 1 per scelta, come il ramo di creazione: il workflow ritenta e la
    # consegna e' idempotente; un warning lascerebbe il body col pin vecchio.
    echo "::error::gh pr view #$open_number fallito; branch gia' pushato, sezioni del pin nel body non verificate"
    exit 1
  fi
  if ! node "$site_root/scripts/ci/translate-watchdog-pin.mjs" \
    --update-body "$current_body" "$pin_state" "$updated_body"; then
    echo "::warning::body della PR di trasporto #$open_number senza una collocazione univoca per la riga del pin; body lasciato invariato"
  elif [ -f "$updated_body" ]; then
    set +e
    node "$site_root/scripts/ci/pr-body-check-gate.mjs" --body-file "$updated_body"
    update_gate_status=$?
    set -e
    if [ "$update_gate_status" -ne 0 ]; then
      echo "::warning::body aggiornato della PR di trasporto #$open_number rifiutato dal gate (exit $update_gate_status); body lasciato invariato"
    elif ! gh pr edit "$open_number" --repo "$target_repo" --body-file "$updated_body"; then
      echo "::error::gh pr edit #$open_number fallito; branch gia' pushato, body col pin precedente"
      exit 1
    fi
  fi
else
  if ! gh pr create --repo "$target_repo" --base main --head "$head_ref" \
    --title 'Lockstep crawler workflows with the site' --body-file "$body"; then
    echo "::error::gh pr create non ha risposto; il branch crawler e' gia' pushato, nessun body PR scritto"
    exit 1
  fi
fi

# Ultimo passo, a consegna e PR garantite: un pin non rinfrescabile lascia la
# PR del corpus rossa per un motivo che richiede una revisione umana del
# runtime. Il job del sito non lo dichiara verde: fallisce col titolo stabile.
node "$site_root/scripts/ci/translate-watchdog-pin.mjs" --fail-if-unrefreshable "$pin_state"
