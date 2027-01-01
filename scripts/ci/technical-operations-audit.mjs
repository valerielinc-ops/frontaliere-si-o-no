import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Audit deterministico dell'intero inventario GitHub Actions.
 *
 * L'audit non si limita ai workflow cambiati nella PR e non usa il nome del
 * file per decidere se un workflow appartiene alla flotta: un cron laterale o
 * un workflow di deploy rotto può invalidare un loop perfettamente sano.
 *
 * Controlla tre classi di difetti:
 *   1. struttura YAML e schema locale dei job/step;
 *   2. riferimenti irrisolti (needs, inputs, steps, script e action locali);
 *   3. segnali di estrazione dati senza una validazione visibile.
 *
 * Le azioni esterne sono intenzionalmente limitate: `--issue` apre o aggiorna
 * una issue canonica dal supervisore su main (schedule o dispatch) e lascia che il normale ciclo issue→PR→review
 * scelga la correzione. Il comando non modifica workflow o dati da solo.
 *
 * Uso:
 *   node scripts/ci/technical-operations-audit.mjs
 *   node scripts/ci/technical-operations-audit.mjs --json --report /tmp/a.json
 *   node scripts/ci/technical-operations-audit.mjs --issue --strict
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from '../lib/gh-exec-buffer.mjs';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { createGithubIssue, ensureLabelsExist } from '../lib/github-issue-creator.mjs';
import { loadLoopPolicy } from '../lib/loop-fleet-contract.mjs';
import { auditLoopFleetBindings, L11_WORKFLOW } from './loop-fleet-registry-audit.mjs';
import { lineAt } from './line-at.mjs';
import { workflowInputReferences } from './lib/workflow-input-references.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const WORKFLOW_DIR_NAME = path.join('.github', 'workflows');
export const DEFAULT_ISSUE_TITLE = 'Technical operations audit: workflow/data contract regressions';
export const L11_LOOP_ID = 'L11';
export const L11_REGISTRY_PATH = path.join('data', 'loop-fleet', 'loop-registry.json');
export const L11_METADATA_SCHEMA_VERSION = 1;
export const L11_ISSUE_CONTRACT_SCHEMA_VERSION = 1;
export const L11_ISSUE_CONTRACT_MARKER = '<!-- L11_ISSUE_CONTRACT:';
const HOUR_MS = 3_600_000;
const MAX_ISSUE_BODY_LENGTH = 60_000;
// `renderL11IssueContract` emits one JSON line; the greedy close captures the
// outer object even though the contract contains the nested `ttl` object.
const L11_ISSUE_CONTRACT_RE = /<!-- L11_ISSUE_CONTRACT:\s*(\{.*\})\s*-->/m;
export const PERMISSION_KEYS = new Set([
  'actions', 'attestations', 'checks', 'contents', 'deployments', 'discussions',
  'id-token', 'issues', 'models', 'packages', 'pages', 'pull-requests',
  'repository-projects', 'security-events', 'statuses',
]);
const INPUT_TYPES = new Set(['boolean', 'choice', 'environment', 'number', 'string']);
const WORKFLOW_RUN_TYPES = new Set(['completed', 'requested', 'in_progress']);
const STEP_ID_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const PATH_RE = /\b((?:scripts|functions|tests|\.github\/actions|\.github\/scripts)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|mts|ts|sh|yml|yaml))\b/g;
const DATA_PATH_RE = /\b((?:data|public\/data)\/[A-Za-z0-9_./-]+\.(?:json|jsonl|csv|ts))\b/g;
const OUTPUT_RE = /(?:echo|printf)\s+["']?([A-Za-z_][A-Za-z0-9_-]*)(?:=|<<)/g;
const SHELL_ASSIGNMENT_RE = /(?:^|[;\n])\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/gm;
const SHELL_OUTPUT_ALIAS_RE = /(?:^|[;\n])\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(?:"\$\{GITHUB_OUTPUT(?::-[^"$`(){};\s]+)?\}"|\$\{GITHUB_OUTPUT(?::-[^"$`(){};\s]+)?\}|\$GITHUB_OUTPUT)(?=\s*(?:#.*)?(?:;|\n|$))/gm;
const OUTPUT_HELPER_CALL_RE = /\b(?:write_output|writeOutput|writeGithubOutput|writeGithubOutputs|set_output|setOutput|emit_output|emitOutput)\s*\(\s*["'`]([A-Za-z_][A-Za-z0-9_-]*)(?:=|<<)/g;
const OUTPUT_HELPER_KV_CALL_RE = /\b(?:write_output|writeOutput|writeGithubOutput|writeGithubOutputs|set_output|setOutput|emit_output|emitOutput)\s*\(\s*["'`]([A-Za-z_][A-Za-z0-9_-]*)["'`]\s*,/g;
const OUTPUT_HELPER_SHELL_RE = /\b(?:write_output|writeOutput|writeGithubOutput|writeGithubOutputs|set_output|setOutput|emit_output|emitOutput)\s+["']?([A-Za-z_][A-Za-z0-9_-]*)["']?/g;
const OUTPUT_ACTIONS_FILE_RE = /\bappend(?:Actions|GitHub)File\s*\(\s*["']GITHUB_OUTPUT["']\s*,\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/g;
const MAX_LITERAL_SHELL_LOOP_VALUES = 32;
const LOCAL_MODULE_RE = /\b(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g;
const INVOKED_COMMAND_RE = /\b(?:node|bash|sh|tsx|bun|deno)\s+(?:--import\s+tsx\s+)?["']?(?:\.\/|\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)\/)?((?:scripts|functions|tests|\.github\/actions|\.github\/scripts)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|mts|ts|sh|yml|yaml))\b/g;
const SCRIPT_DIR_COMMAND_RE = /\b(?:bash|sh|source|\.)\s+["']?\$\{SCRIPT_DIR\}\/([^"'\s]+)/g;
const FILE_EXISTENCE_PATH_RE = /^(?:scripts|functions|tests|\.github\/actions|\.github\/scripts)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|mts|ts|sh|yml|yaml)$/;
const MAX_OUTPUT_REFERENCE_FILES = 16;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function lineFor(source, needle) {
  const index = typeof needle === 'string' ? source.indexOf(needle) : source.search(needle);
  if (index < 0) return 1;

  // Workflow files are generated in the hundreds of kilobytes and this helper
  // is called once per step, including for steps that produce no finding. The
  // shared helper indexes each source once and resolves matches with a binary
  // search instead of rescanning the whole prefix for every call.
  return lineAt(source, index);
}

function finding(file, rule, severity, message, line = 1, evidence = null) {
  return {
    file,
    line,
    rule,
    severity,
    message,
    ...(evidence ? { evidence } : {}),
  };
}

function dedupeFindings(findings) {
  const seen = new Set();
  return findings.filter((item) => {
    const key = [item.file, item.line, item.rule, item.severity, item.message].join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function workflowFiles(root = ROOT) {
  const directory = path.join(root, WORKFLOW_DIR_NAME);
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => path.join(WORKFLOW_DIR_NAME, entry.name))
    .sort();
}

export function normalizeTriggers(on) {
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((name) => [String(name), null]));
  return isRecord(on) ? on : {};
}

export function cronError(cron) {
  if (typeof cron !== 'string' || cron.trim() === '') return 'cron mancante o non stringa';
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return `cron con ${fields.length} campi: GitHub Actions richiede 5 campi`;

  const limits = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
    const field = fields[fieldIndex];
    for (const part of field.split(',')) {
      const [rangePart, stepPart] = part.split('/');
      if (part.split('/').length > 2 || !rangePart) {
        return `campo ${fieldIndex + 1} non valido: ${part}`;
      }
      if (stepPart !== undefined && (!/^\d+$/.test(stepPart) || Number(stepPart) < 1)) {
        return `step cron non valido: ${part}`;
      }
      const range = rangePart === '*' ? ['*'] : rangePart.split('-');
      if (range.length > 2 || range.some((value) => value !== '*' && !/^\d+$/.test(value))) {
        return `intervallo cron non valido: ${part}`;
      }
      const [minimum, maximum] = limits[fieldIndex];
      const numbers = range.filter((value) => value !== '*').map(Number);
      if (numbers.some((number) => number < minimum || number > maximum)) {
        return `valore cron fuori intervallo nel campo ${fieldIndex + 1}: ${part}`;
      }
      if (numbers.length === 2 && numbers[0] > numbers[1]) {
        return `intervallo cron decrescente: ${part}`;
      }
    }
  }
  return null;
}

function inputDefinitions(triggers) {
  const inputs = new Set();
  for (const triggerName of ['workflow_dispatch', 'workflow_call']) {
    const body = triggers[triggerName];
    if (!isRecord(body) || !isRecord(body.inputs)) continue;
    for (const name of Object.keys(body.inputs)) inputs.add(name);
  }
  return inputs;
}

function localReferenceExists(root, rawPath, workingDirectory = '.', exists = fs.existsSync, checkoutPaths = []) {
  if (rawPath.includes('${{')) return true;
  const cleanPath = rawPath.replace(/[),;:'"`]+$/g, '');
  const base = path.resolve(root, workingDirectory);
  const isActionReference = /(?:^|\/)\.github\/actions\//u.test(cleanPath);
  const referenceExists = (candidate) => {
    if (!isActionReference) return exists(candidate);
    return exists(path.join(candidate, 'action.yml'))
      || exists(path.join(candidate, 'action.yaml'));
  };
  const candidate = path.resolve(base, cleanPath);
  if (referenceExists(candidate)) return true;

  // A workflow may deliberately use an action from a repository checked out
  // into a runtime subdirectory (for example `./.portal-base/.github/...`).
  // The static audit cannot see that checkout tree, but it can verify the
  // same relative path in the repository source. Do not apply this fallback
  // to an undeclared checkout: a path that appears before its checkout step
  // must still fail closed.
  for (const checkoutPath of checkoutPaths) {
    const checkoutRoot = path.resolve(base, checkoutPath);
    const relative = path.relative(checkoutRoot, candidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    if (referenceExists(path.resolve(root, relative))) return true;
  }
  return false;
}

function staticWorkingDirectory(root, rawWorkingDirectory) {
  const value = typeof rawWorkingDirectory === 'string' && rawWorkingDirectory.trim()
    ? rawWorkingDirectory.trim()
    : '.';
  if (/\$\{\{|\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?/.test(value)) return null;
  const resolved = path.resolve(root, value);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return resolved;
}

function staticCheckoutPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const value = rawPath.trim().replaceAll('\\', '/');
  if (value.includes('${{') || value.includes('$(') || value.startsWith('/')) return null;
  const normalized = path.posix.normalize(value);
  if (normalized === '..' || normalized.startsWith('../')) return null;
  return normalized === '.' ? '.' : normalized.replace(/^\.\//u, '');
}

function checkoutPathFromStep(step) {
  if (!isRecord(step) || typeof step.uses !== 'string') return null;
  const action = step.uses.split('@', 1)[0].toLowerCase();
  return action === 'actions/checkout' ? staticCheckoutPath(step.with?.path) : null;
}

function checkoutPathForWorkingDirectory(root, workingRoot, checkoutPaths) {
  if (workingRoot === null) return null;
  const relative = path.relative(root, workingRoot).split(path.sep).join('/');
  return [...checkoutPaths]
    .filter((checkoutPath) => checkoutPath !== '.'
      && (relative === checkoutPath || relative.startsWith(`${checkoutPath}/`)))
    .sort((a, b) => b.length - a.length)[0] || null;
}

function localReusableWorkflowPath(value) {
  if (typeof value !== 'string' || !value.startsWith('./.github/workflows/')) return null;
  return value.split('@', 1)[0].slice(2);
}

function isShellComment(source, offset) {
  const raw = String(source || '');
  const lineStart = raw.lastIndexOf('\n', offset) + 1;
  let quote = null;
  let escaped = false;
  for (let index = lineStart; index < offset; index += 1) {
    const char = raw[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && char === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '\'' || char === '"') {
      quote = char;
      continue;
    }
    if (char === '#') {
      const previous = index === lineStart ? '' : raw[index - 1];
      if (previous === '' || /\s/u.test(previous) || ';|&(){}<>'.includes(previous)) return true;
    }
  }
  return false;
}

const PRINT_COMMANDS = new Set(['echo', 'printf']);
const SHELL_COMMAND_PREFIX_WORDS = new Set(['!', '{', 'do', 'elif', 'else', 'if', 'then', 'time', 'until', 'while']);

/**
 * Ranges of quoted shell strings that are arguments of `echo`/`printf`: text
 * the step prints (a PR body, a summary line), not a command it executes. A
 * double-quoted string with `$(...)` or a backtick still runs that command and
 * is therefore excluded. The current simple command survives a backslash-newline
 * continuation, so `printf '%s\n' \` followed by a quoted line is still printf.
 */
function printedQuotedRanges(source) {
  const raw = String(source || '');
  const ranges = [];
  let command = '';
  let quote = null;
  let start = -1;
  let escaped = false;
  let comment = false;
  const commandWord = () => command.trim().split(/\s+/)
    .find((word) => !SHELL_COMMAND_PREFIX_WORDS.has(word) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) || '';
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (quote) {
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && char === '\\') {
        escaped = true;
        continue;
      }
      if (char !== quote) continue;
      const content = raw.slice(start, index);
      const executes = quote === '"' && /\$\(|`/.test(content);
      if (PRINT_COMMANDS.has(commandWord()) && !executes) ranges.push({ start, end: index });
      quote = null;
      continue;
    }
    if (comment) {
      if (char === '\n') {
        comment = false;
        command = '';
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      command += char === '\n' ? ' ' : char;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '#' && (index === 0 || /[\s;&|()]/.test(raw[index - 1]))) {
      comment = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      start = index + 1;
      command += 'Q';
      continue;
    }
    if (char === '\n' || char === ';' || char === '|' || char === '&' || char === '(' || char === ')') {
      command = '';
      continue;
    }
    command += char;
  }
  return ranges;
}

function extractCommandPaths(run) {
  const paths = [];
  const source = String(run || '');
  const printed = printedQuotedRanges(source);
  for (const match of source.matchAll(PATH_RE)) {
    const candidate = match[1].replace(/[),;:'"`]+$/g, '');
    const offset = match.index ?? 0;
    if (printed.some(({ start, end }) => offset >= start && offset < end)) continue;
    if (!candidate.includes('${{') && !isShellComment(source, offset)) paths.push(candidate);
  }
  return [...new Set(paths)];
}

function extractLocalModulePaths(source) {
  return [...new Set([...String(source || '').matchAll(LOCAL_MODULE_RE)].map((match) => match[1]))];
}

function extractInvokedCommandReferences(source) {
  return [...String(source || '').matchAll(INVOKED_COMMAND_RE)].map((match) => ({
    path: match[1].replace(/[),;:'"`]+$/g, ''),
    index: match.index ?? 0,
  }));
}

function extractInvokedCommandPaths(source) {
  return [...new Set(extractInvokedCommandReferences(source).map((match) => match.path))];
}

function extractScriptDirCommands(source) {
  return [...new Set([...String(source || '').matchAll(SCRIPT_DIR_COMMAND_RE)].map((match) => match[1]))];
}

function extractDataPaths(run) {
  return [...new Set([...String(run || '').matchAll(DATA_PATH_RE)].map((match) => match[1]))];
}

const TEMPORARY_SHELL_PATH = Symbol();

function shellDataPathAssignments(source) {
  const assignments = new Map();
  const { commands } = parseShellCommands(source);
  for (const command of commands) {
    const words = command.name === 'export' ? command.args : [command.nameToken, ...command.args];
    for (const token of words) {
      if (!token || token.type !== 'word' || token.quotedOnly) break;
      const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(token.value);
      if (!assignment) break;
      const valueSource = source.slice(token.start + assignment[1].length + 1);
      const temporary = /^(?:"\$\(\s*mktemp\s*\)"|\$\(\s*mktemp\s*\))(?=[\s;&|]|$)/u.test(valueSource);
      assignments.set(assignment[1], temporary ? TEMPORARY_SHELL_PATH : assignment[2]);
    }
  }
  return assignments;
}

function resolveShellDataPath(value, assignments, seen = new Set()) {
  const token = String(value || '').trim();
  const variable = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))(\/.*)?$/.exec(token);
  if (variable) {
    const name = variable[1] || variable[2];
    if (seen.has(name) || !assignments.has(name)) return null;
    if (assignments.get(name) === TEMPORARY_SHELL_PATH) return null;
    seen.add(name);
    return resolveShellDataPath(`${assignments.get(name)}${variable[3] || ''}`, assignments, seen);
  }
  const match = /^(?:\.\/)?((?:data|public\/data)\/[A-Za-z0-9_./-]+\.(?:json|jsonl|csv|ts))$/i.exec(token);
  return match?.[1] || null;
}

function isKnownNonDataShellTarget(value, assignments, seen = new Set()) {
  const token = String(value || '').trim();
  const variable = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))(\/.*)?$/.exec(token);
  if (variable) {
    const name = variable[1] || variable[2];
    if (seen.has(name)) return false;
    if (assignments.has(name)) {
      if (assignments.get(name) === TEMPORARY_SHELL_PATH) return true;
      seen.add(name);
      return isKnownNonDataShellTarget(`${assignments.get(name)}${variable[3] || ''}`, assignments, seen);
    }
    return ['GITHUB_ENV', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'RUNNER_TEMP', 'TMPDIR'].includes(name);
  }
  if (/^(?:\.\/)?(?:data|public\/data)(?:\/|$)/i.test(token) || token.includes('$')) return false;
  return true;
}

function isSafeRelativePath(value) {
  return /^[A-Za-z0-9._/-]+$/u.test(value)
    && !value.startsWith('/')
    && value.split('/').every((part) => part && part !== '.' && part !== '..');
}

/**
 * Identify only the redirection command that is directly fed by its matching
 * `git show "HEAD:path"` command. A path set would also exempt an unrelated
 * later `> path`, which is a real rewrite.
 *
 * @param {string} source
 * @returns {Set<number>}
 */
function materializedHeadTargetStarts(source) {
  const { commands } = parseShellCommands(source);
  const starts = new Set();
  for (let index = 0; index < commands.length - 1; index += 1) {
    const producer = commands[index];
    const target = commands[index + 1];
    if (producer.name !== 'git'
      || producer.operatorAfter !== '>'
      || target.operatorBefore !== '>'
      || target.args.length > 0
      || producer.args.length !== 2
      || producer.args[0].value !== 'show') continue;
    const sourceReference = producer.args[1].value;
    if (!sourceReference.startsWith('HEAD:')) continue;
    const sourcePath = sourceReference.slice('HEAD:'.length);
    if (sourcePath && sourcePath === target.name && isSafeRelativePath(sourcePath)) {
      starts.add(target.start);
    }
  }
  return starts;
}

export function extractDataWritePaths(run, operationalRun) {
  const dataPaths = extractDataPaths(operationalRun);
  if (dataPaths.length === 0 || !/(?:\bgit\s+(?:add|commit)\b|(?:>>?|>\|))/i.test(operationalRun)) return [];

  const assignments = shellDataPathAssignments(run);
  const { commands } = parseShellCommands(operationalRun);
  const materializedHeadTargets = materializedHeadTargetStarts(run);
  const written = new Set();
  const staged = new Set();
  let broadStage = false;
  let unresolvedTarget = false;
  let commitWithoutKnownTargets = false;

  for (const command of commands) {
    if (['>', '>>', '>|'].includes(command.operatorBefore)) {
      const target = resolveShellDataPath(command.name, assignments);
      // `git show "HEAD:path" > path` only materializes a tracked blob that
      // sparse checkout intentionally omitted. It is not a generated-data
      // write and cannot publish a value without a later explicit stage or
      // commit, so do not make the data-write guard demand a schema check for
      // this read-only checkout repair.
      const isHeadMaterialization = command.operatorBefore === '>'
        && command.args.length === 0
        && target
        && materializedHeadTargets.has(command.start);
      if (isHeadMaterialization) continue;
      if (target) written.add(target);
      else if (!isKnownNonDataShellTarget(command.name, assignments)
        && (/\$|(?:^|\/)data\//.test(command.name) || /\$|(?:^|\/)data\//.test(command.args.map((token) => token.value).join(' ')))) {
        unresolvedTarget = true;
      }
    }

    const words = [command.nameToken, ...command.args]
      .filter((token) => token?.type === 'word');
    let commandIndex = 0;
    while (commandIndex < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[commandIndex].value)) {
      commandIndex += 1;
    }
    if (words[commandIndex]?.value !== 'git') continue;

    const subcommand = words[commandIndex + 1]?.value;
    const args = words.slice(commandIndex + 2).map((token) => token.value);
    if (subcommand === 'add') {
      let afterSeparator = false;
      for (const arg of args) {
        if (arg === '--' && !afterSeparator) {
          afterSeparator = true;
          continue;
        }
        if (!afterSeparator && arg.startsWith('-')) {
          if (['-A', '--all', '-u', '--update'].includes(arg)) broadStage = true;
          continue;
        }
        const target = resolveShellDataPath(arg, assignments);
        if (target) staged.add(target);
        else if (arg === '.' || arg === '..' || arg.includes('*') || arg.startsWith('$')) broadStage = true;
      }
    }

    if (subcommand === 'commit') {
      const separator = args.indexOf('--');
      const commitPathArgs = separator >= 0 ? args.slice(separator + 1) : [];
      for (const arg of commitPathArgs) {
        const target = resolveShellDataPath(arg, assignments);
        if (target) written.add(target);
        else unresolvedTarget = true;
      }
      if (commitPathArgs.length === 0) {
        if (args.some((arg) => arg === '-a' || arg === '--all') || staged.size === 0) {
          commitWithoutKnownTargets = true;
        } else {
          for (const target of staged) written.add(target);
        }
      }
    }
  }

  for (const target of staged) written.add(target);
  if (broadStage || unresolvedTarget || commitWithoutKnownTargets) {
    for (const candidate of dataPaths) written.add(candidate);
  }
  return [...written];
}

const SHELL_KEYWORDS = new Set(['case', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'if', 'in', 'then', 'until', 'while']);
const SHELL_COMMENT_PRECEDERS = new Set([';', '&', '|', '(', ')', '{', '}', '<', '>']);
const SHELL_OPERATORS = [';&', ';;&', '||', '&&', '|&', ';;', '>>', '<<', '>&', '<&', '>|', ';', '|', '&', '(', ')', '{', '}', '<', '>'];
const DATA_WRITE_VALIDATION_RE = /\b(?:validat(?:e|ion)|audit|check|assert|test|strict|quality|schema|diff)\b/i;

function shellTokens(source) {
  const raw = String(source || '');
  const tokens = [];
  let value = '';
  let start = -1;
  let unquoted = false;
  let quote = null;
  let escaped = false;
  let comment = false;

  const append = (char, isUnquoted, index) => {
    if (start < 0) start = index;
    value += char;
    if (isUnquoted) unquoted = true;
  };
  const flush = (end) => {
    if (start < 0) return;
    tokens.push({
      type: 'word',
      value,
      start,
      end,
      quotedOnly: !unquoted,
    });
    value = '';
    start = -1;
    unquoted = false;
  };
  const operatorAt = (index) => SHELL_OPERATORS.find((operator) => raw.startsWith(operator, index)) || null;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (comment) {
      if (char === '\n') comment = false;
      continue;
    }
    if (quote) {
      if (quote === '"' && escaped) {
        append(char, false, index);
        escaped = false;
        continue;
      }
      if (quote === '"' && char === '\\') {
        append(char, false, index);
        escaped = true;
        continue;
      }
      if (char === quote) {
        quote = null;
        continue;
      }
      append(char, false, index);
      continue;
    }
    if (escaped) {
      if (char !== '\n') append(char, true, index);
      else if (value.length === 0) {
        // A standalone `\` before a continued line is syntax, not an empty
        // shell word. Keep a preceding word open when the continuation joins
        // tokens (for example `foo\\\nbar`), but discard this empty token so
        // a redirection target on the next indented line remains the target.
        start = -1;
        unquoted = false;
      }
      escaped = false;
      continue;
    }
    if (char === '\\') {
      if (start < 0) start = index;
      escaped = true;
      unquoted = true;
      continue;
    }
    if (char === '\'' || char === '"') {
      if (start < 0) start = index;
      quote = char;
      continue;
    }
    if (char === '#'
      && start < 0
      && (index === 0 || /\s/u.test(raw[index - 1]) || SHELL_COMMENT_PRECEDERS.has(raw[index - 1]))) {
      comment = true;
      continue;
    }
    if (char === '\n') {
      flush(index);
      tokens.push({ type: 'operator', value: '\n', start: index, end: index + 1 });
      continue;
    }
    if (/\s/u.test(char)) {
      flush(index);
      continue;
    }
    const operator = operatorAt(index);
    if (operator) {
      flush(index);
      tokens.push({ type: 'operator', value: operator, start: index, end: index + operator.length });
      index += operator.length - 1;
      continue;
    }
    append(char, true, index);
  }
  if (escaped) append('\\', true, raw.length - 1);
  flush(raw.length);
  return tokens;
}

function parseShellCommands(source) {
  const tokens = shellTokens(source);
  const commands = [];
  const keywordTokens = [];
  let segment = [];
  let operatorBefore = null;

  const flush = (operatorAfter = null) => {
    if (segment.length === 0) {
      operatorBefore = operatorAfter;
      return;
    }
    const prefixKeywords = [];
    let commandIndex = -1;
    for (let index = 0; index < segment.length; index += 1) {
      const token = segment[index];
      if (commandIndex < 0 && token.type === 'word' && !token.quotedOnly && SHELL_KEYWORDS.has(token.value)) {
        prefixKeywords.push(token.value);
        keywordTokens.push(token);
        continue;
      }
      if (commandIndex < 0 && token.type === 'word') {
        commandIndex = index;
      }
    }
    if (commandIndex >= 0) {
      const commandToken = segment[commandIndex];
      commands.push({
        name: commandToken.value,
        nameToken: commandToken,
        args: segment.slice(commandIndex + 1),
        start: commandToken.start,
        end: segment.at(-1).end,
        operatorBefore,
        operatorAfter,
        prefixKeywords,
      });
    }
    segment = [];
    operatorBefore = operatorAfter;
  };

  for (const token of tokens) {
    if (token.type === 'operator') flush(token.value);
    else segment.push(token);
  }
  flush();
  return { tokens, commands, keywordTokens };
}

function shellConditionalBranches(parsed) {
  const branches = [];
  const stack = [];
  for (const token of parsed.keywordTokens) {
    if (token.value === 'if') {
      const branch = { conditionStart: token, then: null, bodyEnd: null };
      stack.push({ branches: [branch], current: branch });
      branches.push(branch);
    } else if (token.value === 'elif') {
      const block = stack.at(-1);
      if (!block) continue;
      if (block.current.then && !block.current.bodyEnd) block.current.bodyEnd = token;
      const branch = { conditionStart: token, then: null, bodyEnd: null };
      block.branches.push(branch);
      block.current = branch;
      branches.push(branch);
    } else if (token.value === 'then') {
      const block = stack.at(-1);
      if (block && !block.current.then) block.current.then = token;
    } else if (token.value === 'else') {
      const block = stack.at(-1);
      if (block && block.current.then && !block.current.bodyEnd) block.current.bodyEnd = token;
    } else if (token.value === 'fi') {
      const block = stack.pop();
      if (block && block.current.then && !block.current.bodyEnd) block.current.bodyEnd = token;
    }
  }
  return branches.filter((branch) => branch.then && branch.bodyEnd);
}

function shellErrexitChange(command) {
  if (command.name !== 'set') return null;
  const values = command.args
    .filter((token) => token.type === 'word')
    .map((token) => token.value);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === '+e' || (value === '+o' && values[index + 1] === 'errexit')) return false;
    if (value === '-e' || (/^-[^-]*e/.test(value) && value !== '-o')
      || (value === '-o' && values[index + 1] === 'errexit')) return true;
  }
  return null;
}

function shellErrexitEnabledBefore(parsed, target) {
  let enabled = true;
  for (const command of parsed.commands) {
    if (command.start >= target.start) break;
    const change = shellErrexitChange(command);
    if (change !== null) enabled = change;
  }
  return enabled;
}

function shellValidationIsGuarded(source, parsed, command) {
  if (command.name === '!' && command.prefixKeywords.includes('if')) {
    const branch = shellConditionalBranches(parsed)
      .filter((candidate) => command.start > candidate.conditionStart.end
        && command.end <= candidate.then.start)
      .sort((left, right) => right.conditionStart.start - left.conditionStart.start)[0];
    return Boolean(branch && /\bexit(?:\s|;|$)/.test(source.slice(branch.then.end, branch.bodyEnd.start)));
  }
  if (command.operatorAfter !== '||') return false;
  const commandIndex = parsed.commands.indexOf(command);
  if (parsed.commands[commandIndex + 1]?.name === 'exit') return true;
  const block = /^\s*\|\|\s*\{([\s\S]*?)\}/.exec(source.slice(command.end));
  return Boolean(block && /\bexit(?:\s|;|$)/.test(block[1]));
}

function hasEffectiveDataValidation(operationalRun) {
  const parsed = parseShellCommands(operationalRun);
  const validationCommands = parsed.commands.filter((command) =>
    DATA_WRITE_VALIDATION_RE.test(operationalRun.slice(command.start, command.end)));
  if (validationCommands.length === 0) return false;
  return validationCommands.every((command) =>
    shellErrexitEnabledBefore(parsed, command) || shellValidationIsGuarded(operationalRun, parsed, command));
}

function fileExistencePath(command) {
  if (command.nameToken.quotedOnly) return null;
  const values = command.args.map((token) => token.value);
  const path = command.name === 'test' && values.length === 2 && values[0] === '-f'
    ? values[1]
    : command.name === '[' && values.length === 3 && values[0] === '-f' && values[2] === ']'
      ? values[1]
      : null;
  return path && FILE_EXISTENCE_PATH_RE.test(path) ? path : null;
}

function hasShellOperator(parsed, start, end, value) {
  return parsed.tokens.some((token) => token.type === 'operator'
    && token.value === value
    && token.start >= start
    && token.end <= end);
}

/**
 * Return literal files checked by the same shell step before it invokes a
 * command. A dynamic checkout is not statically inspectable from the control
 * checkout, but an explicit runtime `test -f` is a real, fail-closed proof of
 * the file that the following command will execute. Variable-based checks are
 * deliberately not accepted: the audit must not turn an unbounded loop into a
 * claim about a particular script.
 */
function extractFileExistenceAssertions(run) {
  const parsed = parseShellCommands(run);
  const branches = shellConditionalBranches(parsed);
  const assertions = new Map();
  const addAssertion = (path, assertion) => {
    const current = assertions.get(path) || [];
    current.push(assertion);
    assertions.set(path, current);
  };
  for (const command of parsed.commands) {
    const path = fileExistencePath(command);
    if (!path || command.prefixKeywords.includes('!')) continue;
    const conditionBranch = branches
      .filter((branch) => command.start > branch.conditionStart.end
        && command.end <= branch.then.start)
      .sort((left, right) => right.conditionStart.start - left.conditionStart.start)[0];
    if (conditionBranch) {
      if (hasShellOperator(parsed, command.end, conditionBranch.then.start, '||')) continue;
      addAssertion(path, {
        index: command.start,
        scope: { start: conditionBranch.then.end, end: conditionBranch.bodyEnd.start },
      });
      continue;
    }
    // GitHub's default bash shell is fail-fast. Only a complete command
    // followed by a command-list boundary is accepted here; constructs such
    // as `test -f file || true` are intentionally not proof of execution.
    if (command.prefixKeywords.length === 0
      && (command.operatorAfter === null || ['\n', ';', ')', '}'].includes(command.operatorAfter))) {
      addAssertion(path, { index: command.start, scope: null });
    }
  }
  return assertions;
}

/**
 * Remove shell string contents before looking for operational commands.
 * Workflow steps often print a copy/paste recipe containing `git add` and a
 * data path; those words are documentation, not a write performed by the
 * step. Preserve newlines so finding line numbers remain stable. When enabled,
 * preserve a quoted data path only after an operational `git add` or shell
 * redirection, so real quoted writes remain visible without reviving recipes.
 */
function shellOperationalText(run, { preserveQuotedWritePaths = false } = {}) {
  const source = String(run || '');
  const output = [];
  let line = '';
  let doubleQuoted = false;
  let comment = false;
  let escaped = false;
  let quote = null;
  let quotePrefix = '';
  let quoteContent = '';
  // This is the current shell command, not the current physical line. Keep it
  // separate from the masked output so a quoted data path can still inherit
  // the operational `git add`/redirection prefix across escaped newlines.
  let logicalCommand = '';
  let trailingBackslashes = 0;

  const append = (text) => {
    output.push(text);
    const parts = text.split('\n');
    line = parts.length > 1 ? parts.at(-1) : `${line}${text}`;
    for (const char of text) {
      // GitHub's YAML parser normally gives us LF, but accepting CRLF here
      // keeps the shell-context state independent of the source line ending.
      if (char === '\r') continue;
      if (char === '\n') {
        // A shell continuation is present only after an odd number of trailing
        // backslashes. Remove the continuation slash but retain the command
        // prefix while the next physical line is appended.
        if (trailingBackslashes % 2 === 1) logicalCommand = logicalCommand.slice(0, -1);
        else logicalCommand = '';
        trailingBackslashes = 0;
      } else {
        logicalCommand += char;
        trailingBackslashes = char === '\\' ? trailingBackslashes + 1 : 0;
      }
    }
  };
  const mask = (text) => append([...text].map((char) => char === '\n' ? '\n' : ' ').join(''));
  const quotedPathIsOperational = (content) => {
    if (!preserveQuotedWritePaths) return false;
    const command = quotePrefix.split(/&&|\|\||[;|]/).at(-1) || '';
    const writeTarget = /\bgit\s+add\b[^\n]*$|(?:>>|>)\s*$/i.test(command);
    const literalDataPath = /^(?:data|public\/data)\/[A-Za-z0-9_./-]+\.(?:json|jsonl|csv|ts)$/i.test(content);
    const variableReference = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(content);
    const assignmentValue = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=$/.test(command);
    return (writeTarget && (literalDataPath || variableReference))
      || (assignmentValue && literalDataPath);
  };

  for (const char of source) {
    if (quote) {
      if (doubleQuoted && escaped) {
        quoteContent += char;
        escaped = false;
        continue;
      }
      if (doubleQuoted && char === '\\') {
        quoteContent += char;
        escaped = true;
        continue;
      }
      if (char === quote) {
        if (quotedPathIsOperational(quoteContent)) append(quoteContent);
        else mask(quoteContent);
        mask(char);
        quote = null;
        doubleQuoted = false;
        escaped = false;
        quoteContent = '';
        continue;
      }
      quoteContent += char;
      continue;
    }
    if (comment) {
      if (char === '\n') comment = false;
      mask(char);
      continue;
    }
    if (escaped) {
      escaped = false;
      mask(char);
      continue;
    }
    if (doubleQuoted && char === '\\') {
      escaped = true;
      mask(char);
      continue;
    }
    if (!doubleQuoted && char === '#') {
      comment = true;
      mask(char);
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      doubleQuoted = char === '"';
      quotePrefix = logicalCommand;
      quoteContent = '';
      mask(char);
      continue;
    }
    append(char);
  }
  if (quoteContent) {
    mask(quoteContent);
  }
  return output.join('');
}

function stringLiterals(source) {
  const raw = String(source || '');
  const literals = [];
  let quote = null;
  let start = -1;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    const next = raw[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) {
        literals.push({ value: raw.slice(start, index), start, end: index + 1 });
        quote = null;
        start = -1;
      }
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '#') {
      lineComment = true;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      start = index + 1;
    }
  }
  return literals;
}

/**
 * Preserve source offsets while hiding JavaScript comments, quoted literals,
 * and regex literals from lexical scans. Newlines remain intact for line
 * accounting.
 */
function maskCommentsAndLiterals(source) {
  const raw = String(source || '');
  const masked = raw.split('');
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  let canStartRegex = true;
  let lastTokenKind = null;
  const regexPrefixKeywords = new Set([
    'case', 'default', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',
    'of', 'return', 'throw', 'typeof', 'void', 'while', 'with', 'yield',
  ]);
  const isIdentifierStart = (char) => /[A-Za-z_$]/u.test(char || '');
  const isIdentifierPart = (char) => /[A-Za-z0-9_$]/u.test(char || '');
  const setToken = (kind, startsRegex) => {
    lastTokenKind = kind;
    canStartRegex = startsRegex;
  };
  const regexLiteralEnd = (start) => {
    let regexEscaped = false;
    let characterClass = false;
    for (let cursor = start + 1; cursor < raw.length; cursor += 1) {
      const char = raw[cursor];
      if (char === '\n' || char === '\r') return -1;
      if (regexEscaped) {
        regexEscaped = false;
        continue;
      }
      if (char === '\\') {
        regexEscaped = true;
        continue;
      }
      if (characterClass) {
        if (char === ']') characterClass = false;
        continue;
      }
      if (char === '[') {
        characterClass = true;
        continue;
      }
      if (char !== '/') continue;
      cursor += 1;
      while (isIdentifierPart(raw[cursor])) cursor += 1;
      return cursor;
    }
    return -1;
  };
  const mask = (index) => {
    if (raw[index] !== '\n' && raw[index] !== '\r') masked[index] = ' ';
  };

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    const next = raw[index + 1];
    if (lineComment) {
      mask(index);
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      mask(index);
      if (char === '*' && next === '/') {
        mask(index + 1);
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      mask(index);
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) {
        quote = null;
        setToken('literal', false);
      }
      continue;
    }
    if (char === '/' && next === '/') {
      mask(index);
      mask(index + 1);
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      mask(index);
      mask(index + 1);
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      mask(index);
      quote = char;
      escaped = false;
      setToken('literal', false);
      continue;
    }
    if (/\s/u.test(char)) continue;
    if (char === '/' && canStartRegex) {
      const end = regexLiteralEnd(index);
      if (end >= 0) {
        for (let cursor = index; cursor < end; cursor += 1) mask(cursor);
        index = end - 1;
        setToken('literal', false);
        continue;
      }
    }
    if (char === '/') {
      // A slash after an expression is division; after it, another slash may
      // begin the following regex operand. Do not mask either expression here.
      setToken('operator', true);
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = index + 1;
      while (isIdentifierPart(raw[end])) end += 1;
      const word = raw.slice(index, end);
      const startsRegex = lastTokenKind !== 'member-access' && regexPrefixKeywords.has(word);
      setToken('identifier', startsRegex);
      index = end - 1;
      continue;
    }
    if (/[0-9]/u.test(char)) {
      let end = index + 1;
      while (/[0-9A-Za-z_]/u.test(raw[end] || '')) end += 1;
      setToken('literal', false);
      index = end - 1;
      continue;
    }
    if ((char === '+' && next === '+') || (char === '-' && next === '-')) {
      const postfix = lastTokenKind === 'identifier' || lastTokenKind === 'literal' || lastTokenKind === 'close';
      setToken('operator', !postfix);
      index += 1;
      continue;
    }
    if (char === '(' || char === '[' || char === '{' || char === ',' || char === ';'
      || char === ':' || char === '?' || char === '=' || char === '!' || char === '&'
      || char === '|' || char === '+' || char === '-' || char === '*' || char === '%'
      || char === '^' || char === '~' || char === '<' || char === '>') {
      setToken('operator', true);
      continue;
    }
    if (char === ')' || char === ']' || char === '}') {
      setToken('close', false);
      continue;
    }
    if (char === '.') {
      setToken('member-access', false);
      continue;
    }
    setToken('other', false);
  }
  return masked.join('');
}

function matchingParen(source, openingIndex) {
  const raw = String(source || '');
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = openingIndex; index < raw.length; index += 1) {
    const char = raw[index];
    const next = raw[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function inlineShellCommandStart(source, lineStart) {
  const raw = String(source || '');
  let cursor = lineStart;
  for (let distance = 0; distance < 32 && cursor > 0; distance += 1) {
    const previousEnd = cursor - 1;
    const previousStart = raw.lastIndexOf('\n', previousEnd - 1) + 1;
    const line = raw.slice(previousStart, previousEnd);
    if (/^\s*(?:node|nodejs)\b.*(?:\s-e\b|\s--eval\b)/u.test(line)) return previousStart;
    cursor = previousStart;
  }
  return lineStart;
}

function heredocOutputRanges(source) {
  const raw = String(source || '');
  const ranges = [];
  const heredocRes = [
    /(?:>>|>)\s*["']?\$GITHUB_OUTPUT["']?\s+<<-?\s*(?:(['"])([A-Za-z_][A-Za-z0-9_]*)\1|([A-Za-z_][A-Za-z0-9_]*))[^\r\n]*(?:\r?\n|$)/g,
    /<<-?\s*(?:(['"])([A-Za-z_][A-Za-z0-9_]*)\1|([A-Za-z_][A-Za-z0-9_]*))\s+(?:>>|>)\s*["']?\$GITHUB_OUTPUT["']?[^\r\n]*(?:\r?\n|$)/g,
  ];
  for (const heredocRe of heredocRes) {
    for (const match of raw.matchAll(heredocRe)) {
      const rangeStart = match.index ?? 0;
      const bodyStart = rangeStart + match[0].length;
      const delimiter = match[2] || match[3] || match[5] || match[6];
      const indentation = match[0].includes('<<-') ? '[\\t]*' : '';
      const terminatorRe = new RegExp(`^${indentation}${delimiter}[ \\t]*(?:\\r?\\n|$)`, 'm');
      const terminator = raw.slice(bodyStart).match(terminatorRe);
      ranges.push({
        start: rangeStart,
        end: terminator ? bodyStart + (terminator.index ?? 0) : raw.length,
      });
    }
  }
  return ranges;
}

function assignmentNameStart(match) {
  return (match.index ?? 0) + match[0].lastIndexOf(match[1]);
}

/**
 * Track only shell variables whose current assignment is a direct, static
 * alias of GITHUB_OUTPUT. Dynamic aliases stay unknown so an audit warning is
 * still emitted when the destination cannot be proven from the source.
 */
function shellOutputAliasBindings(source) {
  const raw = String(source || '');
  if (!raw.includes('$GITHUB_OUTPUT') && !raw.includes('${GITHUB_OUTPUT')) return [];
  const aliases = [...raw.matchAll(SHELL_OUTPUT_ALIAS_RE)];
  if (aliases.length === 0) return [];
  const outputAliasStarts = new Set(aliases.map((match) => assignmentNameStart(match)));
  return [...raw.matchAll(SHELL_ASSIGNMENT_RE)].map((match) => ({
    name: match[1],
    index: assignmentNameStart(match),
    outputAlias: outputAliasStarts.has(assignmentNameStart(match)),
  }));
}

function destructuredGithubOutputAliases(source) {
  const raw = String(source || '');
  const aliases = new Set();
  const destructuringRe = /\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*process\.env\b/g;
  for (const match of raw.matchAll(destructuringRe)) {
    for (const property of match[1].split(',')) {
      const output = /^\s*GITHUB_OUTPUT(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?(?:\s*=.*)?\s*$/u.exec(property);
      if (output) aliases.add(output[1] || 'GITHUB_OUTPUT');
    }
  }
  return aliases;
}

function latestShellAssignment(bindings, name, beforeIndex) {
  let latest = null;
  for (const binding of bindings) {
    if (binding.name !== name || binding.index >= beforeIndex) continue;
    if (!latest || binding.index > latest.index) latest = binding;
  }
  return latest;
}

/**
 * Find shell redirections to GITHUB_OUTPUT or to a proven shell alias. The
 * scanner ignores quoted text and comments, then limits each range to the
 * command's shell statement so unrelated literals cannot become outputs.
 */
function shellOutputRedirectRanges(source, bindings) {
  const raw = String(source || '');
  if (!raw.includes('>') || (bindings.length === 0 && !raw.includes('$GITHUB_OUTPUT'))) return [];
  const ranges = [];
  let quote = null;
  let escaped = false;
  let lineStart = 0;
  while (lineStart < raw.length) {
    const newline = raw.indexOf('\n', lineStart);
    const lineEnd = newline < 0 ? raw.length : newline;
    const line = raw.slice(lineStart, lineEnd);
    if (!/^\s*(?:#|\/\/)/u.test(line)) {
      for (let offset = 0; offset < line.length; offset += 1) {
        const char = line[offset];
        if (quote) {
          if (escaped) {
            escaped = false;
          } else if (char === '\\') {
            escaped = true;
          } else if (char === quote) {
            quote = null;
          }
          continue;
        }
        if (char === "'" || char === '"' || char === '`') {
          quote = char;
          continue;
        }
        if (char === '#' && (offset === 0 || /\s/u.test(line[offset - 1]))) break;
        if (char !== '>') continue;

        let targetOffset = offset + 1;
        if (line[targetOffset] === '>') targetOffset += 1;
        while (/\s/u.test(line[targetOffset] || '')) targetOffset += 1;
        const quoted = line[targetOffset] === '"';
        if (quoted) targetOffset += 1;
        if (line[targetOffset] === "'") continue;

        const variable = line.slice(targetOffset).match(
          /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]+)?\}|^\$([A-Za-z_][A-Za-z0-9_]*)/u,
        );
        if (!variable) continue;
        const name = variable[1] || variable[2];
        const variableEnd = targetOffset + variable[0].length;
        const targetEndsHere = quoted
          ? line[variableEnd] === '"'
          : !/[A-Za-z0-9_$/{]/u.test(line[variableEnd] || '');
        if (!targetEndsHere) continue;
        const isOutput = name === 'GITHUB_OUTPUT'
          || latestShellAssignment(bindings, name, lineStart + offset)?.outputAlias === true;
        if (isOutput) {
          let commandStart = inlineShellCommandStart(raw, lineStart);
          while (commandStart > 0) {
            const previousEnd = commandStart - 1;
            const previousStart = raw.lastIndexOf('\n', previousEnd - 1) + 1;
            if (!/\\\s*$/u.test(raw.slice(previousStart, previousEnd))) break;
            commandStart = previousStart;
          }
          ranges.push({ start: commandStart, end: lineEnd });
          break;
        }
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return ranges;
}

function outputSinkRanges(source) {
  const raw = String(source || '');
  const shellBindings = shellOutputAliasBindings(raw);
  const outputVariables = new Set(['process.env.GITHUB_OUTPUT', 'env.GITHUB_OUTPUT']);
  for (const alias of destructuredGithubOutputAliases(raw)) outputVariables.add(alias);
  for (const match of raw.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*process\.env\.GITHUB_OUTPUT\b/g)) {
    outputVariables.add(match[1]);
  }
  const variableAlternation = [...outputVariables]
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const sinkRe = new RegExp(
    '\\b(?:appendFileSync|writeFileSync|appendFile|writeFile)\\(\\s*(?:'
      + variableAlternation
      + ')\\s*,',
    'g',
  );
  const ranges = [];
  for (const match of raw.matchAll(sinkRe)) {
    const openingIndex = raw.indexOf('(', match.index ?? 0);
    const closingIndex = matchingParen(raw, openingIndex);
    let rangeStart = match.index ?? 0;
    if (closingIndex >= 0) {
      const argument = raw.slice((match.index ?? 0) + match[0].length, closingIndex).trim();
      const variableMatch = argument.match(/^([A-Za-z_$][A-Za-z0-9_$]*)$/);
      if (variableMatch) {
        const escapedVariable = variableMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const declarationRe = new RegExp(`\\b(?:const|let|var)\\s+${escapedVariable}\\s*=`, 'g');
        for (const declaration of raw.slice(0, match.index ?? 0).matchAll(declarationRe)) {
          rangeStart = declaration.index ?? rangeStart;
        }
      }
    }
    ranges.push({
      start: rangeStart,
      end: closingIndex >= 0 ? closingIndex + 1 : raw.length,
    });
  }
  return [
    ...ranges,
    ...shellOutputRedirectRanges(raw, shellBindings),
    ...heredocOutputRanges(raw),
  ];
}

function stdoutOutputRanges(source) {
  const raw = String(source || '');
  const searchable = maskCommentsAndLiterals(raw);
  const ranges = [];
  for (const match of searchable.matchAll(/(?<![\w.])(?:process\.)?stdout\.write\s*\(/g)) {
    const openingIndex = raw.indexOf('(', match.index ?? 0);
    const closingIndex = matchingParen(raw, openingIndex);
    ranges.push({
      start: match.index ?? 0,
      end: closingIndex >= 0 ? closingIndex + 1 : raw.length,
    });
  }
  return ranges;
}

function outputKeysFromText(source) {
  const raw = String(source || '');
  const keys = new Set();
  const outputKeyRe = /(?:^|\r?\n|\\n|\\r\\n|["'`])([A-Za-z_][A-Za-z0-9_-]*)(?:=|<<)/g;
  for (const match of raw.matchAll(outputKeyRe)) keys.add(match[1]);

  // A shell grep can prove several output keys at once, for example
  // `^carry_(prior_review|prior_commit)=`, even though the key is not a
  // literal assignment in the source.
  const shellPatternRe = /(?:^|\r?\n|\\n|\\r\\n)\^?([A-Za-z_][A-Za-z0-9_-]*)(?:\(([^)\r\n]*)\))?(?:=|<<)/g;
  for (const match of raw.matchAll(shellPatternRe)) {
    const prefix = match[1];
    const suffixes = String(match[2] || '').split('|').filter(Boolean);
    if (suffixes.length === 0) {
      keys.add(prefix);
    } else {
      for (const suffix of suffixes) {
        keys.add(`${prefix}${suffix}`);
      }
    }
  }
  return keys;
}

function literalOutputKeys(source, sinkRanges = outputSinkRanges(source)) {
  const keys = new Set();
  for (const literal of stringLiterals(source)) {
    const belongsToSink = sinkRanges.some(({ start, end }) => literal.start >= start && literal.start < end);
    if (!belongsToSink) continue;
    for (const key of outputKeysFromText(literal.value)) keys.add(key);
  }
  return keys;
}

function literalShellLoopValues(source) {
  const tokens = String(source || '').trim().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_LITERAL_SHELL_LOOP_VALUES) return [];
  const values = [];
  for (const token of tokens) {
    const literal = /^(?:'([A-Za-z_][A-Za-z0-9_-]*)'|"([A-Za-z_][A-Za-z0-9_-]*)"|([A-Za-z_][A-Za-z0-9_-]*))$/u.exec(token);
    if (!literal) return [];
    values.push(literal[1] || literal[2] || literal[3]);
  }
  return values;
}

function shellQuoteStateAfter(source, initialQuote = null) {
  const raw = String(source || '');
  let quote = initialQuote;
  let escaped = false;
  let comment = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (comment) {
      if (char === '\n') comment = false;
      continue;
    }
    if (quote) {
      if (escaped && quote !== "'") {
        escaped = false;
        continue;
      }
      if (char === '\\' && quote !== "'") {
        escaped = true;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '#' && (index === 0 || /[\s;|&()]/u.test(raw[index - 1]))) {
      comment = true;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
  }
  return quote;
}

function shellContainsHeredoc(source) {
  const raw = String(source || '');
  let quote = null;
  let escaped = false;
  let comment = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (comment) {
      if (char === '\n') comment = false;
      continue;
    }
    if (quote) {
      if (escaped && quote !== "'") {
        escaped = false;
        continue;
      }
      if (char === '\\' && quote !== "'") {
        escaped = true;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '#' && (index === 0 || /[\s;|&()]/u.test(raw[index - 1]))) {
      comment = true;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '<' && raw[index + 1] === '<'
      && raw[index - 1] !== '<' && raw[index + 2] !== '<') return true;
  }
  return false;
}

function matchingShellLoopEnd(source, bodyStart) {
  const raw = String(source || '');
  let depth = 1;
  let lineStart = bodyStart;
  let quote = null;
  while (lineStart < raw.length) {
    const newline = raw.indexOf('\n', lineStart);
    const lineEnd = newline < 0 ? raw.length : newline;
    const line = raw.slice(lineStart, lineEnd);
    if (quote === null && /^\s*(?:for\b[^;\r\n]*|while\b[^;\r\n]*|until\b[^;\r\n]*)\s*;\s*do\b/u.test(line)) {
      depth += 1;
    }
    if (quote === null && /^\s*done\b/u.test(line)) {
      depth -= 1;
      if (depth === 0) return lineStart;
    }
    quote = shellQuoteStateAfter(raw.slice(lineStart, newline < 0 ? lineEnd : lineEnd + 1), quote);
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return -1;
}

function shellEchoWritesInterpolatedKey(source, variable) {
  const raw = String(source || '');
  const escapedVariable = variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `^\\s*echo\\s+"\\$\\{${escapedVariable}\\}=[^"\\r\\n]*"\\s*>>\\s*"\\$GITHUB_OUTPUT"\\s*(?:#.*)?$`,
    'u',
  ).test(raw);
}

function shellLoopVariableWasReassigned(source, variable) {
  const raw = String(source || '');
  const escapedVariable = variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anyAssignmentRe = new RegExp(`\\b${escapedVariable}\\s*(?:\\+?=)`, 'u');
  const assignmentRe = new RegExp(
    `(?:^|[;\\n])\\s*(?:(?:export|readonly|local|declare|typeset)\\s+(?:-[A-Za-z]+\\s+)*)?${escapedVariable}\\s*=`,
    'u',
  );
  const nestedLoopRe = new RegExp(`\\bfor\\s+${escapedVariable}\\s+in\\b`, 'u');
  const mutatorRe = new RegExp(
    `\\b(?:read\\b[^;\\n]*\\b${escapedVariable}\\b|printf\\s+-v\\s+${escapedVariable}\\b|unset\\b[^;\\n]*\\b${escapedVariable}\\b)`,
    'u',
  );
  return anyAssignmentRe.test(raw) || assignmentRe.test(raw) || nestedLoopRe.test(raw) || mutatorRe.test(raw);
}

/**
 * Prove output keys interpolated from a bounded literal shell loop. Only a
 * finite list of output-key-safe words is expanded, and the interpolation
 * must feed a proven GITHUB_OUTPUT sink inside the matching loop body.
 * Variable-backed, globbed and command-substitution domains remain unknown.
 */
function literalShellLoopOutputKeys(source) {
  const raw = String(source || '');
  const keys = new Set();
  if (!/\bfor\b/u.test(raw) || !raw.includes('$GITHUB_OUTPUT') || shellContainsHeredoc(raw)) return keys;
  const loopRe = /(?:^|\r?\n)[ \t]*for[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]+in[ \t]+([^;\r\n]+?)[ \t]*;[ \t]*do[ \t]*(?:#.*)?(?:\r?\n|$)/gu;
  for (const loop of raw.matchAll(loopRe)) {
    const loopStart = loop.index ?? 0;
    if (shellQuoteStateAfter(raw.slice(0, loopStart)) !== null) continue;
    const variable = loop[1];
    const values = literalShellLoopValues(loop[2]);
    if (values.length === 0 || variable === 'GITHUB_OUTPUT') continue;
    const bodyStart = (loop.index ?? 0) + loop[0].length;
    const bodyEnd = matchingShellLoopEnd(raw, bodyStart);
    if (bodyEnd < 0) continue;
    if ((raw.slice(bodyStart, bodyEnd).match(/\$GITHUB_OUTPUT\b/gu) || []).length !== 1) continue;
    let provesInterpolatedKey = false;
    let lineStart = bodyStart;
    let quote = null;
    while (lineStart < bodyEnd) {
      const newline = raw.indexOf('\n', lineStart);
      const lineEnd = newline < 0 || newline > bodyEnd ? bodyEnd : newline;
      if (quote === null
        && !shellLoopVariableWasReassigned(raw.slice(bodyStart, lineStart), variable)
        && !shellLoopVariableWasReassigned(raw.slice(0, lineStart), 'GITHUB_OUTPUT')
        && shellEchoWritesInterpolatedKey(raw.slice(lineStart, lineEnd), variable)) {
        provesInterpolatedKey = true;
        break;
      }
      quote = shellQuoteStateAfter(raw.slice(lineStart, newline < 0 ? lineEnd : lineEnd + 1), quote);
      if (newline < 0 || newline >= bodyEnd) break;
      lineStart = newline + 1;
    }
    if (provesInterpolatedKey) values.forEach((value) => keys.add(value));
  }
  return keys;
}

function matchingBrace(source, openingIndex) {
  const raw = String(source || '');
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = openingIndex; index < raw.length; index += 1) {
    const char = raw[index];
    const next = raw[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function staticObjectLiteralEntryKey(entry) {
  const raw = String(entry || '').trim();
  const explicit = /^(?:["']?)([A-Za-z_][A-Za-z0-9_-]*)(?:["']?)\s*:/u.exec(raw);
  if (explicit) return explicit[1];

  // Only a bare identifier is a statically provable shorthand property.
  // Spreads, computed properties, methods and expressions remain unknown so
  // references that are not demonstrably written still fail closed.
  return /^([A-Za-z_][A-Za-z0-9_]*)$/u.exec(raw)?.[1] || null;
}

function objectEntryOutputKeys(source, sinkRanges = outputSinkRanges(source)) {
  const raw = String(source || '');
  const keys = new Set();
  if (sinkRanges.length === 0) return keys;
  const declarationRe = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*\{/g;
  for (const declaration of raw.matchAll(declarationRe)) {
    const variable = declaration[1];
    const declarationStart = declaration.index ?? 0;
    const openingIndex = raw.indexOf('{', declarationStart);
    const closingIndex = matchingBrace(raw, openingIndex);
    if (closingIndex < 0) continue;
    const escapedVariable = variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const entriesRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*=\\s*Object\\.entries\\(\\s*${escapedVariable}\\s*\\)[^;]*;`,
      'g',
    );
    const entries = [...raw.slice(closingIndex + 1).matchAll(entriesRe)];
    // `Object.entries(map)` may also sit inline inside the writer call.
    const inlineEntriesRe = new RegExp(`\\bObject\\.entries\\(\\s*${escapedVariable}\\s*\\)`);
    const inlineReachesSink = sinkRanges.some(({ start, end }) => {
      if (start <= closingIndex && closingIndex < end) {
        return inlineEntriesRe.test(raw.slice(closingIndex + 1, end));
      }
      return inlineEntriesRe.test(raw.slice(start, end));
    });
    const reachesOutputSink = inlineReachesSink || entries.some((entry) => {
      const derivedVariable = entry[1];
      const entriesStart = closingIndex + 1 + (entry.index ?? 0);
      const entriesEnd = entriesStart + entry[0].length;
      return sinkRanges.some(({ start, end }) => {
        if (start < entriesEnd) return false;
        return new RegExp(`\\b${derivedVariable.replace(/[.*+?^${}()|[\\]\\]/g, '\\\\$&')}\\b`).test(raw.slice(start, end));
      });
    });
    if (!reachesOutputSink) continue;
    const body = raw.slice(openingIndex + 1, closingIndex);
    for (const entry of splitTopLevelArguments(body)) {
      const key = staticObjectLiteralEntryKey(entry.text);
      if (key) keys.add(key);
    }
  }
  return keys;
}

function objectLiteralEntryKeys(expression) {
  const raw = String(expression || '').trim();
  if (!raw.startsWith('{')) return new Set();
  const closingIndex = matchingBrace(raw, 0);
  if (closingIndex < 0) return new Set();
  const keys = new Set();
  for (const entry of splitTopLevelArguments(raw.slice(1, closingIndex))) {
    const key = staticObjectLiteralEntryKey(entry.text);
    if (key) keys.add(key);
  }
  return keys;
}

function objectLiteralVariableKeys(source, expression, before) {
  const raw = String(source || '');
  const identifier = String(expression || '').trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(identifier)) return new Set();
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declarationRe = new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*\\{`, 'g');
  let result = new Set();
  for (const declaration of raw.matchAll(declarationRe)) {
    const declarationStart = declaration.index ?? 0;
    if (declarationStart >= before) break;
    const openingIndex = raw.indexOf('{', declarationStart);
    const closingIndex = matchingBrace(raw, openingIndex);
    if (closingIndex >= 0 && closingIndex < before) {
      result = objectLiteralEntryKeys(raw.slice(openingIndex, closingIndex + 1));
    }
  }
  return result;
}

// A closed-over target may be the Actions output file itself or a const alias
// with an empty fallback. A derived path or a shadowed parameter is unknown.
function writesClosedOverGithubOutput(raw, searchable, writer, params) {
  if (writer.target === 'process.env.GITHUB_OUTPUT') return !params.includes('process');
  if (params.includes(writer.target)) return false;
  const declaration = valueDeclarationRange(searchable, writer.target, 0, writer.start, writer.start);
  if (!declaration || !raw.startsWith('const ', declaration.start)) return false;
  const initializer = raw.slice(declaration.initializerStart, expressionEnd(raw, declaration.initializerStart)).trim();
  return /^process\.env\.GITHUB_OUTPUT(?:\s*(?:\|\||\?\?)\s*(?:''|""))?$/u.test(initializer);
}

/**
 * Follow a static object map passed to a helper that writes GITHUB_OUTPUT.
 * For a closed-over target the writer value must derive from Object.entries
 * on that specific parameter. Other object arguments are not output contracts.
 */
function functionOutputObjectKeys(source) {
  const raw = String(source || '');
  const keys = new Set();
  const searchable = maskCommentsAndLiterals(raw);
  for (const declaration of searchable.matchAll(/\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
    const name = declaration[1];
    const declarationStart = declaration.index ?? 0;
    const paramsOpen = declarationStart + declaration[0].length - 1;
    const paramsClose = matchingParen(raw, paramsOpen);
    if (paramsClose < 0) continue;
    const bodyOpen = raw.indexOf('{', paramsClose);
    const bodyClose = matchingBrace(raw, bodyOpen);
    if (bodyOpen < 0 || bodyClose < 0) continue;
    const params = splitTopLevelArguments(raw.slice(paramsOpen + 1, paramsClose))
      .map((param) => param.text.split('=')[0].trim());
    const writers = fileWriterCalls(raw, bodyOpen + 1, bodyClose)
      .filter((writer) => searchable[writer.start] !== ' ');
    const outputParamIndex = params.findIndex((param) => param && writers.some(
      (writer) => writer.target === `${param}.GITHUB_OUTPUT`,
    ));
    const entryParams = new Set();
    if (outputParamIndex < 0) {
      for (const writer of writers.filter((item) => writesClosedOverGithubOutput(raw, searchable, item, params))) {
        for (const range of writerValueRanges(raw, writer, bodyOpen + 1, bodyClose)) {
          const value = searchable.slice(range.start, range.end);
          for (const [, name] of value.matchAll(/\bObject\.entries\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/gu)) {
            entryParams.add(name);
          }
        }
      }
      if (entryParams.size === 0) continue;
    }
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const callRe = new RegExp(`(?<!\\bfunction\\s+)\\b${escapedName}\\s*\\(`, 'g');
    for (const call of searchable.matchAll(callRe)) {
      const callStart = call.index ?? 0;
      if (callStart >= declarationStart && callStart < bodyClose) continue;
      const callOpen = callStart + call[0].length - 1;
      const callClose = matchingParen(raw, callOpen);
      if (callClose < 0) continue;
      const argumentsList = splitTopLevelArguments(raw.slice(callOpen + 1, callClose));
      for (let position = 0; position < argumentsList.length; position += 1) {
        if (position === outputParamIndex
          || (outputParamIndex < 0 && !entryParams.has(params[position]))) continue;
        const argument = argumentsList[position].text.trim();
        for (const key of objectLiteralEntryKeys(argument)) keys.add(key);
        if (!argument.startsWith('{')) {
          for (const key of objectLiteralVariableKeys(raw, argument, callStart)) keys.add(key);
        }
      }
    }
  }
  return keys;
}

function defaultedOutputCallbackKeys(source) {
  const raw = String(source || '');
  const keys = new Set();
  if (!/\bGITHUB_OUTPUT\b/u.test(raw) || !/\b[A-Za-z_$][A-Za-z0-9_$]*\s*=\s*[A-Za-z_$][A-Za-z0-9_$]*/u.test(raw)) {
    return keys;
  }
  const provenWriters = new Set();
  for (const declaration of raw.matchAll(/\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
    const name = declaration[1];
    const paramsOpen = (declaration.index ?? 0) + declaration[0].length - 1;
    const paramsClose = matchingParen(raw, paramsOpen);
    if (paramsClose < 0) continue;
    const bodyOpen = raw.indexOf('{', paramsClose);
    const bodyClose = matchingBrace(raw, bodyOpen);
    if (bodyOpen < 0 || bodyClose < 0) continue;
    if (outputSinkRanges(raw.slice(bodyOpen + 1, bodyClose)).length > 0) provenWriters.add(name);
  }
  if (provenWriters.size === 0) return keys;

  for (const declaration of raw.matchAll(/\bfunction\s+[A-Za-z_$][A-Za-z0-9_$]*\s*\(/g)) {
    const paramsOpen = (declaration.index ?? 0) + declaration[0].length - 1;
    const paramsClose = matchingParen(raw, paramsOpen);
    if (paramsClose < 0) continue;
    const bodyOpen = raw.indexOf('{', paramsClose);
    const bodyClose = matchingBrace(raw, bodyOpen);
    if (bodyOpen < 0 || bodyClose < 0) continue;
    const callbacks = [];
    for (const param of splitTopLevelArguments(raw.slice(paramsOpen + 1, paramsClose))) {
      for (const match of param.text.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([A-Za-z_$][A-Za-z0-9_$]*)\b/gu)) {
        if (provenWriters.has(match[2])) callbacks.push(match[1]);
      }
    }
    for (const callback of callbacks) {
      const escaped = callback.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const callRe = new RegExp(`\\b${escaped}\\s*\\(\\s*["'\`]([A-Za-z_][A-Za-z0-9_-]*)["'\`]\\s*,`, 'g');
      for (const call of raw.slice(bodyOpen + 1, bodyClose).matchAll(callRe)) keys.add(call[1]);
    }
  }
  return keys;
}

function likelyOutputTarget(value) {
  return /(?:GITHUB_OUTPUT|output|target)/iu.test(String(value || ''));
}

function directOutputWriterRanges(source) {
  const raw = String(source || '');
  const ranges = [];
  const writerRe = /\b(?:appendFileSync|writeFileSync|appendFile|writeFile)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*)\s*,\s*\[/g;
  for (const match of raw.matchAll(writerRe)) {
    if (!likelyOutputTarget(match[1])) continue;
    const openingIndex = raw.indexOf('(', match.index ?? 0);
    const closingIndex = matchingParen(raw, openingIndex);
    ranges.push({
      start: match.index ?? 0,
      end: closingIndex >= 0 ? closingIndex + 1 : raw.length,
    });
  }
  return ranges;
}

/**
 * Splits a JS argument list at its top-level commas. Quotes, template literals
 * and nested brackets are skipped; the offsets are relative to `source`.
 */
function splitTopLevelArguments(source) {
  const raw = String(source || '');
  const parts = [];
  let depth = 0;
  let quote = null;
  let escaped = false;
  let start = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push({ text: raw.slice(start, index), start });
      start = index + 1;
    }
  }
  parts.push({ text: raw.slice(start), start });
  return parts;
}

/**
 * End offset of the JS expression that starts at `start` (a `return` value):
 * the first top-level `;`, the brace that closes the enclosing block, or a
 * newline after which the expression does not continue with an operator.
 */
function expressionEnd(source, start) {
  const raw = String(source || '');
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) {
      if (depth === 0) return index;
      depth -= 1;
    } else if (depth === 0 && char === ';') return index;
    else if (depth === 0 && char === '\n' && !/^\s*[+.?:|&]/.test(raw.slice(index + 1))) return index;
  }
  return raw.length;
}

function splitTopLevelConcatenation(source) {
  const raw = String(source || '');
  const parts = [];
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  let start = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    const next = raw[index + 1];
    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if ('([{'.includes(char)) {
      depth += 1;
      continue;
    }
    if (')]}'.includes(char)) {
      depth -= 1;
      continue;
    }
    if (char === '+' && depth === 0 && raw[index - 1] !== '+' && raw[index + 1] !== '+') {
      parts.push(raw.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

function stripOuterGrouping(source) {
  let value = String(source || '').trim();
  while (value.startsWith('(')) {
    const closingIndex = matchingParen(value, 0);
    if (closingIndex !== value.length - 1) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

function returnedStringLiteralOperands(source) {
  const expression = stripOuterGrouping(source);
  const literals = [];
  for (const operand of splitTopLevelConcatenation(expression)) {
    const candidate = stripOuterGrouping(operand);
    const found = stringLiterals(candidate);
    if (found.length !== 1) continue;
    const [literal] = found;
    const openingIndex = literal.start - 1;
    if (candidate.slice(0, openingIndex).trim() !== '' || candidate.slice(literal.end).trim() !== '') continue;
    literals.push(literal);
  }
  return literals;
}

function returnedOutputArrayKeys(source) {
  const raw = String(source || '');
  const keys = new Set();
  const writerRe = /\b(?:appendFileSync|writeFileSync|appendFile|writeFile)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*)\s*,\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  const helperNames = new Set();
  for (const match of raw.matchAll(writerRe)) {
    if (likelyOutputTarget(match[1])) helperNames.add(match[2]);
  }
  for (const helperName of helperNames) {
    const escapedName = helperName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const functionRe = new RegExp(`\\bfunction\\s+${escapedName}\\s*\\([^)]*\\)\\s*\\{`, 'g');
    for (const match of raw.matchAll(functionRe)) {
      const openingIndex = raw.indexOf('{', match.index ?? 0);
      const closingIndex = matchingBrace(raw, openingIndex);
      if (closingIndex < 0) continue;
      const body = raw.slice(openingIndex + 1, closingIndex);
      const returned = body.match(/\breturn\s*\[([\s\S]*?)\]\s*(?:\.join\b|;)/);
      if (returned) {
        for (const key of outputKeysFromText(returned[1])) keys.add(key);
        continue;
      }
      // The helper may instead return the output block as a string: a
      // template `k=${...}\nk2=${...}` or a concatenation of literals. Only the
      // literals of the returned expression count, so a key computed at
      // runtime stays unknown and keeps its warning.
      for (const statement of body.matchAll(/\breturn\s*(?=[`'"])/g)) {
        const expressionStart = (statement.index ?? 0) + statement[0].length;
        const expression = body.slice(expressionStart, expressionEnd(body, expressionStart));
        for (const literal of returnedStringLiteralOperands(expression)) {
          for (const key of outputKeysFromText(literal.value)) keys.add(key);
        }
      }
    }
  }
  return keys;
}

// A step may hand $GITHUB_OUTPUT to a first-party script as a flag value
// (`--github-output "$GITHUB_OUTPUT"`): the script never names GITHUB_OUTPUT,
// it writes to whatever file the flag carries.
const OUTPUT_FLAG_RE = /--([A-Za-z][A-Za-z0-9-]*)(?:=|\s+)(?:"\$\{?GITHUB_OUTPUT\}?"|\$\{?GITHUB_OUTPUT\}?(?![A-Za-z0-9_./-]))/g;

/**
 * The text of the simple command that starts at `start`, across
 * backslash-newline continuations and up to the first unquoted command
 * separator.
 */
function shellCommandSegment(source, start) {
  const raw = String(source || '');
  let quote = null;
  let escaped = false;
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if ('\n;|&'.includes(char)) return raw.slice(start, index);
  }
  return raw.slice(start);
}

/** Map script path -> flags that receive $GITHUB_OUTPUT on its invocation. */
function outputFlagsByCommandPath(run) {
  const source = String(run || '');
  const flagsByPath = new Map();
  const printed = printedQuotedRanges(source);
  for (const reference of extractInvokedCommandReferences(source)) {
    if (isShellComment(source, reference.index)) continue;
    if (printed.some(({ start, end }) => reference.index >= start && reference.index < end)) continue;
    const segment = shellCommandSegment(source, reference.index);
    for (const match of segment.matchAll(OUTPUT_FLAG_RE)) {
      if (!flagsByPath.has(reference.path)) flagsByPath.set(reference.path, new Set());
      flagsByPath.get(reference.path).add(match[1]);
    }
  }
  return flagsByPath;
}

function stdoutOutputPathsByCommand(run) {
  const source = String(run || '');
  const paths = new Set();
  const printed = printedQuotedRanges(source);
  for (const reference of extractInvokedCommandReferences(source)) {
    if (isShellComment(source, reference.index)) continue;
    if (printed.some(({ start, end }) => reference.index >= start && reference.index < end)) continue;
    const segment = shellCommandSegment(source, reference.index);
    if (shellOutputRedirectRanges(segment, []).length > 0) paths.add(reference.path);
  }
  return paths;
}

function fileWriterCalls(source, start = 0, end = String(source || '').length) {
  const raw = String(source || '');
  const writers = [];
  const writerRe = /\b(?:appendFileSync|writeFileSync|appendFile|writeFile)\s*\(/g;
  writerRe.lastIndex = start;
  for (let match = writerRe.exec(raw); match && match.index < end; match = writerRe.exec(raw)) {
    const openingIndex = match.index + match[0].length - 1;
    const closingIndex = matchingParen(raw, openingIndex);
    if (closingIndex < 0) continue;
    const argumentsStart = openingIndex + 1;
    const writerArguments = splitTopLevelArguments(raw.slice(argumentsStart, closingIndex));
    const [target, value] = writerArguments;
    writers.push({
      start: match.index,
      end: closingIndex + 1,
      target: target.text.trim(),
      valueStart: value ? argumentsStart + value.start : null,
      valueEnd: value ? argumentsStart + value.start + value.text.length : null,
    });
  }
  return writers;
}

function expressionIdentifiers(source) {
  const raw = String(source || '');
  const masked = raw.split('');
  const literals = stringLiterals(raw);
  const mask = (start, end) => {
    for (let index = Math.max(0, start); index < Math.min(masked.length, end); index += 1) masked[index] = ' ';
  };
  for (const literal of literals) {
    const quote = raw[literal.start - 1];
    if (quote !== '`') {
      mask(literal.start - 1, literal.end);
      continue;
    }
    let segmentStart = literal.start;
    for (let index = literal.start; index < literal.end - 1; index += 1) {
      if (raw[index] !== '$' || raw[index + 1] !== '{') continue;
      mask(segmentStart, index);
      const interpolationEnd = matchingBrace(raw, index + 1);
      if (interpolationEnd < 0 || interpolationEnd >= literal.end) {
        segmentStart = literal.end - 1;
        break;
      }
      segmentStart = interpolationEnd + 1;
      index = interpolationEnd;
    }
    mask(segmentStart, literal.end);
  }
  const identifiers = new Set();
  const keywords = new Set([
    'await', 'const', 'else', 'function', 'if', 'let', 'new', 'return', 'this', 'true', 'false',
    'typeof', 'undefined', 'var', 'void', 'while', 'null', 'class', 'extends', 'async', 'of', 'in',
  ]);
  for (const match of masked.join('').matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) {
    const identifier = match[0];
    const index = match.index ?? 0;
    const prefix = masked.slice(0, index).join('').trimEnd();
    const previous = prefix.at(-1);
    const next = masked.slice(index + identifier.length).join('').trimStart()[0];
    if ((previous === '.' && !prefix.endsWith('...')) || next === ':' || keywords.has(identifier)) continue;
    identifiers.add(identifier);
  }
  return identifiers;
}

function valueDeclarationRange(source, identifier, scopeStart, scopeEnd, before) {
  const raw = String(source || '');
  const escapedIdentifier = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declarationRe = new RegExp(`\\b(?:const|let|var)\\s+${escapedIdentifier}\\s*=`, 'g');
  let declarationRange = null;
  const searchEnd = Math.min(scopeEnd, before);
  for (const declaration of raw.slice(scopeStart, searchEnd).matchAll(declarationRe)) {
    const declarationStart = scopeStart + (declaration.index ?? 0);
    const initializerStart = declarationStart + declaration[0].length;
    const initializerEnd = Math.min(scopeEnd, expressionEnd(raw, initializerStart));
    declarationRange = {
      start: declarationStart,
      end: initializerEnd,
      initializerStart,
      initializerEnd,
    };
  }
  return declarationRange;
}

function writerValueRanges(source, writer, scopeStart, scopeEnd) {
  const raw = String(source || '');
  if (writer.valueStart == null || writer.valueEnd == null) {
    return [{ start: writer.start, end: writer.end }];
  }
  const ranges = [{ start: writer.valueStart, end: writer.valueEnd }];
  const pending = [{ start: writer.valueStart, end: writer.valueEnd }];
  const visited = new Set();
  while (pending.length > 0) {
    const expression = pending.pop();
    for (const identifier of expressionIdentifiers(raw.slice(expression.start, expression.end))) {
      if (visited.has(identifier)) continue;
      visited.add(identifier);
      const declaration = valueDeclarationRange(raw, identifier, scopeStart, scopeEnd, writer.valueStart);
      if (!declaration) continue;
      ranges.push({ start: declaration.start, end: declaration.end });
      pending.push({ start: declaration.initializerStart, end: declaration.initializerEnd });
    }
  }
  return ranges;
}

/**
 * Sink ranges of a script that receives its output file through one of
 * `flags`: a writer whose target reads the flag directly
 * (`appendFileSync(args['github-output'], ...)`), or a writer inside a
 * function declaration whose target is the parameter bound to the flag at a
 * call site (`writeGithubOutputs(args['github-output'], plan)`). A writer to
 * any other file is not a sink, so a map written to a report stays unproven.
 */
function flagOutputSinkRanges(source, flags) {
  const raw = String(source || '');
  if (!flags || flags.size === 0) return [];
  const flagLiteralRes = [...flags].map((flag) => new RegExp(
    `(?:args|argv)\\s*\\[\\s*(["'])(?:--)?${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\s*\\]`,
  ));
  const flagAccessorRes = [...flags].map((flag) => {
    const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(
      `^(?:`
        + `(?:args|argv)\\s*\\[\\s*(["'])(?:--)?${escapedFlag}\\1\\s*\\]`
        + `|argument\\s*\\(\\s*(["'])(?:--)?${escapedFlag}\\2(?:\\s*,[^;\\n]*)?\\s*\\)`
        + `|flag\\s*\\(\\s*(?:args|argv)\\s*,\\s*(["'])(?:--)?${escapedFlag}\\3(?:\\s*,[^;\\n]*)?\\s*\\)`
        + `)$`,
    );
  });
  const flagVariables = new Set();
  for (const flag of flags) {
    const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flagValueRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*=\\s*(?:`
        + `(?:args|argv)\\s*\\[\\s*(["'])(?:--)?${escapedFlag}\\2\\s*\\]`
        + `|argument\\s*\\(\\s*(["'])(?:--)?${escapedFlag}\\3(?:\\s*,[^;\\n]*)?\\s*\\)`
        + `|flag\\s*\\(\\s*(?:args|argv)\\s*,\\s*(["'])(?:--)?${escapedFlag}\\4(?:\\s*,[^;\\n]*)?\\s*\\)`
        + `)`,
      'g',
    );
    for (const match of raw.matchAll(flagValueRe)) flagVariables.add(match[1]);
  }
  const readsFlag = (text) => {
    const value = String(text || '').trim();
    return flagLiteralRes.some((re) => re.test(value))
      || flagAccessorRes.some((re) => re.test(value))
      || flagVariables.has(value);
  };
  const ranges = fileWriterCalls(raw).filter((writer) => readsFlag(writer.target));
  for (const declaration of raw.matchAll(/\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
    const name = declaration[1];
    const paramsOpen = (declaration.index ?? 0) + declaration[0].length - 1;
    const paramsClose = matchingParen(raw, paramsOpen);
    if (paramsClose < 0) continue;
    const bodyOpen = raw.indexOf('{', paramsClose);
    const bodyClose = matchingBrace(raw, bodyOpen);
    if (bodyOpen < 0 || bodyClose < 0) continue;
    const params = splitTopLevelArguments(raw.slice(paramsOpen + 1, paramsClose))
      .map((param) => param.text.split('=')[0].trim());
    const boundParams = new Set();
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const call of raw.matchAll(new RegExp(`(?<!\\bfunction\\s+)\\b${escapedName}\\s*\\(`, 'g'))) {
      const callOpen = (call.index ?? 0) + call[0].length - 1;
      const callClose = matchingParen(raw, callOpen);
      if (callClose < 0) continue;
      splitTopLevelArguments(raw.slice(callOpen + 1, callClose)).forEach((argument, position) => {
        if (readsFlag(argument.text) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(params[position] || '')) {
          boundParams.add(params[position]);
        }
      });
    }
    if (boundParams.size === 0) continue;
    const boundWriters = fileWriterCalls(raw, bodyOpen, bodyClose)
      .filter((writer) => boundParams.has(writer.target));
    for (const writer of boundWriters) {
      // Include only the value expression feeding the writer and its source
      // declarations.
      // Unrelated file writers in the same delegated function must not prove
      // output keys for the GitHub output file.
      ranges.push(...writerValueRanges(raw, writer, bodyOpen + 1, bodyClose));
    }
  }
  return ranges;
}

function outputKeysFromSource(source, { outputFlags = null, stdoutToGithubOutput = false } = {}) {
  const raw = String(source || '');
  const keys = new Set();
  // A script that received $GITHUB_OUTPUT through a flag proves its keys only
  // through the writers bound to that flag.
  const flagRanges = flagOutputSinkRanges(raw, outputFlags);
  if (flagRanges.length > 0) {
    for (const key of literalOutputKeys(raw, flagRanges)) keys.add(key);
    for (const key of objectEntryOutputKeys(raw, flagRanges)) keys.add(key);
  }
  if (outputFlags && outputFlags.size > 0 && !stdoutToGithubOutput) return keys;
  const sinkRanges = outputSinkRanges(raw);
  const stdoutRanges = stdoutToGithubOutput ? stdoutOutputRanges(raw) : [];
  if (!sinkRanges.length && !stdoutRanges.length && !/\$GITHUB_OUTPUT\b|\$\{GITHUB_OUTPUT\b|(?:process|env)\.GITHUB_OUTPUT\b|append(?:Actions|GitHub)File\s*\(\s*["']GITHUB_OUTPUT["']/.test(raw)) return keys;
  for (const match of raw.matchAll(OUTPUT_RE)) keys.add(match[1]);
  for (const match of raw.matchAll(OUTPUT_HELPER_CALL_RE)) keys.add(match[1]);
  for (const match of raw.matchAll(OUTPUT_HELPER_KV_CALL_RE)) keys.add(match[1]);
  for (const match of raw.matchAll(OUTPUT_HELPER_SHELL_RE)) keys.add(match[1]);
  for (const match of raw.matchAll(OUTPUT_ACTIONS_FILE_RE)) keys.add(match[1]);
  for (const { start, end } of sinkRanges) {
    const sink = raw.slice(start, end);
    for (const key of literalOutputKeys(sink, [{ start: 0, end: sink.length }])) keys.add(key);
  }
  for (const key of literalShellLoopOutputKeys(raw)) keys.add(key);
  for (const key of literalOutputKeys(raw, stdoutRanges)) keys.add(key);
  for (const key of objectEntryOutputKeys(raw, sinkRanges)) keys.add(key);
  for (const key of literalOutputKeys(raw, directOutputWriterRanges(raw))) keys.add(key);
  for (const key of returnedOutputArrayKeys(raw)) keys.add(key);
  for (const key of functionOutputObjectKeys(raw)) keys.add(key);
  for (const key of defaultedOutputCallbackKeys(raw)) keys.add(key);

  return keys;
}

function inspectDelegatedOutput(source, keys, importer) {
  let searchable;
  let known = true;
  for (const { start, end } of outputSinkRanges(source)) {
    const sink = source.slice(start, end);
    const dynamicKey = /(?:`|\\n)\$\{([^}\n]+)\}(?:=|<<)/u.exec(sink);
    if (!dynamicKey) {
      if (/\b(?:echo|printf)\s+["']?\$[\w{][^\n]*?(?:=|<<)/u.test(sink)) known = false;
      continue;
    }
    searchable ??= maskCommentsAndLiterals(source);
    const name = dynamicKey[1].trim();
    const declarations = [...searchable.slice(0, start).matchAll(
      /\b(?:function\s+([\w$]+)\s*\(|const\s+([\w$]+)\s*=\s*\()\s*([\w$]+)[^()]*\)\s*(?:=>\s*)?\{/gu,
    )];
    const helper = declarations.findLast((match) => match[3] === name
      && matchingBrace(source, match.index + match[0].length - 1) >= end - 1);
    if (!helper) {
      known = false;
      continue;
    }
    const helperName = helper[1] || helper[2];
    const callers = [{ source, searchable, name: helperName, after: helper.index + helper[0].length }];
    if (importer) {
      for (const match of importer.source.matchAll(/\bimport\s*\{([^{}]+)\}\s*from\s*["'](\.{1,2}\/[^"']+)["']/gu)) {
        if (path.resolve(importer.directory, match[2]) !== importer.target) continue;
        for (const specifier of match[1].split(',')) {
          const [imported, local = imported] = specifier.trim().split(/\s+as\s+/u);
          if (imported === helperName) {
            callers.push({ source: importer.source, searchable: maskCommentsAndLiterals(importer.source), name: local, after: 0 });
          }
        }
      }
    }
    let foundCall = false;
    for (const caller of callers) {
      const calls = new RegExp(`\\b${caller.name.replaceAll('$', '\\$')}\\s*\\(`, 'gu');
      for (const call of caller.searchable.matchAll(calls)) {
        if (call.index < caller.after) continue;
        foundCall = true;
        const argument = caller.source.slice(call.index + call[0].length);
        const literal = /^\s*(["'`])([A-Za-z_][A-Za-z0-9_-]*)\1\s*,/u.exec(argument);
        if (literal) keys.add(literal[2]);
        else known = false;
      }
    }
    if (!foundCall) known = false;
  }
  return known;
}

function stepOutputKeys(run, {
  root = ROOT,
  workingRoot = root,
  exists = fs.existsSync,
  readFile = fs.readFileSync,
  followReferences = true,
} = {}) {
  const source = String(run || '');
  const keys = outputKeysFromSource(source);
  let known = true;
  if (!followReferences || workingRoot === null) return { keys, known };
  const outputFlags = outputFlagsByCommandPath(source);
  const stdoutOutputPaths = stdoutOutputPathsByCommand(source);
  const references = extractCommandPaths(source);
  const printed = printedQuotedRanges(source);
  const invocations = new Set(extractInvokedCommandReferences(source)
    .filter(({ index }) => !isShellComment(source, index)
      && !printed.some(({ start, end }) => index >= start && index < end))
    .map(({ path }) => path));
  // Try the step's commands before incidental references, then follow their
  // dependencies breadth first so one deep import cannot consume the budget.
  const ordered = [
    ...invocations,
    ...references.filter((candidate) => !invocations.has(candidate)),
  ];
  const pending = ordered.map((candidate) => ({
    absolute: path.resolve(workingRoot, candidate),
    depth: 0,
    flags: outputFlags.get(candidate),
    stdoutToGithubOutput: stdoutOutputPaths.has(candidate),
  }));
  const visited = new Set();
  for (let index = 0; index < pending.length && visited.size < MAX_OUTPUT_REFERENCE_FILES; index += 1) {
    const { absolute, depth, flags, stdoutToGithubOutput, importer } = pending[index];
    if (visited.has(absolute) || !exists(absolute)) continue;
    visited.add(absolute);
    let delegated;
    try {
      delegated = readFile(absolute, 'utf8');
    } catch {
      // An unreadable runtime file cannot prove an output contract.
      continue;
    }
    const delegatedKeys = outputKeysFromSource(delegated, { outputFlags: flags, stdoutToGithubOutput });
    for (const key of delegatedKeys) keys.add(key);
    if (invocations.has(path.relative(workingRoot, absolute)) || depth === 1) {
      if (!inspectDelegatedOutput(delegated, keys, importer)) known = false;
    }
    if (depth >= 4 || (depth > 0 && delegatedKeys.size > 0)) continue;
    const dependencies = [
      ...extractInvokedCommandPaths(delegated).map((candidate) => path.resolve(workingRoot, candidate)),
      ...extractScriptDirCommands(delegated).map((candidate) => path.resolve(path.dirname(absolute), candidate)),
      ...extractLocalModulePaths(delegated).map((candidate) => path.resolve(path.dirname(absolute), candidate)),
    ];
    for (const dependency of dependencies) {
      pending.push({
        absolute: dependency,
        depth: depth + 1,
        importer: { source: delegated, directory: path.dirname(absolute), target: dependency },
      });
    }
  }
  return { keys, known };
}

function expressionIsInComment(source, offset) {
  const lineStart = source.lastIndexOf('\n', offset) + 1;
  let singleQuoted = false;
  let doubleQuoted = false;
  for (let i = lineStart; i < offset; i += 1) {
    const char = source[i];
    if (doubleQuoted && char === '\\') {
      i += 1;
      continue;
    }
    if (!doubleQuoted && char === "'") {
      if (singleQuoted && source[i + 1] === "'") i += 1;
      else singleQuoted = !singleQuoted;
      continue;
    }
    if (!singleQuoted && char === '"') {
      doubleQuoted = !doubleQuoted;
      continue;
    }
    if (!singleQuoted && !doubleQuoted && char === '#') {
      const previous = i === lineStart ? '' : source[i - 1];
      if (previous === '' || /\s/u.test(previous) || ';|&(){}<>'.includes(previous)) return true;
    }
  }
  return false;
}

function expressions(source) {
  const raw = String(source || '');
  return [...raw.matchAll(/\$\{\{([\s\S]*?)\}\}/g)]
    // The audit receives the raw YAML source for workflow-level input checks,
    // and also receives multiline `run:` strings for job checks. An expression
    // in a full-line YAML/shell comment is documentation, not an evaluated
    // Actions expression; treating it as live creates a false error (for
    // example a deliberately unsafe `${{ inputs.x }}` shown in a guard comment).
    .filter((match) => !expressionIsInComment(raw, match.index ?? 0))
    .map((match) => ({
      text: match[1],
      offset: match.index ?? 0,
    }));
}

function validateInputs(triggers, file, source, findings) {
  const inputNames = inputDefinitions(triggers);
  for (const triggerName of ['workflow_dispatch', 'workflow_call']) {
    const body = triggers[triggerName];
    if (!isRecord(body) || body.inputs === undefined) continue;
    if (!isRecord(body.inputs)) {
      findings.push(finding(file, 'workflow.inputs-shape', 'error', `${triggerName}.inputs deve essere una mappa`, lineFor(source, `${triggerName}:`)));
      continue;
    }
    for (const [name, spec] of Object.entries(body.inputs)) {
      if (!isRecord(spec)) {
        findings.push(finding(file, 'workflow.input-definition', 'error', `${triggerName}.inputs.${name} deve essere una mappa`, lineFor(source, name)));
        continue;
      }
      if (spec.type !== undefined && !INPUT_TYPES.has(String(spec.type))) {
        findings.push(finding(file, 'workflow.input-type', 'error', `${triggerName}.inputs.${name} ha type non supportato: ${String(spec.type)}`, lineFor(source, name)));
      }
      if (spec.required !== undefined && typeof spec.required !== 'boolean') {
        findings.push(finding(file, 'workflow.input-required', 'error', `${triggerName}.inputs.${name}.required deve essere boolean`, lineFor(source, name)));
      }
      if (spec.type === 'choice' && (!Array.isArray(spec.options) || spec.options.length === 0)) {
        findings.push(finding(file, 'workflow.choice-options', 'error', `${triggerName}.inputs.${name} di tipo choice senza options`, lineFor(source, name)));
      }
    }
  }

  for (const expression of expressions(source)) {
    const line = lineFor(source, source.slice(expression.offset));
    for (const match of workflowInputReferences(expression.text)) {
      if (!inputNames.has(match[1])) {
        findings.push(finding(file, 'workflow.input-reference', 'error', `input non dichiarato usato nell'espressione: ${match[1]}`, line, expression.text.trim()));
      }
    }
  }
  return inputNames;
}

function validatePermissions(workflow, file, source, findings) {
  const permissions = workflow.permissions;
  const locations = [];
  if (permissions !== undefined) locations.push(['workflow', permissions]);
  for (const [jobName, job] of Object.entries(workflow.jobs || {})) {
    if (isRecord(job) && job.permissions !== undefined) locations.push([`job ${jobName}`, job.permissions]);
  }
  for (const [scope, value] of locations) {
    if (!isRecord(value)) continue;
    for (const key of Object.keys(value)) {
      if (!PERMISSION_KEYS.has(key)) {
        findings.push(finding(file, 'workflow.permission-key', 'error', `permission sconosciuto in ${scope}: ${key}`, lineFor(source, key)));
      }
    }
  }
  const writes = /\b(?:git\s+(?:commit|push)|gh\s+(?:issue|pr)\s+(?:create|comment|edit|close|reopen|merge)|firebase\s+deploy)\b/i.test(source);
  if (writes && locations.length === 0) {
    findings.push(finding(file, 'workflow.permissions-missing', 'warning', 'il workflow scrive su GitHub/produzione ma non dichiara permissions; verificare il least privilege e il motivo del write', 1));
  }
}

function validateTriggers(triggers, knownWorkflowNames, file, source, findings) {
  if (Object.keys(triggers).length === 0) {
    findings.push(finding(file, 'workflow.trigger-missing', 'error', 'workflow senza trigger `on` valido', lineFor(source, 'on:')));
  }
  if (Object.prototype.hasOwnProperty.call(triggers, 'schedule')) {
    if (!Array.isArray(triggers.schedule) || triggers.schedule.length === 0) {
      findings.push(finding(file, 'workflow.schedule-shape', 'error', 'on.schedule deve contenere almeno una voce', lineFor(source, 'schedule:')));
    } else {
      triggers.schedule.forEach((entry, index) => {
        const cron = isRecord(entry) ? entry.cron : null;
        const error = cronError(cron);
        if (error) findings.push(finding(file, 'workflow.cron', 'error', `schedule #${index + 1}: ${error}`, lineFor(source, 'cron:')));
      });
    }
  }
  if (Object.prototype.hasOwnProperty.call(triggers, 'workflow_run')) {
    const body = triggers.workflow_run;
    if (isRecord(body)) {
      const types = body.types;
      if (types !== undefined) {
        if (!Array.isArray(types) || types.some((type) => !WORKFLOW_RUN_TYPES.has(String(type)))) {
          findings.push(finding(file, 'workflow.workflow-run-type', 'error', 'workflow_run.types contiene un tipo non supportato', lineFor(source, 'types:')));
        }
      }
      if (Array.isArray(body.workflows) && knownWorkflowNames.size > 0) {
        for (const target of body.workflows) {
          if (!knownWorkflowNames.has(String(target))) {
            findings.push(finding(file, 'workflow.workflow-run-target', 'warning', `workflow_run.workflows non corrisponde a nessun name noto: ${String(target)}`, lineFor(source, String(target))));
          }
        }
      }
    }
  }
}

function walkStringValues(value, visit) {
  if (typeof value === 'string') {
    visit(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => walkStringValues(item, visit));
    return;
  }
  if (isRecord(value)) {
    Object.values(value).forEach((item) => walkStringValues(item, visit));
  }
}

function normalizeNeeds(rawNeeds) {
  if (typeof rawNeeds === 'string') return new Set([rawNeeds]);
  if (Array.isArray(rawNeeds)) return new Set(rawNeeds.map((item) => String(item)));
  return new Set();
}

function validateExpressionText(source, file, text, {
  jobName,
  jobNames,
  inputNames,
  stepIds,
  stepOutputMap,
  declaredNeeds,
  jobOutputMap,
  workflowCallSecrets,
}, findings) {
  for (const expression of expressions(text)) {
    const expressionText = expression.text.trim();
    const line = lineFor(source, expressionText || text);
    for (const match of expression.text.matchAll(/\bsteps\.([A-Za-z_][A-Za-z0-9_-]*)\.(?:outputs\.([A-Za-z_][A-Za-z0-9_-]*)|(?:outcome|conclusion))\b/g)) {
      const stepId = match[1];
      const outputKey = match[2];
      if (!stepIds.has(stepId)) {
        findings.push(finding(file, 'workflow.step-reference', 'error', `step non dichiarato usato nell'espressione: ${stepId}`, line, expressionText));
      } else if (outputKey) {
        const outputInfo = stepOutputMap.get(stepId);
        if (outputInfo?.known && !outputInfo.keys.has(outputKey)) {
          findings.push(finding(file, 'workflow.output-not-produced', 'warning', `l'output ${stepId}.${outputKey} è referenziato ma non è prodotto dal run staticamente osservabile`, line, expressionText));
        }
      }
    }
    for (const match of expression.text.matchAll(/\bneeds\.([A-Za-z_][A-Za-z0-9_-]*)(?:\.outputs\.([A-Za-z_][A-Za-z0-9_-]*))?\b/g)) {
      const dependency = match[1];
      const outputKey = match[2];
      if (!jobNames.has(dependency)) {
        findings.push(finding(file, 'workflow.needs-reference', 'error', `job non dichiarato usato nell'espressione: ${dependency}`, line, expressionText));
        continue;
      }
      if (!declaredNeeds.has(dependency)) {
        findings.push(finding(file, 'workflow.needs-reference', 'error', `job ${dependency} usato nell'espressione del job ${jobName} ma non dichiarato in needs`, line, expressionText));
      }
      if (outputKey && declaredNeeds.has(dependency)) {
        const outputKeys = jobOutputMap.get(dependency) || new Set();
        if (!outputKeys.has(outputKey)) {
          findings.push(finding(file, 'workflow.needs-output-reference', 'error', `output del job ${dependency} non dichiarato: ${outputKey}`, line, expressionText));
        }
      }
    }
    for (const match of expression.text.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_-]*)\b/g)) {
      if (match[1] === 'GITHUB_TOKEN') continue;
      // Repository secrets non sono enumerabili staticamente. La verifica è
      // fail-closed solo per reusable workflows, dove la dichiarazione è parte
      // del contratto e una secret assente rende il chiamante invalido.
      if (workflowCallSecrets && !workflowCallSecrets.has(match[1])) {
        findings.push(finding(file, 'workflow.secret-reference', 'error', `secret non dichiarata in workflow_call: ${match[1]}`, line, expressionText));
      }
    }
    for (const match of workflowInputReferences(expression.text)) {
      if (!inputNames.has(match[1])) {
        findings.push(finding(file, 'workflow.input-reference', 'error', `input non dichiarato usato nell'espressione: ${match[1]}`, line, expressionText));
      }
    }
  }
}

function validateJobExpressions(source, file, context, findings, workflowCallSecrets = null) {
  walkStringValues(context.job, (text) => validateExpressionText(source, file, text, {
    ...context,
    workflowCallSecrets,
  }, findings));
}

function validateWorkflowLevel(workflow, file, source, findings) {
  if (!isRecord(workflow)) {
    findings.push(finding(file, 'workflow.document-shape', 'error', 'documento workflow non rappresentato da una mappa', 1));
    return;
  }
  if (typeof workflow.name !== 'string' || workflow.name.trim() === '') {
    findings.push(finding(file, 'workflow.name', 'warning', 'workflow senza name leggibile', lineFor(source, 'name:')));
  }
  if (!isRecord(workflow.jobs) || Object.keys(workflow.jobs).length === 0) {
    findings.push(finding(file, 'workflow.jobs', 'error', 'workflow senza jobs eseguibili', lineFor(source, 'jobs:')));
  }
  if (isRecord(workflow.concurrency)) {
    for (const key of Object.keys(workflow.concurrency)) {
      if (!['group', 'cancel-in-progress', 'queue'].includes(key)) {
        findings.push(finding(file, 'workflow.concurrency-key', 'error', `chiave concurrency non supportata: ${key}`, lineFor(source, key)));
      }
    }
    if (Object.hasOwn(workflow.concurrency, 'queue')
      && !['single', 'max'].includes(workflow.concurrency.queue)) {
      findings.push(finding(
        file,
        'workflow.concurrency-value',
        'error',
        `valore concurrency.queue non supportato: ${String(workflow.concurrency.queue)}`,
        lineFor(source, 'queue:'),
      ));
    }
  }
}

function validateJobs(workflow, file, source, root, exists, readFile, knownWorkflowNames, findings, reusableWorkflowOutputs) {
  const jobs = isRecord(workflow.jobs) ? workflow.jobs : {};
  const jobNames = new Set(Object.keys(jobs));
  const inputNames = inputDefinitions(normalizeTriggers(workflow.on));
  const jobContexts = new Map();
  const jobOutputMap = new Map();
  for (const [jobName, rawJob] of Object.entries(jobs)) {
    const job = isRecord(rawJob) ? rawJob : {};
    const idsForJob = new Set();
    const outputsForJob = new Map();
    const reusable = typeof job.uses === 'string';
    const localReusable = reusable ? localReusableWorkflowPath(job.uses) : null;
    jobOutputMap.set(jobName, isRecord(job.outputs)
      ? new Set(Object.keys(job.outputs))
      : localReusable && reusableWorkflowOutputs.has(localReusable)
        ? reusableWorkflowOutputs.get(localReusable)
        : new Set());
    jobContexts.set(jobName, {
      jobName,
      job,
      stepIds: idsForJob,
      stepOutputMap: outputsForJob,
      declaredNeeds: normalizeNeeds(job.needs),
    });
    if (typeof job.needs === 'string') {
      if (!jobNames.has(job.needs)) findings.push(finding(file, 'workflow.needs-reference', 'error', `job ${jobName} dipende da job inesistente: ${job.needs}`, lineFor(source, job.needs)));
    } else if (Array.isArray(job.needs)) {
      for (const dependency of job.needs) {
        if (!jobNames.has(String(dependency))) findings.push(finding(file, 'workflow.needs-reference', 'error', `job ${jobName} dipende da job inesistente: ${String(dependency)}`, lineFor(source, String(dependency))));
      }
    } else if (job.needs !== undefined) {
      findings.push(finding(file, 'workflow.needs-shape', 'error', `needs del job ${jobName} deve essere stringa o array`, lineFor(source, 'needs:')));
    }

    if (!reusable && job['runs-on'] === undefined) {
      findings.push(finding(file, 'workflow.runs-on', 'error', `job ${jobName} senza runs-on`, lineFor(source, `${jobName}:`)));
    }
    if (reusable && typeof job.uses === 'string' && job.uses.startsWith('./')) {
      const local = job.uses.split('@', 1)[0];
      if (!localReferenceExists(root, local, '.', exists)) findings.push(finding(file, 'workflow.local-reusable-workflow', 'error', `reusable workflow locale non trovato: ${local}`, lineFor(source, local)));
    }
    if (reusable) {
      if (job.steps !== undefined) findings.push(finding(file, 'workflow.reusable-job-steps', 'error', `job ${jobName} usa un reusable workflow e non può avere steps`, lineFor(source, 'steps:')));
      continue;
    }
    if (!Array.isArray(job.steps) || job.steps.length === 0) {
      findings.push(finding(file, 'workflow.steps', 'error', `job ${jobName} senza steps`, lineFor(source, `${jobName}:`)));
      continue;
    }
    const checkoutPaths = new Set();

    job.steps.forEach((rawStep, index) => {
      const stepLine = lineFor(source, typeof rawStep?.name === 'string' ? rawStep.name : '- name:');
      if (!isRecord(rawStep)) {
        findings.push(finding(file, 'workflow.step-shape', 'error', `step ${jobName}#${index + 1} non è una mappa`, stepLine));
        return;
      }
      const keys = Object.keys(rawStep);
      const hasRun = typeof rawStep.run === 'string';
      const hasUses = typeof rawStep.uses === 'string';
      const checkoutPath = hasUses ? checkoutPathFromStep(rawStep) : null;
      if (checkoutPath) checkoutPaths.add(checkoutPath);
      for (const unsupportedKey of ['background', 'wait-all']) {
        if (Object.prototype.hasOwnProperty.call(rawStep, unsupportedKey)) {
          findings.push(finding(
            file,
            'workflow.unsupported-step-key',
            'error',
            `chiave step non supportata da GitHub Actions: ${unsupportedKey}`,
            stepLine,
          ));
        }
      }
      if (hasRun === hasUses) findings.push(finding(file, 'workflow.step-executor', 'error', `step ${jobName}#${index + 1} deve avere esattamente uno tra run e uses`, stepLine));
      if (hasUses && rawStep.uses.startsWith('./') && !localReferenceExists(root, rawStep.uses, '.', exists, checkoutPaths)) {
        findings.push(finding(file, 'workflow.local-action', 'error', `local action non trovata: ${rawStep.uses}`, stepLine));
      }
      let outputInfo = { keys: new Set(), known: false };
      if (hasRun) {
        const workingRoot = staticWorkingDirectory(root, rawStep['working-directory']);
        const dynamicDirectory = workingRoot === null
          || /\b(?:cd|pushd)\s+["']?\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?|\bgit\s+clone\b/i.test(rawStep.run);
        const runtimeCheckout = checkoutPathForWorkingDirectory(root, workingRoot, checkoutPaths);
        outputInfo = stepOutputKeys(rawStep.run, {
          root,
          workingRoot,
          exists,
          readFile,
          followReferences: !dynamicDirectory && !runtimeCheckout,
        });
        const runtimeFileAssertions = extractFileExistenceAssertions(rawStep.run);
        const invokedCommandReferences = extractInvokedCommandReferences(rawStep.run);
        for (const candidate of extractCommandPaths(rawStep.run)) {
          const inWorkingDirectory = workingRoot !== null && exists(path.resolve(workingRoot, candidate));
          const invocations = invokedCommandReferences.filter((reference) => reference.path === candidate);
          const assertions = runtimeFileAssertions.get(candidate) || [];
          const verifiedAtRuntime = assertions.length > 0
            && (invocations.length === 0 || invocations.every((invocation) => assertions.some((assertion) => {
              if (assertion.index >= invocation.index) return false;
              return assertion.scope === null
                || (invocation.index > assertion.scope.start && invocation.index < assertion.scope.end);
            })));
          if (!inWorkingDirectory && !verifiedAtRuntime) {
            const runtimeOnly = dynamicDirectory || runtimeCheckout;
            findings.push(finding(
              file,
              'workflow.script-reference',
              runtimeOnly ? 'warning' : 'error',
              runtimeOnly
                ? runtimeCheckout
                  ? `script referenziato in una directory popolata da actions/checkout (${runtimeCheckout}), non verificabile dal checkout statico: ${candidate}`
                  : `script referenziato in una directory dinamica, non verificabile dal checkout statico: ${candidate}`
                : `script referenziato ma non trovato: ${candidate}`,
              stepLine,
              rawStep.run.trim().slice(0, 300),
            ));
          }
        }
        const operationalRun = shellOperationalText(rawStep.run, { preserveQuotedWritePaths: true });
        const dataWritePaths = extractDataWritePaths(rawStep.run, operationalRun);
        const hasValidation = hasEffectiveDataValidation(operationalRun);
        if (dataWritePaths.length > 0 && !hasValidation) {
          for (const dataPath of dataWritePaths) findings.push(finding(file, 'workflow.data-write-without-check', 'warning', `scrittura di ${dataPath} senza validazione visibile nello step; verificare completezza/timestamp/schema prima del commit`, stepLine, rawStep.run.trim().slice(0, 300)));
        }
      }

      if (rawStep.id !== undefined) {
        if (typeof rawStep.id !== 'string' || !STEP_ID_RE.test(rawStep.id)) {
          findings.push(finding(file, 'workflow.step-id', 'error', `step id non valido: ${String(rawStep.id)}`, stepLine));
        } else if (idsForJob.has(rawStep.id)) {
          findings.push(finding(file, 'workflow.duplicate-step-id', 'error', `step id duplicato nel job ${jobName}: ${rawStep.id}`, stepLine));
        } else {
          idsForJob.add(rawStep.id);
          outputsForJob.set(rawStep.id, outputInfo);
        }
      }
    });
  }

  const workflowCall = normalizeTriggers(workflow.on).workflow_call;
  const callSecrets = isRecord(workflowCall) ? workflowCall.secrets : null;
  // Repository secrets are intentionally not enumerable. Only a reusable
  // workflow's explicit `workflow_call.secrets` contract is statically
  // checkable; `secrets: inherit` delegates the contract to the caller.
  const workflowCallSecrets = isRecord(callSecrets) ? new Set(Object.keys(callSecrets)) : null;
  for (const context of jobContexts.values()) {
    validateJobExpressions(source, file, {
      ...context,
      jobNames,
      inputNames,
      jobOutputMap,
    }, findings, workflowCallSecrets);
  }
  void knownWorkflowNames;
}

export function auditWorkflowText(file, source, {
  root = ROOT,
  exists = fs.existsSync,
  readFile = fs.readFileSync,
  knownWorkflowNames = new Set(),
  reusableWorkflowOutputs = new Map(),
  parsedDocument = null,
} = {}) {
  const findings = [];
  let document = parsedDocument;
  try {
    document ??= parseDocument(String(source || ''), { prettyErrors: true });
  } catch (error) {
    findings.push(finding(file, 'yaml.parse', 'error', `YAML non parsabile: ${error.message}`, 1));
    return findings;
  }
  for (const warning of document.warnings || []) {
    findings.push(finding(file, 'yaml.warning', 'warning', warning.message, warning.linePos?.[0]?.line || 1));
  }
  if (document.errors?.length > 0) {
    for (const error of document.errors) findings.push(finding(file, 'yaml.parse', 'error', error.message, error.linePos?.[0]?.line || 1));
    return dedupeFindings(findings);
  }
  const workflow = document.toJS({ mapAsMap: false });
  validateWorkflowLevel(workflow, file, source, findings);
  if (!isRecord(workflow)) return dedupeFindings(findings);
  const triggers = normalizeTriggers(workflow.on);
  validateTriggers(triggers, knownWorkflowNames, file, source, findings);
  const inputNames = validateInputs(triggers, file, source, findings);
  validatePermissions(workflow, file, source, findings);
  validateJobs(workflow, file, source, root, exists, readFile, knownWorkflowNames, findings, reusableWorkflowOutputs);
  void inputNames;
  return dedupeFindings(findings);
}

export function auditWorkflowFiles(root = ROOT) {
  const files = workflowFiles(root);
  const contents = new Map();
  const parsedDocuments = new Map();
  const names = new Set();
  const reusableWorkflowOutputs = new Map();
  const parseFindings = [];
  for (const file of files) {
    const absolute = path.join(root, file);
    const source = fs.readFileSync(absolute, 'utf8');
    contents.set(file, source);
    try {
      const document = parseDocument(source, { prettyErrors: true });
      if ((document.errors || []).length === 0) {
        parsedDocuments.set(file, document);
        const workflow = document.toJS({ mapAsMap: false });
        if (isRecord(workflow)) {
          if (typeof workflow.name === 'string' && workflow.name.trim()) names.add(workflow.name.trim());
          const workflowCall = normalizeTriggers(workflow.on).workflow_call;
          if (isRecord(workflowCall) && isRecord(workflowCall.outputs)) {
            reusableWorkflowOutputs.set(file, new Set(Object.keys(workflowCall.outputs)));
          }
        }
      }
    } catch (error) {
      parseFindings.push(finding(file, 'yaml.parse', 'error', `YAML non parsabile: ${error.message}`, 1));
    }
  }
  const findings = [...parseFindings];
  for (const [file, source] of contents) {
    findings.push(...auditWorkflowText(file, source, {
      root,
      knownWorkflowNames: names,
      reusableWorkflowOutputs,
      parsedDocument: parsedDocuments.get(file) ?? null,
    }));
  }
  return {
    generatedAt: new Date().toISOString(),
    commit: currentCommit(root),
    filesScanned: files.length,
    // The recorder uses this independently enumerated inventory to avoid
    // promoting a report that merely claims a clean file count to a measured
    // L11 outcome.
    workflowFiles: [...files],
    workflowNames: [...names].sort(),
    findings: dedupeFindings(findings).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule)),
  };
}

function currentCommit(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function summarize(report) {
  const summary = { error: 0, warning: 0, info: 0, total: report.findings.length };
  for (const item of report.findings) summary[item.severity] = (summary[item.severity] || 0) + 1;
  return summary;
}

function positiveIntegerOrNull(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

function normalizeIsoTimestamp(value) {
  const timestamp = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function addHoursOrNull(startAt, hours) {
  const startMs = Date.parse(startAt || '');
  return Number.isFinite(startMs) && Number.isInteger(hours) && hours > 0
    ? new Date(startMs + hours * HOUR_MS).toISOString()
    : null;
}

/**
 * Metadata duraturi per un avviso L11.
 *
 * L'owner resta il ruolo dichiarato dal registry, mai una persona scelta dal
 * runner. Le deadline partono dal timestamp del report: la deadline owner è
 * lo SLA di presa in carico, mentre expiresAt è il TTL del candidato. Il
 * prossimo riesame è la deadline dello SLA owner, che per L11 coincide con la
 * cadenza giornaliera dichiarata.
 *
 * Se policy o timestamp non sono osservabili, il risultato è esplicitamente
 * `unmeasurable` e non sostituisce i valori mancanti con default locali.
 */
export function buildL11OperationalMetadata({
  policy = null,
  generatedAt = null,
  registryPath = L11_REGISTRY_PATH,
  reason = null,
} = {}) {
  const isL11Policy = policy?.loopId === L11_LOOP_ID;
  const lifecycle = isL11Policy && policy.lifecycle && typeof policy.lifecycle === 'object'
    ? policy.lifecycle
    : {};
  const owner = isL11Policy && typeof policy.owner === 'string' && policy.owner.trim()
    ? policy.owner.trim()
    : null;
  const cadence = isL11Policy && typeof policy.cadence === 'string' && policy.cadence.trim()
    ? policy.cadence.trim()
    : null;
  const observedAt = normalizeIsoTimestamp(generatedAt);
  const candidateTtlHours = positiveIntegerOrNull(lifecycle.candidateTtlHours);
  const ownerSlaHours = positiveIntegerOrNull(lifecycle.ownerSlaHours);
  const postMergeVerificationHours = positiveIntegerOrNull(lifecycle.postMergeVerificationHours);
  const actionPolicy = {
    healthy: isL11Policy && typeof policy.actionPolicy?.healthy === 'string'
      && policy.actionPolicy.healthy.trim() ? policy.actionPolicy.healthy.trim() : null,
    needsReview: isL11Policy && typeof policy.actionPolicy?.needsReview === 'string'
      && policy.actionPolicy.needsReview.trim() ? policy.actionPolicy.needsReview.trim() : null,
  };
  const deadlineAt = addHoursOrNull(observedAt, ownerSlaHours);
  const expiresAt = addHoursOrNull(observedAt, candidateTtlHours);
  const complete = Boolean(
    observedAt
      && owner
      && cadence
      && candidateTtlHours
      && ownerSlaHours
      && postMergeVerificationHours
      && deadlineAt
      && expiresAt
      && actionPolicy.healthy
      && actionPolicy.needsReview,
  );

  return {
    schemaVersion: L11_METADATA_SCHEMA_VERSION,
    loopId: L11_LOOP_ID,
    status: complete ? 'available' : 'unmeasurable',
    owner,
    ownerType: owner ? 'registry-role' : null,
    registryPath,
    generatedAt: observedAt,
    cadence,
    lifecycle: {
      candidateTtlHours,
      ownerSlaHours,
      postMergeVerificationHours,
    },
    // Keep the lifecycle limits flat as well: existing status consumers expose
    // these names and older readers can ignore this additive metadata block.
    candidateTtlHours,
    ownerSlaHours,
    postMergeVerificationHours,
    actionPolicy,
    deadlineAt,
    expiresAt,
    nextReviewAt: deadlineAt,
    ...(reason ? { reason } : {}),
  };
}

/** Missing L11 lifecycle policy is an audit error, not an ordinary warning. */
export function l11OperationalMetadataFinding(metadata, registryPath = L11_REGISTRY_PATH) {
  if (metadata?.status === 'available') return null;
  return finding(
    registryPath,
    'loop-registry.l11-operational-metadata',
    'error',
    'L11 operational metadata is unavailable; owner, TTL and SLA cannot be verified',
    1,
    metadata?.reason || 'metadata status is not available',
  );
}

/** Read the validated L11 policy without weakening the audit on bad input. */
export function loadL11OperationalMetadata({
  root = ROOT,
  generatedAt = null,
  registryPath = L11_REGISTRY_PATH,
} = {}) {
  try {
    const { policy } = loadLoopPolicy(path.resolve(root, registryPath), L11_LOOP_ID);
    return buildL11OperationalMetadata({ policy, generatedAt, registryPath });
  } catch (error) {
    return buildL11OperationalMetadata({
      generatedAt,
      registryPath,
      reason: `L11 registry metadata unavailable: ${error?.message || String(error)}`,
    });
  }
}

/**
 * Keep the L11 issue route proportional to the evidence actually observed.
 *
 * Errors are deterministic defects that the bounded issue-fix path may inspect
 * and propose through a PR. Warnings are intentionally ambiguous signals: they
 * remain visible and durable, but must not consume fixer quota or be presented
 * as an approved remediation candidate. The separate review label also makes a
 * warning-only recurrence distinguishable from a fixable one without using the
 * `needs-human` label, which has its own rescue/sweep semantics. A missing or
 * malformed registry action policy is review-only too: routing cannot be
 * inferred from the finding count alone.
 */
export function auditIssueRouting(summary, metadata) {
  const provenError = Number(summary?.error || 0) > 0;
  const reviewAction = metadata?.status === 'available' && metadata.actionPolicy?.needsReview;
  const issueAllowed = typeof reviewAction === 'string'
    && reviewAction.split('+').map((part) => part.trim()).includes('issue');
  const canQueue = provenError && issueAllowed;
  return {
    labels: [
      'operations-audit',
      canQueue ? 'agent:fix-queued' : 'operations-audit-review',
      'agent:no-age-out',
    ],
    add: canQueue ? 'agent:fix-queued' : 'operations-audit-review',
    remove: canQueue ? 'operations-audit-review' : 'agent:fix-queued',
    route: canQueue ? 'bounded-fix-queue' : 'review-only',
  };
}

function shortHash(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function findingIdentity(item) {
  return [
    item?.file || '',
    item?.line || '',
    item?.rule || '',
    item?.severity || '',
    item?.message || '',
    item?.evidence || '',
  ].join('\u0000');
}

/**
 * Machine-readable handoff for the normal issue → triage → fixer path.
 *
 * L11 itself remains observe/report-only. `remediationPr` is deliberately
 * empty here: the fixer may later attach proof after it has actually opened a
 * PR. The IDs make that proof correlate to this candidate and observation,
 * while a missing registry/TTL keeps the contract ineligible fail-closed.
 */
export function buildL11IssueContract({
  report = {},
  metadata = null,
  routing = null,
  repository = process.env.GITHUB_REPOSITORY || process.env.GH_REPO || null,
  runId = process.env.GITHUB_RUN_ID || null,
  runAttempt = process.env.GITHUB_RUN_ATTEMPT || null,
} = {}) {
  const findings = Array.isArray(report.findings)
    ? report.findings.map(findingIdentity).sort()
    : [];
  const candidateId = `lf-candidate-${shortHash(JSON.stringify({
    loopId: L11_LOOP_ID,
    registryPath: metadata?.registryPath || L11_REGISTRY_PATH,
    actionClass: metadata?.actionPolicy?.needsReview || null,
    findings,
  }))}`;
  const generatedAt = normalizeIsoTimestamp(report.generatedAt || metadata?.generatedAt);
  const sourceRecordId = `lf-source-${shortHash(JSON.stringify({
    loopId: L11_LOOP_ID,
    repository,
    workflow: 'technical-operations-supervisor',
    runId,
    runAttempt,
    commit: report.commit || null,
    generatedAt,
  }))}`;
  const candidateTtlHours = positiveIntegerOrNull(metadata?.candidateTtlHours);
  const expiresAt = normalizeIsoTimestamp(metadata?.expiresAt);
  return {
    schemaVersion: L11_ISSUE_CONTRACT_SCHEMA_VERSION,
    loopId: L11_LOOP_ID,
    mode: 'observe-report-only',
    candidateId,
    sourceRecordId,
    sourceCommit: report.commit || null,
    registryPath: metadata?.registryPath || null,
    generatedAt,
    candidateTtlHours,
    expiresAt,
    ttl: { hours: candidateTtlHours, expiresAt },
    actionClass: metadata?.actionPolicy?.needsReview || null,
    route: routing?.route || 'review-only',
    remediationPrProofRequired: true,
    remediationPr: null,
  };
}

export function renderL11IssueContract(contract) {
  return `${L11_ISSUE_CONTRACT_MARKER} ${JSON.stringify(contract)} -->`;
}

/** Keep the latest contract in the issue body, including deduplicated recurrences. */
function syncAuditIssueContract(issueNumber, contract, fallbackBody) {
  if (!issueNumber) return;
  const marker = renderL11IssueContract(contract);
  try {
    const currentJson = execFileSync('gh', [
      'issue', 'view', String(issueNumber), '--json', 'body',
      ...(process.env.GH_REPO ? ['--repo', process.env.GH_REPO] : []),
    ], { cwd: ROOT, encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'inherit'] });
    const current = JSON.parse(currentJson).body || '';
    const body = L11_ISSUE_CONTRACT_RE.test(current)
      ? current.replace(L11_ISSUE_CONTRACT_RE, marker)
      : [marker, current || fallbackBody || '_no details provided_'].filter(Boolean).join('\n\n');
    const boundedBody = body.length > MAX_ISSUE_BODY_LENGTH
      ? `${body.slice(0, MAX_ISSUE_BODY_LENGTH - 30)}\n\n...(truncated)`
      : body;
    execFileSync('gh', [
      'issue', 'edit', String(issueNumber), '--body', boundedBody,
      ...(process.env.GH_REPO ? ['--repo', process.env.GH_REPO] : []),
    ], { cwd: ROOT, encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'inherit'] });
    console.log(`Issue audit #${issueNumber}: contratto L11 aggiornato nel body`);
  } catch (error) {
    // The issue/comment remains durable even if this reconciliation is
    // temporarily unavailable. The next audit recurrence retries it; triage
    // must not infer eligibility from a missing body marker.
    console.error(`Impossibile sincronizzare il contratto L11 dell'issue #${issueNumber}: ${error.message}`);
  }
}

/**
 * Synchronise routing labels on both a newly-created issue and a deduplicated
 * recurrence. `createGithubIssue` applies labels on creation, but intentionally
 * does not mutate arbitrary labels on an existing twin; without this explicit
 * reconciliation, a warning-only tracker could remain stuck in `agent:fix-queued`
 * forever after the audit became warning-only.
 */
function syncAuditIssueRouting(issueNumber, summary, metadata) {
  if (!issueNumber) return;
  const routing = auditIssueRouting(summary, metadata);
  try {
    // Deduplicated issues return before createGithubIssue's normal label
    // provisioning path. Provision the target label here too, otherwise the
    // first warning-only recurrence can fail to leave the durable review route.
    ensureLabelsExist([routing.add]);
    execFileSync('gh', [
      'issue', 'edit', String(issueNumber),
      '--add-label', routing.add,
      '--remove-label', routing.remove,
      ...(process.env.GH_REPO ? ['--repo', process.env.GH_REPO] : []),
    ], { cwd: ROOT, encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'inherit'] });
    console.log(`Issue audit #${issueNumber}: routing=${routing.route}`);
  } catch (error) {
    // The issue itself is already persisted by createGithubIssue. A label-sync
    // failure must stay visible, but must not turn a successful evidence write
    // into a false audit failure; the next recurrence retries idempotently.
    console.error(`Impossibile sincronizzare il routing dell'issue audit #${issueNumber}: ${error.message}`);
  }
}

function compactFindings(findings) {
  const groups = new Map();
  for (const item of findings) {
    const key = [item.file, item.rule, item.severity, item.message].join('\u0000');
    const group = groups.get(key) || { ...item, lines: [] };
    if (!group.lines.includes(item.line)) group.lines.push(item.line);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    message: group.lines.length > 1
      ? `${group.message} (${group.lines.length} occorrenze; linee ${group.lines.slice(0, 8).join(', ')}${group.lines.length > 8 ? ', …' : ''})`
      : group.message,
  }));
}

export function renderMarkdown(report, { maxFindings = 240, compact = true } = {}) {
  const summary = summarize(report);
  const lines = [
    '## Technical operations audit',
    '',
    `- Workflow scansionati: **${report.filesScanned}**`,
    `- Binding registry flotta: **${report.registry?.loopsScanned ?? 'n/d'} loop**`,
    `- Errori: **${summary.error}** · warning: **${summary.warning}** · totale: **${summary.total}**`,
    `- Commit osservato: \`${report.commit || 'sconosciuto'}\``,
    `- Generato: ${report.generatedAt}`,
    '',
  ];
  if (report.operationalMetadata) {
    lines.push(
      '### Metadata operativi L11',
      '',
      '```json',
      JSON.stringify(report.operationalMetadata, null, 2),
      '```',
      '',
    );
  }
  const visibleFindings = compact ? compactFindings(report.findings) : report.findings;
  const selected = visibleFindings.slice(0, maxFindings);
  for (const item of selected) {
    const icon = item.severity === 'error' ? '🔴' : item.severity === 'warning' ? '🟡' : '🔵';
    lines.push(`${icon} \`${item.file}:${item.line}\` **${item.rule}** — ${item.message}`);
    if (item.evidence) lines.push(`  - prova: \`${String(item.evidence).replace(/`/g, "'")}\``);
  }
  if (visibleFindings.length > maxFindings) lines.push(`\n… altre ${visibleFindings.length - maxFindings} classi di finding nell'artifact JSON (${report.findings.length} finding completi).`);
  if (report.findings.length === 0) lines.push('✅ Nessun finding strutturale o logico nelle regole attive.');
  return lines.join('\n');
}

function cliValue(argv, flag) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : null;
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

export function canReportL11Issue(env = process.env) {
  const ref = 'refs/heads/main';
  const repo = env.GITHUB_REPOSITORY;
  return env.GITHUB_ACTIONS === 'true'
    && Boolean(repo)
    && (!env.GH_REPO || env.GH_REPO === repo)
    && env.GITHUB_REF === ref
    && env.GITHUB_WORKFLOW_REF === `${repo}/.github/workflows/${L11_WORKFLOW}@${ref}`
    && (env.GITHUB_EVENT_NAME === 'schedule' || env.GITHUB_EVENT_NAME === 'workflow_dispatch');
}

async function main() {
  const argv = process.argv.slice(2);
  const workflowReport = auditWorkflowFiles(ROOT);
  const registryReport = auditLoopFleetBindings({ root: ROOT });
  const operationalMetadata = loadL11OperationalMetadata({
    root: ROOT,
    generatedAt: workflowReport.generatedAt,
    registryPath: registryReport.registryPath,
  });
  const operationalMetadataFinding = l11OperationalMetadataFinding(
    operationalMetadata,
    registryReport.registryPath,
  );
  const report = {
    ...workflowReport,
    registry: {
      path: registryReport.registryPath,
      loopsScanned: registryReport.loopsScanned,
      loopIds: registryReport.loopIds,
    },
    operationalMetadata,
    findings: dedupeFindings([
      ...workflowReport.findings,
      ...registryReport.findings,
      ...(operationalMetadataFinding ? [operationalMetadataFinding] : []),
    ])
      .sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line || left.rule.localeCompare(right.rule)),
  };
  const summary = summarize(report);
  const routing = auditIssueRouting(summary, operationalMetadata);
  const issueContract = buildL11IssueContract({
    report,
    metadata: operationalMetadata,
    routing,
  });
  report.operationalMetadata = {
    ...report.operationalMetadata,
    routing: {
      route: routing.route,
      add: routing.add,
      remove: routing.remove,
    },
    issueContract,
  };
  const reportPath = cliValue(argv, '--report');
  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
    fs.writeFileSync(path.resolve(reportPath), `${JSON.stringify({ ...report, summary }, null, 2)}\n`);
  }
  if (argv.includes('--json')) console.log(JSON.stringify({ ...report, summary }, null, 2));
  else console.log(renderMarkdown(report));

  let issuePersisted = false;
  const issueRequested = argv.includes('--issue');
  const issueAllowed = !issueRequested || canReportL11Issue();
  if (!issueAllowed) {
    console.error('--issue richiede il Technical operations supervisor su main (schedule o workflow_dispatch).');
  }
  if (issueRequested && issueAllowed && report.findings.length > 0) {
    const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null;
    const description = [
      renderL11IssueContract(issueContract),
      '',
      renderMarkdown(report),
      '',
      '### Azione del supervisore',
      '',
      '- Questo report è stato prodotto senza modificare workflow o dati.',
      `- Routing: **${routing.route}** — gli errori provati possono entrare nell’issue-fix bounded; i warning restano da confermare con una prova runtime.`,
      '- Un dato non osservabile resta `unmeasurable`, non viene trasformato in zero.',
      runUrl ? `- Run: ${runUrl}` : '',
    ].filter(Boolean).join('\n');
    try {
      const result = await createGithubIssue({
        title: DEFAULT_ISSUE_TITLE,
        description,
        priority: summary.error > 0 ? 2 : 3,
        labels: routing.labels,
        workflow: 'technical-operations-supervisor',
        signals: {
          comando: 'node scripts/ci/technical-operations-audit.mjs --issue --strict',
          evidenza: [`${report.filesScanned} workflow`, `${summary.error} errori`, `${summary.warning} warning`],
        },
      });
      issuePersisted = Boolean(result?.persisted);
      if (issuePersisted) {
        syncAuditIssueContract(result.number, issueContract, description);
        syncAuditIssueRouting(result.number, summary, operationalMetadata);
      }
      console.log(issuePersisted ? `Issue audit persistita: #${result.number || '?'}\n` : 'Issue audit non persistita.\n');
    } catch (error) {
      console.error(`Impossibile persistere l'issue audit: ${error.message}`);
    }
  }
  if (issueRequested && issueAllowed && summary.total === 0) {
    setOutput('resolved_issue_title', DEFAULT_ISSUE_TITLE);
  }
  setOutput('files_scanned', report.filesScanned);
  setOutput('finding_count', summary.total);
  setOutput('error_count', summary.error);
  setOutput('warning_count', summary.warning);
  setOutput('issue_reported', issuePersisted ? 'true' : 'false');

  if (!issueAllowed || (argv.includes('--strict') && summary.error > 0 && !issuePersisted)) process.exitCode = 1;
}

const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 2;
});
