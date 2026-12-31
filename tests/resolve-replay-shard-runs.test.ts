import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// scripts/ci/resolve-replay-shard-runs.sh: all locale payloads now live on the
// deploy-publish run that published them. For IT that includes the Pages,
// sitemap/page/section manifests, and six post-push validation tars; en/de/fr
// retain their locale-dist artifacts on the same publisher run.

const SCRIPT = resolve('scripts/ci/resolve-replay-shard-runs.sh');
const SCRIPT_TEXT = readFileSync(SCRIPT, 'utf8');
const LOCAL_REVALIDATE = readFileSync(resolve('scripts/ci/revalidate-dist-locally.sh'), 'utf8');
const SECTION_REHYDRATE = readFileSync(resolve('scripts/lib/rehydrate-section-shards.sh'), 'utf8');
const REHYDRATE_PROVENANCE = readFileSync(resolve('scripts/lib/rehydrate-provenance.sh'), 'utf8');
const FULL_PUBLISHED_AUDIT = readFileSync(resolve('.github/workflows/audit-published-dist-full.yml'), 'utf8');
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

interface Fixture { runs: Array<{ id: string; title: string }>; artifacts: Record<string, string[]> }

function run(fx: Fixture, allowMixed = 'false'): { status: number; out: string; env: string } {
  const root = mkdtempSync(join(tmpdir(), 'resolve-replay-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, 'runs.json'), JSON.stringify(fx.runs.map((r) => ({ databaseId: Number(r.id), displayTitle: r.title }))));
  for (const [id, names] of Object.entries(fx.artifacts)) {
    writeFileSync(join(root, `art-${id}.json`), JSON.stringify({ artifacts: names.map((name) => ({ name, expired: name.endsWith(':expired') })).map((a) => ({ ...a, name: a.name.replace(':expired', '') })) }));
  }
  // Fake gh: `run list` prints the fixture runs; `api …/runs/<id>/artifacts`
  // applies the caller's --jq filter to the fixture artifacts with real jq.
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash
case "$1" in
  run) cat "${root}/runs.json" ;;
  api)
    id=$(sed -E 's#.*/runs/([0-9]+)/artifacts.*#\\1#' <<< "$2")
    f="${root}/art-$id.json"; [ -f "$f" ] || f=/dev/null
    jq -r "$4" < <(cat "$f" 2>/dev/null || echo '{"artifacts":[]}') ;;
esac
`, { mode: 0o755 });
  const envFile = join(root, 'github-env');
  writeFileSync(envFile, '');
  try {
    const out = execFileSync('bash', [SCRIPT], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_RUN_ID: '100', GH_REPO: 'o/r', ALLOW_MIXED: allowMixed, GITHUB_ENV: envFile },
    });
    return { status: 0, out, env: readFileSync(envFile, 'utf8') };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}`, env: readFileSync(envFile, 'utf8') };
  }
}

const build = ['jobs-master-100'];
const locales = (rid: string) => ['en', 'de', 'fr'].map((l) => `locale-dist-${l}-${rid}`);
const itArtifacts = (rid: string) => [
  'github-pages',
  `sitemaps-${rid}`,
  `sitemap-page-manifest-it-${rid}`,
  `section-page-manifest-it-${rid}`,
  ...Array.from({ length: 6 }, (_, index) => `shard-batch-${index + 1}-dist-it-${rid}`),
];
const retriedItArtifacts = (rid: string) => itArtifacts(rid).map((name) => name.startsWith('shard-batch-') ? `${name}-retry-3` : name);

