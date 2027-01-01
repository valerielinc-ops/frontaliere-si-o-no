import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

/**
 * rerender-article-corpus.yml is the template-drift safety net for article
 * pages, and its `push.paths` filter is the only thing that makes it reactive.
 * A path filter sees the files a commit CHANGED — so naming a re-export shim
 * or a symlink is naming a file that never changes.
 *
 * That is what the filter did after the #4881 Fase 6 colocation: it listed
 * `build-plugins/ogPagesPlugin.ts` (a shim), `blogContextualLinksPlugin.ts`
 * (a shim) and `shared/articleSectionDescriptors.ts` (a symlink), while the
 * renderer lived in `packages/articles/engine/` and the head snippets came from
 * `build-plugins/constants.ts` through the site-shell bootstrap. Renderer and
 * shell changes re-rendered nothing, and the weekly drift audit (run
 * 36312753890) found the live corpus a template behind.
 *
 * These assertions follow the render path from the driver instead of trusting
 * a hand-kept list: whatever the driver loads, whatever a shim forwards to, and
 * whatever the bootstrap hands the engine must be matched by the filter.
 */

const ROOT = process.cwd();
const WORKFLOW = '.github/workflows/rerender-article-corpus.yml';
const HUB_WORKFLOW = '.github/workflows/rerender-article-hubs.yml';
const PUBLISH_WORKFLOW = '.github/workflows/deploy-publish.yml';
const DRIVER = 'scripts/rerender-article-corpus.mjs';
const BOOTSTRAP = 'build-plugins/articlesSiteShellBootstrap.ts';
const RUNTIME_DEPS_INSTALLER = 'scripts/lib/install-article-renderer-runtime-deps.sh';
const PINNED_TSX_RUNNER = 'scripts/ci/run-pinned-tsx.sh';
const CORPUS_OVERLAY_SOURCES = [
  'scripts/lib/article-corpus-overlay.mjs',
  'scripts/lib/corpus-identity.mjs',
  'scripts/lib/corpus-identity.json',
  'scripts/lib/article-image-postcondition.mjs',
  'scripts/lib/corpus-canton-exclusion.mjs',
  'scripts/lib/corpus-local-preserve.mjs',
];
const HUB_OVERLAY_SOURCES = [
  'scripts/lib/article-corpus-overlay.mjs',
  'scripts/lib/corpus-identity.mjs',
  'scripts/lib/corpus-identity.json',
  'scripts/lib/corpus-canton-exclusion.mjs',
  'scripts/lib/corpus-local-preserve.mjs',
];
const EXTENSIONS = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts'];

const RENDER_WORKFLOWS = [
  {
    file: WORKFLOW,
    job: 'rerender',
    renderStep: /^Rerender and push /,
  },
  {
    file: '.github/workflows/fast-publish-article.yml',
    job: 'fast-publish',
    renderStep: /^Render article \(fast path\)$/,
  },
  {
    file: HUB_WORKFLOW,
    job: 'rerender',
    renderStep: /^Rerender .* hubs$/,
  },
];

function readPushPaths(workflow = WORKFLOW): string[] {
  const doc = YAML.parse(fs.readFileSync(path.join(ROOT, workflow), 'utf8'));
  const paths = doc?.on?.push?.paths;
  if (!Array.isArray(paths) || paths.length === 0) throw new Error(`${workflow} has no on.push.paths`);
  return paths;
}

