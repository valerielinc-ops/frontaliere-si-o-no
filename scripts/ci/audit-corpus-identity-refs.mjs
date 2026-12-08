#!/usr/bin/env node
/**
 * Audit of the references to the former corpus account (`nanakokyobashi-rgb`)
 * and of the credentials that belonged to it.
 *
 * Why. The corpus lives in ONE place, named by `scripts/lib/corpus-identity.json`.
 * After the move to the consolato account nothing on the site may still call the
 * old account at runtime: a literal that survives is a call to a suspended
 * account (404/403) or, worse, a trust decision made on a login nobody controls.
 * The old name stays legitimate only where it is history, never behaviour.
 *
 * What is a finding ("runtime" line). A line that, in a file of the audited
 * scope, contains one of the PATTERNS below and is NOT one of:
 *   - a pure comment line (`//`, `*`, `/*`, `#`, `<!--`): comments describe, they do not run;
 *   - a link to a historical issue/PR/run/commit
 *     (`nanakokyobashi-rgb/frontaliere-articles#1570`, `.../pull/12`);
 *   - in an allowlisted FILE (`ALLOWLISTED_FILES`: tests and fixtures of past
 *     cases, dated documents) or an allowlisted LINE (`ALLOWLISTED_LINES`: the
 *     trusted-author lists where the old login stays NEXT TO the new owner so
 *     that historical PRs keep being recognised, exact historical-owner
 *     constants used only for classifying old corpus references, a generated
 *     explanatory note, and provenance-only manifest reason strings).
 *
 * Reproducible search. The CLI walks the working tree, skipping what is not
 * materialised in a sparse worktree; `--ref <git-ref>` reads the same scope from
 * git objects instead (`git ls-tree` + `git cat-file --batch`), which is how to
 * audit `origin/main` without checking out `public/` or `data/`. Never use
 * `git grep` over the whole repository (the resource guard blocks it).
 *
 *   node scripts/ci/audit-corpus-identity-refs.mjs            # working tree, human report
 *   node scripts/ci/audit-corpus-identity-refs.mjs --ref origin/main --json
 *
 * Exit code: 0 with no runtime line, 1 otherwise, 2 on usage/IO errors.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Directories (and top-level files) audited. `packages/articles/content/` is corpus data, not code. */
export const AUDITED_ROOTS = Object.freeze([
  'scripts',
  'functions',
  'packages/articles',
  '.github',
  'build-plugins',
  'services',
  'src',
  'docs',
  'tests',
  'infra',
  'server',
  'components',
  'hooks',
]);

export const SKIPPED_PREFIXES = Object.freeze([
  'node_modules/',
  'packages/articles/content/',
  'functions/node_modules/',
  // Written untracked into the CI workspace by the sibling-check gate: it quotes the constructs
  // of the diff (it names ARTICLES_REPO_PAT whenever a workflow stops using it), not repository code.
  'sibling-report.json',
]);

/** What counts as a reference to the former account or to its credentials. */
// Workflow FILE names such as `transport-generator-to-nanako.yml` are identifiers kept because other
// workflows and tests name them; they carry no account reference and are not matched.
export const PATTERNS = Object.freeze([
  { id: 'old-owner', re: /nanakokyobashi-rgb/iu },
  { id: 'old-pat', re: /GITHUB_PAT_NANAKO/u },
  { id: 'old-articles-pat', re: /ARTICLES_REPO_PAT/u },
]);

/**
 * Whole files in which the old name is history. Keep this list SHORT and
 * justified: every entry is a place the audit stops looking.
 */
export const ALLOWLISTED_FILES = Object.freeze([
  { prefix: 'scripts/ci/audit-corpus-identity-refs.mjs', reason: 'this audit names the patterns it looks for' },
  { prefix: 'tests/', reason: 'tests and fixtures of historical cases assert the old name on purpose' },
  { prefix: 'scripts/ci/data/identical-twin-manifest-snapshot.json', reason: 'frozen copy of the corpus loop-sync manifest: its `reason` strings are prose written by the corpus, not configuration' },
  { prefix: 'FOLLOWUP.md', reason: 'dated follow-up ledger' },
  { prefix: 'docs/AGENTS-HISTORY.md', reason: 'dated incident history' },
  { prefix: 'docs/articles-generator-migration.md', reason: 'dated migration record (2026-07/08)' },
  { prefix: 'docs/assisted-application/', reason: 'dated studies that cite historical corpus PRs' },
  { prefix: 'docs/audit-bollettino-email.md', reason: 'dated audit' },
  { prefix: 'docs/citta-dei-laghi-content-brief.md', reason: 'dated content brief' },
  { prefix: 'docs/editorial-longform-audit.md', reason: 'dated audit' },
]);

/**
 * Narrow line exceptions for historical classification/provenance. Match on
 * (file, regex): a line in the same file that changes meaning does not inherit
 * the exception.
 */
