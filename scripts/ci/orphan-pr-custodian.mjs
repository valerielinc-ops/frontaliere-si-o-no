#!/usr/bin/env node
import { realpathSync } from 'node:fs';
/**
 * Custode delle PR orfane (zero-Claude, deterministico).
 *
 * Il ciclo autonomo presume che dietro ogni PR ci sia un attore: l'agente che
 * l'ha aperta, oppure i fixer (`pr-redflag-fixer`, `pr-redcheck-fixer`), che
 * pero' prendono solo le PR «autonome» (branch `fix/*`/`automerge-*`, autore
 * Bot o label `agent:autofix`). `stale-pr-rescuer` applica lo stesso filtro.
 * Una PR aperta da un agente locale con l'identita' del proprietario e un
 * branch con un altro nome resta quindi senza nessuno quando l'agente muore.
 *
 * Misurato il 2026-09-19: nove PR ferme 6-8 ore fra sito e corpus, nessuna con
 * un agente vivo. Due stati erano assorbenti e li chiude questo custode:
 *
 *   (a) `rerun`: il check richiesto ha una generazione CANCELLED sulla HEAD e
 *       la review gestita sulla HEAD chiude con `## LGTM` senza 🔴. Il merge
 *       resta bloccato dalla generazione cancellata anche se un'altra run dello
 *       stesso check e' verde (corpus #1591: LGTM alle 09:31, ferma fino al
 *       rerun manuale delle 17:40, mergiata due minuti dopo). Vale per QUALSIASI
 *       PR: un rerun non cambia il codice e non decide il merge.
 *   (c) `stalled-automerge`: la review gestita sulla HEAD chiude con `## LGTM`
 *       senza 🔴, il check richiesto e' VERDE sulla HEAD e nessuna generazione
 *       e' cancellata — e l'auto-merge nativo non risulta attivo. E' la stessa
 *       forma di stallo di (a) con un'altra causa: il merge non arriva e
 *       nessuno se ne accorge, perche' ogni segnale visibile e' verde. Il
 *       custode non mergia (non deve): etichetta `orphaned` e scrive perche',
 *       cosi' lo stato esce dal silenzio entro 2 h invece che mai.
 *       Misurato sul sito il 2026-09-20, PR #9344: check verdi, review
 *       `## LGTM`, `autoMergeRequest` nullo, e il job `post-review` della
 *       #9297 chiuso `success` dopo aver stampato
 *       «review bot sulla HEAD non e' LGTM senza 🔴 Important» — il suo
 *       predicato (`reviewHasZeroFindings`, che pretende un conteggio
 *       dichiarato) non concordava con quello del review gate, che aveva
 *       approvato la stessa review. `retry-native-automerge.yml` rivaluta lo
 *       STESSO predicato ogni 20 min, quindi declina identicamente per sempre:
 *       la PR e' rimasta ferma fino a uno sblocco manuale, un'ora e mezza dopo.
 *   (b) `adopt`: la review sulla HEAD ha un `🔴 Important`, il redflag-fixer ha
 *       gia' dichiarato la PR fuori scope (`REDFLAG_OUT_OF_SCOPE`) e nessuno ha
 *       spinto un commit da allora. Invece dello skip silenzioso la PR riceve
 *       `agent:autofix` (lo stesso segnale che i fixer, il rescuer e il recycle
 *       gia' consumano per dichiararla autonoma) e `orphaned` (il segnale
 *       leggibile da un umano). Dove il fixer accetta un dispatch
 *       (`REDFLAG_FIXER_DISPATCH_INPUT`), viene anche dispatchato subito: senza,
 *       il rescuer lo farebbe solo dopo altre 2 h, perche' il label stesso
 *       rinfresca `updated_at`.
 *
 * Soglie: la PR deve essere ferma da almeno `ORPHAN_MIN_AGE_S` (2 h, la stessa
 * del rescuer: sotto, un agente al lavoro e' la spiegazione probabile). Draft,
 * `needs-human` (veto terminale dei fixer) e PR gia' autonome non vengono
 * adottate. Ogni azione e' idempotente per (azione, HEAD) tramite un marker
 * nel commento: una seconda esecuzione sulla stessa HEAD non ripete nulla.
 *
 * L'orologio di quella soglia e' la data dell'ULTIMO COMMIT sulla HEAD, non
 * `updated_at`. La differenza non e' cosmetica: `updated_at` viene rinfrescato
 * da ogni review, commento, label e modifica del body — cioe' proprio
 * dall'attivita' automatica che NON significa che un agente sia vivo. Misurato
 * il 2026-09-19 sulle tre PR orfane del corpus (#1599, #1616, #1622): tutte e
 * tre ferme senza un agente, tutte e tre respinte da questo gate con
 * «attivita' recente (<2h)» perche' il bot di review aveva appena postato il
 * suo ennesimo 🔴 — #1599 era aperta da 11,7 h e `updated_at` diceva 1,8 h.
 * Il custode non agiva MAI proprio sulla classe di PR che il ciclo continua a
 * toccare senza sbloccarle, cioe' la classe per cui e' stato scritto. Il testo
 * delle sue stesse decisioni diceva gia' «nessun commit da oltre 2h»: qui il
 * codice torna a dire quello che il contratto dichiarava.
 *
 * Il file e' identico su sito e corpus: il nome del check richiesto e la regex
 * del marker 🔴 arrivano da `scripts/ci/lib/constants.mjs` di ciascun lato.
 */
