#!/usr/bin/env node
/**
 * Launcher di un gruppo crawler per i Cloud Run Jobs, derivato dalla STESSA
 * sorgente dei workflow Actions.
 *
 * Non copia il testo del launcher: lo legge dal workflow che
 * `scripts/generate-crawler-group-workflows.mjs` produce (roster, assignments,
 * funzioni di rendering) e ne esegue i passi `run:` cosi' come sono, con gli
 * stessi `env:`. Le uniche trasformazioni sono dichiarate e testate:
 *   1. le espressioni `${{ ... }}` sono valutate contro un contesto "cloud-run"
 *      (stessa regola di GitHub: nessuna sostituzione dei backslash);
 *   2. il relay resta spento per i membri per default; viene acceso solo per
 *      lo slug runtime `axa`; il token GCP viene mintato dal client solo dopo
 *      un errore della fetch diretta. Env relay globali e slot privati rimossi;
 *   3. nel passo di aggregazione restano solo i membri "dovuti" (fasce).
 *
 * Con tutti i membri dovuti e relay assente, i corpi dei passi sono
 * identici byte per byte a quelli del YAML.
 *
 * Uso:
 *   node scripts/ci/crawler-group-launcher.mjs list <NN>            # elenco launch_member
 *   node scripts/ci/crawler-group-launcher.mjs script <NN>          # launcher condiviso (worker+launcher)
 *   node scripts/ci/crawler-group-launcher.mjs sparse-paths         # ricetta sparse del clone
 *   node scripts/ci/crawler-group-launcher.mjs run <NN> --mode shadow|commit --wave-id <N> \
 *        --state-dir <dir> [--due slug,slug] [--generation-token T]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

import { CLOUD_RUN_CALLER_REPOSITORY } from '../lib/crawler-generation-ledger.mjs';
import { egressSuspects, egressSuspectsLine, memberDataFiles, parseMilanCounts, recordSwissOutcomes, snapshotBaselines } from '../lib/crawler-egress-suspects.mjs';
import { SOURCE_RELAY_URL } from '../../functions/src/sourceRelayConfig.js';
import { reportGroupOutcome } from './crawler-wave-report.mjs';
import { crawlerGateWindows } from './crawler-gate-window.mjs';
export { CLOUD_RUN_CALLER_REPOSITORY };
export const GROUP_IDS = Object.freeze(Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0')));

export const STEP = Object.freeze({
  sharedLauncher: 'Install shared crawler launcher',
  aggregate: 'crawler_aggregate',
  commit: 'Commit crawler group data atomically',
  finalizer: 'crawler-generation-finalizer',
  ledger: 'Persist crawler generation ledger',
  failGate: 'Fail crawler group after all member outcomes',
});

export function normalizeGroup(value) {
  const text = String(value ?? '').trim();
  const digits = /^(\d{1,2})$/u.exec(text);
  const group = digits ? digits[1].padStart(2, '0') : text;
  if (!GROUP_IDS.includes(group)) throw new Error(`invalid crawler group: ${JSON.stringify(value)}`);
  return group;
}

export function workflowPathFor(group, repoRoot = REPO_ROOT) {
  return path.join(repoRoot, '.github', 'workflows', `crawler-group-${normalizeGroup(group)}.yml`);
}

/** The workflow text the runner executes: the committed, generator-checked artifact. */
export function loadCommittedGroupWorkflow(group, { repoRoot = REPO_ROOT } = {}) {
  return fs.readFileSync(workflowPathFor(group, repoRoot), 'utf8');
}

/**
 * Parallelismo dei membri di un gruppo su un task Cloud Run. Il valore del workflow (4 sul runner di
 * GitHub da 4 vCPU, 3 per i gruppi 15 e 16, 8 per il 24) e' una scelta di CI; qui i membri condividono
 * la memoria del task. `HARD_RUNNER_MAX_PARALLEL` e' il tetto nel codice; il valore operativo e'
 * `CRAWLER_RUNNER_MAX_PARALLEL_CAP` (env del job, default 4), da alzare solo dove il picco di memoria
 * misurato resta sotto l'85% del limite.
 */
export const HARD_RUNNER_MAX_PARALLEL = 8;
export const DEFAULT_RUNNER_MAX_PARALLEL_CAP = 4;
/** Sotto questo valore il workflow chiede un parallelismo basso di proposito (fonti sensibili): non si tocca. */
export const LOW_PARALLELISM_KEPT = 4;

/**
 * Imposta `CRAWLER_GROUP_MAX_PARALLEL` in `env` a `min(CRAWLER_RUNNER_MAX_PARALLEL_CAP, 8)`:
 *  - un valore del workflow piu' alto del target viene abbassato (gruppo 24: 8 -> 4 con il default);
 *  - un valore del workflow pari a 4 o piu' basso del target viene alzato al target (con target 8, 4 -> 8);
 *  - un valore del workflow sotto 4 (gruppi 15 e 16, 3) resta com'e'.
 * Muta `env`; un valore assente o non numerico non si tocca, cosi' parla il controllo del gruppo.
 */
