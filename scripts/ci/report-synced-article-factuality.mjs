#!/usr/bin/env node
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
/**
 * report-synced-article-factuality.mjs — surface deterministic factuality-gate
 * findings for the article bodies `sync-articles-sitemaps.yml` has just pulled
 * from the corpus repo, in the window before it commits them to `main`.
 *
 * ── Why this exists (issue #5595) ───────────────────────────────────────────
 *
 * The gate itself was never the problem. `scripts/lib/article-factuality-gates.mjs`
 * is deterministic, makes zero model calls, and catches this class of defect:
 * run against the article the issue reports
 * (`lastminute-com-perdita-obiettivi-trimestre`) it flags
 * `unknown-institution` on "Autorità di controllo del turismo svizzero (ACTS)",
 * an entity that does not exist. It was simply never connected to the path that
 * publishes articles.
 *
 * Since the 2026-08-02 cutover (#4974) bodies are generated in
 * nanakokyobashi-rgb/frontaliere-articles and land here through the sync
 * workflow. The writer stages the new bodies before opening the stable PR
 * `chore/sync-articles-sitemaps`; that is the only PR path explicitly paired
 * with this report-only audit. The ordinary committed-diff gate cannot be the
 * writer's backstop:
 *
 *   - the audit must run before the sync commit/PR is created, when the
 *     uncommitted working tree is the exact publication batch;
 *   - a `push: branches: [main]` run is not a reliable fallback because the
 *     sync uses the workflow's own GITHUB_TOKEN and GitHub does not trigger
 *     workflows on such pushes;
 *   - and on a push `github.base_ref` is empty, so
 *     `--changed origin/${{ github.base_ref || 'main' }}` would diff
 *     `origin/main` against itself → empty scope → green having checked
 *     nothing.
 *
 * The only authoritative diff at that point is the sync job's own uncommitted
 * working tree. That is what this reads, via
 * `audit-article-factuality.mjs --changed-worktree`; `tests.yml` keeps its
 * blocking gate for every other PR and excludes only the exact same-repository
 * stable sync branch.
 *
 * ── Why it reports instead of blocking ──────────────────────────────────────
 *
 * A non-zero exit here would stop the commit, i.e. hold back the WHOLE synced
 * batch — correct articles included — and with it the sitemaps, the ten RSS
 * feeds and the news ticker that ride the same commit. Measured over the
 * corpus on 2026-08-11: 3.173 flagged body-locales out of 15.640 (20,3%), of
 * which only 206 blocking. The dominant classes are `translation-number-dropped`
 * (3.359 occurrences) and `incomplete-ending` (1.517) — real defects, but
 * translation-fidelity ones that predate any given sync. Blocking on them would
 * stop publishing several times a day; blocking on `critical` only would still
 * miss the case #5595 actually reports, which scores `major`.
 *
 * So: report, always; escalate, selectively; never block. Turning this into a
 * hard gate is an owner decision, not this script's.
 *
 * ── What gets escalated, and why that rule ──────────────────────────────────
 *
 * Two channels, because two different readers need different things:
 *
 *   1. `$GITHUB_STEP_SUMMARY`, EVERY run, every severity. Free, no backlog
 *      cost, and it is what makes a currently invisible event visible at the
 *      moment it happens.
 *   2. One deduplicated GitHub issue, only for the findings the rule below
 *      selects.
 *
 * The rule is `critical` (any locale) OR any finding on the ITALIAN body:
 *
 *   - the Italian body is the GENERATED original, so it is the only place where
 *     "the generator invented something" is decidable at all; the other three
 *     locales are translations of it;
 *   - measured per locale: it 164/3.912 flagged (4,2%), en 956 (24%), de 975
 *     (25%), fr 1.078 (28%). Escalating every finding would mean roughly 13
 *     comments a day at the current ~22 articles/day, essentially all of them
 *     translation-number drift. The rule selects ~330 of the 3.173 (~10%), i.e.
 *     one or two sync runs a day — a cadence a human can actually read;
 *   - it is a rule over SEVERITY and LOCALE, not a curated list of codes, so a
 *     gate class added later escalates by default instead of being silently
 *     out of scope. That failure mode — a list that goes stale and quietly
 *     narrows coverage — is the same one this whole script exists to undo.
 *
 * `FACTUALITY_ISSUE_SCOPE` overrides it (`it-or-critical` default, `critical`,
 * `all`) so the owner can widen or narrow without a code change.
 *
 * ── One comment per signature, not per sync (#5661) ─────────────────────────
 *
 * The sync no longer commits to `main`: it publishes through the stable branch
 * `chore/sync-articles-sitemaps` and its PR. Until that PR merges, every sync
 * re-reads the SAME articles as "new" (they are still absent from `main`), and
 * the issue got the same list again at every run — measured on 2026-10-03:
 * `guasto-treno-s50-busto-arsizio-2026 [de]`, committed once on `main` (PR
 * 10987, open 18 hours), appears in 19 recurrence comments in those 18 hours.
 * So the issue remembers what it has already been told: a hidden marker line
 * in its body (`<!-- factuality-seen: … -->`) carries a short hash of each
 * reported `id|locale|codes`, and only signatures not in it are commented.
 * A finding that gains a new code is a new signature and IS reported. If the
 * marker cannot be read, everything is reported as before (fail-open: one
 * comment too many beats a finding lost in silence). The step summary is
 * never filtered.
 *
 * Usage:
 *   node scripts/ci/report-synced-article-factuality.mjs
 * (after `pull-articles-corpus.mjs`, before the sync commit)
 */