export const ALLOWLISTED_LINES = Object.freeze([
  {
    file: 'scripts/ci/prepare-crawler-workflow-corpus-sync.mjs',
    re: /LEGACY_CORPUS_ISSUE_REPOSITORY\s*=/u,
    reason: 'adaptation issues recorded before the move are links to the former repository (history)',
  },
  {
    file: 'scripts/ci/pr-fixer-claim.mjs',
    re: /LEGACY_CORPUS_ACTOR\s*=/u,
    reason: 'claims posted by the former owner stay recognised, next to the new owner',
  },
  {
    file: 'scripts/ci/followup-drainer.mjs',
    re: /LEGACY_CORPUS_ACTOR\s*=/u,
    reason: 'decompose events posted by the former owner stay recognised, next to the new owner',
  },
  {
    file: 'scripts/ci/orphan-pr-custodian.mjs',
    re: /TRUSTED_COMMENTER_RE\s*=/u,
    reason: 'trusted commenters: historical PRs carry the old login, new ones the consolato owner',
  },
  {
    file: 'scripts/ci/pr-fixer-claim.mjs',
    re: /CLAIM_ACTOR_RE\s*=/u,
    reason: 'claim actors: historical PRs carry the old login, new ones the consolato owner',
  },
  {
    file: 'scripts/ci/followup-drainer.mjs',
    re: /DECOMPOSE_TRUSTED_ACTOR_RE\s*=/u,
    reason: 'trusted actors: historical PRs carry the old login, new ones the consolato owner',
  },
  {
    file: 'scripts/ci/followup-drainer.mjs',
    re: /^\s*const note = `🔗 \*\*Debito verso il gemello \(drainer, zero-Claude\)\*\*:/u,
    predicate: (text) => {
      const marker = '\\`ARTICLES_REPO_PAT\\`';
      if ((text.match(/ARTICLES_REPO_PAT/gu) ?? []).length !== 1 || !text.includes(marker)) return false;
      const withoutMarker = text.replace(marker, '');
      return !PATTERNS.some(({ re }) => re.test(withoutMarker));
    },
    reason: 'generated sibling-debt note explains credential ownership; it does not read or use the retired credential',
  },
  {
    file: 'scripts/ci/loop-sync-manifest.json',
    re: /^\s*"reason": "(?=(?:[^"\\]|\\.)*(?:nanakokyobashi-rgb|GITHUB_PAT_NANAKO|ARTICLES_REPO_PAT))(?:[^"\\]|\\.)*",?\s*$/u,
    reason: 'corpus loop manifest reason is provenance prose; operational fields remain audited',
  },
  {
    file: 'scripts/ci/translate-queue-recovery.mjs',
    re: /^export const HISTORICAL_CORPUS_OWNERS = Object\.freeze\(\['nanakokyobashi-rgb'\]\);$/u,
    reason: 'historical owner is used only to classify old repository references',
  },
  {
    file: 'scripts/lib/corpus-repository.mjs',
    re: /^export const HISTORICAL_CORPUS_OWNERS = Object\.freeze\(\['nanakokyobashi-rgb'\]\);$/u,
    reason: 'historical owner is used only to classify old repository references',
  },
]);

const HISTORICAL_LINK_RE = /nanakokyobashi-rgb\/[A-Za-z0-9._-]+(?:#\d+|\/(?:issues|pull|pulls|actions\/runs|commit|commits|blob|tree)\/[^\s)'"`]*)/giu;
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*|#|<!--|--\s)/u;

function isSkipped(path) {
  return SKIPPED_PREFIXES.some((prefix) => path.startsWith(prefix) || path.includes(`/${prefix}`));
}

function allowlistedFile(path) {
  return ALLOWLISTED_FILES.find(({ prefix }) => path === prefix || path.startsWith(prefix));
}

function stripHistoricalLinks(line) {
  return line.replace(HISTORICAL_LINK_RE, '');
}

/**
 * Classify the lines of ONE file. Returns `{ runtime, comment, historical, allowlisted }`:
 * arrays of `{ path, line, text, pattern }`.
 */
export function auditFile(path, content) {
  const result = { runtime: [], comment: [], historical: [], allowlisted: [] };
  const file = allowlistedFile(path);
  const lines = String(content).split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    for (const { id, re } of PATTERNS) {
      if (!re.test(text)) continue;
      const finding = { path, line: index + 1, text: text.trim().slice(0, 240), pattern: id };
      if (file) {
        result.allowlisted.push({ ...finding, reason: file.reason });
      } else if (id === 'old-owner' && !re.test(stripHistoricalLinks(text))) {
        result.historical.push(finding);
      } else if (COMMENT_LINE_RE.test(text)) {
        result.comment.push(finding);
      } else {
        const line = ALLOWLISTED_LINES.find((entry) => entry.file === path && entry.re.test(text));
        if (line && (!line.predicate || line.predicate(text))) {
          result.allowlisted.push({ ...finding, reason: line.reason });
        }
        else result.runtime.push(finding);
      }
      break;
    }
  }
  return result;
}