export function capGroupParallelism(env) {
  const rawCap = Number(env.CRAWLER_RUNNER_MAX_PARALLEL_CAP ?? DEFAULT_RUNNER_MAX_PARALLEL_CAP);
  const target = Math.min(HARD_RUNNER_MAX_PARALLEL, Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : DEFAULT_RUNNER_MAX_PARALLEL_CAP);
  const current = Number(env.CRAWLER_GROUP_MAX_PARALLEL);
  const unchanged = { capped: false, from: env.CRAWLER_GROUP_MAX_PARALLEL ?? null, to: env.CRAWLER_GROUP_MAX_PARALLEL ?? null };
  if (!Number.isInteger(current) || current < LOW_PARALLELISM_KEPT || current === target) return unchanged;
  env.CRAWLER_GROUP_MAX_PARALLEL = String(target);
  return { capped: true, from: current, to: target };
}

// ---------------------------------------------------------------------------
// Ordine di lancio LPT (longest processing time first)
// ---------------------------------------------------------------------------

export const MEMBER_DURATIONS_PATH = path.join(__dirname, 'crawler-member-durations.json');

/**
 * Durate attese in minuti dei soli membri lunghi (`crawler-member-durations.json`, 8 minuti o piu'): un membro
 * assente conta come breve. Un file mancante o illeggibile e' un suggerimento assente: l'ordine resta quello del roster.
 */
export function loadMemberDurations(file = MEMBER_DURATIONS_PATH) {
  try {
    return { members: JSON.parse(fs.readFileSync(file, 'utf8')).members ?? {} };
  } catch {
    return { members: {} };
  }
}

/**
 * Membri dal piu' lungo al piu' corto (a parita' l'ordine del roster, sort stabile). Con tre slot in un
 * gruppo di 30 membri, lanciare i lunghi per primi evita che uno da 40 minuti parta per ultimo e prolunghi il
 * gruppo di quasi tutta la sua durata (simulatore CRF con la durata di tutti i membri, validato a -2,5% su hu3f0:
 * -0,8 CHF al mese a 728 membri; il file committed ha i soli 25 lunghi, dove sta quasi tutto il guadagno: non misurato).
 */