import { execFileSync } from 'node:child_process';

import { pathToFileURL } from 'node:url';
import { isReviewerBot, REDFLAG_IMPORTANT_RE, VITEST_CHECK_NAME } from './lib/constants.mjs';
import {
  isTerminalReviewState,
  normalizeReviewBody,
  reviewBodyIsApproving,
} from './lib/pr-review-admission.mjs';
// Parser CANONICO dei marker di revisione: normalizza i newline serializzati
// (`\n` come due caratteri) e pretende la riga di contratto completa, esattamente
// come `review-gate`. Una seconda copia della regex qui sarebbe la deriva che
// AGENTS.md #6 vieta, e il gate la giudicherebbe con un parser diverso dal nostro.
import {
  reviewHasInputRevision,
  reviewInputRevisionFromBody,
  reviewInputRevisions,
  acceptedReviewInputRevisionsFromBody,
} from './lib/review-input-revision.mjs';

export const ORPHAN_MIN_AGE_S = 2 * 60 * 60;
export const ORPHANED_LABEL = 'orphaned';
export const AUTOFIX_LABEL = 'agent:autofix';
export const NEEDS_HUMAN_LABEL = 'needs-human';
export const OUT_OF_SCOPE_MARKER = '<!-- REDFLAG_OUT_OF_SCOPE -->';
export const CONFLICT_LABEL = 'has-conflicts';
export const CODEX_FALLBACK_MARKER = '<!-- CODEX_FALLBACK_REVIEW -->';

const SHA_RE = /^[0-9a-f]{40}$/i;
// `consolatoliechtenstein-art` is the corpus owner (scripts/lib/corpus-identity.json, pinned by
// tests/corpus-identity.test.ts: this file is byte-identical with the corpus and cannot import it).
// The former owner (suspended 2026-11-29) is not trusted: the restored corpus has no comments of it.
const TRUSTED_COMMENTER_RE = /^(github-actions\[bot\]|frontaliere-automation(\[bot\])?|claude(\[bot\])?|consolatoliechtenstein-art|valerielinc-ops)$/i;

/**
 * Marker di idempotenza. `key` restringe il marker a un sottostato della HEAD:
 * il `rerun` lo usa per le generazioni cancellate che ha rilanciato, cosi' una
 * generazione cancellata NUOVA (che ha un altro check-run id) non viene
 * soppressa dal marker della precedente. Senza, un rerun a sua volta
 * `cancelled` murava la PR sulla stessa HEAD per sempre.
 */
export function actionMarker(action, headSha, key = '') {
  const head = String(headSha).slice(0, 12);
  return `<!-- orphan-pr-custodian action=${action} head=${key ? `${head}:${key}` : head} -->`;
}

/**
 * `body:<sha256>` della rappresentazione esatta con cui viene emesso il marker
 * (`gh api --jq`, cioe' il body seguito da newline).
 *
 * Non e' piu' una seconda definizione: dal 2026-09-20 la formula vive in
 * `scripts/ci/lib/review-input-revision.mjs`, che prima digeriva `sha256(body)`
 * senza newline finale e produceva quindi un digest che non coincideva con
 * nessun marker realmente emesso. Questa funzione resta come nome locale —
 * il suo call site e il suo test la usano — ma delega, cosi' le due copie
 * letterali che AGENTS.md #6 vieta non possono piu' divergere.
 *
 * @param {string} body
 * @returns {string|null} `null` quando il body non e' una stringa
 */
