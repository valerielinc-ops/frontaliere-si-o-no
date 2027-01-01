#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE } from '../lib/github-actions-failure-title-contract.mjs';
/**
 * close-recovered-failure-issues.mjs — zero-Claude reconciler.
 *
 * Auto-closes the auto-generated `Workflow Failure: <name>` / `Crawler Failure: <name>` /
 * `CI Failure: <name>` issues once the workflow has recovered — i.e. its NEXT run after
 * the failure is green. These three are the only failure-title prefixes minted by the
 * github-issue-creator.mjs reporters across all workflows (Crawler 439, Workflow 50, CI 8).
 *
 * WHY this is centralized (one reconciler, not 300 per-workflow steps):
 * Every scheduled workflow already opens a stable-titled issue on `if: failure()` via
 * scripts/lib/github-issue-creator.mjs. The mirror `--resolve` step (close on green) was
 * only ever wired into ~5 workflows (deploy/lighthouse/post-deploy/watchdog), so the
 * ~300 `update-jobs-*` crawlers, `update-fuel-prices`, `quality-alerts`, etc. left their
 * failure issue OPEN even when the very next run went green (e.g. #2354: failed run
 * 27646211111, then two green runs, issue stayed open). Wiring `--resolve` into every
 * workflow file = 300-file churn that silently misses any future workflow. Instead this
 * single cron job reconciles ALL of them — present and future — by construction.
 *
 * ALGORITHM for `Workflow Failure:` / `CI Failure:` issues:
 *   1. Parse the workflow display name out of the stable title prefix.
 *   2. Ask GitHub for the four meaningful conclusion populations (`success`, `failure`,
 *      `timed_out`, `startup_failure`) on `main`, each with RUN_HISTORY_LIMIT rows.
 *      Server-side filtering means a page full of `cancelled`/`skipped` queue noise
 *      cannot hide the green or red that decides the issue, while timeout/startup reds
 *      remain observations exactly as before. The crawler population keeps its separate
 *      all-branch path unchanged.
 *   3. If the latest one is `success` AND started after the issue was opened (so it is a
 *      run that happened *after* the reported failure, not a stale pre-failure green) →
 *      close THAT issue by number via resolveGithubIssueByNumber() (re-reads it first:
 *      already closed or retitled since the decision → no write; posts the same
 *      "✅ Auto-resolved — green again" comment as the inline `--resolve`; reopens
 *      automatically if the same failure recurs). One qualifying green is sufficient
 *      except for the L7 experiment allocator: its run artifact must prove a complete,
 *      independently measured observed/zero outcome bound to the exact run ID and SHA.
 *   4. If `main` has no qualifying run but the workflow evidence says it is a branch/PR
 *      workflow, read the exact branch/PR population and require one qualifying
 *      post-issue green and no red in the recurrence window. A PR that is still red in
 *      that window therefore holds the issue; it cannot be held forever by an old red.
 *      Otherwise distinguish workflow missing, empty window, and unreadable `gh` history;
 *      each leaves the issue open and posts one idempotent explanation.
 *   5. Exception for the workflows in VERDICT_STEPS (a monitor that ends red ON PURPOSE
 *      after opening its own issue family): a red run whose only failed step is the
 *      registered verdict is not a failure observation and leaves the history before
 *      steps 3-4. If such a run heads the history, a `CI Failure:` thread on that workflow
 *      is closed `not planned` (action `close-not-planned`) when no other red run is left
 *      in the history, or when at least VERDICT_RECOVERY_STREAK such runs in a row since
 *      the issue opened prove that the older failures are over.
 *   6. Exception for the workflows in retired-workflows.json (their work moved elsewhere,
 *      so no green run will ever come): the issue is closed `not planned` when the API
 *      also reports the workflow disabled or absent. Either proof alone is not enough.
 *
 * ── STRUCTURAL DIAGNOSTIC (#5454): retain context without creating immortal issues ────
 *
 * Steps 1-3 close on the symptom. For a transient failure (a network `ETIMEDOUT`, a
 * provider 429) that is exactly right: the condition is gone and the issue is noise.
 * For a STRUCTURAL defect the diagnosis is copied into the close comment, while the
 * first verified green still closes the issue. If the defect returns, the stable-title
 * reporter reopens the same thread and adds the new evidence; no chronic issue is
 * allowed to become an unbounded open queue item.
 *
 * MEASURED, both repos:
 *   - corpus #76 / #77, closed 2026-08-09T08:25:1{4,7}Z with "✅ Auto-resolved — the
 *     failing check is green again". Neither fix had been applied: `scripts/lib/
 *     npm-ci-retry.sh` was a 404 and `fast-publish-article.yml` still ran a bare
 *     `npm ci`. #77 was then REOPENED by a human at 12:13:57Z and re-closed by this
 *     very reconciler at 12:17:55Z — four minutes later.
 *   - this repo: `CI Failure: PR auto-rebase (near-merge only, no-Claude)` came back as a
 *     NEW issue EIGHT times in thirteen days (#4712, #4977, #5038, #5054, #5090, #5144,
 *     #5145, #5173) — same structural defect, a fresh issue each time because the
 *     previous one had been closed. Ten issues here have ever had a failure title and
 *     the `blocked-workflows-scope` label; all ten carried that marker as their LAST
 *     verdict, and six were auto-closed by this script on green.
 *
 * THE SIGNAL — the LAST `<!-- FIX_OUTCOME: <code> -->` marker in the issue's comments,
 * restricted to the three BLOCKED codes (see STRUCTURAL_OUTCOMES). That marker is the
 * fixer's own verdict: `blocked-*` means "the root cause was found and a fix was
 * written, and the automation cannot push it" — a permission/credential fact that no
 * amount of green changes. Parsed with the same regex and the same last-marker-wins rule
 * followup-drainer.mjs already uses, so there is one reading of the marker in the repo.
 *
 * WHY NOT the other two candidates — both were falsified against the incident, not
 * reasoned about:
 *   - the `blocked-workflows-scope` LABEL: absent from corpus #76/#77 (labels were
 *     `bug, agent:triaged, fu-prio:high, fu-parked, priority:high`). Only
 *     check-workflows-scope.mjs's applyBlockedOutcome() applies it, and that function
 *     posts the SAME marker in the same breath; the followup-drainer pre-flight path
 *     that actually parked #76/#77 posts the marker with NO label. Marker ⊋ label: the
 *     label adds zero coverage where the marker fires and misses the incident itself.
 *   - the `fu-parked` LABEL: too wide, and wide in the worst direction. The drainer
 *     parks after MAX_ATTEMPTS, and the documented road to `fu-attempt:3 → fu-parked`
 *     runs through three Claude quota 429s (followup-drainer.mjs, claude-rate-limit.mjs
 *     naming #5004/#5001/#4974). `fu-parked` therefore means "out of the active queue",
 *     transient causes included — holding on it would pin open the exact class this
 *     reconciler exists to close.
 *
 * The former chronic/recurrence/structural holds were the source of immortal issue
 * threads: a green run could never close them, even when the owner had explicitly
 * chosen “one OK”. The same pure functions still calculate their evidence for logs and
 * close comments. A chronic marker may therefore be de-escalated on close, but it is
 * not a permission to keep the issue open.
 *
 * ALGORITHM for `Crawler Failure:` issues — DIFFERENT since the crawler-workflow
 * consolidation (2026-07, see scripts/generate-crawler-group-workflows.mjs): 581
 * individual per-crawler workflows were replaced by 24 grouped `crawler-group-*.yml`
 * workflows, each running ~25 crawlers as concurrent `background: true` steps inside
 * ONE job. `Crawler Failure:` titles now embed `Run <slug>` (the crawler's OWN
 * background-step name, baked in as a literal at generation time — see that script's
 * "HAZARD FIX 3" comment) instead of a dispatchable workflow name, because
 * `${{ github.workflow }}` would otherwise resolve to the shared GROUP's name for every
 * crawler in it. `Run <slug>` cannot be looked up via `gh run list -w <name>` (it isn't a
 * workflow) — it identifies one STEP inside a group's shared job. So for these:
 *   1. Extract the crawler slug from `Run <slug>`.
 *   2. Find which `crawler-group-*.yml` file currently contains that crawler (greps each
 *      group file's `id: crawler-<slug>` markers — group membership can shift whenever
 *      the generator re-runs, so this is resolved fresh each time, not cached).
 *   3. Ask GitHub for that GROUP workflow's most-recent COMPLETED run on the
 *      production generation refs (`crawler-generation-shadow-<token>`) plus
 *      `main` for legacy/local runs. The old `-b main` query never saw the
 *      shadow runs that actually execute the crawlers.
 *   4. Fetch that run's job(s) via the Jobs API and find the STEP named `Run <slug>`
 *      inside it. Its API `conclusion` is NOT the crawler's outcome: the step is
 *      `continue-on-error: true`, so GitHub reports `success` even when the crawler
 *      failed (measured 2026-09-27, corpus run 36328240478: 5 failed members, all
 *      `success`). decideCrawlerMemberConclusion() resolves the real outcome: a green
 *      group job proves every member succeeded; a red one is read through the
 *      aggregate's per-member annotations (`<slug>: crawler exited with status N`).
 *   5. If that member outcome is `success` and the run started after the issue was
 *      opened → close, exactly as the non-crawler path (one green is sufficient).
 *      Otherwise (failed, or not provable) keep open.
 *   If the crawler can't be found in any current group file (renamed/removed), or the
 *   step can't be found in the run's job list (renamed background step id) → keep open
 *   (same conservative bias as the "no completed run" case).
 *
 * Best-effort and idempotent: safe to run on a schedule. `--dry-run` reports without
 * mutating. `--verdicts-out <file>` writes one `{ number, title, action, reason, runId,
 * runRepo }` per examined issue (dry-run included): the verdict is the one
 * `decideFailureIssueClose()` returns, so a consumer reads it instead of recomputing it.
 * Scope is strictly the three auto-generated failure-title prefixes; follow-up,
 * tracker, validation-failure and other issues are never touched.
 *
 * Known edge: a workflow whose failure title names something that does NOT equal its
 * `name:` is classified as a missing workflow by `gh run list -w <title>`; the issue stays
 * open with that reason instead of being silently indistinguishable from an API failure.
 *
 * This docstring used to claim `persist-job-stats` was the ONLY such workflow. It was
 * not — there were three — and the count is now MEASURED rather than asserted, by
 * `node scripts/ci/failure-issue-inventory.mjs --json` (rows carrying a `detail`), and
 * pinned as a shrink-only baseline in tests/failure-issue-closers.test.ts.
 *
 * As of #5437 that baseline is EMPTY: all three (persist-job-stats, fast-publish-article,
 * crawl-events) now build their title from `${{ github.workflow }}` instead of a
 * hand-copied literal, so the title cannot drift from the `name:` even if the workflow is
 * renamed later. The renames were done in the one window where they were safe — no issue
 * with any of the OLD titles was open at the time (`gh issue list --state open --search
 * 'in:title "<old>"'`, empty for all three), because dedup is by title and a rename
 * orphans whatever is already open.
 *
 * If a new mismatch ever appears, fixing it belongs in its own workflow file, not here,
 * and under the same window rule.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGithubIssueByNumber, commentOnGithubIssue, isFailureReportingDisabled } from '../lib/github-issue-creator.mjs';
import { isCrawlerGenerationToken } from '../lib/crawler-generation-token.mjs';
import { createdFromFilter, createdSinceFilter } from './lib/run-listing-window.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOWS_DIR = path.join(REPO_ROOT, '.github', 'workflows');

const DRY_RUN = process.argv.includes('--dry-run');
// Stable titles minted by github-issue-creator.mjs failure reporters. For `Workflow`/`CI`
// prefixes, group 2 is the canonical workflow name accepted by `gh run list -w <name>`.
// Loop-clock run-name decorations are normalized by `failureRunHistorySource` for old
// issues; new timeout reports resolve the name through the stable workflow id. For
// `Crawler` prefixes (post-consolidation), group 2 is instead the literal `Run <slug>`
// background-step identifier — see the module docstring above.
export const TITLE_RE = RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE;
export const CRAWLER_STEP_RE = /^Run (.+)$/;
export const L7_RECOVERY_WORKFLOW_NAME = 'Loop L7 experiment allocator';
export const L7_RECOVERY_ARTIFACT_PREFIX = 'loop-l7-experiment-allocator-';
// Kept local because this reconciler is an identical corpus-loop twin with a
// deliberately bounded import graph.
const CORPUS_RUNNER_ISSUE_LABEL = 'corpus-runner';
const REPO = process.env.GH_REPO || process.env.GITHUB_REPOSITORY || '';
// I crawler vengono ancora definiti nel sito, ma dopo la migrazione cross-repo le
// loro run possono vivere nel corpus. Il workflow del sito imposta questo override;
// il gemello del corpus resta sul default locale.
const CRAWLER_RUN_REPO = process.env.CRAWLER_RUN_REPO || REPO;
export const CORPUS_ACCOUNT_PAUSED = process.env.CORPUS_ACCOUNT_PAUSED === 'true';
// Separato dal token che modifica le issue del sito: GITHUB_TOKEN e' limitato
// al repository della run e non puo' leggere Actions nel corpus.
const CRAWLER_RUN_GH_TOKEN = process.env.CRAWLER_RUN_GH_TOKEN
  || process.env.CORPUS_GITHUB_PAT
  || '';

/**
 * The generic reconciler owns GitHub Actions histories. Cloud Run corpus-runner
 * alarms share a failure-title prefix but have a separate owner and recovery
 * signal; they must not be looked up as Actions workflows by title.
 */
export function isGitHubActionsFailureIssue(issue) {
  if (!TITLE_RE.test(String(issue?.title ?? ''))) return false;
  const labels = Array.isArray(issue?.labels)
    ? issue.labels.map((label) => (typeof label === 'string' ? label : label?.name))
      .filter((label) => typeof label === 'string')
      .map((label) => label.trim().toLowerCase())
    : [];
  return !labels.includes(CORPUS_RUNNER_ISSUE_LABEL);
}

export function isL7RecoveryIssue(issue) {
  return issue?.title === `CI Failure: ${L7_RECOVERY_WORKFLOW_NAME}`
    && issue?.workflow === L7_RECOVERY_WORKFLOW_NAME;
}

function isSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/iu.test(value);
}

/**
 * Validate the artifact from the exact green L7 run before the generic failure
 * closer is allowed to resolve its issue. A healthy operationally-idle run is
 * not a measured experiment outcome and cannot prove recovery.
 */
export function validateL7RecoveryProof({ issue, run, proof } = {}) {
  if (!isL7RecoveryIssue(issue)) return { ok: true, reason: 'not-l7-recovery-issue' };
  if (!proof || typeof proof !== 'object') return { ok: false, reason: 'l7-recovery-proof-missing' };
  const runId = Number(run?.databaseId);
  if (!Number.isSafeInteger(runId) || runId < 1
      || proof.runId !== runId
      || proof.artifactName !== `${L7_RECOVERY_ARTIFACT_PREFIX}${runId}`) {
    return { ok: false, reason: 'l7-recovery-proof-run-mismatch' };
  }
  if (!isSha(run?.headSha) || proof.sha !== run.headSha) {
    return { ok: false, reason: 'l7-recovery-proof-sha-mismatch' };
  }
  const evidence = proof.evidence;
  const runIdentity = evidence?.run;
  if (evidence?.schemaVersion !== 1
      || evidence?.loopId !== 'L7'
      || runIdentity?.runId !== String(runId)
      || runIdentity?.sha !== run.headSha
      || runIdentity?.workflow !== L7_RECOVERY_WORKFLOW_NAME
      || (run?.repository && runIdentity?.repository !== run.repository)) {
    return { ok: false, reason: 'l7-recovery-proof-run-mismatch' };
  }
  if (evidence.operationalState === 'idle') {
    return { ok: false, reason: 'l7-recovery-idle-unmeasured' };
  }
  if (evidence.healthOk !== true
      || evidence.operationallyHealthy !== true
      || evidence.evidenceComplete !== true
      || evidence.policyCompliant !== true
      || evidence.outcomePolicyCompliant !== true
      || evidence.lifecycleCompliant !== true) {
    return { ok: false, reason: 'l7-recovery-outcome-unmeasured' };
  }
  const outcome = evidence.outcome;
  const requiredFields = ['generatedAt', 'numerator', 'denominator'];
  if (!outcome
      || !['observed', 'zero'].includes(outcome.status)
      || outcome.independent !== true
      || !Array.isArray(outcome.missingFields)
      || outcome.missingFields.length !== 0
      || !Array.isArray(outcome.requiredFieldsPresent)
      || requiredFields.some((field) => !outcome.requiredFieldsPresent.includes(field))
      || !Number.isFinite(outcome.numerator)
      || outcome.numerator < 0
      || !Number.isFinite(outcome.denominator)
      || outcome.denominator <= 0
      || !isSha(evidence.run.sha)
      || !Number.isFinite(Date.parse(outcome.observedAt))) {
    return { ok: false, reason: 'l7-recovery-outcome-unmeasured' };
  }
  if ((outcome.status === 'zero' && outcome.numerator !== 0)
      || evidence.outcomeProvenance?.ok !== true
      || evidence.outcomeProvenance?.measuredClaim !== true) {
    return { ok: false, reason: 'l7-recovery-provenance-invalid' };
  }
  return { ok: true, reason: 'l7-recovery-measured-outcome', evidence };
}

function isCrossRepositoryRun(repo, issueRepo = REPO, runRepo = CRAWLER_RUN_REPO) {
  return Boolean(repo && runRepo && repo === runRepo && repo !== issueRepo);
}

// ── Structural hold (#5454) ───────────────────────────────────────────────────────────

// Canonical shape of the `<!-- FIX_OUTCOME: <code> -->` marker the fixer posts.
// Defined HERE and imported by the other scripts/ci consumers (followup-drainer,
// needs-human-prepass, harvest-agent-lessons): re-declaring the literal per file
// let the parsers drift apart silently. This module keeps it as a local literal
// rather than importing it from a shared lib because it is `mode: identical` in
// the corpus loop-sync manifest and must stay copyable with only
// scripts/lib/github-issue-creator alongside it — a constraint on what it may
// import, not on who may import FROM it (same as `TITLE_RE`).
export const FIX_OUTCOME_RE = /<!--\s*FIX_OUTCOME:\s*([a-z0-9-]+)\s*-->/i;

// Canonical terminal vocabulary. Consumers may classify a marker differently
// (for example, `blocked-*` is structural context for this reconciler), but
// they must not invent a second spelling for the same terminal state.
export const FIX_OUTCOME = Object.freeze({
  PR_CREATED: 'pr-created',
  BLOCKED_WORKFLOWS_SCOPE: 'blocked-workflows-scope',
  BLOCKED_SECRETS: 'blocked-secrets',
  BLOCKED_ADMIN_SETTINGS: 'blocked-admin-settings',
  NO_ROOT_CAUSE: 'no-root-cause',
  OVERLAP_SKIP: 'overlap-skip',
  PR_ALREADY_OPEN: 'pr-already-open',
  ALREADY_FIXED: 'already-fixed',
  REVENUE_TRACKER_MANUAL: 'revenue-tracker-manual',
  NO_PR_UNSPECIFIED: 'no-pr-unspecified',
  MAX_TURNS: 'max-turns',
  RATE_LIMITED: 'rate-limited',
  SKIP_DUPLICATE_DIAGNOSIS: 'skip-duplicate-diagnosis',
});
export const FIX_OUTCOME_CODES = Object.freeze(Object.values(FIX_OUTCOME));

/**
 * Verdicts that mean "root cause found, fix written, automation cannot apply it".
 * Deliberately NOT the whole FIX_OUTCOME vocabulary:
 *   `pr-created`     → the fix is in flight and its PR carries `Closes #n`; holding here
 *                      would double-handle what the PR layers already own.
 *   `already-fixed`  → applied by definition.
 *   `no-root-cause`  → nothing was written down, so closing loses nothing — holding it
 *                      would be pure graveyard.
 *   `overlap-skip` / `pr-already-open` → scheduling, resolved by the next pass.
 *   `rate-limited`   → transient by construction; check-quota-backoff.mjs re-queues.
 */
export const STRUCTURAL_OUTCOMES = Object.freeze([
  FIX_OUTCOME.BLOCKED_WORKFLOWS_SCOPE,
  FIX_OUTCOME.BLOCKED_SECRETS,
  FIX_OUTCOME.BLOCKED_ADMIN_SETTINGS,
]);

/** Idempotency marker for the "held open" comment — posted once, never per pass. */
export const HOLD_MARKER = '<!-- CLOSE_RECOVERED: structural-hold -->';

/** Graveyard valve. See docstring valve 3 for why 14 and not "forever". */
// 9, non 14. Il `followup-drainer` — anch'esso `mode: identical`, quindi vivo
// su entrambi i repo — chiude per age-out a FOLLOWUP_AGEOUT_DAYS=10 le issue
// che `classifyIssue` instrada in coda, e i titoli «Workflow Failure:» /
// «CI Failure:» ci finiscono tutti (osservato: #4641 chiusa a 13,4 giorni con
// «Auto-chiusa dal followup-drainer»). Un TTL a 14 sarebbe quindi in gran parte
// IRRAGGIUNGIBILE: la diagnosi verrebbe buttata da un altro strato, ~4 giorni
// prima, con una nota («mai entrato in lavorazione») falsa per una issue tenuta
// apposta. Stare sotto i 10 rende questo TTL quello che decide davvero.
export const DEFAULT_HOLD_MAX_DAYS = 9;