import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from '../lib/gh-exec-buffer.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { createGithubIssue, searchSafePrefix } from '../lib/github-issue-creator.mjs';
import { newArticleIdsWorktree } from '../lib/blog-body-io.mjs';
import { CORPUS_FULL_NAME } from '../lib/corpus-identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AUDIT = path.join(ROOT, 'scripts', 'audit-article-factuality.mjs');

/** Stable across runs: dedup in github-issue-creator.mjs keys on the title. */
export const ISSUE_TITLE =
  'Content grounding: articoli sincronizzati con claim non verificati';

/**
 * Hard ceiling on what goes into the issue body. GitHub rejects a body over
 * 65.536 characters, and `gh issue create` failing is caught by main()'s
 * handler — so an unusually large sync would file NOTHING and exit 0, which is
 * precisely the silent-no-op shape being repaired. Truncating is the behaviour
 * that degrades instead of vanishing.
 */
const MAX_ARTICLES_IN_BODY = 25;
const MAX_ISSUES_PER_ARTICLE = 8;
const MAX_BODY_CHARS = 60000;

const SCOPES = new Set(['it-or-critical', 'critical', 'all']);

/** @returns {'it-or-critical'|'critical'|'all'} */
export function issueScope(env = process.env) {
  const raw = (env.FACTUALITY_ISSUE_SCOPE || '').trim();
  return SCOPES.has(raw) ? raw : 'it-or-critical';
}

/**
 * Does this finding deserve a backlog entry? See the module header for the
 * measurement behind the default.
 *
 * @param {{ locale: string, criticalCount: number }} finding
 * @param {string} scope
 */
export function isEscalatable(finding, scope = 'it-or-critical', newIds = null) {
  // Filtro FLUSSO/STOCK, prima di ogni altra cosa (#5661, riapertura 2026-09-05).
  //
  // Una issue di ricorrenza dice «questa condizione si e' RIpresentata». Puo'
  // dirlo solo di un articolo appena ammesso: su uno gia' pubblicato il rilievo
  // non e' ricomparso, non se n'e' mai andato. Senza questa riga bastava che
  // una PR di riparazione toccasse un articolo vecchio — corpus #915 sul
  // geografico di Tovo di Sant'Agata, alle 17:41Z — perche' il suo
  // `translation-false-friend` del 2026-08-11 venisse riscalato come nuovo e
  // riaprisse #5661 trentaquattro minuti dopo che era stata chiusa.
  //
  // `null`/`'unavailable'` = distinzione non calcolabile: non si filtra, si
  // escala come prima. Meglio una issue di troppo che una condizione vera che
  // sparisce in silenzio (stessa scelta di `diffUnavailable` in main()).
  if (newIds && newIds !== 'unavailable' && !newIds.has(finding.id)) return false;
  if (scope === 'all') return true;
  if (finding.criticalCount > 0) return true;
  if (scope === 'critical') return false;
  return finding.locale === 'it';
}

