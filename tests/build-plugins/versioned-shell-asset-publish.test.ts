import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { selectStaticShellAssetFilename } from '../../build-plugins/shared/staticShellAssetFilename';
import { shellAssetsFromStaticScripts } from '../../scripts/lib/cdn-shell-assets.mjs';

const read = (relativePath: string) => readFileSync(resolve(relativePath), 'utf8');

const mutableShellAssets = [
  ['gtag-init.js', 'gtag()'],
  ['gtag-init-aabbccddeeff.js', 'gtag()'],
  ['site-support.js', 'support()'],
  ['site-support-112233aabbcc.js', 'support()'],
  ['adsense-loader.js', 'ads()'],
  ['adsense-loader-123456abcdef.js', 'ads()'],
  ['partnerize-tag.js', 'partnerize()'],
  ['partnerize-tag-abcdef123456.js', 'partnerize()'],
  ['meta-pixel-base-code.js', 'pixel()'],
  ['meta-pixel-base-code-123abc456def.js', 'pixel()'],
  ['early-boot.js', 'boot()'],
] as const;

describe('fast-publish shell asset URLs', () => {
  it('selects immutable filenames only for the fast-renderer mode', () => {
    expect(selectStaticShellAssetFilename('site-support.js', 'site-support-112233aabbcc.js', false))
      .toBe('site-support.js');
    expect(selectStaticShellAssetFilename('site-support.js', 'site-support-112233aabbcc.js', true))
      .toBe('site-support-112233aabbcc.js');
  });

  it('omits mutable aliases from CDN readiness checks when fast HTML uses their hashed twins', () => {
    const all = shellAssetsFromStaticScripts([...mutableShellAssets]);
    const fast = shellAssetsFromStaticScripts([...mutableShellAssets], { excludeMutableAliases: true });
    const allKeys = all.map(({ key }) => key);
    const fastKeys = fast.map(({ key }) => key);

    for (const stem of ['gtag-init', 'site-support', 'adsense-loader', 'partnerize-tag', 'meta-pixel-base-code']) {
      expect(allKeys).toContain(`assets/${stem}.js`);
      expect(fastKeys).not.toContain(`assets/${stem}.js`);
      expect(fastKeys.some((key) => key.startsWith(`assets/${stem}-`))).toBe(true);
    }
    expect(fastKeys).toContain('assets/early-boot.js');
  });

  it('routes every mutable global shell URL through the mode-aware selector', () => {
    const constants = read('build-plugins/constants.ts');
    expect(constants).toContain("process.env.FAST_PUBLISH_VERSIONED_SHELL_ASSETS === 'true'");
    for (const [stable, versioned] of [
      ['GTAG_INIT_FILENAME', 'GTAG_INIT_VERSIONED_FILENAME'],
      ['AD_RECOVERY_FILENAME', 'AD_RECOVERY_VERSIONED_FILENAME'],
      ['ADSENSE_LOADER_FILENAME', 'ADSENSE_LOADER_VERSIONED_FILENAME'],
      ['PARTNERIZE_TAG_FILENAME', 'PARTNERIZE_TAG_VERSIONED_FILENAME'],
      ['META_PIXEL_LOADER_FILENAME', 'META_PIXEL_LOADER_VERSIONED_FILENAME'],
    ]) {
      expect(constants).toContain(`shellAssetFilename(${stable}, ${versioned})`);
    }

    const ensure = read('scripts/ci/ensure-cdn-shell-assets.mjs');
    expect(ensure).toContain("excludeMutableAliases: process.env.FAST_PUBLISH_VERSIONED_SHELL_ASSETS === 'true'");
  });

  it('enables content-addressed shell URLs for each fast HTML publisher', () => {
    const jobs = [
      ['.github/workflows/fast-publish-article.yml', 'fast-publish'],
      ['.github/workflows/rerender-article-corpus.yml', 'rerender'],
      ['.github/workflows/rerender-article-hubs.yml', 'rerender'],
    ] as const;

    for (const [workflowPath, jobName] of jobs) {
      const workflow = parse(read(workflowPath)) as {
        jobs: Record<string, { env?: Record<string, unknown> }>;
      };
      expect(workflow.jobs[jobName]?.env?.FAST_PUBLISH_VERSIONED_SHELL_ASSETS, `${workflowPath} › ${jobName}`)
        .toBe('true');
    }
  });
});