export function lptOrder(members, durations = loadMemberDurations()) {
  const weight = (member) => (Number.isFinite(durations.members?.[member.slug]) ? durations.members[member.slug] : 0);
  return members
    .map((member, index) => ({ member, index, weight: weight(member) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((entry) => entry.member);
}

/**
 * Lancia i membri in ordine, ma mai piu' di `windowSize` senza risultato: il generatore dei workflow fa partire ogni
 * membro in background e li fa sondare gli slot ogni secondo, quindi chi vince uno slot libero dipende dalla fase di
 * sondaggio, non dall'ordine di lancio. Con la finestra ogni membro lanciato trova uno slot libero e l'ordine
 * LPT e' davvero quello di esecuzione. `windowSize` assente o non valido = tutti subito, come prima.
 * Se un membro non scrive il risultato entro `maxWaitMs` si lancia comunque il successivo (il watchdog del membro
 * resta quello del workflow): la finestra non puo' mai bloccare il gruppo.
 *
 * @param {object} input
 * @param {object[]} input.members      gia' ordinati
 * @param {number} input.windowSize
 * @param {(member: object) => Promise<unknown>} input.launch
 * @param {(member: object) => boolean} input.isFinished   il membro ha scritto il suo `.status`
 * @param {(ms: number) => Promise<void>} [input.sleep]
 * @param {number} [input.pollMs]
 * @param {number} [input.maxWaitMs]
 * @returns {Promise<{ launched: string[], waitedMs: number, timedOut: number }>}
 */
export async function launchInWindow({
  members,
  windowSize,
  launch,
  isFinished,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollMs = 1000,
  maxWaitMs = 6 * 3600 * 1000,
}) {
  const windowed = Number.isInteger(windowSize) && windowSize >= 1;
  const launched = [];
  let waitedMs = 0;
  let timedOut = 0;
  for (const member of members) {
    if (windowed) {
      let waitedHere = 0;
      while (launched.filter((done) => !isFinished(done)).length >= windowSize) {
        if (waitedHere >= maxWaitMs) { timedOut += 1; break; }
        await sleep(pollMs);
        waitedHere += pollMs;
      }
      waitedMs += waitedHere;
    }
    await launch(member);
    launched.push(member);
  }
  return { launched: launched.map((member) => member.slug), waitedMs, timedOut };
}

/** The same workflows rendered right now by the generator (no file written). */
export async function renderGeneratedGroupWorkflows() {
  const { generate } = await import('../generate-crawler-group-workflows.mjs');
  return generate({ write: false });
}

/** Sparse patterns of the production recipe, straight from the generator. */
export async function crawlerSparsePatterns() {
  const { crossRepoCrawlerSparsePatterns } = await import('../generate-crawler-group-workflows.mjs');
  return crossRepoCrawlerSparsePatterns();
}

// ---------------------------------------------------------------------------
// Expression evaluation (subset of the GitHub Actions syntax used by the group
// workflows: contexts, string literals, format(), ||, &&, ==).
// ---------------------------------------------------------------------------

function tokenizeExpression(source) {
  const tokens = [];
  const re = /\s*(?:('(?:[^']|'')*')|(\|\||&&|==|!=|\(|\)|,)|([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\['[^']*'\]|\.\*)*\(?)|(\d+))/y;
  let index = 0;
  while (index < source.length) {
    re.lastIndex = index;
    const match = re.exec(source);
    if (!match || match.index !== index) {
      if (/^\s*$/u.test(source.slice(index))) break;
      throw new Error(`unsupported expression syntax near ${JSON.stringify(source.slice(index, index + 20))}`);
    }
    index = re.lastIndex;
    if (match[1] !== undefined) tokens.push({ type: 'str', value: match[1].slice(1, -1).replace(/''/g, "'") });
    else if (match[2] !== undefined) tokens.push({ type: 'op', value: match[2] });
    else if (match[3] !== undefined) {
      if (match[3].endsWith('(')) { tokens.push({ type: 'fn', value: match[3].slice(0, -1) }); tokens.push({ type: 'op', value: '(' }); }
      else tokens.push({ type: 'path', value: match[3] });
    } else tokens.push({ type: 'num', value: Number(match[4]) });
  }
  return tokens;
}

function lookupPath(context, dotted) {
  const parts = [];
  for (const part of dotted.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|\['([^']*)'\]/g)) parts.push(part[1] ?? part[2]);
  let value = context;
  for (const part of parts) {
    if (value === undefined || value === null || typeof value !== 'object') return undefined;
    value = value[part];
  }
  return value;
}

const truthy = (value) => !(value === undefined || value === null || value === false || value === 0 || value === '');

export function evaluateExpression(source, context) {
  const tokens = tokenizeExpression(source);
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];
  const isOp = (value) => peek()?.type === 'op' && peek().value === value;
  function parseOr() {
    let left = parseAnd();
    while (isOp('||')) { take(); const right = parseAnd(); left = truthy(left) ? left : right; }
    return left;
  }
  function parseAnd() {
    let left = parseEq();
    while (isOp('&&')) { take(); const right = parseEq(); left = truthy(left) ? right : left; }
    return left;
  }
  function parseEq() {
    const left = parsePrimary();
    if (isOp('==') || isOp('!=')) {
      const op = take().value;
      const right = parsePrimary();
      const same = String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();
      return op === '==' ? same : !same;
    }
    return left;
  }
  function parsePrimary() {
    const token = take();
    if (!token) throw new Error('unexpected end of expression');
    if (token.type === 'str' || token.type === 'num') return token.value;
    if (token.type === 'op' && token.value === '(') {
      const value = parseOr();
      if (!isOp(')')) throw new Error('missing )');
      take();
      return value;
    }
    if (token.type === 'fn') {
      take(); // (
      const args = [];
      while (!isOp(')')) { args.push(parseOr()); if (isOp(',')) take(); }
      take();
      if (token.value !== 'format') throw new Error(`unsupported function ${token.value}()`);
      return String(args[0]).replace(/\{(\d+)\}/g, (_m, n) => String(args[Number(n) + 1] ?? ''));
    }
    if (token.type === 'path') {
      if (token.value === 'true') return true;
      if (token.value === 'false') return false;
      const root = token.value.split(/[.[]/u)[0];
      if (!['inputs', 'github', 'runner', 'steps', 'secrets', 'env', 'vars'].includes(root)) {
        throw new Error(`unsupported context ${JSON.stringify(token.value)}`);
      }
      return lookupPath(context, token.value);
    }
    throw new Error(`unexpected token ${JSON.stringify(token)}`);
  }
  const value = parseOr();
  if (position !== tokens.length) throw new Error('trailing tokens in expression');
  return value === undefined || value === null ? '' : String(value);
}

/** GitHub semantics: every `${{ expr }}` is replaced, adjacent text (even a backslash) is kept. */
export function interpolate(text, context) {
  if (typeof text !== 'string') return text;
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_m, expr) => evaluateExpression(expr.trim(), context));
}

/**
 * Gli `inputs` del workflow di gruppo (workflow_dispatch) non esistono sul Cloud Run Job: i passi dei
 * membri leggono `${{ inputs.skip_ai_translation || '0' }}` e, vuoto, scriverebbero SKIP_AI_TRANSLATION=0
 * nell'ambiente del membro, SOVRASCRIVENDO quello del container. Per questo l'ambiente del job
 * (`SKIP_AI_TRANSLATION=1`) diventa l'input; un input esplicito del chiamante vince.
 */
export function inputsWithRunnerEnv(env = process.env, inputs = {}) {
  return { ...(env?.SKIP_AI_TRANSLATION === '1' ? { skip_ai_translation: '1' } : {}), ...inputs };
}

export function cloudContext({ waveId, token, group, mode, tempDir, inputs = {}, ghToken = '', steps = {} }) {
  return {
    inputs: { timeout_ms: '', strict_localization: '', skip_ai_translation: '', generation_token: token, ...inputs },
    github: {
      repository: CLOUD_RUN_CALLER_REPOSITORY,
      run_id: String(waveId),
      run_attempt: '1',
      ref_name: 'main',
      event_name: 'cloud-run-job',
      workflow: `crawler-wave-${group}-${mode}`,
    },
    runner: { temp: tempDir, os: 'Linux' },
    secrets: { GITHUB_TOKEN: ghToken },
    steps,
  };
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

const RELAY_ENV_PREFIX = 'JOBS_SOURCE_RELAY';
const GCP_RELAY_RUNTIME_SLUG = 'axa';
const RELAY_SLOT_LINE = /^[ \t]*export CRAWLER_LAUNCH_RELAY_SLOT=.*\n?/gmu;

/** Remove the private relay slot: without the relay a member joins the group semaphore. */
export function stripRelayLines(body) {
  return body.replace(RELAY_SLOT_LINE, '');
}

export function stripRelayEnv(env = {}) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith(RELAY_ENV_PREFIX)));
}

