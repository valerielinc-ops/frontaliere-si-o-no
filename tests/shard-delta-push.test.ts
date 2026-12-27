import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { MANIFEST_VERSION } from '../build-plugins/shared/incrementalManifest.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — runtime-neutral Worker helper has no separate declarations.
import { ticinoTreeBucket } from '../infra/cloudflare-worker/ticino-tree-bucket.js';

const ROOT = process.cwd();
const PUSH_LOCALE = join(ROOT, 'scripts/lib/push-locale-shard.sh');
const PUSH_SECTION = join(ROOT, 'scripts/lib/push-section-shard.sh');
const KINDS = [
  'active-job',
  'expired-soft-landing',
  'legacy-slug-bridge',
  'previous-slugs-full-content',
  'cross-locale-reconciliation',
  'related-search-cluster',
  'related-search-sitemap',
  'cf-hot-404-bridge',
];

type Scenario = {
  root: string;
  remote: string;
  dist: string;
  manifestDir: string;
};

function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function createScenario(name: string): Scenario {
  const root = mkdtempSync(join(tmpdir(), `shard-delta-${name}-`));
  const remote = join(root, 'remote.git');
  mkdirSync(remote, { recursive: true });
  git(['init', '--bare', '-q', '-b', 'main', remote]);
  return {
    root,
    remote,
    dist: join(root, 'dist'),
    manifestDir: join(root, 'manifest'),
  };
}

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function pagePath(page: string, prefix = 'en'): string {
  return page ? `${prefix}/${page}/` : `${prefix}/`;
}

// Production manifests carry the build-time jobs emitter fingerprint whenever
// they exist (jobsSeoPagesPlugin sets it under INCREMENTAL_MANIFEST or
// JOBS_SEO_REUSE). Without it the delta re-evaluates every page by design.
const RENDER_V1 = { 'active-job': 'active-job-render-v1' };

function writeManifest(
  scenario: Scenario,
  pages: string[],
  version: string,
  prefix = 'en',
  includeRoot = false,
  omitCountKinds: string[] = [],
  { locale = 'en', emitterFingerprint = RENDER_V1, stablePages = [] }: {
    locale?: string;
    emitterFingerprint?: Record<string, string> | null;
    stablePages?: string[];
  } = {},
): void {
  mkdirSync(scenario.manifestDir, { recursive: true });
  const manifestPages = includeRoot ? ['', ...pages] : pages;
  const counts = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  counts['active-job'] = manifestPages.length;
  for (const kind of omitCountKinds) delete counts[kind];
  const lines = [
    JSON.stringify({ type: 'header', manifestVersion: MANIFEST_VERSION, format: 'jsonl', locale }),
    JSON.stringify({
      type: 'kind',
      kind: 'active-job',
      templateVersion: 'active-job@1',
      sourceVersion: 'input@1',
      state: 'live',
    }),
    ...manifestPages.map((page) => JSON.stringify({
      path: pagePath(page, prefix),
      hash: hash(`${stablePages.includes(page) ? 'stable' : version}:${page}`),
    })),
    JSON.stringify({
      type: 'footer',
      counts: { total: manifestPages.length, byKind: counts },
      ...(emitterFingerprint ? { jobsSeoEmitterFingerprint: emitterFingerprint } : {}),
    }),
  ];
  writeFileSync(join(scenario.manifestDir, `${locale}.jsonl`), `${lines.join('\n')}\n`);
}

function writePayload(scenario: Scenario, files: Record<string, string>): void {
  rmSync(scenario.dist, { recursive: true, force: true });
  mkdirSync(join(scenario.dist, 'en'), { recursive: true });
  writeFileSync(join(scenario.dist, 'en', 'index.html'), '<html>locale-root</html>');
  for (const [page, content] of Object.entries(files)) {
    const pageDir = join(scenario.dist, 'en', page);
    mkdirSync(pageDir, { recursive: true });
    const target = join(pageDir, 'index.html');
    writeFileSync(target, content);
  }
}

function writePayloadFile(scenario: Scenario, relativePath: string, content: string): void {
  const target = join(scenario.dist, 'en', relativePath);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content);
}

function writeManyPayload(scenario: Scenario, count: number, changedIndex = -1): void {
  rmSync(scenario.dist, { recursive: true, force: true });
  const assets = join(scenario.dist, 'en', 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(scenario.dist, 'en', 'index.html'), '<html>locale-root</html>');
  for (let index = 0; index < count; index += 1) {
    const version = index === changedIndex ? 'v2' : 'v1';
    writeFileSync(join(assets, `asset-${index}.txt`), `asset-${index}-${version}\n`);
  }
}

function writeSectionPayload(scenario: Scenario, files: Record<string, string>, sectionSlug = 'find-jobs-ticino'): void {
  const sectionRoot = join(scenario.dist, 'en', sectionSlug);
  rmSync(scenario.dist, { recursive: true, force: true });
  mkdirSync(sectionRoot, { recursive: true });
  writeFileSync(join(sectionRoot, 'index.html'), '<html>section-root</html>');
  for (const [page, content] of Object.entries(files)) {
    const pageDir = join(sectionRoot, page);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, 'index.html'), content);
  }
}

function writeSectionItPayload(scenario: Scenario, sectionSlug: string, files: Record<string, string>): void {
  const sectionRoot = join(scenario.dist, sectionSlug);
  rmSync(scenario.dist, { recursive: true, force: true });
  mkdirSync(sectionRoot, { recursive: true });
  writeFileSync(join(sectionRoot, 'index.html'), `<html>${sectionSlug}-root</html>`);
  for (const [page, content] of Object.entries(files)) {
    const pageDir = join(sectionRoot, page);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, 'index.html'), content);
  }
}

function objectStats(repo: string): { objectBytes: number; raw: string } {
  const raw = git(['-C', repo, 'count-objects', '-v']);
  const fields = Object.fromEntries(
    raw.split('\n').map((line) => {
      const [key, ...value] = line.split(':');
      return [key, value.join(':').trim()];
    }),
  );
  const looseKiB = Number(fields.size || 0);
  const packKiB = Number(fields['size-pack'] || 0);
  return { objectBytes: (looseKiB + packKiB) * 1024, raw };
}

function treeSha(remote: string): string {
  return git(['-C', remote, 'rev-parse', 'main^{tree}']);
}

function treeFiles(remote: string): string[] {
  const output = git(['-c', 'core.quotePath=false', '-C', remote, 'ls-tree', '-r', '--name-only', 'main']);
  return output ? output.split('\n') : [];
}

function ticinoPhysicalPath(publicPath: string): string {
  const prefix = publicPath.startsWith('en/find-jobs-ticino/')
    ? 'en/find-jobs-ticino'
    : 'cerca-lavoro-ticino';
  const rest = publicPath.slice(`${prefix}/`.length);
  const separator = rest.indexOf('/');
  const entry = separator === -1 ? rest : rest.slice(0, separator);
  const suffix = separator === -1 ? '' : rest.slice(separator);
  return `${prefix}/_tree/${ticinoTreeBucket(entry)}/${entry}${suffix}`;
}

function makeRemoteMarkerUnreadable(scenario: Scenario, marker = '.shard-deploys'): string {
  const head = git(['-C', scenario.remote, 'rev-parse', 'main']);
  const entries = git(['-C', scenario.remote, 'ls-tree', head])
    .split('\n')
    .filter(Boolean)
    .map((entry) => {
      if (!entry.endsWith(`\t${marker}`)) return entry;
      return entry.replace(/\b[0-9a-f]{40}\t/, `${'0'.repeat(40)}\t`);
    })
    .join('\n');
  expect(entries).toContain(`\t${marker}`);
  const tree = execFileSync('git', ['-C', scenario.remote, 'mktree', '--missing'], {
    input: `${entries}\n`,
    encoding: 'utf8',
  }).trim();
  const corruptHead = execFileSync(
    'git',
    ['-C', scenario.remote, 'commit-tree', tree, '-p', head, '-m', `corrupt ${marker}`],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'shard-delta test',
        GIT_AUTHOR_EMAIL: 'shard-delta-test@example.invalid',
        GIT_COMMITTER_NAME: 'shard-delta test',
        GIT_COMMITTER_EMAIL: 'shard-delta-test@example.invalid',
      },
    },
  ).trim();
  git(['-C', scenario.remote, 'update-ref', 'refs/heads/main', corruptHead]);
  return corruptHead;
}

function blobSha(remote: string, path: string): string {
  const line = git(['-C', remote, 'ls-tree', '-r', 'main', '--', path]);
  return line.split(/\s+/)[2] || '';
}