// GitHub filter syntax as used by this workflow: literal paths and `**`/`*`.
// Anything else (negation, braces, `?`) would need a real matcher, so it is
// rejected rather than silently mis-matched.
function globToRegExp(glob: string): RegExp {
  if (/[!?{}[\]]/.test(glob)) throw new Error(`unsupported filter syntax in ${glob}`);
  const source = glob
    .split('**')
    .map((part) => part.split('*').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&')).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${source}$`);
}

const FILTERS = readPushPaths().map((glob) => ({ glob, re: globToRegExp(glob) }));
const HUB_FILTERS = readPushPaths(HUB_WORKFLOW).map((glob) => ({ glob, re: globToRegExp(glob) }));
const isCovered = (rel: string) => FILTERS.some(({ re }) => re.test(rel));
const isHubCovered = (rel: string) => HUB_FILTERS.some(({ re }) => re.test(rel));

function expectStaleDeployRearm(workflow: any, surface: string) {
  const rearm = workflow?.jobs?.['rearm-stale-deploy'];
  expect(rearm, `${surface} has no stale-deploy rearm job`).toBeTruthy();
  expect(rearm?.if).toContain("needs.plan.result == 'success'");
  expect(rearm?.if).toContain("needs.plan.outputs.deferred == 'true'");
  expect(rearm?.['timeout-minutes']).toBe(5);
  expect(rearm?.permissions).toMatchObject({
    contents: 'read',
    actions: 'read',
    statuses: 'write',
  });

  const checkout = rearm?.steps?.find((step: { name?: string }) => step.name === 'Checkout deploy re-arm helper');
  expect(String(checkout?.with?.['sparse-checkout'])).toContain('/scripts/ci/deploy-rearm-request.mjs');
  expect(String(checkout?.with?.['sparse-checkout'])).toContain('/scripts/lib/is-invoked-directly.mjs');

  const node = rearm?.steps?.find((step: { name?: string }) => step.name === 'Setup Node.js');
  expect(node?.with?.['node-version']).toBe(22);

  const queue = rearm?.steps?.find(
    (step: { name?: string }) => step.name === `Queue current-main deploy after stale ${surface} deferral`,
  );
  expect(queue?.env?.GH_TOKEN).toBe('${{ github.token }}');
  expect(String(queue?.run ?? '')).toContain('node scripts/ci/deploy-rearm-request.mjs');
  expect(String(queue?.run ?? '')).toContain('--reason article-surface-rerender-stale-deploy');
  expect(String(queue?.run ?? '')).toContain('--source-run-id "$SOURCE_RUN_ID"');
  expect(String(queue?.run ?? '')).toContain('--source-sha "$SOURCE_SHA"');
}

// Tracked-file lookups go through git, not the disk: an agent worktree is a
// sparse checkout without `data/`, and `data/authors.ts` is a render input.
function isTracked(rel: string): boolean {
  const out = execFileSync('git', ['ls-files', '--', rel], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').includes(rel);
}

function resolveModule(fromRel: string, spec: string): string {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  for (const ext of EXTENSIONS) {
    if (isTracked(base + ext)) return base + ext;
  }
  throw new Error(`${fromRel}: cannot resolve ${spec}`);
}

/**
 * The file whose CHANGE alters what `rel` provides: a symlink resolves to its
 * target, a colocation shim (`export * from '…'`) to the module it forwards.
 * Also returns the shim's side-effect imports (the site-shell bootstrap).
 */
function renderSources(rel: string): string[] {
  const abs = path.join(ROOT, rel);
  if (fs.lstatSync(abs).isSymbolicLink()) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), fs.readlinkSync(abs)));
    return [rel, target];
  }
  const src = fs.readFileSync(abs, 'utf8');
  const forwarded = [...src.matchAll(/^export \* from '([^']+)';$/gm)].map((m) => resolveModule(rel, m[1]));
  if (forwarded.length === 0) return [rel];
  const sideEffects = [...src.matchAll(/^import '(\.[^']+)';$/gm)].map((m) => resolveModule(rel, m[1]));
  return [rel, ...forwarded, ...sideEffects];
}