function holdMaxDays() {
  const raw = Number(process.env.CLOSE_RECOVERED_HOLD_MAX_DAYS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HOLD_MAX_DAYS;
}

/**
 * The LAST `<!-- FIX_OUTCOME: <code> -->` in a comment list, as `{ code, at }`, or null.
 *
 * "Last" is by comment timestamp, not array position: the REST listing is oldest-first
 * today, but ordering is not part of that contract and a wrong pick here inverts the
 * decision (an old `blocked-*` beating a newer `pr-created` would pin the issue open
 * forever). Comments without a parseable timestamp keep their relative array position,
 * so a caller passing plain `{ body }` objects still gets last-wins.
 *
 * Accepts both `createdAt` (gh --json) and `created_at` (REST) spellings.
 *
 * @param {Array<{body?: string, createdAt?: string, created_at?: string}>} comments
 */
export function lastFixOutcome(comments) {
  if (!Array.isArray(comments)) return null;
  const ordered = comments
    .map((c, i) => {
      const stamp = Date.parse(c?.createdAt ?? c?.created_at ?? '');
      return { c, i, t: Number.isNaN(stamp) ? null : stamp };
    })
    .sort((a, b) => (a.t !== null && b.t !== null && a.t !== b.t ? a.t - b.t : a.i - b.i));

  let found = null;
  for (const { c, t } of ordered) {
    const m = FIX_OUTCOME_RE.exec(String(c?.body || ''));
    if (m) found = { code: m[1].toLowerCase(), at: t };
  }
  return found;
}

/** True when any comment already carries the hold marker (so we comment once). */
export function alreadyHeld(comments) {
  return Array.isArray(comments)
    && comments.some((c) => String(c?.body || '').includes(HOLD_MARKER));
}

/**
 * Decide whether a recovered issue must be HELD OPEN instead of closed.
 *
 * Called only once the check is already green and the green run post-dates the issue —
 * i.e. exactly at the moment the old code would have closed.
 *
 * @param {Array|null} comments  the issue's comments, or `null` when unreadable
 * @param {{ issueCreatedAt?: string, now?: number, maxDays?: number }} [opts]
 * @returns {{ hold: boolean, code: string|null, unknown: boolean, notified: boolean,
 *            ageDays: number|null, reason: string }}
 */
export function decideStructuralHold(comments, opts = {}) {
  const now = opts.now ?? Date.now();
  const maxDays = opts.maxDays ?? holdMaxDays();
  const ageInDays = (ms) => (now - ms) / 86400000;

  // Unreadable comments: we cannot tell transient from structural. Hold — but bounded by
  // the SAME TTL, measured on the issue itself, so a permanently failing read degrades
  // to "closes late", not "never closes". `notified: true` suppresses the comment: we
  // would not be able to see our own marker, so posting one would spam every pass.
  if (comments === null || comments === undefined) {
    const opened = Date.parse(opts.issueCreatedAt ?? '');
    const age = Number.isNaN(opened) ? null : ageInDays(opened);
    if (age !== null && age > maxDays) {
      return {
        hold: false,
        code: null,
        unknown: true,
        notified: true,
        ageDays: age,
        reason: `comments unreadable and issue is ${age.toFixed(1)}d old (> ${maxDays}d TTL) — closing`,
      };
    }
    return {
      hold: true,
      code: null,
      unknown: true,
      notified: true,
      ageDays: age,
      reason: 'comments unreadable — holding until the next pass (bounded by the TTL)',
    };
  }

  const verdict = lastFixOutcome(comments);
  if (!verdict) {
    return { hold: false, code: null, unknown: false, notified: false, ageDays: null, reason: 'no FIX_OUTCOME verdict — transient by default' };
  }
  if (!STRUCTURAL_OUTCOMES.includes(verdict.code)) {
    return { hold: false, code: verdict.code, unknown: false, notified: false, ageDays: null, reason: `last verdict '${verdict.code}' is not structural` };
  }

  // F3: un verdetto il cui commento non ha timestamp parsabile lasciava `age`
  // a null, saltava il ramo TTL e teneva la issue in hold PER SEMPRE — cioe'
  // la quinta valvola non c'era. Si ricade sull'eta' della issue, esattamente
  // come fa gia' il ramo «commenti illeggibili» qui sopra: un hold non deve
  // mai poter essere illimitato, qualunque cosa non si riesca a leggere.
  let age = verdict.at === null ? null : ageInDays(verdict.at);
  if (age === null) {
    const opened = Date.parse(opts.issueCreatedAt ?? '');
    if (!Number.isNaN(opened)) age = ageInDays(opened);
  }
  if (age !== null && age > maxDays) {
    return {
      hold: false,
      code: verdict.code,
      unknown: false,
      notified: alreadyHeld(comments),
      ageDays: age,
      reason: `structural verdict '${verdict.code}' is ${age.toFixed(1)}d old (> ${maxDays}d TTL) — stale diagnosis, closing`,
    };
  }
  return {
    hold: true,
    code: verdict.code,
    unknown: false,
    notified: alreadyHeld(comments),
    ageDays: age,
    reason: `last verdict '${verdict.code}' is structural — the written fix was never applied`,
  };
}

/** The one comment the hold posts. Contains HOLD_MARKER, which makes it idempotent. */
export function structuralHoldNote({ code, workflow, runUrl, maxDays = DEFAULT_HOLD_MAX_DAYS } = {}) {
  return [
    `⏸️ **Sintomo rientrato, issue tenuta aperta.** L'ultimo run${workflow ? ` di \`${workflow}\`` : ''} è verde${runUrl ? ` (${runUrl})` : ''}, quindi il *sintomo* non c'è più.`,
    '',
    `Non la chiudo: l'ultimo verdetto registrato qui è \`${code}\`, cioè la root cause è stata trovata e **il fix è scritto nei commenti ma non è mai stato applicato** (l'automazione non ha i permessi per pusharlo). Il guasto è strutturale: si ripresenta appena ricapita la condizione che l'ha causato, e chiuderla ora butterebbe via il fix già scritto.`,
    '',
    `Si sblocca da sola: appena il fix atterra, il verdetto successivo (\`pr-created\` / \`already-fixed\`) rende la issue di nuovo chiudibile e questo reconciler la chiude al giro dopo, senza che nessuno debba toccarla.`,
    '',
    `Valvola anti-cimitero: se \`${code}\` resta l'ultimo verdetto per più di ${maxDays} giorni con il check verde, la issue viene chiusa comunque.`,
    '',
    HOLD_MARKER,
  ].join('\n');
}

/** The note posted just before a TTL-released close, so the close is never silent. */
export function ttlReleaseNote({ code, maxDays = DEFAULT_HOLD_MAX_DAYS, ageDays } = {}) {
  const age = typeof ageDays === 'number' ? `${ageDays.toFixed(1)} giorni` : `oltre ${maxDays} giorni`;
  return [
    `🗓️ **Chiusa dopo il TTL del hold strutturale.** Il verdetto \`${code}\` è fermo da ${age} (soglia: ${maxDays}) e nel frattempo il check è tornato verde e non è più fallito.`,
    '',
    'Una diagnosi che nessuno applica per così a lungo, su un guasto che non si ripresenta, è una diagnosi stantia — non un fix in coda. Se il guasto torna, il reporter riapre questa stessa issue (dedup per titolo) con il contesto nuovo.',
  ].join('\n');
}

/** The note posted when a fresh structural diagnosis is context, not a close gate. */
export function structuralObservationNote({ code, workflow, runUrl } = {}) {
  return [
    `🧭 **Sintomo rientrato: chiusa dopo un solo verde.** L'ultimo run${workflow ? ` di \`${workflow}\`` : ''} è verde${runUrl ? ` (${runUrl})` : ''}.`,
    '',
    `Il thread conserva il verdetto strutturale \`${code}\` come contesto diagnostico, ma la policy di chiusura richiede un solo recupero verificato: se il guasto ricompare, il reporter riapre questa stessa issue con la nuova evidenza.`,
  ].join('\n');
}

// ── Recurrence gate (#249) ────────────────────────────────────────────────────────────
//
// IL DIFETTO CHE CHIUDE. Fino a qui il reconciler rispondeva a una sola domanda —
// «l'ULTIMA run è verde?» — e su un guasto INTERMITTENTE quella domanda ha sempre
// risposta sì: un fallimento al 20% produce una run verde entro pochi minuti. La
// issue si chiude, il reporter la riapre alla ricorrenza successiva, e il ciclo
// gira all'infinito senza che nessuno la veda mai aperta.
//
// MISURATO su questo repo (2026-08-18), issue #249 `Workflow Failure: Generate Blog
// Article`, il guasto che stava bruciando più produzione di qualunque altro:
//   - 42 run di `generate-article.yml` su 69 fallimenti dal 13-08 sono un wedge
//     (processo piantato, SIGKILL a 2400+60s): 26,6 ore di runner in 5 giorni, e
//     dal 17-08 è l'UNICA causa di fallimento (12 su 12 il 17, 2 su 2 il 18);
//   - la issue ha 83 commenti, 45 dei quali `🔁` di ricorrenza, ed è stata
//     auto-chiusa 37 volte in 7 giorni. Vive fra i 5 e i 40 minuti per volta,
//     quindi non entra MAI né nella coda del fixer né in un triage umano.
// È il rovescio dello «stato orfano»: lì il ciclo lasciava appeso un lavoro morto,
// qui cancella un segnale vivo.
//
// LA MISURA CHE DISCRIMINA, e perché non è il verde. Replay dei 36 momenti di
// auto-chiusura di #249 coperti dallo storico run (`gh run list -w 'Generate Blog
// Article' -b main -L 900`):
//   - streak di run verdi consecutive al momento della chiusura: min 0, mediana 4,
//     MAX 19. Una soglia sulla sola streak non discrimina niente — 19 verdi di fila
//     su un guasto che il giorno dopo brucia altre 12 run;
//   - fallimenti nelle 24h precedenti: MIN 6, mediana 17. Nelle 6h precedenti:
//     MIN 2, mediana 4. Cioè: in ognuna delle 36 chiusure il guasto aveva già
//     colpito almeno due volte nella finestra recente.
// Il conteggio dei fallimenti in una finestra RECENTE è quindi il segnale, e la
// streak da sola non lo è. Restano entrambe le condizioni perché la streak copre
// il caso opposto, osservato: 2 chiusure su 36 sono avvenute con l'ultima run
// completata ROSSA (corsa fra il listing e la run in corso).
//
// I PARAMETRI, e la misura da cui escono. Finestra 8h, `maxRecurrences` 1,
// `minGreenStreak` 3, valvola sul tasso al 2%. Replay in avanti (passata oraria
// dal primo auto-close coperto dallo storico) su tutte le 9 issue di fallimento
// con storico run disponibile:
//   - 8 su 9 si chiudono lo stesso, con ritardo mediano ~6h (0h, 0h, 1h, 2h, 5h,
//     6h, 9h, 13h) rispetto alla chiusura di oggi;
//   - #249 NON si chiude mai nei 5,5 giorni di storico — che è il risultato voluto,
//     perché il guasto in quei 5,5 giorni non è mai stato risolto.
// Finestre più larghe (18h/24h) tengono aperte anche #411 e #412 (5-8 fallimenti
// in 24h, fast-publish-article e Publish article data API): stringono troppo, e
// il numero di chiusure crolla da 9 a 6. Finestre più strette (6h) lasciano
// chiudere anche #249 (dopo 77h). 8h è il punto in cui le due curve si separano.
//
// PERCHÉ ANCHE UNA VALVOLA SUL TASSO. Il conteggio assoluto penalizza i workflow ad
// alta cadenza: `Generate Blog Article` gira ~170 volte al giorno, quindi 2
// fallimenti in 8h sono l'1,2% delle sue run. Senza valvola, un workflow che gira
// ogni 5 minuti resterebbe pinnato aperto da un flake trascurabile. Con la valvola
// al 2% il caso trascurabile chiude comunque — e NON copre #249: nei 36 momenti di
// chiusura il suo tasso su 24h era al minimo 4,9% (mediana 12%), sempre sopra.
//
// PERCHÉ NON CAMBIA NIENTE PER I WORKFLOW LENTI. Se nella finestra non è fallito
// niente (`failures === 0`) si chiude subito, senza chiedere la streak: un cron
// giornaliero che ha fallito una volta ed è tornato verde ha finestra vuota, e
// deve chiudersi come si chiudeva prima. Il requisito 1 — la chiusura automatica
// resta per il guasto transitorio davvero rientrato — è qui, non altrove.

/** La finestra recente su cui si misura la ricorrenza. Vedi la misura qui sopra. */
export const DEFAULT_RECURRENCE_WINDOW_HOURS = 8;

/**
 * A green wrapper run is recovery evidence only when these jobs actually ran.
 *
 * `deploy-publish.yml` is triggered by several `workflow_run` sources. Its admission
 * resolver deliberately exits green for an irrelevant source, while deploy and both
 * validators are skipped. GitHub still records the wrapper run as `success`, so the
 * workflow-level conclusion alone is not proof that the failing validation recovered.
 */
export const RECOVERY_REQUIRED_JOBS = Object.freeze({
  // A green issue-fix wrapper is recovery evidence only when the fixer job
  // itself ran successfully. A skipped/preflight-only wrapper must not turn a
  // terminal delivery lookup into a false green for the scheduled reconciler.
  'Issue fix (Codex Luna Max → PR)': Object.freeze([
    'fix',
  ]),
  // Names as the Jobs API reports them: `<caller job id> / <name or id of the called job>`.
  // #16956 (2026-11-04) replaced `validate-dist-postbuild` with the fast gate and this
  // list kept the old name, so every green publish was discarded as unproven and #9246
  // could not close. tests/close-recovered-history.test.ts resolves them from the YAML.
  'Publish to GitHub Pages (deploy + validate)': Object.freeze([
    'validate-dist / Validate sitemap and shard receipts',
    'validate-live / validate-live',
  ]),
  // L4 can finish green when path filters skip its export, audit, and evidence
  // recorder. A wrapper success only proves recovery when the audit job ran.
  'Loop L4 alert to return': Object.freeze([
    'audit',
  ]),
});

/** Named evidence steps that must succeed together in one job of the latest attempt. */
export const RECOVERY_REQUIRED_STEPS = Object.freeze({
  'Loop L4 alert to return': Object.freeze({
    audit: Object.freeze([
      'Export fresh L4 outcomes',
      'Audit alert to return',
      'Record canonical L4 evidence',
    ]),
  }),
});
/** Fallimenti tollerati nella finestra: 1 è quello che ha aperto la issue. */
export const DEFAULT_MAX_RECURRENCES = 1;
/** Run verdi consecutive richieste quando nella finestra c'è stato un fallimento. */
export const DEFAULT_MIN_GREEN_STREAK = 3;
/** Una sola run verde qualificante chiude anche il percorso branch/PR. */
export const DEFAULT_BRANCH_RECOVERY_GREEN_STREAK = 1;
/** Valvola per i workflow ad alta cadenza: sotto questo tasso il flake non pinna. */
export const DEFAULT_MAX_FAILURE_RATE = 0.02;

function envNumber(name, fallback, { min = 0 } = {}) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= min ? raw : fallback;
}

function recurrenceOptions() {
  return {
    windowHours: envNumber('CLOSE_RECOVERED_WINDOW_HOURS', DEFAULT_RECURRENCE_WINDOW_HOURS, { min: 1 }),
    maxRecurrences: envNumber('CLOSE_RECOVERED_MAX_RECURRENCES', DEFAULT_MAX_RECURRENCES),
    minGreenStreak: envNumber('CLOSE_RECOVERED_MIN_GREEN_STREAK', DEFAULT_MIN_GREEN_STREAK, { min: 1 }),
    maxFailureRate: envNumber('CLOSE_RECOVERED_MAX_FAILURE_RATE', DEFAULT_MAX_FAILURE_RATE),
  };
}

/**
 * Decide whether a recovered issue must be HELD OPEN because the failure RECURS.
 *
 * Pure: takes the run history it is given, never calls `gh`. `runs` is the workflow's
 * COMPLETED runs that actually ran, newest-first, as `recentCompletedRuns()` returns
 * them; workflow-level `skipped` runs are not observations. `null` (or an empty list)
 * means "no history available" — the crawler-step path, where a per-run Jobs
 * API call per historical run would be unaffordable. In that case the gate is a NO-OP and
 * the old behaviour stands, deliberately: silently changing the crawler family, which has
 * a different reporter and a different cadence, on a measurement taken on the workflow
 * family is exactly the kind of unannounced side effect this repo keeps biting on.
 *
 * SCOPE OF THAT PROMISE: it covers THIS gate only, and it is a cost argument, not a
 * semantic one. The chronic-recurrence gate further down reads the issue's COMMENTS,
 * which cost the same single call for every family, so it does apply to
 * `Crawler Failure:` — measured on that family, see the "SOGLIA" block there. Do not
 * read "the crawler family is untouched" out of this paragraph: it is not true of the
 * file as a whole, and #5139 is the issue that proves it.
 *
 * @param {Array<{conclusion?: string, createdAt?: string}>|null} runs newest-first
 * @param {{ now?: number, windowHours?: number, maxRecurrences?: number,
 *           minGreenStreak?: number, maxFailureRate?: number }} [opts]
 * @returns {{ hold: boolean, failures: number, sample: number, rate: number,
 *             streak: number, windowHours: number, measured: boolean, reason: string }}
 */
export function decideRecurrenceHold(runs, opts = {}) {
  const now = opts.now ?? Date.now();
  const defaults = recurrenceOptions();
  const windowHours = opts.windowHours ?? defaults.windowHours;
  const maxRecurrences = opts.maxRecurrences ?? defaults.maxRecurrences;
  const minGreenStreak = opts.minGreenStreak ?? defaults.minGreenStreak;
  const maxFailureRate = opts.maxFailureRate ?? defaults.maxFailureRate;
  const none = (reason) => ({
    hold: false, failures: 0, sample: 0, rate: 0, streak: 0, windowHours, measured: false, reason,
  });

  if (!Array.isArray(runs) || runs.length === 0) {
    return none('no run history available — recurrence gate not applicable');
  }

  // Streak over the WHOLE history, not just the window: a long green streak that
  // predates the window is still evidence, and a workflow slower than the window
  // would otherwise have no streak at all.
  let streak = 0;
  for (const r of runs) {
    if (r?.conclusion === 'success') streak++;
    else break;
  }

  const cutoff = now - windowHours * 3600 * 1000;
  const window = runs.filter((r) => {
    const t = Date.parse(r?.createdAt ?? '');
    return !Number.isNaN(t) && t >= cutoff;
  });
  const failures = window.filter((r) => r.conclusion !== 'success').length;
  const sample = window.length;
  const rate = sample ? failures / sample : 0;
  const pct = (rate * 100).toFixed(1);
  const stat = `${failures} fallimenti su ${sample} run in ${windowHours}h (${pct}%), streak verde ${streak}`;

  if (failures === 0) {
    return {
      hold: false, failures, sample, rate, streak, windowHours, measured: true,
      reason: `nessun fallimento nella finestra di ${windowHours}h — transitorio rientrato`,
    };
  }
  if (streak >= minGreenStreak && failures <= maxRecurrences) {
    return {
      hold: false, failures, sample, rate, streak, windowHours, measured: true,
      reason: `${stat} — un solo fallimento e ${streak} verdi dopo: transitorio`,
    };
  }
  if (streak >= minGreenStreak && rate <= maxFailureRate) {
    return {
      hold: false, failures, sample, rate, streak, windowHours, measured: true,
      reason: `${stat} — sotto la soglia del ${(maxFailureRate * 100).toFixed(1)}% su un workflow ad alta cadenza`,
    };
  }
  return {
    hold: true, failures, sample, rate, streak, windowHours, measured: true,
    reason: `${stat} — il guasto RICORRE: una run verde non lo risolve`,
  };
}

/** Marker di idempotenza del commento di ricorrenza: uno per passata di hold. */
export const RECURRENCE_HOLD_MARKER = '<!-- CLOSE_RECOVERED: recurrence-hold -->';

/** True quando il commento di ricorrenza è già stato postato dopo l'ultima riapertura. */
export function alreadyRecurrenceHeld(comments) {
  // Commenti illeggibili → `true`, cioè "non postare". Stessa scelta del
  // `notified: true` dello structural hold sullo stesso caso: non potendo vedere il
  // nostro marker, postare vorrebbe dire riscrivere il commento a OGNI passata oraria.
  // L'hold resta comunque in piedi: si perde la notifica, non la decisione.
  if (!Array.isArray(comments)) return true;
  // Solo DOPO l'ultima ricorrenza: se il guasto è tornato dopo il nostro commento, il
  // conteggio è cambiato e va riscritto. Senza questo, il conteggio nel thread resta
  // fermo al primo hold e la issue smette di dire quanto sta bruciando.
  let lastRecurrence = -1;
  let lastHold = -1;
  comments.forEach((c, i) => {
    const body = String(c?.body || '');
    if (body.includes(RECURRENCE_MARKER)) lastRecurrence = i;
    if (body.includes(RECURRENCE_HOLD_MARKER)) lastHold = i;
  });
  return lastHold > lastRecurrence;
}

/** Il commento che il recurrence hold posta. Contiene il conteggio, che è il punto. */
export function recurrenceHoldNote({ workflow, runUrl, decision } = {}) {
  const d = decision || {};
  return [
    `⏸️ **Ultima run verde, issue tenuta aperta: il guasto ricorre.** L'ultima run${workflow ? ` di \`${workflow}\`` : ''} è verde${runUrl ? ` (${runUrl})` : ''}, ma una run verde risponde a «il sintomo è tornato adesso?», non a «il guasto è stato risolto?».`,
    '',
    `**Misura sulle ultime ${d.windowHours ?? DEFAULT_RECURRENCE_WINDOW_HOURS}h di run su \`main\`:** ${d.failures ?? '?'} fallimenti su ${d.sample ?? '?'} run completate (${(((d.rate ?? 0) * 100)).toFixed(1)}%), con ${d.streak ?? '?'} run verdi consecutive in coda.`,
    '',
    'Un guasto intermittente produce sempre una run verde subito dopo: chiudere qui vorrebbe dire cancellare il segnale e riaprirlo alla ricorrenza successiva, senza che la issue resti aperta abbastanza da entrare in una coda. Si chiude da sola appena la finestra recente torna pulita — nessun intervento manuale richiesto.',
    '',
    RECURRENCE_HOLD_MARKER,
  ].join('\n');
}

// ── Chronic escalation (#249) ─────────────────────────────────────────────────────────
//
// Il gate qui sopra impedisce la chiusura FINCHÉ il guasto è caldo. Manca il caso
// cronico: una issue riaperta decine di volte in pochi giorni non deve ricominciare
// il ciclo nemmeno quando la finestra si sgombra per qualche ora — deve diventare
// VISIBILE e restare aperta. Il conteggio esiste già ed è leggibile senza inventare
// niente: `scripts/lib/github-issue-creator.mjs` marca OGNI ricorrenza con `🔁`
// (`RECURRENCE_MARKER`), sia la riapertura di una issue chiusa sia il commento su
// una issue già aperta, e `countRecentFailureEvents()` lì conta gli stessi commenti.
//
// QUESTO GATE VALE PER TUTTE E TRE LE FAMIGLIE, `Crawler Failure:` COMPRESA.
// È il punto in cui differisce dal gate di ricorrenza qui sopra, e la differenza non
// è un'incoerenza: quel gate legge lo STORICO DELLE RUN, che per uno step di
// background costerebbe una chiamata alla Jobs API per ogni run storica, e per questo
// lì è un no-op dichiarato. Questo legge i COMMENTI della issue, che costano una sola
// chiamata identica per ogni famiglia. Non c'è quindi una ragione di costo per
// esentare i crawler, e la ragione semantica punta nel verso opposto (vedi sotto).
//
// SOGLIA — misurata su DUE famiglie, perché sono due popolazioni diverse.
//
// Famiglia `Workflow Failure:`, 22 issue di fallimento chiuse di questo repo (massimo
// di commenti `🔁` in una finestra mobile di 168h): #249 → 45; #411 → 3; #62 → 2; le
// altre 19 → 0. Bimodale, nessuna coda da tarare: a 5 il gate scatta su #249 e su
// nessun'altra. #249 avrebbe superato la soglia già alla quinta ricorrenza, cioè
// giorni prima che il costo arrivasse a 26,6 ore.
//
// Famiglia `Crawler Failure:`, campione delle 60 issue chiuse più recenti del sito
// (`valerielinc-ops/frontaliere-si-o-no`, misurato il 2026-08-18 — è lì che vive
// questa famiglia: qui il corpus non ha crawler). Stesso massimo mobile a 168h:
// 54/60 → 0; poi 1, 2, 2, 4, 6, 9. Bimodale anche questa, con lo stacco fra 2 e 4.
// A 5 il gate scatta su 2/60 (3,3%): #5017 (9) e #4731 (6). La soglia misurata sulla
// famiglia `Workflow` regge quindi anche qui — ma ora è misurata, non presunta, ed è
// questa riga il motivo per cui `Crawler Failure:` non è esentata.
//
// PERCHÉ NON ESENTARLA. Al 2026-08-18 l'unica issue crawler aperta sul sito è #5139
// `Crawler Failure: Run grace`: 6 commenti `🔁` fra il 15-08 21:57 e il 18-08 09:55,
// e già `fu-parked` — cioè il drainer ha esaurito MAX_ATTEMPTS e ha smesso. È il caso
// #249 esatto su un'altra famiglia: esentare i crawler vorrebbe dire lasciare che il
// solo guasto cronico oggi osservabile continui a essere auto-chiuso a ogni run verde
// e riaperto alla ricorrenza dopo, che è il difetto che questo file ripara.
//
// I LABEL. `priority:urgent` perché il costo misurato lo è, e
// `automation-deferred` perché l'automazione ha già provato e si è fermata da sola:
// #249 porta `fu-parked`, che il drainer mette dopo MAX_ATTEMPTS. Gli altri `priority:*` vengono tolti, come fa
// `setIssuePriorityLabel()` nel creator, per non lasciare due priorità in conflitto
// sulla stessa issue. Best-effort: se un label non esiste nel repo, `gh` fallisce e
// il gate resta comunque un hold — il label è la visibilità, non la decisione.
//
// I LABEL SI TOLGONO. `automation-deferred` è un filtro di ESCLUSIONE, non un selettore:
// `scripts/ci/followup-drainer.mjs` lo usa per tenere una issue fuori dal pool dei
// retry parcheggiati (:1091) e fuori dal rescue `agent:fix` dei crawler (:1204).
// Applicarlo e non toglierlo mai renderebbe l'escalation una porta a senso unico: la
// issue si richiuderebbe quando la finestra si svuota, ma una riapertura successiva
// ripartirebbe già esclusa da ogni coda automatica, per sempre. Quindi quando il
// conteggio rientra sotto soglia i label cronici vengono rimossi — vedi
// `decideChronicDeescalation()`. Il `priority:*` non si ripristina perché non serve:
// alla ricorrenza successiva è il reporter a riscriverlo (`setIssuePriorityLabel()`
// in github-issue-creator.mjs), e nel frattempo la issue sta per essere chiusa.