export function reviewRevisionForBody(body) {
  if (typeof body !== 'string') return null;
  return reviewInputRevisionFromBody(body);
}

/**
 * Gli schemi di marker accettabili per questo body, non la sola revisione
 * corrente. Questo custode gira da `main` e legge marker emessi dal checkout
 * del branch: e' la stessa asimmetria che il 2026-09-19 ha fermato 6 PR su 6
 * quando #9328 ha cambiato lo schema (vedi `review-input-revision.mjs`).
 *
 * @param {string} body
 * @returns {string[]} vuoto quando il body non e' una stringa
 */
export function acceptedReviewRevisionsForBody(body) {
  if (typeof body !== 'string') return [];
  return acceptedReviewInputRevisionsFromBody(body);
}


/** Stessa definizione di «autonoma» usata da fixer, rescuer e recycle. */
export function isAutonomousPr(pr) {
  const ref = String(pr.headRef || '');
  if (ref.startsWith('fix/') || ref.startsWith('automerge-')) return true;
  if (pr.authorType === 'Bot') return true;
  return (pr.labels || []).includes(AUTOFIX_LABEL);
}

function isManagedReview(review) {
  if (!review || typeof review !== 'object') return false;
  // Allowlist fail-closed (#9791): solo APPROVED/CHANGES_REQUESTED/COMMENTED.
  // Escludere PENDING e DISMISSED lasciava passare come gestita una review
  // con stato vuoto o sconosciuto.
  if (!isTerminalReviewState(review.state)) return false;
  // Stessa allowlist dei gate (constants.mjs di ciascun repo); il marker Codex
  // resta locale perche' solo il corpus lo esporta.
  if (isReviewerBot(review.user)) return true;
  return review.user?.login === 'github-actions[bot]' && String(review.body || '').includes(CODEX_FALLBACK_MARKER);
}

export function hasImportantFinding(body) {
  return normalizeReviewBody(body).split(/\r?\n/u).some((line) => {
    REDFLAG_IMPORTANT_RE.lastIndex = 0;
    return REDFLAG_IMPORTANT_RE.test(line);
  });
}

/**
 * Ultima review gestita sulla HEAD esatta (ordine per id, come i gate).
 *
 * `commit_id` da solo non basta: una modifica del BODY non cambia la HEAD, e
 * `review-gate` / `stale-pr-rescuer` / `pr-redflag-fixer` pretendono il marker
 * `REVIEW_INPUT_REVISION` della revisione corrente. Riusare qui un verdetto
 * emesso su un body precedente significherebbe rilanciare o adottare su un
 * `## LGTM` che quei gate hanno gia' invalidato.
 *
 * Il filtro vale solo dove le review PORTANO il marker (corpus). Sul sito il
 * reviewer non lo emette: li' nessuna review ne ha uno e la selezione resta
 * quella per HEAD, senza cambiare comportamento. Quando i marker ci sono ma la
 * revisione corrente non e' nota, si chiude: non si puo' provare la validita'.
 */
export function headReview(reviews, headSha, { revision = '' } = {}) {
  const onHead = (reviews || [])
    .filter(isManagedReview)
    .filter((review) => String(review.commit_id || '').toLowerCase() === String(headSha).toLowerCase())
    .sort((a, b) => (a.id || 0) - (b.id || 0));
  if (!onHead.length) return null;
  const marked = onHead.filter((review) => reviewInputRevisions(review.body).length > 0);
  if (!marked.length) return onHead[onHead.length - 1];
  // `reviewHasInputRevision` pretende ESATTAMENTE un marker, uguale alla
  // revisione corrente: una review che ne porta due (o la revisione corrente
  // accanto a un'altra) non e' un verdetto che il gate riusa, e non lo e'
  // nemmeno qui.
  const current = marked.filter((review) => reviewHasInputRevision(review.body, revision));
  return current.length ? current[current.length - 1] : null;
}

function runIdFromDetailsUrl(url) {
  const match = /\/actions\/runs\/(\d+)/.exec(String(url || ''));
  return match ? match[1] : null;
}

/**
 * Per ogni check suite, l'ultima generazione del check richiesto sulla HEAD.
 * GitHub valuta il check richiesto per suite: una suite la cui ultima
 * generazione e' `cancelled` blocca il merge anche con una suite verde accanto
 * (corpus #1591). Restituisce le suite bloccate, se una run e' ancora in volo
 * e se OGNI suite ha chiuso `success` — quest'ultimo e' il «verde» che lo
 * stato (c) richiede, e si legge dalle stesse generazioni per-suite invece di
 * fidarsi del rollup, che una suite cancellata accanto a una verde colora
 * comunque di verde.
 */