describe('rerender-article-corpus.yml push filter covers the real article render path', () => {
  it('gives the full corpus rerender a separate bounded entrypoint timeout', () => {
    const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, WORKFLOW), 'utf8'));
    const steps = workflow?.jobs?.rerender?.steps;
    const renderStep = steps?.find((step: { name?: string }) => /^Rerender and push /.test(step.name ?? ''));
    const shellAssetsStep = steps?.find((step: { name?: string }) =>
      step.name === 'Ensure the static shell scripts are on the CDN',
    );

    expect(renderStep?.env?.PINNED_TSX_ENTRYPOINT_TIMEOUT_SECONDS).toBe('1800');
    expect(shellAssetsStep?.env?.PINNED_TSX_ENTRYPOINT_TIMEOUT_SECONDS).toBeUndefined();
  });

  it('names only files that exist, so a rename cannot silently empty the filter', () => {
    const stale = FILTERS.filter(({ glob }) => !glob.includes('*') && !isTracked(glob)).map(({ glob }) => glob);
    expect(stale).toEqual([]);
    expect(isCovered(RUNTIME_DEPS_INSTALLER)).toBe(true);
    for (const source of CORPUS_OVERLAY_SOURCES) expect(isCovered(source)).toBe(true);
  });

  it('keeps the hub workflow reactive to every source of its shared overlay', () => {
    const stale = HUB_FILTERS
      .filter(({ glob }) => !glob.includes('*') && !isTracked(glob))
      .map(({ glob }) => glob);
    expect(stale).toEqual([]);
    for (const source of HUB_OVERLAY_SOURCES) expect(isHubCovered(source)).toBe(true);
    for (const source of [
      BOOTSTRAP,
      'packages/articles/engine/shared/twitterCardMeta.ts',
    ]) expect(isHubCovered(source)).toBe(true);
  });

  it('rerenders articles and hubs when their shared ad-slot markup changes', () => {
    const source = 'build-plugins/lib/adSlotHtml.ts';
    expect(isCovered(source)).toBe(true);
    expect(isHubCovered(source)).toBe(true);
  });

  it('rerenders existing article and hub pages when shared shell fingerprints change', () => {
    for (const source of [
      'tests/articles-shell-contract-fingerprint.json',
      'tests/third-party-shell-assets-fingerprint.json',
    ]) {
      expect(isCovered(source)).toBe(true);
      expect(isHubCovered(source)).toBe(true);
    }
  });

  it('covers every module the driver renders with, behind shims and symlinks', () => {
    const driver = fs.readFileSync(path.join(ROOT, DRIVER), 'utf8');
    const loaded = [...driver.matchAll(/await import\('(\.\.\/build-plugins\/[^']+)'\)/g)].map((m) =>
      resolveModule(DRIVER, m[1]),
    );
    // ogPagesPlugin, flatHtmlRedirect, blogContextualLinks, hreflang,
    // blogImageCdnFinalize, constants, articleSectionDescriptors.
    expect(loaded.length).toBeGreaterThanOrEqual(7);
    const sources = [...new Set(loaded.flatMap(renderSources))];
    // The two colocation shims must have been followed, or this proves nothing.
    expect(sources).toContain('packages/articles/engine/ogPagesPlugin.ts');
    expect(sources).toContain(BOOTSTRAP);
    expect(sources.filter((rel) => !isCovered(rel))).toEqual([]);
  });

  it('covers every module the site-shell bootstrap hands to the engine', () => {
    const src = fs.readFileSync(path.join(ROOT, BOOTSTRAP), 'utf8');
    const imports = [...src.matchAll(/from '(\.{1,2}\/[^']+)'/g)].map((m) => resolveModule(BOOTSTRAP, m[1]));
    // constants.ts carries the GTAG/AdSense/Offerwall/document-guard head snippets
    // the drift run caught out of date; it must stay in this set.
    expect(imports).toContain('build-plugins/constants.ts');
    expect(imports.filter((rel) => !isCovered(rel))).toEqual([]);
  });

  it('installs the locked renderer runtime dependencies before each renderer entrypoint', () => {
    const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/articles/package.json'), 'utf8'));
    const packageLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    const installer = fs.readFileSync(path.join(ROOT, RUNTIME_DEPS_INSTALLER), 'utf8');

    // The list stays EXACT, so the next dependency is examined instead of
    // absorbed. `sharp` (PR 11879) belongs to the image-generation engine,
    // which no module of the article engine loads: it is deliberately not
    // installed before a render. The assertion below read ['html-entities']
    // until then and has been red on main since, unseen by related-only runs.
    const NOT_LOADED_BY_THE_RENDERER = ['sharp'];
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      ['html-entities', 'typescript', ...NOT_LOADED_BY_THE_RENDERER].sort(),
    );
    expect(rootPackage.dependencies?.['@noble/hashes']).toBeTruthy();
    expect(rootPackage.devDependencies?.esbuild).toBeTruthy();
    const IMAGE_ENGINE = 'packages/articles/engine/shared/generatedImageEngine.mjs';
    const engineFiles = execFileSync('git', ['ls-files', '--', 'packages/articles/engine'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((rel) => /\.(ts|tsx|mjs|js)$/.test(rel));
    const engineSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    expect(engineFiles.filter((rel) => /(?:from|import\()\s*['"]sharp['"]/.test(engineSource(rel)))).toEqual([IMAGE_ENGINE]);
    expect(
      engineFiles.filter((rel) => rel !== IMAGE_ENGINE && engineSource(rel).includes('generatedImageEngine')),
    ).toEqual([]);
    expect(packageLock.packages?.['node_modules/html-entities']?.version).toBeTruthy();
    expect(packageLock.packages?.['node_modules/@noble/hashes']?.version).toBeTruthy();
    expect(packageLock.packages?.['node_modules/esbuild']?.version).toBeTruthy();
    expect(packageLock.packages?.['node_modules/@esbuild/linux-x64']?.version).toBeTruthy();
    expect(installer).toContain('node_modules/html-entities');
    expect(installer).toContain('node_modules/@noble/hashes');
    expect(installer).toContain('node_modules/esbuild');
    expect(installer).toContain('node_modules/@esbuild');
    expect(installer).toContain('mktemp -d');
    expect(installer).toContain('--prefix "$NOBLE_DEPS_DIR"');
    expect(installer).toContain('cp -a -- "$NOBLE_DEPS_DIR/node_modules/@noble/hashes"');
    expect(installer).toContain('--prefix "$ESBUILD_DEPS_DIR"');
    expect(installer).toContain('cp -a -- "$ESBUILD_DEPS_DIR/node_modules/esbuild"');
    expect(installer).toContain('cp -a -- "$ESBUILD_DEPS_DIR/node_modules/@esbuild"');
    expect(installer).not.toMatch(/npm install\s+\\\s+--prefix "\$ROOT_DIR"/);
    expect(installer).toContain('--workspaces=false');
    expect(installer).toContain('--omit=peer');
    expect(installer).toContain('--ignore-scripts');
    expect(installer).toContain('--no-save');
    expect(installer).toContain('--package-lock=false');
    expect(installer).not.toContain('npm ci');

    for (const { file, job, renderStep } of RENDER_WORKFLOWS) {
      const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
      const steps = workflow?.jobs?.[job]?.steps;
      expect(Array.isArray(steps), `${file} is missing jobs.${job}.steps`).toBe(true);

      const installIndex = steps.findIndex((step: { name?: string }) =>
        step.name === 'Install article renderer runtime dependencies',
      );
      const renderIndex = steps.findIndex((step: { name?: string }) => renderStep.test(step.name ?? ''));
      expect(installIndex, `${file} does not install renderer runtime dependencies`).toBeGreaterThanOrEqual(0);
      expect(renderIndex, `${file} has no expected renderer step`).toBeGreaterThanOrEqual(0);
      expect(installIndex, `${file} must install dependencies before rendering`).toBeLessThan(renderIndex);
      expect(steps[installIndex].run).toContain(`bash ${RUNTIME_DEPS_INSTALLER}`);
    }
  });
});

describe('Audit del corpus pubblico', () => {
  it('avvia Node con un checkout sparse e senza preparare il renderer', () => {
    const file = '.github/workflows/audit-article-corpus-drift.yml';
    const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    const steps = workflow.jobs.audit.steps;
    const checkout = steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(checkout?.with?.['sparse-checkout']).toContain('/scripts/audit-article-corpus-drift.mjs');
    const commands = steps.flatMap((step: { run?: string }) => step.run ?? []).join('\n');
    expect(commands).toContain('node scripts/audit-article-corpus-drift.mjs');
    expect(commands).not.toMatch(/install-article-renderer|load-rc-env|publish-article-fast/);
  });
});

describe('rerender-article-hubs entrypoint budget', () => {
  it('covers the side-effecting fan-out, wrapper retries and post-render cleanup', () => {
    const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, HUB_WORKFLOW), 'utf8'));
    const steps = workflow?.jobs?.rerender?.steps;
    const jobTimeoutMinutes = Number(workflow?.jobs?.rerender?.['timeout-minutes']);
    const renderStep = steps?.find((step: { name?: string }) => /^Rerender .* hubs$/.test(step.name ?? ''));
    const shellAssetsStep = steps?.find((step: { name?: string }) =>
      step.name === 'Ensure the static shell scripts are on the CDN',
    );
    const entrypointTimeoutSeconds = Number(renderStep?.env?.PINNED_TSX_ENTRYPOINT_TIMEOUT_SECONDS);
    const jobTimeoutSeconds = jobTimeoutMinutes * 60;
    const runner = fs.readFileSync(path.join(ROOT, PINNED_TSX_RUNNER), 'utf8');
    const shellNumber = (name: string) => {
      const value = runner.match(new RegExp(`^readonly ${name}=([0-9]+)$`, 'm'))?.[1];
      if (!value) throw new Error(`${PINNED_TSX_RUNNER} is missing numeric ${name}`);
      return Number(value);
    };
    const retryDelays = runner.match(/^readonly RETRY_DELAYS_SECONDS=\(([^)]+)\)$/m)?.[1]
      ?.trim()
      .split(/\s+/)
      .map(Number);
    if (!retryDelays?.length || retryDelays.some((delay) => !Number.isFinite(delay))) {
      throw new Error(`${PINNED_TSX_RUNNER} is missing numeric retry delays`);
    }
    const wrapperWorstCaseSeconds = (
      shellNumber('MAX_ATTEMPTS') * (shellNumber('ATTEMPT_TIMEOUT_SECONDS') + shellNumber('KILL_AFTER_SECONDS'))
      + retryDelays.reduce((total, delay) => total + delay, 0)
      + entrypointTimeoutSeconds
      + shellNumber('KILL_AFTER_SECONDS')
    );
    const setupAndCleanupReserveSeconds = 10 * 60;

    expect(jobTimeoutMinutes).toBe(60);
    expect(entrypointTimeoutSeconds).toBe(2400);
    expect(entrypointTimeoutSeconds).toBeGreaterThan(0);
    expect(entrypointTimeoutSeconds).toBeLessThan(jobTimeoutSeconds);
    expect(jobTimeoutSeconds).toBeGreaterThanOrEqual(wrapperWorstCaseSeconds + setupAndCleanupReserveSeconds);
    expect(shellAssetsStep?.env?.PINNED_TSX_ENTRYPOINT_TIMEOUT_SECONDS).toBeUndefined();
  });
});