/**
 * Lo stesso marker che il reporter scrive su ogni ricorrenza.
 *
 * È una COPIA di `RECURRENCE_MARKER` in `scripts/lib/github-issue-creator.mjs:75`, che
 * lì è privato: un contratto senza forma di import, quindi invisibile a ogni guard che
 * segue gli import. Se il creator cambiasse marker, `countRecurrences()` tornerebbe 0,
 * il gate cronico morirebbe in silenzio e la CI resterebbe verde. Lo tiene ancorato una
 * asserzione grep nella suite `close-recovered-recurrence` — qui
 * `generator/tests/close-recovered-recurrence.test.mjs`, sul sito la gemella sotto
 * `tests/` in TypeScript — con la stessa tecnica che ancora il template del titolo.
 */
export const RECURRENCE_MARKER = '🔁';
/** Ricorrenze nella finestra oltre le quali la issue è cronica e non si richiude. */
export const DEFAULT_CHRONIC_RECURRENCES = 5;
/** Finestra mobile del conteggio cronico. */
export const DEFAULT_CHRONIC_WINDOW_HOURS = 168;
/** Marker di idempotenza dell'escalation: label e commento una volta sola. */
export const CHRONIC_MARKER = '<!-- CLOSE_RECOVERED: chronic-recurrence -->';
/** I label che rendono visibile una issue cronica. */
export const CHRONIC_LABELS = Object.freeze(['priority:urgent', 'automation-deferred']);
/** I `priority:*` che l'escalation rimuove per non lasciarne due in conflitto. */
export const SUPERSEDED_PRIORITY_LABELS = Object.freeze(['priority:high', 'priority:medium', 'priority:low']);

/**
 * Quante ricorrenze (`🔁`) sono state registrate sulla issue nella finestra.
 *
 * La creazione della issue stessa NON conta: è il primo fallimento, non una ricorrenza.
 *
 * @param {Array|null} comments
 * @param {{ now?: number, windowHours?: number }} [opts]
 */
export function countRecurrences(comments, opts = {}) {
  if (!Array.isArray(comments)) return 0;
  const now = opts.now ?? Date.now();
  const windowHours = opts.windowHours ?? DEFAULT_CHRONIC_WINDOW_HOURS;
  const cutoff = now - windowHours * 3600 * 1000;
  return comments.filter((c) => {
    if (!String(c?.body || '').includes(RECURRENCE_MARKER)) return false;
    const t = Date.parse(c?.createdAt ?? c?.created_at ?? '');
    return Number.isNaN(t) ? true : t >= cutoff;
  }).length;
}

/**
 * Decide l'escalation cronica. `escalate` è vero solo al primo passaggio sopra soglia
 * (poi il marker lo spegne), `hold` resta vero finché la issue è cronica.
 *
 * @param {Array|null} comments
 * @param {{ now?: number, windowHours?: number, threshold?: number }} [opts]
 */
export function decideChronicEscalation(comments, opts = {}) {
  const threshold = opts.threshold
    ?? envNumber('CLOSE_RECOVERED_CHRONIC_RECURRENCES', DEFAULT_CHRONIC_RECURRENCES, { min: 1 });
  const windowHours = opts.windowHours
    ?? envNumber('CLOSE_RECOVERED_CHRONIC_WINDOW_HOURS', DEFAULT_CHRONIC_WINDOW_HOURS, { min: 1 });
  const count = countRecurrences(comments, { now: opts.now, windowHours });
  if (count < threshold) {
    return { hold: false, escalate: false, count, threshold, windowHours, reason: `${count} ricorrenze in ${windowHours}h (soglia ${threshold})` };
  }
  const notified = Array.isArray(comments)
    && comments.some((c) => String(c?.body || '').includes(CHRONIC_MARKER));
  return {
    hold: true,
    escalate: !notified,
    count,
    threshold,
    windowHours,
    reason: `CRONICA: ${count} ricorrenze in ${windowHours}h (soglia ${threshold}) — non si richiude da sola`,
  };
}

/** Il commento dell'escalation. Non contiene `🔁`: non deve gonfiare il proprio contatore. */
export function chronicEscalationNote({ workflow, decision } = {}) {
  const d = decision || {};
  return [
    `🔒 **Guasto cronico: questa issue non verrà più auto-chiusa.** ${d.count ?? '?'} ricorrenze registrate in ${d.windowHours ?? DEFAULT_CHRONIC_WINDOW_HOURS}h${workflow ? ` su \`${workflow}\`` : ''}, contro una soglia di ${d.threshold ?? DEFAULT_CHRONIC_RECURRENCES}.`,
    '',
    `Fin qui il ciclo la chiudeva a ogni run verde e il reporter la riapriva alla ricorrenza successiva: la issue viveva pochi minuti per volta e **non entrava mai né nella coda del fixer né in un triage umano**. Un guasto che ricorre non è un guasto risolto.`,
    '',
    `Da adesso resta aperta con \`${CHRONIC_LABELS.join('`, `')}\` finché il ciclo automatico applica un fix verificabile. Le ricorrenze successive continuano ad accumularsi qui, in un thread solo.`,
    '',
    `Finché \`automation-deferred\` è applicata la issue resta fuori dalla coda attiva ma viene rivalutata dallo sweep autonomo. Se il guasto smette da solo e il conteggio rientra sotto ${d.threshold ?? DEFAULT_CHRONIC_RECURRENCES} nella finestra, questi label vengono tolti automaticamente e la issue torna nel flusso normale — l'escalation non è una porta a senso unico.`,
    '',
    CHRONIC_MARKER,
  ].join('\n');
}

/**
 * Decide se TOGLIERE i label cronici. È la metà mancante di `applyChronicLabels()`.
 *
 * `automation-deferred` non è una segnalazione umana: è un filtro di esclusione tecnico letto da
 * `followup-drainer.mjs` (:1091 pool dei retry parcheggiati, :1204 rescue `agent:fix`
 * dei crawler). Lasciarlo appeso dopo che il guasto è rientrato esclude la issue da
 * ogni coda automatica anche alla riapertura successiva, cioè per sempre.
 *
 * Pura. Toglie solo se ci sono tutte e tre le condizioni, così non spende una chiamata
 * `gh` per passata oraria su ogni issue già pulita:
 *  1. la decisione corrente NON è un hold cronico (il conteggio è rientrato);
 *  2. l'escalation c'era davvero (CHRONIC_MARKER nei commenti);
 *  3. almeno uno dei label cronici è ancora sulla issue ADESSO.
 *
 * Il `priority:*` soppresso non viene ripristinato: non lo conosciamo più, e non serve.
 * Alla ricorrenza successiva lo riscrive il reporter (`setIssuePriorityLabel()` in
 * github-issue-creator.mjs), e nel frattempo la issue sta per essere chiusa.
 *
 * @param {{ comments?: Array|null, labels?: Array<string>|null,
 *           decision?: { hold?: boolean } }} [input]
 * @returns {{ clear: boolean, labels: string[], reason: string }}
 */
export function decideChronicDeescalation({ comments, labels, decision } = {}) {
  const none = (reason) => ({ clear: false, labels: [], reason });
  if (decision?.hold) return none('ancora cronica');
  const escalated = Array.isArray(comments)
    && comments.some((c) => String(c?.body || '').includes(CHRONIC_MARKER));
  // Commenti illeggibili → non togliamo niente: non sapremmo se l'escalation c'è mai
  // stata, e togliere label a caso è peggio che lasciarli un'ora in più.
  if (!escalated) return none('nessuna escalation cronica da revocare');
  const present = Array.isArray(labels)
    ? CHRONIC_LABELS.filter((l) => labels.includes(l))
    : [];
  if (present.length === 0) return none('label cronici già assenti');
  return {
    clear: true,
    labels: present,
    reason: `rientrata sotto soglia: tolgo ${present.join('+')}`,
  };
}

// ──────────────────────────────────────────────────────────────────────────────────────

function repoFlag(repo = REPO) {
  return repo ? ['--repo', repo] : [];
}

function gh(args, { allowFailure = false, token } = {}) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
  } catch (err) {
    if (allowFailure) return null;
    throw err;
  }
}

function readL7RecoveryProof(run, repo) {
  const runId = Number(run?.databaseId);
  if (!Number.isSafeInteger(runId) || runId < 1 || !repo || !isSha(run?.headSha)) return null;
  const artifactName = `${L7_RECOVERY_ARTIFACT_PREFIX}${runId}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-recovered-l7-'));
  try {
    const downloaded = gh([
      'run', 'download', String(runId),
      '--repo', repo,
      '--name', artifactName,
      '--dir', dir,
    ], { allowFailure: true });
    if (downloaded === null) return null;
    const evidencePath = path.join(dir, 'loop-fleet-evidence.json');
    if (!fs.existsSync(evidencePath)) return null;
    const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    return { runId, sha: run.headSha, artifactName, evidence };
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function crawlerRunToken(
  repo,
  issueRepo = REPO,
  runRepo = CRAWLER_RUN_REPO,
  token = CRAWLER_RUN_GH_TOKEN,
  corpusAccountPaused = CORPUS_ACCOUNT_PAUSED,
) {
  if (corpusAccountPaused && isCrossRepositoryRun(repo, issueRepo, runRepo)) return undefined;
  return repo && runRepo && repo === runRepo && repo !== issueRepo ? token : undefined;
}

function listFailureIssues(retiredRegistry = []) {
  const out = gh([
    'issue', 'list', '--state', 'open', '--limit', '300',
    // `labels` serve solo alla de-escalation cronica: arriva già in questa chiamata,
    // così non costa un giro `gh` in più per issue (vedi decideChronicDeescalation).
    '--json', 'number,title,body,createdAt,labels', ...repoFlag(),
  ]);
  return JSON.parse(out)
    .map((issue) => ({
      issue,
      m: isGitHubActionsFailureIssue(issue) ? TITLE_RE.exec(issue.title) : null,
      retired: retiredWorkflowEntryForTitle(issue.title, retiredRegistry),
    }))
    .filter(({ m, retired }) => m || retired)
    .map(({ issue, m, retired }) => ({
      number: issue.number,
      title: issue.title,
      body: issue.body || '',
      createdAt: issue.createdAt,
      labels: (issue.labels || []).map((l) => l?.name).filter(Boolean),
      workflow: m ? m[1].trim() : retired.name,
      // Un titolo di dominio («rerender-article-corpus (svizzera) failed») non ha una
      // storia da valutare: qui lo guarda solo la regola dei workflow ritirati.
      retiredOnly: !m,
    }));
}

/**
 * The issue's comments, oldest-first, or `null` when they cannot be read.
 *
 * Fetched LAZILY — only for an issue that is already about to be closed. On the common
 * path (still red, or green but pre-dating the issue) this costs zero extra API calls,
 * which is what keeps a 300-issue listing from turning into 300 comment fetches.
 *
 * `null` (not `[]`) on failure is load-bearing: `[]` would read as "no verdict → close",
 * which is precisely the mistake this whole section exists to stop.
 */
function fetchIssueComments(issueNumber) {
  const out = gh(
    ['api', `repos/${REPO || '{owner}/{repo}'}/issues/${issueNumber}/comments`, '--paginate'],
    { allowFailure: true },
  );
  if (out === null) return null;
  try {
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    // `--paginate` concatenates pages as separate JSON arrays; splice them.
    try {
      const spliced = JSON.parse(`[${out.replace(/\]\s*\[/g, ',').replace(/^\s*\[|\]\s*$/g, '')}]`);
      return Array.isArray(spliced) ? spliced : null;
    } catch {
      return null;
    }
  }
}

// Quante run significative conserva lo storico. Le letture ordinarie sono divise in
// quattro filtri server-side (`success`, `failure`, `timed_out`, `startup_failure`): le
// cancellate/skipped non consumano piu' la pagina, ma il limite logico resta quello
// storico di 100 osservazioni. I quattro valori sono le conclusioni che il reporter
// considera guasto o recupero; le altre conclusioni non possono aprire una issue di
// guasto e restano quindi fuori dalla popolazione decisionale.
const RUN_HISTORY_LIMIT = 100;

/** Le conclusioni che contano per la storia ordinaria del closer. */
export const RUN_HISTORY_STATUS_FILTERS = Object.freeze([
  'success',
  'failure',
  'timed_out',
  'startup_failure',
]);

/** Stati della lettura usati per non confondere assenza, rinomina e errore API. */
export const RUN_HISTORY_KINDS = Object.freeze([
  'ok',
  'workflow-missing',
  'no-run-window',
  'history-unreadable',
  'branch-proof-insufficient',
  'branch-no-run-after-failure',
]);

/** Marker del commento idempotente per una storia che non consente il verdetto. */
export const HISTORY_NOT_EVALUABLE_MARKER = '<!-- CLOSE_RECOVERED: history-not-evaluable -->';

// Finestra `created` del listing su `main`. `gh run list -b main` senza finestra
// restituisce a tratti un elenco fermo a settimane o mesi prima (misurato il
// 2026-09-28 e il 2026-10-02): qui farebbe leggere verdi vecchi come recupero, o
// nasconderebbe il verde che c'è. 90 giorni contengono anche un workflow mensile;
// un workflow senza run nella finestra dà `null`, cioè «lascia la issue aperta».
// Anche le finestre puntuali branch/PR usano lo stesso helper: il file e' un
// gemello `identical` del corpus e il mirror trasporta entrambi i file insieme.
export const RUN_HISTORY_WINDOW_DAYS = 90;
/** Margine conservativo quando la run fallita non si puo' leggere. */
export const BRANCH_HISTORY_FALLBACK_MARGIN_DAYS = 1;

function runHistoryCreatedFilter(nowMs = Date.now()) {
  return createdSinceFilter(RUN_HISTORY_WINDOW_DAYS, nowMs);
}

const CRAWLER_GENERATION_SHADOW_PREFIX = 'crawler-generation-shadow-';

/** Production crawler runs use the generation token as their branch name. */
function isCrawlerGenerationShadowBranch(branch) {
  if (typeof branch !== 'string' || !branch.startsWith(CRAWLER_GENERATION_SHADOW_PREFIX)) return false;
  return isCrawlerGenerationToken(branch.slice(CRAWLER_GENERATION_SHADOW_PREFIX.length));
}

/**
 * Keep the allowlist exact: querying every branch would mix pull requests and
 * unrelated manual runs into the recovery decision. `main` remains accepted
 * for legacy/local runs, but is only a compatibility fallback (see the
 * explicit ordering in `sortCrawlerRecoveryRuns`).
 */
export function isCrawlerRecoveryBranch(branch) {
  if (branch === 'main') return true;
  return isCrawlerGenerationShadowBranch(branch);
}

/** Keep only branches that can carry a production crawler-group run. */
export function filterCrawlerRecoveryRuns(runs) {
  if (!Array.isArray(runs)) return [];
  return runs.filter((run) => isCrawlerRecoveryBranch(run?.headBranch));
}

/**
 * Put production generation-shadow runs before the legacy `main` fallback.
 * A newer legacy run must not hide an older shadow run, because the shadow
 * branch is the authoritative production population after consolidation.
 */
export function sortCrawlerRecoveryRuns(runs) {
  if (!Array.isArray(runs)) return [];
  return [...runs].sort((a, b) => (
    Number(isCrawlerGenerationShadowBranch(b?.headBranch))
      - Number(isCrawlerGenerationShadowBranch(a?.headBranch))
    || Date.parse(b?.createdAt ?? '') - Date.parse(a?.createdAt ?? '')
    || Number(b?.databaseId ?? 0) - Number(a?.databaseId ?? 0)
  ));
}

/**
 * Build the `gh run list` arguments for a workflow family. Normal failures
 * remain main-scoped; push recovery is filtered by the exact branch and PR
 * recovery by event. Crawler recovery keeps its all-branch listing and
 * client-side allowlist.
 */
export function buildRunListArgs(workflowName, {
  includeCrawlerShadowBranches = false,
  historyScope = 'main',
  branch,
  event,
  created,
  status,
  nowMs = Date.now(),
} = {}) {
  const args = ['run', 'list', '-w', workflowName];
  if (!includeCrawlerShadowBranches) args.push('-a');
  if (!includeCrawlerShadowBranches) {
    if (historyScope === 'main') args.push('-b', 'main');
    if (historyScope !== 'main' && branch) args.push('--branch', branch);
    if (historyScope !== 'main' && event) args.push('--event', event);
    args.push('--created', created || runHistoryCreatedFilter(nowMs));
  }
  if (status && !includeCrawlerShadowBranches) args.push('--status', status);
  // L7 recovery proof is bound to the exact run SHA; crawler shadow filtering only uses headBranch.
  const jsonFields = includeCrawlerShadowBranches
    ? 'databaseId,conclusion,status,createdAt,headBranch'
    : 'databaseId,conclusion,status,createdAt,headBranch,headSha,event';
  args.push(
    '-L', String(RUN_HISTORY_LIMIT),
    '--json', jsonFields,
  );
  return args;
}

/** Classify the stable `gh run list` error for a workflow name. Pure. */
export function classifyRunListFailure(errorText) {
  const text = String(errorText ?? '').toLowerCase();
  return /could not find any workflows named|workflow[^\n]*(?:not found|does not exist)|no workflow/.test(text)
    ? 'workflow-missing'
    : 'history-unreadable';
}

/**
 * Merge the independent server-filtered status reads. A partial read is never a
 * green signal: one missing/error response plus one readable response is an API
 * problem, not proof that the workflow is absent.
 */
export function mergeRunHistoryResults(results) {
  if (!Array.isArray(results) || results.length === 0) {
    return { kind: 'history-unreadable', runs: null };
  }
  const kinds = results.map((result) => result?.kind);
  if (kinds.every((kind) => kind === 'workflow-missing')) {
    return { kind: 'workflow-missing', runs: null };
  }
  if (kinds.some((kind) => kind !== 'ok')) {
    return { kind: 'history-unreadable', runs: null };
  }
  const byId = new Map();
  for (const result of results) {
    if (!Array.isArray(result.runs)) return { kind: 'history-unreadable', runs: null };
    for (const run of result.runs) {
      const key = run?.databaseId === undefined || run?.databaseId === null
        ? `${run?.createdAt ?? ''}\n${run?.headBranch ?? ''}\n${run?.conclusion ?? ''}`
        : String(run.databaseId);
      if (!byId.has(key)) byId.set(key, run);
    }
  }
  const runs = [...byId.values()]
    .filter((run) => run?.status === 'completed')
    .sort((a, b) => Date.parse(b?.createdAt ?? '') - Date.parse(a?.createdAt ?? ''))
    .slice(0, RUN_HISTORY_LIMIT);
  return runs.length > 0
    ? { kind: 'ok', runs }
    : { kind: 'no-run-window', runs: null };
}

/** Extract the failure scope from the issue body or its recurrence comments. Pure. */
export function failureRunScope(issue, comments = []) {
  const texts = [
    issue?.body,
    ...(Array.isArray(comments) ? comments.map((comment) => comment?.body) : []),
  ].filter((text) => typeof text === 'string');
  const workflow = String(issue?.workflow ?? issue?.title?.replace(TITLE_RE, '$1') ?? '').trim();
  const readField = (text, labels) => {
    const labelsPattern = labels.join('|');
    const match = text.match(new RegExp(
      `(?:^|\\n)\\s*(?:[-*]\\s+)?(?:\\*\\*)?(?:${labelsPattern})(?::(?:\\*\\*)?|(?:\\*\\*)?:)\\s*([^\\r\\n]*)`,
      'i',
    ));
    const value = match?.[1]?.trim();
    return value?.replace(/^`([^`]*)`$/, '$1').trim() || null;
  };
  for (const text of texts.reverse()) {
    const declaredWorkflow = text.match(/\*\*Workflow:\*\*\s+(.+)/)?.[1]?.trim();
    if (declaredWorkflow && workflow && declaredWorkflow !== workflow) continue;
    const branch = readField(text, ['Branch', 'Ref']);
    const event = readField(text, ['Evento', 'Trigger']);
    if (branch || event) {
      // A PR workflow is healthy when the workflow's recent PR observations are healthy;
      // requiring the exact branch from the old failure would make a closed PR pin the
      // issue forever while a different PR proves the same workflow is green. Push-only
      // workflows retain the exact branch scope, so an unrelated branch cannot close them.
      return {
        branch: event?.startsWith('pull_request') ? null : branch,
        event,
      };
    }
  }
  return { branch: null, event: null };
}

/** Only explicit non-main evidence may authorize the all-branch fallback. Pure. */
export function canUseBranchRecovery(scope = {}) {
  return Boolean(
    scope.event?.startsWith('pull_request')
    || (scope.branch && scope.branch !== 'main'),
  );
}

const FAILURE_RUN_REF_RE = /https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/actions\/runs\/(\d+)/;

/** Run URL registrato dal reporter, se il body conserva la prova primaria. */
export function failureRunReference(issue = {}) {
  const match = String(issue?.body ?? '').match(FAILURE_RUN_REF_RE);
  if (!match) return null;
  return { repo: match[1], databaseId: Number(match[2]) };
}

const failureRunCreatedMemo = new Map();

