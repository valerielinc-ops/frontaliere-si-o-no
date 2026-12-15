import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

type Step = { id?: string; name?: string; run?: string; uses?: string; if?: string; env?: Record<string, string>;
  'continue-on-error'?: boolean };
type Job = { needs?: string | string[]; permissions?: Record<string, string>; outputs?: Record<string, string>;
  environment?: { name: string }; concurrency?: Record<string, unknown>; steps: Step[] };
const path = new URL('../.github/workflows/deploy-publish.yml', import.meta.url);
const source = readFileSync(path, 'utf8');
const { jobs } = parse(source) as { jobs: Record<string, Job> };
const step = (job: Job, key: string) => {
  const found = job.steps.find(({ id, name }) => id === key || name === key);
  if (!found) throw new Error(`Missing workflow step ${key}`);
  return found;
};
const resolver = 'needs.resolve-publish-plan.outputs.editorial_marker_transport';
const protectedMode = `${resolver} == 'protected-oidc-v1'`;
const legacy = `${resolver} != 'protected-oidc-v1'`;
const marker = 'verify-excluded-articolisvizzera-marker';
const it = jobs['finalize-it-publish'];
const nonIt = jobs['publish-nonit-shards'];
const pages = jobs.deploy;

test('protected Forgejo marker transport is opt-in by an explicit repository variable and validated before publication work', () => {
  expect(jobs['resolve-publish-plan'].outputs?.editorial_marker_transport)
    .toBe("${{ vars.EDITORIAL_MARKER_TRANSPORT == 'protected-oidc-v1' && 'protected-oidc-v1' || 'legacy' }}");
  // The variable is read in exactly the two places that decide the mode: the
  // resolver output and the configuration validation guard.
  expect(source.match(/vars\.EDITORIAL_MARKER_TRANSPORT/g)).toHaveLength(2);
  const config = step(jobs['resolve-publish-plan'], 'Validate protected marker configuration before publication work');
  expect(config.if).toBe("${{ vars.EDITORIAL_MARKER_TRANSPORT == 'protected-oidc-v1' }}");
  expect(config.env?.EDITORIAL_MARKER_TARGETS).toBe('${{ secrets.EDITORIAL_MARKER_TARGETS }}');
  expect(config.env?.EDITORIAL_MARKER_PUBLIC_KEYS).toBe('${{ vars.EDITORIAL_MARKER_PUBLIC_KEYS }}');
  expect(config.run).toContain('--configuration-only');
  expect(jobs['resolve-publish-plan'].steps.indexOf(config))
    .toBeLessThan(jobs['resolve-publish-plan'].steps.indexOf(step(jobs['resolve-publish-plan'], 'Read source matrix jobs')));
  expect(Object.entries(jobs).filter(([, job]) => job.permissions?.['id-token'] === 'write').map(([id]) => id))
    .toEqual(['finalize-it-publish', 'publish-nonit-shards', 'deploy']);
  for (const [job, key] of [[it, 'Verify excluded articolisvizzera IT marker'], [nonIt, marker]] as const) {
    expect(job.needs).toContain('resolve-publish-plan');
    const current = step(job, key);
    expect(current.if).toContain(protectedMode);
    if (job === nonIt) expect(current.if).toContain("matrix.locale != 'it'");
    expect(current.env?.EDITORIAL_MARKER_PUBLIC_KEYS).toBe('${{ vars.EDITORIAL_MARKER_PUBLIC_KEYS }}');
    expect(current.env?.EDITORIAL_MARKER_TARGETS).toBe('${{ secrets.EDITORIAL_MARKER_TARGETS }}');
    expect(current.env?.SOURCE_RUN_ATTEMPT).toContain('needs.resolve-publish-plan.outputs.source_run_attempt');
    expect(current.env?.SHARD_ARTICOLISVIZZERA_IT_DEPLOY_KEY).toBeUndefined();
    expect(current.run).toContain('verify-editorial-marker-in-publisher.ts');
    expect(current.run).not.toContain('heartbeat-section-shard.sh articolisvizzera');
  }
});

