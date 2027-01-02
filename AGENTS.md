# Project Agent Instructions

Iniettato in ogni sessione agent: qui stanno le regole e i fatti che non si
ricavano dal codice, ciascuno con il suo perché. Dettagli e storia sono nei docs
elencati in fondo, da leggere quando servono.

## Non-Negotiables

1. Mai abbassare quality threshold/test tolerance/validation/SEO gate per far passare una build: correggi la causa. Un gate che misura male (regex, popolazione o campione non rappresentativi) si corregge nella misura, senza spostare la soglia.
   - Eccezione del proprietario (2026-08-20): `post-deploy-validate-dist.yml` giudica un `dist/` riassemblato dagli shard, con pagine storiche emesse da codice che non esiste più. Solo lì il contratto è «l'emissione si è rotta?» e si misura un tasso sul corpus. `tests.yml`, `validate-dist-source`, sicurezza e correttezza del documento restano a tolleranza zero.
   - Seconda eccezione (2026-08-25, VISION.md D9/#5983): un gate SEO nice-to-have resta advisory quando il valore migliora la baseline; non eseguire `npm run audit:*:rebaseline` solo per un miglioramento. Dati e markup richiesti da Google e ogni regressione (`current > baseline`) restano root-cause-first.
2. Mai trasformare un errore in warning per sbloccare un deploy.
   - Nessun tetto di peso pagina (2026-11-15): niente budget, soglie, warning, throw o guard sul peso in byte, niente `audit:page-weight` né `pageWeightBudgets`.
3. Lo structured data delle pagine offerta include in ogni locale `baseSalary`, `postalCode`, `streetAddress`, `title`, `description`, `datePosted`, `hiringOrganization.name`, `jobLocation` ed `employmentType`, perché Google scarta le offerte incomplete. Se la fonte manca usa un default sicuro, senza togliere il controllo. Parser e runner crawler passano dal gate a ratchet `scripts/ci/check-parser-contract.mjs` (eccezione `// parser-contract-ok R<n>: <motivo>`).
4. Mai accettare thin content indicizzato sotto le 50 parole: penalizza il dominio intero.
5. Un test rosso ha ragione finché non dimostri il contrario.
6. Correggi la classe del bug, non il singolo file, senza refactor o astrazioni speculative. Per regex, replace, guard, floor, soglie e selettori verifica i sibling funnel-critical (`scripts/update-*.mjs`, `build-plugins/**`, `services/seoService.ts`) con `node scripts/ci/check-sibling-patterns.mjs` e a mano: `scripts/ci/sibling-check-gate.mjs` blocca `gh pr create` finché ogni candidato è corretto o marcato falso positivo in `## Non implementato`. Un ramo funnel-critical nuovo dimostra il discriminatore di dominio prima di classificare o instradare (`length`, status, shape o match parziale da soli non bastano). Un dato primario assente o ambiguo resta `unknown`: niente fallback generici (`first-match`, `substring`, campo vicino). Dettaglio: `docs/AGENTS-HISTORY.md#sibling-pattern-fix`.
7. Mai disabilitare AdSense Auto Ads (anchor, in-page, vignette) in nessuna forma: globale, per route, gating del loader, `enable_page_level_ads:false`, meta opt-out. Valgono circa il 95% dei ricavi. Un problema di CLS o di layout causato dagli annunci si risolve riservando spazio (`min-height`, `aspect-ratio`, `contain: layout`, placeholder `<ins>` a dimensioni fisse, `width`/`height` su immagini e font).
8. «Fatto» significa completezza totale, non il merge della prima PR: chiudi quando `## Non implementato (ancora)` è «Nessuno» e lo scope è live. Il residuo continua nella stessa PR o in PR concatenate; «out of scope» vale solo per un task diverso. Gli stati letterali chiudenti sono `in questa PR`, `PR concatenata #N`, `per scelta`, `by construction`, `falso positivo`, `blocked: decisione del proprietario` (anche `blocked: owner decision`) e `blocked: <causa esterna reale>`. `PR concatenata` senza `#N` e `non è un falso positivo` non chiudono. Gli stati decisionali vogliono nello stesso bullet `**Motivo:** <causa concreta>. **Prossimo passo:** <azione concreta>.`; `blocked: <causa tecnica>` lascia il task **non chiuso** (vedi `## Build And Test`, «Blocker ≠ stallo»). Per il reviewer un residuo senza stato, piano o motivo è 🔴 (`REVIEW.md`).
9. Esperimenti solo con Firebase: A/B test, flag e varianti via Remote Config e Analytics. Niente nuovi flag, SDK o eventi PostHog: l'esistente è storico e non si estende senza una decisione del proprietario.
10. Le decisioni del proprietario sono append-only: non modificare né cancellare righe di `DECISIONS.md` e non rovesciarne codice o test senza una sua nuova istruzione datata; se una decisione ti sembra rischiosa, segnalala. Tripwire `tests/owner-decisions-protected.test.ts`.

## Privacy

- Pre-commit PII scan e controllo PII del messaggio di commit. Nei checkout locali e worktree usa la blocklist non tracciata del clone. Risolvi il path con Git: `BL="$(git rev-parse --git-path info/pii-blocklist.txt)"; test -f "$BL"`. In un linked worktree `.git` è un file, quindi il percorso letterale `.git/info/pii-blocklist.txt` non esiste anche quando la blocklist c'è. Se manca o non è leggibile, il commit si ferma.
  - Scansiona il diff staged e il file del messaggio con semantica `grep -iE -f`. Il hook non stampa le righe corrispondenti. Con un match interrompi e sanifica prima di riprovare.
  - Nei runner CI la blocklist privata non viene copiata, caricata come secret o scritta nei log. I hook usano controlli generici per path assoluti della home, indirizzi dei provider email personali comuni e numeri mobili italiani e svizzeri. Non riconoscono nomi di persona né indirizzi su domini personalizzati: il controllo locale con blocklist resta completo.
- Mai committare path assoluti della home (`/Users/<chiunque>/...`): usa path relativi, `$HOME`, `~`, `git rev-parse --show-toplevel` o l'env.
- Mai email personali hard-coded in codice, config o dati: usa l'env (`process.env.*`).
- Una stringa dubbia nel diff si chiede all'utente.

## Workflow

### Costo dei workflow PR

- Una richiesta di evidenza su una HEAD vale per quella prova: non diventa un trigger `pull_request` permanente. Benchmark, repair lane e workload LLM che possono superare 120 minuti restano `workflow_dispatch` manuali, con la SHA da misurare indicata esplicitamente.
- Ogni job attivato da `pull_request` o `pull_request_target` dichiara `timeout-minutes` e non supera 120. L'unica eccezione è il job richiesto `.github/workflows/tests.yml:vitest`. Lo verifica `tests/workflow-timeout-contract.test.ts`.

### Contratto comune del PR body

`.github/pull_request_template.md`, questo documento e `ISSUES.md` condividono la
superficie di `scripts/lib/pr-body-sections-check.mjs`: `## Implementato` nomina
solo il diff, `## Non implementato (ancora)` usa gli stati di #8 o `Nessuno`, e
`falso positivo` è negation-aware (`non è un falso positivo` resta dovuto).
Prima della PR scrivi il body su file, poi `node scripts/lib/pr-body-generator-contract.mjs
--closing-ref` e `node scripts/ci/pr-body-check-gate.mjs --body-file <file>`.
`Closes #N` = issue ordinaria; `Addresses #N` = aggregata o monitor-owned; bucket
daily = un `Follow-up item: FU-YYYY-MM-DD-NNN`. Per issue obsolete `Supersedes #N`.
Una keyword per riga, mai nel messaggio di commit, mai body inline.

### Worktree, PR e merge

- Lavora sempre in un worktree basato su `origin/main` (`git fetch origin main`, poi `git worktree add -b <branch> <path> origin/main`), sparse come in `docs/LOCAL-DEV.md#sparse-worktrees-for-agent--multiagent-sessions`: il checkout locale di `main` è condiviso, spesso sporco o indietro, e serve solo per leggere. La verità è `git show origin/main:<file>`; i file sporchi nel checkout locale sono lavoro di altri. Niente `--depth` o `--filter` per un worktree: rompono il push.
- Agenti paralleli e subagenti lavorano ciascuno nel proprio worktree.
- A task riuscito: commit, push, PR, attesa del merge, poi rimozione di worktree e branch locale (`delete_branch_on_merge` cancella già il branch remoto). Prima di chiudere il task esegui `node scripts/prune-merged-worktrees.mjs` in dry-run e poi con `--apply`. Dettaglio: `docs/AGENTS-HISTORY.md#worktree-branch-leak`.
- Il body della PR segue il contratto comune e `REVIEW.md`, verificato contro il diff prima di `gh pr create`.
- Il workflow required `tests.yml` esegue sulla stessa HEAD source gates, typecheck, test correlati/Vitest e la review Codex; con la HEAD approvata il job `post-review` abilita il native auto-merge di GitHub. La catena di autorebase, retry e rescuer è in `docs/CI-CD-PIPELINE.md`. Nessun merge manuale: aspetta `MERGED`, verifica il risultato, poi pulisci. Un `🔴 Important` o un review gate senza approvazione tiene ferma la PR.
- Per attendere una PR, dalla root del workspace: `bin/gh-frontaliere events subscribe --repo valerielinc-ops/frontaliere-si-o-no --resource pull_request --number <N> --wait-for merged,closed,failed,reviewed --agent-id <id>` (`reviewed` sveglia anche sul 🔴) e un solo `bin/gh-frontaliere events listen <id>`. Il polling (`gh pr view`, `gh run view`, `gh pr checks`) consuma la quota condivisa. Dettaglio: `docs/AGENTS-HISTORY.md#active-pr-watch`.
- Non mergiare `main` nel branch per profilassi: ogni merge crea una HEAD nuova e costa un altro giro di CI (mediana ~13 min), mentre `tests.yml` gira già sul merge ref. Mergi `main` solo con un conflitto reale, cioè quando `git fetch origin main && git merge-tree --write-tree origin/main HEAD` esce 1. Mentre lo risolvi tieni la label `agent:resolving-conflict` (lock di 60 minuti) e toglila alla fine. Storia: `docs/AGENTS-HISTORY.md#workflow-validation-drift`.
- Un check o un deploy rosso dopo il merge si corregge con un worktree, una PR e un nuovo merge, mai con un commit diretto su `main`.
- Hook e script che fanno rete hanno lock single-flight e timeout (`scripts/lib/single-flight-lock.mjs`), perché più sessioni li lanciano insieme.
- `git push` lento o con un pack enorme indica manutenzione del clone, non la rete: `docs/LOCAL-DEV.md#git-push-timeout--huge-pack-for-a-tiny-diff`. Su un clone shallow: `docs/LOCAL-DEV.md#git-push-hangs-on-a-shallow-clone-thin-pack-delta-search`.
- Operazioni GitHub solo con `gh`.
- Mai `send-newsletter.mjs --send` in locale, perché invia agli iscritti veri: usa `--preview` o `--test --target-email <email>`.
- Un workflow Actions nuovo si prova live su `main` dopo il merge: `gh workflow run <workflow>.yml --ref main`.
- E2E con Playwright CLI o Codex Browser. Con Playwright MCP salva gli artifact in `$CLAUDE_JOB_DIR/tmp` o nella radice del worktree, servi le pagine via http e fai un `browser_snapshot` fresco prima di cliccare su una pagina dinamica.
- Niente build complete in locale: vanno in OOM. Si validano in GitHub Actions.

### Checkpoint e test del fixer

Dopo il fix issue-fix crea subito `wip(issue-N): checkpoint pre-test`; niente push
o `gh pr create` prima del diff gate. Esegui una volta `npx vitest run <path/glob pertinente>`;
se fallisce, ripeti solo il test fallito con `-t` e riesegui lo scoped test.
Assembly solo se il diff lo richiede; niente suite intera o typecheck globale per
un fix documentale.

## Post-merge feedback handling

- Il reviewer posta 🔴/🟡/❓ nel body della review. 🔴 Important blocca il merge (l'auto-merge richiede `## LGTM`): correggi con un nuovo commit sullo stesso branch e la review riparte da sola.
- 🟡 e ❓ non si ignorano: dopo il merge `post-merge-followup.yml` li triagia insieme a `## Non implementato` e apre le issue `follow-up` (contratto in `FOLLOWUP.md`). Un nit solo stilistico e non funnel-critical si chiude con una risposta inline «deferred — non funnel-critical».
- A inizio task, se tocchi un'area correlata, controlla `gh issue list --label follow-up --state open` e collega l'issue nel body (`Closes #N`) oppure aggiornala con la motivazione.
- Le voci `- [ ]` del test plan non verificabili prima del merge si spuntano dopo la verifica live o diventano issue follow-up.

## Auth automazioni & frugalità quota

- I workflow agentici `tests`, `issue-fix` e `post-merge-followup` usano Codex con l'abbonamento, tramite il solo secret `CODEX_AUTH_JSON`: costo API zero. Non aggiungere `ANTHROPIC_API_KEY` o `CLAUDE_CODE_OAUTH_TOKEN` ai workflow agentici. Unica eccezione approvata (#4495): l'ultimo gradino di fallback di `functions/src/codexFallback.js`, che usa lo stesso login senza mai rinfrescarlo, perché il refresh token è monouso e condiviso con la CI (lo rinnova solo `codex-auth-rotate.yml`).
- La quota Codex è condivisa tra CI, generazione degli articoli e sessioni interattive del proprietario: un burst di run CI la esaurisce per tutti. Si risparmia riducendo il numero di invocazioni per architettura (triage deterministico, dedup delle issue a monte, follow-up aggregati), mai abbassando i max-turns di `tests`, `issue-fix` e `post-merge-followup`, che troncherebbero gli step obbligatori (`error_max_turns`, #838).

## Issue automation (loop autonomo)

- Pipeline: monitor → issue → `issue-triage` deterministico (zero agente) → `issue-fix` (Codex: fix e PR) → `tests.yml` → native auto-merge → deploy → `post-merge-followup`. Contratto completo in `ISSUES.md` e `FOLLOWUP.md`.
- Il routing abilita ogni categoria (DECISIONS.md 2026-09-24, «Nessun veto sul ciclo autonomo»): domini sensibili, control-plane e `needs-human` sono evidenza e non fermano il routing, perché la supervisione è la PR (test, review, `## LGTM`, HEAD esatta). Niente domande al proprietario: l'agente decide con la direttiva «non perdere pagine SEO, revenue o utenti» e documenta la scelta nella PR.
- I monitor deduplicano a monte con `scripts/lib/github-issue-creator.mjs` e un titolo stabile (niente run number o timestamp nei primi 60 caratteri): un'issue doppia costa un giro di fix.
- Il passaggio triage → fix richiede il token dell'App o il PAT: una label messa con `GITHUB_TOKEN` non attiva `issue-fix` (anti-ricorsione di GitHub). I workflow che ne attivano altri caricano il PAT con `scripts/load-rc-env.mjs`.

## Produzione fuori da GitHub

Dal 2026-12-15 corpus degli articoli e crawler non girano più su GitHub Actions
ma nel progetto GCP `frontaliere-ticino` (europe-west6). GitHub resta per codice,
test e deploy del sito.

- Corpus: bundle git su GCS (`gs://frontaliere-ticino-corpus`), generato e pubblicato dai Cloud Run Job `corpus-gen`, `corpus-work` e `corpus-tick` (ogni 30 minuti). Il sito lo consuma via HTTP da `https://cdn.frontaliereticino.ch/edge/articles-api/` (R2 dietro il Worker): leggi prima `manifest.json`, dove `commit` identifica lo stato del corpus e `counts` rivela un set troncato. Le issue di guasto del corpus le apre il suo runner su questo repo.
- Crawler: ondata notturna su una VM spot (`crawler-vm`, Scheduler alle 21:00Z con retry alle 01:00Z), codice in `infra/crawler-runner/vm/`, configurazione in `gs://frontaliere-ticino-crawler/vm/`. I Cloud Run Job `crawler-wave` e `crawler-wave-large` servono ai lanci mirati, sempre con `--tasks 1`. I siti che bloccano i datacenter si leggono da store residenziali scaricati dai Mac (`scripts/residential/members.json`).
- Comandi, regole operative e come clonare o modificare il corpus: sezione «Corpus e crawler su GCP» di `.agents/references/workspace-operational-details.md` nel repo root del workspace; crawler anche in `docs/CRAWLERS.md`.

## Build And Test

```bash
npm run dev
npm run build
npm test
```

Le sessioni agent ereditano `FAST_BUILD=1`; per validare l'output dei plugin SEO
usa `FAST_BUILD= npx vite build`. Le build SEO complete vanno in OOM in locale:
usa la CI oppure il replay dell'audit su un `dist/` già costruito.

```bash
gh workflow run audit-dist-from-run.yml -f deploy_run_id=<run_id> -f audits=<audit-list>
```

- **Gate test:** i test locali sono facoltativi e non sono un prerequisito per aprire la PR. Il workflow required `tests.yml` (`pull_request`, un solo job) verifica source guards, typecheck, test correlati/Vitest e review Codex sulla stessa HEAD; correggi gli esiti rossi prima dell'auto-merge, che richiede l'approvazione Codex sulla HEAD esatta. Non saltare o ridurre il gate.
- Un test non scrive mai in un file tracciato: redirigi in `os.tmpdir()` e parametrizza il path via env (modello `GSC_ORPHAN_CLUSTERS_OUT`). Lo impone `tests/tracked-files-guard.global.ts`.
- I file gestiti dai cron (elenco in `scripts/dev/local-ignore-cron.sh`) non si committano da locale: controlla `git status` prima di `git add -A`, perché `--skip-worktree` non si eredita nei worktree.
- Nelle fixture niente date assolute: usa `daysAgo(n)` per `crawledAt` e `datePosted`, altrimenti i test scadono. Dettaglio: `docs/AGENTS-HISTORY.md#test-fixture-relative-dates`.
- `main` rosso blocca a cascata: se vitest è rosso su `main`, correggi la causa prima di altro lavoro di pipeline.
- **Blocker ≠ stallo: rimuovi il blocco.** Cerca fix esistenti, misura il costo e conferma il dominio prima di dire `fuori scope`; lo scope residuo resta aperto secondo #8. Dettaglio: `docs/AGENTS-HISTORY.md#blocker-not-stall`.
- Un data-refresh che committa su `main` passa lo stesso gate di una PR: valida l'invariante prima del commit e niente dump grezzi. Dettaglio: `docs/AGENTS-HISTORY.md#data-refresh-gate`.
- Un claim di build, prestazioni o memoria non validabile prima del merge vuole una run misurata o un trigger di revert dichiarato in `## Non implementato`. Dettaglio: `docs/AGENTS-HISTORY.md#unvalidated-perf-claim`.

## Architecture

- Routing scritto a mano in `services/router.ts` (niente React Router); lo stato di navigazione sta in `App.tsx`.
- Dominio canonico `https://frontaliereticino.ch`, senza `www`.
- Slash finale su ogni nuovo link, route o URL: è la forma canonica, e un URL senza slash è un doppione non canonico che l'edge redirige con un 301. Usa `buildPath({activeTab: ...}, locale)` invece di stringhe scritte a mano, e prima della PR controlla lo slash nei nuovi `href=` e URL del diff.
- Locale primaria italiano, più EN/DE/FR.
- Navigazione: al massimo 6 tab principali e 8 sotto-tab per categoria.

## Static SEO Pages

- Contratto di rendering delle pagine offerta: `docs/JOB-DETAIL-RENDERING-CONTRACT.md`.
- Le pagine SSG emesse da un plugin usano `build-plugins/shared/seoPageShell.ts` → `buildSeoPageHtml`, con `apply: 'build'`, `enforce: 'post'`, emissione in `closeBundle()` e `distDir` passato.
- Ogni loop SSG per cantone con floor o soglia (`continue` sotto soglia) nella stessa PR: (1) emette una bridge page `noindex,follow` alla stessa URL invece di saltarla (pattern `renderBelowFloorBridge`, PR #3594); (2) aggiunge il self-map in `build-plugins/searchConsoleCompat.ts:resolveSearchConsoleCompatTarget`, altrimenti uno snapshot 404 di Search Console resta irrisolvibile anche a pagina live. Gli slug del self-map si precompilano in un `Set` al caricamento del modulo. Gate advisory: `scripts/ci/check-below-floor-bridge.mjs`. Dettaglio: `docs/AGENTS-HISTORY.md#below-floor-bridge-self-map`.
- L'HTML statico usa solo utility Tailwind (`tailwind.config.js` include `./build-plugins/**/*.{js,ts}`) e i token semantici di colore esistenti, senza hex inline.
- Il passaggio SPA/statico è guidato dal router tramite `staticOverlay`, senza euristiche sul DOM di `main.seo-static-content`.
- Ordine di una SEO landing: breadcrumb, header con lede di una riga (≤120 caratteri), 3-5 stat tile, eventuale banner di consiglio, CTA primaria, dati, prosa lunga. Content-first e mobile-first: a 390 px niente overflow, tap target comodi, nessun paragrafo lungo sopra la piega.
- Crawler dedicati: merge delle offerte per id stabile `extractStableJobId(job.url)`, conserva lo slug precedente, tronca con `truncateSlugAtWordBoundary`.
- Articoli dal corpus: prima della PR verifica i record nuovi nelle 4 locali e nei consumer (card, SEO, OG, NewsArticle, feed): excerpt e description in testo semplice, senza Markdown, placeholder (`...`) o vuoti; date valide, immagine pertinente, fonte e consumer coerenti.
- La moratoria sulle SEO landing è rimossa (2026-06-24): la posizione media GSC resta solo informativa (`scripts/check-seo-moratorium.mjs` report-only). Non reintrodurre un gate bloccante sulla posizione senza una richiesta del proprietario. Dettaglio: `docs/AGENTS-HISTORY.md#seo-moratorium-removed`.

## Accessibility And UX

- Una pagina nuova richiede metadata SEO, copertura sitemap, controllo di accessibilità e chiavi tradotte in tutte e 4 le locali per il testo visibile.
- Contrasto minimo 4.5:1, 3:1 per il testo grande; mai `text-slate-400` su sfondi chiari.
- Ogni bottone ha un nome accessibile; ogni immagine ha `width`, `height` e `alt`.
- Niente classi `dark:` di colore salvo `dark:prose-invert`: usa i token semantici di `index.css`.
- Una feature visibile all'utente va in `WhatsNewModal.tsx`.

## Reference Docs

CI/CD `docs/CI-CD-PIPELINE.md` · Article learning loop `docs/ARTICLE-LEARNING-LOOP.md` · SEO rules `docs/SEO-RULES.md` · SEO gates `docs/SEO-GATES.md` · Information Gain `docs/INFORMATION-GAIN.md` · CWV field criterion (#5001) `docs/CWV-FIELD-CRITERION.md` · SEO features `docs/SEO-FEATURES.md` · Crawlers `docs/CRAWLERS.md` · Cathedral plan `docs/CATHEDRAL-IMPLEMENTATION-PLAN.md` · Rollback `docs/CATHEDRAL-ROLLBACK.md` · Design `docs/DESIGN-CONTEXT.md` · Local dev `docs/LOCAL-DEV.md` · Repo weight/agent cost `docs/REPO-WEIGHT-STRATEGY.md` · Cloud sessions (web/mobile) `docs/CLOUD-SESSIONS.md` · Agent-rule incident history `docs/AGENTS-HISTORY.md` · Editorial longform audit `docs/editorial-longform-audit.md` · Ads placement per longform `docs/ads-placement-longform.md` · Content brief pilota Insubria `docs/citta-dei-laghi-content-brief.md`