describe('resolve-replay-shard-runs.sh', () => {
  it('picks the publish run that HOLDS the artifacts, whatever its conclusion', () => {
    const r = run({
      runs: [
        { id: '300', title: 'Publish Pages build 100 @ abc' }, // receipt-only success
        { id: '200', title: 'Publish Pages build 100 @ abc' }, // the cancelled one that published
        { id: '150', title: 'Publish Pages build 99 @ def' },
      ],
      artifacts: { 100: build, 300: [], 200: [...itArtifacts('200'), ...locales('200')], 150: [...itArtifacts('150'), ...locales('150')] },
    });
    expect(r.status, r.out).toBe(0);
    expect(r.env.trim().split('\n')).toEqual([
      'SHARD_ARTIFACT_RUN_ID_IT=200',
      'SHARD_ARTIFACT_RUN_ID_EN=200',
      'SHARD_ARTIFACT_RUN_ID_DE=200',
      'SHARD_ARTIFACT_RUN_ID_FR=200',
    ]);
  });

  it('recognizes a successful retry upload under its attempt-scoped artifact name', () => {
    const r = run({
      runs: [{ id: '200', title: 'Publish Pages build 100 @ abc' }],
      artifacts: { 100: build, 200: [...retriedItArtifacts('200'), ...locales('200')] },
    });
    expect(r.status, r.out).toBe(0);
    expect(r.env).toContain('SHARD_ARTIFACT_RUN_ID_IT=200');
  });

  it('refuses an incoherent replay when the build artifacts expired', () => {
    const r = run({
      runs: [{ id: '200', title: 'Publish Pages build 100 @ abc' }],
      artifacts: {
        100: ['jobs-master-100:expired'],
        200: [...itArtifacts('200'), ...locales('200')].map((name) => `${name}:expired`),
      },
    });
    expect(r.status).toBe(1);
    expect(r.out).toContain('jobs-master-100 scaduto o assente');
    expect(r.out).toContain('IT github-pages/sitemaps/page-manifest/section-batch artifacts assenti');
    expect(r.out).toContain('locale-dist-en-* assente/scaduto');
    expect(r.out).toContain('::error::replay incoerente per il build 100');
  });

  it('lets an explicit allow_mixed_shards replay proceed, saying what it audits', () => {
    const r = run({ runs: [], artifacts: { 100: build } }, 'true');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('::warning::allow_mixed_shards=true');
    expect(r.env).toBe('');
  });
});

describe('local dist revalidation artifact handoff', () => {
  it('resolves the publisher artifacts from the source build and rehydrates with per-locale run ids', () => {
    expect(LOCAL_REVALIDATE).toContain('scripts/ci/resolve-replay-shard-runs.sh');
    expect(LOCAL_REVALIDATE).toContain('GITHUB_ENV="$ARTIFACT_RUNS_ENV"');
    expect(LOCAL_REVALIDATE).toContain('gh run download "$IT_ARTIFACT_RUN_ID"');
    expect(LOCAL_REVALIDATE).toContain('export SHARD_ARTIFACT_RUN_ID_IT SHARD_ARTIFACT_RUN_ID_EN SHARD_ARTIFACT_RUN_ID_DE SHARD_ARTIFACT_RUN_ID_FR');
    expect(LOCAL_REVALIDATE).not.toMatch(/gh run download "\$RUN_ID"[^\n]*--name github-pages/);
  });

  it('accepts only canonical or attempt-scoped retry shard batches in every replay selector', () => {
    expect(SCRIPT_TEXT).toContain('(-retry-[1-9][0-9]*)?');
    expect(LOCAL_REVALIDATE).toContain('grep -Exq "shard-batch-$batch-dist-$loc-$rid(-retry-[1-9][0-9]*)?"');
    expect(FULL_PUBLISHED_AUDIT).toContain('has_batch_name "$publisher_names" "$batch" "$locale" "$publisher_id"');
    expect(FULL_PUBLISHED_AUDIT).toContain('(-retry-[1-9][0-9]*)?');
  });

  it('uses the selected publisher run for IT section batches while retaining source-run fallback', () => {
    expect(SECTION_REHYDRATE).toContain('artifact_run_id="$(rehydrate_artifact_run_id "$loc")"');
    expect(SECTION_REHYDRATE).toContain('shard-batch-$batch-dist-$loc-$artifact_run_id');
    expect(REHYDRATE_PROVENANCE).toContain('"${!var:-${SHARD_ARTIFACT_RUN_ID:-$DEPLOY_RUN_ID}}"');
  });

  it('stops before the completeness gate when section rehydrate fails', () => {
    const sectionInvocation = LOCAL_REVALIDATE.indexOf(
      '( cd "$STAGE" && bash "$REPO_ROOT/scripts/lib/rehydrate-section-shards.sh" )',
    );
    const sectionStatus = LOCAL_REVALIDATE.indexOf('SECTION_RC=${PIPESTATUS[0]}', sectionInvocation);
    const gate = LOCAL_REVALIDATE.indexOf('# ── The gate', sectionStatus);

    expect(sectionInvocation).toBeGreaterThan(-1);
    expect(sectionStatus).toBeGreaterThan(sectionInvocation);
    expect(gate).toBeGreaterThan(sectionStatus);
    expect(LOCAL_REVALIDATE.slice(sectionStatus, gate)).toContain(
      'if [ "$SECTION_RC" -ne 0 ]; then',
    );
  });
});