test('the article shard pause is read once, fail closed, and published as a plan output', () => {
  const plan = jobs['resolve-publish-plan'];
  const read = step(plan, 'article-shard-pause');
  expect(plan.outputs?.legacy_article_shard_writes_paused).toBe('${{ steps.article-shard-pause.outputs.paused }}');
  expect(read.run).toContain('scripts/ci/lib/corpus-account-pause.mjs --legacy-article-shard-writes');
  const tmp = mkdtempSync(join(tmpdir(), 'publisher-article-pause-'));
  try {
    const output = join(tmp, 'output');
    for (const [value, status, written] of [['true', 0, 'paused=true\n'], ['false', 0, 'paused=false\n'], ['maybe', 1, '']] as const) {
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-c', `node() { printf '%s\\n' "$FIXTURE_PAUSE"; }\n${read.run}`], {
        env: { ...process.env, FIXTURE_PAUSE: value, GITHUB_OUTPUT: output }, encoding: 'utf8',
      });
      expect(result.status).toBe(status);
      expect(readFileSync(output, 'utf8')).toBe(written);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('with the article shard writes paused the legacy transport records an explicit state, touches no GitHub shard and the tail accepts only that state', () => {
  const pausedExpr = '${{ needs.resolve-publish-plan.outputs.legacy_article_shard_writes_paused }}';
  const stateIt = step(it, 'article-shard-state-it');
  const stateNonIt = step(nonIt, 'article-shard-state-nonit');
  const requireStep = step(nonIt, 'require-excluded-articolisvizzera-marker');
  for (const state of [stateIt, stateNonIt]) {
    expect(state.if).toContain(legacy);
    expect(state.if).toContain("vars.ARTICOLISVIZZERA_BUILD_EMIT_SKIP != 'false'");
    expect(state.env?.LEGACY_ARTICLE_SHARD_WRITES_PAUSED).toBe(pausedExpr);
    expect(Object.keys(state.env ?? {}).filter((key) => key.startsWith('SHARD_') || key === 'GH_TOKEN')).toEqual([]);
    // No access path to a GitHub shard: no script, no node, no git, no gh.
    expect(state.run).not.toMatch(/heartbeat-section-shard|shard-git-helpers|with-shard-writer-lock|\bgit\b|\bgh\b|\bnode\b/);
    expect(state['continue-on-error']).toBeUndefined();
  }
  expect(stateNonIt.if).toContain("matrix.locale != 'it'");
  expect(nonIt.steps.indexOf(stateNonIt))
    .toBeLessThan(nonIt.steps.indexOf(step(nonIt, 'Recheck durable locale receipt before shard side effects')));
  expect(requireStep.env?.ARTICLE_SHARD_STATE)
    .toContain("steps.article-shard-state-nonit.outputs.articolisvizzera_shard_state || 'none'");
  expect(source).not.toContain('heartbeat-section-shard.sh articolisvizzera');

  const tmp = mkdtempSync(join(tmpdir(), 'publisher-article-state-'));
  try {
    const output = join(tmp, 'output');
    for (const state of [stateIt, stateNonIt]) {
      for (const [paused, status, written] of [
        ['true', 0, 'articolisvizzera_shard_state=paused\n'],
        ['false', 1, ''],
        ['', 1, ''],
      ] as const) {
        writeFileSync(output, '');
        const result = spawnSync('bash', ['-c', state.run!], {
          env: { ...process.env, LEGACY_ARTICLE_SHARD_WRITES_PAUSED: paused, GITHUB_OUTPUT: output, BUILD_LOCALE: 'en' },
          encoding: 'utf8',
        });
        expect(result.status, `${state.id}/${paused}`).toBe(status);
        expect(readFileSync(output, 'utf8')).toBe(written);
      }
    }
    // Require step: protected proof or the explicit paused state are the only
    // ways to a green tail; an empty or failed state stays red.
    for (const [skip, verified, shardState, status] of [
      ['true', 'true', 'none', 0], ['true', 'false', 'paused', 0],
      ['true', 'false', 'none', 1], ['true', 'false', '', 1], ['true', 'false', 'written', 1],
      ['false', 'false', 'none', 0],
    ] as const) {
      const result = spawnSync('bash', ['-c', requireStep.run!], {
        env: { ...process.env, ARTICOLISVIZZERA_BUILD_EMIT_SKIP: skip, MARKER_VERIFIED: verified, ARTICLE_SHARD_STATE: shardState },
        encoding: 'utf8',
      });
      expect(result.status, `${skip}/${verified}/${shardState}`).toBe(status);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the post-publish dispatch of the article rerender writers is skipped while the article shard writes are paused', () => {
  const watchdog = jobs['runtime-watchdog'];
  expect(watchdog.needs).toContain('resolve-publish-plan');
  for (const name of ['Dispatch article hub rerender after validated publish', 'Dispatch article corpus rerender after validated publish']) {
    const dispatch = step(watchdog, name);
    expect(dispatch.if).toContain("needs.resolve-publish-plan.outputs.legacy_article_shard_writes_paused != 'true'");
    expect(dispatch.if).toContain("needs.publish.result == 'success'");
  }
  for (const name of ['Dispatch runtime reliability watchdog', 'Dispatch published dist audit']) {
    expect(step(watchdog, name).if ?? '').not.toContain('legacy_article_shard_writes_paused');
  }
});

test('non-IT marker verification fails before shard effects and never reports a held read as success', () => {
  const current = step(nonIt, marker);
  const requireStep = step(nonIt, 'require-excluded-articolisvizzera-marker');
  expect(requireStep.env?.ARTICOLISVIZZERA_BUILD_EMIT_SKIP).toContain(protectedMode);
  expect(requireStep.env?.MARKER_VERIFIED).toContain("outputs.articolisvizzera_marker_verified || 'false'");
  expect(current['continue-on-error']).toBeUndefined();
  expect(nonIt.steps.indexOf(current)).toBeLessThan(nonIt.steps.indexOf(step(nonIt, 'Recheck durable locale receipt before shard side effects')));
  const tmp = mkdtempSync(join(tmpdir(), 'publisher-mode-fixture-'));
  try {
    const output = join(tmp, 'output');
    const shell = `function node() { return "$FIXTURE_CLI_EXIT"; }
${current.run}`;
    for (const [exitCode, want] of [[0, 0], [42, 42]] as const) {
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-c', shell], {
        env: { ...process.env, FIXTURE_CLI_EXIT: String(exitCode),
          PUBLISHER_ROOT: tmp, GITHUB_OUTPUT: output, BUILD_LOCALE: 'en' },
        encoding: 'utf8',
      });
      expect(result.status).toBe(want);
      expect(readFileSync(output, 'utf8')).toBe(want ? '' : 'articolisvizzera_marker_verified=true\n');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('only the matching in-slot protected verification can release either Pages attempt', () => {
  expect(pages.environment?.name).toBe('github-pages');
  expect(pages.concurrency?.group).toContain('pages-deploy');
  for (const [verifyId, deployId] of [
    ['editorial-marker-before-pages', 'deployment_first'], ['editorial-marker-before-pages-retry', 'deployment'],
  ] as const) {
    const verify = step(pages, verifyId);
    const deploy = step(pages, deployId);
    expect(pages.steps.indexOf(deploy) - pages.steps.indexOf(verify)).toBe(1);
    expect(verify.if).toContain(protectedMode);
    expect(verify.if).toContain("steps.pages-receipt.outputs.pages_deployed != 'true'");
    expect(verify.env?.SOURCE_RUN_ATTEMPT).toContain('needs.resolve-publish-plan.outputs.source_run_attempt');
    expect(verify.run).toContain('verify-editorial-marker-in-publisher.ts');
    expect(deploy.if).toContain(legacy);
    expect(deploy.if).toContain(`steps.${verifyId}.outcome == 'success'`);
    expect(deploy.uses).toBe('actions/deploy-pages@v5');
  }
  expect(pages.steps.indexOf(step(pages, 'Wait for previous Pages deployment to finish')))
    .toBeLessThan(pages.steps.indexOf(step(pages, 'editorial-marker-before-pages-retry')));
  expect(step(pages, 'Require successful GitHub Pages deployment').if).toContain("steps.deployment.outcome != 'success'");
});

test('proof failure cannot reach protected Pages reset writes and healthy preflight is read-only', () => {
  const reset = step(pages, 'pages-reset');
  expect(reset.name).toBe('Reset Pages errored state (only if stuck)');
  expect(step(pages, 'editorial-marker-before-pages').if).toContain("steps.pages-reset.outcome == 'success'");
  expect(step(pages, 'deployment_first').if).toContain(`${legacy} || (steps.pages-generation-fence.outcome == 'success' && steps.pages-reset.outcome == 'success'`);
  expect(step(pages, 'deployment').if).toContain("steps.deployment_first.outcome == 'failure'");
  expect(reset.env?.EDITORIAL_MARKER_TRANSPORT).toContain(resolver);
  const verify = step(pages, 'editorial-marker-before-pages');
  for (const key of ['SOURCE_RUN_ID', 'SOURCE_RUN_ATTEMPT', 'SOURCE_SHA', 'DEPLOY_BUILD_ID'] as const) {
    expect(reset.env?.[key]).toBe(verify.env?.[key]);
  }
  expect(pages.steps.indexOf(reset)).toBeLessThan(pages.steps.indexOf(verify));
  const stub = [
    'verify_count=0',
    'gh() {',
    '  if [ "${2:-}" = -X ]; then',
    '    echo "mutation $3" >> "$FIXTURE_EVENTS";',
    '    [ "$3" != POST ] || [ "$FIXTURE_FAIL_POST" != 1 ]; return;',
    '  fi',
    '  if grep -q "mutation POST" "$FIXTURE_EVENTS"; then echo "$FIXTURE_AFTER_POST"; else echo "$FIXTURE_PAGES_STATUS"; fi',
    '}',
    'node() {',
    '  verify_count=$((verify_count + 1)); echo "verification $verify_count" >> "$FIXTURE_EVENTS";',
    '  [ "$verify_count" != "$FIXTURE_FAIL_PROOF" ];',
    '}',
    'sleep() { :; }',
  ].join('\n');
  const tmp = mkdtempSync(join(tmpdir(), 'publisher-pages-reset-'));
  const events = join(tmp, 'events');
  try {
    for (const [mode, status, afterPost, failProof, failPost, expected, exitCode] of [
      ['protected-oidc-v1', 'errored', 'built', 1, 0, ['verification 1'], 1],
      ['protected-oidc-v1', 'errored', 'errored', 0, 0, ['verification 1', 'mutation POST'], 1],
      ['protected-oidc-v1', 'errored', '?', 0, 0, ['verification 1', 'mutation POST'], 1],
      ['protected-oidc-v1', 'errored', 'built', 0, 1, ['verification 1', 'mutation POST'], 1],
      ['protected-oidc-v1', 'errored', 'built', 0, 0, ['verification 1', 'mutation POST'], 0],
      ['protected-oidc-v1', 'built', 'built', 1, 0, [], 0],
      ['legacy', 'errored', 'errored', 1, 0, ['mutation POST', 'mutation PUT', 'mutation PUT'], 0],
    ] as const) {
      writeFileSync(events, '');
      const result = spawnSync('bash', ['-c', `${stub}\n${reset.run}`], {
        env: { ...process.env, GITHUB_REPOSITORY: 'test-org/test-repo', EDITORIAL_MARKER_TRANSPORT: mode,
          FIXTURE_PAGES_STATUS: status, FIXTURE_AFTER_POST: afterPost, FIXTURE_FAIL_PROOF: String(failProof),
          FIXTURE_FAIL_POST: String(failPost), FIXTURE_EVENTS: events },
        encoding: 'utf8',
      });
      expect(result.status).toBe(exitCode);
      expect(readFileSync(events, 'utf8').trim().split('\n').filter(Boolean)).toEqual(expected);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test('protected mode holds before every Pages effect until CDN callers participate in the shared fence', () => {
  const fence = step(pages, 'pages-generation-fence');
  expect(fence.if).toContain(protectedMode);
  expect(fence.run).toContain('exit 1');
  for (const key of ['pages-reset', 'deployment_first', 'deployment']) {
    const effect = step(pages, key);
    expect(pages.steps.indexOf(fence)).toBeLessThan(pages.steps.indexOf(effect));
    expect(effect.if).toContain(legacy);
    expect(effect.if).toContain("steps.pages-generation-fence.outcome == 'success'");
  }
});


test('all protected CDN prep calls use one fenced entry point and retain the legacy command', () => {
  const early = jobs['publish-it-cdn'];
  for (const [job, id, mode] of [[early, 'cdn-push-early', 'early'], [early, 'cdn-push-early-retry', 'early'],
    [it, 'deploy-prep-it', 'it-finalizer']] as const) {
    const prepare = step(job, id);
    expect(prepare.env?.EDITORIAL_MARKER_TRANSPORT).toContain(resolver);
    expect(prepare.env?.EXPECTED_SOURCE_RUN_ID).toContain('inputs.source_run_id');
    expect(prepare.env?.EXPECTED_SOURCE_RUN_ATTEMPT).toContain('needs.resolve-publish-plan.outputs.source_run_attempt');
    expect(prepare.env?.EXPECTED_SOURCE_SHA).toContain('inputs.source_sha');
    expect(prepare.run).toContain(`node scripts/ci/fenced-editorial-cdn-prep.mjs ${mode}`);
    expect(prepare.run).toContain('else\n  bash scripts/lib/deploy-it-pages-prep.sh\nfi');
  }
});