function unquoteShellQuoted(text) {
  return text.replace(/'\\''/g, "'");
}

/** The crawler command a launch step writes into its member script. */
export function extractMemberCommand(launchRun) {
  const match = /printf '%s\\n' '([\s\S]*?)' > "\$script_path"/u.exec(launchRun);
  if (!match) throw new Error('launch step has no member script');
  const script = unquoteShellQuoted(match[1]).split('\n');
  const start = script.findIndex((line) => line.trim() === 'set +e');
  const end = script.findIndex((line) => line.trim() === 'crawler_exit=$?');
  if (start < 0 || end < start) throw new Error('member script has no crawler command');
  return script.slice(start + 1, end).filter((line) => line.trim() !== '' && !line.trim().startsWith('#')).join('\n');
}

function stepKey(step) {
  return step.id ?? step.name;
}

export function planFromWorkflowText(text) {
  const doc = YAML.parse(text);
  const [jobKey] = Object.keys(doc.jobs);
  const job = doc.jobs[jobKey];
  const steps = job.steps;
  const launchSteps = steps.filter((step) => typeof step.id === 'string' && step.id.startsWith('crawler-launch-'));
  const byId = new Map(steps.filter((step) => step.id).map((step) => [step.id, step]));
  const byName = new Map(steps.filter((step) => step.name).map((step) => [step.name, step]));
  const need = (value, label) => { if (!value) throw new Error(`group workflow has no ${label} step`); return value; };
  const members = launchSteps.map((launch) => {
    const slug = launch.id.slice('crawler-launch-'.length);
    const result = need(byId.get(`crawler-${slug}`), `result step of ${slug}`);
    const minutes = /CRAWLER_LAUNCH_MINUTES=(\d+)/u.exec(launch.run);
    const relaySlot = /export CRAWLER_LAUNCH_RELAY_SLOT='([^']+)'/u.exec(launch.run);
    return {
      slug,
      crawlerId: launch.env?.JOBS_HOUSEKEEPING_SCOPE ?? slug,
      slice: launch.env?.JOBS_SLICE_FILE ?? null,
      minutes: minutes ? Number(minutes[1]) : null,
      relayInYaml: Boolean(relaySlot),
      command: extractMemberCommand(launch.run),
      launch,
      result,
    };
  });
  return {
    jobEnv: job.env ?? {},
    members,
    sharedLauncher: need(byName.get(STEP.sharedLauncher), 'shared launcher'),
    aggregate: need(byId.get(STEP.aggregate), 'aggregate'),
    commit: need(byName.get(STEP.commit), 'group commit'),
    finalizer: need(byId.get(STEP.finalizer), 'finalizer'),
    ledger: need(byName.get(STEP.ledger), 'ledger'),
    failGate: need(byName.get(STEP.failGate), 'fail gate'),
  };
}

export function loadGroupPlan(group, options = {}) {
  return { group: normalizeGroup(group), ...planFromWorkflowText(loadCommittedGroupWorkflow(group, options)) };
}

/** `launch_member <slug> <crawlerId> <minutes> <command...>`: the member list of a group. */
export function launchMemberLines(plan) {
  return plan.members.map((member) => (
    `launch_member ${member.slug} ${member.crawlerId} ${member.minutes} ${member.command.replace(/\n/g, ' ; ')}`
  ));
}

/** The shared worker/launcher installer, exactly as the workflow runs it. */
export function sharedLauncherScript(plan) {
  return plan.sharedLauncher.run;
}

/** True when the aggregate step lists members through `aggregate_crawler_member` (every group but the quarantine one). */
export function supportsDueFilter(plan) {
  const calls = plan.aggregate.run.split('\n').filter((line) => /^\s*aggregate_crawler_member '/u.test(line)).length;
  return calls === plan.members.length;
}

/** Keep only due members in the aggregate step; identical when all are due. */
export function filterAggregateBody(body, dueSlugs, allSlugs) {
  if (!dueSlugs) return body;
  const due = new Set(dueSlugs);
  const lines = body.split('\n');
  const kept = lines.filter((line) => {
    const match = /^\s*aggregate_crawler_member '([^']+)'/u.exec(line);
    return !match || due.has(match[1]);
  });
  const removed = lines.length - kept.length;
  const expected = allSlugs.filter((slug) => !due.has(slug)).length;
  if (removed !== expected) {
    throw new Error(`aggregate body filtering removed ${removed} lines, expected ${expected}: the aggregate form changed`);
  }
  return kept.join('\n');
}

/** Narrow the finalizer roster to the members that actually ran. */
export function restrictExpectedCrawlers(envValue, dueCrawlerIds) {
  if (!dueCrawlerIds) return envValue;
  const due = new Set(dueCrawlerIds);
  const roster = JSON.parse(envValue);
  return JSON.stringify(roster.filter((entry) => due.has(entry.crawlerId)));
}