describe('rerender-article-hubs deployment ordering', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, HUB_WORKFLOW), 'utf8'));
  const plan = workflow?.jobs?.plan;
  const compute = plan?.steps?.find((step: { id?: string }) => step.id === 'compute');
  const rerenderSteps = workflow?.jobs?.rerender?.steps ?? [];
  const shellAssets = rerenderSteps.find(
    (step: { id?: string; name?: string }) => step.name === 'Ensure the static shell scripts are on the CDN',
  );
  const summary = rerenderSteps.find((step: { name?: string }) => step.name === 'Summary');
  const publisher = YAML.parse(fs.readFileSync(path.join(ROOT, PUBLISH_WORKFLOW), 'utf8'));
  const watchdog = publisher?.jobs?.['runtime-watchdog'];
  const dispatch = watchdog?.steps?.find(
    (step: { name?: string }) => step.name === 'Dispatch article hub rerender after validated publish',
  );

  it('waits for a successful full deploy before a code-triggered fan-out', () => {
    expect(workflow?.on?.workflow_run?.workflows).toEqual(['Hydrated article parity']);
    expect(workflow?.on?.workflow_dispatch?.inputs?.published_deploy_head_sha?.type).toBe('string');

    const condition = String(plan?.if ?? '');
    expect(condition).toContain("github.event_name != 'push'");
    expect(plan?.outputs?.deferred).toBe('${{ steps.compute.outputs.deferred }}');
    expect(String(workflow?.jobs?.rerender?.if ?? '')).toContain("needs.plan.outputs.deferred != 'true'");
    expect(condition).toContain("github.event.workflow_run.name == 'Hydrated article parity'");
    expect(condition).toContain("github.event.workflow_run.conclusion == 'failure'");
    expect(dispatch?.if).toContain("needs.publish.result == 'success'");
    expect(dispatch?.if).toContain("needs.validate-dist.result == 'success'");
    expect(dispatch?.if).toContain("needs.validate-live.result == 'success'");
    expect(String(dispatch?.run ?? '')).toContain('gh workflow run rerender-article-hubs.yml');
    expect(String(dispatch?.run ?? '')).toContain('-f dry_run=false');
    expect(dispatch?.env?.PUBLISHED_DEPLOY_HEAD_SHA).toBe('${{ inputs.source_sha }}');
    expect(String(dispatch?.run ?? '')).toContain('-f published_deploy_head_sha="$PUBLISHED_DEPLOY_HEAD_SHA"');
  });

  it('defers a deploy completion that no longer represents the current main tip', () => {
    const run = String(compute?.run ?? '');
    expect(compute?.env?.GH_TOKEN).toBe('${{ github.token }}');
    expect(compute?.env?.PUBLISHED_DEPLOY_HEAD_SHA).toBe('${{ inputs.published_deploy_head_sha }}');
    expect(run).toContain('gh api "repos/${GITHUB_REPOSITORY}/commits/main"');
    expect(run).toContain('$PUBLISHED_DEPLOY_HEAD_SHA');
    expect(run).toContain("echo 'deferred=true' >> \"$GITHUB_OUTPUT\"");
    expect(run).toContain("echo 'sections=[\"frontaliere\",\"svizzera\"]' >> \"$GITHUB_OUTPUT\"");
  });

  it('defers only a confirmed stale shell race on automatic pre-deploy replays', () => {
    expect(shellAssets?.id).toBe('ensure_shell_assets');
    const deferExpression = String(shellAssets?.env?.DEFER_STALE_STABLE_ALIAS ?? '');
    expect(deferExpression).toContain("github.event_name == 'repository_dispatch'");
    expect(deferExpression).not.toContain("github.event_name == 'workflow_run'");
    expect(deferExpression).toContain("inputs.recovery_request_id != ''");

    for (const name of [
      'Probe shard access (${{ matrix.section }})',
      'Acquire article chunk section lock',
      'Rerender ${{ matrix.section }} hubs',
      'Publish + commit the topic-hub sitemap',
      'Purge the edge for the hub landings',
      'Resolve open issue on green',
    ]) {
      const step = rerenderSteps.find((candidate: { name?: string }) => candidate.name === name);
      expect(String(step?.if ?? ''), `${name} must stop after a deferred shell preflight`).toContain(
        "steps.ensure_shell_assets.outputs.deferred != 'true'",
      );
    }
    expect(summary?.env?.SHELL_ASSET_DEFERRED).toContain('steps.ensure_shell_assets.outputs.deferred');
    expect(String(summary?.run ?? '')).toContain('shell asset gate deferred');
  });

  it('re-arms one bounded current-main deploy after a stale deferral', () => {
    expectStaleDeployRearm(workflow, 'hub');
  });
});

