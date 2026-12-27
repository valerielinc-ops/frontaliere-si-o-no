import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * Focused contract tests for the related selector.
 *
 * The former regression file launched the real runner against the complete
 * repository dozens of times. Its own graph rebuild made the test take more
 * than three minutes and it could hide the production failure behind another
 * expensive fallback. These fixtures keep the subprocess seam, but contain
 * only the handful of files needed by each assertion.
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const RUNNER = path.join(ROOT, 'scripts/ci/run-related-tests.mjs');
const roots: string[] = [];

function link(root: string, relative: string) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(path.join(ROOT, relative), target);
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function fixture(files: Record<string, string>, linked: string[] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'related-selection-contract-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'scripts/ci/lib'), { recursive: true });
  for (const relative of [
    'scripts/ci/run-related-tests.mjs',
    'scripts/ci/corpus-wide-tests.mjs',
    'scripts/ci/dataset-dependent-tests.mjs',
    'scripts/ci/scan-site-hardcoded-secrets.mjs',
    'scripts/ci/corpus-ahead-check.mjs',
    'scripts/ci/lib/select-max-workers.mjs',
    'scripts/ci/lib/typecheck-sparse.mjs',
    'scripts/ci/lib/related-graph-scope.mjs',
    'scripts/lib/crawler-generation-runtime-paths.mjs',
    'scripts/lib/article-chunk-publish-freshness.mjs',
    ...linked,
  ]) link(root, relative);
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'related-selection@example.invalid');
  git(root, 'config', 'user.name', 'related-selection-contract');
  git(root, 'add', '.');
  const dataFixtures = Object.keys(files).filter((relative) => relative.startsWith('data/'));
  if (dataFixtures.length > 0) git(root, 'add', '-f', '--', ...dataFixtures);
  git(root, 'commit', '-qm', 'selection fixture');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'update-ref', 'refs/remotes/origin/main', base);
  return root;
}