/**
 * Runs the audit scoped to the uncommitted working tree.
 *
 * `cwd: ROOT` is load-bearing, not tidiness: the audit resolves its scope with
 * `git diff` in the inherited cwd, and from anywhere else git would fail, the
 * audit would report an unavailable scope and check nothing — green, silent,
 * and wrong. Same reason the audit path is resolved from `import.meta.url`
 * rather than assumed relative.
 *
 * @returns {{ scanned: number, flagged: number, diffUnavailable: boolean, findings: object[] }}
 */
export function runAudit() {
  const out = execFileSync(process.execPath, [AUDIT, '--json', '--changed-worktree'], {
    cwd: ROOT,
    encoding: 'utf-8',
    // The corpus is ~15k files: a full refresh can print a report far past
    // execFileSync's 1 MB default, and ENOBUFS would throw away the report for
    // the largest change there is.
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(out);
}

/** One markdown line per finding, evidence trimmed. */
function renderFinding(f) {
  const shown = f.issues.slice(0, MAX_ISSUES_PER_ARTICLE);
  const lines = [
    `### [${f.locale}] \`${f.id}\` — ${f.criticalCount} bloccanti / ${f.issueCount} totali`,
    ...shown.map(
      (i) =>
        `- **${i.code}** (${i.severity}): ${i.message}`
        + (i.evidence ? `\n  \`${String(i.evidence).slice(0, 160).replace(/`/g, "'")}\`` : ''),
    ),
  ];
  if (f.issues.length > shown.length) {
    lines.push(`- … altri ${f.issues.length - shown.length} problemi su questo body.`);
  }
  lines.push('');
  return lines;
}

/**
 * Markdown for the issue. Kept separate from the filing so a test can assert
 * the shape without touching GitHub.
 *
 * @param {{ scanned: number, flagged: number, findings: object[] }} report
 * @param {object[]} escalated findings selected by isEscalatable()
 */
export function buildReportIssue(report, escalated, runUrl) {
  const shown = escalated.slice(0, MAX_ARTICLES_IN_BODY);
  const criticalCount = escalated.filter((f) => f.criticalCount > 0).length;

  const head = [
    '## Articoli appena sincronizzati con claim potenzialmente non supportati',
    '',
    `Il gate deterministico \`scripts/lib/article-factuality-gates.mjs\` ha segnalato `
    + `**${escalated.length}** body-locale (di cui **${criticalCount}** con problemi bloccanti) `
    + `sui ${report.scanned} appena tirati dal corpus `
    + `(${CORPUS_FULL_NAME}) da `
    + '`.github/workflows/sync-articles-sitemaps.yml`.',
    '',
    '**Nessuna pubblicazione è stata bloccata**: la sincronizzazione ha committato normalmente. '
    + 'Il perché è in `scripts/ci/report-synced-article-factuality.mjs`. '
    + 'Serve una verifica claim-by-claim contro la fonte citata nell\'articolo.',
    '',
    runUrl ? `Run: ${runUrl}` : '',
    '',
  ].filter((l) => l !== null);

  const body = shown.flatMap(renderFinding);

  const tail = [];
  if (escalated.length > shown.length) {
    tail.push(
      `… altri ${escalated.length - shown.length} body-locale segnalati in questo sync, `
      + 'non elencati qui. Riproducili con `node scripts/audit-article-factuality.mjs --limit 0`.',
      '',
    );
  }
  tail.push(
    '## Suggested action',
    '',
    '- Le correzioni al TESTO si fanno nel repo del corpus '
    + `(\`${CORPUS_FULL_NAME}\`, \`content/blog-body[-ch]/<locale>/<id>.ts\`): `
    + 'una modifica fatta qui verrebbe sovrascritta dal prossimo sync.',
    '- Se il claim non è supportato dalla fonte, correggi o rimuovi il passaggio.',
    '- Se è un falso positivo (ente reale non ancora in allowlist), aggiungilo alla allowlist '
    + 'in `scripts/lib/article-factuality-gates.mjs` **su questo repo** — il file scende al '
    + 'corpus dal mirror, non risale.',
    '- Non abbassare le soglie e non cancellare il passaggio per far tacere il gate.',
  );

  let description = [...head, ...body, ...tail].join('\n');
  // `listed` = the findings whose whole block survives in the description:
  // past MAX_ARTICLES_IN_BODY, or cut by the MAX_BODY_CHARS truncation, a
  // finding is only a count, never named. main() records as «already
  // reported» only these, so the rest is listed by the next sync.
  const listed = [];
  let end = head.join('\n').length;
  for (const f of shown) {
    end += 1 + renderFinding(f).join('\n').length;
    if (end > MAX_BODY_CHARS) break;
    listed.push(f);
  }
  if (description.length > MAX_BODY_CHARS) {
    description = `${description.slice(0, MAX_BODY_CHARS)}\n\n… corpo troncato a ${MAX_BODY_CHARS} caratteri.`;
  }
  return { title: ISSUE_TITLE, description, listed };
}