/** Legge una volta la data di creazione della run che ha aperto la issue. */
function failureRunCreatedAt(issue, repo, token) {
  const reference = failureRunReference(issue);
  if (!reference || !Number.isSafeInteger(reference.databaseId)) return null;
  const runRepo = repo || reference.repo;
  const key = `${runRepo || ''}\n${reference.databaseId}`;
  if (failureRunCreatedMemo.has(key)) return failureRunCreatedMemo.get(key);
  const out = gh([
    'run', 'view', String(reference.databaseId), '--json', 'createdAt', ...repoFlag(runRepo),
  ], { allowFailure: true, token });
  let createdAt = null;
  try {
    const value = JSON.parse(out || '{}')?.createdAt;
    if (Number.isFinite(Date.parse(value))) createdAt = new Date(value).toISOString();
  } catch {
    // Il fallback conservativo parte dall'apertura della issue.
  }
  failureRunCreatedMemo.set(key, createdAt);
  return createdAt;
}

/**
 * Data iniziale e filtro `created` della lettura branch/PR. L'API accetta solo
 * il giorno UTC: la selezione esatta della prova resta nel verdetto locale.
 */
export function branchHistoryStartAt(issue = {}, failureCreatedAt, nowMs = Date.now()) {
  const failure = Date.parse(failureCreatedAt ?? '');
  if (Number.isFinite(failure)) {
    return { createdAt: new Date(failure).toISOString(), filter: createdFromFilter(failure), source: 'failure-run' };
  }
  const opened = Date.parse(issue?.createdAt ?? '');
  if (Number.isFinite(opened)) {
    const fallback = opened - BRANCH_HISTORY_FALLBACK_MARGIN_DAYS * 86_400_000;
    return {
      createdAt: new Date(fallback).toISOString(),
      filter: createdFromFilter(fallback),
      source: 'issue-open-minus-margin',
    };
  }
  return { createdAt: null, filter: runHistoryCreatedFilter(nowMs), source: 'rolling-window' };
}

/** Server population for the strict recovery read. */
function branchRecoveryHistoryOptions(issue, scope, { failureCreatedAt, nowMs = Date.now() } = {}) {
  const start = branchHistoryStartAt(issue, failureCreatedAt, nowMs);
  if (scope.event?.startsWith('pull_request')) {
    return { historyScope: 'event', event: scope.event, created: start.filter, historyStartAt: start.createdAt };
  }
  if (scope.branch) {
    return {
      historyScope: 'branch',
      branch: scope.branch,
      event: scope.event,
      created: start.filter,
      historyStartAt: start.createdAt,
    };
  }
  return { historyScope: 'branches', event: scope.event, created: start.filter, historyStartAt: start.createdAt };
}

function runMatchesFailureScope(run, scope = {}) {
  if (scope.branch && run?.headBranch !== scope.branch) return false;
  if (scope.event && run?.event !== scope.event) return false;
  return true;
}

/**
 * Apply the scoped proof used when a workflow has no meaningful `main` run.
 * A PR/branch workflow is recovered on one qualifying green after the issue opened,
 * with no red in the same recurrence window. A red PR remains a hold while it is
 * fresh; once it ages out of that window it cannot pin the issue forever. The optional
 * branch/event scope comes from the latest failure evidence.
 */
export function assessBranchRecovery(history, {
  issue = {},
  scope = {},
  failureCreatedAt,
  now = Date.now(),
  windowHours = DEFAULT_RECURRENCE_WINDOW_HOURS,
  minGreenStreak = DEFAULT_BRANCH_RECOVERY_GREEN_STREAK,
} = {}) {
  const selected = (Array.isArray(history) ? history : [])
    .filter((run) => run?.status === 'completed')
    .filter((run) => RUN_HISTORY_STATUS_FILTERS.includes(run?.conclusion))
    .filter((run) => runMatchesFailureScope(run, scope))
    .sort((a, b) => Date.parse(b?.createdAt ?? '') - Date.parse(a?.createdAt ?? ''));
  const opened = Date.parse(issue?.createdAt ?? '');
  const afterIssue = Number.isFinite(opened)
    ? selected.filter((run) => Number.isFinite(Date.parse(run?.createdAt ?? '')) && Date.parse(run.createdAt) >= opened)
    : [];
  const failed = Date.parse(failureCreatedAt ?? '');
  const postFailureRuns = Number.isFinite(failed)
    ? selected.filter((run) => Number.isFinite(Date.parse(run?.createdAt ?? '')) && Date.parse(run.createdAt) > failed)
    : afterIssue;
  let greenStreak = 0;
  for (const run of afterIssue) {
    if (run.conclusion === 'success') greenStreak++;
    else break;
  }
  const cutoff = now - windowHours * 3600 * 1000;
  const redInWindow = selected.some((run) => {
    const created = Date.parse(run?.createdAt ?? '');
    return Number.isFinite(created) && created >= cutoff && run.conclusion !== 'success';
  });
  const recovered = greenStreak >= minGreenStreak && !redInWindow;
  return {
    recovered,
    history: selected,
    run: afterIssue[0] ?? null,
    greenStreak,
    redInWindow,
    postIssueRuns: afterIssue.length,
    postFailureRuns: postFailureRuns.length,
    failureCreatedAt: Number.isFinite(failed) ? failureCreatedAt : null,
    scope,
    windowHours,
    reason: recovered
      ? `branch proof: ${greenStreak} consecutive greens after issue, no red in ${windowHours}h`
      : `branch proof insufficient: ${greenStreak}/${minGreenStreak} consecutive greens after issue, red in window=${redInWindow}`,
  };
}

/** The idempotent explanation posted when the history cannot be evaluated. */
export function historyUnavailableNote({ workflow, kind, branch } = {}) {
  const reason = kind === 'workflow-missing'
    ? 'il workflow non è risolvibile: può essere stato rinominato o cancellato'
    : kind === 'no-run-window'
      ? 'il workflow esiste, ma non ci sono run completate qualificanti nella finestra'
      : kind === 'branch-no-run-after-failure'
        ? `il branch${branch ? ' `' + branch + '`' : ''} non esiste più e non ha run completate dopo il guasto`
      : 'la lettura `gh run list` è fallita o il suo JSON è illeggibile';
  const needed = kind === 'workflow-missing'
    ? 'Serve ripristinare il workflow o registrare una nuova issue sul nome corretto; senza una prova di verde non chiudo questa issue.'
    : kind === 'no-run-window'
      ? 'Serve una run completata nel perimetro corretto; per workflow solo branch/PR basta un verde post-issue nel perimetro corretto e nessun rosso nella finestra di ricorrenza.'
      : kind === 'branch-no-run-after-failure'
        ? 'Il branch cancellato non è una prova di recovery: senza run successive lascio la issue aperta; una nuova esecuzione o una verifica manuale dovrà fornire la prova.'
      : 'Serve una passata successiva con la storia leggibile; fino ad allora lascio la issue aperta per non confondere un errore API con un recupero.';
  return [
    `🔎 **Recovery non valutabile**${workflow ? ` per \`${workflow}\`` : ''}: ${reason}.`,
    '',
    needed,
    '',
    HISTORY_NOT_EVALUABLE_MARKER,
    `<!-- CLOSE_RECOVERED: history-status=${kind} -->`,
  ].join('\n');
}

/** True if this exact non-evaluable reason was already explained. */
export function alreadyHistoryUnavailable(comments, kind) {
  if (!Array.isArray(comments)) return true;
  const marker = `<!-- CLOSE_RECOVERED: history-status=${kind} -->`;
  return comments.some((comment) => String(comment?.body ?? '').includes(HISTORY_NOT_EVALUABLE_MARKER)
    && String(comment?.body ?? '').includes(marker));
}

/** The proof attached to a close that used branch/PR history instead of `main`. */
export function branchRecoveryNote({ workflow, evidence, repo = REPO } = {}) {
  const d = evidence || {};
  const scope = d.scope || {};
  const scopeText = [
    scope.branch ? `branch \`${scope.branch}\`` : 'branch non specificato (workflow PR)',
    scope.event ? `evento \`${scope.event}\`` : 'evento non specificato',
  ].join(', ');
  const runs = (d.history || [])
    .filter((run) => run?.conclusion === 'success')
    .slice(0, d.greenStreak || DEFAULT_BRANCH_RECOVERY_GREEN_STREAK)
    .map((run) => `#${run.databaseId}`)
    .join(', ');
  return [
    `🔎 **Recovery provata fuori da \`main\`** per \`${workflow || 'workflow'}\`.`,
    '',
    `Il workflow non ha una run qualificante su \`main\`; la chiusura usa una run verde nel perimetro corretto, iniziata dopo l'apertura della issue, e nessun rosso nella finestra di ricorrenza di ${d.windowHours ?? DEFAULT_RECURRENCE_WINDOW_HOURS}h. Verdi osservati: ${d.greenStreak ?? 0}. Perimetro: ${scopeText}.`,
    `Run verdi usate come prova: ${runs || 'non leggibili'}${repo ? ` (repo ${repo})` : ''}.`,
    '',
    '<!-- CLOSE_RECOVERED: branch-recovery-proof -->',
  ].join('\n');
}

// I job di una run (`GET /actions/runs/<id>/jobs`), o `null` se illeggibili. Memo per
// passata: un workflow del registro può avere due issue aperte (`CI Failure:` e
// `Workflow Failure:`) sullo stesso storico, e la lettura non va pagata due volte.
const runJobsMemo = new Map();
function readRunJobs(databaseId, repo = REPO, token) {
  const key = `${repo || ''}\n${databaseId}`;
  if (runJobsMemo.has(key)) return runJobsMemo.get(key);
  const out = gh(
    ['api', `repos/${repo || '{owner}/{repo}'}/actions/runs/${databaseId}/jobs?filter=latest&per_page=100`],
    { allowFailure: true, token },
  );
  let data = null;
  if (out !== null) {
    try {
      data = JSON.parse(out);
    } catch {
      data = null;
    }
  }
  runJobsMemo.set(key, data);
  return data;
}

/**
 * True quando la run `cancelled` non ha una prova di timeout. Uno scarto in coda non ha
 * job; una cancellazione manuale o una supersessione dopo l'avvio ha job, ma nessuna
 * annotation di timeout. Nessuna delle due è un fallimento del workflow. Misurato su #5333:
 * `tests` a push-su-main gira con
 * `cancel-in-progress: false` apposta perché "main deve arrivare a un verdetto" (vedi
 * tests.yml), ma GitHub tiene comunque un solo run pending per gruppo di concorrenza e
 * scarta il pending superato a ogni push successivo — "un burst di N merge costa 2 run,
 * non N", per usare le parole del workflow stesso. Contare quello scarto come fallimento
 * in `decideRecurrenceHold` gonfia artificialmente il tasso: nella finestra dell'8h che
 * ha tenuto #5333 aperta con "5 fallimenti su 21 run (23.8%)", tutti e 5 i "fallimenti"
 * erano cancellazioni senza timeout — zero timeout, zero test rossi — eppure la issue restava
 * bloccata da un artefatto della concorrenza scambiato per un guasto che ricorreva.
 * PROCEED-SAFE: errore gh/API, JSON malformato, job senza check-run o annotation illeggibile
 * → false (non esclude nulla), lo stesso bias-verso-l'hold di ogni altro fallback di questo
 * file.
 *
 * PERCHÉ non filtrare tutti i `cancelled`, che non costerebbe nemmeno una chiamata:
 * `loop-health-report.mjs` sceglie la scorciatoia (`real = total - cancelled - skipped`) e
 * qui sarebbe SBAGLIATA. GitHub marca `cancelled` anche il job che sfonda `timeout-minutes`
 * — è la premessa su cui `scan-job-timeouts.mjs` è costruito per intero — e il timeout è
 * proprio il guasto che ha RIAPERTO #5333 (`typecheck (tsc --noEmit)`, "the job has
 * exceeded the maximum execution time"). La stessa annotation e' la prova che separa il
 * timeout da una cancellazione normale: avere job non basta.
 */
function hasNoTimeoutEvidence(databaseId, repo = REPO, token) {
  const data = readRunJobs(databaseId, repo, token);
  if (data === null) return false;
  return hasNoTimeoutEvidenceFromJobs(data, (checkRunUrl) => {
    const annotations = gh(['api', `${checkRunUrl}/annotations`, '--paginate', '--slurp'], { allowFailure: true, token });
    if (annotations === null) return null;
    try {
      return JSON.parse(annotations);
    } catch {
      return null;
    }
  });
}

/**
 * La meta' PURA di `hasNoTimeoutEvidence`: dato il payload della Jobs API e un lettore di
 * annotation iniettabile, la run `cancelled` e' priva di prove di timeout?
 *
 * Estratta per la stessa ragione di `dropPhantomCancellations`: e' il ramo che decide se
 * una run sparisce dallo storico, e un ramo del genere va provato con un test, non a
 * occhio. `hasNoTimeoutEvidence` non e' testabile perche' parla con `gh` a ogni riga;
 * questa lo e'.
 *
 * `readAnnotations(checkRunUrl)` torna le pagine gia' parsate, o `null` se la lettura e'
 * fallita — e `null` non e' `[]`, che qui e' la distinzione portante.
 */
export function hasNoTimeoutEvidenceFromJobs(data, readAnnotations) {
  const jobs = data?.jobs;
  const totalCount = Number(data?.total_count);
  if (!Array.isArray(jobs) || !Number.isInteger(totalCount) || totalCount !== jobs.length) return false;
  for (const job of jobs) {
    // Un job CONCLUSO in rosso e' gia' la prova che la run e' un fallimento, comunque sia
    // finita la run che lo contiene: `cancelled` a livello di run vuol dire solo che
    // qualcuno ha fermato cio' che restava. Senza questa uscita il ramo si sbilanciava
    // verso il CLOSE — l'unico del file a farlo — perche' il `continue` qui sotto salta
    // ogni job non-`cancelled` e la funzione finisce comunque a `true`, togliendo la run
    // da numeratore E denominatore. `timed_out` e' nello stesso insieme per la ragione
    // opposta e piu' forte: e' un timeout gia' dichiarato dall'API, senza annotation da
    // leggere.
    if (job?.conclusion === 'failure' || job?.conclusion === 'timed_out') return false;
    if (job?.conclusion !== 'cancelled') continue;
    if (!job?.check_run_url) return false;
    const pages = readAnnotations(job.check_run_url);
    if (!hasReadableAnnotations(pages)) return false;
    if (hasTimeoutAnnotation(pages)) return false;
  }
  return true;
}

/** True when any paginated check-run annotation proves a timeout. */
export function hasTimeoutAnnotation(pages) {
  return pages.some((annotations) => annotations.some((annotation) => (
    /exceeded[^.]*(maximum execution time|maximum number of minutes)/i.test(annotation?.message || '')
  )));
}

/**
 * Abbiamo letto ALMENO UNA annotation, e tutte quelle lette sono leggibili?
 *
 * Il `.every()` da solo e' VACUAMENTE VERO sull'insieme vuoto, ed e' esattamente cio' che
 * `--paginate --slurp` restituisce quando l'endpoint annotations non ha (ancora) niente:
 * `[]` (nessuna pagina) o `[[]]` (una pagina vuota). Con la sola leggibilita', quelle due
 * forme rendevano `hasTimeoutAnnotation` falsa e la run finiva classificata phantom —
 * cioe' un timeout SCOMPARIVA dallo storico, abbassando il tasso in `decideRecurrenceHold`
 * e liberando la issue mentre il timeout ricorreva, in silenzio. E' precisamente la
 * famiglia di guasto che il commento di `hasNoTimeoutEvidence` dichiara di voler
 * preservare, e che la vecchia `hasNoJobs` non poteva perdere.
 *
 * "Non ho letto niente" non e' "non c'e' niente": una lettura vuota vale come una lettura
 * fallita, quindi `false` → PROCEED-SAFE, nessuna run esclusa, stesso bias-verso-l'hold di
 * ogni altro fallback di questo file. La stessa forma la usa gia' `isDeclaredSkipOnly` in
 * `scan-failed-runs.mjs` («un elenco vuoto NON e' uno skip dichiarato»).
 *
 * Il caso #5333 non ne risente: uno scarto in coda non ha JOB, quindi il ciclo di
 * `hasNoTimeoutEvidence` non entra mai qui. Il caso che ora tiene aperto e' un job che e'
 * PARTITO ed e' stato cancellato senza annotation leggibili — dove "non e' un timeout" e'
 * una deduzione dal silenzio, non una misura.
 */
export function hasReadableAnnotations(pages) {
  if (!Array.isArray(pages)) return false;
  let seen = 0;
  for (const annotations of pages) {
    if (!Array.isArray(annotations)) return false;
    for (const annotation of annotations) {
      if (!annotation || typeof annotation.message !== 'string') return false;
      seen += 1;
    }
  }
  return seen > 0;
}

/**
 * Toglie dallo storico le run `cancelled` senza prova di timeout — vedi
 * `hasNoTimeoutEvidence` per il perché. Puro e iniettabile (`isPhantom`) perché è QUESTO il ramo che
 * decide se una cancellazione fisiologica diventa un fallimento misurato, e un ramo del
 * genere va provato con un test, non a occhio: `recentCompletedRuns` non è testabile
 * (parla con `gh` a ogni riga), questa lo è.
 *
 * Nota che il filtro toglie la run da NUMERATORE e DENOMINATORE insieme: è voluto — una
 * run mai partita non è né un fallimento né un'osservazione — ma su un workflow molto
 * cancellato rende il campione più piccolo e quindi il tasso più volatile. Vedi il test
 * "denominatore che si restringe".
 *
 * COSTO, misurato il 2026-08-18 su `main` (`gh run list -b main -L 100`, per workflow):
 * `Deploy to GitHub Pages` 91/100 righe `cancelled`, `Follow-up drainer` 24/75,
 * `tests` 15/100, mediana degli altri 0. Quindi NON è vero che sia "sempre una
 * minoranza": sul workflow più cancellato del repo è quasi l'intero listing.
 *
 * Il tetto per workflow non è più quello di quella misura: da quando il filtro chiede
 * anche le annotation, una run `cancelled` costa 1 chiamata `jobs?per_page=100` PIÙ una
 * `annotations --paginate` per ogni job cancellato, contro l'unica `per_page=1` di prima.
 * Su `Deploy to GitHub Pages` sono ~91 × (1 + jobs cancellati) chiamate per passata.
 * La leva già dichiarata qui — memoizzare per `workflowName` — è ora applicata in
 * `recentCompletedRuns`, quindi quel tetto si paga UNA volta per workflow e non più una
 * volta per issue: è ciò che toglie il fattore N delle issue aperte sullo stesso
 * workflow, che era il termine capace di far esplodere il conto (rate limit 5000/h).
 *
 * @param {Array<{conclusion?: string, databaseId?: number}>} runs
 * @param {(databaseId: number) => boolean} isPhantom
 */
export function dropPhantomCancellations(runs, isPhantom) {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r?.conclusion !== 'cancelled' || !isPhantom(r?.databaseId));
}

/**
 * Removes workflow-level `skipped` completions from recovery history. GitHub
 * records a completed run for guarded `workflow_run` events even when every job
 * is skipped; that run did not exercise the workflow and is neither recovery
 * evidence nor a recurrence.
 *
 * @param {Array<{conclusion?: string}>|null} runs
 */
export function dropSkippedRuns(runs) {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r?.conclusion !== 'skipped');
}

/** True when a workflow's required jobs and named evidence steps completed successfully. */
export function hasRequiredRecoveryJobs(workflowName, jobsPayload) {
  const required = RECOVERY_REQUIRED_JOBS[workflowName];
  if (!required) return true;
  if (!Array.isArray(jobsPayload?.jobs)) return false;
  if (!required.every((name) => jobsPayload.jobs.some((job) => (
    job?.name === name && job?.conclusion === 'success'
  )))) return false;

  const requiredStepsByJob = RECOVERY_REQUIRED_STEPS[workflowName];
  if (!requiredStepsByJob) return true;
  const totalCount = Number(jobsPayload.total_count);
  if (!Number.isInteger(totalCount) || totalCount !== jobsPayload.jobs.length) return false;

  return Object.entries(requiredStepsByJob).every(([jobName, requiredSteps]) => {
    const matchingJobs = jobsPayload.jobs.filter((job) => job?.name === jobName);
    if (matchingJobs.length !== 1) return false;
    const [job] = matchingJobs;
    if (job?.status !== 'completed' || job?.conclusion !== 'success' || !Array.isArray(job.steps)) {
      return false;
    }
    return requiredSteps.every((stepName) => {
      const matchingSteps = job.steps.filter((step) => step?.name === stepName);
      return matchingSteps.length === 1
        && matchingSteps[0]?.status === 'completed'
        && matchingSteps[0]?.conclusion === 'success';
    });
  });
}

/**
 * Remove wrapper-level greens that did not execute the jobs which prove recovery.
 *
 * Jobs API reads stay bounded to the decision prefix and the recurrence window. Once a
 * meaningful deciding run is known, an older success is not read; because publisher-job
 * proof is therefore unavailable, it is excluded rather than allowed to extend either
 * the branch-recovery streak or the recurrence streak. Unreadable jobs are not proof:
 * fail closed by excluding that green observation.
 */
export function dropUnprovenRecoveryRuns(workflowName, runs, readJobs, {
  now = Date.now(),
  windowHours = DEFAULT_RECURRENCE_WINDOW_HOURS,
} = {}) {
  if (!RECOVERY_REQUIRED_JOBS[workflowName]) return runs;
  if (!Array.isArray(runs)) return runs;

  const cutoff = now - windowHours * 3600 * 1000;
  let decidingRunFound = false;
  return runs.filter((run) => {
    if (run?.conclusion !== 'success') {
      decidingRunFound = true;
      return true;
    }

    const createdAt = Date.parse(run?.createdAt ?? '');
    const safelyOutsideWindow = Number.isFinite(createdAt) && createdAt < cutoff;
    if (decidingRunFound && safelyOutsideWindow) return false;

    const jobs = typeof readJobs === 'function' ? readJobs(run?.databaseId) : null;
    const proven = hasRequiredRecoveryJobs(workflowName, jobs);
    if (proven) decidingRunFound = true;
    return proven;
  });
}

/**
 * Apply workflow-specific recovery proof before evaluating the stricter branch gate.
 * The branch selector must never retain a wrapper-level green that the required-job
 * filter later removes, otherwise its explicit `run` bypasses `decidingRun(history)`.
 */
export function assessProvenBranchRecovery(workflowName, runs, readJobs, options = {}) {
  const provenRuns = dropUnprovenRecoveryRuns(workflowName, runs, readJobs, {
    now: options.now,
    windowHours: options.windowHours,
  });
  return assessBranchRecovery(provenRuns, options);
}

// ── Step-verdetto: un rosso VOLUTO non è un guasto (LC-03, issue 9243) ────────────────
//
// Alcuni monitor chiudono rossa la run APPOSTA, dopo aver già aperto le issue della loro
// famiglia: il rosso è il verdetto, non un incidente. `crawler-health-monitor.yml` lo fa
// con lo step `Fail if any crawler stale` (id `failgate`), e il suo reporter interno lo
// esclude già (`if: failure() && steps.failgate.conclusion != 'failure'`). Lo scanner
// centrale (`scan-unreported-failures.mjs`) deve riconoscere questa situazione per step,
// non per workflow INTERO: altrimenti una run coperta dall'opener del monitor viene
// raccontata una seconda volta come «CI Failure», mentre un crash in uno step precedente
// resta correttamente segnalabile.
//
// Il registro è per STEP, non per workflow: mettere il monitor fra i workflow
// «intenzionalmente rossi» nasconderebbe anche i suoi guasti veri (il 2026-09-30 la run
// 36717595714 è caduta in `Commit updated health state`, un guasto reale). Una run è «di
// solo verdetto» soltanto se lo step-verdetto è fallito e OGNI step fallito di OGNI job —
// anche di un job `success`, dove finisce uno step `continue-on-error` fallito — è lo
// step-verdetto o un suo produttore; qualunque altro step fallito, un job `cancelled`
// o job illeggibili → non lo è, e la run resta un guasto segnalabile (fail-closed).
//
// Vive QUI e non in un modulo condiviso perché questo file è un gemello `identical` del
// corpus e un import nuovo non scenderebbe col mirror; lo scanner lo importa da qui come
// già fa con `TITLE_RE`. Nel corpus il path non esiste: il registro è un no-op.
//
// Nomi degli step letti dal YAML in tests/verdict-step-registry.test.ts: una rinomina fa
// fallire il test invece di spegnere il registro in silenzio.