function runBloblessMeasurement(remote: string): number {
  const clone = mkdtempSync(join(tmpdir(), 'shard-delta-measure-'));
  try {
    const result = spawnSync(
      'git',
      ['clone', '-q', '--depth', '1', '--filter=blob:none', '--no-checkout', remote, clone],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    if (result.status !== 0) return 0;
    return objectStats(clone).objectBytes;
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

function configureUrlRewrite(scenario: Scenario, sshRepo: string): string {
  const httpsRepo = sshRepo.replace(/^git@github\.com:/, 'https://github.com/');
  const config = join(scenario.root, 'gitconfig');
  writeFileSync(
    config,
    `[url "${scenario.remote}"]\n`
      + `\tinsteadOf = ${sshRepo}\n`
      + `\tinsteadOf = ${httpsRepo}\n`,
  );
  return config;
}

function runPush(
  scenario: Scenario,
  mode: 'delta' | 'full' | undefined,
  extraEnv: Record<string, string> = {},
  target: {
    script: string;
    args: (scenario: Scenario) => string[];
    deployKey: string;
    label: string;
  } = {
    script: PUSH_LOCALE,
    args: (current) => ['en', current.dist],
    deployKey: 'SHARD_EN_DEPLOY_KEY',
    label: 'locale',
  },
): { status: number; output: string; elapsedMs: number } {
  const runnerTemp = mkdtempSync(join(scenario.root, 'runner-'));
  const binDir = join(runnerTemp, 'bin');
  mkdirSync(binDir);
  const curlStub = join(binDir, 'curl');
  const realCurl = execFileSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).trim();
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  if (extraEnv.SHARD_TEST_LAYOUT_PROBE_ERROR === '1') {
    const gitStub = join(binDir, 'git');
    writeFileSync(gitStub, [
      '#!/bin/sh',
      'if [ "$#" -ge 5 ] && [ "$1" = "-C" ] && [ "$3" = "cat-file" ] && [ "$4" = "-t" ]; then',
      '  case "$5" in',
      '    HEAD:*_tree) echo "simulated remote layout read failure" >&2; exit 128 ;;',
      '  esac',
      'fi',
      `exec ${JSON.stringify(realGit)} "$@"`,
      '',
    ].join('\n'));
    chmodSync(gitStub, 0o755);
  }
  const layoutRegistryStub = join(runnerTemp, 'section-tree-layout-registry.stub.mjs');
  writeFileSync(
    layoutRegistryStub,
    'process.stdout.write((process.env.SECTION_TREE_TEST_REGISTRY_SECTIONS || "[\\"ticino\\",\\"zurigo\\",\\"berna\\"]") + "\\n");\n',
  );
  const layoutStageStub = join(runnerTemp, 'section-tree-layout-stage.stub.mjs');
  writeFileSync(layoutStageStub, [
    "import { execFileSync } from 'node:child_process';",
    "import { resolve } from 'node:path';",
    "const args = process.argv.slice(2);",
    "const get = (name) => args[args.indexOf(name) + 1];",
    "const section = get('--section');",
    "const stage = get('--stage');",
    "const sub = get('--sub');",
    "const mode = get('--mode');",
    "const sections = JSON.parse(process.env.SECTION_TREE_TEST_REGISTRY_SECTIONS || '[\"ticino\",\"zurigo\",\"berna\"]');",
    "let moved = 0;",
    "const decision = sections.includes(section) ? 'already' : 'keep';",
    "if (decision === 'already' && mode === 'filesystem') execFileSync(process.execPath, [resolve(process.env.SHARD_TEST_TOOL_ROOT, 'scripts/lib/ticino-tree-fanout.mjs'), 'fanout', resolve(stage, sub)]);",
    "if (decision === 'already' && mode === 'index') moved = JSON.parse(execFileSync(process.execPath, [resolve(process.env.SHARD_TEST_TOOL_ROOT, 'scripts/lib/ticino-tree-fanout.mjs'), 'index-layout', stage, section, sub, 'hash-v1'], { encoding: 'utf8' })).moved;",
    "process.stdout.write(JSON.stringify({ decision, moved, sections }) + '\\n');",
    '',
  ].join('\n'));
  writeFileSync(
    curlStub,
    [
      '#!/bin/sh',
      // Keep the fail-closed layout probes local; this fixture must not depend on the live Worker.
      'case "$*" in',
      '  *__frontaliere_section_tree_layout=hash-v1*section=ticino*)',
      '    printf "HTTP/2 204\\nx-frontaliere-section-tree-layout: %s\\nx-frontaliere-section: ticino\\n" "${TICINO_TEST_TREE_LAYOUT:-hash-v1}"',
      '    ;;',
      '  *__frontaliere_section_tree_layout=hash-v1*section=zurigo*)',
      '    printf "HTTP/2 204\\nx-frontaliere-section-tree-layout: %s\\nx-frontaliere-section: zurigo\\n" "${ZURIGO_TEST_TREE_LAYOUT:-hash-v1}"',
      '    ;;',
      '  *__frontaliere_section_tree_layout=hash-v1*section=berna*)',
      '    printf "HTTP/2 204\\nx-frontaliere-section-tree-layout: %s\\nx-frontaliere-section: berna\\n" "${BERNA_TEST_TREE_LAYOUT:-hash-v1}"',
      '    ;;',
      '  *__frontaliere_section_tree_layout=hash-v1*section=lucerna*)',
      '    printf "HTTP/2 204\\nx-frontaliere-section-tree-layout: %s\\nx-frontaliere-section: lucerna\\n" "${LUCERNA_TEST_TREE_LAYOUT:-hash-v1}"',
      '    ;;',
      '  *)',
      `    exec ${JSON.stringify(realCurl)} "$@"`,
      '    ;;',
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(curlStub, 0o755);
  const before = objectStats(scenario.remote);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    [target.deployKey]: 'test-deploy-key',
    SHARD_REPO_OVERRIDE: scenario.remote,
    SHARD_INCREMENTAL_MANIFEST_DIR: scenario.manifestDir,
    RUNNER_TEMP: runnerTemp,
    SHARD_PUSH_RETRY_DELAY: '0',
    SHARD_HISTORY_CAP: '50',
    SHARD_SHRINK_GUARD_PCT: '50',
    GITHUB_PAT: '',
    SHARD_PUSH_PAT: '',
    GIT_TERMINAL_PROMPT: '0',
    SECTION_TREE_LAYOUT_REGISTRY_TOOL: layoutRegistryStub,
    SECTION_TREE_LAYOUT_STAGE_TOOL: layoutStageStub,
    SHARD_TEST_TOOL_ROOT: ROOT,
    ...extraEnv,
  };
  if (mode === undefined) delete env.SHARD_PUSH_MODE;
  else env.SHARD_PUSH_MODE = mode;

  const started = performance.now();
  const result = spawnSync('bash', [target.script, ...target.args(scenario)], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const elapsedMs = performance.now() - started;
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const after = objectStats(scenario.remote);
  const clonedBytes = runBloblessMeasurement(scenario.remote);
  console.log(
    `[shard-delta-measure] target=${target.label} mode=${mode || 'default-full'} status=${result.status ?? 'signal'} `
    + `wall_ms=${elapsedMs.toFixed(1)} clone_object_bytes=${clonedBytes} `
    + `remote_object_bytes_before=${before.objectBytes} after=${after.objectBytes} `
    + `push_object_delta_bytes=${after.objectBytes - before.objectBytes}`,
  );
  rmSync(runnerTemp, { recursive: true, force: true });
  return { status: result.status ?? 1, output, elapsedMs };
}

function assertContent(remote: string, path: string, expected: string): void {
  const verify = mkdtempSync(join(tmpdir(), 'shard-delta-verify-'));
  try {
    git(['clone', '-q', remote, verify]);
    expect(readFileSync(join(verify, path), 'utf8')).toBe(expected);
  } finally {
    rmSync(verify, { recursive: true, force: true });
  }
}

function injectRemoteFile(scenario: Scenario, path: string, content: string): void {
  const checkout = join(scenario.root, 'remote-extra');
  git(['clone', '-q', scenario.remote, checkout]);
  git(['config', 'user.email', 'shard-delta-test@example.invalid'], checkout);
  git(['config', 'user.name', 'shard-delta test'], checkout);
  const target = join(checkout, path);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content);
  git(['add', '--', path], checkout);
  git(['commit', '-qm', 'fixture: retain unrelated root file'], checkout);
  git(['push', '-q', 'origin', 'main'], checkout);
}

describe('delta push degli shard', () => {
  it.each(['', 'origin.example.invalid'])('syncs a pre-existing CNAME in the full overlay (host %s)', (host) => {
    const stage = mkdtempSync(join(tmpdir(), 'shard-full-cname-'));
    try {
      const cname = join(stage, 'CNAME');
      const script = readFileSync(PUSH_SECTION, 'utf8');
      const start = script.indexOf('      if [ -n "$ORIGIN_HOST" ]; then', script.indexOf('      : > "$stage/.nojekyll"'));
      const end = script.indexOf('      if [ -f "$stage_src/dist/404.html" ]', start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      writeFileSync(cname, 'retired.example.invalid');
      const program = ['stage="$1"', 'ORIGIN_HOST="$2"', script.slice(start, end)].join('\n');
      execFileSync('bash', ['-euc', program, 'full-cname-fixture', stage, host]);

      if (host) expect(readFileSync(cname, 'utf8')).toBe(host);
      else expect(existsSync(cname)).toBe(false);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });

  it('gestisce add/change/reuse/delete e il primo push con fallback full', () => {
    const scenario = createScenario('lifecycle');
    try {
      writePayload(scenario, {
        'pages/a': '<html>A</html>',
        'pages/b': '<html>B v1</html>',
        'pages/c': '<html>C</html>',
      });
      writeManifest(scenario, ['pages/a', 'pages/b', 'pages/c'], 'v1');
      const first = runPush(scenario, 'delta');
      expect(first.status).toBe(0);
      expect(first.output).toContain('manifest delta: mode=snapshot');
      expect(first.output).toMatch(/delta fallback: fallback reason=(first push \/ remote empty|remote empty)/);
      expect(treeFiles(scenario.remote)).toContain('.deploy-manifest/v1/en.jsonl');
      const oldA = blobSha(scenario.remote, 'en/pages/a/index.html');
      const oldB = blobSha(scenario.remote, 'en/pages/b/index.html');

      writePayload(scenario, {
        'pages/a': '<html>A</html>',
        'pages/b': '<html>B v2</html>',
        'pages/d': '<html>D</html>',
      });
      writeManifest(scenario, ['pages/a', 'pages/b', 'pages/d'], 'v2');
      const second = runPush(scenario, 'delta');
      expect(second.status).toBe(0);
      expect(second.output).toContain('manifest delta: mode=delta');
      expect(second.output).toContain('delta indexed tree');
      expect(treeFiles(scenario.remote)).not.toContain('en/pages/c/index.html');
      expect(treeFiles(scenario.remote)).toContain('en/pages/d/index.html');
      expect(blobSha(scenario.remote, 'en/pages/a/index.html')).toBe(oldA);
      expect(blobSha(scenario.remote, 'en/pages/b/index.html')).not.toBe(oldB);
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
      assertContent(scenario.remote, 'en/pages/b/index.html', '<html>B v2</html>');
      assertContent(scenario.remote, 'en/pages/d/index.html', '<html>D</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('fa fallback se manca il count di un kind obbligatorio', () => {
    const scenario = createScenario('required-kind-count-missing');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1', 'en', false, ['active-job']);
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta fallback: fallback reason=current manifest invalid or payload missing');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('mantiene il fallback full quando la sorgente dist è passata come path relativo', () => {
    const scenario = createScenario('relative-dist-fallback');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      const result = runPush(scenario, 'delta', {}, {
        script: PUSH_LOCALE,
        args: (current) => ['en', relative(ROOT, current.dist)],
        deployKey: 'SHARD_EN_DEPLOY_KEY',
        label: 'locale-relative-dist',
      });
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta fallback: fallback reason=current manifest invalid or payload missing');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('rimuove nel delta un file payload non coperto dal manifest', () => {
    const scenario = createScenario('unmanifested-delete');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writePayloadFile(scenario, 'assets/obsolete.txt', 'obsolete\n');
      writeManifest(scenario, ['pages/a'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      expect(treeFiles(scenario.remote)).toContain('en/assets/obsolete.txt');

      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).toMatch(/removed=1/);
      expect(treeFiles(scenario.remote)).not.toContain('en/assets/obsolete.txt');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('rimuove nel delta un child stale di una entry manifest ancora live', () => {
    const scenario = createScenario('live-manifest-child-delete');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writePayloadFile(scenario, 'pages/a/obsolete.txt', 'obsolete child\n');
      writeManifest(scenario, ['pages/a'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      expect(treeFiles(scenario.remote)).toContain('en/pages/a/obsolete.txt');

      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).toMatch(/removed=1/);
      expect(treeFiles(scenario.remote)).not.toContain('en/pages/a/obsolete.txt');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('fa fallback se il sidecar marca unchanged un file assente dall’indice HEAD', () => {
    const scenario = createScenario('unchanged-missing-from-head');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);

      // Simulate a torn/filtered shard commit: keep the published sidecar,
      // but remove the payload blob from HEAD. The next manifest says the
      // entry is unchanged, so delta must refuse to reuse a missing file and
      // rebuild via the full overlay.
      const corrupt = join(scenario.root, 'corrupt-head');
      git(['clone', '-q', scenario.remote, corrupt]);
      git(['config', 'user.email', 'test@example.com'], corrupt);
      git(['config', 'user.name', 'Test User'], corrupt);
      rmSync(join(corrupt, 'en/pages/a/index.html'));
      git(['add', '-A'], corrupt);
      git(['commit', '-qm', 'simulate missing unchanged payload'], corrupt);
      git(['push', '-q', 'origin', 'main'], corrupt);

      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/delta fallback: fallback reason=unchanged payload missing from indexed HEAD/);
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('tratta come no-op un tombstone assente dall’indice anche con payload correlato', () => {
    const scenario = createScenario('tombstone-absent-from-head');
    try {
      writePayload(scenario, { 'pages/gone': '<html>old</html>' });
      writeManifest(scenario, ['pages/gone'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);

      // Leave the sidecar tombstone source in HEAD, but remove the old target
      // from the indexed tree before the next build. The current payload is
      // deliberately unmanifested and route-related: the tombstone pass must
      // still be a no-op because there is nothing in HEAD to delete.
      const corrupt = join(scenario.root, 'corrupt-head');
      git(['clone', '-q', scenario.remote, corrupt]);
      git(['config', 'user.email', 'test@example.com'], corrupt);
      git(['config', 'user.name', 'Test User'], corrupt);
      rmSync(join(corrupt, 'en/pages/gone/index.html'));
      git(['add', '-A'], corrupt);
      git(['commit', '-qm', 'remove tombstone target from head'], corrupt);
      git(['push', '-q', 'origin', 'main'], corrupt);

      writePayload(scenario, { 'pages/gone': '<html>replacement</html>' });
      writeManifest(scenario, [], 'v2');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('manifest tombstone no-op for en/pages/gone');
      expect(result.output).toContain('reason=absent from indexed HEAD');
      expect(result.output).not.toContain('delta fallback: manifest tombstone cross-check failed');
      assertContent(scenario.remote, 'en/pages/gone/index.html', '<html>replacement</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('sovrascrive e conta un payload non manifestato senza fallback dello shard', () => {
    const scenario = createScenario('unmanifested-overlay');
    try {
      writePayload(scenario, { 'pages/gone': '<html>old</html>' });
      writeManifest(scenario, ['pages/gone'], 'v1', 'en', true);
      expect(runPush(scenario, 'delta').status).toBe(0);

      // The old manifest entry disappears, but the direct emitter still
      // produces the same route in the current payload. It must be overlaid
      // from source, not treated as an ambiguous tombstone.
      writePayload(scenario, { 'pages/gone': '<html>replacement</html>' });
      writeManifest(scenario, [], 'v2', 'en', true);
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).toContain('unmanifested-overlay=1');
      expect(result.output).not.toContain('delta fallback:');
      assertContent(scenario.remote, 'en/pages/gone/index.html', '<html>replacement</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('esclude dal manifest del locale i subtree già assegnati agli shard-sezione', () => {
    const scenario = createScenario('locale-section-strip');
    try {
      const sectionPage = 'find-jobs-aargau/job-slug';
      writePayload(scenario, {
        'pages/kept': '<html>kept</html>',
        [sectionPage]: '<html>section</html>',
      });
      writeManifest(scenario, ['pages/kept', sectionPage], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      expect(treeFiles(scenario.remote)).toContain(`en/${sectionPage}/index.html`);

      // Mirrors deploy.yml: the section push has succeeded, then
      // strip-section-subtree.sh removes the section from the locale dist, but
      // the build manifest remains the complete pre-strip manifest.
      writePayload(scenario, { 'pages/kept': '<html>kept</html>' });
      writeManifest(scenario, ['pages/kept', sectionPage], 'v2');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).not.toContain('payload mancante');
      expect(treeFiles(scenario.remote)).not.toContain(`en/${sectionPage}/index.html`);
      assertContent(scenario.remote, 'en/pages/kept/index.html', '<html>kept</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('fa fallback full su manifest corrente invalido e conserva l’output finale', () => {
    const scenario = createScenario('invalid-manifest');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>', 'pages/b': '<html>B</html>' });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      writeFileSync(join(scenario.manifestDir, 'en.jsonl'), '{invalid jsonl\n');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/delta fallback: .*manifest.*invalid|current manifest/);
      expect(treeFiles(scenario.remote)).not.toContain('.deploy-manifest/v1/en.jsonl');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('fa fallback full su clone failure senza mascherare il fallimento del push', () => {
    const scenario = createScenario('clone-failure');
    const unreachable = join(scenario.root, 'missing-remote.git');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v1');
      const result = runPush(scenario, 'delta', { SHARD_REPO_OVERRIDE: unreachable });
      expect(result.status).toBe(1);
      expect(result.output).toContain('delta clone failure');
      expect(result.output).toMatch(/delta fallback: .*clone failure.*full overlay/);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('fa fallback full quando il history cap è raggiunto', () => {
    const scenario = createScenario('history-cap');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>', 'pages/b': '<html>B</html>' });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      writePayload(scenario, { 'pages/a': '<html>A v2</html>', 'pages/b': '<html>B</html>' });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v2');
      const result = runPush(scenario, 'delta', { SHARD_HISTORY_CAP: '1' });
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/history cap 1 reached/);
      expect(result.output).toMatch(/delta fallback: .*history cap.*full overlay/);
      expect(git(['-C', scenario.remote, 'rev-list', '--count', 'main'])).toBe('1');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it.each(['full', 'delta'])('il fast overlay arriva al cap e il primo push %s successivo libera lo shard', (fullMode) => {
    const scenario = createScenario(`fast-overlay-history-cap-${fullMode}`);
    const marker = join(scenario.root, 'jobs-fast-history-cap-required');
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['ticino', 'en', current.dist],
      deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
      label: 'section',
    };
    const env = { SHARD_HISTORY_CAP: '2', JOBS_FAST_HISTORY_CAP_MARKER: marker };
    // The overlay receipt wants a hex source SHA; outside CI GITHUB_SHA is unset.
    const fastEnv = { ...env, SHARD_FAST_OVERLAY_ONLY: '1', GITHUB_SHA: 'abcdef0123456789' };
    const publish = (version: string, mode: string, extra: Record<string, string>) => {
      writeSectionPayload(scenario, { 'pages/a': `<html>A ${version}</html>` });
      writeManifest(scenario, ['pages/a'], version, 'en/find-jobs-ticino');
      return runPush(scenario, mode, extra, sectionTarget);
    };
    const head = () => git(['-C', scenario.remote, 'rev-parse', 'main']);
    const counter = () => git(['-C', scenario.remote, 'show', 'main:.shard-deploys']);
    const commits = () => git(['-C', scenario.remote, 'rev-list', '--count', 'main']);
    try {
      expect(publish('v1', 'full', env).status).toBe(0);
      expect(counter()).toBe('1');

      const lastSlot = publish('v2', 'fast-overlay', fastEnv);
      expect(lastSlot.status, lastSlot.output).toBe(0);
      expect(counter()).toBe('2');
      expect(commits()).toBe('2');
      expect(existsSync(marker)).toBe(false);

      const before = head();
      const atCap = publish('v3', 'fast-overlay', fastEnv);
      expect(atCap.status).toBe(1);
      expect(atCap.output).toContain('fast overlay reached history cap');
      expect(existsSync(marker)).toBe(true);
      expect(head()).toBe(before);

      const full = publish('v3', fullMode, env);
      expect(full.status, full.output).toBe(0);
      expect(counter()).toBe('1');
      expect(commits()).toBe('1');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('rifiuta uno shrink non riconosciuto e lascia il remote invariato', () => {
    const scenario = createScenario('shrink-guard');
    try {
      writePayload(scenario, {
        'pages/a': '<html>A</html>',
        'pages/b': '<html>B</html>',
        'pages/c': '<html>C</html>',
        'pages/d': '<html>D</html>',
      });
      writeManifest(scenario, ['pages/a', 'pages/b', 'pages/c', 'pages/d'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      const before = git(['-C', scenario.remote, 'rev-parse', 'main']);
      writePayload(scenario, { 'pages/a': '<html>A</html>' });
      writeManifest(scenario, ['pages/a'], 'v2');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(1);
      expect(result.output).toMatch(/delta fallback: fallback reason=shrink guard/);
      expect(result.output).toContain('refusing push');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).toBe(before);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('usa il self-heal full quando il push delta fallisce', () => {
    const scenario = createScenario('self-heal');
    try {
      writePayload(scenario, { 'pages/a': '<html>A</html>', 'pages/b': '<html>B</html>' });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);
      const before = git(['-C', scenario.remote, 'rev-parse', 'main']);
      const hook = join(scenario.remote, 'hooks', 'pre-receive');
      writeFileSync(hook, [
        '#!/bin/sh',
        'while read old new ref; do',
        '  if git cat-file -p "$new" | grep -q "^parent "; then',
        '    echo "forced delta rejection" >&2',
        '    exit 1',
        '  fi',
        'done',
        'exit 0',
        '',
      ].join('\n'), { mode: 0o755 });
      writePayload(scenario, { 'pages/a': '<html>A v2</html>', 'pages/b': '<html>B</html>' });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v2');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta self-heal required');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).not.toBe(before);
      expect(git(['-C', scenario.remote, 'rev-list', '--count', 'main'])).toBe('1');
      assertContent(scenario.remote, 'en/pages/a/index.html', '<html>A v2</html>');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('il fast overlay con push fallito resta un errore e non appiattisce il remoto', () => {
    // The scenario name ends up in the output through the remote path: keep it
    // free of the words the assertions below look for.
    const scenario = createScenario('fast-overlay-push-rejected');
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['ticino', 'en', current.dist],
      deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
      label: 'section',
    };
    const fastEnv = { SHARD_FAST_OVERLAY_ONLY: '1', GITHUB_SHA: 'abcdef0123456789' };
    const publish = (version: string, mode: string, extra: Record<string, string>) => {
      writeSectionPayload(scenario, { 'pages/a': `<html>A ${version}</html>` });
      writeManifest(scenario, ['pages/a'], version, 'en/find-jobs-ticino');
      return runPush(scenario, mode, extra, sectionTarget);
    };
    try {
      expect(publish('v1', 'full', {}).status).toBe(0);
      const seeded = publish('v2', 'fast-overlay', fastEnv);
      expect(seeded.status, seeded.output).toBe(0);
      const before = git(['-C', scenario.remote, 'rev-parse', 'main']);
      // Reject every push built on the remote history; an orphan would pass.
      writeFileSync(join(scenario.remote, 'hooks', 'pre-receive'), [
        '#!/bin/sh',
        'while read old new ref; do',
        '  if git cat-file -p "$new" | grep -q "^parent "; then exit 1; fi',
        'done',
        'exit 0',
        '',
      ].join('\n'), { mode: 0o755 });

      const result = publish('v3', 'fast-overlay', fastEnv);

      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toContain('shard push failed');
      expect(result.output).not.toContain('self-heal');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).toBe(before);
      expect(git(['-C', scenario.remote, 'show', 'main:.shard-deploys'])).toBe('2');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('la pubblicazione completa non cancella le pagine che il canale veloce ha aggiunto dopo i suoi dati', () => {
    const scenario = createScenario('fast-added-pages');
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['ticino', 'en', current.dist],
      deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
      label: 'section',
    };
    const publish = (version: string, pages: string[], mode: string, extra: Record<string, string> = {}) => {
      writeSectionPayload(scenario, Object.fromEntries(pages.map((page) => [page, `<html>${page} ${version}</html>`])));
      writeManifest(scenario, pages.map((page) => page), version, 'en/find-jobs-ticino');
      const result = runPush(scenario, mode, { GITHUB_SHA: 'abcdef0123456789', ...extra }, sectionTarget);
      expect(result.status, result.output).toBe(0);
      return result;
    };
    const page = (name: string) => ticinoPhysicalPath(`en/find-jobs-ticino/${name}/index.html`);
    const listed = () => (treeFiles(scenario.remote).includes('.shard-fast-added')
      ? git(['-C', scenario.remote, 'show', 'main:.shard-fast-added']).split('\n').map((line) => line.split('\t')[1])
      : []);
    try {
      publish('v1', ['old'], 'delta');
      publish('v1', ['fresh'], 'fast-overlay', { SHARD_FAST_OVERLAY_ONLY: '1' });
      expect(listed()).toEqual(['fresh/index.html']);

      // A build whose data is older than the fast page: it renders neither it
      // nor the page it really dropped.
      // Through the full-rewrite path, the one that deleted the pages on 2026-12-27.
      const next = publish('v2', ['other'], 'delta', { SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0.01' });
      expect(next.output).toContain('manifest delta selected full-rewrite fast path');
      expect(next.output).toContain('delta indexed tree');
      expect(next.output).toContain('kept 1 page(s) the fast lane added');
      expect(treeFiles(scenario.remote)).toContain(page('fresh'));
      expect(treeFiles(scenario.remote)).not.toContain(page('old'));
      assertContent(scenario.remote, page('fresh'), '<html>fresh v1</html>');
      expect(listed()).toEqual(['fresh/index.html']);

      // The next build has it: the page is the build's again.
      publish('v3', ['other', 'fresh'], 'delta');
      assertContent(scenario.remote, page('fresh'), '<html>fresh v3</html>');
      expect(listed()).toEqual([]);
      publish('v4', ['other'], 'delta');
      expect(treeFiles(scenario.remote)).not.toContain(page('fresh'));

      // Past the window the list no longer holds a page.
      publish('v4', ['stale'], 'fast-overlay', { SHARD_FAST_OVERLAY_ONLY: '1' });
      injectRemoteFile(scenario, '.shard-fast-added', '1\tstale/index.html\n');
      publish('v5', ['other'], 'delta');
      expect(treeFiles(scenario.remote)).not.toContain(page('stale'));
      expect(listed()).toEqual([]);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 90_000);

  it('applica add/change/delete sul remoto hash-v1 con lo stesso payload tree del full overlay', () => {
    const deltaScenario = createScenario('section-hash-delta');
    const fullScenario = createScenario('section-hash-full');
    const section = 'en/find-jobs-ticino';
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['ticino', 'en', current.dist],
      deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
      label: 'section',
    };
    const initial = {
      'pages/a': '<html>A stable</html>',
      'pages/b': '<html>B v1</html>',
      'pages/c': '<html>C removed</html>',
      'assets/extra': '<html>extra v1</html>',
      'assets/stale': '<html>stale</html>',
    };
    const updated = {
      'pages/a': '<html>A stable</html>',
      'pages/b': '<html>B v2</html>',
      'pages/d': '<html>D added</html>',
      'assets/extra': '<html>extra v2</html>',
      'assets/new': '<html>new</html>',
    };
    const writeVersion = (scenario: Scenario, files: Record<string, string>, version: string) => {
      writeSectionPayload(scenario, files);
      writeManifest(
        scenario,
        ['pages/a', ...(version === 'v1' ? ['pages/c'] : ['pages/d'])],
        version,
        section,
        false,
        [],
        { stablePages: ['pages/a'] },
      );
    };
    try {
      for (const scenario of [deltaScenario, fullScenario]) {
        writeVersion(scenario, initial, 'v1');
        expect(runPush(scenario, 'delta', {}, sectionTarget).status).toBe(0);
        writeVersion(scenario, updated, 'v2');
      }
      const stableBlob = blobSha(deltaScenario.remote, ticinoPhysicalPath(`${section}/pages/a/index.html`));

      const deltaResult = runPush(deltaScenario, 'delta', {
        SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0',
      }, sectionTarget);
      const fullResult = runPush(fullScenario, 'full', {}, sectionTarget);

      expect(deltaResult.status, deltaResult.output).toBe(0);
      expect(fullResult.status, fullResult.output).toBe(0);
      expect(deltaResult.output).toContain('delta indexed tree');
      expect(deltaResult.output).not.toContain('using a full canonical overlay');
      expect(deltaResult.output).toMatch(/changed=[1-9][0-9]*/u);
      expect(deltaResult.output).toContain('unmanifested-overlay=4');
      expect(deltaResult.output).toContain('removed=2');
      expect(git(['-C', deltaScenario.remote, 'rev-parse', `main:${section}`]))
        .toBe(git(['-C', fullScenario.remote, 'rev-parse', `main:${section}`]));
      expect(treeFiles(deltaScenario.remote)).toContain(ticinoPhysicalPath(`${section}/pages/d/index.html`));
      expect(treeFiles(deltaScenario.remote)).toContain(ticinoPhysicalPath(`${section}/assets/new/index.html`));
      expect(treeFiles(deltaScenario.remote)).not.toContain(ticinoPhysicalPath(`${section}/pages/c/index.html`));
      expect(treeFiles(deltaScenario.remote)).not.toContain(ticinoPhysicalPath(`${section}/assets/stale/index.html`));
      expect(blobSha(deltaScenario.remote, ticinoPhysicalPath(`${section}/pages/a/index.html`))).toBe(stableBlob);
      assertContent(deltaScenario.remote, ticinoPhysicalPath(`${section}/pages/b/index.html`), '<html>B v2</html>');
      assertContent(deltaScenario.remote, ticinoPhysicalPath(`${section}/assets/extra/index.html`), '<html>extra v2</html>');
    } finally {
      rmSync(deltaScenario.root, { recursive: true, force: true });
      rmSync(fullScenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('full-rewrite produce lo stesso tree e manifest del delta ordinario', () => {
    const ordinary = createScenario('section-full-rewrite-ordinary');
    const fast = createScenario('section-full-rewrite-fast');
    // Keep the generic full-rewrite fast-path contract on a canonical section;
    // hash-v1 parity is covered independently above.
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['svizzera', 'it', current.dist],
      deployKey: 'SHARD_SVIZZERA_IT_DEPLOY_KEY',
      label: 'section-full-rewrite',
    };
    const initial = {
      'jobs/a': '<html>A v1</html>',
      'jobs/b': '<html>B v1</html>',
      'jobs/c': '<html>C v1</html>',
      'jobs/d': '<html>D v1</html>',
      'jobs/e': '<html>E v1</html>',
      'assets/extra': '<html>extra v1</html>',
    };
    const updated = {
      'jobs/a': '<html>A v2</html>',
      'jobs/b': '<html>B v2</html>',
      'jobs/c': '<html>C v2</html>',
      'jobs/d': '<html>D v2</html>',
      'jobs/f': '<html>F v2</html>',
      'assets/extra': '<html>extra v2</html>',
    };
    const writeVersion = (scenario: Scenario, files: Record<string, string>, version: string) => {
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', files);
      writeManifest(
        scenario,
        Object.keys(files).filter((file) => file.startsWith('jobs/')),
        version,
        'cerca-lavoro-svizzera',
        false,
        [],
        { locale: 'it' },
      );
    };
    try {
      for (const scenario of [ordinary, fast]) {
        writeVersion(scenario, initial, 'v1');
        expect(runPush(scenario, 'delta', {}, sectionTarget).status).toBe(0);
        injectRemoteFile(scenario, '.operator-note', 'keep outside the section payload\n');
        writeVersion(scenario, updated, 'v2');
      }

      const ordinaryResult = runPush(ordinary, 'delta', {
        SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0',
      }, sectionTarget);
      const fastResult = runPush(fast, 'delta', {
        SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0.9',
      }, sectionTarget);

      expect(ordinaryResult.status, ordinaryResult.output).toBe(0);
      expect(fastResult.status, fastResult.output).toBe(0);
      expect(ordinaryResult.output).toContain('full-rewrite=0');
      expect(fastResult.output).toContain('manifest delta selected full-rewrite fast path');
      expect(fastResult.output).toContain('full-rewrite=1');
      expect(treeSha(fast.remote)).toBe(treeSha(ordinary.remote));
      expect(treeFiles(fast.remote)).toContain('.operator-note');
      expect(treeFiles(fast.remote)).toContain('cerca-lavoro-svizzera/jobs/f/index.html');
      expect(treeFiles(fast.remote)).not.toContain('cerca-lavoro-svizzera/jobs/e/index.html');
      expect(blobSha(fast.remote, '.deploy-manifest/v1/it.jsonl'))
        .toBe(blobSha(ordinary.remote, '.deploy-manifest/v1/it.jsonl'));
      assertContent(fast.remote, 'cerca-lavoro-svizzera/jobs/a/index.html', '<html>A v2</html>');
    } finally {
      rmSync(ordinary.root, { recursive: true, force: true });
      rmSync(fast.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('migra zurigo da canonical con checkpoint L4 seedati vuoti quando il tree base è oltre il limite', () => {
    const scenario = createScenario('section-first-fanout-resumable');
    const section = 'de/jobs-in-zurich';
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['zurigo', 'de', current.dist],
      deployKey: 'SHARD_ZURIGO_DE_DEPLOY_KEY',
      label: 'zurigo-first-fanout',
    };
    const baseline = join(scenario.root, 'baseline');
    const expected = join(scenario.root, 'expected-fanned');
    const count = 120;
    const writeCanonicalSection = (root: string) => {
      const sectionRoot = join(root, section);
      mkdirSync(sectionRoot, { recursive: true });
      writeFileSync(join(sectionRoot, 'index.html'), '<html>Zurich landing</html>');
      for (let index = 0; index < count; index += 1) {
        const slug = `job-${String(index).padStart(4, '0')}`;
        const job = join(sectionRoot, slug);
        mkdirSync(job, { recursive: true });
        writeFileSync(join(job, 'index.html'), `<html>${slug}</html>`);
      }
    };
    const largestTreeSize = (repo: string, treeish: string) => {
      const rootTree = git(['-C', repo, 'rev-parse', `${treeish}^{tree}`]);
      const rows = execFileSync('git', ['-C', repo, 'ls-tree', '-r', '-d', '-z', treeish]);
      const treeIds = [rootTree, ...rows.toString('utf8').split('\0').filter(Boolean).map((row) => row.slice(0, row.indexOf('\t')).split(/\s+/u)[2])];
      return Math.max(...treeIds.map((oid) => Number(git(['-C', repo, 'cat-file', '-s', oid]))));
    };
    try {
      mkdirSync(baseline, { recursive: true });
      writeFileSync(join(baseline, '.nojekyll'), '');
      writeFileSync(join(baseline, 'CNAME'), 'frontaliereticino.ch');
      writeFileSync(join(baseline, 'index.html'), '<html>Zurigo-DE shard</html>');
      writeFileSync(join(baseline, '.shard-filecount'), String(count + 1));
      writeFileSync(join(baseline, '.shard-deploys'), '1');
      writeFileSync(join(baseline, '.shard-source'), 'a'.repeat(40));
      writeCanonicalSection(baseline);
      git(['init', '-q', '-b', 'main', baseline]);
      git(['-C', baseline, 'config', 'user.email', 'test@example.invalid']);
      git(['-C', baseline, 'config', 'user.name', 'Test']);
      git(['-C', baseline, 'add', '--all']);
      git(['-C', baseline, 'commit', '-qm', 'canonical Zurich baseline']);
      git(['-C', baseline, 'remote', 'add', 'origin', scenario.remote]);
      git(['-C', baseline, 'push', '-q', '-u', 'origin', 'main']);

      cpSync(baseline, expected, { recursive: true });
      execFileSync(process.execPath, [join(ROOT, 'scripts/lib/ticino-tree-fanout.mjs'), 'fanout', join(expected, section)]);
      git(['-C', expected, 'add', '--all']);
      const baseLargest = largestTreeSize(baseline, 'HEAD');
      const expectedTree = git(['-C', expected, 'write-tree']);
      const targetLargest = largestTreeSize(expected, expectedTree);
      expect(baseLargest).toBeGreaterThan(targetLargest);
      const simulatedRemoteTreeLimit = Math.floor((baseLargest + targetLargest) / 2);
      writeFileSync(join(scenario.remote, 'hooks', 'pre-receive'), [
        '#!/usr/bin/env node',
        "import { execFileSync } from 'node:child_process';",
        "import { readFileSync } from 'node:fs';",
        'const limit = ' + String(simulatedRemoteTreeLimit) + ';',
        "for (const line of readFileSync(0, 'utf8').trim().split(/\\r?\\n/u)) {",
        '  const [oldSha, newSha, ref] = line.split(/\\s+/u);',
        "  if (!ref.startsWith('refs/heads/shard-resume/')) continue;",
        "  const rootTree = execFileSync('git', ['rev-parse', `${newSha}^{tree}`], { encoding: 'utf8' }).trim();",
        "  const rows = execFileSync('git', ['ls-tree', '-r', '-d', '-z', newSha]);",
        "  const trees = [rootTree, ...rows.toString('utf8').split('\\0').filter(Boolean).map((row) => row.slice(0, row.indexOf('\\t')).split(/\\s+/u)[2])];",
        "  const largest = Math.max(...trees.map((oid) => Number(execFileSync('git', ['cat-file', '-s', oid], { encoding: 'utf8' }).trim())));",
        "  if (largest >= limit) { console.error(`tree ${largest} exceeds simulated remote limit ${limit} at ${ref}`); process.exit(1); }",
        '}',
        '',
      ].join('\n'), { mode: 0o755 });

      rmSync(scenario.dist, { recursive: true, force: true });
      writeCanonicalSection(scenario.dist);
      const result = runPush(scenario, 'delta', {
        SHARD_DELTA_CHECKPOINT_FILES: '50',
        SHARD_REMOTE_TREE_REJECT_BYTES: String(simulatedRemoteTreeLimit),
      }, sectionTarget);

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('resumable-layout-migration');
      expect(result.output).toContain('checkpoint seed=empty');
      expect(git(['-C', scenario.remote, 'show', `main:${section}/_tree/${ticinoTreeBucket('job-0001')}/job-0001/index.html`])).toBe('<html>job-0001</html>');
      expect(git(['-C', scenario.remote, 'ls-tree', '-r', '--name-only', 'main', '--', `${section}/_tree`])).toContain(`${section}/_tree/`);
      expect(git(['-C', scenario.remote, 'ls-tree', '-r', '--name-only', 'main', '--', section])).not.toContain(`${section}/job-0001/`);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('mantiene il delta durante il primo crossing registrato e migra con seed vuoto', () => {
    const scenario = createScenario('section-first-crossing-delta');
    const section = 'en/find-jobs-lucerne';
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['lucerna', 'en', current.dist],
      deployKey: 'SHARD_LUCERNA_EN_DEPLOY_KEY',
      label: 'lucerna-first-crossing',
    };
    const canonicalRegistry = { SECTION_TREE_TEST_REGISTRY_SECTIONS: '[]' };
    const fannedRegistry = { SECTION_TREE_TEST_REGISTRY_SECTIONS: '["lucerna"]' };
    try {
      writeSectionPayload(scenario, {
        'jobs/a': '<html>A v1</html>',
        'jobs/b': '<html>B v1</html>',
      }, 'find-jobs-lucerne');
      writeManifest(scenario, ['jobs/a', 'jobs/b'], 'v1', section);
      expect(runPush(scenario, 'delta', canonicalRegistry, sectionTarget).status).toBe(0);

      writeSectionPayload(scenario, {
        'jobs/a': '<html>A v2</html>',
        'jobs/c': '<html>C v2</html>',
      }, 'find-jobs-lucerne');
      writeManifest(scenario, ['jobs/a', 'jobs/c'], 'v2', section);
      const result = runPush(scenario, 'delta', {
        ...fannedRegistry,
        SHARD_DELTA_CHECKPOINT_FILES: '50',
      }, sectionTarget);

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).toContain('resumable-layout-migration');
      expect(result.output).toContain('checkpoint seed=empty');
      expect(result.output).not.toContain('using a full canonical overlay');
      expect(treeFiles(scenario.remote)).toContain(
        `${section}/_tree/${ticinoTreeBucket('jobs')}/jobs/a/index.html`,
      );
      expect(treeFiles(scenario.remote)).not.toContain(`${section}/jobs/a/index.html`);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('usa il full overlay quando il probe del tree hash-fanned è illeggibile', () => {
    const scenario = createScenario('section-layout-probe-error');
    const section = 'en/find-jobs-lucerne';
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['lucerna', 'en', current.dist],
      deployKey: 'SHARD_LUCERNA_EN_DEPLOY_KEY',
      label: 'lucerna-layout-probe-error',
    };
    try {
      writeSectionPayload(scenario, {
        'jobs/a': '<html>A v1</html>',
        'jobs/b': '<html>B v1</html>',
      }, 'find-jobs-lucerne');
      writeManifest(scenario, ['jobs/a', 'jobs/b'], 'v1', 'en/find-jobs-lucerne');
      expect(runPush(scenario, 'delta', {
        SECTION_TREE_TEST_REGISTRY_SECTIONS: '[]',
      }, sectionTarget).status).toBe(0);

      writeSectionPayload(scenario, {
        'jobs/a': '<html>A v2</html>',
        'jobs/c': '<html>C v2</html>',
      }, 'find-jobs-lucerne');
      writeManifest(scenario, ['jobs/a', 'jobs/c'], 'v2', 'en/find-jobs-lucerne');
      expect(runPush(scenario, 'delta', {
        SECTION_TREE_TEST_REGISTRY_SECTIONS: '["lucerna"]',
      }, sectionTarget).status).toBe(0);
      expect(treeFiles(scenario.remote)).toContain(
        `${section}/_tree/${ticinoTreeBucket('jobs')}/jobs/a/index.html`,
      );

      writeSectionPayload(scenario, {
        'jobs/a': '<html>A v3</html>',
        'jobs/d': '<html>D v3</html>',
      }, 'find-jobs-lucerne');
      writeManifest(scenario, ['jobs/a', 'jobs/d'], 'v3', 'en/find-jobs-lucerne');
      const result = runPush(scenario, 'delta', {
        SECTION_TREE_TEST_REGISTRY_SECTIONS: '["lucerna"]',
        SHARD_TEST_LAYOUT_PROBE_ERROR: '1',
      }, sectionTarget);

      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('remote layout tree unreadable');
      expect(result.output).toContain('delta fallback:');
      expect(result.output).not.toContain('delta indexed tree');
      expect(treeFiles(scenario.remote)).toContain(
        `${section}/_tree/${ticinoTreeBucket('jobs')}/jobs/d/index.html`,
      );
      expect(treeFiles(scenario.remote)).not.toContain(`${section}/jobs/d/index.html`);
      assertContent(
        scenario.remote,
        `${section}/_tree/${ticinoTreeBucket('jobs')}/jobs/a/index.html`,
        '<html>A v3</html>',
      );
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('mantiene privati i checkpoint e riprende i chunk prima di promuovere main', () => {
    const scenario = createScenario('section-resumable-delta');
    // Resumable delta is not addressable through the physical hash fan-out.
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['svizzera', 'it', current.dist],
      deployKey: 'SHARD_SVIZZERA_IT_DEPLOY_KEY',
      label: 'section-resumable',
    };
    const resumeSettings = {
      SHARD_DELTA_RESUME_THRESHOLD: '1',
      SHARD_DELTA_CHECKPOINT_FILES: '2',
    };
    const hook = join(scenario.remote, 'hooks', 'pre-receive');
    try {
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', {
        'jobs/a': '<html>A v1</html>',
        'jobs/b': '<html>B v1</html>',
        'jobs/c': '<html>C v1</html>',
      });
      writeManifest(scenario, ['jobs/a', 'jobs/b', 'jobs/c'], 'v1', 'cerca-lavoro-svizzera', false, [], { locale: 'it' });
      expect(runPush(scenario, 'delta', {}, sectionTarget).status).toBe(0);
      const base = git(['-C', scenario.remote, 'rev-parse', 'main']);
      const checkpointRef = `refs/heads/shard-resume/svizzera-it-${base}`;

      writeFileSync(hook, [
        '#!/bin/sh',
        'while read old new ref; do',
        '  case "$ref" in',
        '    refs/heads/shard-resume/svizzera-it-*)',
        '      message="$(git show -s --format=%B "$new")"',
        '      case "$message" in *"checkpoint 3/"*) echo "test interruption after two checkpoints" >&2; exit 1 ;; esac',
        '      ;;',
        '  esac',
        'done',
        'exit 0',
        '',
      ].join('\n'), { mode: 0o755 });
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', {
        'jobs/a': '<html>A v2</html>',
        'jobs/b': '<html>B v2</html>',
        'jobs/c': '<html>C v2</html>',
      });
      writeManifest(scenario, ['jobs/a', 'jobs/b', 'jobs/c'], 'v2', 'cerca-lavoro-svizzera', false, [], { locale: 'it' });

      const interrupted = runPush(scenario, 'delta', resumeSettings, sectionTarget);
      expect(interrupted.status).not.toBe(0);
      expect(interrupted.output).toContain('checkpoint 2/');
      expect(interrupted.output).toContain('main remains unchanged');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).toBe(base);
      expect(git(['-C', scenario.remote, 'show', `${checkpointRef}:cerca-lavoro-svizzera/jobs/a/index.html`])).toBe('<html>A v2</html>');

      writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const resumed = runPush(scenario, 'delta', resumeSettings, sectionTarget);
      expect(resumed.status).toBe(0);
      expect(resumed.output).toContain('resuming hidden checkpoint');
      expect(resumed.output).toContain('already 2/3 chunks');
      expect(resumed.output).toContain('checkpoint 1/3 already persisted; reusing it');
      expect(resumed.output).toContain('checkpoint 2/3 already persisted; reusing it');
      expect(resumed.output).not.toContain('checkpoint 2/3 paths=');
      expect(resumed.output).toContain('complete tree promoted; hidden checkpoint removed');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).not.toBe(base);
      expect(git(['-C', scenario.remote, 'show', 'main:cerca-lavoro-svizzera/jobs/a/index.html'])).toBe('<html>A v2</html>');
      expect(git(['-C', scenario.remote, 'show', 'main:cerca-lavoro-svizzera/jobs/c/index.html'])).toBe('<html>C v2</html>');
      const checkpoint = spawnSync('git', ['-C', scenario.remote, 'show-ref', '--verify', '--quiet', checkpointRef], { encoding: 'utf8' });
      expect(checkpoint.status).not.toBe(0);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('ricostruisce da main quando cambia il piano ordinato dei checkpoint a target invariato', () => {
    const scenario = createScenario('section-resumable-plan-change');
    // Resumable delta is not addressable through the physical hash fan-out.
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['svizzera', 'it', current.dist],
      deployKey: 'SHARD_SVIZZERA_IT_DEPLOY_KEY',
      label: 'section-resumable-plan-change',
    };
    const hook = join(scenario.remote, 'hooks', 'pre-receive');
    const target = {
      SHARD_DELTA_RESUME_THRESHOLD: '1',
      SHARD_DELTA_CHECKPOINT_FILES: '3',
    };
    try {
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', {
        'jobs/a': '<html>A v1</html>',
        'jobs/b': '<html>B v1</html>',
        'jobs/c': '<html>C v1</html>',
      });
      writeManifest(scenario, ['jobs/a', 'jobs/b', 'jobs/c'], 'v1', 'cerca-lavoro-svizzera', false, [], { locale: 'it' });
      expect(runPush(scenario, 'delta', {}, sectionTarget).status).toBe(0);
      const base = git(['-C', scenario.remote, 'rev-parse', 'main']);
      const checkpointRef = `refs/heads/shard-resume/svizzera-it-${base}`;

      writeFileSync(hook, [
        '#!/bin/sh',
        'while read old new ref; do',
        '  case "$ref" in',
        '    refs/heads/shard-resume/svizzera-it-*)',
        '      message="$(git show -s --format=%B "$new")"',
        '      case "$message" in *"checkpoint 2/2"*) echo "test interruption after first checkpoint" >&2; exit 1 ;; esac',
        '      ;;',
        '  esac',
        'done',
        'exit 0',
        '',
      ].join('\n'), { mode: 0o755 });
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', {
        'jobs/a': '<html>A v2</html>',
        'jobs/b': '<html>B v2</html>',
        'jobs/c': '<html>C v2</html>',
      });
      writeManifest(scenario, ['jobs/a', 'jobs/b', 'jobs/c'], 'v2', 'cerca-lavoro-svizzera', false, [], { locale: 'it' });

      const interrupted = runPush(scenario, 'delta', target, sectionTarget);
      expect(interrupted.status).not.toBe(0);
      expect(interrupted.output).toContain('checkpoint 1/2 paths=');
      expect(interrupted.output).toContain('main remains unchanged');
      expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).toBe(base);

      writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const resumed = runPush(scenario, 'delta', {
        ...target,
        SHARD_DELTA_CHECKPOINT_FILES: '4',
      }, sectionTarget);
      expect(resumed.status).toBe(0);
      expect(resumed.output).toContain('rebuilding checkpoint progress from main');
      expect(resumed.output).not.toContain('already 1/2 chunks');
      expect(resumed.output).toContain('complete tree promoted; hidden checkpoint removed');
      expect(git(['-C', scenario.remote, 'show', 'main:cerca-lavoro-svizzera/jobs/a/index.html'])).toBe('<html>A v2</html>');
      expect(git(['-C', scenario.remote, 'show', 'main:cerca-lavoro-svizzera/jobs/b/index.html'])).toBe('<html>B v2</html>');
      expect(git(['-C', scenario.remote, 'show', 'main:cerca-lavoro-svizzera/jobs/c/index.html'])).toBe('<html>C v2</html>');
      const checkpoint = spawnSync('git', ['-C', scenario.remote, 'show-ref', '--verify', '--quiet', checkpointRef], { encoding: 'utf8' });
      expect(checkpoint.status).not.toBe(0);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60_000);

  // This case performs eight isolated Git shard publishes; keep the bound
  // finite while allowing slower CI runners to complete the unchanged checks.
  it('pubblica la provenienza anche quando il payload servito resta identico', () => {
    const sourceV1 = 'a'.repeat(40);
    const sourceV2 = 'b'.repeat(40);
    const cases = [
      {
        name: 'locale',
        target: {
          script: PUSH_LOCALE,
          args: (current: Scenario) => ['en', current.dist],
          deployKey: 'SHARD_EN_DEPLOY_KEY',
          label: 'locale',
        },
        write: (scenario: Scenario) => {
          writePayload(scenario, { 'pages/stable': '<html>stable</html>' });
          writeManifest(scenario, ['pages/stable'], 'stable');
        },
      },
      {
        name: 'section',
        target: {
          script: PUSH_SECTION,
          args: (current: Scenario) => ['ticino', 'en', current.dist],
          deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
          label: 'section',
        },
        write: (scenario: Scenario) => {
          writeSectionPayload(scenario, { 'pages/stable': '<html>stable</html>' });
          writeManifest(scenario, ['pages/stable'], 'stable', 'en/find-jobs-ticino');
        },
      },
    ];

    for (const testCase of cases) {
      for (const mode of ['full', 'delta'] as const) {
        const scenario = createScenario(`source-stamp-${testCase.name}-${mode}`);
        try {
          testCase.write(scenario);
          expect(runPush(scenario, mode, { GITHUB_SHA: sourceV1 }, testCase.target).status).toBe(0);
          const firstHead = git(['-C', scenario.remote, 'rev-parse', 'main']);

          // The second build has identical served bytes but a new apex source
          // SHA. It must still leave a commit the audit can match.
          testCase.write(scenario);
          const result = runPush(scenario, mode, { GITHUB_SHA: sourceV2 }, testCase.target);
          expect(result.status).toBe(0);
          expect(result.output).not.toContain('no content changes vs remote');
          expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).not.toBe(firstHead);
          expect(git(['-C', scenario.remote, 'show', 'main:.shard-source'])).toBe(sourceV2);
          expect(git(['-C', scenario.remote, 'log', '-1', '--format=%s'])).toContain(sourceV2.slice(0, 8));
        } finally {
          rmSync(scenario.root, { recursive: true, force: true });
        }
      }
    }
  }, 60_000);

  it('usa il PAT per pubblicare quando manca la deploy key, senza saltare lo shard', () => {
    const cases = [
      {
        name: 'locale-missing-key',
        fakeRepo: 'git@github.com:valerielinc-ops/frontaliere-en.git',
        target: {
          script: PUSH_LOCALE,
          args: (current: Scenario) => ['en', current.dist],
          deployKey: 'SHARD_EN_DEPLOY_KEY',
          label: 'locale',
        },
        seed: (scenario: Scenario) => writePayload(scenario, {
          'pages/a': '<html>locale stale</html>',
        }),
        write: (scenario: Scenario) => writePayload(scenario, {
          'pages/a': '<html>locale recovered</html>',
        }),
        path: 'en/pages/a/index.html',
        content: '<html>locale recovered</html>',
      },
      {
        name: 'section-missing-key',
        fakeRepo: 'git@github.com:valerielinc-ops/frontaliere-ticino-en.git',
        target: {
          script: PUSH_SECTION,
          args: (current: Scenario) => ['ticino', 'en', current.dist],
          deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
          label: 'section',
        },
        seed: (scenario: Scenario) => writeSectionPayload(scenario, {
          'pages/a': '<html>section stale</html>',
        }),
        write: (scenario: Scenario) => writeSectionPayload(scenario, {
          'pages/a': '<html>section recovered</html>',
        }),
        path: ticinoPhysicalPath('en/find-jobs-ticino/pages/a/index.html'),
        content: '<html>section recovered</html>',
      },
    ];

    for (const testCase of cases) {
      const scenario = createScenario(testCase.name);
      try {
        testCase.seed(scenario);
        expect(runPush(scenario, 'full', {}, testCase.target).status).toBe(0);
        testCase.write(scenario);
        const result = runPush(
          scenario,
          'full',
          {
            [testCase.target.deployKey]: '',
            GITHUB_PAT: 'test-pat',
            SHARD_REPO_OVERRIDE: testCase.fakeRepo,
            GIT_CONFIG_GLOBAL: configureUrlRewrite(scenario, testCase.fakeRepo),
          },
          testCase.target,
        );
        expect(result.status).toBe(0);
        expect(result.output).toContain('deploy key missing — reading the current tree over HTTPS before the PAT fallback');
        expect(result.output).toContain('pushed via the PAT fallback after deploy-key missing');
        expect(treeFiles(scenario.remote)).toContain(testCase.path);
        assertContent(scenario.remote, testCase.path, testCase.content);
      } finally {
        rmSync(scenario.root, { recursive: true, force: true });
      }
    }
  });

  it('rifiuta il PAT se un remote HEAD esistente ha un marker illeggibile', () => {
    const cases = [
      {
        name: 'locale-unreadable-marker',
        fakeRepo: 'git@github.com:valerielinc-ops/frontaliere-en.git',
        target: {
          script: PUSH_LOCALE,
          args: (current: Scenario) => ['en', current.dist],
          deployKey: 'SHARD_EN_DEPLOY_KEY',
          label: 'locale',
        },
        seed: (scenario: Scenario) => writePayload(scenario, {
          'pages/a': '<html>locale baseline</html>',
        }),
        write: (scenario: Scenario) => writePayload(scenario, {
          'pages/a': '<html>locale must not overwrite</html>',
        }),
      },
      {
        name: 'section-unreadable-marker',
        fakeRepo: 'git@github.com:valerielinc-ops/frontaliere-ticino-en.git',
        target: {
          script: PUSH_SECTION,
          args: (current: Scenario) => ['ticino', 'en', current.dist],
          deployKey: 'SHARD_TICINO_EN_DEPLOY_KEY',
          label: 'section',
        },
        seed: (scenario: Scenario) => writeSectionPayload(scenario, {
          'pages/a': '<html>section baseline</html>',
        }),
        write: (scenario: Scenario) => writeSectionPayload(scenario, {
          'pages/a': '<html>section must not overwrite</html>',
        }),
      },
    ];

    for (const testCase of cases) {
      const scenario = createScenario(testCase.name);
      try {
        testCase.seed(scenario);
        expect(runPush(scenario, 'full', {}, testCase.target).status).toBe(0);
        const corruptHead = makeRemoteMarkerUnreadable(scenario);
        testCase.write(scenario);
        const result = runPush(
          scenario,
          'full',
          {
            [testCase.target.deployKey]: '',
            GITHUB_PAT: 'test-pat',
            SHARD_REPO_OVERRIDE: testCase.fakeRepo,
            GIT_CONFIG_GLOBAL: configureUrlRewrite(scenario, testCase.fakeRepo),
          },
          testCase.target,
        );
        expect(result.status).not.toBe(0);
        expect(result.output).toContain('remote HEAD has an unreadable bookkeeping marker');
        expect(result.output).not.toContain('pushed via the PAT fallback');
        expect(git(['-C', scenario.remote, 'rev-parse', 'main'])).toBe(corruptHead);
      } finally {
        rmSync(scenario.root, { recursive: true, force: true });
      }
    }
  });

  it('mantiene l’output byte-identico tra default full e full esplicito', () => {
    const implicit = createScenario('full-default');
    const explicit = createScenario('full-explicit');
    try {
      for (const scenario of [implicit, explicit]) {
        writePayload(scenario, {
          'pages/a': '<html>A</html>',
          'pages/b': '<html>B</html>',
        });
      }
      const defaultRun = runPush(implicit, undefined);
      const explicitRun = runPush(explicit, 'full');
      expect(defaultRun.status).toBe(0);
      expect(explicitRun.status).toBe(0);
      expect(treeSha(implicit.remote)).toBe(treeSha(explicit.remote));
      expect(treeFiles(implicit.remote)).toEqual(treeFiles(explicit.remote));
      expect(treeFiles(implicit.remote)).not.toContain('.deploy-manifest/v1/en.jsonl');
    } finally {
      rmSync(implicit.root, { recursive: true, force: true });
      rmSync(explicit.root, { recursive: true, force: true });
    }
  });

  it('verifica in modo advisory il tree delta accanto al push full', () => {
    const scenario = createScenario('full-verify');
    try {
      writePayload(scenario, {
        'pages/a': '<html>A v1</html>',
        'pages/b': '<html>B</html>',
      });
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v1');
      expect(runPush(scenario, 'full').status).toBe(0);

      writePayload(scenario, {
        'pages/a': '<html>A v2</html>',
        'pages/c': '<html>C</html>',
      });
      writeManifest(scenario, ['pages/a', 'pages/c'], 'v2');
      const result = runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' });
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/\[shard-push-verify\] shard=.* mode=full plan=delta .*adds=\d+ mods=\d+ dels=\d+ mismatches=0 wall_plan=\d+s/);
      expect(treeFiles(scenario.remote)).toContain('.deploy-manifest/v1/en.jsonl');
      expect(treeFiles(scenario.remote)).not.toContain('en/pages/b/index.html');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('verifica anche il tree full di un section shard', () => {
    const scenario = createScenario('section-full-verify');
    const sectionTarget = {
      script: PUSH_SECTION,
      args: (current: Scenario) => ['svizzera', 'en', current.dist],
      deployKey: 'SHARD_SVIZZERA_EN_DEPLOY_KEY',
      label: 'section',
    };
    try {
      writeSectionPayload(scenario, { 'pages/a': '<html>A v1</html>', 'pages/b': '<html>B</html>' }, 'find-jobs-switzerland');
      writeManifest(scenario, ['pages/a', 'pages/b'], 'v1', 'en/find-jobs-switzerland');
      expect(runPush(scenario, 'full', {}, sectionTarget).status).toBe(0);

      writeSectionPayload(scenario, { 'pages/a': '<html>A v2</html>', 'pages/c': '<html>C</html>' }, 'find-jobs-switzerland');
      writeManifest(scenario, ['pages/a', 'pages/c'], 'v2', 'en/find-jobs-switzerland');
      const result = runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' }, sectionTarget);
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/\[shard-push-verify\] shard=.* mode=full plan=delta .*mismatches=0 wall_plan=\d+s/);
      expect(treeFiles(scenario.remote)).toContain('.deploy-manifest/v1/en.jsonl');
      expect(treeFiles(scenario.remote)).not.toContain('en/find-jobs-switzerland/pages/b/index.html');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('mantiene path Unicode e bookkeeping identici tra piano delta e push full', () => {
    const full = createScenario('unicode-full');
    const delta = createScenario('unicode-delta');
    const initialFiles = {
      'pages/aktienmarkt-rot-ölpreise-tessin': '<html>oil v1</html>',
    };
    const updatedFiles = {
      'pages/aktienmarkt-rot-ölpreise-tessin': '<html>oil v2</html>',
    };
    try {
      for (const scenario of [full, delta]) {
        writePayload(scenario, initialFiles);
        writeManifest(scenario, Object.keys(initialFiles), 'v1');
        expect(runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' }).status).toBe(0);
      }

      for (const scenario of [full, delta]) {
        writePayload(scenario, updatedFiles);
        writeManifest(scenario, Object.keys(updatedFiles), 'v2');
      }

      const fullResult = runPush(full, 'full', { SHARD_PUSH_VERIFY: '1' });
      const deltaResult = runPush(delta, 'delta');
      expect(fullResult.status).toBe(0);
      expect(fullResult.output).toMatch(/mismatches=0/);
      expect(deltaResult.status).toBe(0);
      expect(deltaResult.output).toContain('delta indexed tree');
      expect(treeSha(delta.remote)).toBe(treeSha(full.remote));
      expect(treeFiles(delta.remote)).toContain('en/pages/aktienmarkt-rot-ölpreise-tessin/index.html');
      expect(blobSha(delta.remote, '.shard-filecount')).toBe(blobSha(full.remote, '.shard-filecount'));
    } finally {
      rmSync(full.root, { recursive: true, force: true });
      rmSync(delta.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('mantiene path con spazi e apostrofi nel piano delta', () => {
    const scenario = createScenario('spaces-and-apostrophes');
    const initialFiles = {
      "pages/spaced path/editor's-choice": '<html>apostrophe</html>',
    };
    try {
      writePayload(scenario, initialFiles);
      writeManifest(scenario, Object.keys(initialFiles), 'v1');
      const initialResult = runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' });
      expect(initialResult.status).toBe(0);
      expect(initialResult.output).toMatch(/mismatches=0/);
      const updatedFiles = {
        "pages/spaced path/editor's-choice": '<html>apostrophe v2</html>',
      };
      writePayload(scenario, updatedFiles);
      writeManifest(scenario, Object.keys(updatedFiles), 'v2');
      const result = runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' });
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/mismatches=0/);
      expect(treeFiles(scenario.remote)).toContain("en/pages/spaced path/editor's-choice/index.html");
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('mantiene path Unicode anche nel fallback del verifier senza manifest valido', () => {
    const scenario = createScenario('unicode-verifier-fallback');
    const files = {
      'pages/aktienmarkt-rot-ölpreise-tessin': '<html>oil fallback</html>',
    };
    try {
      writePayload(scenario, files);
      writeManifest(scenario, Object.keys(files), 'v1');
      writeFileSync(join(scenario.manifestDir, 'en.jsonl'), '{invalid jsonl\n');
      const result = runPush(scenario, 'full', { SHARD_PUSH_VERIFY: '1' });
      expect(result.status).toBe(0);
      expect(result.output).toMatch(/mismatches=0/);
      expect(treeFiles(scenario.remote)).toContain('en/pages/aktienmarkt-rot-ölpreise-tessin/index.html');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });

  it('usa liste e hashing batch anche con qualche migliaio di file non manifestati', () => {
    const scenario = createScenario('batch-thousands');
    const payloadFiles = 3000;
    try {
      writeManyPayload(scenario, payloadFiles);
      writeManifest(scenario, [], 'v1');
      expect(runPush(scenario, 'delta').status).toBe(0);

      writeManyPayload(scenario, payloadFiles, 1777);
      writeManifest(scenario, [], 'v2');
      const result = runPush(scenario, 'delta');
      expect(result.status).toBe(0);
      expect(result.output).toContain('delta indexed tree');
      expect(result.output).toMatch(/changed=1, unmanifested-overlay=3001, reused=3001/);
      expect(result.elapsedMs).toBeLessThan(15000);
      assertContent(scenario.remote, 'en/assets/asset-1777.txt', 'asset-1777-v2\n');
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 60000);
});

describe('#9788: snippet OFFERWALL stale su uno section shard dopo un cambio del solo renderer', () => {
  const sectionIt = {
    script: PUSH_SECTION,
    args: (current: Scenario) => ['svizzera', 'it', current.dist],
    deployKey: 'SHARD_SVIZZERA_IT_DEPLOY_KEY',
    label: 'section-svizzera-it',
  };
  const JOB = 'stagista-52-settimane-supsi-dti-manno';
  const SAME = 'impiegato-contabile-lugano';
  const OLD_JOB = '<html><script>offerwall-fc@before-9788</script>job</html>';
  const NEW_JOB = '<html><script>offerwall-fc@9788</script>job</html>';
  const SAME_BYTES = '<html>job without the offerwall entrypoint</html>';
  const RENDER_9788 = { 'active-job': 'active-job-render-9788' };
  const writeIt = (scenario: Scenario, fingerprint: Record<string, string>) => writeManifest(
    scenario,
    [JOB, SAME],
    'v1',
    'cerca-lavoro-svizzera',
    false,
    [],
    { locale: 'it', emitterFingerprint: fingerprint },
  );

  it('ripubblica le pagine con input invariato quando cambia il fingerprint del renderer', () => {
    const scenario = createScenario('9788-render-change');
    try {
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', { [JOB]: OLD_JOB, [SAME]: SAME_BYTES });
      writeIt(scenario, RENDER_V1);
      expect(runPush(scenario, 'delta', {}, sectionIt).status).toBe(0);
      const sameBlob = blobSha(scenario.remote, `cerca-lavoro-svizzera/${SAME}/index.html`);

      // #9788: build-plugins/constants.ts changed, the page input did not.
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', { [JOB]: NEW_JOB, [SAME]: SAME_BYTES });
      writeIt(scenario, RENDER_9788);
      const changed = runPush(scenario, 'delta', { SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0' }, sectionIt);
      expect(changed.status).toBe(0);
      expect(changed.output).toContain('render-stale=active-job:2');
      expect(changed.output).not.toContain('delta fallback:');
      // Both pages are re-evaluated; only the one whose bytes moved is written
      // (changed = that page + the sidecar; reused = the other page + root).
      expect(changed.output).toMatch(/delta indexed tree.*changed=2, unmanifested-overlay=1, reused=2,/);
      assertContent(scenario.remote, `cerca-lavoro-svizzera/${JOB}/index.html`, NEW_JOB);
      expect(blobSha(scenario.remote, `cerca-lavoro-svizzera/${SAME}/index.html`)).toBe(sameBlob);

      // A deploy without renderer changes goes back to the input-hash delta.
      const steady = runPush(scenario, 'delta', { SHARD_DELTA_FULL_REWRITE_THRESHOLD: '0' }, sectionIt);
      expect(steady.status).toBe(0);
      expect(steady.output).toMatch(/mode=delta .* changed=0 unchanged=2 .* render-stale=none/);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  }, 30_000);

  it('ripara uno shard già stale: sidecar pre-fix col fingerprint nuovo e i byte vecchi', () => {
    const scenario = createScenario('9788-stale-sidecar');
    try {
      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', { [JOB]: OLD_JOB, [SAME]: SAME_BYTES });
      writeIt(scenario, RENDER_V1);
      expect(runPush(scenario, 'delta', {}, sectionIt).status).toBe(0);

      // The live state after deploy 36112880009: the pre-fix delta kept the
      // old bytes but wrote a sidecar that already names the new renderer.
      const live = join(scenario.root, 'live-shard');
      git(['clone', '-q', scenario.remote, live]);
      git(['config', 'user.email', 'test@example.com'], live);
      git(['config', 'user.name', 'Test User'], live);
      const sidecar = join(live, '.deploy-manifest/v1/it.jsonl');
      const records = readFileSync(sidecar, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const footer = records[records.length - 1];
      delete footer.renderFingerprint;
      footer.jobsSeoEmitterFingerprint = RENDER_9788;
      writeFileSync(sidecar, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
      git(['commit', '-qam', 'pre-fix delta: new renderer named, old bytes kept'], live);
      git(['push', '-q', 'origin', 'main'], live);
      assertContent(scenario.remote, `cerca-lavoro-svizzera/${JOB}/index.html`, OLD_JOB);

      writeSectionItPayload(scenario, 'cerca-lavoro-svizzera', { [JOB]: NEW_JOB, [SAME]: SAME_BYTES });
      writeIt(scenario, RENDER_9788);
      const repaired = runPush(scenario, 'delta', {}, sectionIt);
      expect(repaired.status).toBe(0);
      expect(repaired.output).toContain('render-stale=active-job:2');
      assertContent(scenario.remote, `cerca-lavoro-svizzera/${JOB}/index.html`, NEW_JOB);
      assertContent(scenario.remote, `cerca-lavoro-svizzera/${SAME}/index.html`, SAME_BYTES);
    } finally {
      rmSync(scenario.root, { recursive: true, force: true });
    }
  });
});