describe('rerender-article-corpus deployment ordering', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, WORKFLOW), 'utf8'));
  const plan = workflow?.jobs?.plan;
  const compute = plan?.steps?.find((step: { id?: string }) => step.id === 'compute');
  const publisher = YAML.parse(fs.readFileSync(path.join(ROOT, PUBLISH_WORKFLOW), 'utf8'));
  const watchdog = publisher?.jobs?.['runtime-watchdog'];
  const dispatch = watchdog?.steps?.find(
    (step: { name?: string }) => step.name === 'Dispatch article corpus rerender after validated publish',
  );

  it('waits for a successful full deploy before a code-triggered fan-out', () => {
    expect(workflow?.on?.workflow_dispatch?.inputs?.published_deploy_head_sha?.type).toBe('string');
    expect(String(plan?.if ?? '')).toContain("github.event_name != 'push'");
    expect(plan?.outputs?.deferred).toBe('${{ steps.compute.outputs.deferred }}');
    expect(String(workflow?.jobs?.rerender?.if ?? '')).toContain("needs.plan.outputs.deferred != 'true'");
    expect(dispatch?.if).toContain("needs.publish.result == 'success'");
    expect(dispatch?.if).toContain("needs.validate-dist.result == 'success'");
    expect(dispatch?.if).toContain("needs.validate-live.result == 'success'");
    expect(String(dispatch?.run ?? '')).toContain('gh workflow run rerender-article-corpus.yml');
    expect(String(dispatch?.run ?? '')).toContain('-f dry_run=false');
    expect(dispatch?.env?.PUBLISHED_DEPLOY_HEAD_SHA).toBe('${{ inputs.source_sha }}');
    expect(String(dispatch?.run ?? '')).toContain('-f published_deploy_head_sha="$PUBLISHED_DEPLOY_HEAD_SHA"');
  });

  it('defers an attested deploy completion that no longer represents the current main tip', () => {
    const run = String(compute?.run ?? '');
    expect(compute?.env?.GH_TOKEN).toBe('${{ github.token }}');
    expect(compute?.env?.PUBLISHED_DEPLOY_HEAD_SHA).toBe('${{ inputs.published_deploy_head_sha }}');
    expect(run).toContain('gh api "repos/${GITHUB_REPOSITORY}/commits/main"');
    expect(run).toContain('$PUBLISHED_DEPLOY_HEAD_SHA');
    expect(run).toContain("echo 'deferred=true' >> \"$GITHUB_OUTPUT\"");
    expect(run).toContain("echo 'sections=[\"frontaliere\",\"svizzera\"]' >> \"$GITHUB_OUTPUT\"");
  });

  it('re-arms one bounded current-main deploy after a stale deferral', () => {
    expectStaleDeployRearm(workflow, 'corpus');
  });
});