/** Job-summary markdown — written on every run, findings or not. */
export function buildStepSummary(report, escalated) {
  if (report.diffUnavailable) {
    return [
      '### ⚠️ Factuality: scope non calcolabile',
      '',
      'Il diff del working tree non è stato leggibile, quindi **nessun articolo è stato '
      + 'verificato** in questo sync. Non è un via libera.',
      '',
    ].join('\n');
  }
  if (!report.scanned) {
    return '### Factuality: nessun body articolo modificato in questo sync.\n';
  }
  const lines = [
    `### Factuality dei body sincronizzati — ${report.scanned} analizzati, `
    + `${report.flagged} segnalati, ${escalated.length} escalati`,
    '',
    '| body-locale | bloccanti | totali | codici |',
    '| --- | --- | --- | --- |',
  ];
  for (const f of report.findings.slice(0, MAX_ARTICLES_IN_BODY)) {
    const codes = [...new Set(f.issues.map((i) => i.code))].join(', ');
    lines.push(`| \`${f.id}\` [${f.locale}] | ${f.criticalCount} | ${f.issueCount} | ${codes} |`);
  }
  if (report.findings.length > MAX_ARTICLES_IN_BODY) {
    lines.push(`| … altri ${report.findings.length - MAX_ARTICLES_IN_BODY} | | | |`);
  }
  lines.push('', 'Report only — nessuna pubblicazione bloccata.', '');
  return lines.join('\n');
}

function writeStepSummary(text) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (!target) {
    console.log(text);
    return;
  }
  try {
    appendFileSync(target, `${text}\n`);
  } catch (err) {
    console.error(`⚠️  step summary non scritto: ${err?.message || err}`);
  }
}

// ── Firme gia' segnalate (#5661) ─────────────────────────────────────────────

const SIGNATURE_RE = /^[0-9a-f]{12}$/;
const SEEN_MARKER_RE = /<!-- factuality-seen: ([^>]*?) -->/;
const SEEN_MARKER_RE_GLOBAL = /\n*<!-- factuality-seen: [^>]*? -->/g;
/** GitHub rejects an issue body over 65.536 characters. */
const GITHUB_BODY_LIMIT = 65536;
export const SEEN_SIGNATURES_CAP = 600;

/**
 * Stable identity of what a finding SAYS: article, locale and the set of
 * codes. The messages and evidence are left out on purpose — they quote the
 * body, and a reworded sentence with the same defect is not new information.
 * A code added (or removed) on the same body-locale IS: different signature.
 */
export function findingSignature(f) {
  const codes = [...new Set((f.issues || []).map((i) => i.code))].sort().join(',');
  return createHash('sha1').update(`${f.id}|${f.locale}|${codes}`).digest('hex').slice(0, 12);
}

/**
 * Signatures recorded in the issue body. Missing marker, empty body or a
 * marker that does not parse cleanly → empty Set: everything is reported
 * again rather than a corrupted memory silencing a real finding.
 */
