import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { loadArticleLinkIndex, resetArticleLinkIndexForTests } from '../build-plugins/shared/publishedArticleLinkIndex';

const scriptDir = 'scripts/ci/article-mirror';

afterEach(() => {
  vi.unstubAllEnvs();
  resetArticleLinkIndexForTests();
});

describe('official deploy article mirror', () => {
  it('runs approval and extraction regressions in the required test suite', () => {
    for (const [file, args] of [
      ['python3', ['-B', `${scriptDir}/materialize_test.py`]],
      [process.execPath, ['--import', 'tsx', '--test', `${scriptDir}/preflight.test.mjs`]],
    ] as const) {
      const result = spawnSync(file, args, { encoding: 'utf8', timeout: 20_000 });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }
  });

  it('rejects a broken required mirror instead of falling back to the network', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'article-mirror-test-'));
    try {
      vi.stubEnv('ARTICLE_LINKS_REQUIRED', '1');
      vi.stubEnv('ARTICLE_LINKS_API_DIR', dir);
      await expect(loadArticleLinkIndex()).rejects.toThrow('Required article link mirror failed verification');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('freezes mode and artifact identity in prep for every shard retry', () => {
    const workflow = parse(readFileSync('.github/workflows/deploy.yml', 'utf8'));
    const prep = workflow.jobs.prep;
    const build = workflow.jobs['build-locale'];
    expect(prep.outputs.article_mirror_mode).toBe('${{ steps.article_mirror_mode.outputs.mode }}');
    expect(prep.outputs.article_mirror_artifact_id).toBe('${{ steps.retry_upload_article_mirror.outputs.artifact-id || steps.upload_article_mirror.outputs.artifact-id }}');
    const upload = prep.steps.find((step: { id?: string }) => step.id === 'upload_article_mirror');
    expect(upload.if).toBe("steps.article_mirror_mode.outputs.mode == 'mirror'");
    expect(upload.with.name).toBe('article-link-mirror-${{ github.run_attempt }}');
    expect(upload.with.overwrite).toBe(false);
    const retry = prep.steps.find((step: { id?: string }) => step.id === 'retry_upload_article_mirror');
    expect(retry.if).toBe("(steps.article_mirror_mode.outputs.mode == 'mirror') && steps.upload_article_mirror.outcome == 'failure'");
    expect(retry.with).toEqual(upload.with);
    const requireUpload = prep.steps.find((step: { name?: string }) => step.name === 'Require successful article-link mirror upload');
    expect(requireUpload.env.ARTICLE_MIRROR_ARTIFACT_ID).toBe(prep.outputs.article_mirror_artifact_id);
    expect(spawnSync('bash', ['-c', requireUpload.run], { env: { ...process.env, ARTICLE_MIRROR_ARTIFACT_ID: '' } }).status).toBe(1);

    const rejectMissing = build.steps.find((step: { name?: string }) => step.name === 'Require frozen prep article-link mode');
    expect(rejectMissing.env.ARTICLE_MIRROR_MODE).toBe('${{ needs.prep.outputs.article_mirror_mode }}');
    for (const mode of ['legacy', 'mirror', '', 'unrecognized']) {
      const result = spawnSync('bash', ['-c', rejectMissing.run], {
        env: { ...process.env, ARTICLE_MIRROR_MODE: mode },
      });
      expect(result.status).toBe(mode === 'legacy' || mode === 'mirror' ? 0 : 1);
    }

    const verifyId = build.steps.find((step: { name?: string }) => step.name === 'Require prep article mirror artifact ID');
    for (const id of ['12345', '', '*', '1,2']) {
      const result = spawnSync('bash', ['-c', verifyId.run], {
        env: { ...process.env, ARTICLE_MIRROR_ARTIFACT_ID: id },
      });
      expect(result.status).toBe(id === '12345' ? 0 : 1);
    }

    const download = build.steps.find((step: { name?: string }) => step.name === 'Download same-run article-link mirror');
    expect(download.if).toBe("needs.prep.outputs.article_mirror_mode == 'mirror'");
    expect(download.with['artifact-ids']).toBe('${{ needs.prep.outputs.article_mirror_artifact_id }}');
    expect(download.with.name).toBeUndefined();
    expect(JSON.stringify(build)).not.toContain('vars.ARTICLE_LINKS_FORGEJO_ENABLED');
    expect(build.steps.find((step: { id?: string }) => step.id === 'build_step').env.ARTICLE_LINKS_REQUIRED)
      .toBe("${{ needs.prep.outputs.article_mirror_mode == 'mirror' && '1' || '' }}");
  });
});