/**
 * Registro degli step-verdetto, per path di workflow.
 *   - `workflowName`: il `name:` del workflow, cioè il nome nei titoli `CI Failure: <nome>`.
 *   - `verdict`: lo step che chiude rossa la run apposta.
 *   - `producers`: gli step che producono il verdetto e possono comparire falliti insieme
 *     a lui (`continue-on-error`: oggi l'API li riporta `success`, misurato sulle run
 *     37121059160 e precedenti, ma il contratto non dipende da quel dettaglio).
 *   - `owner`: il prefisso dei titoli della famiglia che il verdetto ha già aperto.
 */
export const VERDICT_STEPS = Object.freeze({
  '.github/workflows/loop-l0-data-truth.yml': Object.freeze({
    workflowName: 'Loop L0 data truth',
    verdict: 'Audit corpus manifest',
    // L0 persists its owner issue inside the same step that returns the
    // fail-closed verdict; there is no separate producer step to register.
    producers: Object.freeze(['Audit corpus manifest']),
    owner: 'L0 Data Truth: ',
  }),
  '.github/workflows/crawler-health-monitor.yml': Object.freeze({
    workflowName: 'crawler-health-monitor',
    verdict: 'Fail if any crawler stale',
    producers: Object.freeze(['Run health check']),
    owner: '[crawler-health] ',
  }),
  '.github/workflows/seo-health-loop.yml': Object.freeze({
    workflowName: 'SEO closed-loop health and recovery',
    verdict: 'Fail when the health loop has an actionable finding',
    producers: Object.freeze(['Run five-phase SEO health loop']),
    owner: 'SEO health loop: ',
  }),
  '.github/workflows/refresh-plate-auctions.yml': Object.freeze({
    workflowName: 'Refresh Plate Auctions',
    verdict: 'Fail the run on the source-health verdict',
    producers: Object.freeze(['Fail closed on source health or snapshot drift']),
    owner: 'Plate auction source degraded: ',
  }),
  '.github/workflows/runtime-reliability-watch.yml': Object.freeze({
    workflowName: 'Runtime reliability watchdog',
    verdict: 'Fail when runtime remains degraded',
    producers: Object.freeze(['Open or update reliability issue']),
    owner: 'Runtime reliability: ',
  }),
});

/** La voce del registro per un `name:` di workflow, o `null`. */
export function verdictStepEntryForWorkflowName(workflowName) {
  for (const [workflowPath, entry] of Object.entries(VERDICT_STEPS)) {
    if (entry.workflowName === workflowName) return { workflowPath, ...entry };
  }
  return null;
}

/** Esiti di job compatibili con una run di solo verdetto. `cancelled`/`timed_out` no. */
const VERDICT_RUN_JOB_CONCLUSIONS = new Set(['success', 'skipped', 'failure']);

/**
 * Esiti di step classificabili. Qualunque altro valore — assente, `null`, `cancelled`,
 * `neutral`, uno step ancora in corso — rende lo step incompleto e la run non
 * classificabile come di solo verdetto.
 */
const VERDICT_RUN_STEP_CONCLUSIONS = new Set(['success', 'skipped', 'failure']);

/** Un record step completo: oggetto, nome non vuoto, esito classificabile, concluso. */
function isCompleteStep(step) {
  return Boolean(step) && typeof step === 'object'
    && typeof step.name === 'string' && step.name.trim() !== ''
    && VERDICT_RUN_STEP_CONCLUSIONS.has(step.conclusion)
    && (step.status === undefined || step.status === 'completed');
}

/**
 * Vero solo se la run è rossa per il SOLO step-verdetto registrato per `workflowPath`.
 *
 * «Solo verdetto» va DIMOSTRATO sul payload: ogni dato mancante, incompleto o non
 * classificabile (job non concluso, step senza nome o senza esito, conteggi che non
 * tornano) vale «non solo verdetto», cioè la run resta un guasto segnalabile.
 *
 * @param {string} workflowPath
 * @param {{ total_count?: number, jobs?: Array<{ conclusion?: string,
 *           steps?: Array<{ name?: string, conclusion?: string }> }> }|null} jobs
 *   il payload di `GET /actions/runs/<id>/jobs`; `null` = illeggibile.
 */
export function isVerdictOnlyFailure(workflowPath, jobs) {
  const entry = VERDICT_STEPS[String(workflowPath ?? '')];
  if (!entry) return false;
  if (!jobs || typeof jobs !== 'object' || !Array.isArray(jobs.jobs)) return false;
  const totalCount = Number(jobs.total_count);
  if (!Number.isInteger(totalCount) || totalCount !== jobs.jobs.length || totalCount === 0) return false;
  const allowed = new Set([entry.verdict, ...entry.producers]);
  let verdictFailed = false;
  let failedJobs = 0;
  for (const job of jobs.jobs) {
    if (!VERDICT_RUN_JOB_CONCLUSIONS.has(job?.conclusion)) return false;
    if (job.status !== undefined && job.status !== 'completed') return false;
    // Un job `skipped` non ha eseguito step: niente da leggere, niente da nascondere.
    if (job.conclusion === 'skipped' && !Array.isArray(job.steps)) continue;
    // Gli step si leggono in OGNI job, anche `success`: uno step `continue-on-error`
    // fallito lascia verde il job ma è un guasto vero, e accanto al verdetto non deve
    // far passare la run per «solo verdetto». Step illeggibili → non si sa (fail-closed).
    if (!Array.isArray(job.steps)) return false;
    // Un record step incompleto si rifiuta PRIMA di classificare: filtrando solo le
    // `failure` uno step senza esito sparirebbe, e con lui il guasto che poteva essere.
    if (!job.steps.every(isCompleteStep)) return false;
    const failedSteps = job.steps.filter((s) => s.conclusion === 'failure');
    if (job.conclusion === 'failure') {
      failedJobs++;
      // Un job fallito senza step fallito non è attribuibile: non si può dire che sia il verdetto.
      if (!failedSteps.length) return false;
    }
    for (const step of failedSteps) {
      if (!allowed.has(step.name)) return false;
      if (step.name === entry.verdict) verdictFailed = true;
    }
  }
  return failedJobs > 0 && verdictFailed;
}

/** Quante run rosse più recenti il closer legge per riconoscere quelle di solo verdetto. */
export const VERDICT_JOBS_READ_LIMIT = 10;

/**
 * Quante run di solo verdetto CONSECUTIVE in testa allo storico provano che un guasto più
 * vecchio è rientrato: ognuna ha eseguito tutti gli step del workflow fino al verdetto.
 */
export const VERDICT_RECOVERY_STREAK = 3;

/**
 * Marca le run rosse nella finestra letta dello storico di un workflow registrato:
 * `verdictOnly: true` per quelle di solo verdetto, `verdictOnly: false` per ogni altra
 * rossa ESAMINATA (guasto vero, job illeggibili, `timed_out`, `cancelled`…). Le rosse
 * oltre la finestra restano senza campo: nessuno le ha guardate.
 *
 * La finestra è quella delle `limit` run `failure` più recenti (lo storico arriva
 * newest-first): solo una `failure` può essere di solo verdetto, quindi solo lì si spende
 * una lettura. Le altre rosse dentro la finestra sono marcate `false` senza chiamate.
 * `readJobs` che rende `null` → `false`, cioè la run resta rossa (fail-closed).
 * Per un workflow fuori registro restituisce lo storico invariato, senza letture.
 *
 * @param {Array<{ conclusion?: string, databaseId?: number }>|null} history newest-first
 * @param {string|null} workflowPath
 * @param {(databaseId: number) => object|null} readJobs
 */
export function markVerdictOnlyRuns(history, workflowPath, readJobs, { limit = VERDICT_JOBS_READ_LIMIT } = {}) {
  if (!Array.isArray(history) || !workflowPath || !VERDICT_STEPS[workflowPath]) return history;
  let read = 0;
  return history.map((r) => {
    if (read >= limit || r?.conclusion === 'success' || r?.conclusion === 'skipped') return r;
    if (r?.conclusion !== 'failure') return { ...r, verdictOnly: false };
    read++;
    return { ...r, verdictOnly: isVerdictOnlyFailure(workflowPath, readJobs(r.databaseId)) };
  });
}

/**
 * Toglie dallo storico le run di solo verdetto, come `dropSkippedRuns` toglie le
 * `skipped`: non sono un'osservazione del guasto di cui parla una issue di fallimento.
 *
 * @param {Array<{ verdictOnly?: boolean }>|null} runs
 */
export function dropVerdictOnlyRuns(runs) {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r?.verdictOnly !== true);
}

/** Esiti che non sono una rossa: tutto il resto, anche senza `conclusion`, lo è. */
const NOT_RED_CONCLUSIONS = new Set(['success', 'skipped']);

/** Il titolo del thread aperto dallo scanner centrale, l'unico che la regola chiude. */
const CI_FAILURE_TITLE_RE = /^CI Failure: (.+)$/;

/**
 * Il thread `CI Failure: <workflow registrato>` racconta solo il verdetto?
 *
 * Vero quando la run più recente dello storico (tolte le `skipped`) è di solo verdetto ed
 * è successiva all'apertura della issue, E vale una di queste due prove:
 *
 *   - ogni rossa ancora nello storico, prima o dopo l'apertura, è marcata
 *     `verdictOnly: true` da `markVerdictOnlyRuns`;
 *   - almeno `VERDICT_RECOVERY_STREAK` run di solo verdetto, consecutive in testa e
 *     successive all'apertura: il workflow ha eseguito tutti i suoi step più volte di
 *     fila, quindi i guasti più vecchi sono rientrati.
 *
 * La seconda prova serve perché la prima, da sola, non si avvera mai per un monitor sempre
 * rosso: `markVerdictOnlyRuns` legge al massimo `VERDICT_JOBS_READ_LIMIT` rosse e quelle
 * oltre la finestra restano non provate (issue 9243). Con una serie più corta una rossa
 * mista (`verdictOnly: false`) o non letta (campo assente) vale ancora come guasto e tiene
 * aperto il thread.
 *
 * Un `Workflow Failure:` sullo stesso workflow NON rientra: è il crash vero, e la regola
 * non lo tocca.
 *
 * @param {{ issue?: { title?: string, createdAt?: string }, history?: Array|null }} [input]
 * @returns {{ close: boolean, entry: object|null, run: object|null }}
 */
export function decideVerdictOnlyThread({ issue, history } = {}) {
  const none = { close: false, entry: null, run: null };
  const m = CI_FAILURE_TITLE_RE.exec(String(issue?.title ?? ''));
  if (!m) return none;
  const entry = verdictStepEntryForWorkflowName(m[1].trim());
  if (!entry) return none;
  const executed = dropSkippedRuns(history);
  const head = executed[0];
  if (!head || head.verdictOnly !== true) return { ...none, entry };
  const opened = Date.parse(issue?.createdAt ?? '');
  const created = Date.parse(head.createdAt ?? '');
  if (!Number.isFinite(opened) || !Number.isFinite(created) || created < opened) return { ...none, entry };
  const recovered = executed.length >= VERDICT_RECOVERY_STREAK
    && executed.slice(0, VERDICT_RECOVERY_STREAK)
      .every((r) => r?.verdictOnly === true && Date.parse(r.createdAt ?? '') >= opened);
  // Solo `success`/`skipped` non sono rosse; ogni altro esito, anche assente, lo è.
  const unprovenRed = history.some((r) => r?.verdictOnly !== true && !NOT_RED_CONCLUSIONS.has(r?.conclusion));
  if (unprovenRed && !recovered) return { ...none, entry };
  return { close: true, entry, run: head };
}

/** Il commento con cui il closer chiude `not planned` un thread di solo verdetto. */
export function verdictOnlyThreadNote({ workflow, entry, runUrl } = {}) {
  return [
    '🔕 Chiusa come **not planned**: questo thread non descrive un guasto ancora in corso.',
    '',
    `La run più recente di \`${workflow}\` è rossa per il solo step-verdetto \`${entry?.verdict}\`,`,
    'che chiude rossa la run APPOSTA dopo aver aperto le issue della propria famiglia.',
    `Il segnale vive lì: issue \`${entry?.owner}<…>\`.`,
    ...(runUrl ? ['', `- run: ${runUrl}`] : []),
    '',
    'Un guasto vero del workflow (uno step diverso dal verdetto) apre `Workflow Failure:`',
    'dal reporter interno e resta segnalabile da `scan-unreported-failures.mjs`.',
    'Registro: `VERDICT_STEPS` in `scripts/ci/close-recovered-failure-issues.mjs`.',
    '',
    '<!-- CLOSE_RECOVERED: verdict-only-thread -->',
  ].join('\n');
}

// ── Workflow ritirati: il verde che non arriverà mai ──────────────────────────────────
//
// Il closer chiude su una run verde. Un workflow il cui lavoro è passato altrove (corpus e
// articoli su Google Cloud dal 15-12-2026) non ne avrà più: disattivato resta «still red»,
// cancellato resta `workflow-missing`. Per chiudere servono DUE prove: la voce in
// `retired-workflows.json` e lo stato letto dall'API. Lo stato da solo non basta, perché un
// workflow spento può essere un blocco del proprietario (`send-daily-brief.yml`); la voce
// da sola non basta, perché il workflow può essere stato riacceso.
//
// Le funzioni stanno qui e non in un modulo a parte per la stessa ragione di
// `VERDICT_STEPS`. Dove il registro non esiste (il gemello del corpus) la regola non fa niente.

export const RETIRED_WORKFLOWS_PATH = path.join(__dirname, 'retired-workflows.json');

function isRetiredWorkflowEntry(entry) {
  return ['name', 'path', 'reason', 'replacement'].every((k) => typeof entry?.[k] === 'string' && entry[k].trim() !== '')
    && Array.isArray(entry.issueTitles) && entry.issueTitles.every((t) => typeof t === 'string' && t.trim() !== '');
}

/** Le voci del registro. Un file assente, illeggibile o malformato vale registro vuoto: non si chiude niente. */
export function readRetiredWorkflows(file = RETIRED_WORKFLOWS_PATH) {
  try {
    const entries = JSON.parse(fs.readFileSync(file, 'utf8')).workflows;
    if (!Array.isArray(entries) || !entries.every(isRetiredWorkflowEntry)) throw new Error('voci mancanti o incomplete');
    return entries;
  } catch (err) {
    if (err?.code !== 'ENOENT') console.error(`::error::[close-recovered] ${path.basename(file)} non valido: ${err?.message ?? err}`);
    return [];
  }
}

/** La voce che elenca esattamente questo titolo di issue, o `null`. */
export function retiredWorkflowEntryForTitle(title, registry) {
  return registry.find((entry) => entry.issueTitles.includes(String(title ?? ''))) ?? null;
}

/** La voce del workflow di una run, per path o per nome, o `null`. */
export function retiredWorkflowEntryForRun({ name, path: workflowPath } = {}, registry) {
  return registry.find((entry) => entry.path === workflowPath || entry.name === name) ?? null;
}

/**
 * Lo stato di un workflow registrato secondo l'elenco completo dell'API.
 *
 * `retired` = disattivato, cancellato o assente. `active` = almeno un workflow attivo ha
 * quel path o quel nome. `unknown` = elenco non letto o stato mai visto: non prova niente.
 *
 * @param {{ name: string, path: string }} entry
 * @param {Array<{ name?: string, path?: string, state?: string }>|null} workflows
 * @returns {'retired'|'active'|'unknown'}
 */
export function retiredWorkflowState(entry, workflows) {
  if (!Array.isArray(workflows) || workflows.length === 0) return 'unknown';
  const states = workflows
    .filter((w) => w?.path === entry.path || w?.name === entry.name)
    .map((w) => String(w.state ?? ''));
  if (states.includes('active')) return 'active';
  return states.every((state) => state === 'deleted' || state.startsWith('disabled_')) ? 'retired' : 'unknown';
}

/**
 * La decisione per una issue di un workflow ritirato; `null` se il titolo non è registrato.
 *
 * @returns {{ action: string, reason: string, runId: null, run: null, entry: object }|null}
 */
export function decideRetiredWorkflowClose({ issue, registry, workflows } = {}) {
  const entry = retiredWorkflowEntryForTitle(issue?.title, registry);
  if (!entry) return null;
  const decision = (action, reason) => ({ action, reason, runId: null, run: null, entry });
  if ((issue.labels ?? []).some((label) => SITE_EVIDENCE_NO_CLOSE_LABELS.includes(label))) return decision('keep', 'pinned');
  const state = retiredWorkflowState(entry, workflows);
  if (state === 'retired') return decision('close-not-planned', 'retired-workflow');
  return decision('keep', state === 'active' ? 'retired-workflow-active' : 'retired-workflow-state-unknown');
}

/** Il commento con cui il closer chiude la issue di un workflow ritirato. */
export function retiredWorkflowNote(entry) {
  return [
    `Chiusa come **not planned**: il workflow \`${entry.name}\` è stato ritirato.`,
    '',
    `- **Motivo:** ${entry.reason}`,
    `- **Dove si fa oggi:** ${entry.replacement}`,
    '',
    `L'API riporta \`${entry.path}\` disattivato o assente. Se il workflow viene riattivato,`,
    'le sue run rosse tornano segnalabili da `scan-unreported-failures.mjs`.',
    'Registro: `scripts/ci/retired-workflows.json`.',
    '',
    '<!-- CLOSE_RECOVERED: retired-workflow -->',
  ].join('\n');
}

/**
 * Tutti i workflow del repository, o `null` se la lettura fallisce o è incompleta: solo un
 * elenco completo prova che un workflow è assente.
 */
function readRepositoryWorkflows() {
  const out = gh(
    ['api', `repos/${REPO || '{owner}/{repo}'}/actions/workflows?per_page=100`, '--paginate', '--slurp'],
    { allowFailure: true },
  );
  if (out === null) return null;
  try {
    const pages = JSON.parse(out);
    const workflows = pages.flatMap((page) => page.workflows);
    return workflows.length >= pages[0].total_count ? workflows : null;
  } catch {
    return null;
  }
}

// Le run COMPLETATE più recenti del workflow sulla popolazione richiesta,
// dalla più nuova alla più vecchia. La storia ordinaria ha un risultato strutturato,
// così «workflow mancante», «nessuna run nella finestra» e «gh illeggibile» non
// collassano piu' nello stesso null. Il percorso crawler conserva invece il suo
// listing all-branch e il filtro dedicato, senza introdurre questa fallback.
// Memo per passata della lettura di UN workflow. Lo script è un processo
// monouso per invocazione del cron, quindi la cache non attraversa mai due passate e non
// può servire uno storico stantio.
//
// Perché serve: il percorso crawler mantiene il fan-out che per una sola run `cancelled`
// è già `jobs` + un'`annotations` per job cancellato (vedi il blocco COSTO sopra), e N
// issue aperte sullo stesso gruppo lo moltiplicavano per N. La storia ordinaria non
// interroga piu' le cancellate: usa le popolazioni server-filtered qui sopra. La chiave è
// `repo` + `workflowName` + popolazione e NON include il token: è derivato dal repo per
// costruzione (`crawlerRunToken(repo)`), quindi due chiamate con lo stesso repo hanno per
// forza la stessa identità e quindi la stessa visibilità.
//
// La POPOLAZIONE è nella chiave perché cambia il listing stesso: `-b main`, il branch
// esatto della prova push, l'evento PR o le ref `crawler-generation-shadow-*` del percorso
// crawler (vedi `buildRunListArgs`). Senza, la prima chiamata di una passata deciderebbe
// lo storico anche per l'altra, e un gruppo crawler potrebbe essere giudicato sulle sole
// run legacy di `main` — il cieco che #8557 ha tolto.
//
// Anche un risultato di errore è memoizzabile quanto un array: la cache si interroga con
// `has()`, non con un falsy check, per non rifare l'intero fan-out a ogni issue proprio
// nel caso in cui l'API sta già dando problemi.
//
// Il memo è una factory con `compute` iniettabile per la stessa ragione di
// `dropPhantomCancellations`: la chiave decide quale storico giudica una issue, e va
// provata con un test, non a occhio.

/** Chiave del memo: repo, workflow, popolazione, filtro di scope e finestra. */
export function runHistoryMemoKey(workflowName, repo = REPO, options = {}) {
  const population = options?.includeCrawlerShadowBranches === true
    ? 'shadow'
    : options?.historyScope === 'main' ? 'main'
      : options?.historyScope === 'branch' ? 'branch'
        : options?.historyScope === 'event' ? 'event' : 'branches';
  return [
    repo || '',
    workflowName,
    population,
    options?.branch || '',
    options?.event || '',
    options?.created || '',
  ].join('\n');
}

/**
 * Avvolge `compute(workflowName, repo, token, options)` in un memo per passata.
 * @param {(workflowName: string, repo: string, token: string | undefined, options: object) => unknown} compute
 */
export function createRunHistoryMemo(compute) {
  const memo = new Map();
  return function memoizedRunHistory(workflowName, repo = REPO, token, options = {}) {
    const memoKey = runHistoryMemoKey(workflowName, repo, options);
    if (memo.has(memoKey)) return memo.get(memoKey);
    const runs = compute(workflowName, repo, token, options);
    memo.set(memoKey, runs);
    return runs;
  };
}