export function parseSeenSignatures(body) {
  const m = SEEN_MARKER_RE.exec(String(body || ''));
  if (!m) return new Set();
  const tokens = m[1].split(',').map((t) => t.trim()).filter(Boolean);
  if (!tokens.length || tokens.some((t) => !SIGNATURE_RE.test(t))) return new Set();
  return new Set(tokens);
}

/** @returns {{ fresh: object[], repeated: object[] }} */
export function partitionFresh(escalated, seen) {
  const fresh = [];
  const repeated = [];
  for (const f of escalated) (seen.has(findingSignature(f)) ? repeated : fresh).push(f);
  return { fresh, repeated };
}

/**
 * The body with exactly one marker line holding `signatures` (oldest first),
 * keeping the most recent `cap` and — never exceeding GitHub's body limit —
 * dropping the oldest ones that would not fit rather than the body text.
 */
export function withSeenMarker(body, signatures, cap = SEEN_SIGNATURES_CAP) {
  const base = String(body || '').replace(SEEN_MARKER_RE_GLOBAL, '').replace(/\s+$/, '');
  let kept = [...new Set(signatures)].filter((s) => SIGNATURE_RE.test(s)).slice(-cap);
  const render = (sigs) => `${base}${base ? '\n\n' : ''}<!-- factuality-seen: ${sigs.join(',')} -->\n`;
  let out = render(kept);
  if (out.length > GITHUB_BODY_LIMIT) {
    const room = Math.max(0, Math.floor((GITHUB_BODY_LIMIT - render([]).length) / 13));
    kept = room > 0 ? kept.slice(-room) : [];
    out = render(kept);
  }
  return out;
}

function ghRepoArgs(env = process.env) {
  const repo = env.GH_REPO || env.GITHUB_REPOSITORY;
  return repo ? ['--repo', repo] : [];
}