// ---------------------------------------------------------------------------
// Commit intermedio: con un membro lento il dato degli altri non aspetta la fine del gruppo.
// ---------------------------------------------------------------------------

/** Membri che devono aver finito per il primo commit: il 90%, per eccesso (sotto i 10 membri coincide col totale). */
export function earlyCommitThreshold(total) {
  return Math.ceil((total * 9) / 10);
}

const DESCRIPTOR_SUFFIXES = ['.json', '.claim.json'];

/** Sposta i descrittori completi (descrittore e claim) dei membri dati; restituisce i crawlerId spostati. */
export function moveDescriptors(from, to, crawlerIds) {
  const moved = [];
  for (const id of crawlerIds) {
    const names = DESCRIPTOR_SUFFIXES.map((suffix) => `${id}${suffix}`);
    if (!names.every((name) => fs.existsSync(path.join(from, name)))) continue;
    fs.mkdirSync(to, { recursive: true });
    for (const name of names) fs.renameSync(path.join(from, name), path.join(to, name));
    moved.push(id);
  }
  return moved;
}

function hasStatus(memberStateDir, slug) {
  try { return fs.statSync(path.join(memberStateDir, `${slug}.status`)).size > 0; } catch { return false; }
}

function launcherAlive(memberStateDir, slug) {
  try {
    const pid = Number.parseInt(fs.readFileSync(path.join(memberStateDir, `${slug}.pid`), 'utf8'), 10);
    if (!(pid > 0)) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Aspetta che abbia finito la soglia dei membri e li restituisce. `null` = un commit solo alla fine: hanno gia'
 * finito tutti, la soglia non e' piu' raggiungibile (lanciatori morti senza stato) o e' scaduta l'attesa.
 */
export async function waitForEarlyMembers({
  members,
  memberStateDir,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollMs = 1000,
  maxWaitMs = 340 * 60 * 1000,
}) {
  const threshold = earlyCommitThreshold(members.length);
  if (threshold >= members.length) return null;
  for (let waitedMs = 0; ; waitedMs += pollMs) {
    const finished = [];
    let running = 0;
    for (const member of members) {
      // Prima il processo, poi lo stato: chi pubblica ed esce fra le due letture risulta finito.
      const alive = launcherAlive(memberStateDir, member.slug);
      if (hasStatus(memberStateDir, member.slug)) finished.push(member);
      else if (alive) running += 1;
    }
    if (finished.length === members.length) return null;
    if (finished.length >= threshold) return finished;
    if (finished.length + running < threshold || waitedMs >= maxWaitMs) return null;
    await sleep(pollMs);
  }
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

function runBash(scriptPath, env, { cwd }) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-e', scriptPath], { cwd, env, stdio: 'inherit' });
    child.on('error', () => resolve(127));
    child.on('close', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}

function readOutputs(file) {
  const outputs = {};
  if (!fs.existsSync(file)) return outputs;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Za-z0-9_-]+)=(.*)$/u.exec(line);
    if (match) outputs[match[1]] = match[2];
  }
  return outputs;
}

/**
 * Run a group. `hooks.beforeCommit(env)` runs between aggregation and the group
 * commit (the "solo timestamp" filter); a non-zero return aborts the commit.
 */