export function cancelledRequiredSuites(checkRuns, headSha, checkName) {
  const bySuite = new Map();
  let inFlight = false;
  for (const run of checkRuns || []) {
    if (!run || run.name !== checkName) continue;
    if (String(run.head_sha || '').toLowerCase() !== String(headSha).toLowerCase()) continue;
    const status = String(run.status || '').toLowerCase();
    if (status !== 'completed') {
      // queued/in_progress/waiting/...: il verdetto arrivera' da solo.
      inFlight = true;
      continue;
    }
    const suite = run.check_suite?.id ?? `run:${runIdFromDetailsUrl(run.details_url) || run.id}`;
    const previous = bySuite.get(suite);
    if (!previous || (run.id || 0) > (previous.id || 0)) bySuite.set(suite, run);
  }
  const latest = [...bySuite.values()];
  const cancelled = latest
    .filter((run) => String(run.conclusion || '').toLowerCase() === 'cancelled')
    .map((run) => ({ checkRunId: run.id, runId: runIdFromDetailsUrl(run.details_url) }))
    .filter((entry) => entry.runId);
  const succeeded = latest.length > 0
    && latest.every((run) => String(run.conclusion || '').toLowerCase() === 'success');
  return { cancelled, inFlight, succeeded };
}

/**
 * Decisione pura. `pr` = { number, draft, headRef, headSha, updatedAt,
 * authorType, labels[] }. Non legge rete ne' orologio: tutto arriva da fuori.
 */