function select(
  root: string,
  changed: string[],
  status = 'complete',
  extraEnv: Record<string, string> = {},
) {
  const changedPath = path.join(root, 'changed-paths.txt');
  const statusPath = path.join(root, 'changed-paths-status.txt');
  const outputPath = path.join(root, 'github-output.txt');
  fs.writeFileSync(changedPath, `${changed.join('\n')}\n`);
  fs.writeFileSync(statusPath, `${status}\n`);
  const result = spawnSync(process.execPath, [RUNNER, '--select-only'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    // A selection that does not terminate must fail this file, not hold the
    // worker: the CI step once ran for the whole 6-hour job budget.
    timeout: 10_000,
    env: {
      ...process.env,
      CHANGED_PATHS_FILE: changedPath,
      CHANGED_PATHS_STATUS_FILE: statusPath,
      VITEST_RELATED_GRAPH: path.join(root, 'graph.json'),
      VITEST_RELATED_DRY_RUN: 'true',
      VITEST_SKIP_CORPUS_WIDE: 'true',
      VITEST_SKIP_LIVE_DATA: '',
      GITHUB_ACTIONS: '',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_OUTPUT: outputPath,
      ...extraEnv,
    },
  });
  return {
    ...result,
    output: fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : '',
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('run-related-tests selection contract', () => {
  const sourceTreeLintFiles = [
    'tests/gh-slurp-jq-guard.test.ts',
    'tests/no-hardcoded-secrets.test.ts',
    'tests/run-listing-created-window.test.ts',
    'tests/workflow-app-token-capability.test.ts',
    'tests/crawler-generation-observer-workflow.test.ts',
    'tests/housekeeping-sparse-paths.test.ts',
    'tests/score-ledger-persistence.test.ts',
    'tests/undici-dispatcher-fetch-pairing.test.ts',
    'tests/is-invoked-directly.test.ts',
    'tests/entrypoint-guard-identity.test.ts',
    'tests/translation-protected-tokens.test.ts',
    'tests/myswitzerland-browser-ua-confinement.test.ts',
    'tests/slug-write-encapsulation.test.ts',
    'tests/resolve-issue-by-title-ratchet.test.ts',
    'tests/gh-exec-buffer-census.test.ts',
    'tests/seo/bing-seo-loop-sparse-closure.test.ts',
    'tests/vite-config-import-graph.test.ts',
    'tests/vite-config-graph-no-alias.test.ts',
    'tests/checkout-sparse-profiles.test.ts',
  ];

  it('does not fan out source-tree lints for an unrelated scripts file', () => {
    const root = fixture({
      'scripts/assisted-application/portal-replay.mjs': 'export const replay = true;\n',
      'tests/portal-replay-direct.test.ts': "import '../scripts/assisted-application/portal-replay.mjs';\n",
      ...Object.fromEntries(sourceTreeLintFiles.map((file) => [file, 'export const guard = true;\n'])),
    });
    const result = select(root, ['scripts/assisted-application/portal-replay.mjs']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    for (const file of sourceTreeLintFiles) expect(result.stdout).not.toContain(file);
  });

  it('keeps a source-tree lint tied to the construct it guards', () => {
    const root = fixture({
      'scripts/ci/gh-query.mjs': "export const query = 'gh api --paginate --slurp --jq \\\".items[]\\\"';\n",
      'tests/gh-query.test.ts': "import '../scripts/ci/gh-query.mjs';\n",
      ...Object.fromEntries(sourceTreeLintFiles.map((file) => [file, 'export const guard = true;\n'])),
    });
    const result = select(root, ['scripts/ci/gh-query.mjs']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/gh-query.test.ts');
    expect(result.stdout).toContain('tests/gh-slurp-jq-guard.test.ts');
    for (const file of sourceTreeLintFiles.filter((file) => file !== 'tests/gh-slurp-jq-guard.test.ts')) {
      expect(result.stdout).not.toContain(file);
    }
  });

  it('keeps direct-invocation guards local instead of treating them as every scripts lint', () => {
    const root = fixture({
      'scripts/assisted-application/portal-replay.mjs': "if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();\n",
      'tests/portal-replay-direct.test.ts': "import '../scripts/assisted-application/portal-replay.mjs';\n",
      ...Object.fromEntries(sourceTreeLintFiles.map((file) => [file, 'export const guard = true;\n'])),
    });
    const result = select(root, ['scripts/assisted-application/portal-replay.mjs']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/is-invoked-directly.test.ts');
    expect(result.stdout).toContain('tests/entrypoint-guard-identity.test.ts');
    expect(result.stdout).not.toContain('tests/gh-slurp-jq-guard.test.ts');
    expect(result.stdout).not.toContain('tests/checkout-sparse-profiles.test.ts');
  });

  it('selects pruner subprocess safety tests for a pruner-only change, not unrelated scripts', () => {
    const prunerTests = [
      'tests/pruner-isolation.test.ts',
      'tests/worktree-prune-signals.test.ts',
      'tests/prune-merged-worktrees-e2e.test.ts',
      'tests/prune-merged-worktrees-reclaim-e2e.test.ts',
    ];
    const slowPrunerTests = [
      'tests/prune-merged-worktrees-proofs-e2e.test.ts',
      'tests/prune-merged-worktrees-corpus-e2e.test.ts',
      'tests/prune-merged-worktrees-expiry-e2e.test.ts',
    ];
    const root = fixture({
      'scripts/prune-merged-worktrees.mjs': 'throw new Error("fixture pruner must never execute");\n',
      'scripts/unrelated.mjs': 'export const unrelated = true;\n',
      'tests/unrelated.test.ts': "import '../scripts/unrelated.mjs';\n",
      ...Object.fromEntries(prunerTests.map((file) => [file, 'export const contract = true;\n'])),
    });
    const pruner = select(root, ['scripts/prune-merged-worktrees.mjs']);
    expect(pruner.status, pruner.stderr || pruner.stdout).toBe(0);
    for (const file of prunerTests) expect(pruner.stdout).toContain(file);
    for (const file of slowPrunerTests) expect(pruner.stdout).not.toContain(file);
    expect(pruner.stdout).not.toContain('tests/unrelated.test.ts');

    const unrelated = select(root, ['scripts/unrelated.mjs']);
    expect(unrelated.status, unrelated.stderr || unrelated.stdout).toBe(0);
    for (const file of prunerTests) expect(unrelated.stdout).not.toContain(file);
  });

  it('selects the direct impacted test without broadening to unrelated files', () => {
    const root = fixture({
      'services/changed.mjs': 'export const value = 1;\n',
      'services/importer.mjs': "import { value } from './changed.mjs'; export const doubled = value * 2;\n",
      'tests/changed.test.ts': "import { value } from '../services/changed.mjs'; export const observed = value;\n",
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });
    const result = select(root, ['services/changed.mjs']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/changed.test.ts');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    expect(result.output).toContain('required=false');
    expect(result.output).not.toContain('selection_failed=true');
  });

  it('selects tests that read generated assisted-application extension assets by path', () => {
    const generated = 'scripts/assisted-application/extension/runner-fields.js';
    const root = fixture({
      [generated]: 'window.CompilaRunnerFields = function read() {};',
      'tests/extension-file-reader.test.ts': [
        "import { readFileSync } from 'node:fs';",
        "readFileSync(new URL('../scripts/assisted-application/extension/runner-fields.js', import.meta.url), 'utf8');",
      ].join('\n'),
      'tests/extension-directory-reader.test.ts': [
        "import { readFileSync } from 'node:fs';",
        "const file = 'runner-fields.js';",
        "readFileSync(new URL('../scripts/assisted-application/extension/' + file, import.meta.url), 'utf8');",
      ].join('\n'),
      'tests/unrelated.test.ts': 'export const unrelated = true;',
    });
    const result = select(root, [generated]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/extension-file-reader.test.ts');
    expect(result.stdout).toContain('tests/extension-directory-reader.test.ts');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    expect(result.output).toContain('required=false');
    expect(result.output).not.toContain('selection_failed=true');
  });

  it('uses changed export symbols to keep direct consumers precise', () => {
    const source = 'services/changed.mjs';
    const root = fixture({
      [source]: [
        'export const impacted = 1;',
        'export const untouched = 1;',
        '',
      ].join('\n'),
      'tests/impacted.test.ts': "import { impacted } from '../services/changed.mjs'; export const observed = impacted;\n",
      'tests/untouched.test.ts': "import { untouched } from '../services/changed.mjs'; export const observed = untouched;\n",
    });
    fs.writeFileSync(path.join(root, source), [
      'export const impacted = 2;',
      'export const untouched = 1;',
      '',
    ].join('\n'));

    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/impacted.test.ts');
    expect(result.stdout).not.toContain('tests/untouched.test.ts');
  });

  it('propagates a private helper change only through its owning export', () => {
    const source = 'services/changed.mjs';
    const root = fixture({
      [source]: [
        'const changedHelper = () => 1;',
        'const untouchedHelper = () => 1;',
        'export function impacted() { return changedHelper(); }',
        'export function untouched() { return untouchedHelper(); }',
        '',
      ].join('\n'),
      'tests/impacted.test.ts': "import { impacted } from '../services/changed.mjs'; export const observed = impacted;\n",
      'tests/untouched.test.ts': "import { untouched } from '../services/changed.mjs'; export const observed = untouched;\n",
    });
    fs.writeFileSync(path.join(root, source), [
      'const changedHelper = () => 2;',
      'const untouchedHelper = () => 1;',
      'export function impacted() { return changedHelper(); }',
      'export function untouched() { return untouchedHelper(); }',
      '',
    ].join('\n'));

    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/impacted.test.ts');
    expect(result.stdout).not.toContain('tests/untouched.test.ts');
  });

  it('includes an anonymous default export when its private helper changes', () => {
    const source = 'services/changed.mjs';
    const root = fixture({
      [source]: [
        'const changedHelper = () => 1;',
        'export default () => changedHelper();',
        'export const untouched = true;',
        '',
      ].join('\n'),
      'tests/default.test.ts': "import changed from '../services/changed.mjs'; export const observed = changed;\n",
      'tests/untouched.test.ts': "import { untouched } from '../services/changed.mjs'; export const observed = untouched;\n",
    });
    fs.writeFileSync(path.join(root, source), [
      'const changedHelper = () => 2;',
      'export default () => changedHelper();',
      'export const untouched = true;',
      '',
    ].join('\n'));

    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/default.test.ts');
    expect(result.stdout).not.toContain('tests/untouched.test.ts');
  });

  it('propagates a changed import through an anonymous default export', () => {
    const source = 'services/changed.mjs';
    const root = fixture({
      [source]: 'export const value = 1;\n',
      'services/intermediate.mjs': [
        "import { value } from './changed.mjs';",
        'export default () => value;',
        'export const untouched = true;',
        '',
      ].join('\n'),
      'tests/default.test.ts': "import changed from '../services/intermediate.mjs'; export const observed = changed;\n",
      'tests/untouched.test.ts': "import { untouched } from '../services/intermediate.mjs'; export const observed = untouched;\n",
    });
    fs.writeFileSync(path.join(root, source), 'export const value = 2;\n');

    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/default.test.ts');
    expect(result.stdout).not.toContain('tests/untouched.test.ts');
  });

  it('asks git for the changed sources once, not once per changed file', () => {
    // One `git diff` per file re-reads the whole index every time: on a pull
    // request touching ~2,700 files the selection step ran out of its 10 minutes.
    const sources = ['services/first.mjs', 'services/second.mjs', 'services/terzo caffè.mjs'];
    const module = (value: number) => `export const impacted = ${value};\nexport const untouched = 1;\n`;
    const files: Record<string, string> = {};
    sources.forEach((source, index) => {
      files[source] = module(1);
      const specifier = `../${source}`;
      files[`tests/impacted-${index}.test.ts`] = `import { impacted } from '${specifier}'; export const observed = impacted;\n`;
      files[`tests/untouched-${index}.test.ts`] = `import { untouched } from '${specifier}'; export const observed = untouched;\n`;
    });
    const root = fixture(files);
    for (const source of sources) fs.writeFileSync(path.join(root, source), module(2));

    const bin = path.join(root, 'git-shim');
    const calls = path.join(root, 'git-calls.log');
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'git'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nexec '${realGit}' "$@"\n`,
      { mode: 0o755 },
    );

    const result = select(root, sources, 'complete', { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    sources.forEach((_, index) => {
      expect(result.stdout).toContain(`tests/impacted-${index}.test.ts`);
      expect(result.stdout).not.toContain(`tests/untouched-${index}.test.ts`);
    });
    const symbolDiffs = fs.readFileSync(calls, 'utf8').split('\n').filter((line) => line.includes('--unified=0'));
    expect(symbolDiffs).toHaveLength(1);
  });

  it('keeps the later hunks of a file whose line holds a separator git does not split on', () => {
    // U+2028 is legal inside a string literal and ends a line for a JS `^` with
    // the `m` flag, but not for git: the batched patch must not be cut there.
    const source = 'services/changed.mjs';
    const module = (note: string, value: number) => [
      `export const note = '${note}';`,
      'export const spacer = 0;',
      '',
      'export function later() {',
      '  const first = 0;',
      `  return first + ${value};`,
      '}',
      '',
      'export const untouched = 1;',
      '',
    ].join('\n');
    const root = fixture({
      [source]: module('a', 1),
      'tests/later.test.ts': "import { later } from '../services/changed.mjs'; export const observed = later;\n",
      'tests/untouched.test.ts': "import { untouched } from '../services/changed.mjs'; export const observed = untouched;\n",
    });
    fs.writeFileSync(path.join(root, source), module('x\u2028diff --git y.mjs', 2));

    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/later.test.ts');
    expect(result.stdout).not.toContain('tests/untouched.test.ts');
  });

  it('propagates through a long private helper chain in linear time', () => {
    // Declared in reverse dependency order: the old round-based fixed point
    // impacted one helper per round and recompiled `\bname\b` for every
    // (declaration, impacted name) pair, cubic in the helper count. On a
    // large real importer that kept the CI selection step running for hours.
    const helpers = 1500;
    const wide = [
      "import { seed } from './changed.mjs';",
      ...Array.from({ length: helpers }, (_, index) => (index === helpers - 1
        ? `const helper${index} = () => seed;`
        : `const helper${index} = () => helper${index + 1}();`)),
      'export const exposed = () => helper0();',
      'export const unrelated = () => 0;',
      '',
    ].join('\n');
    const source = 'services/changed.mjs';
    const root = fixture({
      [source]: 'export const seed = 1;\n',
      'services/wide.mjs': wide,
      'tests/exposed.test.ts': "import { exposed } from '../services/wide.mjs'; export const observed = exposed;\n",
      'tests/unrelated.test.ts': "import { unrelated } from '../services/wide.mjs'; export const observed = unrelated;\n",
    });
    fs.writeFileSync(path.join(root, source), 'export const seed = 2;\n');

    const started = Date.now();
    const result = select(root, [source]);
    expect(result.signal, 'selection did not terminate').toBeNull();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/exposed.test.ts');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    expect(Date.now() - started).toBeLessThan(60_000);
  });

  it('scopes shared locale and concierge service roots to their owning tests', () => {
    const locale = 'services/locales/en-core.ts';
    const concierge = 'services/applicationConciergeService.ts';
    const root = fixture({
      [locale]: 'export const translations = {} as const;\n',
      [concierge]: 'export const fetchApplicationConciergeServices = () => [];\n',
      'services/i18n.ts': "import './locales/en-core'; export const translate = () => '';\n",
      'components/pages/UserProfile.tsx': "import { fetchApplicationConciergeServices } from '../../services/applicationConciergeService'; export const profile = fetchApplicationConciergeServices;\n",
      'components/community/JobBoard.tsx': "import { profile } from '../pages/UserProfile'; export const board = profile;\n",
      'services/router.ts': "import { board } from '../components/community/JobBoard'; export const route = board;\n",
      'components/community/AdBlockGate.tsx': "import '../../services/i18n'; import '../../services/router'; export const gate = true;\n",
      'tests/i18n.test.ts': "import '../services/i18n'; export const localeContract = true;\n",
      'tests/i18n-completeness.test.ts': "import { readFileSync } from 'node:fs'; export const localeKeys = readFileSync('../services/locales/en-core.ts', 'utf8');\n",
      'tests/application-concierge-contract.test.ts': "export const conciergeCopy = true;\n",
      'tests/assisted-application-decided-answers-review.test.ts': "export const assistedReviewCopy = true;\n",
      'tests/application-intent-consent-ui.test.ts': "export const intentConsentCopy = true;\n",
      'tests/company-alert.test.ts': "export const companyAlertCopy = true;\n",
      'tests/employer-insights-surface.test.ts': "export const employerCopy = true;\n",
      'tests/jobgate-experiment.test.ts': "export const jobGateCopy = true;\n",
      'tests/newsletter-title-neutrality.test.ts': "export const newsletterCopy = true;\n",
      'tests/signup-prompt-funnel.test.ts': "export const signupCopy = true;\n",
      'tests/telegram-channel-cta.test.tsx': "export const telegramCopy = true;\n",
      'tests/application-concierge-service.test.ts': "import '../services/applicationConciergeService'; import '../services/i18n'; export const concierge = true;\n",
      'tests/userProfile.test.ts': "import '../components/pages/UserProfile'; export const profile = true;\n",
      'tests/AdBlockGate.test.tsx': "import '../components/community/AdBlockGate'; export const unrelatedUi = true;\n",
    });

    const localeChange = select(root, [locale]);
    expect(localeChange.status, localeChange.stderr || localeChange.stdout).toBe(0);
    expect(localeChange.stdout).toContain('tests/i18n.test.ts');
    expect(localeChange.stdout).toContain('tests/application-concierge-service.test.ts');
    for (const test of [
      'tests/i18n-completeness.test.ts',
      'tests/application-concierge-contract.test.ts',
      'tests/assisted-application-decided-answers-review.test.ts',
      'tests/application-intent-consent-ui.test.ts',
      'tests/company-alert.test.ts',
      'tests/employer-insights-surface.test.ts',
      'tests/jobgate-experiment.test.ts',
      'tests/newsletter-title-neutrality.test.ts',
      'tests/signup-prompt-funnel.test.ts',
      'tests/telegram-channel-cta.test.tsx',
    ]) expect(localeChange.stdout).toContain(test);
    expect(localeChange.stdout).not.toContain('tests/AdBlockGate.test.tsx');

    const conciergeChange = select(root, [concierge]);
    expect(conciergeChange.status, conciergeChange.stderr || conciergeChange.stdout).toBe(0);
    expect(conciergeChange.stdout).toContain('tests/application-concierge-service.test.ts');
    expect(conciergeChange.stdout).toContain('tests/userProfile.test.ts');
    expect(conciergeChange.stdout).not.toContain('tests/AdBlockGate.test.tsx');
  });

  it('scopes shared job landing roots before they reach the app shell', () => {
    const landingSources = [
      'build-plugins/jobEditorialLanding.ts',
      'build-plugins/jobIntentLanding.ts',
    ];
    const owningTests = [
      'tests/job-editorial-landing.test.ts',
      'tests/router/job-intent-routing.test.ts',
    ];
    const root = fixture({
      'build-plugins/jobEditorialLanding.ts': 'export const landing = true;\n',
      'build-plugins/jobIntentLanding.ts': 'export const intent = true;\n',
      'services/router.ts': "import '../build-plugins/jobEditorialLanding'; import '../build-plugins/jobIntentLanding'; export const route = true;\n",
      'components/community/JobBoard.tsx': "import '../../build-plugins/jobEditorialLanding'; export const board = true;\n",
      'components/App.tsx': "import './community/JobBoard'; import '../services/router'; export const app = true;\n",
      'tests/job-editorial-landing.test.ts': "import '../build-plugins/jobEditorialLanding'; import '../build-plugins/jobIntentLanding'; export const landingContract = true;\n",
      'tests/router/job-intent-routing.test.ts': "import '../../services/router'; export const routeContract = true;\n",
      'tests/AdBlockGate.test.tsx': "import '../components/App'; export const unrelatedUi = true;\n",
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });

    for (const source of landingSources) {
      const result = select(root, [source]);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      for (const test of owningTests) expect(result.stdout).toContain(test);
      expect(result.stdout).not.toContain('tests/AdBlockGate.test.tsx');
      expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    }
  });

  it('selects the trusted mid-plugin equivalence suite when the shared flag facade changes', () => {
    const source = 'build-plugins/shared/midPluginFlags.ts';
    const trusted = 'tests/mid-plugins-equivalence.test.ts';
    const root = fixture({
      [source]: 'export const MID_PLUGINS_FAST = true;\n',
      [trusted]: 'export const trusted = true;\n',
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });
    const result = select(root, [source]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(trusted);
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
  });

  it('selects SEO source readers when any build plugin changes', () => {
    const sourceReaders = [
      'tests/seo/cathedral-expired-tracking-canton.test.ts',
      'tests/seo/historical-archive-heading.test.ts',
      'tests/seo/historical-pages-full-content-policy.test.ts',
      'tests/seo/jobs-seo-self-heal-tracking-retention.test.ts',
      'tests/seo/one-static-main-landmark.test.ts',
      'tests/seo/static-job-page-spa-alignment.test.ts',
    ];
    const files = {
      'build-plugins/jobsSeoPagesPlugin.ts': 'export const jobsPlugin = true;\n',
      'build-plugins/faqHubPlugin.ts': 'export const faqPlugin = true;\n',
      ...Object.fromEntries(sourceReaders.map((test) => [test, 'export const sourceReader = true;\n'])),
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    };

    for (const changedPlugin of ['build-plugins/jobsSeoPagesPlugin.ts', 'build-plugins/faqHubPlugin.ts']) {
      const root = fixture(files);
      const result = select(root, [changedPlugin]);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      for (const sourceReader of sourceReaders) expect(result.stdout).toContain(sourceReader);
      expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    }
  });

  it('selects the source-backed AIL, JobBoard and Google News tests', () => {
    const contracts = [
      {
        source: 'scripts/update-ail-jobs.mjs',
        test: 'tests/ail-crawler.test.ts',
      },
      {
        source: 'services/jobBoardSearchPipeline.ts',
        test: 'tests/jobboard-interruptible-search-pipeline.test.ts',
      },
      {
        source: 'scripts/lib/discovery/googleNewsUrlResolver.mjs',
        test: 'tests/google-news-url-resolver.test.ts',
      },
    ];

    for (const { source, test } of contracts) {
      const root = fixture({}, [source, test]);
      const result = select(root, [source]);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toContain(test);
    }
  });

  it('selects the AIL test from the CI full-checkout profile', () => {
    const root = fixture({
      // These are the same checkout sentinels required by the real selector.
      'data/blog-articles-data.ts': 'export const articles = [];\n',
      'data/swiss-articles-data.ts': 'export const articles = [];\n',
      'public/.nojekyll': '',
    }, [
      'scripts/update-ail-jobs.mjs',
      'tests/ail-crawler.test.ts',
    ]);
    const result = select(
      root,
      ['scripts/update-ail-jobs.mjs'],
      'complete',
      { GITHUB_ACTIONS: 'true', VITEST_RELATED_DRY_RUN: '' },
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/ail-crawler.test.ts');
    expect(result.output).toContain('required=false');
    expect(result.output).not.toContain('selection_failed=true');
  });

  it('does not turn a documented asset path into a directory-wide dependency', () => {
    const root = fixture({
      '.github/workflows/full-suite-dispatch.yml': 'name: full-suite\n',
      'scripts/ci/asset-message.mjs': "export const message = 'See .github/workflows/ for the process.';\n",
      'tests/asset-message.test.ts': "import { message } from '../scripts/ci/asset-message.mjs'; export const observed = message;\n",
      'tests/full-suite-dispatch-workflow.test.ts': "import { readFileSync } from 'node:fs'; export const workflow = readFileSync('.github/workflows/full-suite-dispatch.yml', 'utf8');\n",
    });
    const result = select(root, ['.github/workflows/full-suite-dispatch.yml']);
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/full-suite-dispatch-workflow.test.ts');
    expect(result.stdout).not.toContain('tests/asset-message.test.ts');
    expect(result.output).toContain('required=false');
  });

  it('runs the main-push auth observer for every workflow YAML change', () => {
    const root = fixture({
      '.github/workflows/capture-ats-application-forms.yml': 'name: capture ATS forms\n',
      'tests/main-push-auth-wiring.test.ts': 'export const authWiringObserver = true;\n',
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });
    const result = select(root, ['.github/workflows/capture-ats-application-forms.yml']);

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('tests/main-push-auth-wiring.test.ts');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
  });

  it('scopes workflow directory readers to the workflow family they inspect', () => {
    const directoryReader = [
      "import { readdirSync } from 'node:fs';",
      "import path from 'node:path';",
      "const workflows = path.join('.github', 'workflows');",
      'readdirSync(workflows);',
      'export const contract = true;',
    ].join('\n');
    const root = fixture({
      '.github/workflows/tests.yml': 'name: tests\n',
      '.github/workflows/crawler-group-01.yml': 'name: crawler group\n',
      '.github/workflows/reconcile-expired-route-duplicates.yml': 'run: node scripts/audit-expired-at-parsable.mjs\n',
      '.github/workflows/unrelated.yml': 'name: unrelated\n',
      'tests/nord-anglia-crawler.test.ts': directoryReader,
      'tests/expired-at-parsable.test.ts': directoryReader,
      'tests/generic-workflow-directory-reader.test.ts': directoryReader,
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });

    const testsWorkflow = select(root, ['.github/workflows/tests.yml']);
    expect(testsWorkflow.stdout).not.toContain('tests/nord-anglia-crawler.test.ts');
    expect(testsWorkflow.stdout).not.toContain('tests/expired-at-parsable.test.ts');
    expect(testsWorkflow.stdout).not.toContain('tests/generic-workflow-directory-reader.test.ts');

    const crawlerWorkflow = select(root, ['.github/workflows/crawler-group-01.yml']);
    expect(crawlerWorkflow.stdout).toContain('tests/nord-anglia-crawler.test.ts');
    expect(crawlerWorkflow.stdout).not.toContain('tests/expired-at-parsable.test.ts');

    const expiredWorkflow = select(root, ['.github/workflows/reconcile-expired-route-duplicates.yml']);
    expect(expiredWorkflow.stdout).toContain('tests/expired-at-parsable.test.ts');
    expect(expiredWorkflow.stdout).not.toContain('tests/nord-anglia-crawler.test.ts');
  });

  it('fails fast when a source change has no statically related runnable test', () => {
    const root = fixture({
      'services/orphan.mjs': 'export const orphan = true;\n',
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });
    const result = select(root, ['services/orphan.mjs']);
    const diagnostic = `${result.stderr}${result.stdout}`;
    expect(result.status, result.stdout).toBe(0);
    expect(diagnostic).toContain('BLOCKED: related-test selection is not provable');
    expect(diagnostic).toContain('services/orphan.mjs');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    expect(result.output).toContain('selection_failed=true');
    expect(result.output).toContain('required=false');
  });

  it('fails fast on an incomplete changed-path list instead of starting the suite', () => {
    const root = fixture({
      'services/changed.mjs': 'export const value = 1;\n',
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    });
    const result = select(root, ['services/changed.mjs'], 'partial');
    expect(result.status, result.stdout).toBe(0);
    expect(result.stderr).toContain('changed-paths status is partial');
    expect(result.stdout).not.toContain('tests/unrelated.test.ts');
    expect(result.output).toContain('selection_failed=true');
    expect(result.output).toContain('required=false');
  });

  it('runs a costly generated-artifact test on the diffs that can break it', () => {
    // A fixed exclusion list kept this file, and the 145 cases in it, out of
    // every automated run from 2026-10-06 to 2026-10-08. Seventeen hours in, a
    // change to the translation workflow turned one of them red on main. The
    // real file is linked here so the edge under test is the one it declares.
    const generated = 'tests/generate-crawler-group-workflows.test.ts';
    const root = fixture({
      '.github/workflows/translate-pending-logic.yml': 'name: translate-pending\n',
      '.github/workflows/unrelated.yml': 'name: unrelated\n',
      'tests/unrelated.test.ts': 'export const unrelated = true;\n',
    }, [generated]);
    const prGate = { VITEST_SKIP_LIVE_DATA: 'true' };

    const input = select(root, ['.github/workflows/translate-pending-logic.yml'], 'complete', prGate);
    expect(input.status, input.stderr || input.stdout).toBe(0);
    expect(input.stdout).toContain(generated);
    expect(input.stdout).not.toContain('tests/unrelated.test.ts');

    const itself = select(root, [generated], 'complete', prGate);
    expect(itself.status, itself.stderr || itself.stdout).toBe(0);
    expect(itself.stdout).toContain(generated);

    const elsewhere = select(root, ['.github/workflows/unrelated.yml'], 'complete', prGate);
    expect(elsewhere.stdout).not.toContain(generated);
  });

  it('runs the two readers of the static SEO image literals when seo-pages.ts changes', () => {
    // Both tests judge `services/seo/seo-pages.ts` from disk and import none of
    // it. Pull request 12329 changed 36 image literals there: the rights-fields
    // test was not selected, and main stayed red for every later pull request
    // that inherited it.
    const rights = 'tests/static-pages-image-credit.test.ts';
    const creators = 'tests/seo/imageObjectLd.test.ts';
    const root = fixture({
      'services/seo/seo-pages.ts': 'export const pages = {};\n',
      'services/seo/other.ts': 'export const other = 1;\n',
      [rights]: 'export const rights = true;\n',
      [creators]: 'export const creators = true;\n',
      'tests/other.test.ts': "import { other } from '../services/seo/other'; export const observed = other;\n",
    });
    const literals = select(root, ['services/seo/seo-pages.ts']);
    expect(literals.status, literals.stderr || literals.stdout).toBe(0);
    expect(literals.stdout).toContain(rights);
    expect(literals.stdout).toContain(creators);

    const elsewhere = select(root, ['services/seo/other.ts']);
    expect(elsewhere.status, elsewhere.stderr || elsewhere.stdout).toBe(0);
    expect(elsewhere.stdout).toContain('tests/other.test.ts');
    expect(elsewhere.stdout).not.toContain(rights);
    expect(elsewhere.stdout).not.toContain(creators);
  });

  it('runs the live-data guard whenever a test file changes', () => {
    // The guard reads every test file and imports none of them: on the pull
    // request that adds a test reading live data, nothing else selects it.
    const guard = 'tests/live-data-test-guard.test.ts';
    const root = fixture({
      [guard]: 'export const guard = true;\n',
      'tests/check-cron-count-literals.test.ts': 'export const lint = true;\n',
      'tests/new-reader.test.ts': 'export const reader = true;\n',
      'services/changed.mjs': 'export const value = 1;\n',
      'tests/changed.test.ts': "import { value } from '../services/changed.mjs'; export const observed = value;\n",
    });
    const added = select(root, ['tests/new-reader.test.ts']);
    expect(added.status, added.stderr || added.stdout).toBe(0);
    expect(added.stdout).toContain(guard);

    const sourceOnly = select(root, ['services/changed.mjs']);
    expect(sourceOnly.status, sourceOnly.stderr || sourceOnly.stdout).toBe(0);
    expect(sourceOnly.stdout).toContain('tests/changed.test.ts');
    expect(sourceOnly.stdout).not.toContain(guard);
  });

  it('runs the image-registry readers on the data pull request that rewrites a registry', () => {
    // These exact reads are indexed as assets; there is no image-specific
    // test-to-data mapping in sourceTreeLintTests.
    const policy = 'tests/published-image-policy.test.ts';
    const images = 'tests/generated-site-images.test.ts';
    const root = fixture({
      'data/event-image-library.json': '{}\n',
      'data/generated-image-registry.json': '{}\n',
      [policy]: "import { readFileSync } from 'node:fs'; export const policy = readFileSync('data/event-image-library.json', 'utf8');\n",
      [images]: "import { readFileSync } from 'node:fs'; export const images = readFileSync('data/generated-image-registry.json', 'utf8');\n",
    });
    const library = select(root, ['data/event-image-library.json']);
    expect(library.status, library.stderr || library.stdout).toBe(0);
    expect(library.stdout).toContain(policy);
    expect(library.stdout).not.toContain(images);

    const shared = select(root, ['data/generated-image-registry.json']);
    expect(shared.status, shared.stderr || shared.stdout).toBe(0);
    expect(shared.stdout).toContain(images);
    expect(shared.stdout).not.toContain(policy);
  });

  it('does not fan the crawler registry cache key into every parser test', () => {
    const registry = 'data/crawler-companies-auto.json';
    const parserTest = 'tests/crawler-parser.test.ts';
    const registryTest = 'tests/crawler-company-identity.test.ts';
    const root = fixture({
      [registry]: '[]\n',
      'scripts/assemble-jobs-dataset.mjs': `export const ASSEMBLE_AUX_DATA_INPUTS = ['${registry}'];\nexport const writeJobsCrawlerSlice = () => true;\n`,
      'scripts/lib/crawler-template.mjs': "import { writeJobsCrawlerSlice } from '../assemble-jobs-dataset.mjs'; export const writeSlice = writeJobsCrawlerSlice;\n",
      'scripts/lib/crawler-parser.mjs': "import { writeSlice } from './crawler-template.mjs'; export const parse = writeSlice;\n",
      [parserTest]: "import { parse } from '../scripts/lib/crawler-parser.mjs'; export const observed = parse;\n",
      [registryTest]: "import { readFileSync } from 'node:fs'; export const companies = readFileSync('data/crawler-companies-auto.json', 'utf8');\n",
    });

    const dataChange = select(root, [registry]);
    expect(dataChange.status, dataChange.stderr || dataChange.stdout).toBe(0);
    expect(dataChange.stdout).toContain(registryTest);
    expect(dataChange.stdout).not.toContain(parserTest);
    expect(dataChange.output).toContain('required=false');

    // A restored v14 graph predates the crawler data-reader scope. Simulate
    // its stale cache-only edge; the version bump must rebuild before select.
    const graphPath = path.join(root, 'graph.json');
    const staleGraph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
    staleGraph.version = 14;
    staleGraph.files['scripts/assemble-jobs-dataset.mjs'].deps.push(registry);
    fs.writeFileSync(graphPath, JSON.stringify(staleGraph));
    const staleCacheChange = select(root, [registry]);
    expect(staleCacheChange.status, staleCacheChange.stderr || staleCacheChange.stdout).toBe(0);
    expect(staleCacheChange.stdout).toMatch(/Related graph: reused 0 entries, rebuilt [1-9]\d*\./);
    expect(staleCacheChange.stdout).toContain(registryTest);
    expect(staleCacheChange.stdout).not.toContain(parserTest);
    expect(staleCacheChange.output).toContain('required=false');

    const assemblyCodeChange = select(root, ['scripts/assemble-jobs-dataset.mjs']);
    expect(assemblyCodeChange.status, assemblyCodeChange.stderr || assemblyCodeChange.stdout).toBe(0);
    expect(assemblyCodeChange.stdout).toContain(parserTest);
  });

  it('bounds shared job and crawler asset roots to direct or scoped readers', () => {
    const expiredSlice = 'data/jobs/expired/by-crawler/galenica.json';
    const crawlerManifest = 'data/crawler-manifest.json';
    const crawlerAssignments = 'data/crawler-group-assignments.json';
    const crawlerCompanies = 'data/crawler-companies-auto.json';
    const companyLogoManifest = 'data/company-logos-manifest.json';
    const crawlerWorkflow = '.github/workflows/crawler-group-14.yml';
    const crawlerBarrier = 'tests/generate-crawler-group-workflows.test.ts';
    const cleanupFixtureTest = 'tests/cleanup-jobs-archive-dedup-losers.test.ts';
    const unrelated = 'tests/unrelated-job-projection.test.ts';
    const directExpired = 'tests/direct-expired-slice-reader.test.ts';
    const directCrawler = 'tests/direct-crawler-asset-reader.test.ts';
    const directCompanyLogos = 'tests/direct-company-logo-manifest-reader.test.ts';
    const root = fixture({
      [expiredSlice]: '{"jobs":[] }\n',
      [crawlerManifest]: '{"manifest":[]}\n',
      [crawlerAssignments]: '{"groups":[]}\n',
      [crawlerCompanies]: '[]\n',
      [companyLogoManifest]: '{"logos":[]}\n',
      [crawlerWorkflow]: 'name: crawler group 14\n',
      'scripts/shared-jobs-reader.mjs': "import { readFileSync } from 'node:fs'; export const expired = readFileSync('data/jobs/expired/by-crawler/galenica.json', 'utf8'); export const manifest = readFileSync('data/crawler-manifest.json', 'utf8'); export const assignments = readFileSync('data/crawler-group-assignments.json', 'utf8'); export const companies = readFileSync('data/crawler-companies-auto.json', 'utf8'); export const logos = readFileSync('data/company-logos-manifest.json', 'utf8'); export const workflow = readFileSync('.github/workflows/crawler-group-14.yml', 'utf8');\n",
      [crawlerBarrier]: `import '../scripts/shared-jobs-reader.mjs'; import { readFileSync } from 'node:fs'; export const assignments = readFileSync('${crawlerAssignments}', 'utf8');\n`,
      [cleanupFixtureTest]: "import '../scripts/shared-jobs-reader.mjs'; export const fixture = true;\n",
      [unrelated]: "import '../scripts/shared-jobs-reader.mjs'; export const projection = true;\n",
      [directExpired]: `import { readFileSync } from 'node:fs'; export const expired = readFileSync('${expiredSlice}', 'utf8');\n`,
      [directCrawler]: `import { readFileSync } from 'node:fs'; export const manifest = readFileSync('${crawlerManifest}', 'utf8'); export const assignments = readFileSync('${crawlerAssignments}', 'utf8'); export const companies = readFileSync('${crawlerCompanies}', 'utf8'); export const workflow = readFileSync('${crawlerWorkflow}', 'utf8');\n`,
      [directCompanyLogos]: `import { readFileSync } from 'node:fs'; export const logos = readFileSync('${companyLogoManifest}', 'utf8');\n`,
    });

    for (const changedAsset of [expiredSlice, crawlerManifest, crawlerAssignments, crawlerCompanies, crawlerWorkflow, companyLogoManifest]) {
      const result = select(root, [changedAsset]);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout, changedAsset).not.toContain(cleanupFixtureTest);
      expect(result.stdout, changedAsset).not.toContain(unrelated);
      if (changedAsset === expiredSlice) {
        expect(result.stdout).toContain(directExpired);
        expect(result.stdout).not.toContain(crawlerBarrier);
      } else if (changedAsset === companyLogoManifest) {
        expect(result.stdout).toContain(directCompanyLogos);
        expect(result.stdout).not.toContain(crawlerBarrier);
      } else {
        expect(result.stdout).toContain(directCrawler);
        expect(result.stdout).toContain(crawlerBarrier);
      }
      expect(result.output).not.toContain('selection_failed=true');
    }
  }, 30_000);

  it('indexes full quoted data paths precisely and ignores comment-only mentions', () => {
    const reader = 'tests/translation-data-reader.test.ts';
    const segmentedReader = 'tests/translation-data-segmented-reader.test.ts';
    const relativeReader = 'tests/translation-data-relative-reader.test.ts';
    const relativeSegmentedReader = 'tests/translation-data-relative-segmented-reader.test.ts';
    const commentOnly = 'tests/translation-data-comment.test.ts';
    const unrelated = 'tests/unrelated-data-reader.test.ts';
    const root = fixture({
      'data/translation-stats-history.json': '{}\n',
      'data/weather-snapshot.json': '{}\n',
      [reader]: "import { readFileSync } from 'node:fs'; export const history = readFileSync('data/translation-stats-history.json', 'utf8');\n",
      [segmentedReader]: "import { readFileSync } from 'node:fs'; import path from 'node:path'; const ROOT = '/repo'; export const weather = readFileSync(path.join(ROOT, 'data', 'weather-snapshot.json'), 'utf8');\n",
      [relativeReader]: "import { readFileSync } from 'node:fs'; export const weather = readFileSync(new URL('../data/weather-snapshot.json', import.meta.url), 'utf8');\n",
      [relativeSegmentedReader]: "import { readFileSync } from 'node:fs'; import path from 'node:path'; export const weather = readFileSync(path.join(__dirname, '..', 'data', 'weather-snapshot.json'), 'utf8');\n",
      [commentOnly]: "// 📣 readFileSync('data/translation-stats-history.json')\nexport const comment = true;\n",
      [unrelated]: "import { readFileSync } from 'node:fs'; export const weather = readFileSync('data/weather-snapshot.json', 'utf8');\n",
    });

    const history = select(root, ['data/translation-stats-history.json']);
    expect(history.status, history.stderr || history.stdout).toBe(0);
    expect(history.stdout).toContain(reader);
    expect(history.stdout).not.toContain(commentOnly);
    expect(history.stdout).not.toContain(unrelated);

    const weather = select(root, ['data/weather-snapshot.json']);
    expect(weather.status, weather.stderr || weather.stdout).toBe(0);
    expect(weather.stdout).toContain(unrelated);
    expect(weather.stdout).toContain(segmentedReader);
    expect(weather.stdout).toContain(relativeReader);
    expect(weather.stdout).toContain(relativeSegmentedReader);
    expect(weather.stdout).not.toContain(reader);
  });

  it('runs the publisher-code closure test when a file it only reaches by name changes', () => {
    // The freshness test walks the replay's scripts from disk and imports two
    // of them; the edge publisher and the upload helper it reaches by name.
    const freshness = 'tests/scripts/article-chunk-publish-freshness.test.ts';
    const root = fixture({
      'scripts/publish-edge-files.mjs': 'export const edge = true;\n',
      'scripts/lib/upload-cdn-file.sh': '#!/usr/bin/env bash\n',
      'scripts/unrelated.mjs': 'export const unrelated = true;\n',
      'tests/unrelated.test.ts': "import '../scripts/unrelated.mjs';\n",
      [freshness]: 'export const freshness = true;\n',
    });
    for (const changed of ['scripts/publish-edge-files.mjs', 'scripts/lib/upload-cdn-file.sh']) {
      const result = select(root, [changed]);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout, changed).toContain(freshness);
    }

    const unrelated = select(root, ['scripts/unrelated.mjs']);
    expect(unrelated.status, unrelated.stderr || unrelated.stdout).toBe(0);
    expect(unrelated.stdout).not.toContain(freshness);
  });

  it('reuses an ancestor graph across data snapshots and reindexes intervening source edits', () => {
    const reader = 'tests/live-snapshot-reader.test.ts';
    const root = fixture({
      'data/live-snapshot.json': '{"count":1}\n',
      'services/first.mjs': 'export const value = 1;\n',
      'services/second.mjs': 'export const value = 2;\n',
      'services/reader.mjs': "import { readFileSync } from 'node:fs'; import { value } from './first.mjs'; export const snapshot = readFileSync('data/live-snapshot.json', 'utf8') + value;\n",
      [reader]: "import { snapshot } from '../services/reader.mjs'; export const observed = snapshot;\n",
    });

    const initial = select(root, ['services/reader.mjs']);
    expect(initial.status, initial.stderr || initial.stdout).toBe(0);
    const initialGraph = JSON.parse(fs.readFileSync(path.join(root, 'graph.json'), 'utf8'));

    fs.writeFileSync(path.join(root, 'data/live-snapshot.json'), '{"count":2}\n');
    git(root, 'add', '--', 'data/live-snapshot.json');
    git(root, 'commit', '-qm', 'refresh data snapshot');
    const snapshot = select(root, ['data/live-snapshot.json']);
    expect(snapshot.status, snapshot.stderr || snapshot.stdout).toBe(0);
    expect(snapshot.stdout).toMatch(/Related graph: reused \d+ entries, rebuilt 0\./);
    expect(snapshot.stdout).toContain(reader);
    const snapshotGraph = JSON.parse(fs.readFileSync(path.join(root, 'graph.json'), 'utf8'));
    expect(snapshotGraph.revision).not.toBe(initialGraph.revision);

    fs.writeFileSync(
      path.join(root, 'services/reader.mjs'),
      "import { readFileSync } from 'node:fs'; import { value } from './second.mjs'; export const snapshot = readFileSync('data/live-snapshot.json', 'utf8') + value;\n",
    );
    git(root, 'add', '--', 'services/reader.mjs');
    git(root, 'commit', '-qm', 'change a source import');
    const source = select(root, ['services/reader.mjs']);
    expect(source.status, source.stderr || source.stdout).toBe(0);
    expect(source.stdout).toContain(reader);
    expect(source.stdout).toMatch(/Related graph: reused [1-9]\d* entries, rebuilt [1-9]\d*\./);
    const sourceGraph = JSON.parse(fs.readFileSync(path.join(root, 'graph.json'), 'utf8'));
    expect(sourceGraph.files['services/reader.mjs'].deps).toContain('services/second.mjs');
    expect(sourceGraph.files['services/reader.mjs'].deps).not.toContain('services/first.mjs');
  });

  it('rebuilds when source paths are added or deleted since the cached revision', () => {
    const root = fixture({
      'services/existing.mjs': 'export const value = 1;\n',
      'tests/existing.test.ts': "import { value } from '../services/existing.mjs'; export const observed = value;\n",
    });
    const initial = select(root, ['services/existing.mjs']);
    expect(initial.status, initial.stderr || initial.stdout).toBe(0);

    fs.writeFileSync(path.join(root, 'services/added.mjs'), 'export const added = true;\n');
    git(root, 'add', '--', 'services/added.mjs');
    git(root, 'commit', '-qm', 'add a source module');
    const added = select(root, ['services/added.mjs']);
    expect(added.status, added.stderr || added.stdout).toBe(0);
    expect(added.stdout).toMatch(/Related graph: reused 0 entries, rebuilt [1-9]\d*\./);

    fs.rmSync(path.join(root, 'services/added.mjs'));
    git(root, 'add', '-u', '--', 'services/added.mjs');
    git(root, 'commit', '-qm', 'remove a source module');
    const deleted = select(root, ['services/added.mjs']);
    expect(deleted.status, deleted.stderr || deleted.stdout).toBe(0);
    expect(deleted.stdout).toMatch(/Related graph: reused 0 entries, rebuilt [1-9]\d*\./);
  });

  it('rebuilds rather than reuses a graph from a divergent cached revision', () => {
    const root = fixture({
      'data/live-snapshot.json': '{"count":1}\n',
      'tests/live-snapshot-reader.test.ts': "import { readFileSync } from 'node:fs'; export const snapshot = readFileSync('data/live-snapshot.json', 'utf8');\n",
    });
    const base = git(root, 'rev-parse', 'HEAD');

    fs.writeFileSync(path.join(root, 'data/live-snapshot.json'), '{"count":2}\n');
    git(root, 'add', '--', 'data/live-snapshot.json');
    git(root, 'commit', '-qm', 'first snapshot update');
    const cached = select(root, ['data/live-snapshot.json']);
    expect(cached.status, cached.stderr || cached.stdout).toBe(0);

    git(root, 'checkout', '-q', '-b', 'divergent', base);
    fs.writeFileSync(path.join(root, 'data/live-snapshot.json'), '{"count":3}\n');
    git(root, 'add', '--', 'data/live-snapshot.json');
    git(root, 'commit', '-qm', 'divergent snapshot update');
    const divergent = select(root, ['data/live-snapshot.json']);
    expect(divergent.status, divergent.stderr || divergent.stdout).toBe(0);
    expect(divergent.stdout).toMatch(/Related graph: reused 0 entries, rebuilt [1-9]\d*\./);
  });

  it('does not reuse a cached graph entry for a tracked source missing from a sparse checkout', () => {
    const source = 'services/missing-from-sparse.mjs';
    const reader = 'tests/missing-from-sparse-reader.test.ts';
    const root = fixture({
      'data/blog-articles-data.ts': 'export const articles = [] as const;\n',
      'data/swiss-articles-data.ts': 'export const articles = [] as const;\n',
      'public/.nojekyll': '',
      [source]: 'export const value = true;\n',
      [reader]: `import { value } from '../${source}'; export const observed = value;\n`,
    });

    const initial = select(root, ['data/blog-articles-data.ts']);
    expect(initial.status, initial.stderr || initial.stdout).toBe(0);
    fs.rmSync(path.join(root, source));

    const sparse = select(root, ['data/blog-articles-data.ts']);
    expect(sparse.status, sparse.stderr || sparse.stdout).toBe(0);
    expect(sparse.stdout).toContain('tracked file(s) unreadable');
    expect(sparse.stdout).toContain(source);
  });
});