export async function runGroup({
  group,
  mode = 'shadow',
  waveId,
  token,
  stateDir,
  workDir = process.cwd(),
  dueSlugs = null,
  inputs = {},
  ghToken = '',
  env = process.env,
  plan = null,
  hooks = {},
  log = (line) => console.log(line),
}) {
  if (!['shadow', 'commit'].includes(mode)) throw new Error(`invalid mode ${mode}`);
  const resolved = plan ?? loadGroupPlan(group);
  const groupId = resolved.group;
  const tempDir = path.resolve(stateDir);
  fs.mkdirSync(tempDir, { recursive: true });
  const stepsContext = {};
  const context = cloudContext({ waveId, token, group: groupId, mode, tempDir, inputs: inputsWithRunnerEnv(env, inputs), ghToken, steps: stepsContext });
  const allSlugs = resolved.members.map((member) => member.slug);
  // The quarantine group unrolls its aggregate member by member: it cannot be
  // narrowed line by line, so every member of that group is due, every time.
  const filterable = supportsDueFilter(resolved);
  if (dueSlugs && !filterable) log(`crawler group ${groupId}: aggregate form does not support a due subset; running every member`);
  const effectiveDue = filterable ? dueSlugs : null;
  const activeMembers = effectiveDue ? resolved.members.filter((member) => effectiveDue.includes(member.slug)) : resolved.members;
  if (activeMembers.length === 0) throw new Error(`group ${groupId} has no due member`);
  const summaryFile = path.join(tempDir, 'step-summary.md');
  const baseEnv = {
    ...env,
    RUNNER_TEMP: tempDir,
    GITHUB_STEP_SUMMARY: summaryFile,
    GITHUB_REPOSITORY: context.github.repository,
    GITHUB_RUN_ID: context.github.run_id,
    GITHUB_RUN_ATTEMPT: context.github.run_attempt,
    GITHUB_REF_NAME: context.github.ref_name,
    GITHUB_EVENT_NAME: context.github.event_name,
    ...Object.fromEntries(Object.entries(resolved.jobEnv).map(([key, value]) => [key, interpolate(String(value), context)])),
  };
  for (const key of Object.keys(baseEnv)) if (key.startsWith(RELAY_ENV_PREFIX)) delete baseEnv[key];
  // Finestra del gate di ricorrenza dei reporter per membro: 3 x intervallo della fascia, minimo 96 h (github-issue-creator.mjs la legge).
  baseEnv.CRAWLER_FAILURE_GATE_WINDOWS = JSON.stringify(crawlerGateWindows(resolved.members));
  // Memory guard of the Cloud Run runner: the workflow value is a CI choice
  // (group 24 uses 8 on a 4-core hosted runner), here every worker shares 8 GiB.
  const parallelCap = capGroupParallelism(baseEnv);
  if (parallelCap.capped) log(`crawler group ${groupId}: CRAWLER_GROUP_MAX_PARALLEL ${parallelCap.from} -> ${parallelCap.to} (CRAWLER_RUNNER_MAX_PARALLEL_CAP)`);
  let counter = 0;
  const executed = [];

  async function execute(step, { id = stepKey(step), run = step.run, extraEnv = {} } = {}) {
    counter += 1;
    const outputFile = path.join(tempDir, `output-${counter}.txt`);
    fs.writeFileSync(outputFile, '');
    const scriptPath = path.join(tempDir, `step-${String(counter).padStart(3, '0')}.sh`);
    fs.writeFileSync(scriptPath, `${interpolate(run, context)}\n`, { mode: 0o700 });
    const stepEnv = {
      ...baseEnv,
      ...Object.fromEntries(Object.entries(stripRelayEnv(step.env ?? {})).map(([key, value]) => [key, interpolate(String(value), context)])),
      ...extraEnv,
      GITHUB_OUTPUT: outputFile,
      GITHUB_ENV: path.join(tempDir, 'github-env.txt'),
    };
    const code = await runBash(scriptPath, stepEnv, { cwd: workDir });
    stepsContext[id] = { outcome: code === 0 ? 'success' : 'failure', conclusion: code === 0 ? 'success' : 'failure', outputs: readOutputs(outputFile), exitCode: code };
    executed.push({ id, code });
    return code;
  }

  const sharedCode = await execute(resolved.sharedLauncher);
  if (sharedCode !== 0) {
    log(`crawler group ${groupId}: shared launcher installation failed (exit ${sharedCode})`);
    return { ok: false, phase: 'shared-launcher', exitCode: sharedCode, executed };
  }
  stepsContext.crawler_group_setup = { outcome: 'success', outputs: {} };

  // Launch every due member (they start detached), then wait for each result.
  // Ordine LPT e finestra di lancio (CRAWLER_LPT_LAUNCH=0 li spegne: tutti subito, in ordine di roster).
  const lptEnabled = String(env.CRAWLER_LPT_LAUNCH ?? '1') !== '0';
  const launchOrder = lptEnabled ? lptOrder(activeMembers) : activeMembers;
  const memberStateDir = path.join(tempDir, 'crawler-generation', `group-${groupId}`);
  const windowSize = lptEnabled ? Number.parseInt(baseEnv.CRAWLER_GROUP_MAX_PARALLEL, 10) : NaN;
  // Ogni membro passa per stripRelayLines, che rimuove l'export dello slot privato del relay.
  // Con l'ambiente del runner privo di slot relay, tutti i worker usano quindi
  // il pool condiviso e la finestra conta ogni membro.
  // Se il launcher mantenesse lo slot privato, la finestra dovrebbe escludere quei membri.
  // VM fuori dalla Svizzera (run-wave.mjs) o suo lancio di ripiego: i conteggi accettati si leggono prima
  // che i membri li riscrivano.
  const milanCounts = parseMilanCounts(env.CRAWLER_EGRESS_MILAN_COUNTS);
  const egressBaselines = env.CRAWLER_EGRESS_FALLBACK === '1' || milanCounts ? snapshotBaselines(activeMembers, workDir) : null;
  const launchedWindow = await launchInWindow({
    members: launchOrder,
    windowSize,
    launch: async (member) => {
      let extraEnv = {};
      if (member.slug === GCP_RELAY_RUNTIME_SLUG) {
        extraEnv = {
          JOBS_SOURCE_RELAY_URL: SOURCE_RELAY_URL,
          JOBS_SOURCE_RELAY_REQUIRED: '1',
          JOBS_SOURCE_RELAY_GCP_AUTH: '1',
        };
      }
      return execute(member.launch, {
        id: `crawler-launch-${member.slug}`,
        run: stripRelayLines(member.launch.run),
        extraEnv,
      });
    },
    isFinished: (member) => fs.existsSync(path.join(memberStateDir, `${member.slug}.status`)),
  });
  if (lptEnabled) log(`crawler group ${groupId}: ordine di lancio LPT (${launchedWindow.launched.slice(0, 5).join(', ')}${launchedWindow.launched.length > 5 ? ', ...' : ''}), finestra ${Number.isInteger(windowSize) ? windowSize : 'assente'}, attesa ${Math.round(launchedWindow.waitedMs / 1000)} s${launchedWindow.timedOut ? `, ${launchedWindow.timedOut} timeout` : ''}`);
  const commitDir = baseEnv.CRAWLER_GROUP_COMMIT_DIR ? path.resolve(tempDir, baseEnv.CRAWLER_GROUP_COMMIT_DIR) : null;
  // Lacune dello sparse e filtro dei timestamp, prima di ogni consegna.
  async function prepareDelivery({ extraEnv = {}, filter = true } = {}) {
    for (const [phase, hook] of [['gap-check', hooks.gapCheck], ['before-commit', filter ? hooks.beforeCommit : null]]) {
      if (!hook) continue;
      const code = await hook({ ...baseEnv, ...extraEnv, GITHUB_OUTPUT: path.join(tempDir, `${phase}-output.txt`) });
      if (code !== 0) return { phase, code };
    }
    return null;
  }
  // Primo commit coi membri che hanno finito; il commit di fine gruppo porta solo i rimasti. Un fallimento qui
  // non boccia il gruppo: i descrittori tornano al loro posto e il commit finale porta tutto.
  // Gira senza `flock /tmp/crawler-group-git.lock`, di proposito: il commit di gruppo scrive un indice privato
  // e il passo differito dei membri non scrive quello condiviso, mentre qui l'attesa del lease puo' durare
  // un'ora e i membri rimasti, fermi sul lock dentro il loro watchdog, verrebbero uccisi. Una collisione su
  // `.git/config` fa fallire solo questo commit (le scritture dei membri sono `|| true`).
  async function commitFinishedMembers() {
    if (mode !== 'commit' || !commitDir) return null;
    const finished = await waitForEarlyMembers({ members: activeMembers, memberStateDir });
    if (!finished) return null;
    const earlyDir = path.join(commitDir, 'early');
    const moved = moveDescriptors(commitDir, earlyDir, finished.map((member) => member.crawlerId));
    if (moved.length === 0) return null;
    // Il filtro dei timestamp riporta alla base dei file nel worktree, ma i controlli di uscita qui sotto
    // leggono quelli scritti in questo giro: si conservano e si rimettono.
    const written = finished.flatMap((member) => Object.values(memberDataFiles(member, workDir)))
      .flatMap((file) => (fs.existsSync(file) ? [[file, fs.readFileSync(file)]] : []));
    const extraEnv = { CRAWLER_GROUP_COMMIT_DIR: earlyDir };
    log(`crawler group ${groupId}: commit intermedio, finiti ${finished.length} membri su ${activeMembers.length}`);
    const failed = await prepareDelivery({ extraEnv });
    for (const [file, content] of written) fs.writeFileSync(file, content);
    const code = failed ? failed.code : await execute(resolved.commit, { id: 'early-commit', extraEnv });
    if (code !== 0) {
      moveDescriptors(earlyDir, commitDir, moved);
      // Il marcatore di riparazione delle ricevute descrive questo commit, non quello finale.
      fs.rmSync(path.join(tempDir, 'crawler-generation', 'group-receipt-repair.txt'), { force: true });
      log(`crawler group ${groupId}: commit intermedio non riuscito (exit ${code}): il commit finale porta tutti i membri`);
    }
    fs.rmSync(earlyDir, { recursive: true, force: true });
    return { code, members: moved };
  }
  const early = await commitFinishedMembers();
  for (const member of activeMembers) {
    await execute(member.result, { id: `crawler-${member.slug}` });
  }
  // Segnala i membri respinti dalla rete o col conteggio crollato, da rilanciare dalla Svizzera.
  let egressLine = null;
  if (env.CRAWLER_EGRESS_FALLBACK === '1') {
    const suspects = egressSuspects({ members: activeMembers, memberStateDir, workDir, baselines: egressBaselines });
    if (suspects.length) {
      egressLine = egressSuspectsLine(groupId, suspects);
      log(egressLine);
    }
  }
  // Il conto si fa qui sopra, prima che la consegna riporti alla base i file dei membri, ma la riga si ripete in
  // fondo: run-wave.mjs legge solo le ultime 4000 righe del container e aggregato, commit e ledger di un gruppo
  // grande le riempiono da soli. Dal 24 al 31-12-2026 il gruppo 22 ha perso cosi' ogni rilancio di stadt-zuerich.
  const finish = (outcome) => {
    if (egressLine) log(egressLine);
    return outcome;
  };
  // Nel lancio di ripiego: chi non legge piu' di Milano va in sosta.
  if (milanCounts && mode === 'commit') {
    await recordSwissOutcomes({
      milanCounts, members: activeMembers, memberStateDir, workDir, baselines: egressBaselines,
      bucket: env.CRAWLER_BUCKET || 'frontaliere-ticino-crawler', log,
      ...(hooks.writeEgressState ? { read: hooks.readEgressState ?? (async () => null), write: hooks.writeEgressState } : {}),
    });
  }
  const aggregateRun = filterAggregateBody(resolved.aggregate.run, effectiveDue ? activeMembers.map((m) => m.slug) : null, allSlugs);
  const aggregateCode = await execute(resolved.aggregate, { id: STEP.aggregate, run: aggregateRun });
  const waitOutcome = stepsContext[STEP.aggregate].outputs.wait_outcome || 'failure';
  const aggregate = { ...stepsContext[STEP.aggregate].outputs };

  const result = { ok: true, group: groupId, mode, aggregate, aggregateExitCode: aggregateCode, executed, earlyCommit: early, commit: null, finalizer: null, ledger: null, failGate: null };
  if (fs.existsSync(summaryFile)) log(fs.readFileSync(summaryFile, 'utf8'));

  const dueCrawlerIds = effectiveDue ? activeMembers.map((member) => member.crawlerId) : null;
  if (mode === 'commit' && aggregateCode === 0 && (waitOutcome === 'success' || waitOutcome === 'failure')) {
    // Dopo il commit intermedio puo' non restare niente (i membri rimasti sono falliti): filtro e commit a
    // vuoto fallirebbero su una cartella di descrittori vuota.
    const nothingLeft = early?.code === 0 && !fs.readdirSync(commitDir).some((name) => name.endsWith('.json'));
    // Prima di qualsiasi consegna: una lacuna dello sparse (un input che esiste nel repository ma
    // manca dal checkout) significa che il crawler ha lavorato con dati diversi da quelli di
    // produzione. Con una lacuna non parte nessun commit, nessun finalizzatore, nessun ledger.
    const failed = await prepareDelivery({ filter: !nothingLeft });
    if (failed) {
      if (failed.phase === 'gap-check') log(`crawler group ${groupId}: controllo delle lacune fallito (exit ${failed.code}): nessuna consegna`);
      result.ok = false; result.phase = failed.phase; result.exitCode = failed.code;
      return finish(result);
    }
    if (nothingLeft) log(`crawler group ${groupId}: nessun membro da consegnare oltre il commit intermedio`);
    result.commit = nothingLeft ? 0 : await execute(resolved.commit, { id: STEP.commit });
    stepsContext[STEP.finalizer] = { outcome: 'skipped', outputs: {} };
    const finalizerEnv = {
      CRAWLER_GENERATION_EXPECTED_CRAWLERS: restrictExpectedCrawlers(
        interpolate(resolved.finalizer.env.CRAWLER_GENERATION_EXPECTED_CRAWLERS, context), dueCrawlerIds),
      ...(early?.code === 0 ? { CRAWLER_GENERATION_EARLY_CRAWLERS: early.members.join(',') } : {}),
    };
    result.finalizer = await execute(resolved.finalizer, { id: STEP.finalizer, extraEnv: finalizerEnv });
    if (result.finalizer === 0) result.ledger = await execute(resolved.ledger, { id: 'ledger' });
    if (result.commit !== 0) { result.ok = false; result.phase = 'commit'; result.exitCode = result.commit; }
    else if (result.finalizer !== 0) { result.ok = false; result.phase = 'finalizer'; result.exitCode = result.finalizer; }
    else if (result.ledger !== 0) { result.ok = false; result.phase = 'ledger'; result.exitCode = result.ledger; }
  }
  // Informational, as in Actions the verdict of the group lists failed members.
  result.failGate = await execute(resolved.failGate, { id: 'fail-gate' });
  return finish(result);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  }
  return flags;
}

