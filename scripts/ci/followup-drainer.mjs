/**
 * followup-drainer.mjs — gestore coda follow-up (zero-Claude, deterministico).
 *
 * Risolve la STARVATION misurata il 2026-06-04, quando `issue-fix.yml` aveva un
 * solo slot concurrency globale (`group: issue-fix`, `cancel-in-progress: false`):
 * GitHub con cancel=false cancellava le run PENDING tenendo solo l'in-progress
 * e l'ultima queued. Ora il workflow è per-issue e questo drainer mantiene un
 * cap bounded, così un burst non crea sfratti tra issue diverse.
 *
 * Design (vedi AUTONOMOUS-LOOP-DESIGN): i follow-up non ricevono più `agent:fix`
 * diretto da triage ma `agent:fix-queued`. Questo drainer (cron ~20min +
 * dispatch manuale) riempie fino al cap gli slot `agent:fix` per issue diverse;
 * la chiave per-issue del workflow evita gli sfratti fra candidati distinti,
 * mentre lo stesso numero resta serializzato. Il cron resta il trigger
 * automatico durevole; il workflow aggiunge wake-up bounded su accodamento e
 * completamento del fixer, con un mutex separato che non sfratta i writer daily.
 *
 * Termina autonomamente (no human): un follow-up promosso che non produce PR
 * (run cancellata/error_max_turns) viene rilevato come orfano e RI-ACCODATO con
 * `fu-attempt:N` incrementato; a N>=MAX_ATTEMPTS → `fu-parked` (esce dalla coda
 * attiva, nessuna perdita: resta aperto, ri-tentabile a mano/in futuro).
 *
 * Tutte le mutazioni label passano dal PAT (GH_TOKEN=GITHUB_PAT a monte) così il
 * `labeled` agent:fix triggera issue-fix (GITHUB_TOKEN no, anti-ricorsione).
 *
 * Uso:  node scripts/ci/followup-drainer.mjs [--dry-run]
 * Env:  GH_TOKEN (PAT), GITHUB_REPOSITORY (owner/repo). Richiede `gh` in PATH.
 *
 * Estensione 2026-07-05 (owner decision, guardrail category-based rimosse):
 * `classify-issue.mjs` ora assegna `route='queue'` a OGNI categoria tranne
 * `crawler` (che resta `route='fix'` immediato). Questo drainer, nato per i
 * follow-up, gestisce quindi la STESSA coda anche per revenue/tracker/
 * validation-failure/other — vedi `isQueueManaged` sotto, che sostituisce i
 * check hardcoded su `has(iss,'follow-up')`.
 *
 * Estensione 2026-08-10 (#5514): i crawler, unica categoria `route='fix'`, erano
 * per ciò stesso l'unica ESCLUSA dal rescue (`isQueueManaged`) — e una loro run
 * cancellata dalla coda concurrency non veniva né ri-accodata né parkata né
 * marcata `automation-deferred`. Ora hanno un rescue proprio, gemello di quello
 * queue-managed: vedi `crawlerFixDecision`.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyIssue, isFixerExempt } from '../lib/classify-issue.mjs';
import { CORPUS_OWNER, CORPUS_REPO } from '../lib/corpus-identity.mjs';
import {
  CODE_PATH_RE,
  detectWorkflowScoped,
  extractWorkflowRefs,
  repoRelativeTail,
} from '../lib/workflow-scope-detect.mjs';
import {
  detectRemoteConfigScoped,
  detectSecretsScoped,
  matchSecretsScopedLabel,
  matchSecretsScopedShape,
} from '../lib/secrets-scope-detect.mjs';
import {
  isBackoffActive,
  latestFixOutcomeEntryFromComments,
  latestFixRunOutcomeEntryFromComments,
  latestFixOutcomeCommentFromComments,
  latestFixOutcomeFromComments,
  maxQuotaResetsAt,
} from './claude-rate-limit.mjs';
import { quotaFallbackDecision } from './check-quota-backoff.mjs';
import {
  acquireQuotaFloorLease,
  quotaFloorFairnessDecision,
  quotaFloorLeaseExpiry,
  quotaFloorLeaseOwner,
  QUOTA_FLOOR_LEDGER_ISSUE,
  QUOTA_FLOOR_LEASE_TTL_SEC,
  quotaFloorLeaseDecision,
  readQuotaFloorLedger,
  releaseQuotaFloorLease,
} from './quota-floor-lease.mjs';
import { FIX_OUTCOME_RE, TITLE_RE as RECONCILER_TITLE_RE } from './close-recovered-failure-issues.mjs';
import { runBudgetFromEnv } from './lib/run-budget.mjs';
import { intFromEnv, positiveIntFromEnv } from '../lib/int-from-env.mjs';
import {
  bucketState,
  dailyBucketInfo,
  dailyBucketScopeDecision,
  countAggregateHeadingItems,
  FOLLOWUP_ITEM_ID_SINGLE_RE,
  followupItemMarkers,
  isDailyBucketTitle,
  parseFollowupItems,
  selectFirstOpenItem,
  updateFollowupItemState,
} from './followup-resolution-match.mjs';
import { parseItemMarkers } from './lib/followup-item-evidence.mjs';
import {
  DEFAULT_PARENT_REARM_MAX_PER_WINDOW,
  DEFAULT_PARENT_REARM_WINDOW_DAYS,
  decomposedChildNumbers,
  decideParentRearm,
  parentRearmCommentBody,
  reopenedAfterDecomposition,
} from './lib/parent-close-recurrence.mjs';
import { isTrustedAuthor } from './route-already-fixed.mjs';

export {
  detectWorkflowScoped,
  detectSecretsScoped,
  matchSecretsScopedLabel,
  detectRemoteConfigScoped,
  matchSecretsScopedShape,
  latestFixOutcomeEntryFromComments,
  latestFixRunOutcomeEntryFromComments,
  latestFixOutcomeCommentFromComments,
  latestFixOutcomeFromComments,
};

/** A daily bucket is not promotable until the deterministic mint gate sealed it. */
export function isDailyBucketCollecting(issue) {
  return !!dailyBucketInfo(issue?.title || '') && bucketState(issue?.body || '') !== 'sealed';
}

/**
 * Queue guard for a sealed bucket: malformed IDs or no open item are left untouched,
 * while the fixer receives exactly one stable item at a time through the workflow.
 */
export function dailyBucketQueueDecision(issue) {
  const scope = dailyBucketScopeDecision(issue?.title || '', issue?.body || '');
  if (!scope.isDaily) return { eligible: true, reason: null, item: null };
  if (!scope.valid) return { eligible: false, reason: scope.reason, item: null };
  return scope.item
    ? { eligible: true, reason: null, item: scope.item }
    : { eligible: false, reason: scope.reason || 'no-open-item', item: null };
}

/**
 * Return the open PR that explicitly claims a daily-bucket item, if any.
 * The deterministic fixer branch is shared by every FU in the bucket, so a PR
 * marked for another item still holds this one back while that branch is open.
 * A legacy PR with no item marker that cites this bucket remains an ambiguous,
 * fail-closed mutex.
 *
 * @param {string} itemId
 * @param {Array<{number?: number, title?: string, body?: string, head?: {ref?: string}, headRefName?: string}>} openPrs
 * @param {number|null} issueNumber
 * @param {string} repository
 * @returns {{number?: number, title?: string, body?: string, head?: {ref?: string}, headRefName?: string}|null}
 */
export function openPrForDailyItem(itemId, openPrs, issueNumber = null, repository = REPO) {
  const wanted = String(itemId || '').toUpperCase();
  if (!/^FU-\d{4}-\d{2}-\d{2}-\d{3}$/.test(wanted)) return null;
  const issueRef = Number(issueNumber);
  const legacyBranch = Number.isInteger(issueRef) && issueRef > 0
    ? `fix/issue-${issueRef}`
    : null;
  return (Array.isArray(openPrs) ? openPrs : []).find((pr) => {
    const text = `${pr?.title || ''}\n${pr?.body || ''}`;
    const markers = followupItemMarkers(text);
    // Un marker esplicito e' evidence per-item da qualunque repository. La
    // euristica legacy sul branch vale invece solo per il repo corrente: una
    // fork puo' riusare fix/issue-N. Ownership illeggibile resta bloccante.
    if (markers.includes(wanted)) return true;
    const headRefs = [pr?.head?.ref, pr?.headRefName];
    const legacyBranchMatches = legacyBranch !== null
      && headRefs.some((ref) => ref === legacyBranch)
      && isRepositoryOwnedPrHead(pr, repository) !== false;
    // Marker diversi separano l'evidence, non il branch condiviso.
    if (legacyBranchMatches) return true;
    if (!Number.isInteger(issueRef) || issueRef <= 0 || markers.length) return false;
    return new RegExp(`(^|[^\\d])#${issueRef}(?!\\d)`).test(text);
  }) || null;
}

/**
 * Identita' minima della head di una PR. Null significa che il payload non
 * prova il repository, quindi i consumer che mutano restano fail-closed.
 * @param {{head?: {ref?: string, repo?: {full_name?: string}}, headRefName?: string, headRepository?: {nameWithOwner?: string}|string}} pr
 * @returns {{ref: string, repository: string}|null}
 */
export function openPrHeadIdentity(pr) {
  const ref = pr?.head?.ref ?? pr?.headRefName;
  const repository = pr?.head?.repo?.full_name
    ?? (typeof pr?.headRepository === 'string' ? pr.headRepository : pr?.headRepository?.nameWithOwner);
  if (typeof ref !== 'string' || !ref.trim()) return null;
  if (typeof repository !== 'string' || !repository.trim()) return null;
  return { ref: ref.trim(), repository: repository.trim() };
}

/** True/false when ownership is known, null when the head payload is ambiguous. */
export function isRepositoryOwnedPrHead(pr, repository = REPO) {
  const identity = openPrHeadIdentity(pr);
  const expected = String(repository || '').trim().toLowerCase();
  if (!identity || !expected) return null;
  return identity.repository.toLowerCase() === expected;
}

/**
 * Flatten the shape returned by `gh api --paginate --slurp`.  A successful empty
 * listing is an empty array; malformed output is *not* an empty listing, because
 * treating an API/parser failure as "no mutex PR" would allow two fix PRs for one
 * daily item.
 */
export function flattenPaginatedOpenPrs(raw) {
  if (!Array.isArray(raw)) return null;
  const flattened = raw.flat(Infinity);
  return flattened.every((pr) => pr && typeof pr === 'object' && !Array.isArray(pr))
    ? flattened
    : null;
}

/**
 * Parse the open-PR snapshot used by the B19 group mutex.  A malformed head
 * identity is not an empty PR list: without the repository/ref pair we cannot
 * know whether a branch belongs to this repository or to a fork with the same
 * name.  The daily mutex and grouping therefore both fail closed on this
 * projection instead of guessing from a branch string.
 *
 * @param {unknown} raw shape returned by `gh api --paginate --slurp`
 * @returns {Array<object>|null}
 */
export function parseOpenGroupPrs(raw) {
  const flattened = flattenPaginatedOpenPrs(raw);
  if (!flattened) return null;
  return flattened.every((pr) => Number.isInteger(Number(pr.number))
    && Number(pr.number) > 0
    && typeof pr.title === 'string'
    && (typeof pr.body === 'string' || pr.body === null)
    && openPrHeadIdentity(pr) !== null)
    ? flattened
    : null;
}

/** Fail-closed decision for the daily item-level PR mutex. */
export function dailyMutexDecision(itemId, scan, issueNumber = null, repository = REPO) {
  if (!scan || scan.ok !== true || !Array.isArray(scan.prs)) {
    return { eligible: false, reason: 'open-pr-scan-unavailable', pr: null };
  }
  const pr = openPrForDailyItem(itemId, scan.prs, issueNumber, repository);
  return pr
    ? { eligible: false, reason: 'item-pr-open', pr }
    : { eligible: true, reason: null, pr: null };
}

// --- BUDGET DI RUN (#5162) ---------------------------------------------------
// Il job `drain` ha 6 minuti per SETUP + LAVORO, e il setup non è una costante:
// `actions/checkout` su questo repo (10,5 GB) costa ~113s nel caso normale ma ha
// una coda lunga — nel run 31037187242 ha preso 6m10s da solo e il job è stato
// ucciso PRIMA che questo script partisse. Quando invece parte, gli restano i
// minuti che il checkout non ha consumato: un numero variabile che lo script non
// conosceva. La deadline assoluta esportata dal workflow glielo dice, così i
// loop qui sotto si fermano puliti invece di essere ammazzati a metà di un item
// (una issue tolta dalla coda ma non promossa, un commento di age-out postato su
// una issue mai chiusa).
const budget = runBudgetFromEnv();
// Costo per item: un'azione di age-out sono 2 chiamate gh (comment + close), un
// rescue/park 1-2 (view commenti + edit label). 8s copre entrambe con margine.
const ITEM_COST_MS = intFromEnv('FOLLOWUP_ITEM_COST_MS', 8_000);
// Una pagina REST è una sola lettura bounded; il costo è configurabile per i
// run con una deadline stretta, ma ogni pagina deve essere prenotata prima di
// essere letta. Se il budget si esaurisce a metà listing, la snapshot resta
// esplicitamente incompleta e nessuno stadio che dipende da essa muta label.
const ISSUE_LIST_PAGE_SIZE = 100;
const ISSUE_LIST_PAGE_COST_MS = intFromEnv('FOLLOWUP_ISSUE_LIST_PAGE_COST_MS', 1_000);

const DRY = process.argv.includes('--dry-run');
const REPO = process.env.GITHUB_REPOSITORY || '';
// issue-fix.yml already runs Codex first and uses Claude only as fallback. The
// drainer must apply the same provider contract: a Claude-only beacon is not a
// reason to starve the queue when the primary provider can still make one try.
const CODEX_FALLBACK_MODE = process.env.FOLLOWUP_CODEX_FALLBACK_MODE === '1';
const QUOTA_FLOOR_LEDGER = process.env.QUOTA_FLOOR_LEDGER_ISSUE || QUOTA_FLOOR_LEDGER_ISSUE;
const QUOTA_FLOOR_TTL_SEC = positiveIntFromEnv('QUOTA_FLOOR_LEASE_TTL_SEC', QUOTA_FLOOR_LEASE_TTL_SEC);
// Exported (#5524 item 3) so a test can tie this number to the `fu-attempt:N`
// labels that actually exist in the repo (`ROUTING_LABELS` in
// triage-sweep.mjs) instead of the two constants drifting apart in silence —
// `gh issue edit --add-label` fails on a label that was never created, so a
// bump here without a matching label would strand issues at the new ceiling
// forever, unnoticed (no error, just a park that never reaches `automation-deferred`
// nor gets excluded from re-triage by `ROUTING_LABELS`).
export const MAX_ATTEMPTS = 3;

/**
 * Whether a Claude quota beacon must stop queue promotions.
 *
 * Keep this projection in one pure function so the drainer cannot silently
 * diverge from the pre-flight gate's Codex fallback semantics.
 */
export function quotaPromotionDecision(resetsAt, {
  nowSec = Math.floor(Date.now() / 1000),
  codexFallbackMode = false,
} = {}) {
  return quotaFallbackDecision({ resetsAt, nowSec, codexFallbackMode });
}
// Cap di letture `gh issue view` per la scansione del beacon di quota. Il beacon
// sta sull'ultima issue processata, quindi in regime normale si trova alla prima
// o seconda lettura; il cap serve solo a impedire che una coda lunga trasformi il
// guard in un costo lineare sul backlog.
const QUOTA_SCAN_MAX = intFromEnv('FOLLOWUP_QUOTA_SCAN_MAX', 8);
// Margine prima di considerare un agent:fix "orfano" (la run deve aver avuto il
// tempo di partire + aprire la PR). Conservativo per non ri-accodare run vive.
const ORPHAN_MIN_AGE_MIN = 30;
// Finestra di "assestamento" promozione: copre SOLO la latenza secondi tra
// `gh issue edit --add-label agent:fix` e la comparsa della run in `gh run list`
// (race-visibilità #1339). NON va confusa con ORPHAN_MIN_AGE_MIN: il vero
// serializzatore anti-doppia-promozione è `inFlightFixCount()` (run queued/
// in_progress), che fa `return` in cima. Prima il settling riusava i 30min
// dell'orfano → un fix COMPLETATO-FALLITO (no PR) restava "settling" per 30min e
// BLOCCAVA il drain fino al cron throttlato (stallo osservato 2026-06-14 21:00Z:
// coda 21 ferma ~40min). 3min coprono la registrazione con ampio margine senza
// incatenare il drain a un fix già finito.
const SETTLE_MIN = intFromEnv('FOLLOWUP_SETTLE_MIN', 3);

// Quante run `issue-fix` possono essere vive insieme. Era 1 hard-coded — un
// mutex, non un cap — poi alzato a 3 (2026-09-04). Il default locale resta 5:
// è il massimo misurato come stabile dalla flotta locale. Il workflow remoto
// configura esplicitamente 15 sui runner GitHub Actions; quel valore resta
// bounded e protetto da claim/quota Codex, senza cambiare il fallback locale.
// Override:
// `FOLLOWUP_MAX_INFLIGHT_FIX=N` conserva il kill-switch e la telemetria — la
// riga `in-flight=N/M` nel log di ogni run.
//
// `fixQueueDepth()` clampa questo numero alla profondita' vera della coda di
// `issue-fix.yml`. Con la chiave per-issue il clamp non morde; se qualcuno
// rimette un group costante, il cap torna a 1 invece di sfrattare le pending.
//
// `Number.isFinite` e non `Math.max(1, Number(...))`: con un valore non
// numerico (`FOLLOWUP_MAX_INFLIGHT_FIX=nonsense`) `Number()` da' `NaN`, e
// `Math.max(1, NaN)` e' `NaN` — ogni confronto con NaN e' falso, quindi il
// guard NON avrebbe fermato niente e il drain avrebbe promosso l'INTERA coda in
// un tick. Un refuso in env che disarma il cap invece di ripristinare il
// default e' il verso sbagliato in cui sbagliare; trovato dal test
// `un valore assurdo non disarma il guard`.
// Due casi sbagliati, due esiti DIVERSI di proposito:
//  - valore NON NUMERICO (refuso): si comporta come variabile assente → default.
//    Non deve mai diventare `NaN`, che disarmerebbe il cap.
//  - valore numerico FUORI RANGE (`0`, negativo): e' una richiesta esplicita di
//    «il meno possibile», tipicamente durante un incidente. Si porta a 1, MAI al
//    default: dare il default a chi ha scritto 0 per frenare sarebbe il contrario
//    di quello che ha chiesto.
const RAW_MAX_INFLIGHT_FIX = Number(process.env.FOLLOWUP_MAX_INFLIGHT_FIX);
const REQUESTED_MAX_INFLIGHT_FIX = Number.isFinite(RAW_MAX_INFLIGHT_FIX)
  ? Math.max(1, Math.floor(RAW_MAX_INFLIGHT_FIX))
  : 5;

/**
 * Quante promozioni `agent:fix` puo' reggere DAVVERO la coda di `issue-fix.yml`.
 *
 * Il cap sopra conta le run che *vorremmo* vive insieme; questa funzione conta
 * quelle che GitHub accetta di tenere. Le due cose sono diverse e il 2026-09-04
 * ha misurato quanto costa confonderle.
 *
 * `issue-fix.yml` usa una chiave per-issue: GitHub serializza gli eventi dello
 * stesso numero, ma issue diverse hanno gruppi distinti. Il cap decide quindi
 * quante run Codex-primary possono partire insieme; se qualcuno rende di nuovo
 * costante il `group:`, la profondita' torna 1 e il clamp evita di sfrattare le
 * pending.
 *
 * Misurato sul sito (2026-09-05), dopo che il cap era passato da 1 a 3 il
 * 2026-09-04 alle 09:05Z:
 *  - run `issue-fix` del 09-03 (cap 1): 195 totali, 31 `cancelled`, 55 success;
 *  - run `issue-fix` del 09-04 (cap 3): 1704 totali, 823 `cancelled`, 36 success;
 *  - 88 delle 167 issue `fu-parked` aperte (popolazione totale) non hanno NESSUN commento
 *    `FIX_OUTCOME`, cioe' nessuna run le ha mai lavorate; di quelle 88, 84
 *    hanno preso `fu-parked` il 09-04 e 4 il 09-05, con 276 label
 *    `fu-attempt:*` applicate in totale.
 * Il backlog aperto e' cresciuto di 82 issue nette in 15 giorni: quelle 88
 * parcheggiate senza un solo tentativo reale lo spiegano per intero.
 *
 * Percio' il cap viene CLAMPATO alla profondita' dichiarata dal workflow. Con
 * un `group:` costante la profondita' e' 1 — promuovere una seconda issue nello
 * stesso tick non riempie uno slot, ne distrugge una. Con un `group:` che
 * contiene un'espressione per-issue (`${{ github.event.issue.number }}`) le run
 * sono indipendenti e il cap torna a valere per intero.
 *
 * File illeggibile o `concurrency:` assente → si sceglie il verso sicuro
 * (1 e Infinity rispettivamente): mai promuovere piu' di quanto si sappia
 * reggere. Pura → testabile.
 *
 * @param {string} workflowYaml contenuto di `.github/workflows/issue-fix.yml`
 * @returns {number} 1 se il gruppo e' costante, Infinity se non serializza
 */
export function fixQueueDepth(workflowYaml) {
  const text = String(workflowYaml || '');
  // Vuoto o solo spazi non e' «un workflow senza concurrency», e' una lettura
  // che non ha reso niente: `readFileSync` su uno 0-byte non lancia, quindi il
  // `catch` del chiamante non scatta e senza questa riga un file troncato
  // varrebbe `Infinity`, cioe' il verso insicuro (review #7482, 🟡 L199).
  if (!text.trim()) return 1;
  const lines = text.split('\n');
  const indentOf = (l) => /^[ \t]*/.exec(l)[0].length;
  const isComment = (l) => /^\s*#/.test(l);
  // `^\s*concurrency:` e non `^concurrency:`: il blocco puo' stare a livello di
  // job (`jobs.<id>.concurrency`), forma equivalente e comune. Cercarlo solo in
  // colonna 0 rendeva `Infinity` su quella forma, e spostare il blocco dentro
  // il job — una refactor innocua — avrebbe riaperto gli sfratti in silenzio
  // (review #7482, 🟡 L198).
  const start = lines.findIndex((l) => /^\s*concurrency:/.test(l) && !isComment(l));
  if (start < 0) return Number.POSITIVE_INFINITY; // nessun gruppo → nessuna serializzazione
  const baseIndent = indentOf(lines[start]);
  for (let j = start + 1; j < lines.length; j += 1) {
    const l = lines[j];
    if (l.trim() === '') continue; // una riga vuota non chiude il blocco
    if (indentOf(l) <= baseIndent) break; // rientro: il blocco e' finito
    if (isComment(l)) continue; // un `# group: ...` commentato non decide (review #7482, 🟡 L203)
    // Ancorata a inizio riga: senza, una `group:` dentro un commento o dentro
    // un valore piu' avanti nella riga vinceva il `return`.
    const g = /^\s*group:\s*(.+?)\s*$/.exec(l);
    if (g) return /\$\{\{/.test(g[1]) ? Number.POSITIVE_INFINITY : 1;
  }
  return 1; // `concurrency:` c'e' ma il gruppo non si legge → verso sicuro
}

const FIX_WORKFLOW_URL = new URL('../../.github/workflows/issue-fix.yml', import.meta.url);
const FIX_QUEUE_DEPTH = (() => {
  try {
    return fixQueueDepth(readFileSync(FIX_WORKFLOW_URL, 'utf8'));
  } catch {
    return 1; // workflow illeggibile → il verso sicuro, non il default alto
  }
})();
const MAX_INFLIGHT_FIX = Math.min(REQUESTED_MAX_INFLIGHT_FIX, FIX_QUEUE_DEPTH);
if (MAX_INFLIGHT_FIX < REQUESTED_MAX_INFLIGHT_FIX) {
  // Telemetria: senza questa riga il clamp e' invisibile e chi ha alzato il cap
  // crede di avere piu' slot mentre ne ha 1 — che e' esattamente come e' nato il
  // difetto del 2026-09-04.
  console.log(`cap issue-fix richiesto ${REQUESTED_MAX_INFLIGHT_FIX} → clampato a ${FIX_QUEUE_DEPTH}: la profondita' della coda di issue-fix.yml (concurrency group costante) e' ${FIX_QUEUE_DEPTH}; promuoverne di piu' sfratterebbe le pending invece di riempire slot. Per alzarlo davvero, rendi il gruppo per-issue in issue-fix.yml.`);
}

const LBL_QUEUED = 'agent:fix-queued';
const LBL_OPERATIONS_AUDIT = 'operations-audit';
const LBL_OPERATIONS_AUDIT_REVIEW = 'operations-audit-review';
const LBL_FIX = 'agent:fix';
const LBL_PARKED = 'fu-parked';
export const LBL_AUTOMATION_DEFERRED = 'automation-deferred';
export const AUTOMATION_DEFERRED_DESCRIPTION = 'Lavoro automatico differito da policy/capacità; rientra nello sweep';
// Claim condiviso con `/fix-issue` locale e con i fixer remoti. Il drainer
// legge la presenza di una qualunque label di claim come lavoro assegnato:
// anche un owner label senza `agent:in-progress` va protetto, perché è uno
// stato transitorio che il prossimo reread del fixer deve poter sanare senza
// che il drainer gli strappi l'issue da sotto.
const LBL_IN_PROGRESS = 'agent:in-progress';
const LBL_LOCAL = 'agent:local';
const LBL_REMOTE = 'agent:remote';
// Issue-contatore/tracker permanenti (#5615): il ledger crawler-transient e il
// tracker loop-health sono queue-managed (category='other' → route='queue',
// nessuna regex di categoria li riconosce), quindi altrimenti eleggibili
// all'age-out come qualunque follow-up vecchio+inattivo. La loro "inattività"
// però è il segnale sano — sopravvivono SOLO perché i fallimenti sub-soglia
// che contano li ri-commentano; un periodo di crawler sani li lascia fermi e
// il drainer li chiuderebbe, azzerando lo streak che contano. Riconoscerli dal
// titolo sarebbe fragile (proxy, non fatto) — una label esplicita applicata
// alla creazione (github-issue-creator.mjs, loop-health-report.mjs) è verificata
// qui, indipendente da età/inattività.
const LBL_NO_AGE_OUT = 'agent:no-age-out';

// --- STADIO DI DECOMPOSIZIONE (2026-08-21) -----------------------------------
// Prima di questo stadio, ogni issue "troppo grande" usciva dal ciclo autonomo:
// `max-turns` al 1° tentativo → `fu-parked`+`automation-deferred` (stato tecnico:
// nessun meccanismo le riprendeva), e i detector epic/backlog parcheggiavano con
// un commento che CHIEDEVA lo scorporo in issue singole senza che nessuno lo
// facesse. Misurato sulla finestra 07→21/08: esito finale delle issue lavorate
// 11 `pr-created` contro 11 `max-turns` — metà dei run bruciata su issue che il
// turn-budget non può contenere, e 47 issue aperte in `automation-deferred`.
//
// Il rimedio è lo stesso che il commento del park prescriveva a mano: scorporare.
// `agent:decompose-queued` → (promozione qui sotto, 1 per tick, slot proprio) →
// `agent:decompose` → `issue-decompose.yml` (run planner che NON implementa:
// produce ≤6 sub-issue atomiche con scheda verificabile, marca il padre con
// `decomposed:1` + marker `<!-- DECOMPOSED_INTO: n1 n2 ... -->`). Le figlie
// (`from-decompose`) entrano nella coda fix normale via triage; il padre resta
// aperto e viene chiuso dal pass PARENT-CLOSE quando TUTTE le figlie sono chiuse.
//
// Anti-ricorsione by-construction: finché porta `decomposed:1` un padre non è
// ri-decomposto, e una figlia `from-decompose` è atomica per costruzione. La
// sola uscita del padre è PARENT-CLOSE oppure PARENT-REARM: il riarmo è
// autorizzato da una ricorrenza del monitor con figlie già chiuse, rimuove il
// tracker dal veto e lo rimette nel triage normale; una decomposizione nuova
// torna quindi a creare un tracker soggetto allo stesso ciclo bounded.
// L'altra eccezione voluta è la issue-contenitore residua che il planner crea
// quando le unità superano il cap (SENZA `from-decompose`): ri-entra nel ciclo e
// converge perché ogni giro chiude ≥ (cap-1) unità atomiche.
// `DECOMPOSE_ENABLED=false` spegne routing e promozione (kill-switch, default on).
const LBL_DECOMP_QUEUED = 'agent:decompose-queued';
const LBL_DECOMP = 'agent:decompose';
const LBL_DECOMPOSED = 'decomposed:1';
const LBL_FROM_DECOMP = 'from-decompose';
const LBL_DECOMP_RETRIED = 'decompose-retried';
const LBL_MAYBE_RESOLVED = 'maybe-resolved';
const DECOMPOSE_ENABLED = process.env.DECOMPOSE_ENABLED !== 'false';
// Il marker `DECOMPOSED_INTO` e il suo parse vivono in
// `./lib/parent-close-recurrence.mjs` (`decomposedIntoNumbers`): la data della
// decomposizione letta dalla guardia del PARENT-CLOSE usa la stessa regola.
const PARENT_CLOSE_MAX_PER_RUN = intFromEnv('FOLLOWUP_PARENT_CLOSE_MAX_PER_RUN', 5);
// Un riarmo può riaprire il costo della decomposizione: resta bounded sia sul
// tick sia sul thread. I default sono volutamente separati dai cap esistenti.
const PARENT_REARM_MAX_PER_RUN = positiveIntFromEnv('FOLLOWUP_PARENT_REARM_MAX_PER_RUN', 2);
const PARENT_REARM_MAX_PER_WINDOW = positiveIntFromEnv(
  'FOLLOWUP_PARENT_REARM_MAX_PER_WINDOW',
  DEFAULT_PARENT_REARM_MAX_PER_WINDOW,
);
const PARENT_REARM_WINDOW_DAYS = positiveIntFromEnv(
  'FOLLOWUP_PARENT_REARM_WINDOW_DAYS',
  DEFAULT_PARENT_REARM_WINDOW_DAYS,
);
// `parent-dequeue` è una mutazione separata dal controllo `parent-close` che
// segue. Il cap impedisce che un backlog di padri consumi tutta la finestra del
// job prima che il tracker possa essere esaminato e chiuso.
const PARENT_DEQUEUE_MAX_PER_RUN = positiveIntFromEnv('FOLLOWUP_PARENT_DEQUEUE_MAX_PER_RUN', 5);
// `parent-close` deve ricordare l'ultima posizione davvero esaminata fra run
// distinti: il tempo di parete salta bucket quando un cron ritarda e il budget
// può consumare solo una parte della finestra. Il marker vive sulla issue
// aggregatrice che ha originato questo pass; è aggiornato in-place, quindi non
// crea un commento a ogni tick.
const PARENT_CLOSE_CURSOR_ISSUE = positiveIntFromEnv('FOLLOWUP_PARENT_CLOSE_CURSOR_ISSUE', 7645);
const PARENT_CLOSE_CURSOR_MARKER = 'FOLLOWUP_PARENT_CLOSE_CURSOR_V1';
const PARENT_CLOSE_CURSOR_RE = new RegExp(
  `<!--\\s*${PARENT_CLOSE_CURSOR_MARKER}:\\s*([^\\s<]+)\\s*-->`,
);

/**
 * Il dequeue deve lasciare tempo per almeno un intero pass `parent-close`.
 * Pura e separata dal loop per rendere visibile il contratto di prenotazione:
 * `remainingMs` è già al netto della riserva generale del job.
 *
 * @param {{remainingMs?: number, itemCostMs?: number, parentCloseMaxPerRun?: number}} opts
 * @returns {{canStart: boolean, reserveMs: number, requiredMs: number}}
 */
export function parentDequeueBudgetDecision({
  remainingMs,
  itemCostMs,
  parentCloseMaxPerRun,
} = {}) {
  const cost = Number(itemCostMs);
  const closeCap = Number(parentCloseMaxPerRun);
  const safeCost = Number.isFinite(cost) && cost > 0 ? cost : 0;
  const safeCloseCap = Number.isFinite(closeCap) && closeCap > 0 ? closeCap : 0;
  const reserveMs = safeCost * safeCloseCap;
  const requiredMs = reserveMs + safeCost;
  const remaining = Number(remainingMs);
  const unbounded = remainingMs === Number.POSITIVE_INFINITY;
  return {
    canStart: unbounded || (Number.isFinite(remaining) && remaining >= requiredMs),
    reserveMs,
    requiredMs,
  };
}

// Marker di idempotenza del commento `parent-dequeue`. Senza, ogni tick in cui
// qualcuno RIMETTE `agent:fix*` su un padre decomposto produceva un commento
// identico (misurato: 13 su 9443 e 13 su 9508 in 25 ore), e ogni commento
// rinfresca `updatedAt`, che cooldown e age-out leggono. Il commento resta uno;
// il riaccodamento diventa un segnale (`parent_dequeue_repeat`), non rumore.
export const PARENT_DEQUEUED_MARKER = '<!-- PARENT_DEQUEUED -->';
const PARENT_DEQUEUED_RE = /<!--\s*PARENT_DEQUEUED\s*-->/;

/**
 * Cosa fare del commento di un `parent-dequeue`. Pura → testabile.
 * `null`/non-array = «non ho potuto leggere i commenti», che non è «non ce ne
 * sono»: al buio non si commenta (un commento in più è proprio il difetto).
 *
 * @param {Array<{body?: string}>|null|undefined} comments
 * @returns {'comment'|'repeat'|'unreadable'}
 */
export function parentDequeueCommentDecision(comments) {
  if (!Array.isArray(comments)) return 'unreadable';
  return comments.some((c) => PARENT_DEQUEUED_RE.test(String(c?.body || '')))
    ? 'repeat'
    : 'comment';
}

/**
 * Esegue il dequeue di UN padre decomposto con I/O iniettato. La rimozione
 * delle label è la prima mutazione: il marker si posta soltanto quando GitHub
 * conferma che il dequeue è riuscito. Se l'edit fallisce, il tick successivo
 * deve poter riprovare senza aver già consumato l'idempotenza del marker.
 *
 * @param {{number: number}} parent
 * @param {{
 *   readComments: (num: number) => Array<{body?: string}>|null,
 *   postComment: (num: number, body: string) => void,
 *   removeLabels: (num: number) => boolean,
 *   body: string,
 *   log?: (line: string) => void,
 * }} io
 * @returns {{decision: 'comment'|'repeat'|'unreadable', labelsRemoved: boolean}}
 */
export function applyParentDequeue(parent, { readComments, postComment, removeLabels, body, log = console.log }) {
  const num = parent.number;
  let comments = null;
  try {
    comments = readComments(num);
  } catch {
    comments = null;
  }
  const decision = parentDequeueCommentDecision(comments);
  let labelsRemoved = false;
  try {
    labelsRemoved = removeLabels(num) === true;
  } catch (error) {
    log(`::warning::parent-dequeue: rimozione label #${num} fallita: ${String(error).slice(0, 120)}`);
  }
  if (decision === 'comment' && labelsRemoved) {
    try {
      postComment(num, `${PARENT_DEQUEUED_MARKER}\n${body}`);
    } catch (e) {
      log(`::warning::parent-dequeue: comment #${num} fallito: ${String(e).slice(0, 120)}`);
    }
  } else if (decision === 'comment' && !labelsRemoved) {
    log(`::warning::parent-dequeue: label di #${num} non rimosse → marker non postato; retry al prossimo tick.`);
  } else if (decision === 'repeat') {
    log(`::warning::parent-dequeue ripetuto #${num}: \`agent:fix\`/\`agent:fix-queued\` rimessa su un padre già tolto dalla coda — ${labelsRemoved ? 'label tolte senza un altro commento' : 'label non rimosse, retry al prossimo tick'}; va corretto chi la rimette.`);
  } else {
    log(`::warning::parent-dequeue: commenti di #${num} non leggibili → nessun commento (${labelsRemoved ? 'label tolte' : 'label non rimosse'}).`);
  }
  return { decision, labelsRemoved };
}

// --- ALLARME SULLA LEASE DI DECOMPOSIZIONE -------------------------------
// Il consumer locale non importa il ledger quota del corpus: il suo contratto
// di quota è separato. Manteniamo però qui la proiezione stretta degli eventi
// `issue-decompose`, così una reservation presa da un producer compatibile non
// può essere riusata all'infinito senza un `consumed`. Il parser accetta la
// forma marker del producer e il JSON embedded usato dalle versioni recenti;
// dati ambigui restano esclusi, mai reinterpretati come eventi validi.
export const DECOMPOSE_STALL_COUNT_SINCE = '2026-10-03T17:41:42Z';
export const DECOMPOSE_STALL_THRESHOLD = 3;
export const DECOMPOSE_STALLED_MARKER = '<!-- DECOMPOSE_STALLED -->';
const DECOMPOSE_STALLED_RE = /<!--\s*DECOMPOSE_STALLED\s*-->/;
const DECOMPOSE_LEASE_MARKER_RE = /<!--\s*QUOTA_LEASE(?:_EVENT)?\b([\s\S]*?)-->/gi;
// Corpus owner from the corpus identity; the former owner stays for the decompose events it posted.
const LEGACY_CORPUS_ACTOR = 'nanakokyobashi-rgb';
const DECOMPOSE_TRUSTED_ACTOR_RE = new RegExp(
  `^(?:github-actions(?:\\[bot\\])?|frontaliere-automation(?:\\[bot\\])?|claude(?:\\[bot\\])?|valerielinc-ops|${CORPUS_OWNER}|${LEGACY_CORPUS_ACTOR})$`,
  'iu',
);

function epochSec(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return Math.floor(numeric);
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function trustedDecomposeComment(comment) {
  const login = String(comment?.user?.login || comment?.author?.login || '').trim();
  return !login || DECOMPOSE_TRUSTED_ACTOR_RE.test(login);
}

function markerAttributes(source) {
  const attrs = {};
  for (const match of String(source || '').matchAll(/(?:^|\s)([A-Za-z][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s]+)/g)) {
    attrs[match[1]] = match[2].replace(/^(["'])|(["'])$/g, '');
  }
  return attrs;
}

function normalizeDecomposeLeaseState(value) {
  const state = String(value || '').trim().toLowerCase();
  if (state === 'reserve' || state === 'reserved' || state === 'acquire' || state === 'acquired') return 'reserved';
  if (state === 'release' || state === 'released') return 'released';
  if (state === 'consume' || state === 'consumed' || state === 'used') return 'consumed';
  return null;
}

/** Convert trusted issue comments into the event shape consumed below. */
function decomposeLeaseEvents(comments) {
  const events = [];
  for (const [commentOrder, comment] of (Array.isArray(comments) ? comments : []).entries()) {
    if (!trustedDecomposeComment(comment)) continue;
    const body = String(comment?.body || '');
    for (const marker of body.matchAll(DECOMPOSE_LEASE_MARKER_RE)) {
      const payload = marker[1].trim().replace(/^:\s*/, '');
      let data = {};
      if (payload.startsWith('{')) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
        } catch {
          data = {};
        }
      }
      const attrs = markerAttributes(payload);
      const role = String(data.role ?? attrs.role ?? '').trim();
      const token = String(data.token ?? attrs.token ?? '').trim();
      const state = normalizeDecomposeLeaseState(
        data.state ?? data.status ?? data.action ?? attrs.state ?? attrs.status ?? attrs.action,
      );
      if (role !== 'issue-decompose' || !token || !state) continue;
      const commentAt = epochSec(comment?.created_at ?? comment?.createdAt);
      const issuedAt = epochSec(data.issuedAt ?? data.reservedAt ?? data.acquiredAt
        ?? attrs.issuedAt ?? attrs.reservedAt ?? attrs.acquiredAt) ?? commentAt;
      const expiresAt = epochSec(data.expiresAt ?? data.expires ?? attrs.expiresAt ?? attrs.expires);
      events.push({
        role,
        token,
        state,
        commentAt,
        issuedAt,
        expiresAt,
        commentOrder,
      });
    }
  }
  return events;
}

/**
 * The latest trusted stall marker resets the episode. An untrusted comment
 * quoting the marker cannot silence a real stall; fixture comments without an
 * author remain accepted, matching the producer's offline-test contract.
 */
export function latestDecomposeStalledAt(comments) {
  let latest = null;
  for (const comment of comments || []) {
    if (!trustedDecomposeComment(comment)) continue;
    if (!DECOMPOSE_STALLED_RE.test(String(comment?.body || ''))) continue;
    const at = epochSec(comment?.created_at ?? comment?.createdAt);
    if (at !== null && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * Count consecutive decompose reservations after the cut-off/reset that still
 * have no consumed event. This pure projection deliberately treats an
 * unconsumed released/expired/live reservation as the same bounded stall.
 */
export function decomposeStallDecision(leaseEvents, {
  since = DECOMPOSE_STALL_COUNT_SINCE,
  threshold = DECOMPOSE_STALL_THRESHOLD,
  resetAt = null,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const sinceSec = epochSec(since);
  if (sinceSec === null) throw new TypeError(`decomposeStallDecision: since non valida (${since})`);
  const floor = Number.isFinite(Number(resetAt)) && resetAt !== null
    ? Math.max(sinceSec, Number(resetAt) + 1)
    : sinceSec;
  const at = (event) => (Number.isFinite(Number(event?.commentAt))
    ? Number(event.commentAt)
    : Number(event?.issuedAt));
  const events = (leaseEvents || [])
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event?.role === 'issue-decompose'
      && typeof event?.token === 'string' && event.token)
    .sort((a, b) => (at(a.event) - at(b.event))
      || (Number(a.event.commentOrder ?? a.index) - Number(b.event.commentOrder ?? b.index)))
    .map(({ event }) => event);
  const counted = new Map();
  for (const event of events) {
    if (event.state === 'consumed') {
      counted.clear();
      continue;
    }
    const own = counted.get(event.token);
    if (own) {
      own.state = event.state;
      own.expiresAt = Number(event.expiresAt);
      continue;
    }
    if (event.state === 'reserved' && at(event) >= floor) {
      counted.set(event.token, {
        reservedAt: at(event),
        state: 'reserved',
        expiresAt: Number(event.expiresAt),
      });
    }
  }
  const count = counted.size;
  const tail = [...counted.entries()].at(-1);
  const last = tail ? {
    token: tail[0],
    reservedAt: new Date(tail[1].reservedAt * 1000).toISOString(),
    state: tail[1].state,
    expiresAt: Number.isFinite(tail[1].expiresAt)
      ? new Date(tail[1].expiresAt * 1000).toISOString()
      : '',
  } : null;
  let reason = 'none';
  if (tail) {
    if (tail[1].state === 'released') reason = 'reservation-released-unconsumed';
    else if (Number.isFinite(tail[1].expiresAt) && tail[1].expiresAt <= nowSec) reason = 'reservation-expired-unconsumed';
    else reason = 'reservation-live-unconsumed';
  }
  return { stalled: count >= threshold, count, threshold, reason, last };
}

/** Gate the next decompose promotion before it creates another reservation. */
export function gateDecomposeReservation(issue, {
  readComments,
  defer,
  log = console.log,
  since = DECOMPOSE_STALL_COUNT_SINCE,
  threshold = DECOMPOSE_STALL_THRESHOLD,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const num = issue.number;
  let comments = null;
  try {
    comments = readComments(num);
  } catch {
    comments = null;
  }
  if (!Array.isArray(comments)) {
    log(`::warning::decompose-stall: commenti di #${num} non leggibili → conteggio reservation saltato in questo giro.`);
    return { proceed: true, decision: null, deferred: false };
  }
  const decision = decomposeStallDecision(decomposeLeaseEvents(comments), {
    since,
    threshold,
    resetAt: latestDecomposeStalledAt(comments),
    nowSec,
  });
  if (!decision.stalled) return { proceed: true, decision, deferred: false };
  log(`::error::Stadio decompose: ${decision.count} reservation consecutive senza consumo — #${num} dal ${since} senza consumed (soglia ${threshold}); ultima ${decision.last?.reservedAt || '?'} → ${decision.reason}. Nessuna nuova reservation.`);
  const note = [
    DECOMPOSE_STALLED_MARKER,
    `🛑 **Stadio decompose fermo (zero-Claude): ${decision.count} reservation \`issue-decompose\` consecutive senza consumo.**`,
    '',
    `Il drainer ha prenotato il lease per questa issue ${decision.count} volte dal ${since} e \`issue-decompose.yml\` non lo ha mai consumato. Ultima reservation ${decision.last?.reservedAt || '?'} (\`${decision.last?.token || '?'}\`), stato finale \`${decision.last?.state || '?'}\` → \`${decision.reason}\`.`,
    '',
    `Non prenoto una ${decision.count + 1}ª reservation: la issue esce dalla coda (\`fu-parked\` + \`automation-deferred\`). Il conteggio riparte da zero dopo questo marker quando la issue torna in coda.`,
  ].join('\n');
  let deferred = false;
  try {
    deferred = defer(num, note) === true;
  } catch (error) {
    log(`::warning::decompose-stall: defer di #${num} fallito: ${String(error).slice(0, 120)}`);
  }
  return { proceed: false, decision, deferred };
}

/**
 * La issue può entrare nello stadio di decomposizione? Pura (solo label) →
 * testabile. Esclude i padri già decomposti (`decomposed:1`), le figlie
 * (`from-decompose`, atomiche by-construction), chi è già dentro lo stadio, e
 * chi è già stato triagiato `already-resolved` da un run decompose precedente
 * (`maybe-resolved`, applicata da `check-issue-already-resolved.mjs` /
 * `reconcile-followups.mjs`) — altrimenti la rimozione di `agent:decompose`
 * che accompagna quell'esito la rende di nuovo eleggibile al giro successivo
 * (#6275: re-queue infinito).
 * Esclude anche chi ha già bruciato il suo unico ri-armo (`decompose-retried`):
 * il park del RESCUE più sotto lascia `fu-parked` + `automation-deferred` +
 * `decompose-retried` e TOGLIE `agent:decompose`, quindi senza questa clausola
 * la issue parcheggiata torna eleggibile e il bound «ri-arma UNA volta, alla
 * seconda morte park» diventa illimitato: ogni giro brucia una run di scorporo
 * sulla stessa issue troppo grande. La label non viene mai rimossa, per cui
 * l'esclusione è definitiva by-construction (#7280).
 * NON esclude `needs-human`: i call-site di routing agiscono PRIMA che quel
 * label venga applicato, e un'issue grande già marcata a mano resta comunque
 * decomponibile se qualcuno la ri-accoda.
 * @param {{labels?: Array<{name:string}>}} iss
 */
export function isDecomposeEligible(iss) {
  const ls = names(iss);
  return !hasActiveAgentClaim(iss)
    && !ls.includes(LBL_DECOMPOSED) && !ls.includes(LBL_FROM_DECOMP)
    && !ls.includes(LBL_DECOMP_QUEUED) && !ls.includes(LBL_DECOMP)
    && !ls.includes(LBL_MAYBE_RESOLVED) && !ls.includes(LBL_DECOMP_RETRIED);
}

/**
 * Un padre già decomposto (`decomposed:1`) è un TRACKER, non lavoro del fixer.
 *
 * Dopo lo scorporo tutto lo scope vive nelle sub-issue dichiarate dal marker
 * `DECOMPOSED_INTO`, che entrano in coda da sole; il padre resta un tracker
 * fino a PARENT-CLOSE (figlie tutte chiuse) o PARENT-REARM (ricorrenza del
 * monitor dopo il marker). Promuoverlo direttamente verso `agent:fix` manda
 * un run Claude su una issue che NON ha lavoro proprio: l'agent legge il body,
 * trova gli item già delegati e non può che terminare senza PR — e implementarli
 * lì duplicherebbe le figlie. PARENT-REARM è diverso: rimuove prima il veto e
 * `agent:triaged`, poi lascia che sia il triage-sweep esistente a classificarlo.
 *
 * Misurato il 2026-09-04 su #7340 (`decomposed:1` + `agent:fix` + `fu-attempt:1`,
 * scorporata la sera prima in #7382-#7386): nello stesso istante altri tre
 * padri decomposti — #7375 #7345 #7343 — portavano `agent:fix`, cioè quattro
 * run da ~1M token in coda su altrettanti tracker. Il giro si chiude da sé: la
 * run senza PR non lascia verdetto → il RESCUE la ri-accoda (`isQueueManaged`
 * è vero per una follow-up, decomposta o no) → il DRAIN la ripromuove, fino a
 * `fu-parked` (la coda dei parcheggiati sopra è piena di padri arrivati così).
 *
 * L'invariante esisteva già a valle — AGE-OUT e VERDICT-EXIT escludono
 * `decomposed:1` da sempre — ma non nei due punti che alimentano il fixer.
 * Pura (solo label) → testabile.
 * @param {{labels?: Array<{name:string}>}} iss
 */
export function isDecomposedParent(iss) {
  return names(iss).includes(LBL_DECOMPOSED);
}

// `decomposedChildNumbers` (l'ULTIMO marker `DECOMPOSED_INTO` vince) vive in
// `./lib/parent-close-recurrence.mjs` ed è ri-esportata qui per i chiamanti
// esistenti: `decompose-route-check.mjs` la importa dal modulo puro senza
// trascinare il grafo di import del drainer nel job `decompose`.
export { decomposedChildNumbers };

// Age-out close: il post-merge-followup apre 1 follow-up per PR mergiata e
// NESSUN workflow le chiude mai → ratchet monotòno (osservate 41 aperte). Un
// follow-up vecchio, inattivo e NON in lavorazione (né agent:fix né
// agent:fix-queued) non verrà mai drenato: chiudilo (riapribile se ricorre). I
// `fu-parked` (tentativi esauriti) sono i candidati principali. Drain, non
// perdita: commento esplicito + reversibile. 0 disabilita.
const AGEOUT_DAYS = intFromEnv('FOLLOWUP_AGEOUT_DAYS', 10);
const AGEOUT_INACTIVE_DAYS = intFromEnv('FOLLOWUP_AGEOUT_INACTIVE_DAYS', 7);
const AGEOUT_MAX_PER_RUN = intFromEnv('FOLLOWUP_AGEOUT_MAX_PER_RUN', 20);
// Cap dello stadio VERDICT-EXIT. Ogni item costa una lettura commenti + una
// coppia comment/close o una edit: con 87 parked e un budget di run di ~277s
// leggerli tutti a ogni tick non ci sta. Il cap è alto perché lo stadio è
// TERMINALE — ciò che tocca esce dal pool e non torna, quindi il backlog si
// drena e non si ripresenta al tick dopo, a differenza di uno stadio che
// ri-valuta sempre lo stesso insieme.
const VERDICT_EXIT_MAX_PER_RUN = intFromEnv('FOLLOWUP_VERDICT_EXIT_MAX_PER_RUN', 12);
// Interruttore gemello di `NO_AUTOCLOSE` in reconcile-followups.mjs: degrada la
// chiusura di `already-fixed` a `maybe-resolved` + commento.
const VERDICT_EXIT_NO_AUTOCLOSE = process.env.FOLLOWUP_NO_AUTOCLOSE === '1' || process.env.NO_AUTOCLOSE === '1';
const LBL_RESOLVED_AUTO = 'fu-resolved-auto';
// Marker dell'UNPARK-NO-VERDICT (vedi lo stadio VERDICT-EXIT): dice «questa
// issue è già stata ri-accodata una volta perché non aveva alcun verdetto».
// Serve a rendere quel passo idempotente — senza, una issue che tornasse
// parked-senza-verdetto rientrerebbe in coda a ogni tick, per sempre.
const LBL_UNPARKED = 'fu-unparked';
// La guardia dell'idempotenza NON e' un match esatto su `LBL_UNPARKED`, ed e' la
// differenza fra un passo idempotente e un livelock silenzioso (review #7497,
// 🟡 L390). La label si chiamava `fu-unparked:1`: forma `nome:N` dei contatori
// `fu-attempt:N`, ma letterale fisso — chi la leggesse come contatore e scrivesse
// `fu-unparked:2` farebbe fallire un `includes()` esatto, e la issue rientrerebbe
// in coda a ogni tick per sempre. Il nome perde il suffisso e la guardia accetta
// comunque le due forme, cosi' le issue etichettate `fu-unparked:1` nella
// finestra fra il merge di #7497 e questa fix restano riconosciute.
const UNPARKED_RE = /^fu-unparked(?::\d+)?$/;
const isUnparkedOnce = (iss) => names(iss).some((n) => UNPARKED_RE.test(n));
let unparkLabelEnsured = false;
export const MAX_LABEL_DESCRIPTION_LENGTH = 100;
export const UNPARKED_LABEL_DESCRIPTION = 'Ri-accodata dal drainer: addebito falso (nessun verdetto o consegna letta come run morta)';
// Quante candidate all'age-out possono essere rivalutate sull'ultimo evento
// significativo in una run. Stesso modello del cap del PARKED-RETRY, e stesso
// motivo: la lettura commenti è l'unica parte cara del passo.
// 25 copre con margine le 19 candidate `età ≥ AGEOUT_DAYS` misurate sul sito il
// 2026-08-23 (112 aperte: 80 più giovani di 10gg, 6 non queue-managed, 6
// tracker, 1 in lavorazione). Il tetto vero resta comunque il `budget` di run,
// che questo passo condivide col PARKED-RETRY più sotto: a 3s per lettura sono
// ~75s per ciascuno dei due su ~275s utilizzabili, quindi nessuno dei due può
// affamare l'altro ai default. L'eccedenza è dichiarata nel log e rivalutata al
// tick successivo (AGENTS.md "no silent cap").
const AGEOUT_COMMENT_SCAN_MAX = intFromEnv('FOLLOWUP_AGEOUT_COMMENT_SCAN_MAX', 25);
// Periodo della finestra rotante (vedi `scanWindowOffset`). 20 minuti = la
// cadenza del cron di `followup-drainer.yml`, così un tick del cron corrisponde
// a uno spostamento della finestra. Eventuali dispatch manuali nello stesso
// periodo cadono nello stesso bucket e riusano lo stesso offset: è voluto,
// altrimenti una raffica di retry sfoglierebbe il pool senza che passi tempo
// vero.
const SCAN_ROTATION_PERIOD_MS = intFromEnv('FOLLOWUP_SCAN_ROTATION_MS', 20 * 60_000);

// Esiti FIX_OUTCOME (contratto ISSUES.md: il fixer chiude ogni run con
// `<!-- FIX_OUTCOME: <code> -->`) DETERMINISTICI: rieseguire il fixer sullo
// stesso body riprodurrebbe identico verdetto → re-queue = solo quota Claude
// bruciata a vuoto. Root cause #1478 (no-root-cause ×6/14gg): il rescue qui
// sotto vedeva «agent:fix vecchio senza PR» e ri-accodava, ma un'ABORT pulita
// (root cause assente, capability/scope mancante, giudizio umano, già risolto)
// NON è una run morta da ri-tentare — è un verdetto fermo. Park subito invece
// di consumare i tentativi residui (3 run identiche → 1). Esclusi di proposito:
// `overlap-skip`/`pr-already-open` (transienti: la PR bloccante può mergiare →
// ri-tentabile) e l'ASSENZA di marker (run crashata/max_turns davvero orfana →
// rescue normale). `pr-created` ha una strada sua (`DELIVERED`, sotto): non e'
// un verdetto fermo, e la premessa che lo teneva fuori da qui («`hasFixPR` lo
// intercetta prima») e' falsa appena la PR esce dallo stato `open`.
// `skip-duplicate-diagnosis` (#5288): stesso verdetto fermo di
// `blocked-workflows-scope`, da cui è stato separato solo per non far salire il
// bucket dell'harvester quando il guard FUNZIONA (vedi check-workflows-scope.mjs,
// "Two outcome codes, not one"). Deve restare qui: il Mode 2 che l'ha emesso è
// deterministico sul titolo, quindi ri-accodare la issue riprodurrebbe identico
// il verdetto bruciando tentativi. Ometterlo sarebbe una regressione silenziosa
// introdotta dalla sola rinomina del codice.
export const NON_RETRYABLE = new Set([
  'no-root-cause',
  'blocked-workflows-scope',
  'skip-duplicate-diagnosis',
  'blocked-admin-settings',
  'revenue-tracker-manual',
  'already-fixed',
]);

/**
 * Verdetti su cui il PRE-PASS deterministico di `needs-human`
 * (`needs-human-prepass.mjs`) NON può ri-accodare da solo: il riconoscimento di
 * famiglia dal titolo non li scavalca, e la issue resta al giudizio dello sweep
 * settimanale.
 *
 * `max-turns` non sta in `NON_RETRYABLE` — e non deve starci: qui sotto ha una
 * sua strada (DECOMPOSE-ROUTE), perché un budget di turni esaurito descrive una
 * issue *troppo grande per una run*, non un verdetto fermo. Ma per il pre-pass
 * la conseguenza è identica a quella misurata su #5608: ri-accodarla **senza
 * che nulla sia cambiato** riproduce lo stesso esito allo stesso costo.
 *
 * Misurato sull'escalation #7307 (bucket `fix-outcome:max-turns`, 6 issue nella
 * finestra 14gg). Tutte e sei hanno lo stesso ciclo: morte `max-turns` con ZERO
 * file toccati → il drainer le parcheggia `fu-parked` + `automation-deferred` (path
 * `max-turns` non eleggibile alla decomposizione, riga ~2439) → vengono
 * ri-accodate → muoiono di nuovo. Chi le ha liberate però NON è lo stesso:
 *   • #7096 #7158 #7174 #7203 — lo sweep Claude (2026-09-04T08:36-08:37), che
 *     ha scritto una scheda nuova nel commento (file:line, il call site da
 *     aggiungere). Lì l'INPUT del fixer è cambiato: è la porta di rientro che
 *     VISION.md vuole, e resta aperta.
 *   • #7242 #7179 (`Crawler Failure: Run zurich` / `Run volg`) — questo
 *     pre-pass (2026-09-04T06:49), sul solo riconoscimento di famiglia, con
 *     NULLA cambiato dal verdetto. Sono le due che questa costante toglie.
 * Il pre-pass non sa scrivere una scheda; lo sweep sì. Quindi qui la regola è
 * «non riaprire una porta che non puoi accompagnare», non «chiudere l'uscita».
 */
// DERIVAZIONE, e il perché è una nota e non un elenco: questo insieme è
// `NON_RETRYABLE` più `max-turns`, ma i due criteri NON coincidono —
// `NON_RETRYABLE` è «il verdetto è fermo», questo è «lo stadio che legge non sa
// cambiare niente prima di rimettere in coda». Chi aggiunge un verdetto a
// `NON_RETRYABLE` lo aggiunge in silenzio anche qui, e nel pre-pass la
// conseguenza è più pesante: `automation-deferred` lì non ha altro drenaggio
// automatico oltre allo sweep settimanale. Se il verdetto che stai aggiungendo
// sopra è transiente, non appartiene a questo insieme: elencalo qui a mano
// invece di ereditarlo. (Nit della review su nanako#778.)
export const PREPASS_VERDICT_BEATS_FAMILY = new Set([...NON_RETRYABLE, 'max-turns']);

// `blocked-secrets` NON e' piu' qui, e la ragione e' una decisione del
// proprietario del 2026-08-24 (registro in DECISIONS.md): l'uso dei secret dal
// ciclo autonomo e' autorizzato in modo permanente. `issue-fix.yml` carica
// Remote Config prima del run, quindi la credenziale che il verdetto dichiarava
// mancante ORA c'e' — e un verdetto emesso prima di quella data descrive una
// configurazione che non esiste piu'.
//
// Toglierlo da `NON_RETRYABLE` e' cio' che rende quelle issue ri-tentabili
// invece di terminali: 5 sul sito al momento della decisione (#5999 PostHog,
// #5964 alias di locale, #5953 campaign goal, #5824 token legacy, #5429
// copertura professioni), tutte parcheggiate su un blocco che era una scelta di
// configurazione e non una capacita' mancante.
//
// Il verdetto resta nel VOCABOLARIO, e deve: se la mappa `RC_TO_ENV` non porta
// un parametro, chi lo legge trova `undefined` per quanto sia impostato in
// Remote Config — e allora `blocked-secrets` e' la diagnosi giusta, con il nome
// della variabile. Quello e' un difetto della mappa, ri-tentabile appena e'
// riparata, non uno stato assorbente.

// --- USCITA TERMINALE PER VERDETTO (misurato 2026-08-24) ---------------------
// `NON_RETRYABLE` dice soltanto «non ri-accodare»: la issue resta `fu-parked` e
// APERTA, e nessuno stadio la guarda più. È uno stato assorbente, e si misura:
//
//   Sul sito, 87 issue `fu-parked`. Verdetto dell'ultimo giro del fixer:
//   23 `already-fixed`, 15 `no-root-cause`, 11 `revenue-tracker-manual`,
//   5 `blocked-secrets`, 1 `blocked-workflows-scope` — 55 su 87 con un verdetto
//   NON_RETRYABLE, cioè con una diagnosi già pagata e nessuna uscita.
//   Sul corpus, 44 parked: 9 `no-root-cause`, 8 `blocked-workflows-scope`,
//   7 `already-fixed`, 4 `blocked-admin-settings` → 28 su 44.
//
// Peggio: il PARKED-RETRY non legge il verdetto (`isReparkableCandidate` guarda
// solo le label), quindi spende la sua UNICA generazione proprio su queste. Le 8
// issue del sito che portano `fu-reparked:1` hanno TUTTE un verdetto
// NON_RETRYABLE (4 `already-fixed`, 2 `no-root-cause`, 2 `blocked-secrets`):
// 8 su 8, non una parte. Verificato su #6020 il 2026-08-24: parcheggiata il
// 08-19 con `no-root-cause`, ri-accodata dal retry alle 01:26, promossa, una run
// Claude INTERA fino alle 02:35, stesso `no-root-cause`, ri-parcheggiata con la
// generazione bruciata. Un verdetto deterministico ri-derivato al prezzo pieno.
//
// Questo stadio dà a ogni verdetto NON_RETRYABLE l'uscita che gli manca, e lo fa
// PRIMA del parked-retry così il pool che il retry vede è già ripulito:
//
//   `already-fixed`  → CHIUSA. È il verdetto «sono andato a guardare e il
//                      difetto non c'è più»: più forte del token-match con cui
//                      `reconcile-followups.mjs` già auto-chiude. Reversibile —
//                      il monitor che l'ha aperta riapre alla ricorrenza.
//   gli altri        → `automation-deferred`. Sono capability non disponibili,
//                      scope workflows/admin, o una causa che il fixer non ha
//                      trovato: nessuno si sblocca ri-provando alla cieca. Lo
//                      sweep del lunedì riscrive l'input; `needs-human` resta
//                      riservato a una decisione del proprietario.
//
// `FOLLOWUP_NO_AUTOCLOSE=1` degrada la chiusura a `maybe-resolved` + commento,
// stesso interruttore semantico di `NO_AUTOCLOSE` in reconcile-followups.mjs:
// serve a chi vuole l'osservabilità senza la mutazione.
export const VERDICT_ESCALATE = new Set([
  'no-root-cause',
  'blocked-workflows-scope',
  'skip-duplicate-diagnosis',
  'blocked-admin-settings',
  'revenue-tracker-manual',
]);

/**
 * Uscita terminale per una issue parcheggiata, dal solo verdetto. Pura → testabile.
 *
 * Fail-safe in DUE direzioni, entrambe volute:
 * - `hasPR: true` → `none`. Una PR fix aperta significa che il lavoro è in volo:
 *   il verdetto in coda è vecchio e chiudere o escalare qui ammazzerebbe una PR
 *   viva. Stessa guardia di `hasFixPR` nell'age-out.
 * - verdetto assente o non-NON_RETRYABLE → `none`. Un `null` è «non ho potuto
 *   leggere» oppure «run morta, ri-tentabile»: in entrambi i casi la issue resta
 *   dov'è e il parked-retry fa il suo lavoro. Non si inventa un'uscita da
 *   un'assenza di informazione.
 *
 * @param {string|null} outcome ultimo FIX_OUTCOME, o null
 * @param {{hasPR?: boolean, noAutoclose?: boolean}} [opts]
 * @returns {{action: 'close'|'flag'|'escalate'|'none', reason: string}}
 */
export function verdictExitDecision(outcome, { hasPR = false, noAutoclose = false } = {}) {
  if (hasPR) return { action: 'none', reason: 'PR fix aperta: il lavoro è in volo' };
  if (!outcome) return { action: 'none', reason: 'nessun verdetto: ri-tentabile' };
  if (!NON_RETRYABLE.has(outcome)) return { action: 'none', reason: `verdetto ri-tentabile: ${outcome}` };
  if (outcome === 'already-fixed') {
    return noAutoclose
      ? { action: 'flag', reason: 'already-fixed, autoclose disattivato → solo maybe-resolved' }
      : { action: 'close', reason: 'already-fixed: difetto verificato assente' };
  }
  return { action: 'escalate', reason: `capacità/causa fuori dalla portata della CI: ${outcome}` };
}

// --- TRANSIZIONE A GRANA ITEM DEI BUCKET DAILY -------------------------------
// Il workflow assegna un solo item per run. Il drainer deve quindi consumare
// l'esito sullo stesso item prima di applicare un verdetto alla issue intera;
// altrimenti un `overlap-skip` può riaprire l'item sbagliato e un `pr-created`
// può chiudere il bucket senza prova di quale voce sia stata consegnata.
const DAILY_TRANSIENT_OUTCOMES = new Set(['overlap-skip', 'pr-already-open']);

/** Extract one unambiguous FU id from a fixer outcome comment. */
export function dailyOutcomeItemId(commentBody) {
  const source = typeof commentBody === 'object' && commentBody !== null
    ? String(commentBody.body || '')
    : String(commentBody || '');
  const itemIdRe = /\bFU-\d{4}-\d{2}-\d{2}-\d{3}\b/gi;
  const explicitIds = [...source.matchAll(/<!--\s*FOLLOWUP_ITEM:\s*(FU-\d{4}-\d{2}-\d{2}-\d{3})\s*-->/gi)]
    .map((match) => match[1].toUpperCase());
  const uniqueExplicit = [...new Set(explicitIds)];
  if (uniqueExplicit.length) return uniqueExplicit.length === 1 ? uniqueExplicit[0] : null;
  const firstParagraph = source.trim().split(/\n\s*\n/, 1)[0] || '';
  const ids = [...new Set([...firstParagraph.matchAll(itemIdRe)].map((match) => match[0].toUpperCase()))];
  return ids.length === 1 && FOLLOWUP_ITEM_ID_SINGLE_RE.test(ids[0]) ? ids[0] : null;
}

function dailyBucketRouting(body) {
  const items = parseFollowupItems(body || '');
  const nextItem = selectFirstOpenItem(body || '');
  if (nextItem) return { action: 'requeue', nextItem };
  if (items.length && items.every((entry) => entry.state === 'done')) {
    return { action: 'settled', nextItem: null };
  }
  return { action: 'blocked', nextItem: null };
}

/**
 * Apply one authenticated fixer outcome to exactly the attributed daily item.
 * The returned body is a proposal; the caller must compare it with a fresh
 * issue read immediately before writing it. This pure boundary is what keeps a
 * concurrent body edit from becoming a lost update.
 *
 * @param {{title?: string, body?: string}} issue
 * @param {string} outcome
 * @param {string|{body?: string}} outcomeCommentBody
 * @param {{verifiedMergedItemId?: string|null}} [options]
 */
export function dailyBucketOutcomeTransition(
  issue,
  outcome,
  outcomeCommentBody,
  { verifiedMergedItemId = null } = {},
) {
  const info = dailyBucketInfo(issue?.title || '');
  const isSupported = NON_RETRYABLE.has(outcome)
    || DAILY_TRANSIENT_OUTCOMES.has(outcome)
    || outcome === 'pr-created';
  if (!info || !isSupported) return { handled: false, action: 'not-applicable' };

  const validation = dailyBucketQueueDecision(issue);
  if (!validation.eligible && validation.reason !== 'no-open-item') {
    return { handled: true, action: 'invalid-bucket', reason: validation.reason };
  }

  const itemId = dailyOutcomeItemId(outcomeCommentBody);
  if (!itemId) {
    return { handled: true, action: 'unattributed', reason: 'outcome senza un solo FU stabile' };
  }

  const items = parseFollowupItems(issue?.body || '');
  const item = items.find((candidate) => candidate.id?.toUpperCase() === itemId);
  if (!item || !item.state) {
    return { handled: true, action: 'item-missing', itemId, nextItem: null };
  }

  if (outcome === 'pr-created'
    && String(verifiedMergedItemId || '').toUpperCase() !== itemId) {
    return { handled: true, action: 'awaiting-merged-pr', itemId, nextItem: item };
  }

  if (DAILY_TRANSIENT_OUTCOMES.has(outcome)) {
    if (!validation.item || validation.item.id?.toUpperCase() !== itemId) {
      return { handled: true, action: 'stale-attribution', itemId, nextItem: validation.item || null };
    }
    return {
      handled: true,
      action: 'retry',
      itemId,
      state: item.state,
      body: String(issue?.body || ''),
      nextItem: item,
      changed: false,
    };
  }

  if (item.state !== 'open' && item.state !== 'in-progress') {
    const routing = dailyBucketRouting(issue?.body || '');
    return {
      handled: true,
      action: 'outcome-consumed',
      itemId,
      state: item.state,
      nextItem: routing.nextItem,
      reconcileAction: routing.action,
    };
  }

  if (outcome !== 'pr-created'
    && validation.item
    && validation.item.id?.toUpperCase() !== itemId) {
    return { handled: true, action: 'stale-attribution', itemId, nextItem: validation.item };
  }

  const state = outcome === 'already-fixed' || outcome === 'pr-created' ? 'done' : 'blocked';
  const body = updateFollowupItemState(issue?.body || '', itemId, state);
  if (body === null) {
    return { handled: true, action: 'item-uneditable', itemId, nextItem: item };
  }
  const routing = dailyBucketRouting(body);
  return {
    handled: true,
    ...routing,
    itemId,
    state,
    body,
    changed: body !== String(issue?.body || ''),
    consumed: false,
  };
}

// --- VERDETTO A GRANA ITEM SUI BUCKET GIORNALIERI ----------------------------
// Su un bucket `follow-up(daily:…)` l'ultimo `FIX_OUTCOME` riguarda UN item, non
// la issue. Quando `route-already-fixed.mjs` lo ha gia' scritto sull'item
// (`FU_ITEM_EVIDENCE` / `FU_ITEM_BLOCKED` dopo il verdetto, `State: blocked` nel
// corpo), rileggerlo come verdetto del bucket parcheggiava, flaggava
// `maybe-resolved` o differiva l'INTERA issue, e gli item successivi non
// venivano mai raggiunti: la issue 8334 portava `fu-attempt:3` + `fu-parked` +
// `maybe-resolved` insieme, e 5 bucket giornalieri erano `fu-parked`.
//
// «Coperto» significa soltanto «non fermare il resto del bucket per questo
// verdetto»: NON e' una prova di chiusura, e nessun ramo lo usa per chiudere.
// `FU_ITEM_ATTEMPT` da solo non copre: registra il tentativo, non l'esito
// sull'item. Senza marker di autore fidato DOPO il verdetto nulla cambia
// (fail-closed): il verdetto vale per il bucket come prima.

/** Commento GraphQL o REST nella forma che leggono `parseItemMarkers` e
 * `isTrustedAuthor` (`createdAt`, `author.login`, `authorAssociation`). Su REST
 * `user.type` e' autoritativo: un utente non-bot con un login da bot perde il
 * login, e resta solo la sua associazione al repository. */
function markerCommentShape(comment) {
  const restType = comment?.user?.type;
  const login = restType && String(restType).toLowerCase() !== 'bot'
    ? ''
    : (comment?.author?.login ?? comment?.user?.login ?? '');
  return {
    body: comment?.body,
    createdAt: comment?.createdAt ?? comment?.created_at ?? null,
    author: { login },
    authorAssociation: comment?.authorAssociation ?? comment?.author_association ?? '',
  };
}

/** Autore fidato per un marker `FU_ITEM_*`: lo stesso predicato con cui
 * `route-already-fixed.mjs` legge i marker, esteso alla forma REST. */
export function isTrustedMarkerAuthor(comment) {
  return isTrustedAuthor(markerCommentShape(comment));
}

const ITEM_VERDICT_COVER_TYPES = new Set(['evidence', 'blocked']);

/**
 * Il verdetto dell'issue e se un marker d'item lo ha gia' consumato. Pura.
 * - issue non giornaliera, nessun verdetto o nessun predicato di fiducia →
 *   `covered: false` (l'ultimo `FIX_OUTCOME`, come `latestFixOutcomeFromComments`);
 * - bucket giornaliero → `covered: true` se un commento di autore fidato
 *   SUCCESSIVO al commento del verdetto (per `createdAt`; a parita' di secondo,
 *   per posizione) porta `FU_ITEM_EVIDENCE` o `FU_ITEM_BLOCKED`, E il bucket ha
 *   ancora un item `open` (`hasOpenItem`). Senza un item da lavorare «il resto
 *   del bucket» non esiste: il verdetto torna a valere per la issue (park /
 *   flag `maybe-resolved` come prima), invece di rimettere in coda un bucket
 *   che il DRAIN salterebbe a ogni tick come `no-open-item`. `hasOpenItem`
 *   assente → `false` (fail-closed).
 *
 * @param {Array<object>} comments forma GraphQL o REST
 * @param {{isDailyBucket?: boolean, hasOpenItem?: boolean, isTrusted?: (comment: object) => boolean}} [options]
 * @returns {{outcome: string|null, covered: boolean, marker: {type: string, item: string}|null}}
 */
export function bucketVerdictCoverage(comments, { isDailyBucket = false, hasOpenItem = false, isTrusted } = {}) {
  const list = Array.isArray(comments) ? comments : [];
  const latest = latestFixOutcomeEntryFromComments(list);
  const uncovered = { outcome: latest.outcome, covered: false, marker: null };
  if (!latest.outcome || !isDailyBucket || hasOpenItem !== true || typeof isTrusted !== 'function') return uncovered;
  // Il commento del verdetto: l'ultimo con lo stesso esito e lo stesso istante,
  // cioe' quello che `latestFixOutcomeEntryFromComments` sceglie (`>=`).
  let verdictIndex = -1;
  list.forEach((comment, index) => {
    const entry = latestFixOutcomeEntryFromComments([comment]);
    if (entry.outcome === latest.outcome && entry.at === latest.at) verdictIndex = index;
  });
  for (let index = 0; index < list.length; index++) {
    const shaped = markerCommentShape(list[index]);
    const at = Date.parse(String(shaped.createdAt ?? ''));
    if (!Number.isFinite(at)) continue;
    if (at < latest.at || (at === latest.at && index <= verdictIndex)) continue;
    const marker = parseItemMarkers([shaped], { isTrusted })
      .find((candidate) => ITEM_VERDICT_COVER_TYPES.has(candidate.type));
    if (marker) return { outcome: latest.outcome, covered: true, marker: { type: marker.type, item: marker.item } };
  }
  return uncovered;
}

/**
 * Verdetto con cui uno stadio decide se parcheggiare, differire, flaggare o
 * saltare un'issue. Issue non giornaliera → l'ultimo `FIX_OUTCOME` (come
 * prima); bucket giornaliero → `null` se il verdetto e' gia' scritto sull'item
 * (vedi `bucketVerdictCoverage`), altrimenti l'ultimo `FIX_OUTCOME`. Pura.
 *
 * @param {Array<object>} comments forma GraphQL o REST
 * @param {{isDailyBucket?: boolean, hasOpenItem?: boolean, isTrusted?: (comment: object) => boolean}} [options]
 * @returns {string|null}
 */
export function effectiveIssueVerdict(comments, options = {}) {
  const coverage = bucketVerdictCoverage(comments, options);
  return coverage.covered ? null : coverage.outcome;
}

// Esiti ZERO-WORK: la run è morta PRIMA che l'agent leggesse la issue, quindi
// non ha prodotto alcuna informazione — né un fix, né un verdetto, né una
// diagnosi. Sono l'esatto opposto sia di NON_RETRYABLE (verdetto fermo → park)
// sia di una run crashata a metà lavoro (→ rescue con tentativo consumato):
// qui la issue è INTATTA e va rimessa in coda **senza consumare un tentativo**.
//
// Root cause (misurata 2026-08-05 sui log di tutte e 61 le run fallite di
// issue-fix nella finestra 7gg 2026-07-29 → 08-05): 60 sono HTTP 429 con
// `num_turns: 1` e `total_cost_usd: 0`. Il payload di un 429 ha
// `"subtype": "success"` con `is_error: true`, quindi il vecchio step
// subtype-gated di issue-fix.yml non emetteva marker granulare; restava il
// backstop `no-pr-unspecified`, che questo file scarta di proposito
// (BACKSTOP_MARKER) → `latestFixOutcome()` null → «run davvero morta,
// ri-tentabile» → `fu-attempt`++ → ri-promossa contro la stessa quota ancora
// esaurita → altri due 429 → `fu-attempt:3` → `fu-parked` → e, da parked, l'age-out
// close la chiudeva «not planned» dopo 10 giorni. Osservato su #5008 #5004
// #5001 #4974: issue mai lette da nessun agent, uscite dal loop autonomo per
// esaurimento di una quota che non aveva niente a che vedere con loro.
//
// Questo è lo stato assorbente lato fixer, gemello di quello del grafo di
// recupero PR fixato in #5099: un verdetto che nessun predicato copriva.
export const ZERO_WORK = new Set(['rate-limited']);

// Esiti DELIVERED: la run è arrivata IN FONDO e ha consegnato una PR. È il
// percorso di SUCCESSO del fixer, e fino a qui nessun predicato lo copriva.
//
// L'assunzione che lo escludeva è scritta due blocchi più su — «`pr-created`
// non arriva qui: `hasFixPR` lo intercetta prima» — ed è falsa appena la PR
// esce dallo stato `open`: `hasFixPR` interroga `gh pr list --state open`
// (riga ~1643), quindi al merge torna `false`. Se la issue è ancora aperta —
// ed è il caso NORMALE, non l'eccezione: ISSUES.md impone `Refs #<n>` e non
// `Closes` sia per le issue aggregate sia per i fix provabili solo da una run
// su `main` (`awaiting-production-proof`) — il rescue la vede come
// «`agent:fix` vecchio, nessuna PR, nessun verdetto utile» e cade nel ramo
// finale, che il commento accanto descrive come «run davvero morta, nessun
// verdetto»: ri-accodata **consumando un tentativo**.
//
// Misurato su #733 (corpus, 2026-09-05): due cicli consecutivi conclusi con
// `pr-created` e PR MERGIATA (#772 il 09-04T09:56, #906 il 09-05T12:54), e
// dopo ciascuno un RE-QUEUE con `fu-attempt`++ — 09-04T10:32 → `fu-attempt:1`,
// 09-05T13:13 → `fu-attempt:2`. Al terzo ciclo riuscito la issue tocca
// `MAX_ATTEMPTS` e viene parcheggiata `fu-parked`, cioè esce dalla coda per
// aver funzionato tre volte. Il contatore dei tentativi misura i FALLIMENTI:
// spenderlo su una consegna riuscita è la stessa confusione già corretta per
// ZERO_WORK («un tentativo si consuma quando l'agent PROVA»), un passo più in
// là — qui l'agent ha provato E consegnato.
//
// Ri-accodare senza consumare tentativi non è un loop aperto: il ciclo
// successivo o trova l'item seguente (altra PR, altro `pr-created`) o non
// trova più niente da fare ed emette `already-fixed`/`no-root-cause`, che sono
// `NON_RETRYABLE` → park. Il bound è il verdetto del fixer, non il contatore.
//
// ATTENZIONE: questo insieme NON basta da solo a riconoscere la consegna. Sia
// il marker sia «nessuna PR aperta» sono stati PERSISTENTI della issue —
// il primo sopravvive a ogni run successiva, il secondo non distingue il merge
// dalla chiusura senza merge. Il ramo va sempre qualificato con
// `isDeliveredThisRun`, che lo scopa alla run corrente (promozione → marker →
// merge) e restituisce il caso alla strada a tentativo consumato quando una
// delle tre condizioni manca.
export const DELIVERED = new Set(['pr-created']);

/** Finestra entro cui `labeled agent:fix` e `unlabeled agent:fix-queued` si
 * leggono come UNA sola `gh issue edit` — quella con cui il DRAIN promuove
 * (`edit(cand, { add: [LBL_FIX], remove: [LBL_QUEUED] })`). GitHub scrive i due
 * eventi con lo stesso secondo, ma i `created_at` hanno granularità al secondo
 * e l'ordine fra i due non è garantito: 120s è largo abbastanza da non perdere
 * mai una promozione del drainer, e stretto abbastanza da non catturare un
 * re-queue precedente (il giro minimo del drainer è il suo cron). */
export const PROMOTION_PAIR_WINDOW_SEC = intFromEnv('FOLLOWUP_PROMOTION_PAIR_WINDOW_SEC', 120);

/** Timestamp (epoch ms) dell'ULTIMA aggiunta di `label` nella timeline eventi
 * di una issue, o null se non compare. Pura → testabile.
 * `event === 'labeled'` (REST `issues/N/events`); i `created_at` illeggibili
 * vengono ignorati, non azzerati.
 * @param {Array<{event?: string, label?: {name?: string}, created_at?: string, createdAt?: string}>} events
 */
export function lastLabelEventAt(events, label) {
  let latest = null;
  for (const e of events || []) {
    if (e?.event !== 'labeled') continue;
    if (String(e?.label?.name || '') !== label) continue;
    const at = Date.parse(e?.created_at ?? e?.createdAt);
    if (Number.isNaN(at)) continue;
    if (latest === null || at >= latest) latest = at;
  }
  return latest;
}

/**
 * ULTIMA promozione `agent:fix` di una issue, CON l'attribuzione del writer:
 * `{ at, byDrainer }`. Pura → testabile.
 *
 * `agent:fix` non ha un solo writer. Oltre al DRAIN la scrivono
 * `scripts/ci/triage-sweep.mjs` (route diretta dei crawler) e
 * `.github/workflows/recycle-stale-prs.yml` (remove + add per riciclare una PR
 * ferma). Una loro scrittura sposta `promotedAt` DOPO il marker e il merge
 * della consegna appena avvenuta, quindi `isDeliveredThisRun` legge falso e la
 * consegna riuscita consuma un tentativo: è il sintomo di #733 che si riapre.
 * Il comportamento è fail-closed — bounded, mai un loop gratuito — ma è anche
 * SILENZIOSO, e un bug già pagato una volta non deve poter tornare senza
 * lasciare traccia nei log.
 *
 * L'attribuzione non può passare dall'attore (tutti e tre scrivono col PAT del
 * progetto, quindi il login è lo stesso): passa dalla FORMA della scrittura. Il
 * DRAIN promuove con una sola `gh issue edit` che aggiunge `agent:fix` e toglie
 * `agent:fix-queued`; gli altri due writer non hanno mai `agent:fix-queued` da
 * togliere. La coppia di eventi ravvicinati è quindi la firma del drainer, e
 * la sua assenza dice «questa promozione l'ha scritta qualcun altro».
 *
 * Solo osservabilità: `at` resta l'ultimo evento `labeled`, identico a prima,
 * perché una promozione concorrente FA partire una run vera e quel fail-closed
 * è il comportamento corretto. Ciò che cambia è che ora si vede.
 *
 * @param {Array<{event?: string, label?: {name?: string}, created_at?: string, createdAt?: string}>} events
 * @param {{windowSec?: number}} [opts]
 * @returns {{at: number|null, byDrainer: boolean}}
 */
export function lastFixPromotion(events, { windowSec = PROMOTION_PAIR_WINDOW_SEC } = {}) {
  const at = lastLabelEventAt(events, LBL_FIX);
  if (at === null) return { at: null, byDrainer: false };
  for (const e of events || []) {
    if (e?.event !== 'unlabeled') continue;
    if (String(e?.label?.name || '') !== LBL_QUEUED) continue;
    const t = Date.parse(e?.created_at ?? e?.createdAt);
    if (Number.isNaN(t)) continue;
    if (Math.abs(t - at) <= windowSec * 1000) return { at, byDrainer: true };
  }
  return { at, byDrainer: false };
}

/**
 * Una consegna reale sta per essere letta come run morta a causa di una
 * ri-etichettatura CONCORRENTE di `agent:fix`? Pura → testabile.
 *
 * Vera solo quando tutte e quattro valgono: c'è un marker DELIVERED, c'è un
 * merge, entrambi PRECEDONO la promozione (quindi `isDeliveredThisRun` è
 * falso), e la promozione NON porta la firma del drainer. Le prime tre da sole
 * descrivono anche il caso NORMALE — ciclo precedente consegnato, drainer
 * ri-accodato, run successiva morta senza verdetto — che un tentativo lo deve
 * consumare davvero e non va segnalato come anomalia: è `byDrainer` a
 * separarli.
 *
 * @param {{outcome: string|null, outcomeAt: number|null, mergedAt: number|null, promotion: {at: number|null, byDrainer: boolean}}} args
 */
export function isConcurrentRepromotion({ outcome, outcomeAt, mergedAt, promotion } = {}) {
  const at = promotion?.at ?? null;
  if (!outcome || !DELIVERED.has(outcome)) return false;
  if (!Number.isFinite(at)) return false;
  if (promotion?.byDrainer) return false;
  if (!Number.isFinite(outcomeAt) || outcomeAt >= at) return false;
  if (!Number.isFinite(mergedAt) || mergedAt >= at) return false;
  return true;
}

/**
 * Il ramo DELIVERED vale per la run CORRENTE? Pura → testabile.
 *
 * `DELIVERED` non può leggersi su `outcome` + «nessuna PR aperta» soli: sono
 * entrambi stati PERSISTENTI della issue. Il marker sopravvive a ogni run
 * successiva, e `hasFixPR` interroga `--state open`, quindi «nessuna PR aperta»
 * copre allo stesso modo il MERGE e la chiusura SENZA merge. Presi così,
 * dopo la prima consegna ogni run morta su quella issue diventerebbe gratuita:
 * `fu-attempt` non salirebbe mai più e `park-attempts` — l'UNICA uscita dei
 * crawler, che non passano né dal parked-retry né dall'age-out — non si
 * raggiungerebbe mai. Tre condizioni, tutte necessarie:
 *
 *  1. `promotedAt` leggibile — è l'evento label `agent:fix` che apre la run
 *     corrente. Illeggibile (glitch gh) → NIENTE gratuità: si ricade sul ramo
 *     a tentativo consumato, che è il comportamento bounded pre-esistente.
 *  2. marker DELIVERED emesso DOPO quella promozione — un `pr-created` del
 *     ciclo precedente non è un verdetto di questa run. È esattamente la
 *     classe di run (crashata / cancellata in coda / mai partita) che un
 *     verdetto non lo emette per definizione: deve restare a tentativo
 *     consumato, o non ha più nessun bound di terminazione.
 *  3. una PR fix MERGIATA dopo la promozione — «nessuna PR aperta» da sola
 *     include la PR chiusa senza merge (rifiutata, superata, chiusa a mano),
 *     dove non è atterrato NIENTE: la premessa del ramo («la run ha
 *     consegnato, quindi il ciclo successivo è progresso») lì è falsa.
 *
 * Con le tre condizioni il bound dichiarato è vero: ogni re-queue gratuito
 * costa al ciclo successivo una NUOVA promozione, un NUOVO marker e un NUOVO
 * merge. Il bound è il verdetto del fixer, non il contatore.
 *
 * @param {{outcome: string|null, outcomeAt: number|null, mergedAt: number|null, promotedAt: number|null}} args
 */
export function isDeliveredThisRun({ outcome, outcomeAt, mergedAt, promotedAt } = {}) {
  if (!outcome || !DELIVERED.has(outcome)) return false;
  if (!Number.isFinite(promotedAt)) return false;
  if (!Number.isFinite(outcomeAt) || outcomeAt < promotedAt) return false;
  if (!Number.isFinite(mergedAt) || mergedAt < promotedAt) return false;
  return true;
}

/** Un verdetto persistente appartiene alla promozione corrente? Pura → testabile.
 * Senza entrambe le date la relazione non è dimostrabile: fail-closed, perché
 * un marker vecchio non deve parkare o recuperare una run appena riarmata. */
export function outcomeForCurrentPromotion({ outcome = null, outcomeAt = null, promotedAt = null } = {}) {
  if (!outcome) return null;
  if (!Number.isFinite(outcomeAt) || !Number.isFinite(promotedAt)) return null;
  return outcomeAt >= promotedAt ? outcome : null;
}

// --- WORKFLOW-SCOPE PRE-FLIGHT (escalation #1724) ---------------------------
// `fix-outcome:blocked-workflows-scope` ricorre 13×/14gg: ogni occorrenza è una
// follow-up DISTINTA il cui fix tocca file `.github/workflows/**`, che il token
// GitHub App di issue-fix NON può pushare (manca lo scope `workflows`). Il
// drainer parka già quel verdetto a posteriori (NON_RETRYABLE), ma solo DOPO che
// il primo run Claude ha bruciato ~1M token per scoprire il blocco. Questa
// pre-flight deterministica lo rileva PRIMA della promozione a agent:fix.
//
// Detection logic (WORKFLOW_PATH_RE/BARE_YML_RE/NON_WORKFLOW_YML/CODE_PATH_RE/
// detectWorkflowScoped) is shared with check-workflows-scope.mjs via
// ../lib/workflow-scope-detect.mjs — see that module's docstring for the
// bias-to-promote rationale and the #4437 false-positive-loop incident that
// motivated extracting it out of a hand-duplicated copy.

// --- MALFORMED-BODY & NETWORK-AUDIT PRE-FLIGHT (escalation #2291) -----------
// `fix-outcome:max-turns` ricorre ≥7×/14gg (dal 2026-06-02): due sottoclassi
// distinte emergono dai run esaminati che bruciano il budget DETERMINISTICAMENTE:
//
// 1. MALFORMED BODY (#2098-class): il body dell'issue è vuoto / stub ("test") o
//    è un'issue aggregata che manca del template FOLLOWUP.md (nessuna sezione
//    ## Origine / ### N. item). Il fixer non trova contesto, gira in tondo, muore.
//
// 2. NETWORK-AUDIT (#2224-class) — RIMOSSA il 2026-08-21: la premessa (fixer
//    confinato a `Bash(node:*)`, niente `curl`) è falsa dal 2026-07-02, quando
//    `--dangerously-skip-permissions` ha sostituito gli allowedTools scoped in
//    issue-fix.yml. Il detector parcheggiava con `automation-deferred` (tecnico)
//    issue perfettamente lavorabili.
//
// Pattern: pre-flight CONSERVATIVO (bias a PROMUOVERE) — stessa filosofia di
// detectWorkflowScoped. Park con `automation-deferred` per evitare ri-accodo (parked-retry
// loop) su issue strutturalmente non-fixabili dall'automazione CI.

/**
 * Conteggio di item dichiarato nel TITOLO di una follow-up aggregata
 * («N items deferred» / «N item deferito/i», template FOLLOWUP.md). È la stessa forma che
 * `issue-fix.yml` legge per accendere il circuit-breaker one-item
 * (`N=$(... grep -oiE '[0-9]+ items? deferred' ...)`, soglia N>=2): una sola
 * definizione qui, usata da `detectMalformedBody` e da
 * `detectWideScopeAggregate`, così le due letture non possono divergere.
 * `items?` opzionale: il titolo è LLM-generated e per N=1 dice «1 item».
 */
export const AGGREGATE_ITEMS_RE = /\b(\d+)\s+items?\s+(?:deferred|deferit[oi])\b/i;

/**
 * Vero se il body dell'issue è troppo corto/malformato per consentire al fixer
 * di operare senza bruciare turni in cerca di contesto inesistente. Pura → testabile.
 * @param {string} title
 * @param {string} body
 */
export function detectMalformedBody(title, body) {
  const b = String(body || '').trim();
  if (b.length < 50) return true; // empty or stub (e.g. "test")
  // Issue aggregata (N items deferred / N item deferito/i) senza struttura FOLLOWUP.md:
  // ## Origine / ## Item / ### N. assenti → post-merge-followup malformato.
  if (AGGREGATE_ITEMS_RE.test(String(title || ''))) {
    const hasStructure = /^##\s+(Origine|Item)\b/mi.test(b) || /^###\s+\d+\.\s/m.test(b);
    if (!hasStructure) return true;
  }
  return false;
}

// --- STARTUP FAILURE SU RAMO NON-MAIN PRE-FLIGHT (caso #20294-#20319) --------
// `scan-job-timeouts.mjs` apre «CI Failure (...)» con «Workflow failure senza
// job» quando una run termina `failure` senza job (startup failure). Se il
// `**Ref:**` è un ramo di PR (non `main`), la run appartiene a un ramo che può
// essere già chiuso/cancellato: nessuna patch al repository la risolve. Misurato
// il 2026-11-27 su #20319: label `agent:fix-queued` (00:02) → `agent:fix` (00:12)
// → `fu-attempt:1` (00:45) → `fu-attempt:2` (01:20) → `fu-attempt:3` +
// `fu-parked` + `automation-deferred` (02:00), tutto su un falso allarme del
// ramo `fix/issue-20183` (PR chiusa), per 26 issue gemelle. Park pre-promozione:
// nessun run del fixer, nessun tentativo consumato. Una startup failure su
// `main` resta lavorabile (è il caso reale di workflow rotto).
const STARTUP_FAILURE_BODY_RE = /Workflow failure senza job/i;
const STARTUP_FAILURE_REF_RE = /^\*\*Ref:\*\*[ \t]*`?([^\s`]+)`?[ \t]*$/m;

/**
 * Ref (ramo) di una issue «Workflow failure senza job» se NON è `main`,
 * altrimenti null (anche se il body non è di quella forma o il Ref manca:
 * bias a promuovere). Pura → testabile.
 * @param {string} body
 * @returns {string|null}
 */
export function detectBranchStartupFailure(body) {
  const text = String(body || '');
  if (!STARTUP_FAILURE_BODY_RE.test(text)) return null;
  const m = STARTUP_FAILURE_REF_RE.exec(text);
  if (!m) return null;
  const ref = m[1].replace(/^refs\/heads\//, '');
  return ref === 'main' ? null : ref;
}

// (detectExplicitNetworkAudit è stata rimossa il 2026-08-21 insieme al suo
// call-site: la premessa — fixer confinato a `Bash(node:*)` — è falsa dal
// 2026-07-02, quando `--dangerously-skip-permissions` ha sostituito gli
// allowedTools scoped in issue-fix.yml. Vedi il commento al posto del
// call-site nel DRAIN qui sotto.)

// --- EPIC-TRACKER PRE-FLIGHT (escalation #4517) -----------------------------
// `fix-outcome:revenue-tracker-manual` ricorre 10×/14gg (dal 2026-07-18): un
// batch di issue `[EPIC] ...` auto-filate da un audit esplorativo 3-agent
// delega l'intero scope implementativo a una sezione `## Sub-issues` che
// elenca sub-issue GIÀ aperte e GIÀ instradate nella propria coda
// `agent:fix-queued`/`agent:fix` indipendente. L'epic in sé non ha un
// target-file proprio da editare: ogni promozione a `agent:fix` fa fare a
// Claude la STESSA diagnosi (leggere le sub-issue, verificare che siano già in
// coda, controllare overlap-file) per arrivare sempre alla stessa conclusione
// — "nessuna azione di codice qui, tracker di coordinamento" — bruciando un
// run Claude completo per OGNI epic distinta (verificato live: #4459 #4462
// #4465 #4468 #4478, tutte filate lo stesso giorno con identico esito). La
// regola prosa (ISSUES.md categoria `tracker`: "piano umano multi-step") non
// preveniva la ricorrenza — questo detector la rende IMPOSSIBILE BY
// CONSTRUCTION: park pre-promozione, zero token Claude.
//
// CONSERVATIVO (bias a PROMUOVERE — un falso park ritarderebbe un fix
// legittimo): serve la combinazione ESATTA titolo `[EPIC] ...` + sezione
// `## Sub-issues` con ALMENO un riferimento `#N`. Un `[EPIC]` senza quella
// sezione (o con la sezione vuota) promuove normale — potrebbe comunque avere
// uno scope implementabile direttamente.
const SUB_ISSUES_HEADING_RE = /^##\s+Sub-issues\b/im;
const PROFESSION_CANTON_RESIDUAL_TITLE_RE =
  /^residuo\s+profession\w*\s*[×x]\s*canton\w*\b[\s\S]*\bgap\b[\s\S]*\bscomporre\b/i;
const PROFESSION_CANTON_RESIDUAL_HEADING_RE = /^##\s+Residuo snapshot da scomporre\s*$/im;
const PROFESSION_CANTON_RESIDUAL_ITEM_RE =
  /^\s*[-*]\s+([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\s+\(\d+\):\s+([A-Z][A-Z-]*(?:,\s*[A-Z][A-Z-]*)*)\s*$/gm;

/**
 * Estrae una sezione Markdown di livello 2 senza confondere i suoi bullet con
 * quelli della sezione successiva. I detector strutturali del drainer devono
 * leggere il contesto, non il primo elenco che assomiglia a un item.
 * @param {string} body
 * @param {RegExp} headingRe
 * @returns {string}
 */
function markdownSection(body, headingRe) {
  const text = String(body || '');
  const headingMatch = headingRe.exec(text);
  if (!headingMatch) return '';
  const afterHeading = text.slice(headingMatch.index + headingMatch[0].length);
  const nextHeadingIdx = afterHeading.search(/^##\s+/m);
  return nextHeadingIdx === -1 ? afterHeading : afterHeading.slice(0, nextHeadingIdx);
}

/** Testo della sezione `## Sub-issues` (fino alla prossima `##` o a fine body), o '' se assente. */
function subIssuesSection(body) {
  return markdownSection(body, SUB_ISSUES_HEADING_RE);
}

/**
 * Vero se l'issue è un epic di coordinamento che delega l'intero scope a
 * sub-issue già tracciate indipendentemente (titolo `[EPIC] ...` + sezione
 * `## Sub-issues` con ≥1 riferimento `#N`), quindi senza fix diretto da
 * promuovere. Pura → testabile.
 * @param {string} title
 * @param {string} body
 */
export function detectEpicTracker(title, body) {
  if (!/^\[EPIC\]/i.test(String(title || '').trim())) return false;
  return /#\d+/.test(subIssuesSection(body));
}

/**
 * Numeri delle sub-issue elencate nella sezione `## Sub-issues` del body
 * (usati solo per il commento di park — informativo). Pura → testabile.
 * @param {string} body
 * @returns {number[]}
 */
export function extractSubIssueNumbers(body) {
  const section = subIssuesSection(body);
  return [...new Set([...section.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];
}

// --- BACKLOG-TRACKER PRE-FLIGHT (escalation #5312/#5314/#5283) ---------------
// Stessa classe dell'epic-tracker sopra, altra forma: le issue di *handoff di
// sessione* ("Backlog dalla sessione …", "… il residuo") non descrivono UN
// difetto, elencano il lavoro residuo di una sessione — voci eterogenee (a
// volte già assegnate ad altre issue) che non hanno una root cause comune né un
// target-file comune. Promuoverle a `agent:fix` non può che finire in un fix
// parziale o in un abort: il fixer sceglie una voce delle N, o gira finché non
// esaurisce i turni. Osservato su #5312 (8 voci), #5314 (7), #5283 (13), tutte
// già `fu-parked` DOPO aver bruciato i tentativi invece che prima.
//
// Perché QUI e non in `classify-issue.mjs`: una categoria `backlog` instradata
// a `route:'none'` escluderebbe a monte dal routing, che è esattamente ciò che
// la decisione del proprietario del 2026-07-05 ha rimosso (AGENTS.md → "Issue
// automation": «nessuna categoria è più opt-in-manuale; supervisione umana =
// gate `## LGTM`, non esclusione a monte»), ed è asserito da
// tests/classify-issue.test.ts («nessuna categoria produce più route='none'»).
// Il pre-flight del drainer è l'altro layer: non tocca la policy di categoria,
// decide per-issue su evidenza strutturale al momento del drain, ed è la sede
// che il repo usa già per questa classe di burn (#4517, #5057, #1724, #2291).
// `classifyIssue(title, labels)` non riceve nemmeno il body, quindi un criterio
// strutturale lì non sarebbe esprimibile.
//
// CONSERVATIVO (bias a PROMUOVERE): serve la combinazione ESATTA marker nel
// titolo + body che ENUMERA ≥BACKLOG_MIN_ITEMS voci distinte. Il marker da solo
// non basta, ed è il punto: misurato sulle 2360 issue del repo, il marker
// compare in 14 titoli ma solo 7 hanno un body enumerato (6-13 voci) — le altre
// 7 (#3337, #3029, #3030, #3797, #3621, #3342, #5266) sono backlog *in prosa*
// con UNO scope reale, e restano promuovibili. La separazione è netta: nessuna
// issue del corpus cade fra 1 e 5 voci, quindi la soglia esatta non è
// load-bearing (3, 4 o 5 danno lo stesso identico insieme); 3 è il minimo che
// significhi ancora "più voci eterogenee".
const BACKLOG_TITLE_RE = /^backlog\b|\bil residuo\b/i;
const BACKLOG_MIN_ITEMS = 3;
const RESIDUAL_FOLLOWUP_TITLE_RE = /^residual follow-up\b/i;
const RESIDUAL_FOLLOWUP_HEADING_RE = /^##\s+Residui da scorporare\s*$/im;
const RESIDUAL_FOLLOWUP_ITEM_RE =
  /^\s*[-*]\s+FU-(\d{4}-\d{2}-\d{3})\s+—\s+target\s+((?:\.github\/workflows|scripts|build-plugins|services|components|packages|tests)\/[^\s;`]+)/gim;

/**
 * Rimuove i blocchi markdown recintati prima dei conteggi strutturali.
 * Un fence può essere indentato quando è annidato sotto un bullet; se resta
 * aperto, il segmento viene ripristinato come fallback conservativo.
 * @param {string} text
 * @returns {string}
 */
function stripFencedBlocks(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let fence = null;
  let fenceStart = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = /^([ \t]*)(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const closes = match
        && match[2][0] === fence.char
        && match[2].length >= fence.length
        && match[1].length >= fence.indent;
      if (closes) fence = null;
      continue;
    }
    if (match) {
      fence = { char: match[2][0], length: match[2].length, indent: match[1].length };
      fenceStart = i;
      continue;
    }
    out.push(line);
  }

  return fence ? [...out, ...lines.slice(fenceStart)].join('\n') : out.join('\n');
}

/** Conta solo le righe del formato emesso dal contenitore professione×cantone. */
function countProfessionCantonResidualItems(body) {
  const section = markdownSection(body, PROFESSION_CANTON_RESIDUAL_HEADING_RE);
  if (!section) return 0;
  return new Set(
    [...section.matchAll(PROFESSION_CANTON_RESIDUAL_ITEM_RE)].map((match) => match[1].toLowerCase()),
  ).size;
}

/** Conta gli item FU del contenitore residual follow-up emesso dal ciclo di verifica. */
function countResidualFollowupItems(body) {
  const section = markdownSection(body, RESIDUAL_FOLLOWUP_HEADING_RE);
  if (!section) return 0;
  return new Set([...section.matchAll(RESIDUAL_FOLLOWUP_ITEM_RE)].map((match) => match[1])).size;
}

/**
 * Numero di voci di lavoro DISTINTE enumerate nel body: task-list `- [ ]`/`- [x]`,
 * sezioni numerate `## N.` (le due forme usate dagli handoff di sessione in
 * questo repo) e snapshot residue professione×cantone emesse da issue-decompose.
 * Pura → testabile.
 * @param {string} body
 * @returns {number}
 */
export function countBacklogItems(body) {
  const b = stripFencedBlocks(body);
  const checkboxes = (b.match(/^[ \t]*[-*][ \t]+\[[ xX]\]/gm) || []).length;
  const numberedSections = (b.match(/^##[ \t]*\d+\.[ \t]/gm) || []).length;
  return checkboxes + numberedSections
    + countProfessionCantonResidualItems(b)
    + countResidualFollowupItems(b);
}

/**
 * Vero se l'issue è un contenitore di lavoro residuo (marker di handoff nel
 * titolo + body che enumera ≥BACKLOG_MIN_ITEMS voci), quindi senza un difetto
 * singolo da fixare. Pura → testabile.
 * @param {string} title
 * @param {string} body
 */
export function detectBacklogTracker(title, body) {
  const titleText = String(title || '').trim();
  if (RESIDUAL_FOLLOWUP_TITLE_RE.test(titleText)) {
    return countResidualFollowupItems(body) >= BACKLOG_MIN_ITEMS;
  }
  const residualSnapshotTitle = PROFESSION_CANTON_RESIDUAL_TITLE_RE.test(titleText);
  if (!BACKLOG_TITLE_RE.test(titleText) && !residualSnapshotTitle) return false;
  return countBacklogItems(body) >= BACKLOG_MIN_ITEMS;
}

// --- COMPRESS-CONTRACT-DOCS RATCHET PRE-FLIGHT (escalation #5523) -----------
// `compress-contract-docs.yml` opens/reopens a SINGLE stable-titled issue whenever a
// hot contract doc (AGENTS.md/REVIEW.md/ISSUES.md/FOLLOWUP.md) crosses its
// compress-ceiling, asking for prose-only compression that preserves every heading,
// rule, table, step, code-block, path and exact string verbatim. Across every
// occurrence on record (#1112/#1113/#1569/#3039/#3641/#4136/#4567/#5507, spanning
// 2026-06→08), the autonomous fixer has closed NONE of them — each was eventually
// closed by a human-authored PR. #5507 measured concretely why: trimming redundant
// prose alone left ISSUES.md at ~23.0KB, still over the 22000B ceiling — the fix that
// actually landed (#5519) extracted an appendix into a new file, a structural
// editorial call a mechanical prose-edit does not reach. Promoting it re-pays the
// same run (and, once it exhausts the turn budget, the same automation-deferred park) every
// time the ratchet re-fires. Park pre-promotion instead — the title is a fixed,
// machine-generated constant the ratchet itself emits verbatim (never edited by a
// human), so an exact match carries no false-positive risk.
//
// Why here and not `classify-issue.mjs` (same rationale as backlog-tracker above):
// a category routed to `route:'none'` would exclude it from routing upstream, which
// is exactly what the 2026-07-05 owner decision removed and what
// `tests/classify-issue.test.ts` asserts against. The drainer pre-flight is the
// layer this repo already uses for per-issue structural evidence at drain time.
const COMPRESS_CONTRACT_DOCS_TITLE = '📏 Contract docs over compress ceiling — gentle-compress needed';

/**
 * Vero se l'issue è quella aperta dal ratchet `compress-contract-docs.yml` (titolo
 * fisso, machine-generated — mai editato a mano). Pura → testabile.
 * @param {string} title
 */
export function detectCompressContractDocsRatchet(title) {
  return String(title || '').trim() === COMPRESS_CONTRACT_DOCS_TITLE;
}

// --- SIBLING-DEBT: il gemello dichiarato in PROSA (2026-08-25) ---------------
// Una follow-up aggregata dice spesso, a parole, che un file `mode: identical`/
// `adapted` ha un gemello sull'altro repo del workspace non ancora allineato —
// forme reali, misurate sulle 47 follow-up aperte oggi sui due repo:
//   «gemello sito exhaustion-disposition.mjs non portato» (corpus #511)
//   «gemello sito ai-models.mjs non riceve la correzione (blocked su
//    valerielinc-ops#6045)» (corpus #513)
//   «blocked: serve una passata di riconciliazione sul gemello del sito» (#403)
// Sono 8 issue su 47 (tutte sul corpus, che è il lato a valle del mirror).
//
// Il problema NON è che manchi un fix: è che quella frase resta PROSA dentro una
// issue che l'altro repo non vede mai. `loop-drift-check` confronta i file del
// manifest uno per uno e non legge le issue; il drainer legge le issue e non
// sapeva riconoscere la forma. Risultato: il debito verso il gemello non ha
// nessun portatore — né una label, né una issue di là, né un log.
//
// PERCHÉ UNA LABEL LOCALE E NON UNA ISSUE SULL'ALTRO REPO. La via cross-repo
// esiste ed è quella di `mirror-articles-engine.yml`: `GH_TOKEN:
// ${{ secrets.ARTICLES_REPO_PAT }}`. Ma quel secret (a) sta SOLO sul sito e va
// in una direzione sola (sito→corpus), (b) non è cablato in
// `followup-drainer.yml`, che gira con `GH_TOKEN: ${{ env.APP_TOKEN ||
// env.GITHUB_PAT }}` — un token dell'installazione del repo CORRENTE. E questo
// file è `mode: identical` nel manifest del ciclo: dev'essere byte-identico sui
// due lati. Un apri-issue cross-repo sarebbe quindi codice che funziona su un
// lato e fallisce 403 sull'altro, cioè un ramo che il repo dove il segnale
// nasce davvero (il corpus, 8 casi su 8) non può eseguire. La label locale +
// commento che NOMINA repo e file gemello è tracciabile da entrambi i lati con
// il token che ciascuno ha già, ed è enumerabile da fuori con una sola query
// (`gh issue list --label sibling-debt --repo <l'altro>`).
//
// NON parcheggia e non instrada: è puramente ADDITIVA. La issue prosegue nel
// flusso normale — spesso l'item gemello è uno di N, e gli altri sono
// lavorabili qui. L'idempotenza è la label stessa: chi ce l'ha già non riceve
// un secondo commento.
export const SIBLING_SIDES = {
  site: { owner: 'valerielinc-ops', name: 'frontaliere-si-o-no', it: 'sito' },
  corpus: { owner: CORPUS_OWNER, name: CORPUS_REPO, it: 'corpus' },
};
const LBL_SIBLING_DEBT = 'sibling-debt';
// Cap per tick: ogni etichettatura costa un commento + un edit. 0 = kill-switch.
const SIBLING_DEBT_MAX_PER_RUN = intFromEnv('FOLLOWUP_SIBLING_DEBT_MAX_PER_RUN', 3);

// Prossimità, non «stessa riga»: un body di follow-up ha righe da 400+ caratteri
// in cui «blocked: serve la misura di due run» e «gemello» stanno in due
// proposizioni scorrelate (misurato: sito #6222 diventava un falso positivo con
// il match a riga intera). 100 caratteri tengono tutte e 8 le forme reali e
// tolgono quel caso.
const SIBLING_NEAR = 100;
const SIBLING_MARK = String.raw`(?:non\s+(?:\S+\s+){0,3}?(?:portat|allineat|sces|mirrorat|aggiornat|ricevut|riceve)\w*|blocked|bloccat\w*|resta\s+ferm\w*|da\s+portare|va\s+portat\w*)`;
const SIBLING_WORD = String.raw`gemell\w*`;
/** «gemello … non portato» oppure «blocked … sul gemello», entro SIBLING_NEAR. */
const SIBLING_PROSE_RE = new RegExp(
  String.raw`(?:${SIBLING_WORD}[^\n]{0,${SIBLING_NEAR}}?${SIBLING_MARK})`
  + String.raw`|(?:${SIBLING_MARK}[^\n]{0,${SIBLING_NEAR}}?${SIBLING_WORD})`,
  'i',
);
const BLOCKED_TAIL_RE = new RegExp(String.raw`(?:blocked|bloccat\w*)[^\n]{0,${SIBLING_NEAR}}$`, 'i');

/**
 * Quale dei due lati del workspace è questo repo. Il discriminante è il NOME del
 * repo, non l'owner: `gh` è autenticato come `valerielinc-ops` su entrambi.
 * @param {string} repo `owner/name`
 * @returns {'site'|'corpus'}
 */
export function siblingSideOf(repo) {
  return /frontaliere-articles/i.test(String(repo || '')) ? 'corpus' : 'site';
}

/**
 * Riferimenti a issue/PR dell'ALTRO repo del workspace citati in una riga.
 * Allowlist stretta sui due nomi noti: un `#1234` nudo è un riferimento LOCALE
 * e non prova niente sul gemello.
 * @param {string} line @param {'site'|'corpus'} other
 * @returns {string[]} `owner/name#N`
 */
function siblingCrossRefs(line, other) {
  const o = SIBLING_SIDES[other];
  const re = new RegExp(String.raw`(?:${o.owner}(?:\/${o.name})?|${o.name})#(\d+)`, 'gi');
  return [...String(line).matchAll(re)].map((m) => `${o.owner}/${o.name}#${m[1]}`);
}

/**
 * L'issue dichiara in prosa un debito verso il gemello sull'ALTRO repo?
 * Pura (niente gh) → testabile. Due segnali indipendenti, basta uno:
 *  1. prosa «gemello … non portato/allineato/blocked» (entro SIBLING_NEAR);
 *  2. un riferimento `<owner|repo>#N` all'ALTRO repo preceduto da `blocked`
 *     («blocked su valerielinc-ops#6045»).
 * CONSERVATIVO: la sola parola «gemello», o il solo `#N` nudo, non bastano.
 * @param {string} text  titolo + body
 * @param {string} selfRepo  `owner/name` del repo in cui gira il drainer
 * @returns {{side:'site'|'corpus', repo:string, refs:string[], files:string[], evidence:string}|null}
 */
export function detectSiblingDebt(text, selfRepo) {
  const other = siblingSideOf(selfRepo) === 'site' ? 'corpus' : 'site';
  const matched = [];
  const refs = new Set();
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const lineRefs = siblingCrossRefs(line, other);
    const blockedRef = lineRefs.some((r) => {
      const owner = r.split('/')[0];
      const at = line.toLowerCase().indexOf(owner.toLowerCase());
      return BLOCKED_TAIL_RE.test(line.slice(0, at < 0 ? line.length : at));
    });
    if (!SIBLING_PROSE_RE.test(line) && !blockedRef) continue;
    matched.push(line);
    for (const r of lineRefs) refs.add(r);
  }
  if (!matched.length) return null;
  const o = SIBLING_SIDES[other];
  return {
    side: other,
    repo: `${o.owner}/${o.name}`,
    refs: [...refs],
    files: siblingFileHints(matched.join('\n')),
    evidence: matched[0].slice(0, 300),
  };
}

// Il nome del gemello è quasi sempre scritto NUDO: «gemello sito
// exhaustion-disposition.mjs non portato» (corpus #511), senza la directory.
// `extractCodePaths` da solo non lo vede — richiede un path con una directory di
// codice riconosciuta — e il commento uscirebbe senza nominare il file, cioè
// senza la sola informazione che serve a chi legge dall'altro lato. Misurato
// sulle 8 issue reali: 2 su 8 portano un path completo, 6 solo il basename.
const BARE_FILENAME_RE = /(?<![\w./-])[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mjs|cjs|js|ts|tsx|json|yml|yaml)\b/g;

/** Path completi + basename nudi citati nelle righe che hanno fatto match.
 * Solo per il commento (informativo): nessuna decisione dipende da questa lista. */
function siblingFileHints(text) {
  const full = extractCodePaths(text);
  const bare = [...new Set(String(text).match(BARE_FILENAME_RE) || [])]
    .filter((n) => !full.some((p) => p.endsWith(`/${n}`) || p === n));
  return [...full, ...bare];
}

// --- DATA-PENDING: «non è ancora valutabile», non «non si sa come farlo» -----
// Un bullet che dice esplicitamente di aspettare dati o run future prima che
// l'item sia giudicabile («serve osservare due o tre run consecutivi»,
// «richiede una baseline post-merge», «in attesa di dati») non è un fix che il
// fixer possa produrre oggi: promuoverlo brucia un run che riscopre ogni volta
// la stessa cosa. Ma NON è nemmeno terminale — fra una settimana il dato c'è.
//
// Oggi il drainer non ha questa categoria: l'issue resta in coda e o viene
// promossa (run a vuoto) o resta ferma senza che nessuno dichiari il perché.
// `fu-parked` + `fu-data-pending` la mette nella pipeline che esiste già —
// PARKED-RETRY la ri-accoda da sola a cooldown scaduto — con un cooldown suo:
// `RETRY_COOLDOWN_DAYS` (5) è tarato su «quanto aspettare prima di RI-TENTARE
// un fix fallito», mentre qui il fix non è fallito, non è ancora nato, e la
// finestra citata dai bullet reali è dell'ordine della settimana. Default =
// 2× il cooldown normale, con env dedicata.
//
// Niente `needs-human`: `isReparkableCandidate` lo tratta come stato assorbente
// e la issue non tornerebbe mai in coda — cioè esattamente il «ferma per
// sempre» che questo ramo esiste per togliere.
const LBL_DATA_PENDING = 'fu-data-pending';

const DATA_PENDING_RE = new RegExp([
  String.raw`blocked:\s*data[-\s]pending`,
  String.raw`\bserv(?:e|ono)\s+(?:\S+\s+){0,3}?(?:osservare|misurare|aspettare|attendere)\b`,
  String.raw`\bserv(?:e|ono)\s+(?:la\s+)?misura\s+di\s+(?:due|tre|quattro|\d+)`,
  String.raw`\b(?:richiede|serve|serve una|manca|mancano)\s+(?:una\s+|la\s+)?baseline\b`,
  String.raw`\bin\s+attesa\s+(?:di|del|della|delle)\s+(?:dati|dato|misur|osservazion|run\b)`,
  String.raw`\b(?:due|tre|quattro|\d+)\s+run\s+consecutiv`,
  String.raw`\bosservare\s+(?:almeno\s+)?(?:due|tre|quattro|\d+)\s+(?:run|giorni|settimane|cicli)`,
  String.raw`\bnon\s+(?:e|è|e')\s+(?:ancora\s+)?valutabile\b`,
  String.raw`\bpost[-\s]merge\b[^.\n]{0,40}\bbaseline\b`,
].join('|'), 'i');
const MARKDOWN_HEADING_LINE_RE = /^\s{0,3}#{1,6}\s/;

/**
 * L'issue è ferma su un dato che non esiste ancora? Pura → testabile.
 *
 * CONSERVATIVO in un modo che conta: su un'aggregata di N item, UN bullet
 * data-pending non giustifica il park di tutti gli altri. Quindi il marker vale
 * solo se copre l'issue INTERA — cioè se sta nel TITOLO (che descrive lo scope
 * complessivo: «(blocked, in attesa di dati…)»), oppure se l'issue non è
 * aggregata (`N items deferred` / `N item deferito/i` assente o N<=1).
 *
 * Un bucket giornaliero («follow-up(daily:…): N items — <repo>») è
 * un'aggregata con un'altra grammatica del titolo: `AGGREGATE_ITEMS_RE` non lo
 * riconosce, e letto come issue singola veniva scandito riga per riga —
 * 10831 parcheggiata intera, 7 item `open` fermi. Un item del bucket che
 * aspetta davvero un dato lo dichiara il suo `State: blocked`, non questa regex.
 *
 * Le righe di intestazione Markdown non si valutano: un titolo di sezione
 * («### … Full-suite post-merge: report e baseline di performance») nomina un
 * argomento, non dichiara un'attesa.
 * @param {string} title @param {string} body
 * @returns {string|null} la frase che ha fatto scattare il rilevamento
 */
export function detectDataPending(title, body) {
  const t = String(title || '');
  const titleHit = DATA_PENDING_RE.exec(t);
  if (titleHit) return t.trim().slice(0, 200);
  const m = AGGREGATE_ITEMS_RE.exec(t);
  if (m && Number(m[1]) > 1) return null; // aggregata: un bullet non parla per gli altri
  if (isDailyBucketTitle(t)) return null; // bucket giornaliero: aggregata per costruzione
  for (const raw of String(body || '').split('\n')) {
    if (MARKDOWN_HEADING_LINE_RE.test(raw)) continue;
    if (DATA_PENDING_RE.test(raw)) return raw.trim().slice(0, 200);
  }
  return null;
}

// --- WIDE-SCOPE: l'aggregata nasce già troppo larga (2026-08-25) -------------
// Lo scorporo esiste (`agent:decompose-queued`), ma oggi ci si arriva solo
// REATTIVAMENTE: dopo che il fixer ha bruciato il turn-budget senza produrre una
// PR (`error_max_turns` al 1° attempt, o N generazioni di retry a zero PR). Il
// TOO-LARGE è quindi una diagnosi post-mortem pagata a run pieni.
//
// Su una follow-up aggregata la larghezza è però DICHIARATA all'apertura: il
// titolo porta «N items deferred» / «N item deferito/i» e il body enumera N sezioni. Non serve
// scoprirla, basta leggerla.
//
// SOGLIA = 4, e non è arbitraria. Misurato sulle 481 follow-up del sito che
// portano il conteggio nel titolo (`gh issue list --label follow-up --state all
// --limit 600`), tasso di `fu-parked` per N:
//     N=1 79/223 35% · N=2 51/135 38% · N=3 42/89 47% · N=4 8/18 44% ·
//     N=5 6/12 50% · N=6 1/4 25%
// Il salto è fra N<=2 (36%) e N>=3 (46%); da 3 in su i tassi sono
// indistinguibili sui campioni disponibili. A decidere fra 3 e 4 non è quindi il
// tasso ma il VOLUME che lo stadio di decomposizione può assorbire: promuove UNA
// issue per tick. N>=4 sono 34/481 = 7% della popolazione; N>=3 sarebbero
// 123/481 = 26%, che saturerebbe lo stadio e affamerebbe i too-large veri.
// 4 è anche il primo valore strettamente sopra le due soglie già in uso per la
// stessa famiglia: N>=2 accende il circuit-breaker one-item di `issue-fix.yml`
// (che le aggregate da 2-3 item le lavora, una alla volta) e
// `BACKLOG_MIN_ITEMS`=3 copre gli handoff di sessione con marker nel titolo.
export const WIDE_SCOPE_MIN_ITEMS = intFromEnv('FOLLOWUP_WIDE_SCOPE_MIN_ITEMS', 4);

/**
 * Voci enumerate nel body di una follow-up AGGREGATA. Forme del template
 * FOLLOWUP.md (`### N.` / `### Item N —`) più le due già contate da
 * `countBacklogItems` (`## N.`, task-list) perché il filer non è del tutto
 * stabile fra le due. Pura → testabile.
 * @param {string} body @returns {number}
 */
export function countAggregateItems(body) {
  const b = stripFencedBlocks(body);
  // Delimitatore: `.`, `)`, em/en dash — NON il trattino nudo, che
  // trasformerebbe un heading-data (`### 2026-08-25 …`) in una voce di lavoro.
  const headings = countAggregateHeadingItems(b);
  const cb = (b.match(/^[ \t]*[-*][ \t]+\[[ xX]\]/gm) || []).length;
  return headings + cb;
}

/**
 * L'aggregata nasce con scope troppo largo per un run solo? Pura → testabile.
 *
 * Congiunzione titolo ∧ body, e il conteggio che vale è il MINIMO dei due. È la
 * forma conservativa in entrambi i versi: un titolo LLM-generated che dice «6»
 * su un body con 2 sezioni non instrada, e una checklist di test-plan che gonfia
 * il body non instrada un titolo da «1 item deferred».
 * @param {string} title @param {string} body
 * @param {{min?: number}} [opts]
 * @returns {{items:number, titleItems:number, bodyItems:number}|null}
 */
export function detectWideScopeAggregate(title, body, { min = WIDE_SCOPE_MIN_ITEMS } = {}) {
  const m = AGGREGATE_ITEMS_RE.exec(String(title || ''));
  if (!m) return null;
  const titleItems = Number(m[1]);
  const bodyItems = countAggregateItems(body);
  const items = Math.min(titleItems, bodyItems);
  return items >= min ? { items, titleItems, bodyItems } : null;
}

// --- OVERLAP-FILE PRE-FLIGHT (escalation #3810) ----------------------------------
// fix-outcome:overlap-skip ricorre 8×/14gg: il fixer Claude rileva l'overlap solo
// DOPO aver bruciato ~1M token. Questo check zero-Claude rimuove il burn alla fonte:
// il drainer rileva PRIMA della promozione se i file target della issue sono già
// modificati da una PR aperta, rinviando il candidato al prossimo tick (no park:
// l'overlap è transitorio — la PR bloccante può mergiarsi, il candidato diventa
// promuovibile al tick successivo senza aver consumato quota Claude).
//
// CONSERVATIVO (bias a PROMUOVERE — un falso-skip ritarderebbe un fix legittimo):
//   - Nessun path di codice estratto dal body → PROMUOVI (nessun segnale).
//   - Errori gh (pr list / pr diff) → PROMUOVI (transiente, non bloccare su glitch).
//   - Solo path CODE_PATH_RE (scripts/build-plugins/services/…) — mai su data-blob
//     (data/**) o workflow (.github/**) già gestiti dalle pre-flight sopra.

/**
 * Estrae i path di file codice (non-workflow) citati nel testo di una issue.
 * Riusa CODE_PATH_RE già definita (consistenza, no drift). Pura → testabile.
 *
 * Emette DUE forme per ogni path citato, quando differiscono: quella completa e la sua
 * coda a partire dalla prima directory di codice riconosciuta (`repoRelativeTail`).
 * Serve perché il confronto a valle (`findOverlapFile`) è un `Set.has` esatto sui file
 * di una PR, e le due radici non coincidono sempre: un body può citare un URL blob di
 * GitHub, e ciò che il corpus tiene in `content/**` il sito lo tiene in
 * `packages/articles/content/**`. Le due forme insieme sono un SOVRAINSIEME stretto di
 * ciò che l'estrattore produceva prima del fix di `CODE_PATH_RE`: nessun confronto che
 * matchava prima può smettere di matchare. Un falso overlap costa un tick di rinvio (mai
 * un park — vedi il commento della sezione), un falso promote costa ~1M token.
 * @param {string} text  title + body della issue
 * @returns {string[]}
 */
export function extractCodePaths(text) {
  const out = new Set();
  for (const p of String(text || '').match(CODE_PATH_RE) || []) {
    out.add(p);
    out.add(repoRelativeTail(p));
  }
  return [...out];
}

// --- ISSUE GROUPING (B19) ---------------------------------------------------
// Il gruppo nasce solo da una firma che nomina il punto di riparazione. Le
// label/categorie restano routing, non sono una chiave: `crawler`, `follow-up`
// e `other` possono contenere difetti diversi. Un bucket oltre il tetto viene
// spezzato in chunk consecutivi; l'ultimo chunk di un solo elemento resta nella
// coda normale, perché non è un gruppo.
// Tetto deliberatamente numerico e non configurabile: il consumer del gruppo
// (`issue-fix.yml`) deve poter validare lo stesso contratto senza duplicare la
// lettura di un env. Tre issue è il massimo già indicato dal backlog del sito
// per una PR recensibile; il quarto elemento apre un nuovo gruppo.
export const ISSUE_GROUP_MAX_SIZE = 3;
export const ISSUE_GROUP_LABEL_PREFIX = 'agent:fix-group:';
// Contratto consumato dai workflow di entrambi i repo: la forma della label
// non va ricopiata in YAML, altrimenti il producer può accettare un gruppo che
// il consumer non riconosce (o viceversa).
export const ISSUE_GROUP_LABEL_PATTERN = '^agent:fix-group:[0-9a-f]{12}-[0-9]+$';
const ISSUE_GROUP_LABEL_RE = new RegExp(ISSUE_GROUP_LABEL_PATTERN);
const AUTO_TITLE_PREFIX_LENGTH = 60;
const AUTO_TITLE_RE = /^(?:Crawler Failure:|Workflow Failure:|CI Failure(?:\s*\([^)]*\))?:|Validation Failure(?:\s*\([^)]*\))?:|Campaign goal FAILED:)\s*/i;
const AUTO_BODY_RE = /(?:^|\n)\s*(?:\*\*(?:Workflow|Crawler fallito|Goal id):\*\*|##\s+(?:Workflow fallito|Build fallito|Crawler fallito|Job falliti)\b|Issue aperta automaticamente\b)/i;
const TARGET_REPOSITORY_RE = /^\s*Target repository\s*:\s*`?([^`\n]+?)`?\s*$/im;
const TARGET_LINE_RE = /^\s*(?:[-*]\s*)?(?:Target files?|File target|Target path)\s*:/i;
const SUGGESTED_ACTION_LINE_RE = /^\s*(?:[-*]\s*)?Suggested action\s*:/i;
// La lista è deliberatamente chiusa: non prende `data/**`, `public/**` o una
// parola qualunque con estensione. `.github/workflows/**` resta riconoscibile
// come punto di riparazione, ma il capability gate esistente decide se può
// essere promosso.
const GROUP_PATH_RE = /(?<![\w./-])(?:\.github\/workflows|scripts|build-plugins|services|components|packages|generator|content|tests)(?:\/[\w.@+()[\]{}-]+)+\.[A-Za-z0-9]+/g;

function normalizeGroupingText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function repositoryScope(issue, repository) {
  const declared = TARGET_REPOSITORY_RE.exec(String(issue?.body || ''))?.[1];
  const candidate = declared
    || (typeof issue?.repository === 'string' ? issue.repository : '')
    || (typeof issue?.repo === 'string' ? issue.repo : '')
    || repository;
  return normalizeGroupingText(candidate) || 'unspecified';
}

function canonicalGroupingPaths(paths) {
  const unique = [...new Set(paths.map((p) => String(p).replace(/^\/+|[),.;:]+$/g, '')))]
    .filter(Boolean);
  // `extractCodePaths()` emits the full site form and its repo-relative tail.
  // Keep the most specific form when both are present, otherwise the same
  // issue would get two keys depending only on how its URL was written.
  return unique.filter((p) => !unique.some((q) => q !== p && q.endsWith(`/${p}`))).sort();
}

function actionTargetPaths(body) {
  const lines = String(body || '').split('\n');
  const targetLines = lines.filter((line) => TARGET_LINE_RE.test(line));
  const source = targetLines.length
    ? targetLines
    : lines.filter((line) => SUGGESTED_ACTION_LINE_RE.test(line));
  const paths = [];
  for (const line of source) {
    paths.push(...(String(line).match(GROUP_PATH_RE) || []));
    paths.push(...extractCodePaths(line));
  }
  return canonicalGroupingPaths(paths);
}

function autoBodyScope(body) {
  const text = String(body || '');
  const job = /^(?:\s*[-*]\s*)?\*\*Job:\*\*\s*(.+)$/im.exec(text);
  if (job?.[1]) return normalizeGroupingText(job[1]);
  const heading = /^(?:\s*[-*]\s*)?(?:\*\*Job falliti\*\*|#{2,6}\s+Job falliti)\s*:?\s*$/im.exec(text);
  if (heading) {
    const after = text.slice(heading.index + heading[0].length);
    const jobs = after.split('\n')
      .slice(0, 8)
      .filter((line) => /^\s*[-*]\s+/.test(line))
      .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
      .filter(Boolean);
    if (jobs.length) return normalizeGroupingText(jobs.join(' | '));
  }
  const direct = /^(?:\s*[-*]\s*)?\*\*(?:Workflow|Crawler fallito|Goal id):\*\*\s*(.+)$/im.exec(text);
  if (direct?.[1]) return normalizeGroupingText(direct[1]);
  return null;
}

function autoTitleGroupingKey(issue, repository = '') {
  const title = String(issue?.title || '');
  const body = String(issue?.body || '');
  if (!AUTO_TITLE_RE.test(title) || !AUTO_BODY_RE.test(body)) return null;
  const prefix = normalizeGroupingText(title.slice(0, AUTO_TITLE_PREFIX_LENGTH));
  if (!prefix) return null;
  const targetPaths = actionTargetPaths(body);
  // La firma del monitor è sufficiente quando non dichiara un sottosistema;
  // quando invece dichiara più target non si può provare un punto comune.
  if (targetPaths.length > 1) return null;
  const scope = targetPaths[0] || autoBodyScope(body) || prefix;
  return `auto-title:${repositoryScope(issue, repository)}:${prefix}:scope:${normalizeGroupingText(scope)}`;
}

/**
 * Chiave di raggruppamento deterministica, o null quando il testo non prova
 * un punto di riparazione comune. La firma dei titoli automatici usa gli
 * stessi primi 60 caratteri che il creator usa per la dedup; in alternativa
 * serve una sola destinazione esplicita nella riga Target/Suggested action.
 * Pura → testabile.
 *
 * @param {{number?: number, title?: string, body?: string, repository?: string, repo?: string}} issue
 * @param {{repository?: string}} [opts]
 * @returns {string|null}
 */
export function issueGroupingKey(issue, { repository = '' } = {}) {
  const auto = autoTitleGroupingKey(issue, repository);
  if (auto) return auto;
  const paths = actionTargetPaths(issue?.body);
  if (paths.length !== 1) return null;
  return `target-file:${repositoryScope(issue, repository)}:${normalizeGroupingText(paths[0])}`;
}

/** Digest corto usato solo nel nome della label di istanza del gruppo. */
export function issueGroupDigest(key) {
  if (typeof key !== 'string' || !key) return null;
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/**
 * Label per una singola istanza di gruppo. Il digest identifica la chiave; il
 * numero del leader separa chunk successivi dello stesso bucket, evitando che
 * l'etichetta storica faccia superare il tetto alla query del fixer.
 */
export function issueGroupLabel(key, leaderNumber) {
  const digest = issueGroupDigest(key);
  const number = Number(leaderNumber);
  if (!digest || !Number.isInteger(number) || number <= 0) return null;
  return `${ISSUE_GROUP_LABEL_PREFIX}${digest}-${number}`;
}

/**
 * Partiziona la coda in soli gruppi di almeno due issue. Issue senza chiave,
 * numeri illeggibili e chunk singoli sono omessi: rimangono candidati singoli
 * e il chiamante li tratta con il flusso già esistente.
 *
 * @param {Array<object>} issues coda già filtrata dai predicati di ammissione
 * @param {{maxSize?: number, repository?: string}} [opts]
 * @returns {Array<{key: string, source: string, issues: object[], size: number}>}
 */
export function groupIssueQueue(issues, {
  maxSize = ISSUE_GROUP_MAX_SIZE,
  repository = '',
} = {}) {
  if (!Number.isInteger(maxSize) || maxSize < 2) return [];
  const buckets = new Map();
  const seenNumbers = new Set();
  for (const issue of Array.isArray(issues) ? issues : []) {
    const number = Number(issue?.number);
    if (!Number.isInteger(number) || number <= 0 || seenNumbers.has(number)) continue;
    const key = issueGroupingKey(issue, { repository });
    if (!key) continue;
    seenNumbers.add(number);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(issue);
  }

  const groups = [];
  for (const [key, bucket] of buckets) {
    for (let offset = 0; offset < bucket.length; offset += maxSize) {
      const chunk = bucket.slice(offset, offset + maxSize);
      if (chunk.length < 2) continue;
      groups.push({
        key,
        source: key.startsWith('auto-title:') ? 'auto-title' : 'target-file',
        issues: chunk,
        size: chunk.length,
      });
    }
  }
  return groups;
}

/**
 * Dato l'array di path del candidato e una mappa PR→files (pre-caricata),
 * ritorna il PRIMO overlap trovato {prNumber, prTitle, file} o null se nessuno.
 * Pura (niente gh) → testabile in unit test senza mock.
 * @param {string[]} paths
 * Le PR ferme (`STALLED_PR_LABELS`) non contano come overlap.
 * @param {Map<number, {title:string, files:Set<string>, labels?:string[]}>} prFilesMap
 * @returns {{prNumber:number, prTitle:string, file:string}|null}
 */
// Titolo scritto da `buildConflictHandoffIssue` (scripts/ci/pr-autorebase.mjs)
// quando una PR va in conflitto con main: la PR #N e' quella che il fixer deve
// SOSTITUIRE (`Supersedes #N`). Resta aperta finche' la PR nuova non la chiude,
// e tocca per costruzione gli stessi file che l'issue elenca come conflitto:
// trattarla come overlap rinvia l'issue finche' #N resta aperta, cioe' per
// sempre (#10131 su #10121, 27-09: `overlap-skip` e `fu-attempt:1`).
const CONFLICT_HANDOFF_TITLE_RE = /^Conflitto con main(?: dopo LGTM)?: riapplicare la PR #(\d+) su main$/u;

export function conflictHandoffOriginPr(title) {
  const match = CONFLICT_HANDOFF_TITLE_RE.exec(String(title || '').trim());
  return match ? Number(match[1]) : null;
}

// Una PR FERMA non e' «lavoro in volo»: l'overlap esiste per aspettare che una
// PR in corsa mergi, e queste non mergeranno da sole. `has-conflicts` aspetta a
// sua volta un hand-off o un recycle, `stale-review` e' ferma da oltre 2 h su
// uno stallo noto, `needs-human` e' fuori dal ciclo. Aspettarle chiude un
// cerchio: #10586/#10587 («riapplicare la PR #10569») rinviate tre volte per
// `tests/data-refresh-pr-wiring.test.ts` «in volo» in #10555, a sua volta in
// conflitto e `stale-review`, fino a `fu-parked`; e #10555 non poteva uscirne
// prima di #10569. Se la PR nuova mergia per prima, quella ferma va in
// conflitto e il suo hand-off la riapplica sopra: la catena converge.
export const STALLED_PR_LABELS = Object.freeze(['has-conflicts', 'stale-review', 'needs-human']);

export function isStalledPr(labels = []) {
  return (labels || []).some((label) => STALLED_PR_LABELS.includes(
    typeof label === 'string' ? label : label?.name,
  ));
}

export function findOverlapFile(paths, prFilesMap, { ignorePr = null } = {}) {
  for (const [prNumber, { title, files, labels = [] }] of prFilesMap) {
    if (ignorePr !== null && Number(prNumber) === Number(ignorePr)) continue;
    if (isStalledPr(labels)) continue;
    for (const p of paths) {
      if (files.has(p)) return { prNumber, prTitle: String(title || ''), file: p };
    }
  }
  return null;
}

// --- OVERLAP DICHIARATO DAL FIXER --------------------------------------------
// Il pre-flight qui sopra vede solo i path di CODE_PATH_RE; il fixer applica la
// regola Overlap-file del suo prompt a qualunque file citato, `tests/` compreso.
// Quando il fixer rinvia (`FIX_OUTCOME: overlap-skip`) su un file che il drainer
// non vede, il rescue lo contava come run morta: `fu-attempt`++, ri-promozione
// al tick dopo, stesso rinvio, fino a `fu-parked`. #10586/#10587 sono arrivate
// a `fu-attempt:3` in tre ore per `tests/data-refresh-pr-wiring.test.ts` «in
// volo» in #10555, senza che il fixer avesse mai potuto provare.
//
// La PR che il fixer nomina nel suo commento diventa la condizione di rinvio:
// finché resta aperta e attiva (non ferma, `isStalledPr`) la issue torna in coda
// SENZA consumare un tentativo e il drain non la promuove; appena la PR mergia,
// si chiude o si ferma, la issue riparte. Bounded: un giro gratuito richiede una
// PR attiva diversa a ogni rinvio. PR illeggibile o non nominata → come prima
// (tentativo consumato al rescue, promozione al drain).

/** PR nominata dall'ultimo verdetto del fixer, se quel verdetto è `overlap-skip`. Pura. */
export function overlapSkipBlocker(comments) {
  const latest = latestFixOutcomeEntryFromComments(comments);
  if (latest.outcome !== 'overlap-skip') return null;
  const comment = (comments || []).find((c) => {
    const match = FIX_OUTCOME_RE.exec(String(c?.body || ''));
    return match && match[1].toLowerCase() === 'overlap-skip'
      && Date.parse(String(c?.createdAt ?? c?.created_at ?? '')) === latest.at;
  });
  // La forma del prompt («già in volo nella PR #<n>») prima di qualunque altra
  // PR citata: in un hand-off il commento nomina anche la PR da riapplicare.
  const text = String(comment?.body || '');
  const pr = /in volo nella PR\s+#(\d+)/i.exec(text) || /\bPR\s+#(\d+)/i.exec(text);
  return pr ? Number(pr[1]) : null;
}

/** La PR bloccante è ancora lavoro in volo? (`gh pr view --json state,labels`). Pura. */
export function overlapBlockerActive(pr) {
  return String(pr?.state || '').toUpperCase() === 'OPEN' && !isStalledPr(pr?.labels || []);
}

/**
 * Un'issue è "queue-managed" (passata dalla coda `agent:fix-queued` drenata da
 * questo file)? Prima del 2026-07-05 SOLO i `follow-up` la attraversavano;
 * l'auto-fix è stato esteso a TUTTE le categorie (owner decision) — usa
 * `classifyIssue` come single source of truth (stessa regola di
 * `issue-triage.yml`/`triage-sweep.mjs`, no drift): `route==='queue'` copre
 * ogni categoria tranne `crawler` (che resta `route='fix'` immediato,
 * production-critical, gestione separata). Pura → testabile.
 * @param {{title?: string, labels?: Array<{name:string}>}} iss
 */
export function isQueueManaged(iss) {
  const ls = (iss?.labels || []).map((l) => l.name);
  return classifyIssue(iss?.title, ls).route === 'queue';
}

/**
 * Pin che deve restare fuori dalla coda del fixer, salvo il caso L11 in cui
 * `agent:no-age-out` protegge la durata del tracker ma `agent:fix-queued` è la
 * decisione esplicita dell'audit di instradare un errore provato.
 *
 * `operations-audit-review` resta un veto: se il sincronizzatore non è riuscito
 * a togliere una vecchia label di coda, un warning-only non deve diventare un
 * fix per errore. `keep-open` resta inoltre più forte del route L11.
 * Pura → testabile.
 * @param {{labels?: Array<{name?: string}|string>}} iss
 */
export function isPinnedOutsideDrainerQueue(iss) {
  const labels = names(iss);
  const pins = new Set(labels
    .filter((label) => isFixerExempt([label]))
    .map((label) => String(label).toLowerCase()));
  const auditFixQueued = labels.includes(LBL_OPERATIONS_AUDIT)
    && labels.includes(LBL_QUEUED)
    && !labels.includes(LBL_OPERATIONS_AUDIT_REVIEW)
    && pins.size === 1
    && pins.has(LBL_NO_AGE_OUT);
  return pins.size > 0 && !auditFixQueued;
}

/**
 * Candidate per il solo recovery di un checkpoint WIP parcheggiato.
 *
 * `classifyIssue` può trattare `needs-human` come veto assorbente per il
 * routing normale. Qui il branch live è una prova più forte del veto: togliamo
 * SOLO quella label dalla classificazione e conserviamo gli altri pin
 * (`keep-open`, `agent:no-age-out`, ...), che continuano a escludere il lavoro
 * dal ciclo automatico.
 * @param {{title?: string, labels?: Array<{name:string}>}} iss
 */
export function isRecoverableQueueManaged(iss) {
  if (hasActiveAgentClaim(iss)) return false;
  const labels = (iss?.labels || []).map((label) => label?.name).filter(Boolean);
  if (!labels.includes('needs-human') && !labels.includes(LBL_AUTOMATION_DEFERRED)) return isQueueManaged(iss);
  return classifyIssue(
    iss?.title,
    labels.filter((label) => label !== 'needs-human' && label !== LBL_AUTOMATION_DEFERRED),
    iss?.body,
    { ignoreAutomationDeferred: true },
  ).route === 'queue';
}

/**
 * Tracker / issue-contatore PERMANENTE (`agent:no-age-out`, #5615).
 *
 * Esiste per essere una condizione permanentemente visibile: non si chiude mai e
 * NON ha una causa singola da riparare. Due conseguenze, e fino a #5544 il codice
 * ne applicava una sola:
 *  • non va CHIUSA per age-out — già coperto da `isAgeOutEligible`;
 *  • non va PROMOSSA a `agent:fix` — non era coperto da nessuna parte. Mandare il
 *    fixer su un tracker brucia un run su qualcosa che non è riparabile e rischia
 *    che venga chiuso, cioè il contrario di ciò che il tracker deve fare.
 *
 * La discriminante è la LABEL, mai il titolo: i tracker non vanno rititolati
 * perché il dedup delle issue auto-aperte lavora sul titolo, e un titolo diverso
 * fa nascere una issue nuova invece di ritrovare quella esistente.
 * @param {{labels?: Array<{name:string}>}} iss
 */
export function isPermanentTracker(iss) {
  return (iss?.labels || []).map((l) => l.name).includes(LBL_NO_AGE_OUT);
}

/**
 * Le famiglie di titoli con un chiuditore PROPRIO fuori dal reconciler centrale,
 * ciascuna con chi la chiude:
 *   - `CI Failure (build): …`       → job `resolve-build-alarm` del workflow di
 *                                     deploy, solo a run con TUTTE le gambe verdi;
 *   - `CI Failure (deploy): …`      → step gemello `--resolve` del workflow di
 *                                     pubblicazione;
 *   - `Validation Failure (dist): …` → `report-validate-dist-failure.mjs --mode resolve`;
 *   - `Validation Failure (live): …` → step gemello `--resolve` del validatore live;
 *   - `SEO gates regression: <gate> above baseline` → step `Resolve regression
 *     issues for gates back under baseline` di cathedral-seo-gates-check.yml,
 *     per gate, quando il gate torna `pass`/`improved`.
 * `tests/followup-drainer-ageout-alarm-issues.test.ts` verifica che ognuno di
 * questi chiuditori esista davvero: una famiglia qui senza chiuditore sarebbe una
 * issue immortale.
 *
 * L'ultima famiglia è lo stesso difetto di #7918, misurato il 2026-10-02:
 * `SEO gates regression: max-bfs-depth above baseline` (#9195) RIAPERTA da
 * cathedral alle 06:39:44Z per una regressione vera e chiusa da questo drainer
 * alle 06:44:06Z come «non funnel-blocking»; `… text-html-ratio …` (#8602)
 * riaperta il 01/10 alle 22:04:41Z e chiusa alle 22:50:02Z con 232 896 offender
 * contro 6 912. Il rosso di cathedral restava senza una issue aperta che lo
 * dicesse: è uno dei motivi per cui il check sembrava «opzionale».
 */
const OWNER_CLOSED_SCOPED_ALARM_RE = /^(?:(?:CI Failure \((?:build|deploy)\)|Validation Failure \((?:dist|live)\)): |SEO gates regression: \S+ above baseline$)/;

/**
 * La issue è un ALLARME automatico che ha un chiuditore proprio? Pura → testabile.
 *
 * Un allarme di fallimento ha un ciclo di vita che appartiene a chi lo apre: si
 * apre o si RIAPRE sul rosso e si chiude sul verde. L'age-out non ha niente da
 * dire su quella condizione, e chiudendola la rende invisibile mentre è ancora
 * vera. Il caso che l'ha provato, 2026-09-25: `CI Failure (build): Deploy to
 * GitHub Pages` (#7918), creata il 07/09, è stata RIAPERTA dal leg del deploy
 * alle 23:56:22Z per un build rosso e chiusa da questo drainer alle 00:07:16Z
 * come «nessun evento significativo da ≥7gg»: la riapertura e il suo commento 🔁
 * li scrive un bot, quindi non contano come attività, e l'età si misura dalla
 * creazione. Undici minuti dopo l'allarme il deploy era rosso e nessuna issue
 * aperta lo diceva.
 *
 * Il discriminante è il titolo, e NON l'intero `AUTO_TITLE_RE` del
 * raggruppamento: dentro quella famiglia ci sono allarmi che nessuno chiude, e
 * per loro l'age-out è l'unico chiuditore che esiste. Sono
 *   - `CI Failure (<evento>): …`, che `scopedTitle` di `scan-job-timeouts.mjs`
 *     conia per una run FUORI da `main` e che il reconciler lascia stare per
 *     costruzione;
 *   - `Campaign goal FAILED: …`, per cui `campaign-goal-check.mjs` dichiara
 *     «Non esiste un closer automatico».
 * Coprono invece il resto il `TITLE_RE` del reconciler
 * (`close-recovered-failure-issues.mjs`, importato e non ricopiato: se cambia la
 * sua forma cambia anche questa esclusione) e le famiglie con scope elencate in
 * `OWNER_CLOSED_SCOPED_ALARM_RE`.
 *
 * @param {{title?: string}} iss
 * @returns {boolean}
 */
export function isOwnerClosedFailureAlarm(iss) {
  const title = String(iss?.title || '');
  return RECONCILER_TITLE_RE.test(title) || OWNER_CLOSED_SCOPED_ALARM_RE.test(title);
}

/**
 * Tutto cio' che rende una issue eleggibile all'age-out TRANNE l'inattivita'.
 * Puro (niente gh) → testabile. Estratto da `isAgeOutEligible` perche' il
 * chiamante deve poter decidere se vale la pena SPENDERE una lettura commenti
 * su questa issue: l'inattivita' significativa costa una chiamata, tutto il
 * resto e' gratis e la esclude prima.
 * @param {{title?: string, labels?: Array<{name:string}>, createdAt?: string}} iss
 * @param {{now:number, ageOutDays:number}} opts
 */
export function isAgeOutCandidate(iss, { now, ageOutDays }) {
  if (!ageOutDays || ageOutDays <= 0) return false;
  if (!isQueueManaged(iss)) return false;
  if (hasActiveAgentClaim(iss)) return false;
  // La chiusura di un allarme spetta a chi lo apre, non all'inattività.
  if (isOwnerClosedFailureAlarm(iss)) return false;
  const ls = (iss?.labels || []).map((l) => l.name);
  if (isPermanentTracker(iss)) return false; // issue-contatore/tracker permanente, mai eleggibile
  if (ls.includes(LBL_FIX) || ls.includes(LBL_QUEUED)) return false; // in lavorazione/coda
  // Lo stadio di decomposizione è "in lavorazione" quanto la coda fix: una
  // issue in coda decompose, in decomposizione, o un padre decomposto in attesa
  // delle figlie NON vanno chiusi per inattività — il PARENT-CLOSE li chiude
  // quando le figlie sono chiuse, che è l'esito giusto.
  if (ls.includes(LBL_DECOMP_QUEUED) || ls.includes(LBL_DECOMP) || ls.includes(LBL_DECOMPOSED)) return false;
  const created = Date.parse(iss?.createdAt);
  if (Number.isNaN(created)) return false; // data illeggibile → non chiudere
  return (now - created) / 86_400_000 >= ageOutDays;
}

/**
 * Un'issue è eleggibile all'age-out close? Puro (niente gh) → testabile.
 * Vero se: è queue-managed (qualunque categoria autofix ≠ crawler, non più
 * solo follow-up), NON marcata `agent:no-age-out` (issue-contatore/tracker
 * permanente, #5615), NON in lavorazione (né `agent:fix` né
 * `agent:fix-queued`), creata da ≥ageOutDays E inattiva da ≥inactiveDays. I
 * `fu-parked` ricadono qui (non sono in coda). Il chiamante aggiunge la
 * guardia "nessuna PR aperta" (impura).
 *
 * L'INATTIVITÀ si misura sull'ultimo evento SIGNIFICATIVO quando il chiamante
 * riesce a leggerlo (`significantAt`), e su `updatedAt` solo come ripiego. È la
 * metà mai riparata del difetto del 2026-08-11: la starvation del PARKED-RETRY
 * fu chiusa misurando l'attività significativa nel cooldown, ma QUESTA funzione
 * continuava a leggere `updatedAt` — lo stesso campo che i monitor rinfrescano
 * ogni 2-3 ore sulle issue che hanno aperto loro. Con entrambe le uscite chiuse
 * lo stato non era transitorio ma STABILE: mai ritentate e mai chiuse.
 *
 * Misurato il 2026-08-23 sui due repo, con i default (10gg età, 7gg quiete):
 * sito 26 issue oltre i 10 giorni, 7 quiete su `updatedAt`, **intersezione
 * vuota** → `0` eleggibili; corpus idem, `0`. Non «poche»: zero, su entrambi,
 * cioè un'uscita chiusa al 100% mentre la coda saliva di +38 (sito) e +28
 * (corpus) issue in 7 giorni. Rimisurando sull'evento significativo: 6 sul
 * sito, con casi come #5657 a `idle(updatedAt)=0,08g` contro
 * `idle(reale)=10,97g` — due ordini di grandezza di scarto, tutto rumore di bot.
 *
 * La direzione è sicura per costruzione: un evento significativo è un
 * SOTTOINSIEME degli eventi che alzano `updatedAt`, quindi
 * `significantAt ≤ updatedAt` e l'inattività misurata così è sempre ≥ quella
 * misurata su `updatedAt`. Passare `significantAt` può solo rendere eleggibili
 * issue che prima non lo erano, mai il contrario — e chi è già eleggibile su
 * `updatedAt` lo resta senza spendere la lettura.
 *
 * @param {{title?: string, labels?: Array<{name:string}>, createdAt?: string, updatedAt?: string}} iss
 * @param {{now:number, ageOutDays:number, inactiveDays:number, significantAt?:number|null}} opts
 */
export function isAgeOutEligible(iss, { now, ageOutDays, inactiveDays, significantAt = null }) {
  if (!isAgeOutCandidate(iss, { now, ageOutDays })) return false;
  const updated = Date.parse(iss?.updatedAt);
  // Ripiego su `updatedAt` solo se non c'è una misura significativa: un
  // `significantAt` illeggibile non deve MAI far chiudere al buio.
  const idleFrom = Number.isFinite(significantAt) ? significantAt : updated;
  if (!Number.isFinite(idleFrom)) return false; // date illeggibili → non chiudere
  return (now - idleFrom) / 86_400_000 >= inactiveDays;
}

// --- INATTIVITÀ SIGNIFICATIVA vs `updatedAt` (starvation del PARKED-RETRY) ---
// `updatedAt` di GitHub si alza a OGNI commento, compresi quelli dei bot. I
// monitor che hanno APERTO queste issue le ri-commentano ogni 2-3 ore («🔁
// Recurrence on workflow run»), quindi le issue più sorvegliate non raggiungono
// MAI la quiete richiesta dal cooldown del PARKED-RETRY e restano escluse dalla
// riparazione per sempre. Il rinfresco automatico è esattamente ciò che le
// esclude dal venire riparate.
//
// Misurato il 2026-08-11 sulle 35 issue aperte del sito: 19 candidate
// `fu-parked` superano tutti gli altri filtri, **zero** superano il cooldown —
// nessuna arriva a 5 giorni di `updatedAt` fermo (il massimo osservato è 2,67g,
// il minimo 0,02g). Le vittime sono le `fu-prio:high` di SEO, cioè le più
// preziose: #5321 (24 commenti/14gg, gap max 0,86g), #5429 (14, 0,35g), #5323
// (11, 1,00g), #5341 (9, 0,54g).
//
// L'ironia che rende lo stato STABILE invece che transitorio: lo stesso
// `updatedAt` che le affama le protegge anche dall'age-out close, che legge lo
// stesso identico campo (`AGEOUT_INACTIVE_DAYS`, vedi `isAgeOutEligible` sopra)
// → limbo permanente, mai ritentate e mai chiuse.
//
// La fix cambia QUALE tempo si misura, non quanto se ne aspetta:
// `RETRY_COOLDOWN_DAYS`, `MAX_REPARK_GEN` e `RETRY_MAX_PER_RUN` restano
// invariati (abbassati apposta il 2026-06-30 per frugalità di quota; il cap
// 1/run resta l'unica protezione che conta sul volume).

// Riconoscere un bot NON è una lista da mantenere a mano — e questo repo lo
// dimostra da solo. Le due forme in cui GitHub espone lo stesso attore:
//   • REST   `/issues/N/comments` → `user.login: "github-actions[bot]"`,
//                                   `user.type: "Bot"`   ← flag AUTORITATIVO
//   • GraphQL (`gh issue view --json comments`) → `author.login:
//                                   "github-actions"`, nessun flag, NESSUN suffisso
// Verificato il 2026-08-11 sulle 19 candidate del pool: 145 commenti di bot su
// 185, da TRE bot distinti — `github-actions[bot]` (118), `claude[bot]` (24) e
// `frontaliere-automation[bot]` (3). Il terzo è la prova del perché la sola
// allowlist non basta: è comparso senza che nessuno lo aggiungesse a niente, e
// in GraphQL si chiama `frontaliere-automation`, senza suffisso — una regola
// basata solo sul suffisso lo mancherebbe, una basata solo sull'allowlist pure.
// Un bot non riconosciuto rimette la sua issue in starvation IN SILENZIO: è
// esattamente il difetto che questa fix chiude, e non deve poter tornare per il
// solo fatto che è nato un nuovo workflow.
//
// Perciò il cooldown legge i commenti dalla REST (`issueCommentsRest`), dove il
// flag `user.type` arriva da GitHub e si mantiene da solo. `isBotLogin` resta
// come fallback per la forma GraphQL, che il resto di questo file usa già.
export const BOT_COMMENT_LOGINS = new Set(['github-actions', 'claude', 'frontaliere-automation']);

/**
 * Fallback per la forma GraphQL, dove non esiste alcun flag: suffisso `[bot]`
 * (regola generale) oppure allowlist dei bot osservati su questo repo (i login
 * GraphQL sono nudi, quindi il suffisso da solo non li vedrebbe). Login
 * assente/illeggibile → `false`: non si ignora mai una voce potenzialmente
 * umana per un campo mancante. Pura → testabile.
 * @param {string|undefined} login
 */
export function isBotLogin(login) {
  const l = String(login || '').trim().toLowerCase();
  if (!l) return false;
  if (l.endsWith('[bot]')) return true;
  return BOT_COMMENT_LOGINS.has(l);
}

/**
 * Vero se il commento è stato scritto da un bot. Accetta entrambe le forme:
 * REST (`user.type === 'Bot'`, autoritativo → nessuna manutenzione) e GraphQL
 * (`author.login`, via `isBotLogin`). Pura → testabile.
 * @param {{user?: {login?: string, type?: string}, author?: {login?: string}}} comment
 */
export function isBotComment(comment) {
  if (String(comment?.user?.type || '') === 'Bot') return true;
  return isBotLogin(comment?.user?.login ?? comment?.author?.login);
}

/**
 * Offset della finestra di scansione rotante, su un pool più grande del cap.
 *
 * La rotazione (2026-08-21) esisteva già ed era la diagnosi giusta: con un cap
 * fisso e un ordine di `gh` stabile, le eccedenti sarebbero SEMPRE le stesse e
 * il «rinviate al prossimo tick» del log sarebbe una bugia. Ma il PASSO era di
 * UNA posizione per tick, mentre il commento accanto dichiarava copertura «in
 * ⌈pool/cap⌉ tick»: l'invariante documentata non era quella fornita dal codice.
 *
 * Con passo 1 la finestra `[offset, offset+cap)` impiega fino a `pool - cap`
 * tick a raggiungere una data posizione — sui numeri del sito del 2026-08-23
 * (pool 44, cap 25) sono 19 tick, cioè **~6,5 ore**, non i 2 tick (~40 min)
 * promessi. Nel frattempo le uniche candidate ri-accodabili restano invisibili:
 * misurate 4 sopra il cooldown, di cui 2 non capability-scoped (#4854 e #6017,
 * quest'ultima `fu-prio:high`), e ZERO `PARKED-RETRY` negli ultimi 30 run.
 *
 * Avanzare di `cap` posizioni per tick rende vera l'invariante dichiarata: le
 * finestre di tick consecutivi sono adiacenti e non sovrapposte, quindi il pool
 * è coperto in ⌈pool/cap⌉ tick esatti. Il costo per run non cambia — sono
 * sempre e solo `cap` letture.
 *
 * Puro (l'orologio è un parametro) → testabile senza rete né `Date.now()`.
 *
 * @param {number} poolSize
 * @param {{scanMax:number, now:number, periodMs:number}} opts
 * @returns {number} offset in [0, poolSize)
 */
export function scanWindowOffset(poolSize, { scanMax, now, periodMs }) {
  const n = Number(poolSize) || 0;
  if (n <= 0) return 0;
  // Pool che ci sta tutto nella finestra → nessuna rotazione da fare: ruotare
  // cambierebbe solo l'ordine di lettura senza cambiare CHI viene letto.
  if (!scanMax || scanMax <= 0 || n <= scanMax) return 0;
  if (!periodMs || periodMs <= 0 || !Number.isFinite(now)) return 0;
  const tick = Math.floor(now / periodMs);
  return ((tick * scanMax) % n + n) % n;
}

function defaultScanKey(item) {
  if (item && typeof item === 'object') return item.number ?? item.id ?? null;
  return item;
}

function compareScanKeys(a, b) {
  const as = String(a);
  const bs = String(b);
  const an = Number(as);
  const bn = Number(bs);
  if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
  return as.localeCompare(bs);
}

/**
 * Cursor stabile per pool il cui ordine/numero di elementi cambia fra le run.
 *
 * Il ramo `cursor` ordina per una chiave d'identità, poi riparte dal primo
 * elemento strettamente successivo al cursore. Se il cursore è oltre la coda
 * corrente, il giro ricomincia dalla testa: rimozioni e inserimenti non
 * cambiano la posizione relativa degli elementi già presenti. Il ramo senza
 * cursore conserva la rotazione a tempo usata dagli altri pass storici.
 *
 * @param {Array<unknown>} pool
 * @param {{scanMax?:number, now?:number, periodMs?:number, cursor?:unknown, getKey?:(item:unknown)=>unknown}} opts
 * @returns {Array<unknown>}
 */
export function rotateForScan(pool, opts = {}) {
  const items = Array.isArray(pool) ? pool : [];

  if (Object.prototype.hasOwnProperty.call(opts, 'cursor')) {
    const getKey = typeof opts.getKey === 'function' ? opts.getKey : defaultScanKey;
    const keyed = items
      .map((item, index) => ({ item, index, key: getKey(item) }))
      .filter(({ key }) => key !== null && key !== undefined && String(key) !== '')
      .sort((a, b) => compareScanKeys(a.key, b.key) || a.index - b.index);
    if (!keyed.length) return [];

    const cursor = opts.cursor === null || opts.cursor === undefined
      ? null
      : String(opts.cursor);
    const start = cursor === null
      ? 0
      : keyed.findIndex(({ key }) => compareScanKeys(key, cursor) > 0);
    const offset = start === -1 ? 0 : start;
    return [...keyed.slice(offset), ...keyed.slice(0, offset)].map(({ item }) => item);
  }

  const off = scanWindowOffset(items.length, opts);
  return off ? [...items.slice(off), ...items.slice(0, off)] : items;
}

/** Marker HTML del cursore persistito del pass `parent-close`. */
export function parentCloseCursorMarkerBody(cursor) {
  return `<!-- ${PARENT_CLOSE_CURSOR_MARKER}: ${String(cursor)} -->`;
}

/**
 * Legge l'ultimo marker del cursore dai commenti di una issue.
 * @param {Array<{body?:string,url?:string}>|null} comments
 * @returns {{cursor:string, commentId:string|null}|null}
 */
export function parentCloseCursorFromComments(comments) {
  if (!Array.isArray(comments)) return null;
  let found = null;
  for (const comment of comments) {
    const match = PARENT_CLOSE_CURSOR_RE.exec(String(comment?.body || ''));
    if (!match) continue;
    const id = String(comment?.id || '').match(/^\d+$/)?.[0]
      || /issuecomment-(\d+)/.exec(String(comment?.url || ''))?.[1]
      || /\/issues\/comments\/(\d+)(?:[/?#]|$)/.exec(String(comment?.url || ''))?.[1]
      || null;
    found = { cursor: match[1], commentId: id };
  }
  return found;
}

/**
 * Timestamp (epoch ms) dell'ultimo evento SIGNIFICATIVO della issue — cioè un
 * evento che dice qualcosa sul suo STATO, invece di limitarsi a rinfrescarla:
 *
 *  - un commento di un autore NON-bot (qualcuno ha davvero detto qualcosa);
 *  - un commento che porta un marker `FIX_OUTCOME`, anche se di un bot: è il
 *    verdetto con cui il fixer chiude una run, quindi la migliore
 *    approssimazione DISPONIBILE del momento del park — che è una pura mutazione
 *    di label e non ha alcun timestamp nel JSON delle issue — e non costa
 *    nessuna chiamata in più, perché i commenti sono già quelli letti qui.
 *    Non ricorre: una issue parkata non viene promossa, quindi non produce nuovi
 *    verdetti. È questo termine a impedire che «ignora i bot» degeneri in
 *    «ri-accoda subito un park di un'ora fa»;
 *  - in mancanza di entrambi, la CREAZIONE della issue.
 *
 * Fuori resta il rumore che causa la starvation: ping ricorrenti dei monitor,
 * digest, commenti di aggiornamento automatico.
 *
 * INVARIANTE: il valore è sempre ≤ `updatedAt`, perché ognuno di questi eventi
 * bumpa `updatedAt`. Quindi il pool calcolato con questa funzione è un
 * SOVRAINSIEME di quello calcolato con `updatedAt`: la fix non può escludere
 * nulla che oggi entri. Pura (niente gh) → testabile.
 *
 * Accetta entrambe le forme di commento: REST (`created_at`, `user`) e GraphQL
 * (`createdAt`, `author`).
 *
 * @param {{createdAt?: string, created_at?: string}} iss
 * @param {Array<{body?: string, createdAt?: string, created_at?: string, author?: {login?: string}, user?: {login?: string, type?: string}}>} comments
 * @returns {number|null} epoch ms, o null se nessuna data è leggibile
 */
export function lastSignificantActivityAt(iss, comments) {
  const created = Date.parse(iss?.createdAt ?? iss?.created_at);
  let at = Number.isNaN(created) ? -Infinity : created;
  for (const c of comments || []) {
    const t = Date.parse(c?.createdAt ?? c?.created_at);
    if (Number.isNaN(t) || t <= at) continue;
    if (!isBotComment(c) || FIX_OUTCOME_RE.test(String(c?.body || ''))) at = t;
  }
  return at === -Infinity ? null : at;
}

/**
 * La issue parkata ha superato il cooldown di ri-accodo? Misura l'inattività
 * dall'ultimo evento significativo (vedi sopra), non da `updatedAt`. Date
 * tutte illeggibili → `false` (non ri-accodare al buio). Pura → testabile.
 *
 * L'interruttore on/off resta del chiamante (`RETRY_COOLDOWN_DAYS > 0` disabilita
 * l'intero pass): qui `cooldownDays = 0` significa letteralmente «nessuna attesa».
 *
 * @param {{createdAt?: string}} iss
 * @param {Array<{body?: string, createdAt?: string, author?: {login?: string}}>} comments
 * @param {{now: number, cooldownDays: number}} opts
 */
export function isRetryCooldownElapsed(iss, comments, { now, cooldownDays }) {
  const at = lastSignificantActivityAt(iss, comments);
  if (at === null) return false;
  return (now - at) / 86_400_000 >= cooldownDays;
}

function gh(args, { json = true } = {}) {
  const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return json ? JSON.parse(out) : out;
}

/**
 * Normalizza una pagina REST `issues` e scarta le pull request, che l'endpoint
 * GitHub include ma `gh issue list` escludeva. `null` significa risposta
 * malformata: non è mai lecito convertirla in una coda vuota.
 *
 * La lunghezza raw serve al paginatore per distinguere una pagina composta da
 * sole PR da una pagina terminale. Le issue conservano la forma che i filtri
 * storici del drainer si aspettano (`createdAt`, `updatedAt`, labels.name).
 */
function isFiniteDateString(value) {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

export function normalizeIssuePage(raw) {
  if (!Array.isArray(raw)) return null;
  const rows = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const number = Number(item.number);
    const title = item.title;
    const labels = item.labels;
    const createdAt = item.createdAt ?? item.created_at;
    const updatedAt = item.updatedAt ?? item.updated_at;
    if (!Number.isInteger(number) || number <= 0 || typeof title !== 'string'
      || !Array.isArray(labels) || !isFiniteDateString(createdAt)
      || !isFiniteDateString(updatedAt)) return null;
    const normalizedLabels = [];
    for (const label of labels) {
      const name = typeof label === 'string' ? label : label?.name;
      if (typeof name !== 'string' || !name) return null;
      normalizedLabels.push({ name });
    }
    const body = item.body == null ? '' : item.body;
    if (typeof body !== 'string') return null;
    // `state` fa parte della proiezione: il PARENT-REARM decide sullo stato del
    // padre letto da GitHub e resta fail-closed quando manca. Senza questo
    // campo ogni padre riaperto risultava «unreadable» e nessuno veniva
    // riarmato (misurato il 2026-10-06 nella run 37544637026: 3 padri saltati a
    // ogni tick). L'endpoint REST lo porta sempre; una riga che non lo ha resta
    // valida per gli altri pool, uno `state` che non e' una stringa e' una
    // risposta malformata.
    const state = item.state;
    if (state !== undefined && state !== null && typeof state !== 'string') return null;
    // The REST issues endpoint is shared with pull requests. A PR is a valid
    // API row, but it is not an issue in any of the drainer pools.
    if (item.pull_request) continue;
    rows.push({
      number, title, body, labels: normalizedLabels, createdAt, updatedAt,
      ...(state ? { state } : {}),
    });
  }
  return { rows, pageLength: raw.length };
}

/**
 * Stato di una issue come lo porta la riga dello snapshot. `null` significa
 * che la PROIEZIONE non lo contiene: e' un difetto di cablaggio da segnalare,
 * non una issue illeggibile da ritentare al tick successivo.
 */
export function snapshotIssueState(row) {
  return typeof row?.state === 'string' && row.state ? row.state : null;
}

/**
 * Complete, testable pagination state machine for remote snapshots.
 *
 * `beforePage` is called before every remote read. Returning false records a
 * budget stop while preserving rows already read; callers must treat both an
 * empty and a non-empty incomplete result as unsafe for mutation.
 */
export function scanPaginatedRows(fetchPage, {
  pageSize = ISSUE_LIST_PAGE_SIZE,
  beforePage = () => true,
  normalize = normalizeIssuePage,
  maxPages = 10_000,
} = {}) {
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    if (!beforePage(page)) return { complete: false, reason: 'budget', rows, pages: page - 1 };
    let raw;
    try {
      raw = fetchPage(page);
    } catch {
      return { complete: false, reason: 'error', rows, pages: page - 1 };
    }
    const parsed = normalize(raw);
    if (!parsed || !Number.isInteger(parsed.pageLength) || parsed.pageLength < 0
      || parsed.pageLength > pageSize || !Array.isArray(parsed.rows)) {
      return { complete: false, reason: 'malformed', rows, pages: page };
    }
    rows.push(...parsed.rows);
    // Page size, not normalized issue count, is the terminal condition: a full
    // page can contain only pull requests and still require another request.
    if (parsed.pageLength < pageSize) return { complete: true, reason: null, rows, pages: page };
  }
  return { complete: false, reason: 'page-limit', rows, pages: maxPages };
}

export function scanPaginatedIssuePages(fetchPage, options = {}) {
  return scanPaginatedRows(fetchPage, options);
}

function issueSnapshot(label, what) {
  const queryLabel = label == null ? '' : `&labels=${encodeURIComponent(label)}`;
  const scan = scanPaginatedIssuePages(
    (page) => gh(['api', `repos/${REPO}/issues?state=open&per_page=${ISSUE_LIST_PAGE_SIZE}&page=${page}${queryLabel}`]),
    {
      beforePage: (page) => budget.take(`${what} pagina ${page}`, ISSUE_LIST_PAGE_COST_MS),
    },
  );
  if (!scan.complete) {
    console.log(`::warning::${what}: snapshot incompleta (${scan.reason}, ${scan.rows.length} issue già lette) → nessuna mutazione basata su questo listing; retry al prossimo tick.`);
  }
  return scan;
}

/**
 * Complete, paginated open-PR scan used only for the daily item mutex.  This is
 * intentionally separate from the historical overlap map: that map is
 * fail-open for a transient diff failure, while a daily item must never be
 * promoted when we cannot prove that no claiming PR exists.
 */
function loadOpenPrsForDailyMutex() {
  try {
    const raw = gh([
      'api', `repos/${REPO}/pulls?state=open&per_page=100`,
      '--paginate', '--slurp',
    ]);
    const prs = parseOpenGroupPrs(raw);
    if (!prs) {
      return { ok: false, prs: [] };
    }
    return { ok: true, prs };
  } catch {
    return { ok: false, prs: [] };
  }
}

/** Complete open-PR snapshot for the B19 leader/branch mutex. */
function loadOpenPrsForGroupMutex() {
  try {
    const raw = gh([
      'api', `repos/${REPO}/pulls?state=open&per_page=${ISSUE_LIST_PAGE_SIZE}`,
      '--paginate', '--slurp',
    ]);
    const prs = parseOpenGroupPrs(raw);
    return prs ? { ok: true, prs } : { ok: false, prs: [] };
  } catch {
    return { ok: false, prs: [] };
  }
}

/** Quante run issue-fix sono in volo (queued|in_progress). 0 = slot libero. */
function inFlightFixCount() {
  let n = 0;
  for (const status of ['queued', 'in_progress']) {
    try {
      const runs = gh([
        'run', 'list', '--workflow', 'issue-fix.yml',
        '--status', status, '--json', 'databaseId', '--limit', '20',
      ]);
      n += Array.isArray(runs) ? runs.length : 0;
    } catch {
      // su errore transient API conta come "occupato" (conservativo: non promuovere)
      return Number.POSITIVE_INFINITY;
    }
  }
  return n;
}

// I listing issue non usano più un cap di `gh issue list`: ogni categoria viene
// letta per pagine REST fino alla pagina terminale. Una pagina mancante, un
// errore o una risposta malformata lascia lo stage senza mutazioni; solo una
// pagina vuota realmente terminale rappresenta una coda vuota valida.
// Il pass PARKED-WIP può fare fino a quattro letture/mutazioni per candidato
// (compare, PR aperta, commenti, merge) e non deve consumare l'intero tick prima
// del rescue ordinario. Il cap è indipendente dal deadline-budget: protegge
// anche i run locali o i workflow che non esportano una deadline.
const PARKED_WIP_MAX_PER_RUN = intFromEnv('FOLLOWUP_PARKED_WIP_MAX_PER_RUN', 25);

function listIssues(label) {
  return issueSnapshot(label, `issue aperte con label \`${label}\``);
}

/** Elenco della coda con body, usato solo dal planner dei gruppi. Il caller
 * controlla `complete`: su errore di lettura non si prende alcuna decisione di
 * raggruppamento e il flusso singolo resta il fallback sicuro. */
function listIssuesWithBodies(label) {
  return issueSnapshot(label, `issue raggruppabili con label \`${label}\``);
}

/** Quante run issue-decompose sono in volo (queued|in_progress). Gemello di
 * `inFlightFixCount` per lo stadio di decomposizione: serve al rescue per non
 * yankare `agent:decompose` da una run VIVA (una run planner può durare
 * decine di minuti, ben oltre ORPHAN_MIN_AGE_MIN). Conservativo su errore. */
function inFlightDecomposeCount() {
  let n = 0;
  for (const status of ['queued', 'in_progress']) {
    try {
      const runs = gh([
        'run', 'list', '--workflow', 'issue-decompose.yml',
        '--status', status, '--json', 'databaseId', '--limit', '20',
      ]);
      n += Array.isArray(runs) ? runs.length : 0;
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }
  return n;
}

// Age-out scorre TUTTE le categorie queue-managed (non solo `follow-up`, dal
// 2026-07-05), quindi non può più filtrare lato-API su una singola label:
// serve l'elenco open completo, poi isAgeOutEligible/isQueueManaged filtrano
// in-process. Il cap resta solo sulle azioni (`AGEOUT_MAX_PER_RUN`), non sulla
// snapshot: il listing completo è necessario per non perdere le più vecchie.
function listAllOpenIssues() {
  return issueSnapshot(null, 'issue aperte');
}

/**
 * Conversione fail-closed per gli stadi mutanti. Una coda vuota valida ha
 * `complete:true` e passa; una snapshot vuota ma incompleta non può diventare
 * «nessun candidato», perché nasconderebbe proprio gli item fuori pagina.
 */
function completeRows(scan, stage) {
  if (scan?.complete === true && Array.isArray(scan.rows)) return scan.rows;
  const count = Array.isArray(scan?.rows) ? scan.rows.length : 0;
  console.log(`::warning::${stage}: snapshot non completa (${scan?.reason || 'unavailable'}, ${count} issue) → stadio saltato senza mutazioni.`);
  return [];
}

const names = (iss) => (iss.labels || []).map((l) => l.name);
const has = (iss, n) => names(iss).includes(n);
/**
 * Un claim locale o remoto rende l'issue di proprietà di un altro worker.
 * È volutamente fail-closed: un owner label senza il mutex base è comunque
 * uno stato transitorio che il drainer non deve strappare via alla flotta.
 * Pura → testabile.
 */
export function hasActiveAgentClaim(iss) {
  const ls = names(iss);
  return ls.includes(LBL_IN_PROGRESS) || ls.includes(LBL_LOCAL) || ls.includes(LBL_REMOTE);
}
const attemptOf = (iss) => {
  const m = names(iss).map((n) => /^fu-attempt:(\d+)$/.exec(n)).find(Boolean);
  return m ? parseInt(m[1], 10) : 0;
};
const prioRank = (iss) => (has(iss, 'fu-prio:high') ? 0 : 1); // high prima

// Fairness bounded dello slot issue-fix: la priorità resta dominante, ma una
// issue che ha appena tenuto lo slot non può restare sempre in testa quando la
// coda viene ricostruita a ogni tick. Il valore è validato come intero decimale
// e clampato a un massimo operativo: un env `NaN` o enorme non può trasformare
// la misura in una scansione illimitata. La lettura della timeline avviene
// soltanto dopo una snapshot queued completa.
const SLOT_FAIRNESS_SCAN_MAX_OPERATIONAL = 25;
export const SLOT_FAIRNESS_SCAN_MAX = Math.min(
  intFromEnv('FOLLOWUP_SLOT_FAIRNESS_SCAN_MAX', 5),
  SLOT_FAIRNESS_SCAN_MAX_OPERATIONAL,
);

export function slotFairnessWindow(queued, { scanMax = SLOT_FAIRNESS_SCAN_MAX, prioOf = prioRank } = {}) {
  const list = Array.isArray(queued) ? queued : [];
  if (list.length < 2 || scanMax < 2) return [];
  const headPrio = prioOf(list[0]);
  const win = [];
  for (const iss of list) {
    if (prioOf(iss) !== headPrio) break;
    win.push(iss);
    if (win.length >= scanMax) break;
  }
  return win.length > 1 ? win : [];
}

export function slotFairnessOrder(queued, promotedAtBy, { scanMax = SLOT_FAIRNESS_SCAN_MAX, prioOf = prioRank } = {}) {
  const list = Array.isArray(queued) ? queued.slice() : [];
  const win = slotFairnessWindow(list, { scanMax, prioOf });
  if (!win.length) return list;
  const get = (n) => {
    const value = promotedAtBy instanceof Map ? promotedAtBy.get(n) : promotedAtBy?.[n];
    return Number.isFinite(value) ? value : 0;
  };
  return [...win.slice().sort((a, b) => get(a.number) - get(b.number)), ...list.slice(win.length)];
}

// --- PARKED-RETRY: ri-accoda i parked ritentabili (convergenza backlog) -------
// Un follow-up va `fu-parked` dopo MAX_ATTEMPTS fix falliti. Molti fallirono per
// cause ORA risolte (cap turni #1919/#1952, aggregate-sweep #1979, drift #2007):
// restano un pool stagnante che NON drena fino all'age-out 10gg. Questo ri-prova
// i parked con il fixer migliorato, BOUNDED (no loop infinito):
//   - skip WF-scope (capability-guard: il fixer CI non può toccare workflows →
//     re-fail garantito; restano umani/age-out);
//   - cooldown: solo parked fermi da ≥ RETRY_COOLDOWN_DAYS. «Fermi» si misura
//     sull'ultimo evento SIGNIFICATIVO (`lastSignificantActivityAt`), non su
//     `updatedAt`: i commenti dei bot rinfrescano `updatedAt` senza dire nulla
//     sullo stato, e le issue sorvegliate da un monitor non arrivavano mai a
//     5 giorni di quiete — restavano escluse dalla riparazione per sempre;
//   - generation-cap: `fu-reparked:N` ≤ MAX_REPARK_GEN (poi resta parked stabile);
//   - cap/run anti-burst.
// Token-frugality (2026-06-30): default abbassati per strozzare il ri-burn di
// quota Max sui parked già falliti MAX_ATTEMPTS×. Cooldown 2→5gg (ri-prova meno
// spesso), repark-gen 2→1 (un solo giro di retry, poi parked stabile fino
// all'age-out), cap/run 5→1 (no burst di run Claude su pool a basso rendimento).
// Override via env se serve più aggressività di convergenza.
const RETRY_COOLDOWN_DAYS = intFromEnv('FOLLOWUP_RETRY_COOLDOWN_DAYS', 5);
// Variante per le parcheggiate `fu-data-pending` (vedi il detector omonimo):
// `RETRY_COOLDOWN_DAYS` risponde a «quanto aspettare prima di RI-TENTARE un fix
// fallito»; una data-pending non ha fallito niente — dichiara che la finestra di
// osservazione non è ancora trascorsa, e le finestre citate dai bullet reali
// («due o tre run consecutivi», «baseline post-merge») sono dell'ordine della
// settimana. Ri-accodarla a 5 giorni rifà lo stesso run contro lo stesso dato
// mancante. Default = 2× il cooldown normale; env dedicata per tararlo senza
// toccare l'altro.
const DATA_PENDING_COOLDOWN_DAYS = intFromEnv('FOLLOWUP_DATA_PENDING_COOLDOWN_DAYS', RETRY_COOLDOWN_DAYS * 2);
/** Cooldown in giorni applicabile a QUESTA parcheggiata. Pura → testabile. */
export function cooldownDaysFor(iss, { base = RETRY_COOLDOWN_DAYS, dataPending = DATA_PENDING_COOLDOWN_DAYS } = {}) {
  return (iss?.labels || []).some((l) => l?.name === LBL_DATA_PENDING) ? dataPending : base;
}
const MAX_REPARK_GEN = intFromEnv('FOLLOWUP_MAX_REPARK_GEN', 1);
const RETRY_MAX_PER_RUN = intFromEnv('FOLLOWUP_RETRY_MAX_PER_RUN', 1);
// Il cooldown si misura sull'ultimo evento SIGNIFICATIVO, non su `updatedAt`
// (vedi `lastSignificantActivityAt`), e leggerlo costa una `gh issue view --json
// comments` per candidata. Due limiti tengono il costo bounded e indipendente
// dalla lunghezza del backlog:
//  • si legge SOLO chi `updatedAt` da solo escluderebbe. Chi è già quieto entra
//    nel pool con zero chiamate in più, esattamente come prima di questa fix
//    (l'invariante «significativo ≤ updatedAt» rende il salto sicuro);
//  • cap per run, sullo stesso modello di `QUOTA_SCAN_MAX`. 25 copre con margine
//    le 19 candidate misurate il 2026-08-11; l'eccedenza è dichiarata nel log e
//    rivalutata al tick successivo (AGENTS.md "no silent cap").
const RETRY_COMMENT_SCAN_MAX = intFromEnv('FOLLOWUP_RETRY_COMMENT_SCAN_MAX', 25);
// Costo di una singola lettura commenti per il budget di run: una `gh issue
// view`, molto meno della coppia comment+edit di `ITEM_COST_MS`.
const COMMENT_SCAN_COST_MS = intFromEnv('FOLLOWUP_COMMENT_SCAN_COST_MS', 3_000);
const reparkGenOf = (iss) => {
  const m = names(iss).map((n) => /^fu-reparked:(\d+)$/.exec(n)).find(Boolean);
  return m ? parseInt(m[1], 10) : 0;
};

/**
 * Filtro di ammissione al pool del PARKED-RETRY, sulle sole label (puro, niente
 * `gh`) → testabile. Estratto dalla catena di `.filter()` inline (#5544) perché
 * «un tracker non entra mai nel pool» dev'essere un'asserzione vera su questa
 * funzione, non un controllo sul testo del sorgente.
 *
 * Esclude: chi non è queue-managed; chi è già in lavorazione o in coda; chi è già
 * differito con `automation-deferred` (too-large); i tracker permanenti (vedi
 * `isPermanentTracker`); chi ha esaurito il generation-cap.
 *
 * NB: nessuna di queste condizioni dipende dalla capacità del token. Il
 * capability-guard (WF-scope / secrets-scope) è una decisione DIVERSA e si applica
 * dopo, per candidata, in `isCapabilityScoped`.
 * @param {{number?: number, title?: string, labels?: Array<{name:string}>}} iss
 */
export function isReparkableCandidate(iss) {
  if (hasActiveAgentClaim(iss)) return false;
  if (!isQueueManaged(iss)) return false;
  if (has(iss, LBL_FIX) || has(iss, LBL_QUEUED)) return false; // già in lavoro/coda
  if (has(iss, LBL_DECOMP_QUEUED) || has(iss, LBL_DECOMP) || has(iss, LBL_DECOMPOSED)) return false; // nello stadio decompose
  if (has(iss, 'needs-human') || has(iss, LBL_AUTOMATION_DEFERRED)) return false; // già differita/escalata
  if (isPermanentTracker(iss)) return false;                   // tracker permanente (#5615/#5544)
  return reparkGenOf(iss) < MAX_REPARK_GEN;                    // generation-cap
}
/**
 * Ammissione al pool del RESCUE CRAWLER (#5514), sulle sole label (puro, niente
 * `gh`) → testabile. È il COMPLEMENTO esatto di `stuckFix` dentro `agent:fix`:
 * chi non è queue-managed, non è già in coda/parcheggiato/escalato, e non è un
 * padre decomposto.
 *
 * L'esclusione dei pin (`isFixerExempt`) non è ridondante ed è la ragione per
 * cui questo filtro vive qui invece che inline: «non queue-managed» significava
 * «crawler» finché `classifyIssue` restituiva solo `fix`/`queue`. Da quando un
 * pin `keep-open`/`agent:no-age-out` porta `route='none'` (#7648), il
 * complemento è «i crawler PIÙ i pinnati», e senza il guard il rescue crawler
 * ri-armerebbe con `agent:fix` proprio le issue che il pin toglie dal ciclo —
 * per la sola ragione che non sono in coda.
 * @param {{number?: number, title?: string, labels?: Array<{name:string}>}} iss
 */
export function isCrawlerRescueCandidate(iss) {
  if (hasActiveAgentClaim(iss)) return false;
  if (isQueueManaged(iss)) return false;      // quelli li prende `stuckFix`
  if (isFixerExempt(names(iss))) return false; // pin fuori dal ciclo (#7648)
  if (has(iss, LBL_QUEUED) || has(iss, LBL_PARKED)
      || has(iss, 'needs-human') || has(iss, LBL_AUTOMATION_DEFERRED)) return false;
  return !isDecomposedParent(iss);
}

/**
 * Un pin permanente o un defer tecnico possono essere aggiunti dopo la
 * promozione diretta a `agent:fix`, lasciando una route corrente `none`.
 * Questa riconciliazione riguarda solo quel routing stantio: non riattiva una
 * issue in coda e non tocca claim locali/remoti.
 * @param {{title?: string, body?: string, labels?: Array<string|{name:string}>}} iss
 */
export function isStaleDirectFixRouteCandidate(iss) {
  if (!has(iss, LBL_FIX) || has(iss, LBL_QUEUED) || hasActiveAgentClaim(iss)) return false;
  return classifyIssue(String(iss?.title || ''), names(iss), String(iss?.body || '')).route === 'none';
}

/** Gate pura del dequeue: ogni stato non verificabile lascia la route intatta. */
export function staleDirectFixRouteDecision(iss, {
  inFlight = Number.POSITIVE_INFINITY,
  liveClaimAllowed = false,
  hasOpenPr = null,
  settling = true,
} = {}) {
  if (!isStaleDirectFixRouteCandidate(iss)) {
    return { action: 'keep', reason: 'route non diretto o ancora eleggibile' };
  }
  if (inFlight !== 0) return { action: 'wait', reason: 'run issue-fix attiva o non leggibile' };
  if (!liveClaimAllowed) return { action: 'keep', reason: 'claim attivo o non leggibile' };
  if (hasOpenPr !== false) return { action: 'keep', reason: 'PR aperta o non verificabile' };
  if (settling) return { action: 'wait', reason: 'promozione nella finestra di assestamento' };
  return { action: 'dequeue', reason: 'la classificazione corrente restituisce route none' };
}

/** WF-scope = il fix toccherebbe .github/workflows (capability-guard) → non
 * auto-fixabile. Riusa `detectWorkflowScoped` (stesso detector di
 * `check-workflows-scope.mjs`, vedi `scripts/lib/workflow-scope-detect.mjs`)
 * invece di un regex locale sulla parola nuda "workflow": issue come
 * `Workflow Failure: <name>` (titolo generato da qualunque monitor CI, mai un
 * vero fix su `.github/workflows/**`) matchavano il bare-word e restavano
 * escluse per sempre dal PARKED-RETRY → mai ripescate → chiuse per age-out
 * senza che il loro fix reale (quasi sempre in `scripts/`/codice) fosse mai
 * ritentato (#5455). `detectWorkflowScoped` richiede un path `.yml`/`.yaml`
 * concreto E nessun path di codice non-workflow citato — niente falsi
 * positivi sulla parola da sola. null/errore → conservativo (skip retry, non
 * rischiare un re-fail garantito). */
function isWorkflowScoped(num, prefetched = null) {
  try {
    // `labels` is fetched (not just title/body) because the shared detector recognises a
    // monitor auto-file by the `ci-timeout` label as well as by the title prefix (#5595).
    // `prefetched` lets `isCapabilityScoped` reuse the SAME `gh issue view` for both
    // capability guards (#5838) instead of paying it twice per candidate.
    const d = prefetched
      || gh(['issue', 'view', String(num), '--repo', REPO, '--json', 'title,body,labels']);
    return detectWorkflowScoped(`${d?.title || ''}\n${d?.body || ''}`, {
      title: d?.title || '',
      labels: d?.labels,
    });
  } catch { return true; }
}


/**
 * Il fixer PUÒ pushare `.github/workflows/**` in questo run? (#5544)
 *
 * Stesso identico segnale del pre-flight di promozione qui sotto e del capability
 * guard di `issue-fix.yml`: `APP_TOKEN_WORKFLOWS`, che `scripts/ci/mint-app-token.mjs`
 * scrive su `$GITHUB_ENV` leggendo `permissions.workflows === 'write'` DALLA RISPOSTA
 * API del conio del token.
 *
 * NON è la presenza del token (#5288): il conio riesce — 201, token valido — anche
 * quando `workflows` è stato richiesto sull'installazione ma mai approvato; il permesso
 * semplicemente non compare fra i `permissions`. Gatare sulla presenza sbloccherebbe
 * candidate che il `git push` rifiuterebbe comunque, cioè la spesa che il parcheggio
 * esiste per evitare.
 *
 * Fail-closed: env non scritta o diversa da `'true'` → `false` → si parcheggia come
 * prima del 2026-08-06. Letta a ogni chiamata (non a load del modulo) perché
 * `mint-app-token.mjs` gira in uno step precedente dello stesso job.
 */
export function canPushWorkflowsFromEnv(env = process.env) {
  return env?.APP_TOKEN_WORKFLOWS === 'true';
}

/**
 * Capacità EFFETTIVA di pushare `.github/workflows/**` con l'identità di questo
 * run, da qualunque delle due sorgenti la porti.
 *
 * `APP_TOKEN_WORKFLOWS` descrive UNA sola identità — la GitHub App del sito,
 * scritta da `mint-app-token.mjs`. Il corpus non usa una App: pusha con
 * `GITHUB_PAT_NANAKO`, e su quel PAT lo scope `workflow` c'è (misurato il
 * 2026-08-24 su `x-oauth-scopes`: `…, repo, user, workflow, …`). Con il solo
 * controllo su `APP_TOKEN_WORKFLOWS` la risposta là era `false` per
 * costruzione, e il pre-flight parcheggiava come `blocked-workflows-scope` fix
 * che il PAT pushava benissimo: 8 verdetti in 7 giorni sul corpus, TUTTI emessi
 * dal pre-flight e non da Claude, con un messaggio che parla di «token GitHub
 * App» su un repo che non ne usa uno. Il guard bloccava una capacità posseduta.
 *
 * `PAT_WORKFLOWS_SCOPE` è l'altra metà, e la sua provenienza è la lezione di
 * #5288: la capacità si LEGGE, non si deduce dalla presenza di un token. La
 * scrive `scripts/ci/probe-workflow-scope.mjs` leggendo `x-oauth-scopes` dalla
 * risposta dell'API, esattamente come il conio della App legge `permissions`.
 * Questa funzione resta pura e legge solo env — deliberatamente: sondare qui
 * l'identità ambientale di `gh` legherebbe un guard di produzione a qualunque
 * token si trovi nella shell di chi lo esegue, incluso un laptop.
 *
 * FAIL-CLOSED in entrambi i rami: una variabile non scritta è `!== 'true'`.
 */
export function canPushWorkflows(env = process.env) {
  return canPushWorkflowsFromEnv(env) || env?.PAT_WORKFLOWS_SCOPE === 'true';
}

/**
 * Le due sorgenti di capacità, indicizzate per IDENTITÀ che le possiede.
 *
 * `canPushWorkflows()` è l'OR: risponde «esiste, in questo env, un'identità che
 * può pushare `.github/workflows/**`?». È la domanda giusta dove l'identità che
 * pusherà non è ancora scelta al momento della lettura — il pre-flight del
 * drainer decide se promuovere una follow-up a `issue-fix`, e quale delle due
 * credenziali userà quel run lo sa `issue-fix.yml`, non il drainer.
 *
 * Non è la domanda giusta dove il job ha GIÀ fissato l'identità di push. Lì
 * l'OR può dire `true` per una credenziale che quel `git push` non userà mai,
 * e il guasto arriva TARDI — dopo lo scaffolding, al push — travestito da
 * problema di generazione. È lo stesso difetto di forma di #5288 spostato di un
 * passo: là si deduceva la capacità dalla PRESENZA del token, qui la si legge
 * bene ma per il token sbagliato.
 */
export const WORKFLOWS_CAPABILITY_SOURCES = Object.freeze({
  app: 'APP_TOKEN_WORKFLOWS',
  pat: 'PAT_WORKFLOWS_SCOPE',
});

/**
 * Capacità di pushare `.github/workflows/**` con UNA identità dichiarata.
 *
 * Da usare nei job che hanno già pinnato la credenziale di push (es. lo step
 * «Promote validated crawlers» di `prospector-loop.yml`, che riscrive il remote
 * su `x-access-token:${APP_TOKEN}`): una sola sorgente per identità, così la
 * capacità letta e l'identità che pusha non possono divergere.
 *
 * FAIL-CLOSED: identità assente, vuota o non riconosciuta → `false`. Un job che
 * non dichiara con cosa pusha non ottiene il permesso per default — al più
 * rinuncia a un passo opzionale, che è il costo giusto rispetto a scoprire il
 * rifiuto dopo aver lavorato.
 */
export function canPushWorkflowsAs(identity, env = process.env) {
  const key = WORKFLOWS_CAPABILITY_SOURCES[String(identity ?? '').trim().toLowerCase()];
  return key ? env?.[key] === 'true' : false;
}

/**
 * Capability-guard UNICO per il parked-retry: WF-scope **o** secrets-scope, con una
 * sola `gh issue view` invece di due.
 *
 * Il ramo WF-scope è CONDIZIONATO alla capacità reale (#5544). Fino ad allora era
 * incondizionato: escludeva ogni candidata workflow-scoped anche con `workflows: write`
 * concesso (2026-08-06) e verificato in run reali (`APP_TOKEN_WORKFLOWS: true`), mentre
 * `issue-fix.yml` aveva già smesso di bloccare a priori (#5288). Misurato: 13 run
 * consecutivi con `1 skip WF-scope` e **pool 0** per l'intera giornata — l'unica
 * candidata che superava tutti gli altri filtri veniva scartata proprio qui.
 * Il guard NON è stato rimosso: senza la capacità concessa esclude esattamente come
 * prima, e a valle resta comunque il pre-flight di `issue-fix` che rifiuta da solo.
 *
 * Il ramo secrets-scope resta INCONDIZIONATO per scelta (#5057): quelle credenziali
 * non sono mai disponibili al fixer, nessun permesso GitHub le concede.
 *
 * Prima di #5838 il secrets-scope qui era puro sulle label gia' in mano, quindi
 * gratis — ma per questo non vedeva la forma Remote Config, che vive nel TESTO. Fare
 * una seconda fetch avrebbe raddoppiato il costo per candidata dentro un `runBudget`
 * che conta i millisecondi: `isWorkflowScoped` gia' scarica `title,body,labels`, cioe'
 * esattamente cio' che serve anche a `matchSecretsScopedShape`. Un solo giro, e la
 * copertura sale invece di scendere.
 *
 * Senza questo, una follow-up «scrivi X su Remote Config» parcheggiata dal pre-flight
 * verrebbe ri-accodata dal parked-retry a ogni tick e ri-parcheggiata subito dopo: un
 * ciclo un-park → park che non finisce mai e che sposta il rumore invece di toglierlo.
 *
 * Fail-closed su errore (`true` = resta parked), come `isWorkflowScoped`: un re-fail
 * garantito costa piu' di un retry mancato.
 */
export function isCapabilityScoped(iss, {
  // Seam di test (#5544): entrambe le direzioni del guard vanno provate senza rete.
  // Default = comportamento di produzione, invariato.
  fetchIssue = (num) => gh(['issue', 'view', String(num), '--repo', REPO, '--json', 'title,body,labels']),
  canPushWorkflows: canPushWorkflowsOpt = canPushWorkflows(),
} = {}) {
  // Il ramo secrets e' CADUTO INTERO, per label e per forma: decisione del
  // proprietario del 2026-08-24 (registro in DECISIONS.md). Le credenziali sono
  // caricate nel run del fixer, quindi una issue secrets-scoped e' lavoro
  // normale e non una capacita' mancante.
  //
  // Toglierne solo meta' — la label si', la forma no — sarebbe stato peggio che
  // non toccarlo: il guard avrebbe continuato a escludere le stesse issue
  // passando da `matchSecretsScopedShape`, e il commento qui sopra avrebbe
  // dichiarato una fix che non c'era. Era la ragione per cui le due sole
  // candidate che superavano il cooldown venivano scartate entrambe
  // («secrets-scope sempre escluso» nei log del 2026-08-24).
  //
  // Cio' che ora tiene fuori una issue e' SOLO l'impossibilita' vera di pushare
  // `.github/workflows/**`, letta e non dedotta (vedi `canPushWorkflows`).
  try {
    const d = fetchIssue(iss.number);
    // WF-scope esclude SOLO se il push di quei file è davvero impossibile (#5544).
    return Boolean(!canPushWorkflowsOpt && isWorkflowScoped(iss.number, d));
  } catch { return true; }
}

/**
 * Una issue può entrare in un gruppo solo se passerebbe anche i pre-flight
 * deterministici già eseguiti dal DRAIN. Non sostituisce quei pre-flight (che
 * restano il giudice della promozione singola): serve a non togliere dalla
 * coda un membro che il fixer non potrebbe lavorare insieme agli altri.
 * Pura → testabile.
 */
export function isIssueGroupable(issue, {
  repository = REPO,
  canPushWorkflows: workflowCapability = canPushWorkflows(),
} = {}) {
  const title = String(issue?.title || '');
  const body = String(issue?.body || '');
  if (hasActiveAgentClaim(issue)) return false;
  if (!issueGroupingKey(issue, { repository })) return false;
  if (isFixerExempt(names(issue))) return false;
  if (has(issue, LBL_FIX) || has(issue, LBL_PARKED)
      || has(issue, 'needs-human') || has(issue, LBL_AUTOMATION_DEFERRED)) return false;
  if (isDecomposedParent(issue) || has(issue, LBL_DECOMP_QUEUED) || has(issue, LBL_DECOMP)) return false;
  if (detectCompressContractDocsRatchet(title) || detectMalformedBody(title, body)) return false;
  if (detectEpicTracker(title, body) || detectBacklogTracker(title, body)) return false;
  if (detectBranchStartupFailure(body)) return false;
  if (detectDataPending(title, body)) return false;
  if (AGGREGATE_ITEMS_RE.test(title)) {
    const count = Number(AGGREGATE_ITEMS_RE.exec(title)?.[1] || 0);
    if (count >= 2) return false;
  }
  if (detectWideScopeAggregate(title, body)) return false;
  if (!workflowCapability && detectWorkflowScoped(`${title}\n${body}`, {
    title,
    labels: issue?.labels,
  })) return false;
  return true;
}

/** `gh issue edit --add-label` FALLISCE se la label non esiste nel repo, e
 * `edit()` inghiotte l'errore in un `::warning::` — cioè una label nuova non
 * verrebbe mai applicata e nessuno se ne accorgerebbe. Le label introdotte da
 * questo file (`sibling-debt`, `fu-data-pending`) non sono create da nessun
 * altro workflow e vivono su DUE repo (`mode: identical`), quindi crearle a
 * mano da un lato solo sarebbe drift garantito. `gh label create` fallisce
 * anche quando la label esiste già: in quel caso il fallback `label edit`
 * riallinea sempre colore e description. Una description oltre il limite API
 * è invece un errore di contratto: non viene troncata in silenzio e non rende
 * la label «assicurata». */
export function ensureLabel(name, color, description, { run = gh, dry = DRY } = {}) {
  if (typeof description !== 'string' || description.length > MAX_LABEL_DESCRIPTION_LENGTH) {
    console.log(`::warning::label "${name}" non valida: description oltre ${MAX_LABEL_DESCRIPTION_LENGTH} caratteri`);
    return 'failed';
  }
  if (dry) return 'dry';
  const args = ['label', 'create', name, '--repo', REPO, '--color', color, '--description', description];
  try {
    run(args, { json: false });
    return 'created';
  } catch {
    try {
      run(['label', 'edit', name, '--repo', REPO, '--color', color, '--description', description],
        { json: false });
      return 'updated';
    } catch (error) {
      console.log(`::warning::label "${name}" non creata/aggiornata: ${String(error).slice(0, 160)}`);
      return 'failed';
    }
  }
}

let automationDeferredLabelReady = false;

/** Assicura il pin tecnico prima di usarlo: `gh issue edit` non crea label nuove. */
export function ensureAutomationDeferredLabel() {
  if (automationDeferredLabelReady) return true;
  const status = ensureLabel(
    LBL_AUTOMATION_DEFERRED,
    'fbca04',
    AUTOMATION_DEFERRED_DESCRIPTION,
  );
  if (status === 'failed') return false;
  automationDeferredLabelReady = true;
  return true;
}

/**
 * Parcheggia lavoro tecnico senza trasformarlo in una domanda al proprietario.
 * Il chiamante decide le altre label (`fu-parked`, `fu-attempt:*`, ...); qui
 * viene assicurata soltanto la porta di rientro dello sweep autonomo.
 */
export function deferAutomationIssue(number, { add = [], remove = [] } = {}) {
  if (DRY) {
    console.log(`[dry] defer #${number} +[${[LBL_AUTOMATION_DEFERRED, ...add]}] -[${remove}]`);
    return true;
  }
  if (!ensureAutomationDeferredLabel()) {
    console.log(`::warning::defer #${number} saltato: label ${LBL_AUTOMATION_DEFERRED} non disponibile.`);
    return false;
  }
  return editChecked(number, { add: [LBL_AUTOMATION_DEFERRED, ...add], remove });
}

/**
 * Apply the decompose reservation circuit breaker at the promotion boundary.
 * A readable, exhausted reservation episode is parked with one reset marker;
 * an unreadable comment stream proceeds without inventing a count, while a
 * failed park never promotes the issue in the same tick.
 */
function decomposeStallBlocks(issue) {
  const decision = gateDecomposeReservation(issue, {
    readComments: issueCommentsRest,
    defer: (number, note) => {
      const parked = deferAutomationIssue(number, {
        add: [LBL_PARKED],
        remove: [LBL_DECOMP_QUEUED],
      });
      if (!parked) return false;
      return commentIssue(number, note);
    },
  });
  if (!decision.proceed && !decision.deferred) {
    console.log(`::warning::decompose-stall: #${issue.number} trattenuta, ma il park non è stato confermato; nessuna promozione.`);
  }
  return !decision.proceed;
}

/** Snapshot live usata esclusivamente dalla riconciliazione dei direct route. */
function liveIssueForDirectRoute(num) {
  try {
    const issue = gh(['issue', 'view', String(num), '--repo', REPO, '--json', 'title,labels,updatedAt']);
    return issue && typeof issue.title === 'string' && Array.isArray(issue.labels)
      && typeof issue.updatedAt === 'string'
      ? issue
      : null;
  } catch {
    return null;
  }
}

/** Rilettura claim fail-closed prima della mutazione del direct route. */
function liveClaimAllowsMutation(num) {
  if (DRY) return true;
  try {
    const issue = gh(['issue', 'view', String(num), '--repo', REPO, '--json', 'labels']);
    if (!issue || !Array.isArray(issue.labels)) return false;
    return !hasActiveAgentClaim(issue);
  } catch {
    return false;
  }
}

function commentIssue(num, body) {
  if (DRY) {
    console.log(`[dry] comment #${num}: ${String(body).slice(0, 100)}`);
    return true;
  }
  try {
    gh(['issue', 'comment', String(num), '--repo', REPO, '--body', body], { json: false });
    return true;
  } catch (error) {
    console.log(`::warning::comment #${num} fallito: ${String(error).slice(0, 120)}`);
    return false;
  }
}

function edit(num, { add = [], remove = [] }) {
  const args = ['issue', 'edit', String(num), '--repo', REPO];
  for (const l of add) args.push('--add-label', l);
  for (const l of remove) args.push('--remove-label', l);
  if (DRY) { console.log(`[dry] edit #${num} +[${add}] -[${remove}]`); return; }
  try { gh(args, { json: false }); }
  catch (e) { console.log(`::warning::edit #${num} fallito: ${String(e).slice(0, 120)}`); }
}

/** Variante strict per la transizione di un gruppo: se una label non si può
 * applicare, il leader non viene promosso e nessun membro viene perso dalla
 * coda. `edit()` resta best-effort per i pass storici già esistenti. */
function editChecked(num, { add = [], remove = [] }) {
  const args = ['issue', 'edit', String(num), '--repo', REPO];
  for (const l of add) args.push('--add-label', l);
  for (const l of remove) args.push('--remove-label', l);
  if (DRY) { console.log(`[dry] edit #${num} +[${add}] -[${remove}]`); return true; }
  try {
    gh(args, { json: false });
    return true;
  } catch (e) {
    console.log(`::warning::edit checked #${num} fallito: ${String(e).slice(0, 160)}`);
    return false;
  }
}

function readDailyIssueSnapshot(number) {
  try {
    const issue = gh([
      'issue', 'view', String(number), '--repo', REPO,
      '--json', 'title,body,labels,state',
    ]);
    if (!issue || typeof issue.title !== 'string' || typeof issue.body !== 'string'
      || !Array.isArray(issue.labels)) return null;
    return issue;
  } catch {
    return null;
  }
}

function sameDailyTransition(left, right) {
  return left?.handled === true
    && right?.handled === true
    && left.action === right.action
    && left.itemId === right.itemId
    && left.state === right.state;
}

/**
 * Write a daily bucket body only after a fresh reread still yields the same
 * item transition. A concurrent mint/reconciler edit causes a bounded retry;
 * after the bound the drainer leaves labels and body untouched.
 */
function updateDailyIssueBody(issue, outcome, outcomeCommentBody, options = {}) {
  const maxAttempts = Number.isSafeInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts
    : 3;
  let candidate = { ...issue, body: String(issue?.body || '') };
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const proposal = dailyBucketOutcomeTransition(
      candidate,
      outcome,
      outcomeCommentBody,
      options,
    );
    if (!proposal.handled) return { ok: false, reason: 'daily-transition-not-applicable', transition: proposal };
    if (typeof proposal.body !== 'string' || proposal.changed !== true) {
      return { ok: true, wrote: false, issue: candidate, transition: proposal };
    }

    const live = readDailyIssueSnapshot(candidate.number || issue.number);
    if (!live) return { ok: false, reason: 'daily-body-reread-unavailable', transition: proposal };
    const liveProposal = dailyBucketOutcomeTransition(
      live,
      outcome,
      outcomeCommentBody,
      options,
    );
    if (!sameDailyTransition(proposal, liveProposal) || live.body !== candidate.body) {
      candidate = { ...live, number: candidate.number || issue.number };
      continue;
    }

    if (DRY) return { ok: true, wrote: true, issue: live, transition: liveProposal };

    const dir = mkdtempSync(join(tmpdir(), 'followup-daily-body-'));
    const bodyFile = join(dir, 'body.md');
    try {
      writeFileSync(bodyFile, liveProposal.body, 'utf8');
      gh([
        'issue', 'edit', String(candidate.number || issue.number), '--repo', REPO,
        '--body-file', bodyFile,
      ], { json: false });
      return { ok: true, wrote: true, issue: live, transition: liveProposal };
    } catch (error) {
      return {
        ok: false,
        reason: `daily-body-write-failed: ${String(error).slice(0, 160)}`,
        transition: liveProposal,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { ok: false, reason: 'daily-body-changed-during-transition', transition: null };
}

function dailyTransitionLabelArgs(issue, action) {
  const attemptLabels = names(issue).filter((name) => /^fu-(?:attempt|reparked):\d+$/.test(name));
  const commonRemove = [
    LBL_PARKED,
    LBL_MAYBE_RESOLVED,
    LBL_AUTOMATION_DEFERRED,
    LBL_FIX,
    ...attemptLabels,
  ];
  if (action === 'requeue' || action === 'retry') {
    return { add: [LBL_QUEUED], remove: commonRemove };
  }
  if (action === 'settled') {
    return { add: [], remove: [LBL_QUEUED, ...commonRemove] };
  }
  return null;
}

function applyDailyTransitionLabels(issue, action) {
  if (action === 'blocked') {
    return deferAutomationIssue(issue.number, {
      remove: [
        LBL_PARKED,
        LBL_MAYBE_RESOLVED,
        LBL_QUEUED,
        LBL_FIX,
        ...names(issue).filter((name) => /^fu-(?:attempt|reparked):\d+$/.test(name)),
      ],
    });
  }
  const args = dailyTransitionLabelArgs(issue, action);
  return args ? editChecked(issue.number, args) : false;
}

function groupDigestFromLabel(label) {
  const rest = String(label || '').slice(ISSUE_GROUP_LABEL_PREFIX.length);
  return /^([0-9a-f]{12})-\d+$/.exec(rest)?.[1] || null;
}

/** Parse the digest and leader encoded in a B19 instance label. */
export function groupLabelInfo(label) {
  const rest = String(label || '').slice(ISSUE_GROUP_LABEL_PREFIX.length);
  const match = /^([0-9a-f]{12})-([1-9]\d*)$/.exec(rest);
  if (!match) return null;
  return { digest: match[1], leaderNumber: Number(match[2]) };
}

/**
 * Active B19 groups are owned by either the leader's live label or an open PR
 * whose head is proven to belong to this repository.  The latter closes the
 * race where PR creation removes the leader label before the next drainer tick.
 * Foreign forks and PRs with an unreadable head are deliberately ignored here;
 * the caller must already have a complete, shape-validated PR snapshot before
 * using it as evidence.
 */
export function activeGroupDigests(issues, openPrs = [], { repository = REPO } = {}) {
  const digests = new Set();
  const ownedBranches = new Set(
    (Array.isArray(openPrs) ? openPrs : [])
      .filter((pr) => isRepositoryOwnedPrHead(pr, repository) === true)
      .map(openPrHeadIdentity)
      .filter(Boolean)
      .map((identity) => identity.ref),
  );
  for (const issue of issues || []) {
    for (const label of names(issue).filter((n) => ISSUE_GROUP_LABEL_RE.test(n))) {
      const info = groupLabelInfo(label);
      if (!info) continue;
      const leaderLabelActive = has(issue, LBL_FIX);
      const leaderPrActive = ownedBranches.has(`fix/issue-${info.leaderNumber}`);
      if (leaderLabelActive || leaderPrActive) digests.add(info.digest);
    }
  }
  return digests;
}

/** Applica il marker di istanza a tutti i membri prima di armare il leader. */
function prepareIssueGroup(group) {
  const leader = group?.issues?.[0]?.number;
  const label = issueGroupLabel(group?.key, leader);
  if (!label || !Array.isArray(group?.issues) || group.issues.length < 2) return null;
  if (group.issues.some(hasActiveAgentClaim)) return null;
  if (ensureLabel(label, '5319e7', `Gruppo issue B19: chiave condivisa, massimo ${ISSUE_GROUP_MAX_SIZE} issue nella PR`) === 'failed') return null;
  for (const issue of group.issues) {
    if (hasActiveAgentClaim(issue)) return null;
    const stale = names(issue)
      .filter((name) => name.startsWith(ISSUE_GROUP_LABEL_PREFIX) && name !== label);
    if (!editChecked(issue.number, { add: [label], remove: stale })) return null;
  }
  return label;
}

/** Instrada una issue allo stadio di decomposizione: commento esplicativo +
 * `agent:decompose-queued`. Il commento NON porta un marker FIX_OUTCOME di
 * proposito: la issue esce dalla coda fix (label diversa), quindi i pass di
 * rescue non la guardano più, e un verdetto "fermo" qui sarebbe falso — la
 * lavorazione continua, in un'altra forma. */
function routeToDecompose(num, { remove = [], note }) {
  if (DRY) { console.log(`[dry] decompose-route #${num}`); return; }
  if (note) {
    try { gh(['issue', 'comment', String(num), '--repo', REPO, '--body', note], { json: false }); }
    catch (e) { console.log(`::warning::comment #${num} fallito: ${String(e).slice(0, 120)}`); }
  }
  edit(num, { add: [LBL_DECOMP_QUEUED], remove });
}

/** Esiste una PR fix APERTA per questa issue? (head fix/issue-N).
 * Solo `--state open`: una PR MERGED/CLOSED con la issue ancora aperta NON è
 * "in lavorazione" — è il caso aggregate "PR parziale mergiata senza Closes"
 * (#1049/#1707/#1824: agent:fix zombie per giorni perché `--state all`
 * contava la PR mergiata come in-flight per sempre → mai rescue né park).
 * Issue aperta + PR chiusa + vecchia = orfana: re-queue; il pre-flight
 * already-resolved di issue-fix protegge dal re-run inutile se è done. */
function hasFixPR(num, { failClosed = false } = {}) {
  for (const branch of [`fix/issue-${num}`]) {
    try {
      const prs = gh(['pr', 'list', '--repo', REPO, '--head', branch, '--state', 'open', '--json', 'number', '--limit', '1']);
      if (!Array.isArray(prs)) return failClosed;
      if (prs.length) return true;
    } catch {
      if (failClosed) return true;
      /* Il rescue storico resta best-effort; il direct-route gate no. */
    }
  }
  return false;
}

/** La issue ha MAI prodotto una fix PR (open|merged|closed)? Distingue un
 * follow-up che il fixer ha almeno parzialmente lavorato (PR creata) da uno che
 * non ha MAI prodotto nulla in N attempt = pattern pure-run-death (error_max_turns
 * ripetuto / too-large). Questi ultimi non vanno ri-tentati all'infinito: ~9 run
 * opus bruciati (3 attempt × 3 generation parked-retry) senza UNA PR (#1801/
 * #1734/#1822 osservati 2026-06-15). fail-safe: errore gh → true (non escalare
 * per un glitch). */
function hasFixPREver(num) {
  try {
    const prs = gh(['pr', 'list', '--repo', REPO, '--head', `fix/issue-${num}`, '--state', 'all', '--json', 'number', '--limit', '1']);
    return Array.isArray(prs) && prs.length > 0;
  } catch { return true; }
}

/** Distingue il 404 «branch fix/issue-N assente» da un errore API generico.
 * Il primo è uno stato normale del ciclo e significa «nessun checkpoint»; il
 * secondo deve restare fail-closed, perché non abbiamo potuto verificare il
 * branch. Pura → testabile senza chiamare GitHub.
 */
export function isGithubNotFoundError(error) {
  if (Number(error?.status) === 404) return true;
  const details = [error?.stderr, error?.stdout, error?.message]
    .map((value) => String(value || ''))
    .join('\n');
  return /\bHTTP\s+404\b/i.test(details)
    || /["']?status["']?\s*[:=]\s*["']?404["']?(?:\D|$)/i.test(details);
}

/**
 * Un checkpoint WIP remoto è lavoro recuperabile finché il branch canonico
 * contiene commit che non sono in `main`. La query live evita di fidarsi di un
 * vecchio commento `RECOVERABLE_BRANCH` dopo un merge o una cancellazione del
 * branch. Fail-safe: errore GitHub → nessun override del rescue bounded.
 *
 * @param {number} num
 * @returns {{state: 'live', branch: string, aheadBy: number}|{state: 'unknown', branch: string}|null}
 */
function recoverableFixBranch(num) {
  const branch = `fix/issue-${num}`;
  try {
    const comparison = gh([
      'api', `repos/${REPO}/compare/main...${encodeURIComponent(branch)}`,
      '--jq', '{ahead_by: .ahead_by}',
    ]);
    if (comparison?.ahead_by === undefined || comparison?.ahead_by === null) {
      return { state: 'unknown', branch };
    }
    const aheadBy = Number(comparison?.ahead_by);
    if (!Number.isSafeInteger(aheadBy)) return { state: 'unknown', branch };
    return aheadBy > 0 ? { state: 'live', branch, aheadBy } : null;
  } catch (error) {
    if (isGithubNotFoundError(error)) return null;
    return { state: 'unknown', branch };
  }
}

/**
 * Decide how to handle a stale fixer run that left a non-empty WIP branch.
 * The branch is explicitly resumable, so `max-turns` must not route an
 * already-partial fix straight to a terminal park (especially for a
 * `from-decompose` issue). A `pr-created` marker is resumable too when its PR
 * was closed without a merge. The retry still consumes the normal bounded
 * attempt; an active quota backoff keeps the issue as beacon without mutating
 * it.
 * Pura → testabile.
 *
 * @param {{outcome?: string|null, hasBranchWork?: boolean, hasMergedFix?: boolean,
 *          attempt?: number, maxAttempts?: number, quotaBackoffActive?: boolean}} args
 * @returns {{action: 'none'|'hold-quota'|'requeue'|'park-attempts', nextAttempt: number, reason: string}}
 */
export function recoverableFixDecision({
  outcome = null,
  hasBranchWork = false,
  hasMergedFix = false,
  attempt = 0,
  maxAttempts = MAX_ATTEMPTS,
  quotaBackoffActive = false,
} = {}) {
  const none = { action: 'none', nextAttempt: attempt, reason: 'nessun checkpoint WIP live' };
  const isClosedUnmergedPr = outcome === 'pr-created' && !hasMergedFix;
  if (!hasBranchWork || !(outcome === null || outcome === 'max-turns' || isClosedUnmergedPr)) return none;
  if (quotaBackoffActive) {
    return { action: 'hold-quota', nextAttempt: attempt, reason: 'checkpoint WIP presente, ma la finestra quota è ancora aperta' };
  }
  const nextAttempt = attempt + 1;
  const reason = `checkpoint WIP recuperabile (${outcome || 'nessun verdetto'}), ${nextAttempt}/${maxAttempts}`;
  return nextAttempt >= maxAttempts
    ? { action: 'park-attempts', nextAttempt, reason }
    : { action: 'requeue', nextAttempt, reason };
}

/** Ultimo verdetto FIX_OUTCOME della issue CON il suo timestamp
 * (`{outcome, at}`). Stessa sorgente di `latestFixOutcome`, forma che serve a
 * `isDeliveredThisRun` per scopare il marker alla run corrente. */
function latestFixOutcomeEntry(num) {
  return latestFixRunOutcomeEntryFromComments(issueComments(num) || []);
}

/** Una PR può sbloccare il re-queue solo se il merge è successivo all'ultimo
 * verdetto FIX_OUTCOME. Un merge precedente non prova che abbia consegnato il
 * lavoro dell'ultimo tentativo: potrebbe essere una PR stantia riusata dopo un
 * fallimento, e considerarla nuova renderebbe gratuito un retry fallito. */
export function mergeAfterFixOutcomeAt(mergedAt, outcomeAt) {
  if (!Number.isFinite(mergedAt) || !Number.isFinite(outcomeAt)) return null;
  return mergedAt > outcomeAt ? mergedAt : null;
}

/** ULTIMA promozione (`agent:fix` aggiunta) di questa issue con la sua
 * attribuzione (`{at, byDrainer}`), `{at: null}` su errore gh / evento assente.
 * `at` null è fail-CLOSED per il ramo DELIVERED: senza sapere quando è iniziata
 * la run corrente non si può dichiarare che il marker appartiene a lei, e
 * regalare il re-queue su un glitch API toglierebbe l'unico bound di
 * terminazione. `byDrainer` è solo osservabilità (vedi `lastFixPromotion`).
 * `--paginate` perché la timeline eventi di una issue lavorata dal ciclo supera
 * facilmente le 30 voci di default e la promozione più recente è in fondo. */
function fixPromotion(num) {
  try {
    const events = gh(['api', `repos/${REPO}/issues/${num}/events?per_page=100`, '--paginate']);
    return lastFixPromotion(Array.isArray(events) ? events : []);
  } catch {
    return { at: null, byDrainer: false };
  }
}

/** Pull request numbers cross-referenced from an issue timeline. When a
 * repository is supplied, cross-references from another repository are
 * ignored because pull request numbers are repository-local. Pure so the
 * linked-PR selection can be tested without spending a GitHub API call. */
export function linkedPullRequestNumbers(raw, repository = '') {
  if (!Array.isArray(raw)) return [];
  const expectedRepo = String(repository || '').trim().toLowerCase();
  const numbers = [];
  for (const event of raw.flat(Infinity)) {
    if (event?.event !== 'cross-referenced') continue;
    if (!event?.source?.issue?.pull_request) continue;
    const sourceRepo = String(event.source.issue.repository?.full_name || '').trim().toLowerCase();
    if (expectedRepo && sourceRepo !== expectedRepo) continue;
    const number = Number(event.source.issue.number);
    if (Number.isInteger(number) && number > 0) numbers.push(number);
  }
  return [...new Set(numbers)];
}

/** Select the latest merged PR timestamp. Pure; the API lookup happens in
 * `mergedFixPr`. */
export function selectLatestMergedFixPr(prs) {
  let best = null;
  for (const pr of Array.isArray(prs) ? prs : []) {
    const at = Date.parse(pr?.mergedAt);
    if (Number.isNaN(at)) continue;
    if (best !== null && at <= best.mergedAt) continue;
    best = { mergedAt: at };
  }
  return best;
}

/** Select a merged PR that proves one specific daily item after its outcome. */
export function selectMergedDailyItemPr(prs, itemId, outcomeAt) {
  const wanted = String(itemId || '').toUpperCase();
  const cutoff = Number(outcomeAt);
  if (!FOLLOWUP_ITEM_ID_SINGLE_RE.test(wanted) || !Number.isFinite(cutoff)) return null;
  let best = null;
  for (const pr of Array.isArray(prs) ? prs : []) {
    const number = Number(pr?.number);
    const mergedAt = Date.parse(String(pr?.mergedAt || ''));
    const markers = followupItemMarkers(pr?.body || '');
    if (!Number.isInteger(number) || number <= 0 || !Number.isFinite(mergedAt) || mergedAt <= cutoff
        || markers.length !== 1 || markers[0] !== wanted) continue;
    if (best && mergedAt <= best.mergedAt) continue;
    best = { number, mergedAt, itemId: wanted };
  }
  return best;
}

/** Query merged PRs using the issue timeline plus the legacy fix branch. */
function mergedDailyItemPr(num, itemId, outcomeAt) {
  const prs = [];
  try {
    const raw = gh([
      'api', `repos/${REPO}/issues/${num}/timeline?per_page=100`, '--paginate', '--slurp',
    ]);
    for (const prNumber of linkedPullRequestNumbers(raw, REPO)) {
      try {
        prs.push(gh([
          'pr', 'view', String(prNumber), '--repo', REPO,
          '--json', 'number,mergedAt,body,headRefName,headRepository',
        ]));
      } catch {
        // Una PR cancellata/non leggibile non deve nascondere le altre.
      }
    }
  } catch {
    // Il fallback sul branch storico copre i dati antecedenti al cross-reference.
  }
  try {
    const fallback = gh([
      'pr', 'list', '--repo', REPO, '--head', `fix/issue-${num}`,
      '--state', 'merged', '--json', 'number,mergedAt,body,headRefName,headRepository', '--limit', '20',
    ]);
    if (Array.isArray(fallback)) prs.push(...fallback);
  } catch {
    // Un errore del fallback non trasforma una prova mancante in una consegna.
  }
  return selectMergedDailyItemPr(prs, itemId, outcomeAt);
}

/** Epoch ms del merge più recente di una PR fix collegata all'issue successivo
 * all'ultimo verdetto, o null se nessuna è mai stata MERGIATA (o su errore gh).
 * La timeline segue anche branch rinominati o creati manualmente; la ricerca
 * sul vecchio branch resta come fallback per i dati storici senza evento di
 * cross-reference. `--state merged` e non l'assenza di PR aperte: una PR chiusa
 * SENZA merge non ha fatto atterrare niente, e `hasFixPR` (`--state open`) non
 * le distingue. Fail-safe a null = nessuna gratuità, cioè il ramo bounded
 * pre-esistente. */
function mergedFixPrAt(num) {
  const mergedAt = mergedFixPr(num)?.mergedAt ?? null;
  const outcomeAt = latestFixOutcomeEntry(num)?.at ?? null;
  return mergeAfterFixOutcomeAt(mergedAt, outcomeAt);
}

/** Ultima PR fix MERGIATA di questa issue: `{mergedAt}` oppure null se non ne
 * esiste nessuna / errore gh. La timeline REST segue i cross-reference
 * delle PR e quindi non dipende dal nome del branch; la ricerca su
 * `fix/issue-N` resta come fallback. `mergedFixPrAt` ne è la proiezione, così
 * il ramo DELIVERED ha una sola sorgente per il merge che conta. */
function mergedFixPr(num) {
  const linked = [];
  try {
    const raw = gh([
      'api',
      `repos/${REPO}/issues/${num}/timeline?per_page=100`,
      '--paginate',
      '--slurp',
    ]);
    for (const prNumber of linkedPullRequestNumbers(raw, REPO)) {
      try {
        linked.push(gh([
          'pr',
          'view',
          String(prNumber),
          '--repo',
          REPO,
          '--json',
          'mergedAt',
        ]));
      } catch {
        // A single deleted/inaccessible linked PR must not hide other candidates.
      }
    }
  } catch {
    // Fall back to the historical branch query below.
  }

  let branchFallback = [];
  try {
    branchFallback = gh([
      'pr',
      'list',
      '--repo',
      REPO,
      '--head',
      `fix/issue-${num}`,
      '--state',
      'merged',
      '--json',
      'mergedAt',
      '--limit',
      '20',
    ]);
  } catch {
    // A timeline result is still authoritative when the legacy query fails.
  }
  return selectLatestMergedFixPr([
    ...linked,
    ...(Array.isArray(branchFallback) ? branchFallback : []),
  ]);
}

function minutesSince(iso) {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return Number.POSITIVE_INFINITY;
  return (Date.now() - then) / 60000;
}

/**
 * Vero se un `agent:fix` senza PR va contato come "settling" (promozione
 * fresca, run non ancora registrata in `gh run list`) e deve quindi rinviare
 * il drain di un tick invece di procedere al rescue/orphan. Un commento
 * FIX_OUTCOME bumpa `updatedAt` esattamente come l'edit di promozione, quindi
 * l'età da sola non distingue "appena promosso" da "appena CONCLUSO (fallito)
 * con verdetto già postato" — serve `outcome === null` nel guard, altrimenti
 * un fix appena fallito viene scambiato per settling e il drain dell'intera
 * coda si ferma per un tick a vuoto (bug osservato 2026-07-05: #3578 max-turns
 * commentato a 16:35:59 → il tick di drain successivo lo conta come settling).
 * Pura → testabile.
 * @param {{outcome: string|null, ageMin: number, settleMin: number}} args
 */
export function isSettlingPromotion({ outcome, ageMin, settleMin }) {
  return outcome === null && ageMin < settleMin;
}

// --- CRAWLER RESCUE + PARK (escalation #5514) --------------------------------
// I crawler sono l'UNICA categoria con `route='fix'` (agent:fix diretto, salta la
// coda) e sono per questo l'unica categoria che il rescue orfani sotto esclude
// (`isQueueManaged`). Le due decisioni sono singolarmente ragionevoli e insieme
// lasciavano un buco che non chiudeva nessuno: una run crawler CANCELLATA dalla
// coda concurrency (`issue-fix.yml`: group globale + `cancel-in-progress:false`
// → GitHub tiene UNA sola pending per gruppo e ogni nuova pending sfratta la
// precedente) non veniva né ri-accodata, né parkata, né marcata `needs-human`.
// La issue restava `agent:fix` per sempre: `on: issues:[labeled]` è one-shot,
// l'evento è già stato consumato dalla run sfrattata, e nessun trigger la
// ri-arma. Misurato 2026-08-10: #5392 #5393 #5394 #5395 ferme da due giorni,
// etichettate tutte alle 09:02 del 2026-08-08 (1 run su 5 sopravvissuta), più
// 13 `cancelled` su 100 run `issue-fix`.
//
// Il predecessore di questo blocco (`CRAWLER MAX-TURNS PARK`, #3886) copriva
// SOLO `outcome === 'max-turns'` e faceva `continue` su tutto il resto — quindi
// proprio sul `cancelled`, che non lascia nessun marker.
//
// La risposta giusta al `cancelled` è RI-ARMARE, non parkare: una run cancellata
// in coda non è mai partita, non ha prodotto NESSUN verdetto, quindi non c'è
// niente da cui dedurre che il fix sia impossibile. Parkare qui sarebbe la
// stessa perdita silenziosa in una veste più ordinata. Il ri-arma passa dalla
// coda (`agent:fix-queued`) invece di togliere+rimettere `agent:fix` a mano: è
// il DRAIN sotto a rimettere la label, e lo fa solo a slot libero e una alla
// volta — cioè esattamente la condizione che rende impossibile un secondo
// sfratto. `fu-prio:high` perché un crawler rotto è production-critical (job
// persi in silenzio) e non deve drenare dietro ai follow-up.
//
// BOUND — `CRAWLER_MAX_ATTEMPTS`, default = `MAX_ATTEMPTS` (3). Un ri-arma senza
// contatore è un loop infinito, e i crawler non usavano `fu-attempt`. Tre e non
// altro, per tre ragioni misurabili: (a) è lo stesso guasto delle queue-managed
// (run morta senza verdetto) e lo stesso budget — un crawler non può consumare
// più quota Claude condivisa di qualunque altra categoria; (b) le label
// `fu-attempt:N` esistono nel repo solo per N∈{1,2,3} (vedi ROUTING_LABELS in
// triage-sweep.mjs) e `gh issue edit --add-label` fallisce su una label
// inesistente, quindi un tetto più alto sarebbe rotto in produzione, non solo
// discutibile; (c) col burst disinnescato a monte (triage-sweep: un solo
// `agent:fix` diretto per run, e solo a slot libero) un secondo tentativo è già
// raro — se ne servono tre, a uccidere la run è qualcos'altro rispetto alla coda
// concurrency; il cap tecnico la esclude senza trasformarla in una domanda umana.
// Al tetto: `fu-parked` + `automation-deferred` (i crawler non passano dal parked-retry,
// che filtra su `isQueueManaged` → `fu-parked` da solo sarebbe uno stato
// terminale che non guarda nessuno).
export const CRAWLER_MAX_ATTEMPTS = intFromEnv('FOLLOWUP_CRAWLER_MAX_ATTEMPTS', MAX_ATTEMPTS);

/**
 * Decide cosa fare di una issue crawler (`route='fix'`, non queue-managed) che
 * porta `agent:fix`. Pura (niente gh) → testabile senza mock.
 *
 * Ordine dei rami, e perché:
 *  1. `hasPR` → la run ha prodotto lavoro, non si tocca.
 *  2/3/4. VERDETTI (`max-turns`, ZERO_WORK, NON_RETRYABLE): un marker FIX_OUTCOME
 *     è la prova che la run è TERMINATA (il fixer lo posta in chiusura), quindi
 *     qui la guardia d'età non serve e agire subito preserva il timing del park
 *     `max-turns` che c'era prima di questo blocco.
 *  5. settling: solo con `outcome === null` per costruzione (vedi
 *     `isSettlingPromotion`) — promozione fresca, run non ancora visibile in
 *     `gh run list`: rinvia il drain di un tick, non toccare la issue.
 *  6. troppo giovane: senza verdetto non si distingue una run morta da una che
 *     non si è ancora registrata → aspetta `orphanMinAgeMin`.
 *  7. NESSUN VERDETTO e vecchia = run cancellata-in-coda / crashata / mai
 *     partita → ri-arma con tentativo consumato, park al tetto.
 *
 * @param {{outcome: string|null, ageMin: number, attempt?: number, hasPR?: boolean,
 *          hasBranchWork?: boolean,
 *          quotaBackoffActive?: boolean, settleMin?: number, orphanMinAgeMin?: number,
 *          maxAttempts?: number, decomposeEligible?: boolean}} args
 * @returns {{action: 'skip'|'settling'|'hold-quota'|'requeue'|'requeue-zero-work'|'decompose'|'park-max-turns'|'park-verdict'|'park-attempts', nextAttempt: number, reason: string}}
 */
export function crawlerFixDecision({
  outcome,
  ageMin,
  attempt = 0,
  hasPR = false,
  hasBranchWork = false,
  outcomeAt = null,
  mergedAt = null,
  promotedAt = null,
  quotaBackoffActive = false,
  settleMin = SETTLE_MIN,
  orphanMinAgeMin = ORPHAN_MIN_AGE_MIN,
  maxAttempts = CRAWLER_MAX_ATTEMPTS,
  decomposeEligible = false,
} = {}) {
  const keep = (action, reason) => ({ action, nextAttempt: attempt, reason });
  if (hasPR) return keep('skip', 'ha una PR fix aperta');
  const currentOutcome = outcomeForCurrentPromotion({ outcome, outcomeAt, promotedAt });
  const recoverable = recoverableFixDecision({
    outcome: currentOutcome,
    // Un branch già presente non basta da solo: con outcome null una
    // promozione fresca può stare ancora lavorando sullo stesso checkpoint.
    // Il crawler può cedere il beacon solo dopo la finestra di settling/orfano;
    // `max-turns` è invece un esito terminale già osservabile.
    hasBranchWork: hasBranchWork && (currentOutcome === 'max-turns' || ageMin >= orphanMinAgeMin),
    hasMergedFix: mergedAt !== null,
    attempt,
    maxAttempts,
    quotaBackoffActive,
  });
  if (recoverable.action !== 'none') return recoverable;
  // `max-turns` = troppo grande per una run, non un verdetto fermo. La path
  // queue-managed di questo stesso file lo manda alla DECOMPOSE-ROUTE; qui,
  // per l'unica categoria che `isQueueManaged` esclude, il park era
  // INCONDIZIONATO — l'asimmetria che riempiva `needs-human` di crawler senza
  // altra uscita che lo sweep settimanale (#7280: 7 delle 28 vecchie issue
  // misurate il 2026-09-04 erano `Crawler Failure: Run *` / `[crawler-health]`
  // con verdetto `max-turns` ed eleggibili allo scorporo). Il park resta per
  // le ineleggibili — `from-decompose`/`decomposed:1`, dove il secondo livello
  // di scorporo è escluso su misura (VISION.md D5).
  if (currentOutcome === 'max-turns') {
    return decomposeEligible
      ? keep('decompose', 'error_max_turns: too-large deterministico → scorporo (stessa strada della path queue-managed)')
      : keep('park-max-turns', 'error_max_turns (deterministico: stesso cap, stesso esito), non eleggibile allo scorporo');
  }
  if (currentOutcome && ZERO_WORK.has(currentOutcome)) {
    // La run è morta prima di leggere la issue (429): 0 turni, $0, issue INTATTA
    // → ri-accoda SENZA consumare un tentativo. Finestra ancora aperta → non
    // toccare nulla: la issue resta il beacon del backoff per i tick successivi.
    return quotaBackoffActive
      ? keep('hold-quota', `${currentOutcome}, finestra quota ancora aperta`)
      : keep('requeue-zero-work', `${currentOutcome}, finestra quota chiusa (tentativo NON consumato)`);
  }
  if (currentOutcome && NON_RETRYABLE.has(currentOutcome)) return keep('park-verdict', `verdetto non-ri-tentabile: ${currentOutcome}`);
  // Gemello del ramo DELIVERED del rescue queue-managed: `hasPR` sopra guarda
  // solo le PR APERTE, quindi al merge una run riuscita ricadeva nel ramo
  // finale «nessun verdetto (run cancellata-in-coda / crashata / mai partita)»
  // e consumava un tentativo. Ri-arma senza consumarlo — ma SOLO se marker e
  // merge appartengono alla run corrente (`isDeliveredThisRun`). Qui è
  // critico: i crawler non passano né dal parked-retry né dall'age-out, quindi
  // `park-attempts` sotto è la loro UNICA uscita, e un `pr-created` stantio che
  // rendesse gratuita ogni run morta successiva gliela toglierebbe del tutto.
  if (isDeliveredThisRun({ outcome: currentOutcome, outcomeAt, mergedAt, promotedAt })) {
    return keep('requeue-delivered', `${currentOutcome}, PR fix mergiata in questo ciclo (tentativo NON consumato)`);
  }
  if (isSettlingPromotion({ outcome: currentOutcome, ageMin, settleMin })) return keep('settling', 'promozione fresca, run non ancora visibile');
  if (ageMin < orphanMinAgeMin) return keep('skip', `senza verdetto ma giovane (${Math.round(ageMin)}min < ${orphanMinAgeMin}min)`);
  const nextAttempt = attempt + 1;
  const reason = currentOutcome
    ? `esito transiente ${currentOutcome}, nessuna PR`
    : 'nessun verdetto (run cancellata-in-coda / crashata / mai partita)';
  return nextAttempt >= maxAttempts
    ? { action: 'park-attempts', nextAttempt, reason: `${reason}, tentativo ${nextAttempt}/${maxAttempts}` }
    : { action: 'requeue', nextAttempt, reason: `${reason}, tentativo ${nextAttempt}/${maxAttempts}` };
}

/** Commenti della issue in forma GraphQL (`body`/`createdAt`/`author.login`), o
 * `null` su errore gh. Il null è informativo e va distinto da `[]`: «non ho
 * potuto leggerli» non è «non ce ne sono». I chiamanti che non hanno bisogno
 * della distinzione fanno `|| []`. */
function issueComments(num) {
  try {
    const data = gh(['issue', 'view', String(num), '--repo', REPO, '--json', 'comments']);
    return Array.isArray(data?.comments) ? data.comments : [];
  } catch {
    return null;
  }
}

/**
 * Stati completi delle figlie, richiesti soltanto dopo una ricorrenza del
 * monitor. Un campo mancante, una risposta non riconoscibile o una lettura
 * fallita non autorizzano il PARENT-REARM.
 */
function readParentRearmChildStates(childNumbers) {
  if (!Array.isArray(childNumbers) || childNumbers.length === 0) return null;
  const states = [];
  for (const number of childNumbers) {
    try {
      const issue = gh(['issue', 'view', String(number), '--repo', REPO, '--json', 'state']);
      const state = String(issue?.state || '').toUpperCase();
      if (!['OPEN', 'CLOSED'].includes(state)) return null;
      states.push({ number, state });
    } catch {
      return null;
    }
  }
  return states;
}

function reportParentRearm(results) {
  if (!results.length) return;
  const summary = results.map(({ number, outcome, reason }) => `- #${number}: ${outcome}${reason ? ` (${reason})` : ''}`).join('\n');
  console.log(`parent_rearm=${results.filter((result) => result.outcome === 'rearmed').length}`
    + ` parent_rearm_skipped=${results.filter((result) => result.outcome !== 'rearmed').length}`);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### parent-rearm\n\n${summary}\n\n`,
    );
  } catch (e) {
    console.log(`parent-rearm: step summary non scrivibile (${String(e).slice(0, 120)})`);
  }
}

/** Stato della PR nominata da un `overlap-skip`, o `null` su errore gh
 * (`overlapBlockerActive(null)` è falso: nessun rinvio su un glitch API). */
function readOverlapBlocker(num) {
  try {
    return gh(['pr', 'view', String(num), '--repo', REPO, '--json', 'state,labels']);
  } catch {
    return null;
  }
}

/** Commenti della issue in forma REST, o `null` su errore gh. È l'unica
 * sorgente che porta `user.type` — il flag di bot autoritativo, che non
 * richiede alcuna allowlist da mantenere (vedi `isBotComment`) — e ora serve
 * anche al cursore durevole di `parent-close`. `--paginate --slurp` è
 * obbligatorio: la REST restituisce i commenti in ordine CRESCENTE, quindi
 * senza paginare una issue con >100 commenti darebbe i più VECCHI e l'ultimo
 * evento significativo (o il marker del cursore) risulterebbe più antico del
 * vero. `per_page=100` tiene le pagine (e quindi le chiamate) al minimo. */
function issueCommentsRest(num) {
  try {
    const out = gh(['api', `repos/${REPO}/issues/${num}/comments?per_page=100`, '--paginate', '--slurp']);
    const comments = Array.isArray(out) ? out.flat(Infinity) : null;
    return comments && comments.every((comment) => comment && typeof comment === 'object' && !Array.isArray(comment))
      ? comments
      : null;
  } catch {
    return null;
  }
}

/** Stato durevole della rotazione `parent-close`, o errore di lettura. */
function loadParentCloseCursor() {
  const comments = issueCommentsRest(PARENT_CLOSE_CURSOR_ISSUE);
  if (comments === null) return { ok: false, cursor: null, commentId: null };
  const marker = parentCloseCursorFromComments(comments);
  return {
    ok: true,
    cursor: marker?.cursor ?? null,
    commentId: marker?.commentId ?? null,
  };
}

/**
 * Scrive il cursore senza aggiungere un commento a ogni run. Una prima run
 * crea il marker invisibile; le successive aggiornano lo stesso commento.
 */
function persistParentCloseCursor({ cursor, commentId }) {
  if (cursor === null || cursor === undefined) return;
  const body = parentCloseCursorMarkerBody(cursor);
  if (DRY) {
    console.log(`[dry] parent-close cursor #${PARENT_CLOSE_CURSOR_ISSUE} → ${cursor}`);
    return;
  }
  try {
    if (commentId) {
      gh([
        'api', `repos/${REPO}/issues/comments/${commentId}`,
        '--method', 'PATCH', '--raw-field', `body=${body}`,
      ], { json: false });
    } else {
      gh([
        'issue', 'comment', String(PARENT_CLOSE_CURSOR_ISSUE),
        '--repo', REPO, '--body', body,
      ], { json: false });
    }
  } catch (e) {
    console.log(`::warning::parent-close: cursore ${cursor} non persistito (${String(e).slice(0, 160)})`);
  }
}

/** Ultimo verdetto FIX_OUTCOME sulla issue, o null. Best-effort: null su errore
 * gh/parse → fail-open al rescue normale (mai park per un glitch API). */
function latestFixOutcome(num) {
  return latestFixOutcomeFromComments(issueComments(num) || []);
}

// Bucket giornalieri DISTINTI il cui verdetto NON_RETRYABLE era gia' scritto
// sull'item (vedi `bucketVerdictCoverage`): stampato a fine run come
// `verdict_covered=<n>`. Un Set, non un contatore: lo stesso bucket passa da
// VERDICT-EXIT e da parked-retry nello stesso tick.
const verdictCoveredIssues = new Set();

function noteVerdictCovered(iss, coverage, stage) {
  verdictCoveredIssues.add(iss.number);
  console.log(`${stage}: verdetto coperto da marker item (#${iss.number}, ${coverage.marker.item}) — \`${coverage.outcome}\` già scritto sull'item (${coverage.marker.type}), il bucket non si ferma su questo verdetto.`);
}

/** Opzioni di `bucketVerdictCoverage` per una riga di issue REST (con `body`). */
function bucketCoverageOptions(iss) {
  return {
    isDailyBucket: isDailyBucketTitle(iss?.title || ''),
    hasOpenItem: selectFirstOpenItem(iss?.body || '') !== null,
    isTrusted: isTrustedMarkerAuthor,
  };
}

/** Copertura del verdetto per uno stadio che parcheggia, differisce, flagga o
 * salta. Logga e conta solo quando la regola cambia una decisione, cioe' su un
 * verdetto NON_RETRYABLE coperto. Nessun ramo chiude su un verdetto coperto. */
function stageVerdictCoverage(iss, comments, stage) {
  const coverage = bucketVerdictCoverage(comments, bucketCoverageOptions(iss));
  if (coverage.covered && NON_RETRYABLE.has(coverage.outcome)) noteVerdictCovered(iss, coverage, stage);
  return coverage;
}

/** Rescue: il verdetto NON_RETRYABLE della promozione corrente e' gia' scritto
 * sull'item del bucket? Commenti illeggibili → `false`, cioe' il park di prima
 * (fail-closed). Una sola lettura in piu', e solo sui bucket giornalieri. */
function rescueVerdictCovered(iss, outcome) {
  const options = bucketCoverageOptions(iss);
  if (!options.isDailyBucket || !options.hasOpenItem) return false;
  const comments = issueComments(iss.number);
  if (comments === null) return false;
  const coverage = bucketVerdictCoverage(comments, options);
  if (!coverage.covered || coverage.outcome !== outcome) return false;
  noteVerdictCovered(iss, coverage, 'rescue');
  return true;
}

/** Contatore `verdict_covered` nel log e nello step summary della run. */
function reportVerdictCovered() {
  const verdictCoveredCount = verdictCoveredIssues.size;
  console.log(`verdict_covered=${verdictCoveredCount}`);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### verdetti a grana item\n\n\`verdict_covered=${verdictCoveredCount}\` — bucket giornalieri non fermati da un verdetto già scritto sull'item (\`FU_ITEM_EVIDENCE\` / \`FU_ITEM_BLOCKED\`).\n\n`,
    );
  } catch (e) {
    console.log(`verdict_covered: step summary non scrivibile (${String(e).slice(0, 120)})`);
  }
}

/** Beacon di quota sulla issue (epoch di reset), o null. Best-effort. */
function quotaResetsAt(num) {
  return maxQuotaResetsAt(issueComments(num) || []);
}

export function normalizeOpenPrPage(raw) {
  if (!Array.isArray(raw)) return null;
  const rows = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const number = Number(item.number);
    if (!Number.isInteger(number) || number <= 0 || typeof item.title !== 'string'
      || (item.body !== null && typeof item.body !== 'string')) return null;
    // Label assenti o illeggibili = nessuna: la PR resta un overlap pieno
    // (direzione conservativa, vedi `isStalledPr`).
    const labels = Array.isArray(item.labels)
      ? item.labels.map((label) => label?.name).filter((name) => typeof name === 'string')
      : [];
    rows.push({ number, title: item.title, body: item.body || '', labels });
  }
  return { rows, pageLength: raw.length };
}

function normalizeOpenPrFilesPage(raw) {
  if (!Array.isArray(raw)) return null;
  const rows = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || typeof item.filename !== 'string' || !item.filename) return null;
    rows.push(item.filename);
  }
  return { rows, pageLength: raw.length };
}

/**
 * Carica una mappa completa PR aperte → {title, body, files modificati} per il
 * ciclo drainer corrente. Una lista o un diff incompleto NON equivale a mappa
 * vuota: le azioni che richiedono il controllo overlap si fermano, mentre una
 * mappa vuota completa (nessuna PR aperta) resta un risultato valido.
 */
function loadOpenPrFilesMap() {
  const prScan = scanPaginatedRows(
    (page) => gh(['api', `repos/${REPO}/pulls?state=open&per_page=${ISSUE_LIST_PAGE_SIZE}&page=${page}`]),
    {
      normalize: normalizeOpenPrPage,
      beforePage: (page) => budget.take(`PR aperte pagina ${page}`, ISSUE_LIST_PAGE_COST_MS),
    },
  );
  if (!prScan.complete) return { complete: false, reason: `pr-list:${prScan.reason}`, map: new Map() };

  const map = new Map();
  for (const pr of prScan.rows) {
    const filesScan = scanPaginatedRows(
      (page) => gh(['api', `repos/${REPO}/pulls/${pr.number}/files?per_page=${ISSUE_LIST_PAGE_SIZE}&page=${page}`]),
      {
        normalize: normalizeOpenPrFilesPage,
        beforePage: (page) => budget.take(`PR #${pr.number} file pagina ${page}`, ISSUE_LIST_PAGE_COST_MS),
      },
    );
    if (!filesScan.complete) {
      return { complete: false, reason: `pr-${pr.number}-files:${filesScan.reason}`, map };
    }
    map.set(pr.number, { title: pr.title, body: pr.body, labels: pr.labels, files: new Set(filesScan.rows) });
  }
  return { complete: true, reason: null, map };
}

/** Wrapper: qualunque sia il `return` con cui `runDrain` esce, il riepilogo di
 * ciò che è stato rimandato per budget viene sempre stampato (AGENTS.md
 * "no silent cap"). */
function main() {
  try {
    runDrain();
  } finally {
    budget.report();
    reportVerdictCovered();
  }
}

// Esportata (#5524 item 2) così un test può invocarla direttamente con `gh`
// mockato, invece di spawnare un processo reale: è l'unico modo di osservare
// "cosa stampa --dry-run a slot occupato" senza duplicare la logica in un
// secondo file. `main()` resta la sola CLI entry (guardia più sotto).
export function runDrain() {
  if (!REPO) { console.error('GITHUB_REPOSITORY mancante'); process.exit(1); }
  console.log(`followup-drainer${DRY ? ' [DRY-RUN]' : ''} repo=${REPO}`);
  if (budget.enabled) {
    console.log(`budget di run: ${Math.round(budget.remainingMs() / 1000)}s utilizzabili prima della deadline del job.`);
  }

  // --- PARKED-WIP: salva i checkpoint prima dell'AGE-OUT ---------------------
  // Un fixer può aver pushato `fix/issue-N` e poi essere morto su max-turns o
  // senza marker. Se il rescue ha già parcheggiato la issue, `agent:fix` non è
  // più presente e il vecchio age-out la vedeva come «mai entrata in
  // lavorazione»: la chiudeva prima che il rescue potesse leggere il branch.
  // Il branch live è la prova più forte del contrario. Ri-accodare con
  // `agent:fix-queued` non consuma quota e lascia al DRAIN la promozione
  // serializzata; quindi è sicuro anche durante un backoff quota.
  //
  // Il pass è prima dell'AGE-OUT anche per `--dry-run`: la preview non deve
  // suggerire una chiusura che la modalità reale non può fare.
  const parkedForWip = listIssues(LBL_PARKED);
  const parkedForWipRows = completeRows(parkedForWip, 'parked-wip')
    .filter((iss) => isRecoverableQueueManaged(iss))
    .filter((iss) => !has(iss, LBL_FIX) && !has(iss, LBL_QUEUED))
    .filter((iss) => !isDecomposedParent(iss));
  const parkedWipOrder = rotateForScan(parkedForWipRows, {
    scanMax: PARKED_WIP_MAX_PER_RUN, now: Date.now(), periodMs: SCAN_ROTATION_PERIOD_MS,
  });
  let parkedWipFound = 0;
  let parkedWipRequeued = 0;
  let parkedWipDeferredByCap = 0;
  let parkedWipDeferredByBudget = 0;
  for (let parkedIndex = 0; parkedIndex < parkedWipOrder.length; parkedIndex += 1) {
    const iss = parkedWipOrder[parkedIndex];
    if (parkedIndex >= PARKED_WIP_MAX_PER_RUN) {
      parkedWipDeferredByCap = parkedWipOrder.length - parkedIndex;
      break;
    }
    // Il confronto del branch è una lettura remota per candidata e le letture
    // successive possono essere ancora più costose. Prenotiamo il candidato
    // prima di iniziare: se il budget non basta, non tocchiamo nulla e il
    // prossimo tick riparte dalla stessa finestra ruotata.
    if (!budget.take(`#${iss.number} (parked-wip)`, ITEM_COST_MS)) {
      parkedWipDeferredByBudget = parkedWipOrder.length - parkedIndex;
      if (parkedWipDeferredByBudget > 1) {
        budget.defer(`parked-wip: altre ${parkedWipDeferredByBudget - 1} candidate`);
      }
      break;
    }
    const recoverable = recoverableFixBranch(iss.number);
    if (recoverable?.state === 'unknown') {
      console.log(`::warning::PARKED-WIP #${iss.number}: confronto ${recoverable.branch} con main non verificabile → nessuna mutazione, resta aperta per il prossimo tick.`);
      continue;
    }
    if (!recoverable) continue;
    parkedWipFound++;
    if (hasFixPR(iss.number)) {
      console.log(`PARKED-WIP #${iss.number} ignorato: esiste già una PR fix aperta (branch ${recoverable.branch} ahead=${recoverable.aheadBy}).`);
      continue;
    }
    const outcome = latestFixOutcomeEntry(iss.number).outcome;
    const mergedAt = outcome === 'pr-created' ? mergedFixPrAt(iss.number) : null;
    const decision = recoverableFixDecision({
      outcome,
      hasBranchWork: true,
      hasMergedFix: mergedAt !== null,
      attempt: attemptOf(iss),
      // L'operazione qui è solo queueing: non avvia Claude e non deve essere
      // bloccata dal backoff globale, che verrà rispettato dal DRAIN.
      quotaBackoffActive: false,
    });
    if (decision.action === 'none') {
      console.log(`::warning::PARKED-WIP #${iss.number}: branch ${recoverable.branch} ahead=${recoverable.aheadBy}, ma il marker ${outcome || 'assente'} non è compatibile con il recovery automatico.`);
      continue;
    }
    if (decision.action === 'park-attempts') {
      console.log(`PARKED-WIP #${iss.number} resta parked: ${decision.reason}, branch ${recoverable.branch} ahead=${recoverable.aheadBy}.`);
      continue;
    }
    const previousAttempt = attemptOf(iss);
    const previousAttemptLabel = previousAttempt ? `fu-attempt:${previousAttempt}` : null;
    const add = [LBL_QUEUED, `fu-attempt:${decision.nextAttempt}`];
    const remove = [LBL_PARKED, 'needs-human', LBL_AUTOMATION_DEFERRED, previousAttemptLabel].filter(Boolean);
    if (DRY) {
      console.log(`[dry] RE-QUEUE PARKED-WIP #${iss.number} (${decision.reason}, branch ${recoverable.branch} ahead=${recoverable.aheadBy}) → agent:fix-queued`);
      parkedWipRequeued++;
      continue;
    }
    if (edit(iss.number, { add, remove })) {
      console.log(`RE-QUEUE PARKED-WIP #${iss.number} (${decision.reason}, branch ${recoverable.branch} ahead=${recoverable.aheadBy}) → agent:fix-queued`);
      parkedWipRequeued++;
    }
  }
  if (parkedWipFound || parkedWipDeferredByCap || parkedWipDeferredByBudget) {
    const capNote = parkedWipDeferredByCap
      ? `${parkedWipDeferredByCap} rinviate per cap ${PARKED_WIP_MAX_PER_RUN}/run`
      : '';
    const budgetNote = parkedWipDeferredByBudget
      ? `${parkedWipDeferredByBudget} rinviate per budget`
      : '';
    const deferredNote = [capNote, budgetNote].filter(Boolean).join('; ');
    console.log(`parked-wip: ${parkedWipFound} checkpoint live individuati, ${parkedWipRequeued} ri-accodati prima dell'age-out${deferredNote ? `; ${deferredNote} al prossimo tick (no silent cap)` : ''}.`);
  }

  // --- AGE-OUT CLOSE: drena il ratchet delle issue queue-managed mai chiuse ---
  // Ortogonale allo slot issue-fix (chiudere non tocca il fixer) → gira sempre.
  if (AGEOUT_DAYS > 0) {
    const now = Date.now();
    // Chi supera TUTTO tranne l'inattività: è su questo insieme, e solo su
    // questo, che ha senso spendere una lettura commenti.
    const aged = completeRows(listAllOpenIssues(), 'age-out').filter((iss) => isAgeOutCandidate(iss, { now, ageOutDays: AGEOUT_DAYS }));
    // Passo 1 — quiete già su `updatedAt`: eleggibili GRATIS. L'invariante
    // `significativo ≤ updatedAt` rende il salto sicuro (vedi `isAgeOutEligible`).
    const eligible = [];
    const toRescan = [];
    for (const iss of aged) {
      if (isAgeOutEligible(iss, { now, ageOutDays: AGEOUT_DAYS, inactiveDays: AGEOUT_INACTIVE_DAYS })) {
        eligible.push({ iss, at: Date.parse(iss.updatedAt) });
      } else {
        toRescan.push(iss);
      }
    }
    // Passo 2 — le altre sembrano vive solo perché un bot le ri-commenta:
    // rivaluta sull'ultimo evento significativo. Bounded come il PARKED-RETRY
    // (cap/run + budget), e ordinato per età così il cap non esclude sempre le
    // stesse: le più vecchie sono anche le più probabilmente quiete davvero.
    toRescan.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    // Stessa finestra rotante del PARKED-RETRY. Oggi le candidate (19 sul sito)
    // stanno sotto il cap (25) e `rotateForScan` è un no-op, ma è esattamente
    // così che è nato il difetto di là: un cap tarato su un pool di 19 che nel
    // frattempo è diventato 44, senza che nessuno cambiasse una riga.
    const rescanOrder = rotateForScan(toRescan, {
      scanMax: AGEOUT_COMMENT_SCAN_MAX, now, periodMs: SCAN_ROTATION_PERIOD_MS,
    });
    let ageoutScans = 0;
    let ageoutScanCapped = 0;
    let ageoutUnreadable = 0;
    for (const iss of rescanOrder) {
      if (ageoutScans >= AGEOUT_COMMENT_SCAN_MAX) { ageoutScanCapped++; continue; }
      if (!budget.take(`#${iss.number} (age-out-scan)`, COMMENT_SCAN_COST_MS)) break;
      ageoutScans++;
      const comments = issueCommentsRest(iss.number);
      if (comments === null) { ageoutUnreadable++; continue; } // glitch gh → si rivaluta al prossimo tick
      const at = lastSignificantActivityAt(iss, comments);
      if (at === null) continue;
      if (isAgeOutEligible(iss, {
        now, ageOutDays: AGEOUT_DAYS, inactiveDays: AGEOUT_INACTIVE_DAYS, significantAt: at,
      })) eligible.push({ iss, at });
    }
    if (ageoutScans) {
      // Senza questa riga l'effetto della fix è invisibile nei log, ed è
      // esattamente com'è restata nascosta per mesi la metà non riparata.
      console.log(`age-out: ${ageoutScans}/${toRescan.length} candidate non quiete su \`updatedAt\` rivalutate sull'ultimo evento significativo → ${eligible.length} eleggibili in totale.`);
    }
    if (ageoutScanCapped) {
      console.log(`age-out: cap di scansione commenti ${AGEOUT_COMMENT_SCAN_MAX}/run raggiunto, ${ageoutScanCapped} candidate non valutate in questo tick (no silent cap).`);
    }
    if (ageoutUnreadable) {
      console.log(`age-out: ${ageoutUnreadable} candidate con commenti illeggibili (glitch gh) → nessuna decisione presa, rivalutate al prossimo tick.`);
    }
    const candidates = eligible
      .sort((a, b) => a.at - b.at) // più stantii (per evento significativo) prima
      .map((e) => e.iss)
      .filter((iss) => !hasFixPR(iss.number)); // mai chiudere una issue con PR aperta
    const toClose = candidates.slice(0, AGEOUT_MAX_PER_RUN);
    if (candidates.length > toClose.length) {
      console.log(`age-out: ${candidates.length} eleggibili, cap ${AGEOUT_MAX_PER_RUN}/run → ${candidates.length - toClose.length} rinviate al prossimo tick (no silent cap).`);
    }
    for (const iss of toClose) {
      // Difesa anche dopo il pass PARKED-WIP: un edit può fallire, la lista
      // open può essere stata letta prima della mutazione, oppure `--dry-run`
      // non cambia le label. Un branch avanti a main prova che la issue è
      // entrata in lavorazione: non chiuderla mai per age-out.
      const liveWip = recoverableFixBranch(iss.number);
      if (liveWip?.state === 'unknown') {
        console.log(`::warning::AGE-OUT skip #${iss.number}: confronto ${liveWip.branch} con main non verificabile → resta aperta, nessuna chiusura al buio.`);
        continue;
      }
      if (liveWip?.state === 'live') {
        console.log(`AGE-OUT skip #${iss.number}: checkpoint WIP live (${liveWip.branch} ahead=${liveWip.aheadBy}) → resta aperta/da recuperare.`);
        continue;
      }
      // Coppia non atomica (comment → close): senza budget il job può morire fra
      // le due e lasciare la issue commentata-ma-aperta, che al tick successivo
      // viene ri-commentata. Non si comincia se non c'è il tempo di finire.
      if (!budget.take(`#${iss.number} (age-out)`, ITEM_COST_MS)) break;
      const note = `🗑️ Auto-chiusa dal followup-drainer: nessun evento SIGNIFICATIVO da ≥${AGEOUT_INACTIVE_DAYS}gg (commenti di bot e ping dei monitor esclusi: alzano \`updatedAt\` senza dire niente sullo stato) e issue vecchia ≥${AGEOUT_DAYS}gg, mai entrata in lavorazione → non funnel-blocking. **Riapri** se il problema ricorre (o riloggalo: il lessons-harvester lo ricatturerà se è un pattern reale).`;
      if (DRY) { console.log(`[dry] close #${iss.number} (age-out) — "${iss.title}"`); continue; }
      try {
        gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body', note], { json: false });
        gh(['issue', 'close', String(iss.number), '--repo', REPO, '--reason', 'not planned'], { json: false });
        console.log(`AGE-OUT close #${iss.number} — "${iss.title}"`);
      } catch (e) {
        console.log(`age-out: close #${iss.number} fallita (${e.message}) — continuo col batch.`);
      }
    }
  }

  // --- PARENT-CLOSE: chiudi i padri decomposti a figlie tutte chiuse ----------
  // Ortogonale allo slot (chiudere non tocca il fixer) → gira sempre. Il padre
  // è il tracker della decomposizione: si chiude SOLO quando ogni sub-issue
  // dichiarata dall'ultimo marker DECOMPOSED_INTO è chiusa. Bounded: al più
  // PARENT_CLOSE_MAX_PER_RUN padri esaminati per tick (1 view commenti + K view
  // di stato ciascuno), i restanti al tick successivo (no silent cap).
  if (DECOMPOSE_ENABLED) {
    const parents = completeRows(listIssues(LBL_DECOMPOSED), 'parent-close');
    // PARENT-DEQUEUE: un padre decomposto non è lavoro del fixer (vedi
    // `isDecomposedParent`). I filtri di RESCUE/DRAIN impediscono che ci
    // rientri, ma non tolgono la label a chi ci è già dentro: senza questo
    // passo #7340 & C. resterebbero `agent:fix` per sempre, invisibili a ogni
    // altro strato. È una mutazione read+comment+edit (la lettura dei commenti
    // serve al marker di idempotenza; nel caso `repeat` il commento non parte),
    // quindi ha lo stesso costo degli altri item e deve lasciare la capacità
    // del PARENT-CLOSE.
    const parentDequeueCandidates = parents.filter(
      (x) => !hasActiveAgentClaim(x) && (has(x, LBL_FIX) || has(x, LBL_QUEUED)),
    );
    const dequeueCap = Math.min(PARENT_DEQUEUE_MAX_PER_RUN, parentDequeueCandidates.length);
    if (parentDequeueCandidates.length > dequeueCap) {
      console.log(`parent-dequeue: cap ${PARENT_DEQUEUE_MAX_PER_RUN}/run raggiunto, ${parentDequeueCandidates.length - dequeueCap} rinviati al prossimo tick (no silent cap).`);
    }
    const parentDequeueRepeats = [];
    for (let dequeueIndex = 0; dequeueIndex < dequeueCap; dequeueIndex += 1) {
      const p = parentDequeueCandidates[dequeueIndex];
      const budgetGate = parentDequeueBudgetDecision({
        remainingMs: budget.remainingMs(),
        itemCostMs: ITEM_COST_MS,
        parentCloseMaxPerRun: PARENT_CLOSE_MAX_PER_RUN,
      });
      if (!budgetGate.canStart) {
        const deferred = parentDequeueCandidates.slice(dequeueIndex, dequeueCap);
        for (const deferredParent of deferred) {
          budget.defer(`#${deferredParent.number} (parent-dequeue: riserva parent-close)`);
        }
        console.log(`parent-dequeue: budget insufficiente per ${deferred.length} item, `
          + `riservati ${budgetGate.reserveMs}ms a parent-close → rinvio al prossimo tick.`);
        break;
      }
      if (!budget.take(`#${p.number} (parent-dequeue)`, ITEM_COST_MS)) {
        for (const deferredParent of parentDequeueCandidates.slice(dequeueIndex + 1, dequeueCap)) {
          budget.defer(`#${deferredParent.number} (parent-dequeue: riserva parent-close)`);
        }
        break;
      }
      if (DRY) { console.log(`[dry] parent-dequeue #${p.number}`); continue; }
      const dequeueDecision = applyParentDequeue(p, {
        readComments: issueComments,
        postComment: (num, body) => gh(['issue', 'comment', String(num), '--repo', REPO, '--body', body], { json: false }),
        removeLabels: (num) => editChecked(num, { remove: [LBL_FIX, LBL_QUEUED] }),
        body: `⏭️ **Pre-flight drainer (zero-Claude): padre decomposto fuori dalla coda del fixer.** Lo scope di questa issue vive nelle sub-issue dichiarate da \`DECOMPOSED_INTO\`, che entrano in coda per conto loro; qui non resta lavoro proprio, e un run del fixer non potrebbe che terminare senza PR (o duplicare una figlia). Rimuovo \`agent:fix\`/\`agent:fix-queued\`. La issue **resta aperta**: la chiude il PARENT-CLOSE quando tutte le figlie sono chiuse.`,
      });
      if (dequeueDecision.decision === 'repeat') parentDequeueRepeats.push(p.number);
      console.log(`PARENT-DEQUEUE #${p.number} (decomposed:1, lavoro delegato alle figlie; commento: ${dequeueDecision.decision}, label: ${dequeueDecision.labelsRemoved ? 'rimosse' : 'non rimosse'}) — "${p.title?.slice(0, 50)}"`);
    }
    // Contatore stampato a ogni giro non-DRY che ha candidati (anche a 0): è la misura
    // del riaccodamento residuo, cioè di chi rimette la label su un padre già
    // tolto dalla coda.
    if (dequeueCap > 0 && !DRY) console.log(`parent_dequeue_repeat=${parentDequeueRepeats.length}`);
    if (parentDequeueRepeats.length > 0 && process.env.GITHUB_STEP_SUMMARY) {
      try {
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          `### parent-dequeue ripetuto\n\n\`parent_dequeue_repeat=${parentDequeueRepeats.length}\` — ${parentDequeueRepeats.map((n) => `#${n}`).join(', ')}: \`agent:fix\`/\`agent:fix-queued\` rimessa su un padre decomposto già tolto dalla coda.\n\n`,
        );
      } catch (e) {
        console.log(`parent-dequeue: step summary non scrivibile (${String(e).slice(0, 120)})`);
      }
    }
    // Il cap di questo stadio conta le ESAMINATE, non le azioni — a differenza
    // di age-out (`slice` su candidate già filtrate), verdict-exit (`attempted`) e
    // sibling-debt (`attempted`), dove uno slot lo consuma solo chi agisce. Qui
    // l'esame È il costo (1 view commenti + K view di stato per padre), quindi
    // il cap sulle esaminate è giusto e resta.
    //
    // La rotazione non usa più il tempo di parete: il cron può saltare bucket e
    // il budget può fermare la finestra a metà. Il marker durevole conserva
    // l'ultima issue davvero esaminata; la chiave numerica mantiene l'ordine
    // anche quando `gh issue list` cambia recenza, lunghezza o ordine del pool.
    const cursorState = loadParentCloseCursor();
    if (!cursorState.ok) {
      console.log(`::warning::parent-close: cursore sulla issue #${PARENT_CLOSE_CURSOR_ISSUE} illeggibile → nessuna scansione al buio, retry al prossimo tick.`);
    } else {
      const rotatedParents = rotateForScan(parents, {
        scanMax: PARENT_CLOSE_MAX_PER_RUN,
        cursor: cursorState.cursor,
        getKey: (p) => p.number,
      });
      let examined = 0;
      let lastExaminedCursor = cursorState.cursor;
      let parentRearms = 0;
      const parentRearmResults = [];
      for (const p of rotatedParents) {
        if (hasActiveAgentClaim(p)) {
          console.log(`CLAIM-SKIP #${p.number} (agent claim presente: ${names(p).filter((name) => [LBL_IN_PROGRESS, LBL_LOCAL, LBL_REMOTE].includes(name)).join(', ') || 'stato claim incompleto'}) → nessun parent-close sulla flotta locale/remota`);
          continue;
        }
        if (examined >= PARENT_CLOSE_MAX_PER_RUN) {
          console.log(`parent-close: cap ${PARENT_CLOSE_MAX_PER_RUN}/run raggiunto, ${parents.length - examined} padri rinviati al prossimo tick (no silent cap).`);
          break;
        }
        if (!budget.take(`#${p.number} (parent-close)`, ITEM_COST_MS)) break;
        examined++;
        lastExaminedCursor = String(p.number);
        const comments = issueComments(p.number) || [];
        const kids = decomposedChildNumbers(comments);
        if (!kids.length) continue; // marker assente/illeggibile → nessuna decisione
        // Un monitor (`🔁 **Reopened**` o `🔁 Recurrence on workflow run.`) che
        // ha riaperto/riconfermato il padre DOPO la decomposizione ha detto che
        // la condizione è tornata: le figlie chiuse non lo smentiscono. Prima
        // delle view di stato delle figlie la decisione pura verifica marker,
        // idempotenza e tetto, quindi un padre non riaperto non paga letture.
        if (reopenedAfterDecomposition(comments)) {
          const parentState = snapshotIssueState(p);
          if (parentState === null) {
            // Senza lo stato la decisione risponderebbe «unreadable» per sempre:
            // lo si dice una volta, con un nome diverso, invece di ritentare a
            // vuoto e leggere le figlie a ogni tick.
            parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: 'parent-state-missing' });
            console.log(`::warning::parent-rearm: lo snapshot non porta lo stato del padre #${p.number} — difetto di cablaggio della proiezione, non un padre illeggibile; nessun riarmo finche' non torna.`);
            continue;
          }
          const rearmOptions = {
            parentState,
            comments,
            now: Date.now(),
            maxRearms: PARENT_REARM_MAX_PER_WINDOW,
            windowMs: PARENT_REARM_WINDOW_DAYS * 24 * 60 * 60 * 1000,
          };
          // Questo primo passaggio non legge GitHub: serve solo a riparare una
          // mutazione commentata ma non etichettata dopo un crash fra le due.
          const recorded = decideParentRearm({ ...rearmOptions, childStates: null });
          if (recorded.reason === 'already-rearmed') {
            if (!DRY && !editChecked(p.number, {
              remove: [LBL_DECOMPOSED, 'agent:triaged', LBL_FIX, LBL_QUEUED],
            })) {
              parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: 'label-write-failed' });
              console.log(`::warning::parent-rearm: ripristino label #${p.number} fallito — marker conservato, retry al prossimo tick.`);
              continue;
            }
            parentRearmResults.push({ number: p.number, outcome: 'repaired', reason: 'marker-present' });
            console.log(`PARENT-REARM-REPAIR #${p.number} (marker già scritto, label stale rimossa → triage-sweep)`);
            continue;
          }
          if (parentRearms >= PARENT_REARM_MAX_PER_RUN) {
            parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: 'run-cap' });
            console.log(`PARENT-REARM-SKIP #${p.number} (cap ${PARENT_REARM_MAX_PER_RUN}/run raggiunto, rinvio al prossimo tick)`);
            continue;
          }
          const childStates = readParentRearmChildStates(kids);
          const decision = decideParentRearm({ ...rearmOptions, childStates });
          if (decision.action !== 'rearm') {
            parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: decision.reason });
            console.log(`PARENT-REARM-SKIP #${p.number} (${decision.reason})`);
            continue;
          }
          if (DRY) {
            parentRearmResults.push({ number: p.number, outcome: 'dry-run', reason: decision.reason });
            console.log(`[dry] PARENT-REARM #${p.number} (figlie ${kids.join(', ')}) → triage-sweep`);
            continue;
          }
          try {
            gh(['issue', 'comment', String(p.number), '--repo', REPO, '--body',
              parentRearmCommentBody({
                reopenedAt: decision.reopenedAt,
                childNumbers: decision.childNumbers,
              })], { json: false });
          } catch (e) {
            parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: 'marker-write-failed' });
            console.log(`::warning::parent-rearm: marker #${p.number} non scritto (${String(e).slice(0, 160)}) — label intatta, retry al prossimo tick.`);
            continue;
          }
          // Il commento è il riarmo durevole: anche se la seconda mutazione
          // fallisce e richiede repair al tick successivo, non si scrivono più
          // di PARENT_REARM_MAX_PER_RUN marker nello stesso run.
          parentRearms++;
          if (!editChecked(p.number, {
            remove: [LBL_DECOMPOSED, 'agent:triaged', LBL_FIX, LBL_QUEUED],
          })) {
            parentRearmResults.push({ number: p.number, outcome: 'skipped', reason: 'label-write-failed' });
            console.log(`::warning::parent-rearm: label #${p.number} non rimossa dopo il marker — retry al prossimo tick.`);
            continue;
          }
          parentRearmResults.push({ number: p.number, outcome: 'rearmed', reason: decision.reason });
          console.log(`PARENT-REARM #${p.number} (figlie tutte chiuse: ${kids.join(', ')}) → rimosso ${LBL_DECOMPOSED}, routing via triage-sweep`);
          continue;
        }
        let allClosed = true;
        for (const k of kids) {
          try {
            const st = gh(['issue', 'view', String(k), '--repo', REPO, '--json', 'state']);
            if (String(st?.state || '').toUpperCase() !== 'CLOSED') { allClosed = false; break; }
          } catch { allClosed = false; break; } // stato illeggibile → non chiudere
        }
        if (!allClosed) continue;
        if (DRY) { console.log(`[dry] parent-close #${p.number} (figlie ${kids.join(', ')} tutte chiuse)`); continue; }
        try {
          gh(['issue', 'comment', String(p.number), '--repo', REPO, '--body',
            `✅ Auto-chiusa dal followup-drainer (PARENT-CLOSE): tutte le sub-issue della decomposizione (${kids.map((n) => `#${n}`).join(', ')}) risultano chiuse. Riapri se una parte dello scope originario non è coperta dalle figlie.`], { json: false });
          gh(['issue', 'close', String(p.number), '--repo', REPO], { json: false });
          console.log(`PARENT-CLOSE #${p.number} (figlie tutte chiuse: ${kids.join(', ')}) — "${p.title?.slice(0, 50)}"`);
        } catch (e) {
          console.log(`parent-close: #${p.number} fallita (${e.message}) — continuo col batch.`);
        }
      }
      if (examined > 0) {
        persistParentCloseCursor({ cursor: lastExaminedCursor, commentId: cursorState.commentId });
      }
      reportParentRearm(parentRearmResults);
    }
  }

  // --- VERDICT-EXIT: uscita terminale per i verdetti NON_RETRYABLE -----------
  // Gira PRIMA di too-large e del parked-retry, e l'ordine è la metà della fix:
  // ciò che questo stadio chiude o escala non è più nel pool che il retry legge,
  // quindi il retry non può più spendere la sua unica generazione su un verdetto
  // che per definizione non cambierà (misura e prove nel commento di
  // `verdictExitDecision`). Zero Claude: legge un marker e applica una label.
  {
    const parked = listIssues(LBL_PARKED);
    const parkedPool = completeRows(parked, 'verdict-exit')
      .filter((iss) => isQueueManaged(iss))
      // Chi è già in coda, in lavoro, nello stadio decompose o già escalato non
      // ha bisogno di un'uscita: ce l'ha. `needs-human` incluso, altrimenti
      // questo stadio ri-commenterebbe a ogni tick ciò che ha già instradato.
      .filter((iss) => !has(iss, LBL_FIX) && !has(iss, LBL_QUEUED)
        && !has(iss, 'needs-human') && !has(iss, LBL_AUTOMATION_DEFERRED))
      .filter((iss) => !hasActiveAgentClaim(iss))
      .filter((iss) => !has(iss, LBL_DECOMP_QUEUED) && !has(iss, LBL_DECOMP) && !has(iss, LBL_DECOMPOSED))
      // Già flaggata da un giro precedente del ramo `flag`: rientrare non
      // produce nulla (il ramo fa `continue` sul marker) ma consuma uno slot del
      // cap, e con `FOLLOWUP_NO_AUTOCLOSE=1` e più di `VERDICT_EXIT_MAX_PER_RUN`
      // flaggate lo esaurirebbe sui no-op prima di arrivare alle candidate
      // nuove. Stessa esclusione già presente in `isDecomposeEligible` (#6275).
      .filter((iss) => !has(iss, LBL_MAYBE_RESOLVED))
      // Un tracker permanente non si chiude e non si escala: è aperto per scelta.
      .filter((iss) => !isPermanentTracker(iss));

    // La rotazione serve alla stessa ragione del cooldown-scan: senza, il cap
    // taglia SEMPRE dalla stessa coda della lista (`gh issue list` ordina dalla
    // più recente), e le parcheggiate da più tempo — esattamente quelle che
    // aspettano un'uscita da più giorni — non verrebbero mai lette.
    const rotated = rotateForScan(parkedPool, {
      scanMax: VERDICT_EXIT_MAX_PER_RUN,
      now: Date.now(),
      periodMs: SCAN_ROTATION_PERIOD_MS,
    });

    let attempted = 0;
    let succeeded = 0;
    let scanned = 0;
    for (const iss of rotated) {
      if (attempted >= VERDICT_EXIT_MAX_PER_RUN) {
        console.log(`verdict-exit: cap ${VERDICT_EXIT_MAX_PER_RUN}/run raggiunto, ${parkedPool.length - scanned} candidate rinviate al prossimo tick (no silent cap).`);
        break;
      }
      // Coppia non atomica (comment → close/edit): non si comincia se non c'è il
      // tempo di finire, o si resta con una issue commentata e non instradata
      // che al tick dopo viene ri-commentata.
      if (!budget.take(`#${iss.number} (verdict-exit)`, ITEM_COST_MS)) break;
      scanned++;
      // I commenti si leggono UNA volta e si usano due: qui distinguere
      // «lettura fallita» da «nessun verdetto» è la differenza fra un
      // ri-accodo giusto e uno al buio, e `latestFixOutcome` le confonde
      // entrambe in `null` (`issueComments(...) || []`).
      const comments = issueComments(iss.number);
      if (comments === null) continue; // glitch gh → nessuna decisione, si rivaluta al tick dopo
      const outcome = latestFixOutcomeFromComments(comments);
      const outcomeEntry = latestFixOutcomeCommentFromComments(comments);

      // UNPARK-NO-VERDICT: una parked che non ha MAI avuto un verdetto non ha
      // mai avuto un tentativo.
      //
      // `fu-attempt:N` dovrebbe contare i giri del fixer, ma il RESCUE lo alza
      // ogni volta che trova un `agent:fix` orfano — e una run sfrattata dalla
      // coda di concorrenza è orfana pur non essendo mai partita. Fino al
      // 2026-09-05 `issue-fix.yml` serializzava su un `concurrency` group
      // costante: 88 delle 167 parked aperte non avevano NESSUN commento
      // `FIX_OUTCOME`, 84 parcheggiate il solo 09-04, con 276 label
      // `fu-attempt:*` applicate per tentativi che non sono avvenuti. Quelle
      // issue erano in uno stato terminale per un addebito falso.
      //
      // ATTENZIONE ai due `88`: sono grandezze DIVERSE che al 2026-09-05
      // valevano lo stesso numero, e la coincidenza ha gia' prodotto una frase
      // sbagliata (review #7499, 🟡 L2252 — diceva che il pool era «piu'
      // stretto» di 88 mentre ne contava 88).
      //   • 88 su 167 = le parked SENZA verdetto sull'insieme NON filtrato,
      //     cioe' la cifra della diagnosi (riga sopra);
      //   • 88 = la dimensione del POOL di questo stadio dopo i filtri, di cui
      //     71 senza verdetto e 17 con un verdetto vero, che restano parked.
      // L'unica cifra da confrontare col log per sapere se il passo ha drenato
      // e' **71**. Scende man mano che il passo gira: e' una fotografia, non un
      // bersaglio.
      //
      // Il predicato è «nessun verdetto», e deve restare quello: non «nessuna
      // PR», non «pending», non «nessun commento». Un verdetto è la sola prova
      // che una run ha eseguito; leggere uno stato al posto della prova è
      // l'errore che qui ha già fatto danni altrove (848 iscritti cancellati
      // per aver letto «pending» come «non confermato»).
      //
      // Il pool è già filtrato sopra: queue-managed, non in coda né in lavoro,
      // non nello stadio decompose, non `needs-human`/deferred, non `maybe-resolved`,
      // non tracker permanente. Chi ha una decisione umana addosso non viene
      // toccato.
      //
      // `fu-unparked` rende il passo idempotente e non ciclico: una issue
      // ri-accodata da qui che tornasse parked senza verdetto non verrebbe
      // ri-accodata una seconda volta. Senza il marker, un giorno in cui gli
      // sfratti tornassero produrrebbe un livelock invece di un backlog — un
      // guasto più difficile da vedere, non meno grave.
      // UNPARK-DELIVERED — #7903 ha chiuso la causa, questo drena l'effetto già
      // prodotto. Una parked il cui ULTIMO verdetto è `pr-created` e che ha una
      // PR di fix realmente MERGIATA non ha fallito tre volte: ha consegnato, e
      // il RESCUE le ha addebitato il tentativo perché `hasFixPR` interroga solo
      // `--state open` mentre una PR di fix mergia in ~20-25 min contro i 30 di
      // `ORPHAN_MIN_AGE_MIN`. Senza questo ramo restano in uno stato terminale
      // per un addebito falso, come le sfrattate che UNPARK-NO-VERDICT drena:
      // stessa ingiustizia, causa opposta.
      //
      // Misurato il 2026-09-07 sulle parked non già sparcheggiate: 14 sul sito,
      // 4 nel corpus. L'adversarial check di #7903 temeva che una PR mergiata da
      // un branch con nome diverso leggesse `null` e consumasse il tentativo
      // comunque: misurato, non morde su questo insieme — 18 su 18 hanno la PR
      // esattamente su `fix/issue-N`, e confrontando `gh pr list --head` con
      // `GET /pulls` sulle 14 candidate del sito le divergenze sono zero (merge
      // più vecchio 09-02, dentro qualunque finestra). Resta vero in generale,
      // ed è il motivo per cui la condizione è `!== null` e non un conteggio:
      // chi non risolve resta parked, che è il verso sicuro.
      //
      // NON chiude la issue, la RIMETTE IN CODA. Un'aggregata può avere item
      // ancora dovuti oltre a quello consegnato, quindi a dichiararla finita
      // dev'essere `detectAlreadyResolved()` al giro dopo, sul corpo, non questo
      // ramo sulla provenienza. `mergedFixPrAt()` costa una chiamata `gh`, per
      // questo sta DOPO il test su `outcome`, che è già in memoria.
      const dailyIssue = dailyBucketInfo(iss.title || '') !== null;
      const canUnparkWithoutVerdict = outcome === null
        && (!dailyIssue || dailyBucketQueueDecision(iss).eligible);
      const deliveredParked = outcome === 'pr-created' && mergedFixPrAt(iss.number) !== null;

      if ((outcome === null || deliveredParked) && !isUnparkedOnce(iss)) {
        if (canUnparkWithoutVerdict || (deliveredParked && !dailyIssue)) {
        attempted++;
        if (DRY) {
          succeeded++;
          console.log(`[dry] unpark #${iss.number} (${deliveredParked ? 'parked con pr-created e PR mergiata: ha consegnato' : 'parked senza alcun FIX_OUTCOME: nessun tentativo reale'}) — "${iss.title?.slice(0, 60)}"`);
          continue;
        }
        if (!unparkLabelEnsured) {
          const labelStatus = ensureLabel(LBL_UNPARKED, '0e8a16', UNPARKED_LABEL_DESCRIPTION);
          if (labelStatus === 'failed') {
            console.log(`UNPARK-SKIP #${iss.number}: label ${LBL_UNPARKED} non disponibile, ritento al prossimo tick.`);
            continue;
          }
          unparkLabelEnsured = true;
        }
        if (!editChecked(iss.number, {
          add: [LBL_QUEUED, LBL_UNPARKED],
          remove: [LBL_PARKED, ...names(iss).filter((n) => /^fu-attempt:\d+$/.test(n))],
        })) continue;
        succeeded++;
        const unparkBody = deliveredParked
          ? `♻️ **Ri-accodata dal followup-drainer (zero-Claude): aveva consegnato, non fallito.**\n\nQuesta issue portava \`${LBL_PARKED}\` e \`fu-attempt:${attemptOf(iss) || '?'}\`, ma il suo ultimo \`FIX_OUTCOME\` è \`pr-created\` **e la PR di fix su \`fix/issue-${iss.number}\` risulta mergiata**. Il tentativo è stato addebitato dal RESCUE perché \`hasFixPR\` guarda solo le PR \`open\`, e una PR di fix mergia prima dei 30 minuti di \`ORPHAN_MIN_AGE_MIN\`: la consegna è stata letta come una run morta.\n\nTolgo \`${LBL_PARKED}\` e il contatore e la rimetto in coda con \`${LBL_QUEUED}\`. Se il lavoro è davvero finito, a chiuderla sarà il rilevatore di già-risolto al giro dopo: questo ramo non lo decide.`
          : `♻️ **Ri-accodata dal followup-drainer (zero-Claude): era parcheggiata senza un solo tentativo.**\n\nQuesta issue portava \`${LBL_PARKED}\` e \`fu-attempt:${attemptOf(iss) || '?'}\`, ma nei suoi commenti non c'è **nessun** \`FIX_OUTCOME\`: nessuna run del fixer l'ha mai lavorata. Il contatore dei tentativi è stato alzato dal RESCUE su promozioni che la coda di concorrenza di \`issue-fix.yml\` aveva sfrattato (\`cancelled\` prima di eseguire uno step), non su fix falliti.\n\nTolgo \`${LBL_PARKED}\` e il contatore e la rimetto in coda con \`${LBL_QUEUED}\`. Il primo giro vero comincia adesso.`;
        try { gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body', unparkBody], { json: false }); }
        catch { /* il commento spiega, non è il meccanismo */ }
        // La ragione va nel log di PRODUZIONE, non solo nel `--dry-run`: questa
        // riga e' l'unica traccia con cui si audita il drenaggio a posteriori, e
        // su un pool misto attribuirebbe la causa sbagliata a ogni unpark
        // `pr-created`. Stessa ternaria del ramo DRY, di proposito.
        console.log(`UNPARK #${iss.number} (${deliveredParked ? 'aveva consegnato' : 'parked senza verdetto'}) → ${LBL_QUEUED} — "${iss.title?.slice(0, 50)}"`);
        continue;
        }
      }

      // A daily issue is only a container. Apply an attributable outcome to
      // its FU item, then route the next open item; never close/defer the whole
      // bucket from one item's verdict. The live reread in
      // updateDailyIssueBody makes the body transition idempotent when mint or
      // another reconciler edits the bucket concurrently.
      if (dailyIssue
          && (NON_RETRYABLE.has(outcome) || DAILY_TRANSIENT_OUTCOMES.has(outcome) || outcome === 'pr-created')) {
        const outcomeBody = outcomeEntry.comment?.body || '';
        const mergedItemPr = outcome === 'pr-created'
          ? mergedDailyItemPr(iss.number, dailyOutcomeItemId(outcomeBody), outcomeEntry.at)
          : null;
        const verifiedMergedItemId = mergedItemPr?.itemId || null;
        const liveIssue = readDailyIssueSnapshot(iss.number);
        if (!liveIssue) {
          console.log(`DAILY-OUTCOME-SKIP #${iss.number}: body live non leggibile, nessuna uscita issue-wide.`);
          continue;
        }
        const transition = dailyBucketOutcomeTransition(
          liveIssue,
          outcome,
          outcomeBody,
          { verifiedMergedItemId },
        );
        if (!transition.handled) continue;

        let finalTransition = transition;
        let action = transition.action === 'outcome-consumed'
          ? transition.reconcileAction
          : transition.action;
        if (!['retry', 'requeue', 'settled', 'blocked'].includes(action)) {
          console.log(`DAILY-OUTCOME-SKIP #${iss.number} (${transition.action}${transition.reason ? `: ${transition.reason}` : ''}) → nessuna transizione issue-wide.`);
          continue;
        }

        if (transition.itemId) {
          const mutex = dailyMutexDecision(
            transition.itemId,
            loadOpenPrsForDailyMutex(),
            iss.number,
            REPO,
          );
          if (!mutex.eligible) {
            console.log(`DAILY-OUTCOME-SKIP #${iss.number} (${transition.itemId}: ${mutex.reason}) → item ancora in volo o scansione PR non verificabile.`);
            continue;
          }
        }

        attempted++;
        const outcomeConsumed = transition.action === 'outcome-consumed';
        if (!DRY && !outcomeConsumed) {
          const write = updateDailyIssueBody(
            liveIssue,
            outcome,
            outcomeBody,
            { verifiedMergedItemId },
          );
          if (!write.ok) continue;
          finalTransition = write.transition;
          action = finalTransition.action === 'outcome-consumed'
            ? finalTransition.reconcileAction
            : finalTransition.action;
          if (!['retry', 'requeue', 'settled', 'blocked'].includes(action)) {
            console.log(`DAILY-OUTCOME-SKIP #${iss.number} (ricomposizione ${finalTransition.action}${finalTransition.reason ? `: ${finalTransition.reason}` : ''}) → nessuna transizione issue-wide.`);
            continue;
          }
        }

        if (DRY) {
          succeeded += 1;
          console.log(`[dry] daily outcome #${iss.number}: ${finalTransition.itemId} → ${finalTransition.state}; ${action}${finalTransition.nextItem ? `, prossimo ${finalTransition.nextItem.id}` : ''}`);
          continue;
        }

        const labelIssue = readDailyIssueSnapshot(iss.number) || liveIssue;
        if (!applyDailyTransitionLabels(labelIssue, action)) continue;
        succeeded += 1;
        if (finalTransition.action === 'outcome-consumed') {
          console.log(`DAILY-OUTCOME-RECOVER #${iss.number}: body già terminale e label riconciliate (${finalTransition.itemId} → ${action})`);
          continue;
        }
        const note = action === 'retry'
          ? `♻️ **Daily item ri-accodato dal followup-drainer:** ${finalTransition.itemId} resta ${finalTransition.state}; l’esito ${outcome} è transitorio e non conclude l’item.\n\n<!-- DAILY_ITEM_OUTCOME: ${finalTransition.itemId} -->`
          : action === 'requeue'
            ? `♻️ **Esito daily item applicato dal followup-drainer:** ${finalTransition.itemId} → ${finalTransition.state} con \`FIX_OUTCOME: ${outcome}\`. Il bucket resta aperto e il prossimo item ${finalTransition.nextItem?.id || '?'} torna in coda; nessun verdetto del singolo item si applica all’intero issue.\n\n<!-- DAILY_ITEM_OUTCOME: ${finalTransition.itemId} -->`
            : action === 'settled'
              ? `✅ **Daily bucket riconciliato item per item:** ${finalTransition.itemId} → ${finalTransition.state} con \`FIX_OUTCOME: ${outcome}\`; tutti gli item sono ora done. La chiusura resta al reconciler.\n\n<!-- DAILY_ITEM_OUTCOME: ${finalTransition.itemId} -->`
              : `⏸️ **Daily item bloccato dal verdetto del fixer:** ${finalTransition.itemId} → blocked (FIX_OUTCOME ${outcome}). Il bucket non ha altri FU open: viene differito tecnicamente; gli altri item non vengono dichiarati risolti.\n\n<!-- DAILY_ITEM_OUTCOME: ${finalTransition.itemId} -->`;
        commentIssue(iss.number, note);
        console.log(`DAILY-OUTCOME #${iss.number}: ${finalTransition.itemId} → ${finalTransition.state}; ${action}${finalTransition.nextItem ? `, prossimo ${finalTransition.nextItem.id}` : ''}`);
        continue;
      }

      // Bucket giornaliero il cui verdetto e' gia' scritto sull'item: niente
      // flag `maybe-resolved` ne' defer dell'intera issue. Resta parked e il
      // parked-retry la rimette in coda per l'item successivo. Il ramo UNPARK
      // sopra legge invece il verdetto GREZZO: un verdetto coperto c'e' stato,
      // non e' «nessun tentativo reale».
      if (stageVerdictCoverage(iss, comments, 'verdict-exit').covered) continue;
      const d = verdictExitDecision(outcome, {
        hasPR: hasFixPR(iss.number),
        noAutoclose: VERDICT_EXIT_NO_AUTOCLOSE,
      });
      if (d.action === 'none') continue;
      attempted++;

      if (d.action === 'close') {
        const note = `✅ **Auto-chiusa dal followup-drainer (zero-Claude)**: l'ultimo giro del fixer ha emesso \`FIX_OUTCOME: already-fixed\`, cioè è andato a guardare il codice e il difetto non c'era più. Il verdetto è più forte del token-match con cui \`reconcile-followups.mjs\` già auto-chiude, quindi non serve una seconda run per confermarlo.\n\n**Riapri** se il difetto ricorre — il monitor che ha aperto questa issue lo fa da sé. Per disattivare questa chiusura: \`FOLLOWUP_NO_AUTOCLOSE=1\`.`;
        if (DRY) { succeeded++; console.log(`[dry] close #${iss.number} (verdict-exit: ${d.reason}) — "${iss.title}"`); continue; }
        // ORDINE NON ATOMICO: add resolved-auto → close → remove fu-parked →
        // commento. `fu-parked` RESTA finché la close non riesce: rimuoverla
        // prima avrebbe fatto sparire una issue ancora aperta dal pool, così un
        // errore di close non sarebbe stato ritentato al tick successivo.
        // Dopo una close riuscita l'issue è fuori da `listIssues` anche se il
        // cleanup della label fallisce; i due esiti vanno quindi loggati separati.
        // Si può commentare una issue chiusa, quindi il commento arriva solo qui.
        if (!editChecked(iss.number, { add: [LBL_RESOLVED_AUTO], remove: [] })) continue;
        try {
          gh(['issue', 'close', String(iss.number), '--repo', REPO, '--reason', 'completed'], { json: false });
        } catch (e) {
          console.log(`::warning::verdict-exit close #${iss.number} fallito: ${String(e).slice(0, 120)}`);
          continue;
        }
        succeeded++;
        const parkedCleanup = editChecked(iss.number, { add: [], remove: [LBL_PARKED] });
        if (!parkedCleanup) {
          console.log(`::warning::verdict-exit close #${iss.number}: chiusa, ma cleanup ${LBL_PARKED} fallito; la label resta da rimuovere.`);
        }
        try { gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body', note], { json: false }); }
        catch { console.log(`::warning::verdict-exit #${iss.number}: chiusa, ma il commento di spiegazione non è stato postato.`); }
        console.log(`VERDICT-EXIT close #${iss.number} (already-fixed; cleanup ${parkedCleanup ? 'fu-parked ok' : 'fu-parked fallito'}) — "${iss.title?.slice(0, 50)}"`);
        continue;
      }

      if (d.action === 'flag') {
        if (DRY) { succeeded++; console.log(`[dry] flag #${iss.number} (verdict-exit: ${d.reason})`); continue; }
        if (has(iss, LBL_MAYBE_RESOLVED)) continue; // già flaggata: niente commento duplicato
        if (!editChecked(iss.number, { add: [LBL_MAYBE_RESOLVED], remove: [] })) continue;
        succeeded++;
        try {
          gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body',
            `🔎 **followup-drainer (zero-Claude)**: verdetto \`already-fixed\` — il fixer ha verificato che il difetto non c'è più. Chiusura automatica disattivata (\`FOLLOWUP_NO_AUTOCLOSE=1\`), quindi resta aperta per conferma umana.`], { json: false });
        } catch { /* il flag è advisory: un commento perso non è un blocco */ }
        console.log(`VERDICT-EXIT flag #${iss.number} (already-fixed, autoclose off) — "${iss.title?.slice(0, 50)}"`);
        continue;
      }

      // defer tecnico: un verdetto terminale descrive una condizione da
      // rivalutare con nuovo contesto/capacità, non una domanda al proprietario.
      if (DRY) { succeeded++; console.log(`[dry] defer #${iss.number} → ${LBL_AUTOMATION_DEFERRED} (verdict-exit: ${d.reason})`); continue; }
      if (!deferAutomationIssue(iss.number, {
        remove: [LBL_FIX, LBL_QUEUED],
      })) continue;
      succeeded++;
      try {
        gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body',
          `⏸️ **Lavoro differito dal followup-drainer (zero-Claude)**: verdetto \`FIX_OUTCOME: ${outcome}\`. La condizione richiede nuovo contesto/capacità o una diagnosi diversa; non è una decisione del proprietario.\n\nLa issue porta \`${LBL_AUTOMATION_DEFERRED}\` e rientra nello sweep autonomo, che deve riaprire la coda solo dopo aver cambiato l'input o registrato una decisione in \`DECISIONS.md\`.\n\n<!-- AUTOMATION_DEFERRED: technical -->`], { json: false });
      } catch { /* il commento è la spiegazione, non il meccanismo */ }
      console.log(`VERDICT-EXIT defer #${iss.number} → ${LBL_AUTOMATION_DEFERRED} (${outcome}) — "${iss.title?.slice(0, 50)}"`);
    }
    if (succeeded) console.log(`verdict-exit: ${succeeded} uscite terminali su ${scanned} candidate lette (tentate ${attempted}, pool parked ${parkedPool.length}).`);
    else if (scanned) {
      const transitionSummary = attempted
        ? `nessuna transizione confermata dopo ${attempted} tentativi`
        : 'nessun verdetto NON_RETRYABLE da instradare';
      console.log(`verdict-exit: ${scanned} candidate lette, ${transitionSummary} (pool parked ${parkedPool.length}).`);
    }
  }

  // --- TOO-LARGE ESCALATION (no cooldown) ------------------------------------
  // Un follow-up parkato che ha GIÀ avuto un giro di parked-retry (reparkGen≥1)
  // col fixer migliorato e NON ha MAI prodotto una PR = pure-run-death
  // (error_max_turns ripetuto / too-large). NON va ri-tentato: ~3 run opus per
  // generazione bruciati per nulla (#1806/#1823/#1688/#1911 osservati parked
  // gen-1 PR-ever:0, 10 fail issue-fix/4h). Va in `automation-deferred` SUBITO —
  // è la decisione "smetti di ritentare tal quale", l'OPPOSTO di un re-queue, quindi NON
  // deve essere gated dal cooldown del re-queue (bug wave12: il cooldown 2gg
  // teneva questi item parked-e-riciclati invece di escalarli). Gira sempre;
  // il defer li toglie dal reparkable → mai più ri-bruciati. WF-scope esclusi.
  {
    const tooLarge = completeRows(listIssues(LBL_PARKED), 'too-large')
      .filter((iss) => isQueueManaged(iss))
      .filter((iss) => !has(iss, LBL_FIX) && !has(iss, LBL_QUEUED)
        && !has(iss, 'needs-human') && !has(iss, LBL_AUTOMATION_DEFERRED))
      .filter((iss) => !hasActiveAgentClaim(iss))
      .filter((iss) => reparkGenOf(iss) >= 1)
      .filter((iss) => !isWorkflowScoped(iss.number))
      .filter((iss) => !hasFixPREver(iss.number));
    for (const iss of tooLarge) {
      if (!budget.take(`#${iss.number} (too-large)`, ITEM_COST_MS)) break;
      // Too-large con lo stadio di decomposizione attivo NON è più un vicolo
      // cieco: "troppo grande per un run" è esattamente il caso d'uso dello
      // scorporo. `automation-deferred` resta il fallback per chi non è eleggibile
      // (già decomposta una volta, o figlia di una decomposizione: lì il
      // ri-scorporo non è la risposta e serve davvero una persona).
      if (DECOMPOSE_ENABLED && isDecomposeEligible(iss)) {
        console.log(`TOO-LARGE #${iss.number} → agent:decompose-queued (gen ${reparkGenOf(iss)}, mai una PR = too-large: si scorpora invece di escalare) — "${iss.title?.slice(0, 45)}"`);
        routeToDecompose(iss.number, {
          remove: [LBL_PARKED],
          note: `🧩 **Escalation too-large → decomposizione**: ${reparkGenOf(iss)} generazione/i di retry senza che il fixer abbia MAI prodotto una PR = la issue non sta in un turn-budget. Instradata allo stadio di decomposizione (\`agent:decompose-queued\`): un run planner la scorporerà in sub-issue atomiche con scheda verificabile, che il fixer chiude una a una. Il ciclo chiuderà questa issue quando tutte le sub-issue saranno chiuse.`,
        });
        continue;
      }
      if (DRY) { console.log(`[dry] too-large #${iss.number} (gen ${reparkGenOf(iss)}, 0 PR) → ${LBL_AUTOMATION_DEFERRED}`); continue; }
      if (deferAutomationIssue(iss.number)) {
        console.log(`TOO-LARGE #${iss.number} → ${LBL_AUTOMATION_DEFERRED} (gen ${reparkGenOf(iss)}, mai una PR = error_max_turns/too-large; non eleggibile alla decomposizione) — "${iss.title?.slice(0, 45)}"`);
      }
    }
    if (tooLarge.length) console.log(`too-large escalation: ${tooLarge.length} processate (decompose se eleggibili, altrimenti ${LBL_AUTOMATION_DEFERRED}).`);
  }

  // --- SIBLING-DEBT: etichetta il gemello dichiarato in prosa ----------------
  // Ortogonale a tutto il resto: non parca, non instrada, non tocca lo slot. La
  // issue prosegue esattamente come prima — l'unico effetto è che il debito
  // verso l'altro repo smette di essere prosa e diventa enumerabile di là
  // (`gh issue list --label sibling-debt --repo <l'altro>`).
  //
  // Perché un pass proprio e non un check dentro il drain: il drain guarda SOLO
  // la coda `agent:fix-queued`. Misurato il 2026-08-25 sulle 47 follow-up aperte
  // dei due repo, le 8 che dichiarano un debito verso il gemello sono TUTTE già
  // `fu-parked` — un check dentro il drain le avrebbe mancate tutte e 8,
  // coprendo solo le future. Il costo qui è UNA `gh issue list` (i body arrivano
  // nella stessa risposta, non una `issue view` per candidata).
  if (SIBLING_DEBT_MAX_PER_RUN > 0) {
    const withBodies = completeRows(listAllOpenIssues(), 'sibling-debt');
    let attempted = 0;
    let succeeded = 0;
    let ensured = false;
    for (const iss of withBodies) {
      if (attempted >= SIBLING_DEBT_MAX_PER_RUN) {
        console.log(`sibling-debt: cap ${SIBLING_DEBT_MAX_PER_RUN}/run raggiunto, le restanti al prossimo tick (no silent cap).`);
        break;
      }
      if (has(iss, LBL_SIBLING_DEBT)) continue; // idempotenza: la label È il marker
      if (hasActiveAgentClaim(iss)) continue; // claim locale/remoto: non toccare il lavoro in corso
      const debt = detectSiblingDebt(`${iss.title}\n${iss.body || ''}`, REPO);
      if (!debt) continue;
      if (!budget.take(`#${iss.number} (sibling-debt)`, ITEM_COST_MS)) break;
      const fileList = debt.files.length
        ? debt.files.slice(0, 5).map((f) => `\`${f}\``).join(', ')
        : 'nessun path estratto dalla prosa';
      const refList = debt.refs.length ? debt.refs.map((r) => `\`${r}\``).join(', ') : 'nessuno';
      console.log(`SIBLING-DEBT #${iss.number} → \`${LBL_SIBLING_DEBT}\` (gemello su ${debt.repo}, file: ${fileList})`);
      attempted++;
      if (DRY) { succeeded++; console.log(`[dry] sibling-debt #${iss.number} (${debt.repo})`); continue; }
      const note = `🔗 **Debito verso il gemello (drainer, zero-Claude)**: un item di questa follow-up dichiara che il file gemello su **\`${debt.repo}\`** non è ancora allineato.\n\n- **Repo gemello**: \`${debt.repo}\`\n- **File nominati**: ${fileList}\n- **Riferimenti cross-repo citati**: ${refList}\n- **Evidenza (verbatim dal body)**: «${debt.evidence}»\n\n**Perché una label locale e non una issue aperta di là**: \`followup-drainer.yml\` gira con un token dell'installazione del repo CORRENTE (\`APP_TOKEN || GITHUB_PAT\`). L'unica credenziale cross-repo del workspace è il PAT del corpus (Remote Config, \`scripts/lib/corpus-github-pat.mjs\`, usato da \`mirror-articles-engine.yml\`): esiste solo sul sito, va in una direzione sola (sito→corpus) e non è cablata in questo workflow. Questo script è \`mode: identical\` sui due repo — dev'essere byte-identico — quindi un apri-issue cross-repo funzionerebbe da un lato e tornerebbe 403 dall'altro, proprio il lato dove il segnale nasce (8 casi su 8 misurati sono sul corpus). La label \`${LBL_SIBLING_DEBT}\` è invece leggibile e scrivibile da entrambi con il token che ciascuno ha già.\n\n**Non parcheggio e non instrado**: la issue prosegue nel flusso normale — gli altri item restano lavorabili qui.`;
      if (!ensured) {
        const labelStatus = ensureLabel(LBL_SIBLING_DEBT, '1d76db', 'Un item dichiara un file gemello non allineato sull\'altro repo del workspace');
        if (labelStatus === 'failed') {
          console.log(`SIBLING-DEBT-SKIP #${iss.number}: label ${LBL_SIBLING_DEBT} non disponibile, ritento al prossimo tick.`);
          continue;
        }
        ensured = true;
      }
      if (!editChecked(iss.number, { add: [LBL_SIBLING_DEBT] })) continue;
      succeeded++;
      try { gh(['issue', 'comment', String(iss.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${iss.number} fallito: ${String(e).slice(0, 120)}`); }
    }
    if (succeeded) console.log(`sibling-debt: ${succeeded} issue etichettate in questo tick (tentate ${attempted}, debito verso l'altro repo del workspace).`);
    else if (attempted) console.log(`sibling-debt: nessuna issue etichettata dopo ${attempted} tentativi; retry al prossimo tick.`);
  }

  // --- PARKED-RETRY: ri-accoda i parked ritentabili --------------------------
  // Ortogonale allo slot (sposta solo fu-parked→queued; il drain promuove dopo).
  if (RETRY_COOLDOWN_DAYS > 0) {
    const now = Date.now();
    // Ammissione al pool: tutta in `isReparkableCandidate` (pura, testabile).
    // Include l'esclusione dei tracker permanenti, che fino a #5544 non esisteva
    // qui: `agent:no-age-out` era letto solo da `isAgeOutEligible`, cioè salvava i
    // tracker dalla CHIUSURA ma non dalla PROMOZIONE. Misurato sul set reale: 4
    // tracker (#5617, #5429, #5323, #5321) entravano già nel pool prima di #5544
    // perché non workflow-scoped; rendere condizionato il guard WF-scope ne
    // avrebbe aggiunto un quinto (#1951, «Loop health report»), tenuto fuori fino
    // ad allora SOLO dall'incondizionatezza di quel guard — un effetto collaterale
    // su una protezione che non deve dipendere da quale token stia girando.
    // L'esclusione precede il cooldown anche per costo: i tracker sono i più
    // ri-commentati dai bot, e qui si risparmiano le `gh issue view` dello scan.
    const pool = completeRows(listIssues(LBL_PARKED), 'parked-retry').filter(isReparkableCandidate);
    // Cooldown (vedi `lastSignificantActivityAt`): lo scarto è fra chi è quieto
    // DAVVERO e chi lo sembra soltanto perché nessun bot lo sta ri-commentando.
    // `updatedAt` è un limite superiore dell'ultimo evento significativo, quindi
    // chi lo supera è eleggibile per costruzione e non serve leggerne i commenti.
    let commentScans = 0;
    let scanCapped = 0;
    let verdictSkipped = 0;
    let unreadable = 0;
    const eligible = [];
    // Rotazione dell'offset di scansione (2026-08-21): col cap fisso a
    // RETRY_COMMENT_SCAN_MAX e un pool più grande, le ECCEDENTI erano SEMPRE le
    // stesse — misurato «25/44 valutate, 17 non valutate» identico a ogni tick:
    // le ultime del pool non venivano rivalutate MAI, un silent-cap di fatto
    // dietro un log onesto. L'offset ruota col tick (~20min), deterministico e
    // senza stato: in ⌈pool/cap⌉ tick ogni candidata viene valutata almeno una
    // volta. L'ordine di priorità non c'entra: il sort avviene DOPO, su
    // `eligible`.
    //
    // Il PASSO della rotazione era però di UNA posizione per tick, che quella
    // copertura non la dà: servivano fino a `pool - cap` tick (19, ~6,5h) invece
    // di ⌈pool/cap⌉ (2, ~40min). Ora l'avanzamento è di `cap` posizioni — vedi
    // `scanWindowOffset`, dove sta anche la misura che ha reso visibile lo scarto.
    const rotatedPool = rotateForScan(pool, {
      scanMax: RETRY_COMMENT_SCAN_MAX, now, periodMs: SCAN_ROTATION_PERIOD_MS,
    });
    for (const iss of rotatedPool) {
      // Cooldown PER CANDIDATA: le `fu-data-pending` ne hanno uno più lungo
      // (vedi `cooldownDaysFor`). Va applicato anche a questo ramo veloce, non
      // solo a `isRetryCooldownElapsed` più sotto: `updatedAt` è la scorciatoia
      // che salta la lettura dei commenti, e con la soglia corta avrebbe
      // ri-accodato la data-pending prima che la finestra di osservazione
      // fosse trascorsa, cioè scavalcando la variante appena introdotta.
      const cdDays = cooldownDaysFor(iss);
      if (minutesSince(iss.updatedAt) >= cdDays * 1440) {
        // Quieto anche sul campo grezzo → eleggibile senza chiamate extra. La
        // chiave d'ordine è `updatedAt`, che sovrastima la staleness reale: chi
        // passa da questo ramo non può quindi scavalcare in coda chi è entrato
        // con un evento significativo davvero più vecchio.
        eligible.push({ iss, at: Date.parse(iss.updatedAt) });
        continue;
      }
      if (commentScans >= RETRY_COMMENT_SCAN_MAX) { scanCapped++; continue; }
      if (!budget.take(`#${iss.number} (cooldown-scan)`, COMMENT_SCAN_COST_MS)) break;
      commentScans++;
      const comments = issueCommentsRest(iss.number);
      if (comments === null) { unreadable++; continue; } // glitch gh → si rivaluta al prossimo tick
      // Cintura oltre alle bretelle dello stadio VERDICT-EXIT: quello ha un cap
      // per tick, quindi una parcheggiata con verdetto NON_RETRYABLE può arrivare
      // qui prima di essere stata instradata. Ri-accodarla è spreco GARANTITO —
      // il drain la ri-parcheggia sul verdetto e la generazione è bruciata (le 8
      // `fu-reparked:1` del sito sono 8 su 8 così). Il controllo è GRATIS: i
      // commenti sono già in mano da `issueCommentsRest`, e da quando
      // `latestFixOutcomeFromComments` accetta anche la forma REST li legge
      // davvero — prima, su una lista REST, restituiva `null` sempre.
      // Su un bucket giornaliero il verdetto gia' scritto sull'item non vale
      // per la issue (`effectiveIssueVerdict`): il bucket rientra per l'item
      // successivo, con cooldown e tetti invariati.
      const parkedCoverage = stageVerdictCoverage(iss, comments, 'parked-retry');
      const parkedVerdict = parkedCoverage.covered ? null : parkedCoverage.outcome;
      if (parkedVerdict && NON_RETRYABLE.has(parkedVerdict)) { verdictSkipped++; continue; }
      if (!isRetryCooldownElapsed(iss, comments, { now, cooldownDays: cdDays })) continue;
      eligible.push({ iss, at: lastSignificantActivityAt(iss, comments) });
    }
    if (commentScans) {
      // Osservabilità della fix: senza questa riga l'effetto è invisibile nei
      // log, e «quante ne sblocca davvero» tornerebbe una domanda da misurare a
      // mano fuori dal loop.
      console.log(`parked-retry: ${commentScans}/${pool.length} candidate escluse da \`updatedAt\` e rivalutate sull'ultimo evento significativo → ${eligible.length} nel pool.`);
    }
    if (scanCapped) {
      console.log(`parked-retry: cap di scansione commenti ${RETRY_COMMENT_SCAN_MAX}/run raggiunto, ${scanCapped} candidate non valutate in questo tick (no silent cap).`);
    }
    if (verdictSkipped) {
      console.log(`parked-retry: ${verdictSkipped} candidate con verdetto NON_RETRYABLE non ri-accodate (il drain le ri-parcheggerebbe bruciando la generazione) → le instrada lo stadio verdict-exit.`);
    }
    if (unreadable) {
      console.log(`parked-retry: ${unreadable} candidate con commenti illeggibili (glitch gh) → nessuna decisione presa, rivalutate al prossimo tick.`);
    }
    const reparkable = eligible
      .sort((a, b) => prioRank(a.iss) - prioRank(b.iss) || a.at - b.at) // high prima, poi i più stantii
      .map((e) => e.iss);
    let retried = 0;
    let skippedWf = 0;
    for (const iss of reparkable) {
      if (retried >= RETRY_MAX_PER_RUN) {
        console.log(`parked-retry: cap ${RETRY_MAX_PER_RUN}/run raggiunto, ${reparkable.length - retried - skippedWf} rinviati al prossimo tick (no silent cap).`);
        break;
      }
      if (!budget.take(`#${iss.number} (parked-retry)`, ITEM_COST_MS)) break;
      // capability-guard → resta parked (WF-scope: push bloccato; secrets-scope: credenziali mai disponibili)
      if (isCapabilityScoped(iss)) { skippedWf++; continue; }
      // (too-large escalation gestita dal pass dedicato sopra, no cooldown)
      const gen = reparkGenOf(iss) + 1;
      const prevGen = reparkGenOf(iss) ? `fu-reparked:${reparkGenOf(iss)}` : null;
      const prevAttempt = attemptOf(iss) ? `fu-attempt:${attemptOf(iss)}` : null;
      if (DRY) { console.log(`[dry] parked-retry #${iss.number} → un-park, gen ${gen} (reset attempts)`); retried++; continue; }
      // un-park: rimuovi fu-parked + attempt counter, ri-accoda con generation
      // bump. Reset attempts → il fixer migliorato ha tentativi freschi; se
      // rifallisce MAX_ATTEMPTS torna parked, ma a gen MAX_REPARK_GEN resta
      // parked stabile (no loop infinito).
      edit(iss.number, {
        add: [LBL_QUEUED, `fu-reparked:${gen}`],
        remove: [LBL_PARKED, prevGen, prevAttempt].filter(Boolean),
      });
      console.log(`PARKED-RETRY #${iss.number} → agent:fix-queued (gen ${gen}/${MAX_REPARK_GEN}, attempts reset) — "${iss.title?.slice(0, 50)}"`);
      retried++;
    }
    if (skippedWf) {
      // #5544: la capacità va STAMPATA accanto al conteggio. Senza, un `1 skip
      // WF-scope` è ambiguo — non si distingue «parcheggiata perché manca il
      // permesso» da «parcheggiata per secrets-scope», ed è esattamente
      // l'ambiguità che ha tenuto il difetto invisibile per 13 run.
      const cap = canPushWorkflows()
        ? (canPushWorkflowsFromEnv() ? 'concessa (GitHub App)' : 'concessa (PAT con scope workflow)')
        : 'assente';
      console.log(`parked-retry: ${skippedWf} skip capability-guard (workflows: write ${cap} — APP_TOKEN_WORKFLOWS; secrets-scope sempre escluso) → restano parked/age-out.`);
    }
  }

  // (Il pass crawler — ex `CRAWLER MAX-TURNS PARK` #3886, ora rescue completo
  // #5514 — è sceso SOTTO il gate dello slot, accanto al rescue queue-managed:
  // il ri-arma non può girare a slot occupato, e i crawler in assestamento
  // devono contribuire a `settlingPromotions` come tutti gli altri. Vedi lì.)

  // Tutto (rescue + drain) gira SOLO a slot issue-fix libero: così il rescue non
  // può mai toccare la issue di una run viva (evita di togliere agent:fix mentre
  // il fix è in corso). Il drain riempie poi gli slot liberi fino al cap; la
  // chiave per-issue mantiene una sola pending per ciascun numero.
  //
  // #5524 item 2: quel `return` precedeva ogni ramo che usa `DRY` per stampare
  // "cosa farei" (RESCUE+PARK, CRAWLER RESCUE, DRAIN sono tutti SOTTO questa
  // riga) — quindi `--dry-run` a slot occupato non mostrava mai la preview che
  // è l'unico motivo per cui lo si lancia: chi lo usa per capire cosa
  // succederebbe restava senza risposta, indistinguibile da "non ha nemmeno
  // guardato". In modalità reale il `return` resta invariato (invariante di
  // sicurezza sopra). In `--dry-run` non c'è nessuna mutazione da proteggere —
  // `edit()` e ogni ramo `if (DRY)` sotto sono già no-op — quindi si continua:
  // il resto della funzione calcola e logga cosa accadrebbe SE lo slot fosse
  // libero, invece di uscire muta.
  const inflight = inFlightFixCount();
  const freeSlots = Math.max(0, MAX_INFLIGHT_FIX - inflight);
  if (freeSlots === 0) {
    if (!DRY) {
      console.log(`slot issue-fix occupati (in-flight=${inflight}/${MAX_INFLIGHT_FIX}) → nessuna azione.`);
      return;
    }
    console.log(`[dry] slot issue-fix occupati (in-flight=${inflight}/${MAX_INFLIGHT_FIX}) → in modalità reale l'esecuzione si fermerebbe qui; continuo a mostrare la preview ipotetica (nessuna mutazione: --dry-run).`);
  }

  // --- RESCUE + PARK: agent:fix orfani (nessuna PR, nessuna run, vecchi) -------
  // Una issue queue-managed promossa la cui run è morta (cancel/error_max_turns)
  // resta agent:fix senza PR e senza nuovo trigger → stuck. Ri-accoda (bump
  // attempt), park a MAX_ATTEMPTS. Solo su categorie queue-managed (route
  // 'queue': ogni categoria tranne crawler, dal 2026-07-05) per non toccare i
  // crawler agent:fix (production-critical, route diretto, gestione separata).
  const allFixScan = listIssues(LBL_FIX);
  const allFix = completeRows(allFixScan, 'rescue');

  // INVARIANTE DEI RESCUE: `inflight === 0`.
  //
  // Tutto il codice qui sotto e' scritto assumendo che nessuna run `issue-fix`
  // sia viva — il commento dentro il ciclo lo dice testualmente («ha gia'
  // garantito che NESSUNA run e' queued/in_progress»), e prima del cap
  // configurabile era vero per costruzione, perche' il guard faceva `return`
  // con `inflight > 0`. Con `freeSlots > 0` e `inflight` 1 o 2 quell'invariante
  // cade, e il costo e' concreto: una issue `agent:fix` con la run VIVA da 35
  // min e la PR non ancora aperta ha `latestFixOutcome() === null` e
  // `isSettlingPromotion()` falso (35 min > SETTLE_MIN), quindi supererebbe
  // `ORPHAN_MIN_AGE_MIN` (30) e verrebbe classificata ORFANA: re-queue o park,
  // tentativo consumato mentre il fix sta lavorando, e al tick dopo una seconda
  // run sulla stessa issue. Non e' ipotetico sulla nostra distribuzione — il
  // p90 dei run e' 37 min, sopra la soglia di 30.
  //
  // Quindi i rescue girano SOLO a slot completamente liberi: identico al
  // comportamento di prima del cap, nessuna finestra nuova. Il drain sotto,
  // che non ha quell'assunzione, continua a lavorare a ogni tick.
  const rescueSafe = inflight === 0;
  if (!rescueSafe) {
    console.log(`rescue orfani/crawler saltati: ${inflight} run issue-fix vive (l'invariante dei rescue e' inflight===0; il drain prosegue).`);
  }

  const stuckFix = rescueSafe ? allFix.filter(
    (i) => isQueueManaged(i) && !has(i, LBL_QUEUED) && !has(i, LBL_PARKED) && !isDecomposedParent(i)
  ) : [];
  const staleDirectFixes = rescueSafe ? allFix.filter(isStaleDirectFixRouteCandidate) : [];
  // Il complemento esatto di `stuckFix` dentro `agent:fix`: i crawler
  // (`route='fix'`, unica categoria non queue-managed). Erano l'unica categoria
  // che nessuno strato di recupero guardava — vedi `crawlerFixDecision` (#5514).
  const crawlerFix = rescueSafe ? allFix.filter(isCrawlerRescueCandidate) : [];

  // Una route diretta puo' diventare invalida dopo l'applicazione di un pin o di
  // un defer tecnico. Rileggo titolo/label/data, claim e PR prima di togliere
  // solo `agent:fix`: issue e pin restano aperti, e lo stato ambiguo non muta.
  let staleDirectFixesRemoved = 0;
  let staleDirectFixesPreviewed = 0;
  for (const iss of staleDirectFixes) {
    if (!budget.take(`#${iss.number} (dequeue direct fix pinned)`, ITEM_COST_MS)) break;
    const live = DRY
      ? { title: iss.title, labels: iss.labels, updatedAt: iss.updatedAt }
      : liveIssueForDirectRoute(iss.number);
    if (!live || !isStaleDirectFixRouteCandidate({ ...iss, title: live.title, labels: live.labels })) {
      console.log(`PIN-ROUTE-SKIP #${iss.number}: routing live non piu' direct-fix non eleggibile o label illeggibili.`);
      continue;
    }
    const decision = staleDirectFixRouteDecision({ ...iss, title: live.title, labels: live.labels }, {
      inFlight: inflight,
      liveClaimAllowed: liveClaimAllowsMutation(iss.number),
      hasOpenPr: hasFixPR(iss.number, { failClosed: true }),
      settling: isSettlingPromotion({ outcome: null, ageMin: minutesSince(live.updatedAt), settleMin: SETTLE_MIN }),
    });
    if (decision.action !== 'dequeue') {
      console.log(`PIN-ROUTE-SKIP #${iss.number} (${decision.reason}) — routing lasciato intatto.`);
      continue;
    }
    if (DRY) {
      staleDirectFixesPreviewed++;
      console.log(`[dry] PIN-ROUTE-RECONCILE #${iss.number}: rimuoverei agent:fix; issue e pin restano aperti.`);
      continue;
    }
    const note = `📌 **Pre-flight drainer (zero-Claude): routing diretto non piu' valido.** La classificazione corrente restituisce \`route=none\`; rimuovo solo \`agent:fix\`. La issue e i pin restano aperti.\n\n<!-- FIX_OUTCOME: revenue-tracker-manual -->`;
    if (!commentIssue(iss.number, note)) continue;
    if (!editChecked(iss.number, { remove: [LBL_FIX] })) continue;
    staleDirectFixesRemoved++;
    console.log(`PIN-ROUTE-RECONCILE #${iss.number} (route=none) — "${iss.title?.slice(0, 50)}"`);
  }
  if (staleDirectFixes.length > 0) {
    const outcome = DRY
      ? `stale_direct_fix_routes_would_remove=${staleDirectFixesPreviewed}/${staleDirectFixes.length}`
      : `stale_direct_fix_routes_removed=${staleDirectFixesRemoved}/${staleDirectFixes.length}`;
    console.log(outcome);
  }

  // Promozioni "in assestamento": un agent:fix follow-up giovane e senza PR ha
  // la run viva OPPURE non ancora registrata in `gh run list` (latenza
  // queue→listing di alcuni secondi). In entrambi i casi lo slot issue-fix è
  // logicamente occupato anche se inFlightFixCount()==0 (vedi guard al DRAIN).
  let settlingPromotions = 0;
  // Finestra di quota aperta? Se una run è morta su 429 ha lasciato sulla issue
  // il beacon `<!-- QUOTA_RESETS_AT: <epoch> -->` con la scadenza dichiarata dal
  // server. Finché non è passata, promuovere QUALSIASI issue produce solo un
  // altro 429 identico: stessa quota, stessa risposta, ~5 minuti di slot
  // serializzato bruciati e tutta la coda ritardata. Misurato sulla finestra
  // 7gg 2026-07-29 → 08-05: 49 delle 61 run fallite (80%) sono cadute dentro
  // una finestra già aperta da un fallimento precedente; il 2026-07-31 sono
  // state 27 su 27 (100% di fallimenti in un giorno solo).
  //
  // La scansione copre `agent:fix` INTERO (non solo `stuckFix`) e le
  // `agent:fix-queued` toccate di recente, perché la quota è una risorsa
  // GLOBALE: il beacon può stare su una issue `crawler` (route diretto, esclusa
  // da `stuckFix`) o su una issue che il pre-flight `check-quota-backoff.mjs` ha
  // appena ri-accodato. Restringere lo sguardo alle sole queue-managed lascerebbe
  // proprio il buco che questo guard esiste per chiudere. Bounded per costo: una
  // `gh issue view` per candidato, cap QUOTA_SCAN_MAX, e si esce al primo beacon
  // attivo trovato.
  let quotaBackoffUntil = null;
  const quotaDecompScan = listIssues(LBL_DECOMP);
  const quotaQueuedScan = listIssues(LBL_QUEUED);
  const quotaScanComplete = allFixScan.complete === true
    && quotaDecompScan.complete === true
    && quotaQueuedScan.complete === true;
  const quotaScanPool = [
    ...allFix,
    // Anche le issue in decomposizione: una run di issue-decompose morta su 429
    // lascia lo stesso beacon QUOTA_RESETS_AT, e la quota è la stessa.
    ...completeRows(quotaDecompScan, 'quota-scan decompose'),
    ...completeRows(quotaQueuedScan, 'quota-scan queued')
      .filter((i) => !has(i, LBL_PARKED))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, QUOTA_SCAN_MAX),
  ];
  const quotaSeen = new Set();
  for (const iss of quotaScanPool) {
    if (quotaSeen.size >= QUOTA_SCAN_MAX) break;
    if (quotaSeen.has(iss.number)) continue;
    quotaSeen.add(iss.number);
    const r = quotaResetsAt(iss.number);
    if (r !== null && isBackoffActive(r)) { quotaBackoffUntil = r; break; }
  }
  if (quotaBackoffUntil !== null) {
    const when = new Date(quotaBackoffUntil * 1000).toISOString();
    if (CODEX_FALLBACK_MODE) {
      console.log(`QUOTA Claude attiva fino a ${when}, ma Codex fallback è abilitato — il drainer non congela la coda; ogni promozione prova il provider primario una sola volta.`);
    } else {
      console.log(`QUOTA BACKOFF attivo fino a ${when} — nessuna promozione e nessun tentativo consumato in questo tick.`);
    }
  }
  const quotaDecision = quotaPromotionDecision(quotaBackoffUntil, {
    nowSec: Math.floor(Date.now() / 1000),
    codexFallbackMode: CODEX_FALLBACK_MODE,
  });
  const quotaBlocksPromotions = quotaDecision.quotaBlocked || !quotaScanComplete;
  if (!quotaScanComplete) {
    console.log('::warning::quota-scan incompleta → nessuna promozione dipendente dal beacon in questo tick; retry al prossimo tick.');
  }

  // --- FAIRNESS DI QUOTA (peer repo, opt-in via env) --------------------------
  // La quota Claude è UNA per i due repo, e il beacon peer è a senso unico: il
  // corpus cede al sito, mai il contrario. Misurato (2026-08-21): il sito
  // consuma ogni finestra di reset (anche due consecutive nella stessa notte) e
  // il corpus è passato da 40 success/giorno a 1, con la coda ferma a 37.
  // Rimedio deterministico, zero-Claude: nelle ore UTC dichiarate in
  // FAIRNESS_HOURS_UTC (tipicamente l'ora dopo un reset di quota), se la coda
  // `agent:fix-queued` del peer supera FAIRNESS_PEER_QUEUE_MIN, QUESTO repo non
  // promuove (né fix né decompose) e lascia la finestra al peer. Rescue,
  // age-out, park e parent-close girano comunque: non consumano quota.
  // Env solo nel followup-drainer.yml del repo che deve cedere (il sito);
  // senza env il blocco è inerte — il file resta identical fra i due repo.
  let fairnessHold = false;
  {
    const fairnessPeer = process.env.FAIRNESS_PEER_REPO || '';
    const fairnessHours = String(process.env.FAIRNESS_HOURS_UTC || '');
    const currentHour = new Date().getUTCHours();
    if (fairnessPeer && !quotaBlocksPromotions && fairnessHours.trim()) {
      try {
        const pq = gh(['issue', 'list', '--repo', fairnessPeer, '--state', 'open', '--label', LBL_QUEUED, '--json', 'number', '--limit', '50']);
        const minQ = intFromEnv('FAIRNESS_PEER_QUEUE_MIN', 10);
        const fairness = quotaFloorFairnessDecision({
          nowHour: currentHour,
          reservedHours: fairnessHours,
          peerQueue: Array.isArray(pq) ? pq.length : null,
          peerQueueMin: minQ,
        });
        if (!fairness.ok || fairness.hold) {
          fairnessHold = true;
          console.log(`FAIRNESS: ora UTC ${currentHour} riservata al peer ${fairnessPeer} (${fairness.reason}) → nessuna promozione (fix né decompose) in questo tick.`);
        }
      } catch (error) {
        fairnessHold = true;
        console.log(`::warning::FAIRNESS: coda peer non leggibile (${String(error).slice(0, 160)}) → fail-closed, nessuna promozione in questa finestra.`);
      }
    }
  }

  for (const iss of stuckFix) {
    // Il rescue MUTA le label (re-queue/park). Fermarsi qui è sicuro: nessuna
    // issue non ancora esaminata è stata toccata, e il prossimo tick ricalcola
    // l'intero insieme da GitHub — non c'è cursore da riprendere.
    if (!budget.take(`#${iss.number} (rescue)`, ITEM_COST_MS)) break;
    const ageMin = minutesSince(iss.updatedAt);
    const hasPR = hasFixPR(iss.number);
    if (hasPR) continue;   // ha PR → run completata con successo, non orfano né settling
    // Da qui: agent:fix SENZA PR. inFlightFixCount() in cima ha già garantito
    // che NESSUNA run è queued/in_progress, quindi questo non è un fix che gira:
    // o è appena stato promosso e la run non è ancora visibile (≤SETTLE_MIN →
    // assestamento, blocca il drain di 1 tick), o è un fix già COMPLETATO senza
    // PR (fallito/skip). Quest'ultimo NON deve bloccare il drain (era il bug del
    // settling a 30min): lo lasciamo all'orphan-rescue quando supera i 30min.
    // `outcome` va calcolato PRIMA del check settling: un commento FIX_OUTCOME
    // bumpa `updatedAt` esattamente come una promozione fresca, quindi age da
    // solo non distingue "appena promosso, run non ancora visibile" da "appena
    // CONCLUSO (fallito) con verdetto già postato". Senza `outcome === null` nel
    // guard, un fix appena fallito veniva riclassificato come settling e
    // rinviava l'intero drain di un tick a vuoto (bug osservato 2026-07-05:
    // #3578 max-turns con commento a 16:35:59 → il drain di 16:36 lo conta come
    // settling e rinvia la promozione del prossimo candidato in coda).
    // Entry e non solo il codice: il ramo DELIVERED ha bisogno del TIMESTAMP del
    // marker per scoparlo alla run corrente — il marker e' uno stato PERSISTENTE
    // della issue e sopravvive a ogni run successiva.
    const outcomeEntry = latestFixOutcomeEntry(iss.number);
    const rawOutcome = outcomeEntry.outcome;
    // Anche il rescue queue-managed deve scartare i marker persistenti della
    // promozione precedente: una nuova label `agent:fix` può infatti lasciare
    // il vecchio `max-turns` visibile mentre la run corrente non ha ancora
    // scritto il proprio marker.
    const promotion = !hasPR && rawOutcome !== null
      ? fixPromotion(iss.number)
      : { at: null, byDrainer: false };
    const outcome = outcomeForCurrentPromotion({
      outcome: rawOutcome,
      outcomeAt: outcomeEntry.at,
      promotedAt: promotion.at,
    });
    if (isSettlingPromotion({ outcome, ageMin, settleMin: SETTLE_MIN })) { settlingPromotions++; continue; } // registrazione run
    if (ageMin < ORPHAN_MIN_AGE_MIN) continue; // fix finito senza PR ma non ancora orfano → non bloccare il drain
    // Un branch `fix/issue-N` avanti a main è un checkpoint WIP reale, non una
    // run vuota. Prima del checkpoint deterministico questo lavoro restava
    // invisibile; ora il rescue deve riaccodarlo in modo resume-aware anche se
    // il vecchio marker è `max-turns` e l'issue è già `from-decompose`.
    const mergedAt = outcome === 'pr-created' ? mergedFixPrAt(iss.number) : null;
    const recoverable = outcome === null || outcome === 'max-turns'
      || (outcome === 'pr-created' && mergedAt === null)
      ? recoverableFixBranch(iss.number)
      : null;
    if (recoverable?.state === 'unknown') {
      console.log(`::warning::RESCUE-SKIP #${iss.number}: confronto ${recoverable.branch} con main non verificabile → nessuna mutazione, resta agent:fix.`);
      continue;
    }
    const recoverableDecision = recoverableFixDecision({
      outcome,
      hasBranchWork: recoverable?.state === 'live',
      hasMergedFix: mergedAt !== null,
      attempt: attemptOf(iss),
      quotaBackoffActive: quotaBlocksPromotions,
    });
    if (recoverableDecision.action === 'hold-quota') {
      console.log(`HOLD #${iss.number} (${recoverableDecision.reason}, branch ${recoverable?.branch} ahead=${recoverable?.aheadBy}) → resta agent:fix come beacon`);
      continue;
    }
    if (recoverableDecision.action === 'requeue' || recoverableDecision.action === 'park-attempts') {
      const previousAttempt = attemptOf(iss);
      const previousLabel = previousAttempt ? `fu-attempt:${previousAttempt}` : null;
      if (recoverableDecision.action === 'park-attempts') {
        console.log(`PARK #${iss.number} (${recoverableDecision.reason}, branch ${recoverable?.branch} ahead=${recoverable?.aheadBy}) → fu-parked + ${LBL_AUTOMATION_DEFERRED}`);
        deferAutomationIssue(iss.number, {
          add: [LBL_PARKED, `fu-attempt:${recoverableDecision.nextAttempt}`],
          remove: [LBL_FIX, LBL_QUEUED, previousLabel].filter(Boolean),
        });
      } else {
        console.log(`RE-QUEUE #${iss.number} (${recoverableDecision.reason}, branch ${recoverable?.branch} ahead=${recoverable?.aheadBy}) → resume-aware retry`);
        edit(iss.number, {
          add: [LBL_QUEUED, `fu-attempt:${recoverableDecision.nextAttempt}`],
          remove: [LBL_FIX, previousLabel].filter(Boolean),
        });
      }
      continue;
    }
    // vecchio + nessuna PR → orfano. Ma «nessuna PR» ha due cause diverse:
    // (a) run morta/crashata (nessun verdetto) → ri-tentabile; (b) ABORT pulita
    // del fixer con verdetto deterministico-non-ri-tentabile (no-root-cause,
    // blocked-*, …) → re-queue inutile, riprodurrebbe lo stesso esito bruciando
    // quota (root cause #1478). Distingui via l'ultimo marker FIX_OUTCOME: se è
    // NON_RETRYABLE → park SUBITO senza consumare i tentativi residui (nessuna
    // perdita: resta aperto, ri-triabile a mano se il contesto cambia).
    // ZERO-WORK (429): la run non ha letto la issue — 0 turni, $0. Non è né un
    // verdetto fermo (→ park) né una run crashata a metà lavoro (→ tentativo
    // consumato): la issue è INTATTA. Due comportamenti, entrambi necessari:
    //  • finestra ANCORA aperta → non toccare nulla. Lasciare `agent:fix` fa sì
    //    che questa issue resti il beacon del backoff per i tick successivi, e
    //    il guard al DRAIN sotto impedisce di promuovere qualcun altro contro la
    //    stessa quota esaurita. Nessuna label cambiata = nessun re-trigger.
    //  • finestra CHIUSA → ri-accoda **senza incrementare `fu-attempt`**. Era
    //    esattamente il bump di quel contatore a portare a `fu-parked` (e da lì
    //    all'age-out close) issue mai lette da nessun agent (#5008 #5004 #5001
    //    #4974). Un tentativo si consuma quando l'agent PROVA, non quando la
    //    quota gliel'ha impedito.
    if (outcome && ZERO_WORK.has(outcome)) {
      if (quotaBlocksPromotions) {
        console.log(`HOLD #${iss.number} (${outcome}, finestra quota ancora aperta) → resta agent:fix come beacon, nessun tentativo consumato`);
        continue;
      }
      console.log(`RE-QUEUE #${iss.number} (${outcome}, finestra quota chiusa) → tentativo NON consumato (la run non ha mai letto la issue)`);
      edit(iss.number, { add: [LBL_QUEUED], remove: [LBL_FIX] });
      continue;
    }
    // OVERLAP DICHIARATO (vedi `overlapSkipBlocker`): aspettare una PR attiva
    // non è un tentativo fallito. Il drain trattiene la issue finché la PR resta
    // in volo; PR non nominata, illeggibile o già ferma → ramo età-tentativi.
    if (outcome === 'overlap-skip') {
      const blocker = overlapSkipBlocker(issueComments(iss.number) || []);
      if (blocker !== null && overlapBlockerActive(readOverlapBlocker(blocker))) {
        console.log(`RE-QUEUE #${iss.number} (overlap-skip sulla PR #${blocker}, ancora in volo) → tentativo NON consumato, il drain la trattiene finché #${blocker} è attiva`);
        edit(iss.number, { add: [LBL_QUEUED], remove: [LBL_FIX] });
        continue;
      }
    }
    if (outcome && NON_RETRYABLE.has(outcome)) {
      // Bucket giornaliero con il verdetto gia' scritto sull'item: di norma
      // `route-already-fixed.mjs` lo ha gia' rimesso in coda, e qui arriva solo
      // se quella edit delle label e' fallita. Niente park dell'intera issue:
      // si prosegue verso il ramo età-tentativi qui sotto, che ri-accoda
      // consumando un tentativo (MAX_ATTEMPTS invariato, bound conservato).
      if (!rescueVerdictCovered(iss, outcome)) {
        console.log(`PARK #${iss.number} (esito non-ri-tentabile: ${outcome}) → no re-queue, evito run identica`);
        edit(iss.number, { add: [LBL_PARKED], remove: [LBL_FIX, LBL_QUEUED] });
        continue;
      }
    }
    if (outcome && DELIVERED.has(outcome)) {
      // Run conclusa CON una PR, e quella PR è stata MERGIATA in questo ciclo.
      // La issue è ancora aperta perché la PR ha usato `Refs` e non `Closes`:
      // aggregata (un item per ciclo) o `awaiting-production-proof`. Il ciclo
      // successivo è legittimo — è il modo in cui un'aggregata converge — ma
      // NON deve costare un tentativo: `fu-attempt` conta i fallimenti, e tre
      // consegne riuscite parcheggiavano la issue (#733, due merge e
      // `fu-attempt:2`).
      //
      // Le tre condizioni di `isDeliveredThisRun` sono ciò che tiene il ramo
      // legato alla run corrente invece che allo stato persistente della
      // issue: senza, un `pr-created` del ciclo precedente renderebbe gratuita
      // ogni run morta successiva (il contatore non salirebbe mai più) e una
      // PR chiusa SENZA merge otterrebbe il re-queue di una consegna che non
      // c'è stata. Se manca anche solo una, si prosegue verso i rami sotto,
      // che il tentativo lo consumano — cioè il comportamento bounded di prima.
      const mergedAt = mergedFixPrAt(iss.number);
      if (isDeliveredThisRun({
        outcome,
        outcomeAt: outcomeEntry.at,
        mergedAt,
        promotedAt: promotion.at,
      })) {
        console.log(`RE-QUEUE #${iss.number} (${outcome}, PR fix mergiata in questo ciclo) → tentativo NON consumato (la run ha consegnato)`);
        edit(iss.number, { add: [LBL_QUEUED], remove: [LBL_FIX] });
        continue;
      }
      // Il fail-closed qui sotto è corretto, ma quando a spostare `promotedAt`
      // dopo la consegna è stato un writer CONCORRENTE di `agent:fix`
      // (triage-sweep, recycle-stale-prs) il sintomo di #733 rientra senza che
      // nessuno se ne accorga: un warning è ciò che lo rende misurabile invece
      // che silenzioso.
      if (isConcurrentRepromotion({ outcome, outcomeAt: outcomeEntry.at, mergedAt, promotion })) {
        console.log(`::warning::#${iss.number}: consegna reale (${outcome} + merge) letta come run morta — \`${LBL_FIX}\` ri-applicata da un writer concorrente (triage-sweep / recycle-stale-prs) DOPO il merge → tentativo consumato (fail-closed, #973)`);
      }
      console.log(`#${iss.number}: marker ${outcome} NON scopato alla run corrente (marker stantio o nessun merge di questo ciclo) → rescue normale, tentativo consumato`);
    }
    // error_max_turns = turn-budget esaurito in modo DETERMINISTICO: ri-tentare
    // lo stesso item lo riproduce a parità di turni. Con il circuit-breaker
    // (is_aggregate un item alla volta) e il cap alzato (50 turni high / 40 normal),
    // chi esaurisce il budget al primo colpo è genuinamente too-large — il retry
    // non lo salva. Park + automation-deferred SUBITO: 1 attempt invece di 2 (#2052).
    // Marker `max-turns` emesso da issue-fix.yml SOLO sul subtype error_max_turns
    // (i fail transienti hanno altro subtype → restano ri-tentabili: nessuna
    // falsa escalation). Boundary: già fissato dal too-large-escalation pass
    // (reparkGen≥1, 0 PR) — questa path abbrevia il percorso al primo colpo.
    if (outcome === 'max-turns') {
      // error_max_turns è deterministico sul turn-budget: ri-tentare TAL QUALE
      // riproduce l'esito. Ma da quando esiste lo stadio di decomposizione, la
      // risposta giusta non è più l'uscita dal ciclo (`automation-deferred`,
      // 47 issue accumulate al 2026-08-21): è lo scorporo in unità che nel
      // budget ci stanno. Il run bruciato resta bruciato; il prossimo lavora
      // su sub-issue con scheda, dove il fixer ha la resa più alta (misurato:
      // le fix piccole/medie mergiano, le too-large muoiono a max-turns).
      if (DECOMPOSE_ENABLED && isDecomposeEligible(iss)) {
        console.log(`DECOMPOSE-ROUTE #${iss.number} (error_max_turns al 1° attempt = too-large deterministico) → agent:decompose-queued`);
        routeToDecompose(iss.number, {
          remove: [LBL_FIX, LBL_QUEUED],
          note: `🧩 **max-turns → decomposizione**: il fixer ha esaurito il turn-budget senza produrre una PR (esito deterministico: la issue non sta in un run). Instradata allo stadio di decomposizione (\`agent:decompose-queued\`): un run planner la scorporerà in sub-issue atomiche con scheda verificabile. Il ciclo chiuderà questa issue quando tutte le sub-issue saranno chiuse.`,
        });
        continue;
      }
      console.log(`PARK #${iss.number} → ${LBL_AUTOMATION_DEFERRED} (error_max_turns, non eleggibile alla decomposizione: già decomposta o figlia di una decomposizione)`);
      deferAutomationIssue(iss.number, { add: [LBL_PARKED], remove: [LBL_FIX, LBL_QUEUED] });
      continue;
    }
    // rescue/park per età-tentativi (run davvero morta, nessun verdetto)
    const attempt = attemptOf(iss) + 1;
    const prevAttemptLabel = attemptOf(iss) ? `fu-attempt:${attemptOf(iss)}` : null;
    if (attempt >= MAX_ATTEMPTS) {
      console.log(`PARK #${iss.number} (attempt ${attempt} >= ${MAX_ATTEMPTS})`);
      edit(iss.number, {
        add: [LBL_PARKED, `fu-attempt:${attempt}`],
        remove: [LBL_FIX, LBL_QUEUED, prevAttemptLabel].filter(Boolean),
      });
    } else {
      console.log(`RE-QUEUE #${iss.number} (orfano, attempt ${attempt})`);
      edit(iss.number, {
        add: [LBL_QUEUED, `fu-attempt:${attempt}`],
        remove: [LBL_FIX, prevAttemptLabel].filter(Boolean),
      });
    }
  }

  // --- CRAWLER RESCUE + PARK (non-queue-managed, escalation #5514) ------------
  // Il gemello di `stuckFix` per l'unica categoria che il filtro `isQueueManaged`
  // esclude. La decisione è tutta in `crawlerFixDecision` (pura, testata); qui
  // resta solo l'I/O. Gira DOPO il gate dello slot per due ragioni:
  //  • il ri-arma toglie `agent:fix`: farlo a slot occupato significherebbe
  //    poter yankare la label da una run VIVA (una run in corso non lascia
  //    marker finché non finisce → `outcome === null` → sembrerebbe un orfano);
  //  • un crawler appena promosso deve contare in `settlingPromotions`, o il
  //    DRAIN promuove un secondo candidato mentre la sua run non è ancora
  //    visibile → due pending → sfratto. È lo stesso incidente del 2026-08-08,
  //    dove la sesta run cancellata alle 09:02 NON era un crawler.
  for (const iss of crawlerFix) {
    const hasPR = hasFixPR(iss.number);
    const entry = hasPR ? { outcome: null, at: null } : latestFixOutcomeEntry(iss.number);
    const rawOutcome = entry.outcome;
    const ageMin = minutesSince(iss.updatedAt);
    // La promotione va letta anche per i verdetti non DELIVERED: un vecchio
    // `max-turns` persistente non deve prevalere su un nuovo riarmo.
    const promotion = !hasPR && rawOutcome !== null
      ? fixPromotion(iss.number)
      : { at: null, byDrainer: false };
    const outcome = outcomeForCurrentPromotion({
      outcome: rawOutcome,
      outcomeAt: entry.at,
      promotedAt: promotion.at,
    });
    const delivered = rawOutcome !== null && DELIVERED.has(rawOutcome);
    const mergedAt = delivered ? mergedFixPrAt(iss.number) : null;
    const recoverableBranch = (outcome === 'max-turns'
      || (outcome === null && ageMin >= ORPHAN_MIN_AGE_MIN)
      || (outcome === 'pr-created' && mergedAt === null))
      ? recoverableFixBranch(iss.number)
      : null;
    if (recoverableBranch?.state === 'unknown') {
      console.log(`::warning::CRAWLER-SKIP #${iss.number}: confronto ${recoverableBranch.branch} con main non verificabile → nessuna mutazione, resta agent:fix.`);
      continue;
    }
    const attempt = attemptOf(iss);
    const prevAttemptLabel = attempt ? `fu-attempt:${attempt}` : null;
    // La seconda lettura (`fixPromotion`) è necessaria per scartare marker
    // persistenti anche quando l'esito è un verdetto terminale, non solo per
    // qualificare il ramo DELIVERED.
    // Gemello del warning del rescue queue-managed: stessa causa (writer
    // concorrente di `agent:fix`), stesso fail-closed, stesso bisogno di non
    // essere silenzioso.
    if (isConcurrentRepromotion({ outcome: rawOutcome, outcomeAt: entry.at, mergedAt, promotion })) {
      console.log(`::warning::#${iss.number}: consegna reale (${rawOutcome} + merge) letta come run morta — \`${LBL_FIX}\` ri-applicata da un writer concorrente (triage-sweep / recycle-stale-prs) DOPO il merge → tentativo consumato (fail-closed)`);
    }
    const d = crawlerFixDecision({
      outcome,
      outcomeAt: outcome === null ? null : entry.at,
      mergedAt,
      promotedAt: promotion.at,
      ageMin,
      attempt,
      hasPR,
      hasBranchWork: recoverableBranch?.state === 'live',
      quotaBackoffActive: quotaBlocksPromotions,
      decomposeEligible: DECOMPOSE_ENABLED && isDecomposeEligible(iss),
    });
    const tag = `#${iss.number} — "${iss.title?.slice(0, 50)}"`;
    if (d.action === 'skip') continue;
    if (d.action === 'settling') { settlingPromotions++; continue; }
    if (d.action === 'hold-quota') {
      console.log(`HOLD CRAWLER ${tag} (${d.reason}) → resta agent:fix come beacon, nessun tentativo consumato`);
      continue;
    }
    if (d.action === 'requeue-delivered') {
      console.log(`RE-QUEUE CRAWLER ${tag} (${d.reason}) → agent:fix-queued, tentativo NON consumato`);
      edit(iss.number, { add: [LBL_QUEUED], remove: [LBL_FIX] });
      continue;
    }
    if (d.action === 'requeue-zero-work') {
      console.log(`RE-ARM CRAWLER ${tag} (${d.reason}) → agent:fix-queued, il DRAIN lo ripromuove a slot libero`);
      edit(iss.number, { add: [LBL_QUEUED, 'fu-prio:high'], remove: [LBL_FIX] });
      continue;
    }
    if (d.action === 'decompose') {
      console.log(`DECOMPOSE-ROUTE CRAWLER ${tag} (${d.reason}) → ${LBL_DECOMP_QUEUED}`);
      routeToDecompose(iss.number, {
        remove: [LBL_FIX, LBL_QUEUED],
        note: `🧩 **max-turns → decomposizione**: il fixer ha esaurito il turn-budget senza produrre una PR (esito deterministico: la issue non sta in un run). Instradata allo stadio di decomposizione (\`agent:decompose-queued\`): un run planner la scorporerà in sub-issue atomiche con scheda verificabile. Il ciclo chiuderà questa issue quando tutte le sub-issue saranno chiuse.`,
      });
      continue;
    }
    if (d.action === 'requeue') {
      console.log(`RE-ARM CRAWLER ${tag} (${d.reason}) → agent:fix-queued + fu-attempt:${d.nextAttempt}`);
      edit(iss.number, {
        add: [LBL_QUEUED, 'fu-prio:high', `fu-attempt:${d.nextAttempt}`],
        remove: [LBL_FIX, prevAttemptLabel].filter(Boolean),
      });
      continue;
    }
    // park-max-turns | park-verdict | park-attempts → stato terminale VISIBILE.
    // `automation-deferred` e non solo `fu-parked`: i crawler non passano dal
    // parked-retry (filtra su `isQueueManaged`) né dall'age-out close (idem),
    // quindi `fu-parked` da solo sarebbe uno stato che non guarda nessuno. Il
    // contatore dei tentativi resta sulla issue come tracciato forense; solo il
    // park al tetto lo aggiorna (prev → next).
    const bumped = d.action === 'park-attempts';
    console.log(`PARK CRAWLER ${tag} (${d.reason}) → fu-parked + ${LBL_AUTOMATION_DEFERRED}`);
    deferAutomationIssue(iss.number, {
      add: [LBL_PARKED, ...(bumped ? [`fu-attempt:${d.nextAttempt}`] : [])],
      remove: [LBL_FIX, ...(bumped ? [prevAttemptLabel] : [])].filter(Boolean),
    });
  }

  // --- DECOMPOSE-RESCUE + DECOMPOSE-DRAIN -------------------------------------
  // Lo stadio di decomposizione ha slot proprio (`concurrency: issue-decompose`)
  // ma condivide la quota Claude: per questo sta QUI, dopo il gate dello slot
  // issue-fix e la scansione del beacon — promuovere un decompose mentre un fix
  // gira raddoppierebbe il ritmo di consumo della quota, che è LA risorsa
  // scarsa. Serializzare (al più un run Claude del ciclo alla volta) è voluto.
  //
  // RESCUE: una run issue-decompose morta (sfratto in coda concurrency, crash,
  // 429) lascia `agent:decompose` senza esito né figlie — lo stesso stato
  // orfano di `agent:fix` (#5514). Ri-arma UNA volta (`decompose-retried`),
  // alla seconda morte park+automation-deferred: bounded, niente loop. Il guard
  // `inFlightDecomposeCount()==0` impedisce di yankare la label da una run VIVA.
  if (DECOMPOSE_ENABLED && !quotaBlocksPromotions) {
    const decompInFlight = inFlightDecomposeCount();
    if (decompInFlight === 0) {
      // Il RESCUE gira anche sotto fairness-hold: non consuma quota (sole
      // mutazioni di label) e trattenerlo contraddirebbe l'invariante
      // dichiarato al blocco FAIRNESS più su («rescue, age-out, park e
      // parent-close girano comunque»). Resta invece dentro il gate di QUOTA:
      // una issue `agent:decompose` morta su 429 è il portatore del beacon
      // (quotaScanPool la include), e ri-accodarla durante la finestra
      // toglierebbe la label su cui il beacon viene cercato.
      const decomposing = completeRows(listIssues(LBL_DECOMP), 'decompose-rescue');
      for (const iss of decomposing) {
        if (hasActiveAgentClaim(iss)) {
          console.log(`CLAIM-SKIP #${iss.number} (agent claim presente: ${names(iss).filter((name) => [LBL_IN_PROGRESS, LBL_LOCAL, LBL_REMOTE].includes(name)).join(', ') || 'stato claim incompleto'}) → lascio intatta la decomposizione della flotta locale/remota`);
          continue;
        }
        if (!budget.take(`#${iss.number} (decompose-rescue)`, ITEM_COST_MS)) break;
        const ageMin = minutesSince(iss.updatedAt);
        if (ageMin < ORPHAN_MIN_AGE_MIN) continue; // run appena partita/registrata → aspetta
        if (has(iss, LBL_DECOMP_RETRIED)) {
          console.log(`PARK DECOMPOSE #${iss.number} (seconda run morta senza esito) → fu-parked + ${LBL_AUTOMATION_DEFERRED}`);
          deferAutomationIssue(iss.number, { add: [LBL_PARKED], remove: [LBL_DECOMP] });
          continue;
        }
        console.log(`RE-ARM DECOMPOSE #${iss.number} (run morta senza esito) → agent:decompose-queued + decompose-retried`);
        edit(iss.number, { add: [LBL_DECOMP_QUEUED, LBL_DECOMP_RETRIED], remove: [LBL_DECOMP] });
      }
      // La PROMOZIONE invece onora la finestra riservata al peer.
      if (fairnessHold) {
        console.log('decompose: promozione trattenuta (finestra fairness del peer) — il rescue sopra è comunque girato.');
      } else {
        // DRAIN decompose: 1 promozione per tick, e SOLO se nessuna promozione
        // recente sta ancora "assestando" (label `agent:decompose` fresca la cui
        // run non è ancora visibile in `gh run list` — stessa race-visibilità del
        // settling di issue-fix, #1339). Le label vecchie le ha già smaltite il
        // rescue sopra (re-queue o park); qui restano solo le fresche, che
        // bloccano il tick per non creare due pending nello stesso gruppo.
        const settling = decomposing.filter((i) => minutesSince(i.updatedAt) < ORPHAN_MIN_AGE_MIN);
        if (settling.length) {
          console.log(`decompose: promozione in assestamento (${settling.map((i) => `#${i.number}`).join(', ')}) → nessuna promozione decompose in questo tick.`);
        } else {
          const dq = completeRows(listIssues(LBL_DECOMP_QUEUED), 'decompose-drain')
            .filter((i) => !has(i, LBL_PARKED))
            .filter((i) => !has(i, LBL_AUTOMATION_DEFERRED))
            .filter((i) => !hasActiveAgentClaim(i))
            .sort((a, b) => prioRank(a) - prioRank(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
          if (dq.length && budget.take(`#${dq[0].number} (decompose-drain)`, ITEM_COST_MS)) {
            if (!liveClaimAllowsMutation(dq[0].number)) {
              console.log(`DECOMPOSE-SKIP #${dq[0].number}: claim live/non leggibile → nessuna promozione.`);
            } else if (decomposeStallBlocks(dq[0])) {
              console.log(`DECOMPOSE-SKIP #${dq[0].number}: reservation circuit-breaker attivo → issue parcheggiata o trattenuta.`);
            } else {
              console.log(`PROMUOVO DECOMPOSE #${dq[0].number} (${has(dq[0], 'fu-prio:high') ? 'high' : 'low'}) → ${LBL_DECOMP} — "${dq[0].title?.slice(0, 50)}"`);
              edit(dq[0].number, { add: [LBL_DECOMP], remove: [LBL_DECOMP_QUEUED] });
            }
          }
        }
      }
    } else if (decompInFlight !== Number.POSITIVE_INFINITY) {
      console.log(`decompose in volo (${decompInFlight}) → nessun rescue/promozione decompose in questo tick.`);
    }
  }

  // --- DRAIN: promuovi queued a agent:fix fino al cap (slot verificati liberi) -
  // Guard QUOTA (misurato 2026-08-05): lo slot può essere libero e la coda piena
  // e comunque promuovere è dannoso, perché il collo di bottiglia non è lo slot
  // ma la quota Max condivisa. Con la finestra 429 aperta, ogni promozione è una
  // run da ~5 minuti che muore al primo turno senza leggere la issue, occupa lo
  // slot serializzato e ritarda tutte le altre — ed è per giunta la stessa quota
  // dell'uso interattivo del proprietario. Il `resetsAt` del payload rende la
  // condizione DETERMINISTICA, non un'euristica: si aspetta la scadenza
  // dichiarata dal server. Il beacon resta sulla issue in `agent:fix`, quindi il
  // tick successivo lo rilegge senza bisogno di alcuno store esterno.
  if (quotaBlocksPromotions) {
    if (!quotaScanComplete) {
      console.log('DRAIN sospeso: quota-scan incompleta → nessuna promozione in questo tick; retry al prossimo tick.');
      return;
    }
    const mins = Math.max(1, Math.round((quotaBackoffUntil - Math.floor(Date.now() / 1000)) / 60));
    console.log(`DRAIN sospeso: quota Claude esaurita per altri ~${mins} min (reset ${new Date(quotaBackoffUntil * 1000).toISOString()}). Nessuna promozione — evito run che morirebbero a turno 1.`);
    return;
  }
  // Guard race-visibilità-run (#1339 item 2): `gh run list` può ancora non
  // mostrare come `queued` la run di una promozione appena fatta (latenza di
  // registrazione). In quella finestra inFlightFixCount()==0 ma lo slot NON è
  // libero: promuovere un secondo → due pending → con cancel-in-progress:false
  // la precedente viene cancellata-in-coda → supersession/starvation, proprio la
  // regressione che il drainer esiste per eliminare. Riusa l'euristica d'età del
  // rescue: se esiste una promozione in assestamento, rinvia il drain di un tick
  // (cron ~20min; al più un giro di ritardo, mai una doppia-promozione).
  if (settlingPromotions > 0) {
    console.log(`promozione in assestamento (settling=${settlingPromotions}, run non ancora visibile) → drain rinviato per evitare doppia-promozione/supersession.`);
    return;
  }
  // Finestra riservata al peer (vedi FAIRNESS più su): il log è già stato
  // stampato al momento della decisione, qui si onora e basta.
  if (fairnessHold) return;

  let queued = completeRows(listIssues(LBL_QUEUED), 'drain')
    .filter((i) => !has(i, LBL_PARKED) && !isDecomposedParent(i) && !hasActiveAgentClaim(i))
    .sort((a, b) => prioRank(a) - prioRank(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!queued.length) { console.log('coda vuota → niente da promuovere.'); return; }

  // Equità dello slot: misura solo la finestra della stessa priorità e solo su
  // una coda completa. Se la deadline non copre l'intera finestra, la coda
  // resta nell'ordine originario e il rinvio è dichiarato.
  const fairWindow = slotFairnessWindow(queued);
  if (fairWindow.length) {
    if (budget.canAfford(fairWindow.length * COMMENT_SCAN_COST_MS)) {
      const promotedAtBy = new Map();
      let measured = true;
      for (const iss of fairWindow) {
        if (!budget.take(`#${iss.number} (slot-fairness)`, COMMENT_SCAN_COST_MS)) {
          measured = false;
          break;
        }
        promotedAtBy.set(iss.number, fixPromotion(iss.number).at);
      }
      if (measured) queued = slotFairnessOrder(queued, promotedAtBy);
      else console.log(`equità slot: budget insufficiente durante la misura (${fairWindow.length} candidati) → nessuna rotazione in questo tick (no silent cap).`);
    } else {
      console.log(`equità slot: budget insufficiente per misurare la finestra (${fairWindow.length} candidati) → nessuna rotazione in questo tick (no silent cap).`);
    }
  }

  // The issue-fix preflight reuses the reservation written here. The ledger is
  // read only after the queue is known to be non-empty, so a temporary GitHub
  // outage cannot affect rescue/age-out work or an idle drain. A bad ledger is
  // fail-closed for promotions: no label is changed until the shared floor can
  // be observed.
  const floorLedger = readQuotaFloorLedger({
    repo: REPO,
    ledgerIssue: QUOTA_FLOOR_LEDGER,
    nowSec: Math.floor(Date.now() / 1000),
    runJson: (args) => gh(args),
  });
  if (!floorLedger.ok) {
    console.log(`::warning::quota floor telemetry unavailable (${floorLedger.reason}) → nessuna promozione in questo tick.`);
    return;
  }
  if (!Number.isSafeInteger(QUOTA_FLOOR_TTL_SEC) || QUOTA_FLOOR_TTL_SEC <= 0) {
    console.log('::warning::quota floor lease TTL non valido → nessuna promozione in questo tick.');
    return;
  }
  console.log(`quota floor telemetry: active repair=${floorLedger.activeCounts.repair}, active issue-fix=${floorLedger.activeCounts['issue-fix']}`);

  const floorReservations = new Map();
  const reserveIssueFixFloor = (subject) => {
    const existingReservation = floorReservations.get(subject);
    if (existingReservation) return existingReservation;
    const decision = quotaFloorLeaseDecision(floorLedger, { kind: 'issue-fix', subject });
    if (!decision.admit) return { ok: false, reason: decision.reason };
    const owner = decision.existing?.owner || quotaFloorLeaseOwner({
      kind: 'issue-fix',
      subject,
      runId: `drainer-${process.env.GITHUB_RUN_ID || 'local'}`,
      attempt: process.env.GITHUB_RUN_ATTEMPT || '1',
    });
    if (!decision.existing && !DRY) {
      const lease = acquireQuotaFloorLease({
        repo: REPO,
        ledgerIssue: QUOTA_FLOOR_LEDGER,
        kind: 'issue-fix',
        subject,
        owner,
        expiresAt: quotaFloorLeaseExpiry(Math.floor(Date.now() / 1000), QUOTA_FLOOR_TTL_SEC),
        runCommand: (args) => gh(args, { json: false }),
      });
      if (!lease.ok) return { ok: false, reason: lease.reason };
      floorLedger.activeLeases.push({
        kind: 'issue-fix', subject, owner, expiresAt: Infinity, released: false, commentId: lease.commentId,
      });
      floorReservations.set(subject, { ok: true, owner, existing: false, commentId: lease.commentId });
    }
    const reservation = floorReservations.get(subject)
      || { ok: true, owner, existing: !!decision.existing, commentId: decision.existing?.commentId ?? null };
    floorReservations.set(subject, reservation);
    if (DRY) console.log(`[dry] quota floor lease issue-fix ${subject} → ${owner}`);
    return reservation;
  };
  const releaseIssueFixFloor = (subject) => {
    const reservation = floorReservations.get(subject);
    if (!reservation || DRY || reservation.existing) return true;
    const released = releaseQuotaFloorLease({
      repo: REPO,
      owner: reservation.owner,
      commentId: reservation.commentId,
      runCommand: (args) => gh(args, { json: false }),
    });
    if (!released.ok) {
      console.log(`::error::${released.reason}`);
      return false;
    }
    floorReservations.delete(subject);
    return true;
  };

  let overlapSkipped = 0;
  let prFilesScan = null; // lazy: una snapshot completa per ciclo; gli errori restano fail-closed
  let dailyOpenPrScan = null; // complete/paginated scan; null means not needed yet

  // --- GROUPING (B19): pianifica prima, arma solo il leader ------------------
  // Il planner legge la stessa coda ma con i body. Un errore nella lettura è
  // fail-closed per il grouping: la coda singola sotto resta il fallback. Un
  // gruppo non sostituisce i pre-flight del drain; li anticipa solo per evitare
  // di mescolare un candidato non lavorabile con membri sani.
  const queuedNumbers = new Set(queued.map((i) => Number(i.number)));
  // `allFix` è stato letto prima del rescue, che può aver mutato le label:
  // rileggerlo qui evita di riusare un vettore stale per decidere se un gruppo
  // è già armato. Se la rilettura non è completa, il grouping resta disabilitato
  // e i candidati già marcati come membri vengono lasciati intatti.
  const activeGroupScan = listIssues(LBL_FIX);
  const activeGroupScanComplete = activeGroupScan.complete === true;
  const queuedGroupLabels = queued.some((issue) => names(issue).some((name) => ISSUE_GROUP_LABEL_RE.test(name)));
  const activeGroupLabels = activeGroupScanComplete
    && activeGroupScan.rows.some((issue) => names(issue).some((name) => ISSUE_GROUP_LABEL_RE.test(name)));
  const groupMutexNeeded = activeGroupLabels || queuedGroupLabels;
  const activeGroupPrScan = groupMutexNeeded ? loadOpenPrsForGroupMutex() : { ok: true, prs: [] };
  const activeGroupMutexComplete = !groupMutexNeeded || activeGroupPrScan.ok;
  const activeGroupEvidence = activeGroupScanComplete
    ? [...activeGroupScan.rows, ...queued]
    : [];
  const activeGroupDigestsSet = activeGroupScanComplete && activeGroupMutexComplete
    ? activeGroupDigests(activeGroupEvidence, activeGroupPrScan.prs, { repository: REPO })
    : new Set();
  const groupsByMember = new Map();
  const groupStates = new Map();
  const queuedWithBodiesScan = listIssuesWithBodies(LBL_QUEUED);
  const queuedWithBodies = queuedWithBodiesScan.complete === true ? queuedWithBodiesScan.rows : null;
  if (queuedWithBodies !== null && activeGroupScanComplete && activeGroupMutexComplete) {
    const groupable = queuedWithBodies
      .filter((i) => queuedNumbers.has(Number(i.number)))
      // A daily bucket is already an aggregate with its own one-item circuit
      // breaker; grouping it with another issue would authorize a multi-item PR.
      .filter((i) => !dailyBucketInfo(i.title || ''))
      .filter((i) => isIssueGroupable(i, { repository: REPO }))
      .sort((a, b) => prioRank(a) - prioRank(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const plannedGroups = groupIssueQueue(groupable, {
      maxSize: ISSUE_GROUP_MAX_SIZE,
      repository: REPO,
    });
    let active = 0;
    let planned = 0;
    for (const group of plannedGroups) {
      const digest = issueGroupDigest(group.key);
      if (digest && activeGroupDigestsSet.has(digest)) {
        active++;
        console.log(`GROUP-SKIP ${digest}: gruppo già armato in agent:fix, membri lasciati in coda fino all'esito della PR.`);
        continue;
      }

      // L'overlap è transitorio. Se un membro punta a un file già in una PR
      // aperta, non lo si forza nel gruppo: gli altri membri possono comunque
      // formare un gruppo omogeneo, mentre questo resta lavorabile singolarmente
      // al tick successivo.
      const safeMembers = [];
      for (const issue of group.issues) {
        const paths = extractCodePaths(`${issue.title || ''}\n${issue.body || ''}`);
        if (paths.length > 0) {
          if (prFilesScan === null) prFilesScan = loadOpenPrFilesMap();
          if (!prFilesScan.complete) {
            console.log(`::warning::GROUP-MEMBER-SKIP #${issue.number}: mappa PR aperte incompleta (${prFilesScan.reason}) → controllo overlap rinviato al prossimo tick.`);
            continue;
          }
          const overlap = findOverlapFile(paths, prFilesScan.map);
          if (overlap) {
            console.log(`GROUP-MEMBER-SKIP #${issue.number} (file \`${overlap.file}\` in-volo in PR #${overlap.prNumber}) → il gruppo non ingloba il membro transitorio`);
            continue;
          }
        }
        safeMembers.push(issue);
      }
      if (safeMembers.length < 2) continue;

      const safeGroup = { ...group, issues: safeMembers, size: safeMembers.length };
      const label = issueGroupLabel(safeGroup.key, safeMembers[0].number);
      if (!label) continue;
      groupStates.set(label, 'pending');
      for (const issue of safeMembers) groupsByMember.set(Number(issue.number), { ...safeGroup, label });
      planned++;
    }
    if (planned || active) {
      console.log(`issue grouping: ${planned} gruppo/i pianificato/i (2–${ISSUE_GROUP_MAX_SIZE} issue, chiave certa); ${active} già attivo/i.`);
    }
  }

  // Quante promozioni sono gia' state fatte in questo tick, e il tetto.
  // `promoteBudget` NON e' `freeSlots`: in `--dry-run` a slot pieni `freeSlots`
  // e' 0 ma la preview deve mostrare almeno un candidato — e' l'unico motivo
  // per cui la si lancia (#5524 item 2). Il `Math.max(1, …)` sta qui, con un
  // nome, invece di essere ripetuto inline dove andrebbe letto tre volte.
  const promoteBudget = Math.max(1, freeSlots);
  let promoted = 0;

  // Promuovi i candidati in coda fino a riempire gli slot, MA salta (parka)
  // quelli il cui fix è esclusivamente workflow-scoped (#1724): promuoverli brucerebbe ~1M token in
  // un run che il push GitHub-App bloccherebbe comunque (no scope `workflows`).
  // Park preemptivo = stesso esito del NON_RETRYABLE post-hoc, senza il run. Il
  // body serve solo per i candidati realmente considerati → fetch lazy, 1 alla volta.
  for (const cand of queued) {
    if (hasActiveAgentClaim(cand)) {
      console.log(`CLAIM-SKIP #${cand.number} (agent claim presente: ${names(cand).filter((name) => [LBL_IN_PROGRESS, LBL_LOCAL, LBL_REMOTE].includes(name)).join(', ') || 'stato claim incompleto'}) → lascio intatta la coda per la flotta locale/remota`);
      continue;
    }
    const plannedGroup = groupsByMember.get(Number(cand.number));
    const candidateGroupDigests = names(cand)
      .filter((name) => name.startsWith(ISSUE_GROUP_LABEL_PREFIX))
      .map(groupDigestFromLabel)
      .filter(Boolean);
    if (candidateGroupDigests.some((digest) => activeGroupDigestsSet.has(digest))) {
      console.log(`GROUP-SKIP #${cand.number}: membro di un gruppo già armato → nessuna promozione singola.`);
      continue;
    }
    if (!activeGroupScanComplete && candidateGroupDigests.length) {
      console.log(`GROUP-SKIP #${cand.number}: snapshot dei gruppi attivi incompleta → nessuna promozione singola del membro in questo tick.`);
      continue;
    }
    if (!activeGroupMutexComplete && candidateGroupDigests.length) {
      console.log(`GROUP-SKIP #${cand.number}: ownership PR dei gruppi non verificabile → nessuna promozione singola del membro in questo tick.`);
      continue;
    }
    if (plannedGroup) {
      const leaderNumber = Number(plannedGroup.issues[0]?.number);
      const state = groupStates.get(plannedGroup.label);
      if (Number(cand.number) !== leaderNumber && state !== 'failed') {
        console.log(`GROUP-SKIP #${cand.number}: leader #${leaderNumber} già gestito (${state || 'stato ignoto'}, ${plannedGroup.label}) → nessuna promozione singola.`);
        continue;
      }
      // Se il leader fallisce un pre-flight, `failed` lascia il membro al
      // flusso singolo già esistente. Se arriva alla promozione di gruppo, lo
      // stato passa a `promoted` e gli altri membri vengono saltati per questo
      // tick, senza creare run concorrenti. In ogni altro stato il leader è
      // ancora in attesa o il gruppo è stato abortito: non si crea un fixer
      // concorrente per un suo membro.
      if (Number(cand.number) === leaderNumber) groupStates.set(plannedGroup.label, 'failed');
    }

    // Valutare un candidato costa una `gh issue view` (body) e può finire in
    // comment+edit di park. Senza tempo per la coppia si esce: la coda resta
    // intatta e il tick successivo riparte dallo stesso primo candidato.
    if (!budget.take(`#${cand.number} (drain)`, ITEM_COST_MS)) break;

    // Check: pin fuori dal ciclo (`FIXER_EXEMPT_LABELS`, #7648) — label-only,
    // nessuna chiamata gh extra. `classifyIssue` non le instrada PIÙ, ma quelle
    // già in coda quando il pin è stato messo (o messo dopo l'accodamento) ci
    // resterebbero per sempre: la coda si legge per label, non si ri-classifica.
    // Eccezione bounded L11: `agent:no-age-out` conserva la durata del tracker,
    // mentre `operations-audit` + `agent:fix-queued` senza review è la prova
    // esplicita che l'errore va nel normale issue→PR. Un warning-only con una
    // vecchia queue label resta comunque pinnato e viene disaccodato.
    // Le disaccodo invece di parcheggiarle — `fu-parked` significa «lavoro
    // sospeso», e un tracker su causa esterna non è lavoro sospeso: è una
    // condizione da osservare. Senza `agent:fix-queued` esce da qui e da ogni
    // stadio del drainer, e resta aperta come il pin chiede.
    if (isPinnedOutsideDrainerQueue(cand)) {
      const pins = names(cand).filter((n) => isFixerExempt([n])).join(', ');
      console.log(`DISACCODO #${cand.number} (pin ${pins}) → tracker su causa esterna, nessun run del fixer`);
      const note = `📌 **Pre-flight drainer (zero-Claude, #7648)**: questa issue porta \`${pins}\` — un pin che la dichiara tracker su una causa esterna al repository. Nessun turn-budget la chiude, perché l'input che manca non è codice; promuoverla spende un run Max per ri-scoprire ogni volta la stessa attesa, e rischia di chiudere ciò che il pin vuole tenere aperto.\n\n**Non promuovo e non parcheggio**: \`fu-parked\` vorrebbe dire «lavoro sospeso», e questo non lo è. Rimuovo solo le label di routing; la issue resta aperta e visibile. Togli il pin quando la causa esterna si sblocca e il triage la ri-accoda normalmente.\n\n<!-- FIX_OUTCOME: revenue-tracker-manual -->`;
      if (DRY) { console.log(`[dry] disaccodo #${cand.number} (pin ${pins})`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      edit(cand.number, { remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // Check: compress-contract-docs ratchet (escalation #5523) — title-only, gira
    // PRIMA del fetch del body (nessuna chiamata gh extra). Mai chiusa dal fixer
    // autonomo in 8 occorrenze storiche, sempre da una PR umana.
    if (detectCompressContractDocsRatchet(cand.title)) {
      console.log(`PARK #${cand.number} (compress-contract-docs ratchet) → no promozione, mai chiusa dal fixer autonomo (8/8 storiche via PR umana)`);
      const note = `⏭️ **Pre-flight drainer (zero-Claude, #5523)**: questa issue è aperta dal ratchet \`compress-contract-docs.yml\` — comprimere un doc "hot" (15-21KB) preservando verbatim heading/regole/tabelle/step/code-block/path/stringhe è un lavoro editoriale, non un difetto meccanico. Nessuna occorrenza storica (#1112 #1113 #1569 #3039 #3641 #4136 #4567 #5507) è mai stata chiusa dal fixer autonomo: tutte hanno richiesto scelte di struttura (es. #5519 ha dovuto estrarre un'appendice in un nuovo file — la sola prosa non bastava a rientrare sotto ceiling) e sono state chiuse da una PR umana. Promuoverla ripaga lo stesso run a vuoto a ogni ri-apertura del ratchet. **Non promuovo**: serve una sessione umana/gentle-compress mirata. Rimuovo \`agent:fix-queued\` e parko (riapribile: togli \`fu-parked\` se il contesto cambia).\n\n<!-- FIX_OUTCOME: revenue-tracker-manual -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (compress-contract-docs ratchet)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      edit(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    let body = '';
    try {
      const raw = gh(['issue', 'view', String(cand.number), '--repo', REPO, '--json', 'body'], { json: true });
      body = String(raw?.body || '');
    } catch { body = ''; } // body illeggibile → bias a promuovere (non parkare a vuoto)

    const dailyQueue = dailyBucketQueueDecision({ ...cand, body });
    if (!dailyQueue.eligible) {
      // A collecting bucket may receive more source items on a retry. Never let a
      // partially assembled body leak into `agent:fix`; the next successful mint gate
      // seals it and adds the queue label atomically. Unknown/malformed state also stays
      // open for a safe retry instead of being silently discarded.
      console.log(`SKIP #${cand.number} (${dailyQueue.reason}) → daily bucket non promuovibile; resta in coda senza run fixer`);
      continue;
    }
    if (dailyQueue.item) {
      if (dailyOpenPrScan === null) dailyOpenPrScan = loadOpenPrsForDailyMutex();
      const mutex = dailyMutexDecision(dailyQueue.item.id, dailyOpenPrScan, cand.number, REPO);
      if (!mutex.eligible) {
        if (mutex.reason === 'item-pr-open') {
          console.log(`SKIP #${cand.number} (${dailyQueue.item.id} già dichiarato nella PR #${mutex.pr?.number}) → item in volo, resta in coda`);
        } else {
          console.log(`SKIP #${cand.number} (${dailyQueue.item.id} mutex PR illeggibile) → scansione open PR fail-closed, resta in coda`);
        }
        continue;
      }
    }

    // Check: malformed body (escalation #2291) — body vuoto/stub brucia turni inutilmente.
    if (detectMalformedBody(cand.title, body)) {
      const blen = String(body || '').trim().length;
      console.log(`PARK #${cand.number} (malformed body, ${blen} chars) → no promozione, fixer non ha contesto`);
      const note = `⛔ **Pre-flight drainer (zero-Claude, #2291)**: il body di questa follow-up è vuoto o malformato (${blen} chars, nessuna sezione \`## Origine\`/\`### N.\`). Promuoverla a \`agent:fix\` brucerebbe turni senza produrre una PR — il fixer non ha contesto su cosa fixare.\n\n**Non promuovo**: correggi il body dell'issue (sezioni \`## Origine\` + \`## Item\` obbligatorie) o ri-apri il follow-up con una descrizione completa. Parcheggio con \`${LBL_AUTOMATION_DEFERRED}\`: è un handoff tecnico, non una domanda al proprietario.\n\n<!-- FIX_OUTCOME: no-root-cause -->\n<!-- AUTOMATION_DEFERRED: technical -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (malformed body)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      deferAutomationIssue(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // Check: startup failure su ramo non-main (#20294-#20319) — la run senza job
    // appartiene a un ramo di PR, non a main: nessun fix nel repo la risolve.
    const startupBranch = detectBranchStartupFailure(body);
    if (startupBranch) {
      console.log(`PARK #${cand.number} (startup failure su ramo ${startupBranch}) → no promozione, nessun tentativo consumato`);
      const note = `⏭️ **Pre-flight drainer (zero-Claude, startup-failure-branch)**: questa issue riporta una run **senza job** (startup failure) sul ramo \`${startupBranch}\`, non su \`main\`. Il ramo è di una PR e può essere già chiuso o cancellato: non c'è un difetto di \`main\` che il fixer possa correggere con una patch, e promuoverla consumerebbe tentativi (\`fu-attempt\`) su un falso allarme.\n\n**Non promuovo e non conto tentativi.** Parcheggio con \`${LBL_AUTOMATION_DEFERRED}\`. Se la stessa startup failure compare su \`main\`, l'issue relativa resta lavorabile normalmente; altrimenti chiudila a mano.\n\n<!-- FIX_OUTCOME: no-root-cause -->\n<!-- AUTOMATION_DEFERRED: technical -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (startup failure su ramo)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      deferAutomationIssue(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // (Il park "explicit network audit" — escalation #2291 — è stato RIMOSSO il
    // 2026-08-21: si fondava sulla premessa che il fixer avesse solo
    // `Bash(node:*)` in allowedTools, ma dal 2026-07-02 `issue-fix.yml` usa
    // `--dangerously-skip-permissions` e il fixer ha `curl` e ogni altro tool.
    // Il park era diventato un'esclusione a premessa falsa: parcheggiava con
    // `needs-human` — stato assorbente — issue perfettamente lavorabili.)

    // Check: epic-tracker (escalation #4517) — `[EPIC] ...` che delega tutto lo
    // scope a `## Sub-issues` già in coda propria. Promuoverla brucia un run
    // Claude intero per riarrivare sempre alla stessa conclusione zero-fix.
    if (detectEpicTracker(cand.title, body)) {
      const subIssues = extractSubIssueNumbers(body);
      const subList = subIssues.length ? subIssues.map((n) => `#${n}`).join(', ') : 'nessuna elencata';
      console.log(`PARK #${cand.number} (epic-tracker: sub-issues ${subList}) → no promozione, scope delegato`);
      const note = `⏭️ **Pre-flight drainer (zero-Claude, #4517)**: questa issue è un \`[EPIC]\` di coordinamento — il body delega l'intero scope implementativo alla sezione \`## Sub-issues\` (${subList}), già tracciate indipendentemente nella propria coda \`agent:fix-queued\`/\`agent:fix\`. Promuoverla brucerebbe un run Claude completo per arrivare sempre alla stessa conclusione (nessun target-file proprio da fixare qui). **Non promuovo**: l'epic si chiude quando tutte le sub-issue sono mergiate (o manualmente, come tracker). Rimuovo \`agent:fix-queued\` e parko (riapribile: togli \`fu-parked\` se il contesto cambia).\n\n<!-- FIX_OUTCOME: revenue-tracker-manual -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (epic-tracker)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      edit(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // Check: backlog-tracker (escalation #5312/#5314/#5283) — handoff di sessione
    // che ELENCA il lavoro residuo invece di descrivere un difetto singolo. Non ha
    // una root cause né un target-file propri: il fixer sceglie una voce delle N o
    // esaurisce i turni, sempre.
    if (detectBacklogTracker(cand.title, body)) {
      const itemCount = countBacklogItems(body);
      // Fino al 2026-08-21 questo ramo parcheggiava con un commento che CHIEDEVA
      // lo scorporo («le voci vanno scorporate in issue singole») senza che
      // nessun automatismo lo facesse: il park era terminale. Ora lo scorporo
      // esiste ed è esattamente questo caso d'uso. Il fallback park resta per
      // chi non è eleggibile (già decomposta / figlia).
      if (DECOMPOSE_ENABLED && isDecomposeEligible(cand)) {
        console.log(`DECOMPOSE-ROUTE #${cand.number} (backlog-tracker: ${itemCount} voci enumerate) → agent:decompose-queued`);
        routeToDecompose(cand.number, {
          remove: [LBL_QUEUED, LBL_FIX],
          note: `🧩 **Pre-flight drainer → decomposizione**: questa issue è un **contenitore di lavoro residuo** (${itemCount} voci enumerate, nessuna root cause comune). Promuoverla a \`agent:fix\` produrrebbe un fix parziale o un run a vuoto. Instradata allo stadio di decomposizione (\`agent:decompose-queued\`): un run planner scorpora le voci in sub-issue atomiche con scheda verificabile, che il loop instrada normalmente. Il ciclo chiuderà questa issue quando tutte le sub-issue saranno chiuse.`,
        });
        continue; // prova il prossimo in coda
      }
      console.log(`PARK #${cand.number} (backlog-tracker: ${itemCount} voci, non eleggibile alla decomposizione) → fu-parked`);
      const note = `⏭️ **Pre-flight drainer (zero-Claude, #5312)**: questa issue è un **contenitore di lavoro residuo** (handoff di sessione), non un difetto singolo — il body enumera **${itemCount} voci distinte**, eterogenee e in parte già tracciate altrove. Non ha una root cause comune né un target-file proprio: promuoverla a \`agent:fix\` produce un fix parziale su UNA delle voci, o un run che esaurisce i turni. **Non promuovo**: già decomposta in precedenza (o figlia di una decomposizione), quindi non ri-scorporabile in automatico. Rimuovo \`agent:fix-queued\` e parko (riapribile: togli \`fu-parked\` se il contesto cambia).\n\n<!-- FIX_OUTCOME: revenue-tracker-manual -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (backlog-tracker)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      edit(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // Check: data-pending (2026-08-25) — l'issue dichiara di aspettare un dato
    // o delle run future. Park RITENTABILE (`fu-parked` + `fu-data-pending`,
    // mai `needs-human`): il PARKED-RETRY la ri-accoda da solo quando il
    // cooldown lungo è scaduto.
    const dataPending = detectDataPending(cand.title, body);
    if (dataPending) {
      console.log(`PARK #${cand.number} (data-pending, cooldown ${DATA_PENDING_COOLDOWN_DAYS}g) → «${dataPending.slice(0, 80)}»`);
      if (DRY) { console.log(`[dry] park #${cand.number} (data-pending)`); continue; }
      const note = `⏳ **Pre-flight drainer (zero-Claude, data-pending)**: questa follow-up dichiara di essere in attesa di un dato che non esiste ancora — «${dataPending}». Non è un fix che il fixer possa produrre oggi: promuoverla brucia un run che riscopre ogni volta lo stesso vincolo.\n\n**Non è terminale.** Parcheggio con \`${LBL_DATA_PENDING}\` e cooldown **${DATA_PENDING_COOLDOWN_DAYS} giorni** (il doppio di \`FOLLOWUP_RETRY_COOLDOWN_DAYS\`=${RETRY_COOLDOWN_DAYS}, che è tarato su «ri-tentare un fix fallito» — qui il fix non è fallito, non è ancora valutabile). Allo scadere il pass PARKED-RETRY la ri-accoda da solo in \`agent:fix-queued\`, senza intervento umano. Nessun \`needs-human\`: sarebbe uno stato assorbente e la issue non tornerebbe mai in coda.\n\nSe il dato arriva prima, togli \`${LBL_PARKED}\` per rimetterla in coda subito.`;
      if (ensureLabel(LBL_DATA_PENDING, 'fbca04', 'Follow-up parcheggiata in attesa di dati/run future (cooldown lungo, ri-accodata da sola)') === 'failed') {
        console.log(`DATA-PENDING-SKIP #${cand.number}: label ${LBL_DATA_PENDING} non disponibile, ritento al prossimo tick.`);
        continue;
      }
      if (!editChecked(cand.number, { add: [LBL_PARKED, LBL_DATA_PENDING], remove: [LBL_QUEUED, LBL_FIX] })) continue;
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      continue; // prova il prossimo in coda
    }

    // Check: secrets-scoped category (escalation #5057) — `cloudflare-5xx` /
    // `campaign-goal` / `evergreen-refresh` labels mark issues whose root fix
    // structurally requires a Firebase-RC-loaded credential (CF_API_TOKEN /
    // POSTHOG_* / CODEX_AUTH_JSON+GH_MODELS_PAT) never available to `issue-fix`
    // (GH_TOKEN only). Promoting always burns a full Claude run that ends
    // `blocked-secrets` — park pre-promotion instead, zero Claude tokens spent.
    //
    // Dal 2026-08-14 il match non e' piu' solo la label (#5838). Rimisurato: il bucket
    // contava ANCORA 7/14gg, e **nessuna delle 7 portava una delle 3 label** — il gate
    // esisteva e non guardava questa forma. La famiglia che accelera (3 delle 7, tutte
    // negli ultimi 3 giorni) e' «imposta un parametro su Remote Config», che il filer
    // delle follow-up etichetta per funnel e non per capability: il segnale deve venire
    // dal TESTO, come per `detectWorkflowScoped`. Vedi l'intestazione di
    // `secrets-scope-detect.mjs` per le tre congiunzioni e la valvola di promozione.
    const secretsMatch = matchSecretsScopedShape({
      labels: names(cand),
      text: `${cand.title}\n${body || ''}`,
    });
    if (secretsMatch) {
      // NON si parca piu', e il commento che stava qui dichiarava il falso: diceva
      // «credenziale caricata via Firebase Remote Config, non disponibile
      // nell'ambiente issue-fix». Dal 2026-08-24 `issue-fix.yml` la carica —
      // decisione del proprietario, registro in DECISIONS.md — quindi quel gate
      // parcheggiava lavoro che il fixer puo' fare. Misurato: 7 occorrenze in
      // 14 giorni.
      //
      // Il rilevatore resta collegato, come SEGNALE e non come freno: se un
      // giorno il caricamento dei secret smette di funzionare, e' questa riga
      // accanto a un `blocked-secrets` reale a rendere immediata la correlazione.
      // Spegnerlo del tutto lo trasformerebbe in codice morto — che e' l'altra
      // meta' dello stesso errore.
      const via = secretsMatch.via === 'label'
        ? `label \`${secretsMatch.label}\``
        : `scrittura Remote Config (${(secretsMatch.params || []).join(', ')})`;
      console.log(`secrets-scoped #${cand.number} (${via}) → promuovo comunque: le credenziali sono caricate nel run del fixer (decisione 2026-08-24).`);
    }

    // Il parcheggio workflow-scoped ha senso SOLO se issue-fix non può pushare quei file.
    // Dal 2026-08-06 può, quando `mint-app-token.mjs` conia un token la cui installazione
    // ha davvero `workflows: write`, e questo stesso workflow conia lo stesso token qualche
    // step più su.
    //
    // La presenza di APP_TOKEN NON è quel segnale (#5288). Il conio riesce — 201, token
    // valido — anche quando il permesso `workflows` è stato richiesto ma mai approvato
    // sull'installazione: semplicemente non compare fra i `permissions`. Leggere la presenza
    // qui sbagliava nel verso peggiore: SBLOCCAVA la promozione di follow-up che il push
    // avrebbe poi rifiutato, mandando ciascuna a bruciare ~1M token per morire al `git push`
    // — cioè esattamente la spesa che questo parcheggio esiste per evitare.
    // `APP_TOKEN_WORKFLOWS` è la capacità LETTA dalla risposta API, ed è fail-closed:
    // non scritta o diversa da 'true' → si parcheggia, come prima del 2026-08-06.
    //
    // Ma `APP_TOKEN_WORKFLOWS` descrive UNA SOLA identità — la GitHub App del sito —
    // e questo call-site la leggeva da solo, mentre `isCapabilityScoped` (il guard
    // gemello del parked-retry) era già passato a `canPushWorkflows()` il 2026-08-24.
    // Sul corpus non esiste una App: il fixer pusha con `GITHUB_PAT_NANAKO`, il cui
    // `x-oauth-scopes` include `workflow` (misurato; e il probe scrive
    // `PAT_WORKFLOWS_SCOPE=true` a ogni run del drainer, verificato nel run
    // 33839771105 del 2026-09-04). Qui la risposta era quindi `false` PER
    // COSTRUZIONE, e ogni follow-up il cui fix toccasse `.github/workflows/**`
    // veniva parcheggiata come terminale con una motivazione che nomina una
    // credenziale che quel repo non usa: 4 issue aperte in `needs-human` il
    // 2026-09-03/04 (corpus #758 #754 #714 #659), tutte con verdetto emesso dal
    // pre-flight e non da Claude. Stessa causa del 2026-08-24, altro call-site: la
    // funzione strutturale esisteva già e bastava chiamarla.
    //
    // Senza questa condizione la follow-up verrebbe parcheggiata come TERMINALE con una
    // motivazione ormai falsa («manca lo scope workflows»): non solo non arriverebbe mai alla
    // capability appena sbloccata, ma lascerebbe agli atti una spiegazione sbagliata di
    // perché. Un parcheggio motivato male è peggio di nessun parcheggio — nessuno lo rimette
    // in discussione.
    const issueFixCanPushWorkflows = canPushWorkflows();
    // NB: una riga sola, per contratto — `tests/issue-fix-app-token-wiring.test.ts` asserisce
    // la forma testuale di questa condizione (`!issueFixCanPushWorkflows && body && detectWorkflowScoped`)
    // e che la capacità arrivi da `canPushWorkflows()`, non da una singola env.
    if (!issueFixCanPushWorkflows && body && detectWorkflowScoped(`${cand.title}\n${body}`, { title: cand.title, labels: cand.labels })) {
      // Title INCLUDED (#5595): a monitor auto-file ("Workflow Failure: <name>") names its
      // workflow subject only there, so a body-only scan renders an empty `(...)` list.
      const wfRefs = extractWorkflowRefs(`${cand.title}\n${body}`).slice(0, 5).join(', ');
      const subject = wfRefs || 'workflow indicato dal monitor che ha aperto la issue';
      console.log(`PARK #${cand.number} (workflow-scoped: ${subject}) → no promozione, evito run bloccato`);
      const note = `⏭️ **Pre-flight drainer (zero-Claude, #1724/#5595)**: il fix di questa follow-up tocca **esclusivamente** file \`.github/workflows/**\` (${subject}), che l'identità con cui \`issue-fix\` pusha su questo repo non può modificare (capacità letta da \`canPushWorkflows()\`: né la GitHub App ha \`workflows: write\`, né il PAT di push espone lo scope \`workflow\`). Promuoverla a \`agent:fix\` brucerebbe ~1M token in un run che finirebbe comunque \`blocked-workflows-scope\`. **Non promuovo**: serve un PAT abilitato o mano umana. Rimuovo \`agent:fix-queued\` e parko (riapribile: togli \`fu-parked\` se il contesto cambia).\n\n<!-- FIX_OUTCOME: blocked-workflows-scope -->`;
      if (DRY) { console.log(`[dry] park #${cand.number} (workflow-scoped)`); continue; }
      try { gh(['issue', 'comment', String(cand.number), '--repo', REPO, '--body', note], { json: false }); }
      catch (e) { console.log(`::warning::comment #${cand.number} fallito: ${String(e).slice(0, 120)}`); }
      edit(cand.number, { add: [LBL_PARKED], remove: [LBL_QUEUED, LBL_FIX] });
      continue; // prova il prossimo in coda
    }

    // Check: wide-scope aggregate (2026-08-25) — l'aggregata DICHIARA all'apertura
    // uno scope che non sta in un run (titolo «N items deferred» ∧ body con N
    // sezioni, N>=WIDE_SCOPE_MIN_ITEMS). Fino a qui lo scorporo si raggiungeva
    // solo dopo un `error_max_turns`: stessa destinazione, pagata a run pieni.
    // Gira DOPO i park di capability (workflow-scope): se il fix è impossibile
    // per il token, scorporarlo produrrebbe sub-issue tutte ugualmente bloccate.
    // Nessun park di fallback: chi non è eleggibile allo scorporo (già decomposta,
    // figlia) resta promuovibile come oggi — il circuit-breaker one-item di
    // `issue-fix.yml` è la rete che c'era già.
    const wide = DECOMPOSE_ENABLED ? detectWideScopeAggregate(cand.title, body) : null;
    if (wide && isDecomposeEligible(cand)) {
      console.log(`DECOMPOSE-ROUTE #${cand.number} (wide-scope: ${wide.items} item dichiarati all'apertura, titolo ${wide.titleItems} ∧ body ${wide.bodyItems}) → ${LBL_DECOMP_QUEUED}`);
      routeToDecompose(cand.number, {
        remove: [LBL_QUEUED, LBL_FIX],
        note: `🧩 **Pre-flight drainer → decomposizione (wide-scope)**: questa follow-up aggregata nasce con **${wide.items} item indipendenti** (il titolo ne dichiara ${wide.titleItems}, il body ne enumera ${wide.bodyItems} — vale il minimo dei due), sopra la soglia \`WIDE_SCOPE_MIN_ITEMS\`=${WIDE_SCOPE_MIN_ITEMS}.\n\nFino ad oggi allo scorporo ci si arrivava solo **dopo** un \`error_max_turns\`: la larghezza veniva diagnosticata post-mortem, a run pieni, quando era già dichiarata nel titolo dall'apertura. Instradata subito allo stadio di decomposizione (\`${LBL_DECOMP_QUEUED}\`): un run planner la scorpora in sub-issue atomiche con scheda verificabile, che il fixer chiude una a una. Il ciclo chiuderà questa issue quando tutte le sub-issue saranno chiuse.\n\n**Soglia misurata, non scelta**: sul tasso di \`fu-parked\` per numero di item (481 follow-up del sito) il salto è fra N≤2 (36%) e N≥3 (46%); fra 3 e 4 i tassi sono indistinguibili, e a decidere è il volume che questo stadio assorbe (una promozione per tick): N≥4 = 7% della popolazione, N≥3 = 26%.`,
      });
      continue; // prova il prossimo in coda
    }

    // Overlap dichiarato dal fixer all'ultimo giro (vedi `overlapSkipBlocker`):
    // la PR che ha nominato è ancora attiva → rinvio, come l'overlap dei path
    // qui sotto. Stessa direzione conservativa: commenti o PR illeggibili → si
    // promuove. Ultimo controllo prima dei path: la lettura dei commenti la
    // pagano solo i candidati che hanno superato tutti gli altri.
    const declaredBlocker = overlapSkipBlocker(issueComments(cand.number) || []);
    if (declaredBlocker !== null && overlapBlockerActive(readOverlapBlocker(declaredBlocker))) {
      console.log(`OVERLAP-SKIP #${cand.number} (il fixer ha rinviato per la PR #${declaredBlocker}, ancora in volo) → rinvio al prossimo tick`);
      overlapSkipped++;
      continue;
    }

    // Check: overlap-file con PR aperta (escalation #3810). Zero-Claude, pre-promozione.
    const candPaths = extractCodePaths(`${cand.title}\n${body}`);
    if (candPaths.length > 0) {
      if (prFilesScan === null) prFilesScan = loadOpenPrFilesMap(); // lazy init, completa o fail-closed per ciclo
      if (!prFilesScan.complete) {
        console.log(`::warning::OVERLAP-SKIP #${cand.number}: mappa PR aperte incompleta (${prFilesScan.reason}) → nessuna promozione path-sensitive in questo tick.`);
        overlapSkipped++;
        continue;
      }
      const overlap = findOverlapFile(candPaths, prFilesScan.map, {
        ignorePr: conflictHandoffOriginPr(cand.title),
      });
      if (overlap) {
        console.log(`OVERLAP-SKIP #${cand.number} (file \`${overlap.file}\` in-volo in PR #${overlap.prNumber} "${overlap.prTitle.slice(0, 40)}") → rinvio al prossimo tick`);
        overlapSkipped++;
        continue; // NO park: l'overlap è transitorio (la PR bloccante può mergiarsi)
      }
    }

    const floorSubject = `issue-${cand.number}`;
    const floorReservation = reserveIssueFixFloor(floorSubject);
    if (!floorReservation.ok) {
      console.log(`::warning::quota floor lease non acquisibile per #${cand.number} (${floorReservation.reason}) → coda intatta, nessuna promozione ulteriore.`);
      return;
    }

    if (plannedGroup
      && Number(cand.number) === Number(plannedGroup.issues[0]?.number)
      && groupStates.get(plannedGroup.label) === 'failed') {
      const groupLabel = prepareIssueGroup(plannedGroup);
      if (!groupLabel) {
        console.log(`::warning::GROUP-SKIP #${cand.number}: applicazione della label di gruppo fallita, membri lasciati in coda per il retry; nessuna promozione parziale.`);
        releaseIssueFixFloor(floorSubject);
        continue;
      }
      if (!editChecked(cand.number, { add: [LBL_FIX], remove: [LBL_QUEUED] })) {
        console.log(`::warning::GROUP-SKIP #${cand.number}: promozione del leader fallita, membri lasciati in coda.`);
        groupStates.set(groupLabel, 'failed');
        releaseIssueFixFloor(floorSubject);
        continue;
      }
      groupStates.set(groupLabel, 'promoted');
      console.log(`PROMUOVO GRUPPO ${groupLabel} (${plannedGroup.issues.length} issue, chiave ${plannedGroup.source}) → leader #${cand.number} [${promoted + 1}/${promoteBudget}]`);
    } else {
      console.log(`PROMUOVO #${cand.number} (${has(cand, 'fu-prio:high') ? 'high' : 'low'}) → ${LBL_FIX} [${promoted + 1}/${promoteBudget}]`);
      if (!editChecked(cand.number, { add: [LBL_FIX], remove: [LBL_QUEUED] })) {
        releaseIssueFixFloor(floorSubject);
        console.log(`::warning::promozione #${cand.number} non verificata → coda intatta, nessuna promozione ulteriore.`);
        return;
      }
    }
    promoted += 1;
    // Si riempiono gli slot liberi calcolati in cima, non uno solo. Il conteggio
    // in volo non viene ri-letto qui: `inFlightFixCount()` non vedrebbe le run
    // appena innescate (race di visibilita' label -> run, vedi SETTLE_MIN), e
    // ri-leggerlo darebbe un numero piu' basso del vero — cioe' promuoverebbe
    // di piu' del cap. Il budget si calcola UNA volta per run.
    if (promoted >= promoteBudget) {
      console.log(`slot riempiti (${promoted}/${promoteBudget} liberi su cap ${MAX_INFLIGHT_FIX}) → stop promozioni per questo tick.`);
      return;
    }
  }
  const skipNote = overlapSkipped ? ` + ${overlapSkipped} overlap-file rinviati al prossimo tick` : '';
  // Gated su `promoted === 0`: col cap a piu' di 1 il ciclo puo' esaurire la
  // coda DOPO aver promosso, e la riga «niente da promuovere» compariva sotto i
  // `PROMUOVO #N` dello stesso tick. E' la telemetria con cui si giudica
  // l'effetto del cap: se si contraddice, non serve a niente.
  if (promoted === 0) {
    console.log(`coda esaurita (solo candidati parkati${skipNote}) → niente da promuovere.`);
  } else {
    console.log(`coda esaurita dopo ${promoted} promozione/i (budget ${promoteBudget}, cap ${MAX_INFLIGHT_FIX}${skipNote}).`);
  }
}

// Esegui solo come CLI (non quando importato dai test → evita di lanciare gh).
// Entrypoint canonico, non suffisso del path (#7292): `endsWith` diceva true
// per QUALUNQUE entrypoint il cui `argv[1]` finisse con questo nome di file;
// `realpathSync` copre l'invocazione via symlink, dove `argv[1]` e' il link.
const isDirectRun = (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();
if (isDirectRun) {
  main();
}