/** Run one server-filtered status listing and preserve the reason for a failure. */
function readRunListForStatus(workflowName, repo, token, options, status) {
  try {
    const out = execFileSync('gh', [
      ...buildRunListArgs(workflowName, { ...options, status }),
      ...repoFlag(repo),
    ], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
    const runs = JSON.parse(out);
    return Array.isArray(runs)
      ? { kind: 'ok', runs }
      : { kind: 'history-unreadable', runs: null };
  } catch (err) {
    return {
      kind: classifyRunListFailure([err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\n')),
      runs: null,
    };
  }
}

const branchExistenceMemo = new Map();

/**
 * Legge se una ref esiste, distinguendo 404 da un errore API. Una lettura per
 * branch basta per tutta la passata: il risultato non dipende dal workflow.
 */
function readBranchExistence(branch, repo, token) {
  if (!branch || !repo) return null;
  const key = `${repo}\n${branch}`;
  if (branchExistenceMemo.has(key)) return branchExistenceMemo.get(key);
  let result = null;
  try {
    const out = execFileSync('gh', [
      'api', `repos/${repo}/branches/${encodeURIComponent(branch)}`,
    ], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
    const parsed = JSON.parse(out);
    result = parsed && typeof parsed === 'object' ? true : null;
  } catch (err) {
    const text = [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\n').toLowerCase();
    if (err?.status === 404 || /(?:not found|404)/.test(text)) result = false;
  }
  branchExistenceMemo.set(key, result);
  return result;
}

/** Ordinary history: one API read per meaningful conclusion population. */
function computeRunHistory(workflowName, repo, token, options = {}) {
  const results = [];
  for (const status of RUN_HISTORY_STATUS_FILTERS) {
    const result = readRunListForStatus(workflowName, repo, token, options, status);
    if (result.kind === 'workflow-missing') {
      results.push(result);
      break;
    }
    results.push(result);
  }
  return mergeRunHistoryResults(results);
}

const recentRunHistory = createRunHistoryMemo(computeRunHistory);
const recentCompletedRuns = createRunHistoryMemo(computeRecentCompletedRuns);

function computeRecentCompletedRuns(workflowName, repo, token, options = {}) {
  const includeCrawlerShadowBranches = options.includeCrawlerShadowBranches === true;
  const out = gh([
    ...buildRunListArgs(workflowName, { includeCrawlerShadowBranches }),
    ...repoFlag(repo),
  ], { allowFailure: true, token });
  if (out === null) return null;
  let runs;
  try {
    runs = JSON.parse(out);
  } catch {
    return null;
  }
  const orderedRuns = includeCrawlerShadowBranches
    ? sortCrawlerRecoveryRuns(filterCrawlerRecoveryRuns(runs))
    : runs.slice()
        // L'ordine di `gh run list` è già newest-first, ma la streak verde ne dipende in modo
        // portante (un ordine invertito la calcolerebbe dal fondo della storia): riordinare
        // esplicitamente costa nulla e toglie la dipendenza da un contratto non scritto.
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const completed = dropPhantomCancellations(
    dropSkippedRuns(orderedRuns.filter((r) => r.status === 'completed')),
    (databaseId) => hasNoTimeoutEvidence(databaseId, repo, token),
  );
  return completed.length ? completed : null;
}

// Most-recent COMPLETED run that executed for the named workflow on the requested
// population, or null if the workflow has no such runs (e.g. renamed/deleted or only
// guarded workflow_run events were skipped) — in which case we conservatively leave
// the issue open.
function latestCompletedRun(workflowName, repo = REPO, token, options = {}) {
  const runs = recentCompletedRuns(workflowName, repo, token, options);
  return runs ? runs[0] : null;
}

// Find which crawler-group-*.yml currently contains a crawler's background step
// (`id: crawler-<slug>`). Group membership can shift whenever
// scripts/generate-crawler-group-workflows.mjs re-runs, so this reads the CURRENT
// workflow files directly each run (this script itself runs as a single short-lived
// process per cron invocation, so a fresh checkout is picked up naturally on the next
// scheduled run; no cross-invocation cache is kept). Returns both the group workflow's
// `name:` and filename: the local repo resolves the display name, while the remote
// cross-repo caller (which has no `name:`) is dispatchable through its filename.
export function findCrawlerGroupWorkflow(slug, workflowsDir = WORKFLOWS_DIR) {
  const groupFiles = fs.existsSync(workflowsDir)
    ? fs.readdirSync(workflowsDir).filter((f) => /^crawler-group-\d+\.yml$/.test(f))
    : [];
  // Anchored, whole-line match (not a plain substring check): a naive
  // `content.includes('id: crawler-' + slug)` would false-positive when one
  // crawler's slug is a prefix of another's in the same file (e.g. looking up
  // slug "hoch" would substring-match the UNRELATED "id: crawler-hoch-health"
  // line and return the wrong group) — the exact bug class flagged in
  // AdminPanel.tsx's failedSteps narrowing, guarded here too.
  const idLineRe = new RegExp(`^\\s*id:\\s*crawler-${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
  for (const file of groupFiles) {
    const content = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
    if (idLineRe.test(content)) {
      const nameMatch = content.match(/^name:\s*(.+)$/m);
      if (nameMatch) {
        return {
          filename: file,
          name: nameMatch[1].trim().replace(/^["']|["']$/g, ''),
          // Il gruppo di quarantena chiude verde anche con fallimenti noti: il suo
          // verdetto per membro si legge solo dal notice `outcomes` dell'aggregato.
          quarantine: content.includes(CRAWLER_QUARANTINE_OUTCOMES_NOTICE_TITLE),
        };
      }
    }
  }
  return null;
}

export function findCrawlerGroupWorkflowName(slug, workflowsDir = WORKFLOWS_DIR) {
  return findCrawlerGroupWorkflow(slug, workflowsDir)?.name ?? null;
}

// Il display name e' corretto nel repo che contiene il workflow generato. Nel
// repository remoto che ospita i caller minimali, invece, il file non dichiara
// `name:` e GitHub lo risolve stabilmente tramite filename.
export function crawlerWorkflowReference(
  group,
  issueRepo = REPO,
  runRepo = CRAWLER_RUN_REPO,
  corpusAccountPaused = CORPUS_ACCOUNT_PAUSED,
) {
  if (!group) return null;
  if (corpusAccountPaused && isCrossRepositoryRun(runRepo, issueRepo, runRepo)) return null;
  return runRepo && runRepo !== issueRepo ? group.filename : group.name;
}

// `CI Failure: Crawler Group 19 (27 crawlers)` (issue 10019) nomina il gruppo,
// non uno step: la apre scan-unreported-failures quando fallisce l'entry point
// del sito, che dopo la migrazione cross-repo gira solo su dispatch manuale.
// Cercarla con `gh run list -w <titolo>` sul sito la lascia aperta per sempre:
// quel file non ha piu' run di produzione, e il suffisso `(N crawlers)` cambia a
// ogni rientro o uscita dal roster, quindi il titolo smette presto di essere il
// `name:` corrente. Il numero del gruppo e' invece stabile: dal numero si
// risale al file generato e si giudica il gruppo sulle stesse run di produzione
// dei `Crawler Failure: Run <slug>` (shadow ref, nel corpus quando le run vivono
// li'). Il `logic` riusabile non corrisponde: `Crawler Group 19 logic (...)`.
export const CRAWLER_GROUP_WORKFLOW_NAME_RE = /^Crawler Group (\d{1,3}) \(/;

/**
 * Risolve il display name di un gruppo crawler, anche con un suffisso
 * `(N crawlers)` non piu' attuale, al file `crawler-group-NN.yml` corrente.
 * Ritorna `{ filename, name }` (come `findCrawlerGroupWorkflow`) o `null`.
 */
export function findCrawlerGroupWorkflowByDisplayName(workflowName, workflowsDir = WORKFLOWS_DIR) {
  const match = CRAWLER_GROUP_WORKFLOW_NAME_RE.exec(String(workflowName ?? ''));
  if (!match) return null;
  const filename = `crawler-group-${match[1].padStart(2, '0')}.yml`;
  const filePath = path.join(workflowsDir, filename);
  if (!fs.existsSync(filePath)) return null;
  const nameMatch = fs.readFileSync(filePath, 'utf8').match(/^name:\s*(.+)$/m);
  if (!nameMatch) return null;
  return { filename, name: nameMatch[1].trim().replace(/^["']|["']$/g, '') };
}

// `run-name:` can decorate a dispatched run while the declared workflow name
// remains the part before this marker. Keep recovery compatible with timeout
// issues created before scan-job-timeouts started resolving the workflow id.
const LOOP_CLOCK_RUN_NAME_SUFFIX_RE = /\s+\[loop-clock [a-z0-9][a-z0-9-]*@[^\]\r\n]+\]$/u;

export function canonicalWorkflowNameForHistory(workflowName) {
  const value = String(workflowName ?? '').trim();
  return value.replace(LOOP_CLOCK_RUN_NAME_SUFFIX_RE, '').trim() || value;
}

/**
 * Dove leggere lo storico di recupero di una issue `Workflow|CI Failure:`.
 * Un gruppo crawler si giudica sulle run di produzione del gruppo (repo delle
 * run crawler, shadow ref inclusi); ogni altro workflow resta sul proprio
 * nome, su `main` del repo delle issue.
 */
export function failureRunHistorySource(
  workflowName,
  {
    workflowsDir = WORKFLOWS_DIR,
    issueRepo = REPO,
    runRepo = CRAWLER_RUN_REPO,
    corpusAccountPaused = CORPUS_ACCOUNT_PAUSED,
  } = {},
) {
  const historyWorkflowName = canonicalWorkflowNameForHistory(workflowName);
  const group = findCrawlerGroupWorkflowByDisplayName(historyWorkflowName, workflowsDir);
  const crossRepositoryRun = isCrossRepositoryRun(runRepo, issueRepo, runRepo);
  if (corpusAccountPaused && crossRepositoryRun && (
    group || CRAWLER_GROUP_WORKFLOW_NAME_RE.test(historyWorkflowName)
  )) {
    return {
      workflowRef: null,
      repo: runRepo,
      includeCrawlerShadowBranches: true,
      corpusEvidenceUnavailable: true,
    };
  }
  if (!group) {
    return { workflowRef: historyWorkflowName, repo: issueRepo, includeCrawlerShadowBranches: false };
  }
  return {
    workflowRef: crawlerWorkflowReference(group, issueRepo, runRepo),
    repo: runRepo,
    includeCrawlerShadowBranches: true,
  };
}

/**
 * True when the issue's recovery proof would require the temporarily unavailable
 * corpus repository. Site-run issues deliberately return false and continue through
 * the normal closer path.
 */
export function corpusEvidenceUnavailableForIssue(
  issue,
  {
    workflowsDir = WORKFLOWS_DIR,
    issueRepo = REPO,
    runRepo = CRAWLER_RUN_REPO,
    corpusAccountPaused = CORPUS_ACCOUNT_PAUSED,
  } = {},
) {
  if (!corpusAccountPaused || !isCrossRepositoryRun(runRepo, issueRepo, runRepo)) return false;
  const workflow = String(issue?.workflow ?? '').trim();
  const crawlerStep = issue?.title?.startsWith('Crawler Failure:')
    && CRAWLER_STEP_RE.test(workflow);
  if (crawlerStep) return true;
  return failureRunHistorySource(workflow, {
    workflowsDir,
    issueRepo,
    runRepo,
    corpusAccountPaused,
  }).corpusEvidenceUnavailable === true;
}

// ── Prove di recupero dai DATI DEL SITO (crawler su Cloud Run) ─────────────────────────────
// I crawler girano sul Cloud Run Job `crawler-wave`: le run Actions del corpus (sospeso) non esistono piu'.
// Il recupero di una issue crawler si prova allora su cio' che l'ondata scrive nel SITO:
//   - gruppo (`Workflow Failure: Crawler Group NN ...`): l'ULTIMA voce del ledger delle generazioni
//     (`data/crawler-generation-ledger.jsonl`) del gruppo, firmata dal Cloud Run Job, dopo l'ultimo guasto, con
//     `valid: true` o con il solo motivo `wait_failed` (una minoranza di membri e' fallita, tutti gli altri hanno
//     consegnato: non e' un guasto di consegna, come per `check-crawler-generation-delivery.mjs`);
//   - membro (`Crawler Failure: Run <slug>`): lo stato per crawler di `data/crawler-health.json`
//     (`lastSuccessfulRunAt` dopo l'ultimo guasto e `status` healthy) E la voce di ledger del suo gruppo sana come sopra.
// Nel dubbio la issue resta aperta (stessa polarita' prudente del percorso a run).
export const CLOUD_RUN_CALLER_REPOSITORY = 'cloud-run:frontaliere-ticino/crawler-wave';
export const SITE_LEDGER_PATH = 'data/crawler-generation-ledger.jsonl';
export const SITE_HEALTH_PATH = 'data/crawler-health.json';
export const SITE_ACCEPTED_LEDGER_REASONS = Object.freeze(['wait_failed']);
export const CRAWLER_GROUP_FAILURE_RE = /^Crawler Group (\d{1,2}) \(/;
// Pin del proprietario: nessuna chiusura automatica (stessa idea di FIXER_EXEMPT_LABELS).
const SITE_EVIDENCE_NO_CLOSE_LABELS = Object.freeze(['keep-open', 'agent:no-age-out', 'pinned', 'do-not-close']);

/**
 * Legge il ledger JSONL. Le righe illeggibili NON si scartano in silenzio: si CONTANO in `unreadable`.
 * Una riga corrotta o troncata (scrittura concorrente) potrebbe essere proprio la voce piu' recente: scartarla
 * farebbe sembrare «ultima» una consegna valida piu' vecchia e chiuderebbe una issue dopo l'ultimo fallimento.
 * Chi decide un recupero deve trattare `unreadable > 0` come fail-closed (vedi `siteRecoveryVerdict`).
 * @returns {{entries: object[], unreadable: number}}
 */
export function parseLedgerJsonl(text) {
  const entries = [];
  let unreadable = 0;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && !Array.isArray(value)) entries.push(value);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { entries, unreadable };
}

/** Il gruppo e' sano nella sua ultima voce di ledger Cloud Run dopo `sinceMs`? */
export function groupRecoveryFromLedger(entries, group, sinceMs) {
  const id = String(group).padStart(2, '0');
  const mine = (Array.isArray(entries) ? entries : [])
    .filter((e) => String(e?.group) === id && e?.callerRepository === CLOUD_RUN_CALLER_REPOSITORY && Number.isFinite(Date.parse(e?.checkedAt)))
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt));
  const latest = mine[0];
  if (!latest) return { recovered: false, reason: 'no-cloud-run-ledger-entry' };
  const at = Date.parse(latest.checkedAt);
  if (!(at > sinceMs)) return { recovered: false, reason: 'no-ledger-entry-after-failure', entry: latest };
  const reasons = Array.isArray(latest.reasons) ? latest.reasons : [];
  const blocking = reasons.filter((r) => !SITE_ACCEPTED_LEDGER_REASONS.includes(r));
  if (latest.valid === true || (latest.valid === false && blocking.length === 0)) return { recovered: true, reason: 'ledger-delivered', entry: latest };
  return { recovered: false, reason: `ledger-invalid:${blocking.join(',')}`, entry: latest };
}

/** Il membro e' sano in crawler-health.json dopo `sinceMs`? */
export function memberRecoveryFromHealth(healthDoc, key, sinceMs) {
  const entry = healthDoc?.crawlers?.[key];
  if (!entry) return { recovered: false, reason: 'crawler-not-in-health' };
  const at = Date.parse(entry.lastSuccessfulRunAt ?? '');
  if (!Number.isFinite(at)) return { recovered: false, reason: 'no-successful-run-recorded', entry };
  if (!(at > sinceMs)) return { recovered: false, reason: 'last-success-predates-failure', entry };
  if (entry.status !== 'healthy') return { recovered: false, reason: `status-${entry.status ?? 'unknown'}`, entry };
  return { recovered: true, reason: 'health-success', entry };
}

/** Chiave del membro in crawler-health.json (basename della slice) e gruppo, dal workflow generato. */
export function crawlerMemberLocation(slug, workflowsDir = WORKFLOWS_DIR) {
  const found = findCrawlerGroupWorkflow(slug, workflowsDir);
  if (!found) return null;
  const group = /^crawler-group-(\d+)\.yml$/.exec(found.filename)?.[1];
  const text = fs.readFileSync(path.join(workflowsDir, found.filename), 'utf8');
  const at = text.search(new RegExp(`^\\s*id:\\s*crawler-launch-${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'));
  const sliceMatch = at < 0 ? null : /JOBS_SLICE_FILE:\s*(\S+)/.exec(text.slice(at, at + 4000));
  const key = sliceMatch ? path.basename(sliceMatch[1], '.json') : slug;
  return { group: String(Number(group)).padStart(2, '0'), key };
}

/** Quale prova serve a questa issue crawler, o null se non e' una issue crawler. */
export function crawlerSiteEvidenceTarget(issue, workflowsDir = WORKFLOWS_DIR) {
  const workflow = String(issue?.workflow ?? '').trim();
  const step = CRAWLER_STEP_RE.exec(workflow);
  if (String(issue?.title ?? '').startsWith('Crawler Failure:') && step) {
    const where = crawlerMemberLocation(step[1], workflowsDir);
    return where ? { kind: 'member', slug: step[1], ...where } : { kind: 'unresolvable', slug: step[1] };
  }
  const grp = CRAWLER_GROUP_FAILURE_RE.exec(canonicalWorkflowNameForHistory(workflow));
  if (grp) return { kind: 'group', group: String(Number(grp[1])).padStart(2, '0') };
  return null;
}

/** Istante dell'ultimo guasto noto: apertura o ultima ricorrenza 🔁. */
export function lastFailureAtMs(issue, comments) {
  // `null` means the recurrence thread could not be read. Falling back to the
  // issue creation time would let old site evidence predate an unreadable 🔁.
  if (!Array.isArray(comments)) return Number.NaN;
  let at = Date.parse(issue?.createdAt ?? '');
  for (const c of comments) {
    if (typeof c?.body === 'string' && c.body.includes('🔁')) {
      const t = Date.parse(c.createdAt ?? c.created_at ?? '');
      if (Number.isFinite(t) && (!Number.isFinite(at) || t > at)) at = t;
    }
  }
  return at;
}

/**
 * Verdetto di recupero dai dati del sito. Pura: ledger e health arrivano gia' letti.
 * @returns {{action:'close'|'keep', reason:string, evidence?:string}}
 */
export function siteRecoveryVerdict({ issue, target, ledger = null, ledgerEntries = null, health, sinceMs }) {
  if (!target || target.kind === 'unresolvable') return { action: 'keep', reason: 'target-not-resolvable' };
  if (!Number.isFinite(sinceMs)) return { action: 'keep', reason: 'failure-time-unknown' };
  const labels = (issue?.labels ?? []).map((l) => String(l?.name ?? l));
  if (labels.some((l) => SITE_EVIDENCE_NO_CLOSE_LABELS.includes(l))) return { action: 'keep', reason: 'pinned' };
  // `ledger` = esito di parseLedgerJsonl (entries + righe illeggibili); `ledgerEntries` resta per chi ha un array gia' integro.
  const entries = ledger ? ledger.entries : ledgerEntries;
  if (!Array.isArray(entries)) return { action: 'keep', reason: 'ledger-unreadable' };
  if (Number(ledger?.unreadable) > 0) return { action: 'keep', reason: 'ledger-has-unreadable-lines' };
  const groupProof = groupRecoveryFromLedger(entries, target.group, sinceMs);
  const evidenceOf = (proof) => (proof.entry
    ? `ledger gruppo ${target.group}: token ${proof.entry.generationToken}, ${proof.entry.checkedAt}, valid=${proof.entry.valid}${proof.entry.reasons?.length ? `, motivi ${proof.entry.reasons.join(',')}` : ''}`
    : 'nessuna voce di ledger Cloud Run');
  if (target.kind === 'group') {
    return groupProof.recovered
      ? { action: 'close', reason: groupProof.reason, evidence: evidenceOf(groupProof) }
      : { action: 'keep', reason: groupProof.reason };
  }
  if (!health || typeof health !== 'object') return { action: 'keep', reason: 'health-unreadable' };
  const memberProof = memberRecoveryFromHealth(health, target.key, sinceMs);
  if (!memberProof.recovered) return { action: 'keep', reason: memberProof.reason };
  if (!groupProof.recovered) return { action: 'keep', reason: `group-${groupProof.reason}` };
  return {
    action: 'close',
    reason: 'member-health-and-group-ledger',
    evidence: `crawler-health ${target.key}: lastSuccessfulRunAt ${memberProof.entry.lastSuccessfulRunAt}, status ${memberProof.entry.status}; ${evidenceOf(groupProof)}`,
  };
}

function readSiteFile(repoPath) {
  const out = gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${REPO || '{owner}/{repo}'}/contents/${repoPath}?ref=main`], { allowFailure: true });
  return out === null || out === '' ? null : out;
}
let siteDataMemo = null;
/** Ledger e health di `main`, letti una volta per passata. `null` per un file illeggibile. */
function readSiteEvidenceData() {
  if (siteDataMemo) return siteDataMemo;
  const ledger = readSiteFile(SITE_LEDGER_PATH);
  const healthRaw = readSiteFile(SITE_HEALTH_PATH);
  let health = null;
  try { health = healthRaw ? JSON.parse(healthRaw) : null; } catch { health = null; }
  siteDataMemo = { ledger: ledger === null ? null : parseLedgerJsonl(ledger), health };
  return siteDataMemo;
}

// Messaggi che lo step `Aggregate crawler outcomes` generato da
// scripts/generate-crawler-group-workflows.mjs (buildCrawlerAggregateShellBody) emette
// per ogni membro NON riuscito. Il prefisso `<slug>: ` e' lo stesso slug dello step
// `Run <slug>`; un test legge il workflow generato e tiene i due lati allineati.
// `quarantena scaduta il` e' il failure del gruppo di quarantena per un fallimento noto
// oltre la scadenza: conta nel `failure_count` e consuma lo stesso tetto di 10 errori
// dello step, quindi deve contare anche qui.
export const CRAWLER_MEMBER_FAILURE_ANNOTATION_RE =
  /^[^\s:]+: (?:crawler exited with status|invalid terminal status|quarantena scaduta il )/;
export const CRAWLER_MEMBER_WARNING_ANNOTATION_RE =
  /^[^\s:]+: (?:no terminal status was published|runner shutdown recorded as systemic outcome|fallimento noto in quarantena)/;
// Il gruppo di quarantena (data/crawler-quarantine.json) esclude dal verdetto il
// fallimento NOTO di un membro fino alla sua scadenza: il job chiude verde con quel
// crawler rosso, e l'aggregato lo dice con questo warning. Una expiry torna a
// essere un `::error::<slug>: quarantena scaduta …`, gia' coperto dal livello failure.
export const CRAWLER_MEMBER_QUARANTINE_ANNOTATION_RE = /^[^\s:]+: fallimento noto in quarantena/;
// Titolo del notice JSON con cui l'aggregato del gruppo di quarantena dichiara l'esito
// di OGNI membro (`{"outcomes":{"<slug>":"success"|"failure"|"missing"|"systemic"}}`).
// Sorgente: QUARANTINE_OUTCOMES_NOTICE_TITLE di scripts/lib/crawler-quarantine.mjs, non
// importato perche' questo file scende identico nel corpus, che quel modulo non ha: un
// test tiene allineate le due stringhe.
export const CRAWLER_QUARANTINE_OUTCOMES_NOTICE_TITLE = 'crawler-quarantine-outcomes';

/**
 * Esiti per membro dal notice del gruppo di quarantena: l'oggetto `outcomes`, oppure
 * `null` se il notice manca, e' duplicato o non e' leggibile.
 */
export function quarantineNoticeOutcomes(annotations) {
  const notices = annotations.filter((annotation) => annotation?.title === CRAWLER_QUARANTINE_OUTCOMES_NOTICE_TITLE);
  if (notices.length !== 1) return null;
  try {
    const outcomes = JSON.parse(notices[0].message)?.outcomes;
    return outcomes && typeof outcomes === 'object' && !Array.isArray(outcomes) ? outcomes : null;
  } catch {
    return null;
  }
}
// Limiti documentati di GitHub Actions: oltre, le annotation vengono scartate in
// silenzio. Raggiunto il tetto, l'assenza di una riga non prova piu' nulla.
export const GITHUB_ANNOTATIONS_PER_STEP_LIMIT = 10;
export const GITHUB_ANNOTATIONS_PER_JOB_LIMIT = 50;
// Le righe con cui il gate finale del gruppo (buildCrawlerAggregateFailureGateShellBody e
// buildQuarantineFailureGateShellBody di scripts/generate-crawler-group-workflows.mjs)
// chiude rosso PER I MEMBRI. Dichiarano quanti membri non sono verdi: e' l'unica prova
// che l'elenco per-membro dell'aggregato e' completo. Un job rosso senza una di queste
// righe (aggregato non concluso, conteggio invalido, runner senza `timeout`, step di
// commit rosso) non dice nulla dei singoli membri.
export const CRAWLER_GROUP_COMPLETED_ANNOTATION_RE =
  /^crawler group completed with \d+ succeeded, (\d+) failed, (\d+) missing, (\d+) systemic;/;
export const CRAWLER_GROUP_TOLERATED_COUNT_RE = /\b(\d+) known failures are excluded by the quarantine registry\b/;
export const CRAWLER_GROUP_INTERRUPTED_ANNOTATION_RE =
  /^crawler group interrupted: (\d+) member\(s\) stopped by a runner shutdown\b/;

/**
 * Quanti membri il gate del gruppo dichiara non verdi, da UNA sola riga di esito:
 * `{ nonGreen, tolerated }` (`tolerated` e' `null` quando la riga non lo dichiara), oppure
 * `null` se la riga manca o ce n'e' piu' d'una.
 */
export function declaredNonGreenCrawlerMembers(annotations) {
  const declarations = [];
  for (const annotation of annotations) {
    if (annotation?.annotation_level !== 'failure' || typeof annotation.message !== 'string') continue;
    const completed = CRAWLER_GROUP_COMPLETED_ANNOTATION_RE.exec(annotation.message);
    if (completed) {
      const tolerated = CRAWLER_GROUP_TOLERATED_COUNT_RE.exec(annotation.message);
      declarations.push({
        nonGreen: Number(completed[1]) + Number(completed[2]) + Number(completed[3]),
        tolerated: tolerated ? Number(tolerated[1]) : null,
      });
      continue;
    }
    const interrupted = CRAWLER_GROUP_INTERRUPTED_ANNOTATION_RE.exec(annotation.message);
    if (interrupted) declarations.push({ nonGreen: Number(interrupted[1]), tolerated: null });
  }
  return declarations.length === 1 ? declarations[0] : null;
}

/**
 * Esito REALE di un membro crawler dentro la run di gruppo.
 *
 * Lo step `Run <slug>` e' generato con `continue-on-error: true` (serve a lasciare
 * `job.status == 'success'` al commit dei fratelli sani), quindi nella Jobs API la sua
 * `conclusion` e' SEMPRE `success`, anche quando il crawler e' fallito: GitHub espone
 * `outcome` solo nel contesto `steps.*`, non nell'API. Misurato il 2026-09-27 sulla run
 * corpus 36328240478 (gruppo 24): confederazione, knowledge-lab, lwphr, protectas e convit
 * falliti, tutti `conclusion: success` nella Jobs API. Leggere quella conclusion chiudeva
 * la issue `Crawler Failure: Run <slug>` sulla stessa run rossa che l'aveva riaperta
 * (#9586, 15:14 → 15:50): 9 auto-resolve su 15 dal 2026-09-08 citavano come «verde» una
 * run in cui quel crawler era fallito, e il fixer non vedeva mai i crashatori cronici.
 *
 * Fonte usata qui, in ordine:
 *   1. step non concluso o conclusion diversa da `success` → quella conclusion;
 *   2. gruppo di quarantena (`quarantineGroup`), job `success` o `failure` → l'esito del
 *      membro nel notice `crawler-quarantine-outcomes` dell'aggregato; notice assente,
 *      duplicato o illeggibile → `null`. Il gruppo chiude verde con i fallimenti NOTI
 *      entro la scadenza, e il loro warning puo' essere scartato dai tetti di GitHub;
 *   2b. job `success` → verde: lo step finale del gruppo esce 1 con qualunque failure,
 *      missing o systemic, quindi un job verde prova che ogni membro e' riuscito (per
 *      un gruppo di quarantena non riconosciuto, un warning `<slug>: fallimento noto in
 *      quarantena` resta il fallback che lo rende non verde);
 *   3. job non `failure` (cancelled, timed_out, …) → non verde;
 *   4. job `failure` → le annotation del job: una riga `<slug>: …` di livello failure, o
 *      un warning dell'aggregato (missing, exit 143) per quello slug, prova che il membro
 *      non e' verde; nessuna riga prova che il rosso era di un fratello SOLO se l'elenco
 *      e' completo: annotation leggibili, sotto i tetti di GitHub, e tanti membri non
 *      verdi quanti ne dichiara la riga di esito del gate (`crawler group completed
 *      with …` / `crawler group interrupted: …`).
 * Ritorna `null` quando la prova manca (annotation illeggibili, vuote o troncate, job
 * rosso per un errore di gruppo senza riga di esito, conteggio che non torna): il
 * chiamante tiene aperta la issue, come ogni altro fallback di questo file.
 *
 * @param {{ slug: string, stepStatus?: string, stepConclusion?: string,
 *           jobConclusion?: string, annotationPages?: unknown,
 *           quarantineGroup?: boolean }} input
 * @returns {string|null} `success`, un'altra conclusion non verde, oppure `null`
 */
export function decideCrawlerMemberConclusion({
  slug,
  stepStatus,
  stepConclusion,
  jobConclusion,
  annotationPages,
  quarantineGroup = false,
} = {}) {
  if (!slug) return null;
  if (stepStatus !== 'completed') return null;
  if (stepConclusion !== 'success') return stepConclusion || null;
  if (quarantineGroup && (jobConclusion === 'success' || jobConclusion === 'failure')) {
    // Il gruppo di quarantena chiude verde con i fallimenti noti, e il loro warning e'
    // l'unica traccia per annotation: se GitHub lo scarta (tetto dei warning per step)
    // o la lettura torna vuota, il membro sembrerebbe verde. Il notice `outcomes`
    // dell'aggregato dice invece l'esito di ciascun membro: senza, la prova manca.
    if (!Array.isArray(annotationPages) || !annotationPages.every(Array.isArray)) return null;
    const outcome = quarantineNoticeOutcomes(annotationPages.flat())?.[slug];
    if (typeof outcome !== 'string') return null;
    return outcome === 'success' ? 'success' : 'failure';
  }
  if (jobConclusion === 'success') {
    // Un job verde prova ogni membro verde, tranne i fallimenti noti che il gruppo
    // di quarantena esclude dal verdetto: il loro warning e' l'unica traccia.
    // Senza annotation passate (chiamanti che non le leggono) resta la regola storica;
    // annotation illeggibili = prova mancante.
    if (annotationPages === undefined) return 'success';
    if (!Array.isArray(annotationPages) || !annotationPages.every(Array.isArray)) return null;
    const prefix = `${slug}: `;
    const tolerated = annotationPages.flat().some((annotation) => (
      typeof annotation?.message === 'string'
      && annotation.message.startsWith(prefix)
      && CRAWLER_MEMBER_QUARANTINE_ANNOTATION_RE.test(annotation.message)
    ));
    return tolerated ? 'failure' : 'success';
  }
  if (jobConclusion !== 'failure') return jobConclusion || null;
  if (!hasReadableAnnotations(annotationPages)) return null;

  const annotations = annotationPages.flat();
  const prefix = `${slug}: `;
  let aggregateFailures = 0;
  let aggregateWarnings = 0;
  const nonGreenMembers = new Set();
  const toleratedMembers = new Set();
  for (const annotation of annotations) {
    const level = annotation?.annotation_level;
    const message = annotation.message;
    const isAggregateWarning = level === 'warning' && CRAWLER_MEMBER_WARNING_ANNOTATION_RE.test(message);
    const isAggregateFailure = level === 'failure' && CRAWLER_MEMBER_FAILURE_ANNOTATION_RE.test(message);
    // Un `::error::<slug>: …` (aggregato, exit 43 dello step, …) o un warning
    // dell'aggregato (missing, exit 143) sono entrambi «non verde». Un warning libero
    // dello stesso crawler no: non deve tenere aperta per sempre una issue guarita.
    if (message.startsWith(prefix) && (level === 'failure' || isAggregateWarning)) return 'failure';
    if (isAggregateFailure) aggregateFailures += 1;
    if (isAggregateWarning) aggregateWarnings += 1;
    if (isAggregateFailure || isAggregateWarning) {
      const member = message.slice(0, message.indexOf(': '));
      (CRAWLER_MEMBER_QUARANTINE_ANNOTATION_RE.test(message) ? toleratedMembers : nonGreenMembers).add(member);
    }
  }
  if (
    annotations.length >= GITHUB_ANNOTATIONS_PER_JOB_LIMIT
    || aggregateFailures >= GITHUB_ANNOTATIONS_PER_STEP_LIMIT
    || aggregateWarnings >= GITHUB_ANNOTATIONS_PER_STEP_LIMIT
  ) {
    return null;
  }
  // L'assenza di una riga per questo slug prova il verde solo se l'elenco e' COMPLETO:
  // il gate dichiara quanti membri non sono verdi, e l'aggregato ne ha elencati
  // esattamente tanti. Senza la dichiarazione (errore di gruppo, aggregato non concluso)
  // o con un conteggio che non torna (annotation scartate da GitHub), la prova manca.
  const declared = declaredNonGreenCrawlerMembers(annotations);
  if (!declared || nonGreenMembers.size !== declared.nonGreen) return null;
  if (declared.tolerated !== null && toleratedMembers.size !== declared.tolerated) return null;
  return 'success';
}

/** `https://api.github.com/repos/o/r/check-runs/1` → `repos/o/r/check-runs/1`. */
export function checkRunApiPath(checkRunUrl) {
  const match = /^(?:https:\/\/api\.github\.com\/)?(repos\/[^/]+\/[^/]+\/check-runs\/\d+)$/.exec(String(checkRunUrl ?? ''));
  return match ? match[1] : null;
}

function readCheckRunAnnotations(checkRunUrl, token) {
  const apiPath = checkRunApiPath(checkRunUrl);
  if (!apiPath) return null;
  const out = gh(['api', `${apiPath}/annotations`, '--paginate', '--slurp'], { allowFailure: true, token });
  if (out === null) return null;
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

// Most-recent COMPLETED run of the named GROUP workflow, then the outcome of the
// SPECIFIC crawler member `Run <slug>` inside that run's job. The step's own Jobs API
// conclusion is not that outcome (continue-on-error, see
// decideCrawlerMemberConclusion), so a failed group job is resolved through the
// aggregate's per-member annotations. Returns
// { conclusion, status: 'completed', createdAt, databaseId } shaped like a run object
// (so the caller's existing green/afterFailure logic works unchanged), or null if the
// run, job, or step can't be resolved. `conclusion: 'unknown'` means the member outcome
// could not be proved, and keeps the issue open.
function latestCompletedCrawlerStepRun(slug) {
  const group = findCrawlerGroupWorkflow(slug);
  const workflowRef = crawlerWorkflowReference(group);
  if (!workflowRef) return null;

  const runToken = crawlerRunToken(CRAWLER_RUN_REPO);
  const run = latestCompletedRun(workflowRef, CRAWLER_RUN_REPO, runToken, {
    includeCrawlerShadowBranches: true,
  });
  if (!run) return null;

  const jobsOut = gh(
    ['api', `repos/${CRAWLER_RUN_REPO || '{owner}/{repo}'}/actions/runs/${run.databaseId}/jobs`],
    { allowFailure: true, token: runToken },
  );
  if (jobsOut === null) return null;
  let jobsData;
  try {
    jobsData = JSON.parse(jobsOut);
  } catch {
    return null;
  }
  const stepName = `Run ${slug}`;
  for (const job of jobsData.jobs || []) {
    const step = (job.steps || []).find((s) => s.name === stepName);
    if (step) {
      // Anche un job verde: il gruppo di quarantena chiude verde con i fallimenti
      // noti, e solo le annotation dicono quale membro lo era.
      const needsAnnotations = step.status === 'completed'
        && step.conclusion === 'success'
        && (job.conclusion === 'failure' || job.conclusion === 'success');
      const conclusion = decideCrawlerMemberConclusion({
        slug,
        stepStatus: step.status,
        stepConclusion: step.conclusion,
        jobConclusion: job.conclusion,
        annotationPages: needsAnnotations ? readCheckRunAnnotations(job.check_run_url, runToken) : undefined,
        quarantineGroup: group.quarantine === true,
      });
      return {
        databaseId: run.databaseId,
        status: step.status,
        conclusion: conclusion ?? 'unknown',
        createdAt: run.createdAt,
        repository: CRAWLER_RUN_REPO,
      };
    }
  }
  return null; // background step not found in this run's job (renamed/removed?)
}

/**
 * Applica i label dell'escalation cronica. Best-effort in senso stretto: se `gh`
 * fallisce (label inesistente nel repo, permessi) la decisione di NON chiudere resta
 * valida — il label è la visibilità, non il gate.
 */
function applyChronicLabels(issueNumber) {
  // Le label è introdotto dal nuovo percorso di defer e può non esistere nei
  // repository già esistenti. Crearlo qui mantiene l'escalation osservabile
  // senza trasformarla in un `needs-human` implicito.
  gh([
    'label', 'create', 'automation-deferred',
    '--color', 'FBCA04',
    '--description', 'Lavoro automatico differito da policy/capacità; rientra nello sweep',
    '--force',
    ...repoFlag(),
  ], { allowFailure: true });
  const out = gh([
    'issue', 'edit', String(issueNumber),
    ...CHRONIC_LABELS.flatMap((l) => ['--add-label', l]),
    ...SUPERSEDED_PRIORITY_LABELS.flatMap((l) => ['--remove-label', l]),
    ...repoFlag(),
  ], { allowFailure: true });
  if (out === null) {
    console.error(`  #${issueNumber} label cronici non applicati (best-effort) — la issue resta comunque aperta`);
    return false;
  }
  return true;
}

/**
 * Toglie i label cronici quando il guasto è rientrato. Best-effort come l'applicazione:
 * se `gh` fallisce, la decisione di chiudere (o di tenere aperta) non cambia.
 */
function clearChronicLabels(issueNumber, labels) {
  const out = gh([
    'issue', 'edit', String(issueNumber),
    ...labels.flatMap((l) => ['--remove-label', l]),
    ...repoFlag(),
  ], { allowFailure: true });
  if (out === null) {
    console.error(`  #${issueNumber} label cronici non rimossi (best-effort) — riprovo alla passata successiva`);
    return false;
  }
  return true;
}

// ── La decisione di chiusura, come funzione pura ──────────────────────────────────────
//
// Fino a qui la decisione «chiudo / trattengo / resto» viveva dentro `main()`, intrecciata
// alle chiamate `gh`: chi voleva lo stesso verdetto (lo sweep dei needs-human) doveva
// ricomporlo, e lo ricomponeva in prosa senza scartare le run `skipped`. Due oracoli che
// divergono. Adesso l'oracolo è uno, è esportato, e `main()` fa solo letture e scritture.

/** I verdetti che `decideFailureIssueClose` può restituire nel percorso attivo. */
export const CLOSE_ACTIONS = Object.freeze([
  'close',
  'keep',
  'close-not-planned',
]);

/**
 * La run che decide: quella passata esplicitamente (il percorso crawler, che non ha
 * storico), altrimenti la prima dello storico che NON è `skipped` né di solo verdetto. Una
 * run `skipped` non ha eseguito niente: non è né recupero né ricorrenza. Una run di solo
 * verdetto (`verdictOnly`, vedi `markVerdictOnlyRuns`) è il segnale voluto di un monitor
 * registrato: non è un'osservazione del guasto.
 *
 * @param {{ run?: object|null, history?: Array|null }} [input]
 */
export function decidingRun({ run, history } = {}) {
  if (run) return run;
  return dropVerdictOnlyRuns(dropSkippedRuns(history))[0] ?? null;
}

/**
 * In quale ramo cade una issue, guardando solo la run che decide. Serve a `main()` per
 * sapere SE leggere i commenti (solo `recovered`: una chiamata API per issue in chiusura,
 * zero per tutte le altre) senza riscrivere il confronto che la decisione fa comunque.
 *
 * `recovered` = verde E creata dopo (o insieme a) l'apertura della issue. La run che ha
 * aperto la issue è partita PRIMA del suo `createdAt` (il reporter gira dopo il
 * fallimento), quindi un verde creato da lì in poi è per forza una run successiva.
 *
 * @param {{ issue?: { createdAt?: string }, run?: object|null }} [input]
 * @returns {'run-not-resolvable' | 'recovered' | 'green-predates-issue' | 'still-red'}
 */
export function classifyDecidingRun({ issue, run } = {}) {
  if (!run) return 'run-not-resolvable';
  if (run.conclusion !== 'success') return 'still-red';
  return Date.parse(run.createdAt) >= Date.parse(issue?.createdAt)
    ? 'recovered'
    : 'green-predates-issue';
}

/**
 * LA decisione del closer per una issue di fallimento. Pura: nessuna chiamata `gh`,
 * nessuna scrittura. Una sola run verde, successiva all'apertura della issue, è la
 * condizione sufficiente per le issue generiche; L7 aggiunge il gate canonico misurato.
 * I controlli cronico, ricorrenza e structural
 * restano calcolati come osservazioni nel verdetto: servono a rendere visibile il
 * motivo del guasto e a togliere i label cronici rientrati, ma non possono trasformare
 * un recupero verificato in una issue immortale.
 *
 * `comments` va passato solo quando `classifyDecidingRun` dà `recovered`; negli altri
 * rami non viene letto. `null` nel ramo `recovered` significa «commenti illeggibili»:
 * viene conservato nelle osservazioni, ma non blocca la chiusura dopo il verde valido.
 *
 * Oltre ai campi del verdetto restituisce le decisioni dei singoli gate, che servono a
 * `main()` per i commenti e i log: `chronic`, `deescalation`, `recurrence`, `structural`.
 *
 * @param {{
 *   issue?: { createdAt?: string, labels?: string[] },
 *   run?: object|null,
 *   history?: Array|null,
 *   l7RecoveryProof?: object|null,
 *   comments?: Array|null,
 *   labels?: string[]|null,
 *   now?: number,
 *   options?: { recurrence?: object, chronic?: object, holdMaxDays?: number },
 * }} [input]
 * @returns {{ action: string, reason: string, runId: number|null, run: object|null,
 *             chronic?: object, deescalation?: object, recurrence?: object,
 *             structural?: object }}
 */
export function decideFailureIssueClose({ issue, run, history, l7RecoveryProof, comments, labels, now, options } = {}) {
  const usableHistory = Array.isArray(history) ? dropVerdictOnlyRuns(dropSkippedRuns(history)) : null;
  const deciding = decidingRun({ run, history: usableHistory });
  const branch = classifyDecidingRun({ issue, run: deciding });
  const runId = deciding?.databaseId ?? null;
  if (branch !== 'recovered') {
    // Regola LC-03: tolte le run di solo verdetto, un monitor registrato che è rosso
    // soltanto per il proprio verdetto non avrebbe mai più un verde successivo alla issue
    // («predates issue — keep open» per sempre). Quando `decideVerdictOnlyThread` prova che
    // nessun guasto è ancora in corso, il thread `CI Failure:` si chiude `not planned`.
    // Non è una deroga agli hold: quelli proteggono un GUASTO che ritorna, e si
    // applicano solo dopo un verde vero (ramo `recovered`, che resta prioritario).
    // Il guard è sullo STORICO, non su `run`: `main()` passa sempre la run che decide
    // (`decidingRun` sullo storico), e solo il percorso crawler-step arriva senza storico.
    const verdictThread = Array.isArray(history) ? decideVerdictOnlyThread({ issue, history }) : null;
    if (verdictThread?.close) {
      return {
        action: 'close-not-planned',
        reason: 'verdict-only-thread',
        runId: verdictThread.run.databaseId ?? null,
        run: verdictThread.run,
        verdictThread,
      };
    }
    return { action: 'keep', reason: branch, runId, run: deciding };
  }

  const l7Recovery = validateL7RecoveryProof({ issue, run: deciding, proof: l7RecoveryProof });
  if (!l7Recovery.ok) {
    return {
      action: 'keep',
      reason: l7Recovery.reason,
      runId,
      run: deciding,
      l7Recovery,
    };
  }

  // Il verde è sufficiente. Calcoliamo comunque tutte le osservazioni nello stesso
  // passaggio, così la chiusura non perde il contesto diagnostico e l'eventuale
  // de-escalation dei label rimane idempotente.
  const chronic = decideChronicEscalation(comments, { ...options?.chronic, now });
  const deescalation = decideChronicDeescalation({
    comments,
    labels: labels ?? issue?.labels,
    decision: chronic,
  });
  const recurrence = decideRecurrenceHold(usableHistory, { ...options?.recurrence, now });
  const structural = decideStructuralHold(comments, {
    issueCreatedAt: issue?.createdAt,
    maxDays: options?.holdMaxDays,
    now,
  });

  return {
    action: 'close',
    reason: `recovered by one successful run (${runId} @ ${deciding.createdAt}); chronic=${chronic.reason}; recurrence=${recurrence.reason}; structural=${structural.reason}`,
    runId,
    run: deciding,
    chronic,
    deescalation,
    recurrence,
    structural,
  };
}

/**
 * La riga che `--verdicts-out` scrive per una issue esaminata.
 *
 * Contratto per chi legge il file: il campo da confrontare è `action`. `reason` è un
 * codice stabile solo per `keep` (`run-not-resolvable`, `green-predates-issue`,
 * `still-red`) e per `close-not-planned` (`verdict-only-thread`, `retired-workflow`); per gli hold e per
 * `close` è testo per umani, con numeri che cambiano.
 */
export function verdictRecord(issue, verdict, repo = REPO) {
  return {
    number: issue.number,
    title: issue.title,
    action: verdict.action,
    reason: verdict.reason,
    runId: verdict.runId ?? null,
    runRepo: verdict.run ? (verdict.run.repository || repo || null) : null,
  };
}

/**
 * Il valore di `--verdicts-out <file>` (o `--verdicts-out=<file>`), `null` se l'opzione
 * non c'è. Lancia se c'è ma senza percorso: un file di verdetti che il chiamante aspetta
 * e che non viene scritto è peggio di un errore subito.
 */
export function verdictsOutPath(argv = process.argv.slice(2)) {
  const flag = '--verdicts-out';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = arg === flag
      ? argv[i + 1]
      : (arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1) : undefined);
    if (value === undefined && arg !== flag) continue;
    if (!value || value.startsWith('--')) throw new Error(`${flag} richiede un percorso di file`);
    return value;
  }
  return null;
}

/**
 * Vero solo se `gh issue view` prova che la issue è CLOSED; output illeggibile non è una
 * chiusura. Copia locale di `issueViewIsClosed` (privata in `github-issue-creator.mjs`,
 * gemello `identical` che questa modifica non tocca).
 */
function issueStateIsClosed(number) {
  const out = gh(['issue', 'view', String(number), '--json', 'state', ...repoFlag()], { allowFailure: true });
  if (typeof out !== 'string' || !out) return false;
  try {
    return String(JSON.parse(out)?.state || '').toUpperCase() === 'CLOSED';
  } catch {
    return false;
  }
}

/**
 * Chiude una issue `not planned` col commento dato. Rende `true` se la issue conta come
 * chiusa in questa passata (in dry-run: se verrebbe chiusa).
 */
function closeNotPlanned(number, { what, note }) {
  if (DRY_RUN) {
    console.log(`  #${number} WOULD CLOSE (not planned) — ${what}`);
    return true;
  }
  if (isFailureReportingDisabled()) {
    // Lo stesso interruttore che ferma `resolveGithubIssueByNumber` sugli altri rami.
    console.log(`  #${number} ENABLE_FAILURE_REPORT=false — skip close (not planned): ${what}`);
    return false;
  }
  const out = gh([
    'issue', 'close', String(number), '--reason', 'not planned', '--comment', note, ...repoFlag(),
  ], { allowFailure: true });
  // Post-condizione, come `resolveGithubIssueByNumber`: un `gh` che esce 0 senza chiudere
  // non conta come chiusura.
  if (out === null || !issueStateIsClosed(number)) {
    console.error(`  #${number} close (not planned) ${out === null ? 'rejected' : 'not confirmed'} — keep open, retry next pass`);
    return false;
  }
  console.log(`  #${number} CLOSED (not planned) — ${what}`);
  return true;
}

function notifyHistoryUnavailable(issue, kind, comments) {
  const scope = failureRunScope(issue, comments || []);
  const note = historyUnavailableNote({ workflow: issue.workflow, kind, branch: scope.branch });
  if (DRY_RUN) {
    console.log(`  #${issue.number} WOULD COMMENT (${kind}) — history non valutabile`);
    return;
  }
  if (alreadyHistoryUnavailable(comments, kind)) {
    console.log(`  #${issue.number} history note already present (${kind})`);
    return;
  }
  if (comments === null) {
    console.error(`  #${issue.number} history note not posted (${kind}) — issue comments unreadable`);
    return;
  }
  if (commentOnGithubIssue(issue.number, note)) {
    console.log(`  #${issue.number} history note posted (${kind})`);
  } else {
    console.error(`  #${issue.number} history note rejected (${kind})`);
  }
}

function appendHistorySummary(counts, details) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const lines = [
    '',
    '## close-recovered: storia non valutabile',
    '',
    `- Workflow inesistente (rinominato/cancellato): **${counts.workflowMissing}**`,
    `- Workflow esistente senza run qualificanti nella finestra: **${counts.noRunWindow}**`,
    `- Storia illeggibile (\`gh\`/JSON): **${counts.historyUnreadable}**`,
    `- Prova branch/PR insufficiente: **${counts.branchProofInsufficient}**`,
    `- Branch senza run dopo il guasto e non più esistente: **${counts.branchNoRunAfterFailure}**`,
  ];
  for (const [label, items] of Object.entries(details)) {
    lines.push('', `### ${label}`);
    if (items.length === 0) lines.push('- Nessuno');
    else items.forEach((item) => lines.push(`- ${item}`));
  }
  try {
    fs.appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
  } catch (err) {
    console.error(`[close-recovered] GITHUB_STEP_SUMMARY non scrivibile: ${err?.message ?? err}`);
  }
}

function main() {
  const verdictsOut = verdictsOutPath();
  // Un file rimasto da una passata precedente non deve poter passare per il verdetto di
  // questa: se la passata muore a metà, il chiamante non trova niente.
  if (verdictsOut) fs.rmSync(verdictsOut, { force: true });
  const verdicts = [];

  const retiredRegistry = readRetiredWorkflows();
  const issues = listFailureIssues(retiredRegistry);
  // Una lettura sola, e solo se una issue aperta porta il titolo di un workflow ritirato.
  const repositoryWorkflows = issues.some((it) => retiredWorkflowEntryForTitle(it.title, retiredRegistry))
    ? readRepositoryWorkflows()
    : null;
  const maxDays = holdMaxDays();
  const rec = recurrenceOptions();
  console.log(`[close-recovered] ${issues.length} open Workflow/Crawler/CI Failure issue(s)${DRY_RUN ? ' (dry-run)' : ''}, one-success close; diagnostics: ${rec.maxRecurrences} fallimenti in ${rec.windowHours}h / ${rec.minGreenStreak} verdi consecutivi / valvola ${(rec.maxFailureRate * 100).toFixed(1)}%, structural TTL ${maxDays}d`);
  let closed = 0;
  let kept = 0;
  let skipped = 0;
  let deescalated = 0;
  const historyCounts = {
    workflowMissing: 0,
    noRunWindow: 0,
    historyUnreadable: 0,
    branchProofInsufficient: 0,
    branchNoRunAfterFailure: 0,
  };
  const historyDetails = {
    'Workflow inesistente': [],
    'Workflow esistente senza run nella finestra': [],
    'Storia illeggibile': [],
    'Prova branch/PR insufficiente': [],
    'Branch senza run dopo il guasto e non più esistente': [],
  };

  for (const it of issues) {
    const retired = decideRetiredWorkflowClose({ issue: it, registry: retiredRegistry, workflows: repositoryWorkflows });
    if (retired?.action === 'close-not-planned') {
      verdicts.push(verdictRecord(it, retired));
      const what = `retired workflow ${retired.entry.path}`;
      if (closeNotPlanned(it.number, { what, note: retiredWorkflowNote(retired.entry) })) closed++;
      else kept++;
      continue;
    }
    if (retired) {
      // Un titolo `Workflow|CI Failure:` prosegue nel percorso ordinario, dove un verde
      // vero lo chiude ancora.
      console.warn(`::warning::[close-recovered] #${it.number} ${retired.entry.path} è nel registro dei ritirati ma non si chiude: ${retired.reason}`);
      if (it.retiredOnly) {
        verdicts.push(verdictRecord(it, retired));
        kept++;
        continue;
      }
    }

    if (corpusEvidenceUnavailableForIssue(it)) {
      // Il corpus e' sospeso e i crawler girano su Cloud Run: la prova di recupero viene dai dati del SITO.
      const target = crawlerSiteEvidenceTarget(it);
      const data = target ? readSiteEvidenceData() : { ledger: null, health: null };
      const comments = target ? fetchIssueComments(it.number) : null;
      const sv = siteRecoveryVerdict({
        issue: it, target, ledger: data.ledger, health: data.health, sinceMs: lastFailureAtMs(it, comments),
      });
      if (sv.action === 'close') {
        if (DRY_RUN) {
          console.log(`  #${it.number} WOULD CLOSE — recovered on site data (${sv.reason}): ${sv.evidence}`);
        } else if (isFailureReportingDisabled()) {
          console.log(`  #${it.number} ENABLE_FAILURE_REPORT=false — skip close (site evidence)`);
          kept++;
          continue;
        } else {
          const result = resolveGithubIssueByNumber(it.number, {
            expectedTitle: it.title,
            workflow: it.workflow,
            runUrl: 'https://console.cloud.google.com/run/jobs/details/europe-west6/crawler-wave/executions?project=frontaliere-ticino',
            preface: `✅ Recupero provato sui dati del sito (i crawler girano su Cloud Run, non su Actions): ${sv.evidence}.`,
          });
          if (result === null || result.persisted !== true) {
            console.log(`  #${it.number} NOT CLOSED (site evidence ${sv.reason}) — keep open, retry next pass`);
            kept++;
            continue;
          }
          console.log(`  #${it.number} CLOSED — recovered on site data (${sv.reason})`);
        }
        verdicts.push({ number: it.number, title: it.title, action: 'close', reason: 'site-evidence', detail: `${sv.reason}: ${sv.evidence}`, runId: null, runRepo: null });
        closed++;
        continue;
      }
      console.log(`  #${it.number} "${it.workflow}" — corpus paused, site evidence: ${sv.reason} — keep open`);
      verdicts.push({
        number: it.number,
        title: it.title,
        action: 'keep',
        reason: 'corpus-account-paused',
        // Il consumatore (needs-human-sweep) lascia intatta una `keep` con questo motivo: il dettaglio della prova resta a parte.
        detail: target ? `site-evidence:${sv.reason}` : null,
        runId: null,
        runRepo: null,
      });
      kept++;
      continue;
    }

    const crawlerStepMatch = CRAWLER_STEP_RE.exec(it.workflow);
    const isCrawlerStepIdentifier = it.title.startsWith('Crawler Failure:') && crawlerStepMatch;

    // Storico run completo per la famiglia `Workflow|CI Failure:`. Per i crawler resta
    // la sola run di testa: ricostruire lo storico di UNO step di background costa una
    // chiamata alla Jobs API per ogni run storica, e il gate lì è per costruzione un
    // no-op (vedi decideRecurrenceHold). La storia ordinaria distingue gli esiti della
    // lettura prima di entrare nel verdetto, così nessun errore API diventa «rinominato».
    const historySource = isCrawlerStepIdentifier ? null : failureRunHistorySource(it.workflow);
    let rawHistory = null;
    let history = null;
    let run = null;
    let comments = null;
    let commentsRead = false;
    let branchEvidence = null;
    let branchProofInsufficient = false;
    let historyIssueKind = null;

    if (isCrawlerStepIdentifier) {
      run = latestCompletedCrawlerStepRun(crawlerStepMatch[1]);
    } else if (historySource?.includeCrawlerShadowBranches) {
      // Crawler branch deliberately unchanged: one all-branch listing, exact allowlist,
      // and the existing cancellation/Jobs evidence path.
      rawHistory = recentCompletedRuns(
        historySource.workflowRef,
        historySource.repo,
        crawlerRunToken(historySource.repo),
        { includeCrawlerShadowBranches: historySource.includeCrawlerShadowBranches },
      )?.map((r) => ({ ...r, repository: historySource.repo })) ?? null;
    } else if (historySource) {
      const mainHistory = recentRunHistory(
        historySource.workflowRef,
        historySource.repo,
        crawlerRunToken(historySource.repo),
        { historyScope: 'main' },
      );
      if (mainHistory.kind === 'ok') {
        rawHistory = mainHistory.runs.map((r) => ({ ...r, repository: historySource.repo }));
      } else if (mainHistory.kind === 'no-run-window') {
        // The second read is server-filtered to the latest failure scope. Its key includes
        // branch/event/window, so twin issues on the same scope still share the four reads.
        comments = fetchIssueComments(it.number);
        commentsRead = true;
        const scope = failureRunScope(it, comments);
        if (!canUseBranchRecovery(scope)) {
          // A main-only failure must not be closed by an unrelated branch green. The
          // workflow exists, but its qualifying population is empty in this window.
          historyIssueKind = 'no-run-window';
        } else {
          const failureCreated = failureRunCreatedAt(
            it,
            historySource.repo,
            crawlerRunToken(historySource.repo),
          );
          const branchOptions = branchRecoveryHistoryOptions(it, scope, {
            failureCreatedAt: failureCreated,
            nowMs: Date.now(),
          });
          const branchHistory = recentRunHistory(
            historySource.workflowRef,
            historySource.repo,
            crawlerRunToken(historySource.repo),
            branchOptions,
          );
          if (branchHistory.kind === 'ok') {
            branchEvidence = assessProvenBranchRecovery(it.workflow, branchHistory.runs, (databaseId) => readRunJobs(
              databaseId,
              historySource.repo,
              crawlerRunToken(historySource.repo),
            ), {
              issue: it,
              scope,
              failureCreatedAt: branchOptions.historyStartAt,
              now: Date.now(),
              windowHours: rec.windowHours,
              minGreenStreak: DEFAULT_BRANCH_RECOVERY_GREEN_STREAK,
            });
            branchEvidence.windowHours = rec.windowHours;
            if (branchEvidence.recovered) {
              rawHistory = branchEvidence.history.map((r) => ({ ...r, repository: historySource.repo }));
              branchEvidence.history = rawHistory;
              branchEvidence.run = branchEvidence.run
                ? { ...branchEvidence.run, repository: historySource.repo }
                : null;
              run = branchEvidence.run;
            } else {
              const branchExists = scope.branch && branchEvidence.postFailureRuns === 0
                ? readBranchExistence(
                  scope.branch,
                  historySource.repo,
                  crawlerRunToken(historySource.repo),
                )
                : true;
              if (scope.branch && branchEvidence.postFailureRuns === 0 && branchExists === false) {
                historyIssueKind = 'branch-no-run-after-failure';
              } else if (scope.branch && branchEvidence.postFailureRuns === 0 && branchExists === null) {
                historyIssueKind = 'history-unreadable';
              } else {
                branchProofInsufficient = true;
                historyCounts.branchProofInsufficient++;
                historyDetails['Prova branch/PR insufficiente'].push(`#${it.number} "${it.workflow}" — ${branchEvidence.reason}`);
              }
            }
          } else if (branchHistory.kind === 'no-run-window') {
            if (scope.branch) {
              const branchExists = readBranchExistence(
                scope.branch,
                historySource.repo,
                crawlerRunToken(historySource.repo),
              );
              if (branchExists === false) {
                historyIssueKind = 'branch-no-run-after-failure';
              } else if (branchExists === null) {
                historyIssueKind = 'history-unreadable';
              } else {
                branchEvidence = assessBranchRecovery([], {
                  issue: it,
                  scope,
                  failureCreatedAt: branchOptions.historyStartAt,
                  now: Date.now(),
                  windowHours: rec.windowHours,
                  minGreenStreak: DEFAULT_BRANCH_RECOVERY_GREEN_STREAK,
                });
                branchEvidence.windowHours = rec.windowHours;
                branchProofInsufficient = true;
                historyCounts.branchProofInsufficient++;
                historyDetails['Prova branch/PR insufficiente'].push(`#${it.number} "${it.workflow}" — branch esistente, ${branchEvidence.reason}`);
              }
            } else {
              historyIssueKind = 'no-run-window';
            }
          } else {
            // The main query succeeded, so a second "workflow missing" is an
            // inconsistent read, not evidence of a rename.
            historyIssueKind = 'history-unreadable';
          }
        }
      } else {
        historyIssueKind = mainHistory.kind;
      }
    }

    rawHistory = historySource
      ? dropUnprovenRecoveryRuns(
        it.workflow,
        rawHistory,
        (databaseId) => readRunJobs(
          databaseId,
          historySource.repo,
          crawlerRunToken(historySource.repo),
        ),
        { now: Date.now(), windowHours: rec.windowHours },
      )
      : rawHistory;

    // LC-03: per i soli workflow del registro, le rosse più recenti si leggono job per job
    // e quelle di solo verdetto escono dalla storia (vedi `markVerdictOnlyRuns`).
    const verdictEntry = historySource ? verdictStepEntryForWorkflowName(it.workflow) : null;
    history = verdictEntry
      ? markVerdictOnlyRuns(rawHistory, verdictEntry.workflowPath, (databaseId) => readRunJobs(
        databaseId, historySource.repo, crawlerRunToken(historySource.repo),
      ))
      : rawHistory;
    if (!run) run = decidingRun({ history });

    const decidingRunKind = classifyDecidingRun({ issue: it, run });
    if (!commentsRead && (historyIssueKind || decidingRunKind === 'recovered')) {
      comments = fetchIssueComments(it.number);
      commentsRead = true;
    }

    if (historyIssueKind) {
      if (historyIssueKind === 'workflow-missing') {
        historyCounts.workflowMissing++;
        historyDetails['Workflow inesistente'].push(`#${it.number} "${it.workflow}"`);
      } else if (historyIssueKind === 'no-run-window') {
        historyCounts.noRunWindow++;
        historyDetails['Workflow esistente senza run nella finestra'].push(`#${it.number} "${it.workflow}"`);
      } else if (historyIssueKind === 'branch-no-run-after-failure') {
        historyCounts.branchNoRunAfterFailure++;
        historyDetails['Branch senza run dopo il guasto e non più esistente'].push(`#${it.number} "${it.workflow}"`);
      } else {
        historyCounts.historyUnreadable++;
        historyDetails['Storia illeggibile'].push(`#${it.number} "${it.workflow}"`);
      }
      const logReason = historyIssueKind === 'workflow-missing'
        ? 'workflow missing (renamed/deleted)'
        : historyIssueKind === 'no-run-window'
          ? 'workflow exists but no completed run in window'
          : historyIssueKind === 'branch-no-run-after-failure'
            ? 'branch has no run after failure and no longer exists'
          : 'workflow history unreadable (gh error)';
      console.log(`  #${it.number} "${it.workflow}" — ${logReason} — keep open`);
      verdicts.push({
        number: it.number,
        title: it.title,
        action: 'keep',
        reason: historyIssueKind,
        runId: null,
        runRepo: null,
      });
      notifyHistoryUnavailable(it, historyIssueKind, comments);
      skipped++;
      continue;
    }

    if (branchProofInsufficient) {
      console.log(`  #${it.number} "${it.workflow}" — no qualifying branch recovery (${branchEvidence.reason}) — keep open`);
      const branchRunId = branchEvidence.run?.databaseId ?? null;
      verdicts.push({
        number: it.number,
        title: it.title,
        action: 'keep',
        reason: 'branch-proof-insufficient',
        runId: branchRunId,
        runRepo: branchRunId === null ? null : historySource?.repo || REPO || null,
      });
      kept++;
      continue;
    }

    // I commenti si leggono solo per una issue che sta per chiudersi: servono a
    // conservare il contesto cronico/strutturale nella decisione, non a imporre un
    // secondo verde.
    const l7RecoveryProof = isL7RecoveryIssue(it)
      && classifyDecidingRun({ issue: it, run }) === 'recovered'
      ? readL7RecoveryProof(run, run.repository || historySource?.repo || REPO)
      : null;
    const verdict = decideFailureIssueClose({
      issue: it,
      run,
      history,
      l7RecoveryProof,
      comments,
      labels: it.labels,
      options: { recurrence: rec, holdMaxDays: maxDays },
    });
    verdicts.push(verdictRecord(it, verdict));

    if (verdict.action === 'close-not-planned') {
      const headRun = verdict.run;
      const headRepo = headRun.repository || REPO;
      const headUrl = headRepo ? `https://github.com/${headRepo}/actions/runs/${headRun.databaseId}` : undefined;
      const entry = verdict.verdictThread.entry;
      const what = `verdict-only thread: run ${headRun.databaseId} is red only at '${entry.verdict}', signal owned by '${entry.owner}…'`;
      const note = verdictOnlyThreadNote({ workflow: it.workflow, entry, runUrl: headUrl });
      if (closeNotPlanned(it.number, { what, note })) closed++;
      else kept++;
      continue;
    }

    if (verdict.reason === 'run-not-resolvable') {
      const reason = isCrawlerStepIdentifier
        ? `crawler '${crawlerStepMatch[1]}' not found in any current crawler-group-*.yml, or its step/run not resolvable`
        : historySource?.includeCrawlerShadowBranches
          ? `no completed production run of ${historySource.workflowRef} in ${historySource.repo || 'this repo'}`
          : 'no deciding run after history classification';
      console.log(`  #${it.number} "${it.workflow}" — ${reason}, keep open`);
      skipped++;
      continue;
    }
    if (verdict.reason === 'green-predates-issue') {
      console.log(`  #${it.number} latest green run ${run.databaseId} predates issue — keep open`);
      kept++;
      continue;
    }
    if (verdict.action === 'keep') {
      if (String(verdict.reason).startsWith('l7-recovery-')) {
        console.log(`  #${it.number} L7 canonical recovery proof ${verdict.reason} — keep open`);
        kept++;
        continue;
      }
      console.log(`  #${it.number} still red (latest completed run ${run.databaseId}=${run.conclusion}) — keep open`);
      kept++;
      continue;
    }

    const runRepo = run.repository || REPO;
    const runUrl = runRepo ? `https://github.com/${runRepo}/actions/runs/${run.databaseId}` : undefined;

    // Un recupero validato chiude sempre dopo il primo verde. Se questa guardia vede
    // un'azione di hold significa che la funzione pura è regredita: tenere aperta è
    // fail-safe, ma il log rende il contratto violato immediatamente diagnosticabile.
    if (verdict.action !== 'close') {
      console.error(`  #${it.number} unsupported close action '${verdict.action}' — keep open`);
      kept++;
      continue;
    }

    // `automation-deferred` è un'esclusione dalle code del drainer, quindi lasciarlo
    // appeso renderebbe l'escalation irreversibile anche dopo la riapertura.
    const { deescalation, recurrence, structural: decision } = verdict;
    if (deescalation.clear) {
      if (DRY_RUN) {
        console.log(`  #${it.number} WOULD DE-ESCALATE — ${deescalation.reason}`);
      } else {
        clearChronicLabels(it.number, deescalation.labels);
        console.log(`  #${it.number} de-escalated — ${deescalation.reason}`);
      }
      deescalated++;
    }

    if (DRY_RUN) {
      console.log(`  #${it.number} WOULD CLOSE — recovered (run ${run.databaseId} success @ ${run.createdAt}); ${recurrence.reason}; ${decision.reason}`);
    } else {
      // LC-24c: si chiude il NUMERO giudicato, non il titolo. `resolveGithubIssue(it.title)`
      // ricercava per prefisso e chiudeva la più recente fra le aperte: con
      // `Workflow Failure: X` e `Workflow Failure: X Preview` entrambe aperte, il verde di X
      // chiudeva la issue di `X Preview`, ancora rossa. La issue si rilegge subito prima di
      // scrivere: chiusa o rinominata dopo la decisione → nessuna scrittura.
      // A TTL-released close must say why, or it looks exactly like the symptom-only
      // close #5454 was opened about.
      const prefaces = [];
      if (branchEvidence) {
        prefaces.push(branchRecoveryNote({
          workflow: it.workflow,
          evidence: branchEvidence,
          repo: runRepo,
        }));
      }
      if (decision.code && STRUCTURAL_OUTCOMES.includes(decision.code)) {
        if (decision.hold) {
          prefaces.push(structuralObservationNote({ code: decision.code, workflow: it.workflow, runUrl }));
        } else if (typeof decision.ageDays === 'number' && decision.ageDays > maxDays) {
          prefaces.push(ttlReleaseNote({ code: decision.code, maxDays, ageDays: decision.ageDays }));
        }
      }
      const preface = prefaces.length > 0 ? prefaces.join('\n\n') : undefined;
      const result = resolveGithubIssueByNumber(it.number, {
        expectedTitle: it.title, workflow: it.workflow, runUrl, preface,
      });
      if (result === null) {
        const why = isFailureReportingDisabled() ? 'ENABLE_FAILURE_REPORT=false' : 'invalid issue number or title';
        console.log(`  #${it.number} resolve skipped (${why}) — keep open`);
        kept++;
        continue;
      }
      if (result.persisted !== true) {
        console.log(`  #${it.number} NOT CLOSED (${result.skipped}) — decided on "${it.title}", changed before the write`);
        skipped++;
        continue;
      }
      console.log(`  #${it.number} CLOSED — recovered via run ${run.databaseId}; ${recurrence.reason}; ${decision.reason}`);
    }
    closed++;
  }

  console.log(`[close-recovered] history: workflow-missing=${historyCounts.workflowMissing} no-run-window=${historyCounts.noRunWindow} history-unreadable=${historyCounts.historyUnreadable} branch-proof-insufficient=${historyCounts.branchProofInsufficient} branch-no-run-after-failure=${historyCounts.branchNoRunAfterFailure}`);
  console.log(`[close-recovered] done: closed=${closed} de-escalated=${deescalated} kept=${kept} skipped=${skipped}`);
  appendHistorySummary(historyCounts, historyDetails);

  if (verdictsOut) {
    fs.mkdirSync(path.dirname(path.resolve(verdictsOut)), { recursive: true });
    fs.writeFileSync(verdictsOut, `${JSON.stringify(verdicts, null, 2)}\n`);
    console.log(`[close-recovered] verdetti scritti: ${verdicts.length} in ${verdictsOut}`);
  }
}

// CLI entry point (guarded so this module can be imported for unit tests without
// triggering real `gh` calls at import time).
const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  main();
}