async function main(argv) {
  const [command, groupArg, ...rest] = argv;
  if (command === 'sparse-paths') {
    process.stdout.write(`${(await crawlerSparsePatterns()).join('\n')}\n`);
    return 0;
  }
  const plan = loadGroupPlan(groupArg);
  if (command === 'list') { process.stdout.write(`${launchMemberLines(plan).join('\n')}\n`); return 0; }
  if (command === 'script') { process.stdout.write(`${sharedLauncherScript(plan)}\n`); return 0; }
  if (command === 'run') {
    const flags = parseFlags(rest);
    const mode = flags.mode ?? 'shadow';
    const token = flags['generation-token'] ?? process.env.CRAWLER_GENERATION_TOKEN;
    if (!flags['wave-id'] || !token || !flags['state-dir']) throw new Error('run requires --wave-id, --state-dir and a generation token');
    const hooks = {};
    const hookRunner = (command) => (env) => new Promise((resolve) => {
      const child = spawn('bash', ['-c', command], { env, stdio: 'inherit' });
      child.on('close', (code) => resolve(code ?? 1));
      child.on('error', () => resolve(127));
    });
    if (flags['before-commit']) hooks.beforeCommit = hookRunner(flags['before-commit']);
    if (flags['gap-check']) hooks.gapCheck = hookRunner(flags['gap-check']);
    const result = await runGroup({
      group: groupArg,
      mode,
      waveId: flags['wave-id'],
      token,
      stateDir: flags['state-dir'],
      dueSlugs: flags.due ? flags.due.split(',').filter(Boolean) : null,
      ghToken: mode === 'commit' ? (process.env.GITHUB_PAT ?? '') : '',
      plan,
      hooks,
    });
    // Segnalazione del guasto di GRUPPO (gruppo non consegnato, ledger invalido, aggregato condiviso).
    // Solo in commit; fail-open: un errore di GitHub non cambia l'uscita del task.
    await reportGroupOutcome({ group: groupArg, result: { ...result, mode }, stateDir: flags['state-dir'], mode });
    console.log(`CRAWLER_WAVE_GROUP_RESULT ${JSON.stringify({ group: result.group ?? groupArg, mode, ok: result.ok, phase: result.phase ?? null, aggregate: result.aggregate ?? null, failGate: result.failGate ?? null })}`);
    return result.ok ? 0 : (result.exitCode || 1);
  }
  console.error('usage: crawler-group-launcher.mjs list|script <NN> | run <NN> --mode ... | sparse-paths');
  return 2;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