/** Audit `[{ path, content }]`; paths are repository-relative with `/`. */
export function auditFiles(files) {
  const total = { runtime: [], comment: [], historical: [], allowlisted: [], files: 0 };
  for (const { path, content } of files) {
    if (isSkipped(path)) continue;
    total.files += 1;
    const result = auditFile(path, content);
    for (const key of ['runtime', 'comment', 'historical', 'allowlisted']) total[key].push(...result[key]);
  }
  return total;
}

function looksBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

/** Working-tree walk of the audited scope (what is materialised on disk). */
export function collectWorkingTreeFiles(root = process.cwd()) {
  const out = [];
  const walk = (relative) => {
    const absolute = join(root, relative);
    let entries;
    try {
      entries = readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = posix.join(relative, entry.name);
      if (isSkipped(`${child}/`) || isSkipped(child)) continue;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) {
        const buffer = readFileSync(join(root, child));
        if (!looksBinary(buffer)) out.push({ path: child, content: buffer.toString('utf8') });
      }
    }
  };
  for (const auditedRoot of AUDITED_ROOTS) {
    if (existsSync(join(root, auditedRoot))) walk(auditedRoot);
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const absolute = join(root, entry.name);
    if (statSync(absolute).size > 2_000_000) continue;
    const buffer = readFileSync(absolute);
    if (!looksBinary(buffer)) out.push({ path: entry.name, content: buffer.toString('utf8') });
  }
  return out;
}

/** Same scope read from git objects: independent of sparse checkout. */
export async function collectGitFiles(ref, root = process.cwd()) {
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const listing = git(['ls-tree', '-r', '-z', '--long', ref]).split('\0').filter(Boolean);
  const wanted = [];
  for (const entry of listing) {
    const match = /^(\d+) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/u.exec(entry);
    if (!match) continue;
    const [, , oid, size, path] = match;
    if (Number(size) > 2_000_000 || isSkipped(path)) continue;
    const topLevel = !path.includes('/');
    if (topLevel || AUDITED_ROOTS.some((auditedRoot) => path.startsWith(`${auditedRoot}/`))) wanted.push({ oid, path });
  }
  const child = spawn('git', ['-C', root, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const chunks = [];
  child.stdout.on('data', (chunk) => chunks.push(chunk));
  const closed = new Promise((resolveClose, reject) => {
    child.on('error', reject);
    child.on('close', resolveClose);
  });
  child.stdin.end(wanted.map(({ oid }) => `${oid}\n`).join(''));
  await closed;
  const buffer = Buffer.concat(chunks);
  const files = [];
  let offset = 0;
  for (const { path } of wanted) {
    const eol = buffer.indexOf(0x0a, offset);
    const [, , size] = buffer.subarray(offset, eol).toString('utf8').split(' ');
    const start = eol + 1;
    const body = buffer.subarray(start, start + Number(size));
    offset = start + Number(size) + 1;
    if (!looksBinary(body)) files.push({ path, content: body.toString('utf8') });
  }
  return files;
}

export function formatReport(report, { verbose = false } = {}) {
  const lines = [
    `corpus identity audit: ${report.files} files, ${report.runtime.length} runtime, `
      + `${report.comment.length} comment, ${report.historical.length} historical, ${report.allowlisted.length} allowlisted`,
  ];
  for (const finding of report.runtime) {
    lines.push(`RUNTIME ${finding.path}:${finding.line} [${finding.pattern}] ${finding.text}`);
  }
  if (verbose) {
    for (const key of ['comment', 'historical', 'allowlisted']) {
      for (const finding of report[key]) lines.push(`${key.toUpperCase()} ${finding.path}:${finding.line} [${finding.pattern}] ${finding.text}`);
    }
  }
  return lines.join('\n');
}

async function main(argv) {
  const args = [...argv];
  const take = (flag) => {
    const index = args.indexOf(flag);
    if (index === -1) return undefined;
    const [, value] = args.splice(index, 2);
    return value;
  };
  const ref = take('--ref');
  const root = resolve(take('--root') ?? process.cwd());
  const json = args.includes('--json');
  const verbose = args.includes('--verbose');
  const files = ref ? await collectGitFiles(ref, root) : collectWorkingTreeFiles(root);
  const report = auditFiles(files);
  process.stdout.write(`${json ? JSON.stringify(report, null, 2) : formatReport(report, { verbose })}\n`);
  process.exitCode = report.runtime.length === 0 ? 0 : 1;
}

/** Entry-point check that survives `node -` (argv[1] === '-'): see scripts/lib/corpus-identity.mjs. */
function isMainModule() {
  try {
    return Boolean(process.argv[1])
      && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