export function classifyOrphan({
  pr, checkRuns, reviews, comments, nowS, checkName = VITEST_CHECK_NAME, minAgeS = ORPHAN_MIN_AGE_S,
  reviewRevision = '',
}) {
  const none = (reason) => ({ action: 'none', reason });
  if (!pr || !SHA_RE.test(String(pr.headSha || ''))) return none('HEAD non verificabile');
  if (pr.draft) return none('draft');
  // L'orologio e' il PUSH, non `updated_at`: vedi il blocco in testa al file.
  // `updated_at` resta il ripiego quando la data del commit non e' leggibile,
  // ed e' conservativo — e' sempre >= la data del push, quindi al massimo
  // ritarda un'azione, non ne anticipa una.
  const pushedS = Date.parse(pr.headCommittedAt || '') / 1000;
  const updatedS = Date.parse(pr.updatedAt || '') / 1000;
  const idleSinceS = Number.isFinite(pushedS) ? pushedS : updatedS;
  if (!Number.isFinite(idleSinceS)) return none('eta della HEAD non verificabile');
  if (nowS - idleSinceS < minAgeS) return none('push recente sulla HEAD (<2h)');

  const postedBodies = (comments || []).map((comment) => String(comment?.body || ''));
  const alreadyDone = (action, key = '') => postedBodies
    .some((body) => body.includes(actionMarker(action, pr.headSha, key)));
  const review = headReview(reviews, pr.headSha, { revision: reviewRevision });
  const reviewBody = String(review?.body || '');
  const important = review ? hasImportantFinding(reviewBody) : false;
  // Keep the orphan detector on the exact same approving predicate as the
  // native gate. This also repairs literal `\\n` separators in review bodies.
  const lgtm = review ? reviewBodyIsApproving(reviewBody) : false;

  if (lgtm) {
    const { cancelled, inFlight, succeeded } = cancelledRequiredSuites(checkRuns, pr.headSha, checkName);
    if (inFlight) return none(`\`${checkName}\` in volo sulla HEAD`);
    if (cancelled.length > 0) {
      // Il marker e' per-generazione, non per-HEAD: se il rerun finisce a sua
      // volta `cancelled`, GitHub crea un check-run NUOVO e il prossimo giro
      // ha una chiave diversa, quindi ritenta. Con la chiave sulla sola HEAD
      // una PR umana (che `stale-pr-rescuer` salta) restava murata per sempre
      // sul check richiesto cancellato.
      const rerunKey = cancelled
        .map((entry) => entry.checkRunId).filter((id) => id != null)
        .sort((a, b) => Number(a) - Number(b)).join('.');
      if (alreadyDone('rerun', rerunKey)) return none('rerun gia eseguito su queste generazioni');
      return {
        action: 'rerun',
        runIds: [...new Set(cancelled.map((entry) => entry.runId))],
        rerunKey,
        reason: `LGTM sulla HEAD ma \`${checkName}\` ha una generazione cancelled: il merge resta bloccato`,
      };
    }
    // Stato (c). `autoMergeEnabled` si legge dalla risposta fresca di
    // `/pulls/<n>`, non dallo snapshot della lista: fra le due letture il job
    // `post-review` puo' avere appena fatto l'opt-in. Il predicato e'
    // esplicito su ENTRAMBI i valori — `=== false` e non `!== true` — cosi' un
    // chiamante che non sa dire se l'auto-merge sia attivo (campo assente)
    // non fa scattare nulla: uno stato non letto non e' uno stato rotto.
    // `dirty` esce di scena perche' quello e' il dominio di `pr-autorebase`,
    // che etichetta `has-conflicts` e rimanda la PR da solo.
    // `needs-human` NON esce di scena qui, al contrario del ramo (b). Li' e'
    // un veto terminale sull'ADOZIONE — dice che i fixer non devono toccare la
    // PR — mentre sul merge e' metadato di tracking e basta: una PR con quel
    // label mergia comunque appena l'auto-merge e' attivo. Escluderla avrebbe
    // rimesso in silenzio esattamente la classe che questo ramo esiste per far
    // uscire dal silenzio.
    if (succeeded && pr.autoMergeEnabled === false && pr.mergeableState !== 'dirty') {
      if (alreadyDone('stalled-automerge')) {
        return none('stallo auto-merge gia segnalato su questa HEAD');
      }
      return {
        action: 'stalled-automerge',
        reason: `LGTM sulla HEAD e \`${checkName}\` verde, ma l'auto-merge nativo non risulta attivo`,
      };
    }
    return none('LGTM senza check cancellati');
  }

  if (important) {
    if (isAutonomousPr(pr)) return none('PR gia autonoma: la prendono fixer e rescuer');
    // Un head di fork non si adotta: il fixer non puo' pushare li' e il suo
    // ref non esiste nel repo base per il dispatch.
    if (pr.headRepo && pr.baseRepo && pr.headRepo !== pr.baseRepo) return none('head da fork: non adottabile');
    if ((pr.labels || []).includes(NEEDS_HUMAN_LABEL)) return none('needs-human: veto terminale');
    if (alreadyDone('adopt')) return none('adozione gia eseguita su questa HEAD');
    // `REDFLAG_OUT_OF_SCOPE` e' PROVA, non precondizione. Il commento lo scrive
    // `pr-redflag-fixer.yml` quando si dichiara fuori scope, usando lo stesso
    // predicato di `isAutonomousPr` che abbiamo appena valutato qui sopra:
    // pretenderlo significa subordinare l'adozione a un run che puo' non
    // esistere. Misurato il 2026-09-19 sul corpus: `pr-redflag-fixer` non
    // girava dal 17-09 — le review del corpus le posta `github-actions[bot]`
    // con `GITHUB_TOKEN`, e GitHub sopprime il `pull_request_review` a valle
    // per anti-ricorsione — quindi il marker non poteva esistere su nessuna
    // delle tre PR orfane e questo ramo era codice morto su quel repo.
    const outOfScopeDeclared = (comments || []).some((comment) => (
      TRUSTED_COMMENTER_RE.test(String(comment?.user?.login || ''))
      && String(comment?.body || '').includes(OUT_OF_SCOPE_MARKER)));
    return {
      action: 'adopt',
      outOfScopeDeclared,
      reason: `🔴 Important sulla HEAD, PR fuori dallo scope autonomo dei fixer${
        outOfScopeDeclared ? ' (REDFLAG_OUT_OF_SCOPE dichiarato)' : ' (nessun run del redflag-fixer l\'ha dichiarato)'
      } e nessun push da oltre 2h`,
    };
  }

  // (d) `adopt-conflict`: una PR fuori scope IN CONFLITTO senza review. La
  // label `has-conflicts` non e' una prova: puo' essere stale dopo che la PR e'
  // tornata pulita, e `unknown` non dice nulla. Il custode usa solo il valore
  // letto dalla rilettura fresca di `/pulls/<n>`; senza `dirty` resta fail-closed
  // (un'eventuale conferma merge-tree richiederebbe il probe del codice che la
  // ospita, non una seconda inferenza da label).
  const hasConflictLabel = (pr.labels || []).includes(CONFLICT_LABEL);
  const mergeableState = String(pr.mergeableState || '').trim().toLowerCase();
  const conflicted = mergeableState === 'dirty';
  if (conflicted) {
    if (isAutonomousPr(pr)) return none('PR gia autonoma: il conflitto lo passa a issue-fix pr-autorebase');
    if (pr.headRepo && pr.baseRepo && pr.headRepo !== pr.baseRepo) return none('head da fork: non adottabile');
    if ((pr.labels || []).includes(NEEDS_HUMAN_LABEL)) return none('needs-human: veto terminale');
    if (alreadyDone('adopt-conflict')) return none('adozione del conflitto gia eseguita su questa HEAD');
    return {
      action: 'adopt-conflict',
      reason: 'PR in conflitto con main (mergeable_state=dirty letto ora), fuori dallo scope autonomo e senza push da oltre 2h: resta nel percorso umano',
    };
  }
  if (hasConflictLabel) {
    return none(`label ${CONFLICT_LABEL} ignorata: conflitto non confermato da mergeable_state=${mergeableState || 'unknown'} nella rilettura fresca`);
  }
  return none('nessuno stato orfano noto');
}