function ghJson(args) {
  const out = execFileSync('gh', [...args, ...ghRepoArgs()], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(String(out || '').trim() || 'null');
}

/**
 * The canonical issue for ISSUE_TITLE (open first, then newest), in one `gh`
 * call. `{ ok: false }` when GitHub could not be read: the caller fails open.
 *
 * @returns {{ ok: boolean, issue: { number: number, body: string, state: string } | null, error?: string }}
 */
export function readCanonicalIssue() {
  try {
    const list = ghJson([
      'issue', 'list',
      '--state', 'all',
      '--search', `in:title "${searchSafePrefix(ISSUE_TITLE).replace(/"/g, '\\"')}"`,
      '--json', 'number,title,state,body',
      '--limit', '10',
    ]);
    if (!Array.isArray(list)) return { ok: false, issue: null, error: 'risposta non e\' un elenco' };
    const exact = list
      .filter((i) => i && i.title === ISSUE_TITLE)
      .sort((a, b) => (String(a.state).toUpperCase() === 'OPEN' ? 0 : 1)
        - (String(b.state).toUpperCase() === 'OPEN' ? 0 : 1)
        || Number(b.number) - Number(a.number));
    return { ok: true, issue: exact[0] || null };
  } catch (err) {
    return { ok: false, issue: null, error: err?.message || String(err) };
  }
}

function readIssueBody(number) {
  const issue = ghJson(['issue', 'view', String(number), '--json', 'number,body']);
  return String(issue?.body || '');
}

/**
 * Write the marker on `number`, merged with whatever marker the body holds NOW
 * (so a run whose earlier read failed adds to the memory instead of replacing
 * it). Non-fatal, like every write of this script.
 */
export function recordSeenSignatures(number, signatures) {
  let dir;
  try {
    const current = readIssueBody(number);
    const body = withSeenMarker(current, [...parseSeenSignatures(current), ...signatures]);
    dir = mkdtempSync(path.join(os.tmpdir(), 'factuality-seen-'));
    const file = path.join(dir, 'body.md');
    writeFileSync(file, body);
    execFileSync('gh', ['issue', 'edit', String(number), '--body-file', file, ...ghRepoArgs()], {
      encoding: 'utf8',
      maxBuffer: GH_EXEC_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    return true;
  } catch (err) {
    console.log(`::warning::factuality: firme segnalate non registrate su #${number}: ${err?.message || err}`);
    return false;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * @param {{
 *   runAudit?: typeof runAudit,
 *   newArticleIds?: () => Set<string> | 'unavailable' | null,
 *   createIssue?: typeof createGithubIssue,
 *   readCanonical?: typeof readCanonicalIssue,
 *   recordSeen?: typeof recordSeenSignatures,
 * }} [deps] seams for the tests; production uses the defaults.
 */
export async function main({
  runAudit: audit = runAudit,
  newArticleIds = newArticleIdsWorktree,
  createIssue = createGithubIssue,
  readCanonical = readCanonicalIssue,
  recordSeen = recordSeenSignatures,
} = {}) {
  const report = audit();
  const scope = issueScope();
  // Gli articoli NUOVI di questo sync. Il report resta su tutto cio' che il
  // sync ha toccato (la step summary non costa nulla e serve a vedere); solo
  // l'escalation a issue si restringe al flusso — vedi isEscalatable().
  const newIds = newArticleIds();
  const escalated = report.diffUnavailable
    ? []
    : (report.findings || []).filter((f) => isEscalatable(f, scope, newIds));

  writeStepSummary(buildStepSummary(report, escalated));

  if (report.diffUnavailable) {
    // Loud on stdout too: a step summary is easy to miss and this is the state
    // in which the check covered nothing at all.
    console.error('⚠️  Scope non calcolabile — nessun articolo verificato in questo sync.');
    // The sync workflow keeps this report-only step non-blocking for the
    // publication batch, but its failure must remain visible to the stable PR
    // attestation. A missing scope is not a successful audit.
    return 1;
  }
  console.log(
    `[factuality] ${report.scanned} body-locale sincronizzati, ${report.flagged} segnalati, `
    + `${escalated.length} escalati (scope=${scope}).`,
  );
  if (!escalated.length) return 0;

  // Finche' la PR di sync resta aperta, gli stessi articoli tornano «nuovi» a
  // ogni giro: si commenta solo cio' che la issue non ha gia' ricevuto.
  const canonical = readCanonical();
  const seen = canonical.ok ? parseSeenSignatures(canonical.issue?.body) : new Set();
  if (!canonical.ok) {
    console.log(
      `[factuality] firme gia' segnalate non leggibili (${canonical.error}): fail-open, `
      + `si segnalano tutti i ${escalated.length} escalati.`,
    );
  }
  const { fresh, repeated } = partitionFresh(escalated, seen);
  if (!fresh.length) {
    console.log(
      `[factuality] ${escalated.length} escalati, tutti gia' segnalati (${seen.size} firme): nessun commento.`,
    );
    return 0;
  }
  if (repeated.length) {
    console.log(`[factuality] ${fresh.length} nuovi, ${repeated.length} gia' segnalati: si commentano solo i nuovi.`);
  }

  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined;

  const { title, description, listed } = buildReportIssue(report, fresh, runUrl);
  const filed = await createIssue({
    title,
    description,
    priority: 2,
    labels: ['content-quality'],
    workflow: 'Sync article sitemaps, feeds and ticker from the articles API',
  });
  // Non persistito (reporting spento, lookup fallito): le firme NON sono state
  // segnalate, quindi non si registrano — il prossimo giro le riprova.
  if (!filed || filed.persisted === false) return 0;
  const number = filed.number || (readCanonical().issue?.number ?? null);
  if (!number) {
    console.log('::warning::factuality: issue segnalata ma numero non risolto, firme non registrate.');
    return 0;
  }
  // Solo i rilievi che il commento NOMINA: quelli oltre il tetto del body sono
  // un conteggio, e devono tornare elencati al sync successivo.
  recordSeen(number, [...seen, ...listed.map(findingSignature)]);
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      // The sync step is `continue-on-error`, so a reporter failure does not
      // discard the whole publication batch. Keep the non-zero outcome visible
      // so the stable PR cannot mistake a failed audit for a valid attestation.
      console.error(
        '⚠️  report-synced-article-factuality failed:',
        err?.message || err,
      );
      process.exit(1);
    });
}