function trustedGhBin() {
  const value = String(process.env.TRUSTED_GH_BIN || '').trim();
  if (!value || !value.startsWith('/') || value.includes('\0')) {
    throw new Error('TRUSTED_GH_BIN mancante o non assoluto');
  }
  return value;
}

function gh(args, { input } = {}) {
  return execFileSync(trustedGhBin(), args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function ghPages(path) {
  const out = gh(['api', '--paginate', '--slurp', path]);
  const pages = JSON.parse(out);
  if (!Array.isArray(pages)) throw new Error(`risposta paginata non valida per ${path}`);
  return pages;
}

function errorSummary(error) {
  const output = error?.stderr || error?.message || error;
  return String(output).split(/\r?\n/).map((line) => line.trim()).find(Boolean)
    || 'errore non specificato';
}

export function inventoryWarning(error) {
  return `::warning::Inventario PR non leggibile (${errorSummary(error)}) — nessuna azione; il prossimo tick ritenta.`;
}

export function readOpenPulls(repo, fetchPages = ghPages) {
  try {
    return { pulls: fetchPages(`repos/${repo}/pulls?state=open&per_page=100`).flat(), warning: null };
  } catch (error) {
    return { pulls: null, warning: inventoryWarning(error) };
  }
}

function commentBody(action, reason, detail) {
  return [
    `🧭 **orphan-pr-custodian** (auto): ${reason}.`,
    '',
    detail,
    '',
    '_Segnale deterministico da `scripts/ci/orphan-pr-custodian.mjs` (zero-Claude)._',
  ].join('\n');
}

function main() {
  const repo = process.env.REPO || process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('REPO mancante');
  const dryRun = process.env.DRY_RUN === 'true';
  const dispatchInput = process.env.REDFLAG_FIXER_DISPATCH_INPUT || '';
  const nowS = Math.floor(Date.now() / 1000);

  // L'inventario iniziale è osservativo: se GitHub risponde con un rate-limit o
  // un altro errore transitorio, non c'è nessuna PR sicura da mutare in questo
  // tick. Il prossimo cron deve poter ritentare senza trasformare l'assenza di
  // dati in un nuovo "Workflow Failure".
  const inventory = readOpenPulls(repo);
  if (!inventory.pulls) {
    console.log(inventory.warning);
    console.log('orphan-pr-custodian: inventario PR non disponibile, 0 azioni.');
    return;
  }
  const pulls = inventory.pulls;
  let acted = 0;
  for (const raw of pulls) {
    const pr = {
      number: raw.number,
      draft: raw.draft === true,
      headRef: raw.head?.ref,
      headSha: raw.head?.sha,
      updatedAt: raw.updated_at,
      authorType: raw.user?.type,
      headRepo: raw.head?.repo?.full_name || '',
      baseRepo: raw.base?.repo?.full_name || '',
      labels: (raw.labels || []).map((label) => label.name),
    };
    // Filtro economico prima delle letture per-PR. L'eta' NON si decide qui:
    // serve la data del push, che costa una lettura.
    const cheap = classifyOrphan({ pr, checkRuns: [], reviews: [], comments: [], nowS, minAgeS: 0 });
    if (cheap.reason === 'draft' || cheap.reason.startsWith('HEAD')) continue;
    let decision;
    try {
      // Una sola lettura decide l'eta' reale: se la HEAD e' fresca ci si ferma
      // qui, senza pagare le tre letture per-PR.
      pr.headCommittedAt = String(gh([
        'api', `repos/${repo}/commits/${pr.headSha}`, '--jq', '.commit.committer.date',
      ]).trim());
      const aged = classifyOrphan({ pr, checkRuns: [], reviews: [], comments: [], nowS });
      if (aged.reason.startsWith('push recente') || aged.reason.startsWith('eta della HEAD')) {
        console.log(`PR #${pr.number}: ${aged.reason}`);
        continue;
      }
      const reviews = ghPages(`repos/${repo}/pulls/${pr.number}/reviews?per_page=100`).flat();
      const comments = ghPages(`repos/${repo}/issues/${pr.number}/comments?per_page=100`).flat();
      const checkRuns = ghPages(`repos/${repo}/commits/${pr.headSha}/check-runs?filter=all&per_page=100`)
        .flatMap((page) => page?.check_runs || []);
      // La revisione si rilegge ORA, non dallo snapshot di `/pulls`: fra la
      // lista e questo punto il body puo' essere cambiato, e un verdetto va
      // riusato solo contro la revisione che i gate considerano corrente.
      const fresh = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr.number}`]));
      const freshBody = fresh.body ?? '';
      // Stessa lettura, due fatti in piu': l'opt-in all'auto-merge e lo stato
      // di merge. Vengono da qui e non dalla lista perche' la lista e' uno
      // snapshot di inizio giro, e l'opt-in puo' essere arrivato nel mezzo.
      pr.autoMergeEnabled = fresh.auto_merge != null;
      pr.mergeableState = String(fresh.mergeable_state || '');
      const reviewRevision = acceptedReviewRevisionsForBody(String(freshBody));
      decision = classifyOrphan({ pr, checkRuns, reviews, comments, nowS, reviewRevision });
    } catch (error) {
      console.log(`::warning::PR #${pr.number}: stato non leggibile (${error.message.split('\n')[0]}) — nessuna azione.`);
      continue;
    }
    if (decision.action === 'none') {
      console.log(`PR #${pr.number}: ${decision.reason}`);
      continue;
    }
    console.log(`::notice::PR #${pr.number} ORFANA → ${decision.action}: ${decision.reason}`);
    if (dryRun) continue;

    const marker = actionMarker(decision.action, pr.headSha, decision.rerunKey || '');
    let detail;
    let ok = true;
    if (decision.action === 'rerun') {
      for (const runId of decision.runIds) {
        try {
          gh(['run', 'rerun', runId, '--repo', repo]);
        } catch (error) {
          ok = false;
          console.log(`::warning::PR #${pr.number}: rerun della run ${runId} fallito (${error.message.split('\n')[0]}).`);
        }
      }
      detail = `Rilanciate le generazioni cancellate (run ${decision.runIds.join(', ')}): con il check verde l'auto-merge prosegue da solo.`;
    } else if (decision.action === 'stalled-automerge') {
      // Nessun `agent:autofix` qui: non c'e' niente da correggere, e mandare i
      // fixer su una PR pulita sprecherebbe quota Claude senza toccare la
      // causa. Solo `orphaned`, che e' il segnale leggibile da un umano, piu'
      // il commento che dice dove guardare.
      try {
        gh(['label', 'create', ORPHANED_LABEL, '--repo', repo, '--color', 'B60205',
          '--description', 'PR senza agente vivo: adottata dal custode per i fixer']);
      } catch {
        // Esiste gia': e' il caso normale.
      }
      try {
        gh(['pr', 'edit', String(pr.number), '--repo', repo, '--add-label', ORPHANED_LABEL]);
      } catch (error) {
        ok = false;
        console.log(`::warning::PR #${pr.number}: label \`${ORPHANED_LABEL}\` non applicata (${error.message.split('\n')[0]}).`);
      }
      detail = [
        `Il check richiesto e' verde sulla HEAD \`${pr.headSha.slice(0, 7)}\` e la review chiude con \`## LGTM\`, ma \`autoMergeRequest\` e' nullo: nessuno sta portando questa PR al merge.`,
        '',
        'Dove guardare, in ordine di probabilita\':',
        '- il job `post-review (auto-merge opt-in + autorebase)` della run `tests` sulla HEAD: se lo step di opt-in ha stampato un motivo e poi e\' uscito `success`, il gate nativo ha DECLINATO — `retry-native-automerge.yml` rivaluta lo stesso predicato ogni 20 min e declinera\' identicamente;',
        '- il body della review: `native-automerge-gate.mjs` pretende un conteggio dichiarato (`Important: 0`) dentro la sezione `## Findings`, mentre il review gate conta i finding reali. Una review che chiude in prosa («nessun finding azionabile») e\' approvante per il primo gate e non per il secondo.',
      ].join('\n');
    } else if (decision.action === 'adopt-conflict') {
      // Opzione (b): segnala l'orfanita' a una persona, senza trasformare la
      // PR in autonoma. `stale-pr-rescuer` e `recycle-stale-prs` la salteranno
      // perche' non c'e' ne' branch del ciclo ne' hand-off a issue-fix.
      try {
        gh(['label', 'create', ORPHANED_LABEL, '--repo', repo, '--color', 'B60205',
          '--description', 'PR senza agente vivo: conflitto segnalato dal custode per intervento umano']);
      } catch {
        // Esiste gia': e' il caso normale.
      }
      try {
        gh(['pr', 'edit', String(pr.number), '--repo', repo,
          '--add-label', ORPHANED_LABEL]);
      } catch (error) {
        ok = false;
        console.log(`::warning::PR #${pr.number}: label di segnalazione non applicata (${error.message.split('\n')[0]}).`);
      }
      detail = `Etichettata solo \`${ORPHANED_LABEL}\`: nessun \`agent:autofix\` e nessun hand-off automatico; la PR resta nel percorso umano sulla HEAD \`${pr.headSha.slice(0, 7)}\`.`;
    } else {
      try {
        gh(['label', 'create', ORPHANED_LABEL, '--repo', repo, '--color', 'B60205',
          '--description', 'PR senza agente vivo: adottata dal custode per i fixer']);
      } catch {
        // Esiste gia': e' il caso normale.
      }
      try {
        gh(['pr', 'edit', String(pr.number), '--repo', repo,
          '--add-label', AUTOFIX_LABEL, '--add-label', ORPHANED_LABEL]);
      } catch (error) {
        ok = false;
        console.log(`::warning::PR #${pr.number}: label di adozione non applicate (${error.message.split('\n')[0]}).`);
      }
      let dispatched = false;
      if (ok && dispatchInput) {
        try {
          gh(['workflow', 'run', 'pr-redflag-fixer.yml', '--repo', repo, '--ref', pr.headRef,
            '-f', `${dispatchInput}=${pr.number}`]);
          dispatched = true;
        } catch (error) {
          // Senza dispatch la PR resterebbe etichettata autonoma ma senza
          // fixer, e il marker impedirebbe il retry: si ritirano le label e
          // non si scrive il marker, cosi' il prossimo giro riprova.
          ok = false;
          console.log(`::warning::PR #${pr.number}: dispatch del redflag-fixer fallito (${error.message.split('\n')[0]}) — label ritirate, ritento al prossimo giro.`);
          try {
            gh(['pr', 'edit', String(pr.number), '--repo', repo,
              '--remove-label', AUTOFIX_LABEL, '--remove-label', ORPHANED_LABEL]);
          } catch {
            console.log(`::warning::PR #${pr.number}: ritiro delle label fallito.`);
          }
        }
      }
      detail = dispatched
        ? `Etichettata \`${AUTOFIX_LABEL}\` + \`${ORPHANED_LABEL}\` e dispatchato \`pr-redflag-fixer.yml\` sulla HEAD \`${pr.headSha.slice(0, 7)}\`: il fixer applica i suoi gate e il suo cap di round.`
        : `Etichettata \`${AUTOFIX_LABEL}\` + \`${ORPHANED_LABEL}\`: da ora fixer, rescuer e recycle la trattano come PR autonoma. Un commit che risolve il 🔴 sulla HEAD \`${pr.headSha.slice(0, 7)}\` la sblocca; togli le label se un umano la riprende.`;
    }
    if (!ok) continue; // senza marker: il prossimo giro ritenta
    try {
      gh(['pr', 'comment', String(pr.number), '--repo', repo, '--body-file', '-'],
        { input: `${commentBody(decision.action, decision.reason, detail)}\n${marker}\n` });
      acted += 1;
    } catch (error) {
      console.log(`::warning::PR #${pr.number}: commento con marker non scritto (${error.message.split('\n')[0]}).`);
    }
  }
  console.log(`orphan-pr-custodian: ${pulls.length} PR aperte lette, ${acted} azioni.`);
}

const isDirectRun = (() => {
  try {
    return (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
  } catch {
    return false;
  }
})();

if (isDirectRun) main();
