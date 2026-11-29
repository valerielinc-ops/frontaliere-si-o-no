/**
 * Temporary origin quarantine (suspended shard account): the publisher may skip
 * a shard only after a live 404 proof, must say so, must not fake a publication,
 * and must keep the job sections recoverable from the validation artifacts.
 * No test here reaches the network: probes are injected, remotes are forbidden.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import {
  evaluateQuarantineConfig,
  MAX_QUARANTINE_WINDOW_MS,
  parseQuarantinePairs,
  quarantinedPairForUrl,
  quarantineOutputs,
  readQuarantineConfig,
  resolveOriginQuarantine,
} from '../scripts/lib/section-origin-quarantine.mjs';
import { excludeQuarantinedUrls } from '../scripts/wait-for-pages-propagation.mjs';
import { runSectionTreeLayoutPreflight } from '../scripts/ci/section-tree-layout-preflight.mjs';
import { createSectionManifest } from '../scripts/ci/shard-content-manifest.mjs';
import { missingItGroupResults } from '../scripts/ci/publish-receipts.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const readText = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SLUGS = JSON.parse(readText('scripts/lib/section-shard-slugs.json'));
const OWNERS = JSON.parse(readText('scripts/lib/section-shard-owners.json'));
const OWNER = 'suspended-owner';
const NOW = Date.parse('2026-12-01T00:00:00Z');
const CONFIG = {
  version: 1,
  owner: OWNER,
  declaredAt: '2026-11-29T00:00:00Z',
  expiresAt: '2026-12-06T00:00:00Z',
  sections: ['uri', 'articolisvizzera'],
};
const owners = { uri: OWNER, articolisvizzera: OWNER };

const temps: string[] = [];
const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Answer = number | 'network';
const resolveWith = async (statusFor: (url: string) => Answer, config: unknown = CONFIG) => {
  const fetchImpl = vi.fn(async (url: string) => {
    const status = statusFor(String(url));
    if (status === 'network') throw new Error('ECONNRESET');
    return { status };
  });
  const result = await resolveOriginQuarantine({
    config, now: NOW, owners, slugs: SLUGS, fetchImpl, token: 't', sleep: async () => {},
  });
  return { ...result, fetchImpl };
};

describe('quarantine declaration', () => {
  const evaluate = (patch: Record<string, unknown>, now = NOW) =>
    evaluateQuarantineConfig({ ...CONFIG, ...patch }, { now, owners, slugs: SLUGS });

  it('the committed file spans at most 7 days and matches the section owners', () => {
    const config = readQuarantineConfig();
    if (!config || config.sections.length === 0) return;
    // Judged inside its own window, so the test does not rot at expiry.
    const verdict = evaluateQuarantineConfig(config, { now: Date.parse(config.declaredAt), owners: OWNERS, slugs: SLUGS });
    expect(verdict).toMatchObject({ active: true });
    expect(Date.parse(config.expiresAt) - Date.parse(config.declaredAt)).toBeLessThanOrEqual(MAX_QUARANTINE_WINDOW_MS);
  });

  it('is inactive once expired, over-long, future-dated or after an owner change', () => {
    expect(evaluate({}).active).toBe(true);
    expect(evaluate({}, Date.parse(CONFIG.expiresAt)).reason).toContain('EXPIRED');
    expect(evaluate({ expiresAt: '2026-12-06T00:00:01Z' }).reason).toContain('longer than 7 days');
    expect(evaluate({ declaredAt: '2026-12-02T00:00:00Z', expiresAt: '2026-12-08T00:00:00Z' }).reason).toContain('future');
    expect(evaluate({ sections: ['ticino'] }).reason).toContain('no longer owned');
    expect(evaluate({ sections: ['nope'] }).active).toBe(false);
    expect(evaluate({ sections: [] }).active).toBe(false);
  });

  it('probes nothing when inactive', async () => {
    const result = await resolveWith(() => 404, { ...CONFIG, expiresAt: '2026-11-30T00:00:00Z' });
    expect(result.pairs).toEqual([]);
    expect(result.fetchImpl.mock.calls).toHaveLength(0);
  });
});

describe('live fail-closed resolution', () => {
  it('quarantines every pair when account, repo and origin all answer 404', async () => {
    const { pairs } = await resolveWith(() => 404);
    expect(pairs).toHaveLength(8);
    expect(pairs).toContain('uri-it');
    expect(quarantineOutputs(pairs)).toEqual([
      `origin_quarantine=${pairs.join(',')}`,
      'origin_quarantine_locales=["it","en","de","fr"]',
      'origin_quarantine_articles=true',
    ]);
    expect(quarantineOutputs([])).toEqual([
      'origin_quarantine=', 'origin_quarantine_locales=[]', 'origin_quarantine_articles=false',
    ]);
  });

  for (const answer of [200, 301, 401, 403, 429, 503, 'network'] as Answer[]) {
    it(`keeps the normal path when any probe answers ${answer}`, async () => {
      for (const needle of ['/users/', '/repos/', 'frontaliereticino.ch']) {
        const { pairs } = await resolveWith((url) => (url.includes(needle) ? answer : 404));
        expect(pairs, `${needle} ${answer}`).toEqual([]);
      }
    });
  }

  it('returns one restored origin to normal and leaves the others quarantined', async () => {
    const { pairs } = await resolveWith((url) => (url.startsWith('https://origin-uri-de.') ? 200 : 404));
    expect(pairs).not.toContain('uri-de');
    expect(pairs).toHaveLength(7);
  });
});

describe('URL scope', () => {
  const pairs = parseQuarantinePairs('uri-it,vaud-de,articolifrontaliere-fr', SLUGS);

  it('matches only the quarantined prefixes at a segment boundary', () => {
    expect(quarantinedPairForUrl('https://frontaliereticino.ch/cerca-lavoro-uri/a/', pairs, SLUGS)).toBe('uri-it');
    expect(quarantinedPairForUrl('/cerca-lavoro-uri.html', pairs, SLUGS)).toBe('uri-it');
    expect(quarantinedPairForUrl('/de/jobs-in-der-waadt/', pairs, SLUGS)).toBe('vaud-de');
    expect(quarantinedPairForUrl('/fr/articles-frontalier/x/', pairs, SLUGS)).toBe('articolifrontaliere-fr');
    expect(quarantinedPairForUrl('/cerca-lavoro-uri-altro/', pairs, SLUGS)).toBe('');
    expect(quarantinedPairForUrl('/en/find-jobs-uri/', pairs, SLUGS)).toBe('');
    expect(quarantinedPairForUrl('/cerca-lavoro-ticino/', pairs, SLUGS)).toBe('');
  });

  it('refuses a malformed decision instead of guessing', () => {
    for (const value of ['uri', 'uri-xx', 'nope-it', 'uri-it,*']) {
      expect(() => parseQuarantinePairs(value, SLUGS)).toThrow(/invalid pair/);
    }
    expect(parseQuarantinePairs('', SLUGS).size).toBe(0);
  });

  it('removes only quarantined URLs from the deep-sample population', () => {
    const urls = [
      'https://frontaliereticino.ch/cerca-lavoro-uri/a/',
      'https://frontaliereticino.ch/cerca-lavoro-ticino/a/',
    ];
    const { kept, excluded } = excludeQuarantinedUrls(urls, pairs);
    expect(kept).toEqual([urls[1]]);
    expect(Object.fromEntries(excluded)).toEqual({ 'uri-it': 1 });
    expect(excludeQuarantinedUrls(urls, new Set()).kept).toEqual(urls);
  });
});

describe('layout preflight', () => {
  it('neither probes a quarantined shard nor writes its layout to the registry', async () => {
    const sections = Object.keys(SLUGS).filter((name) => !name.startsWith('_'));
    const sha = 'a'.repeat(40);
    const metricsByLocale = Object.fromEntries(['it', 'en', 'de', 'fr'].map((locale) => [locale, {
      version: 1, locale, sourceRunId: '1', sourceRunAttempt: 1, sourceSha: sha, treeLimitBytes: 100,
      sections: Object.fromEntries(sections.map((section) => {
        const bytes = section === 'vaud' ? 90 : 0;
        return [section, { bytes, pct: bytes }];
      })),
    }]));
    const register = vi.fn();
    const probeWorker = vi.fn(async (_section: string) => {});
    await runSectionTreeLayoutPreflight({
      metricsByLocale, sourceRunId: '1', sourceRunAttempt: 1, sourceSha: sha, threshold: 40,
      treeLimitBytes: 100, slugs: SLUGS, register, probeWorker, stderr: () => {},
      readRegistry: async () => ({ version: 1, sections: {} }),
      quarantinedPairs: new Set(['vaud-it', 'vaud-en', 'vaud-de', 'vaud-fr']),
    });
    expect(register.mock.calls).toHaveLength(0);
    expect(probeWorker.mock.calls.map((call) => call[0])).not.toContain('vaud');
  });
});

/** A throwaway repo that runs the REAL publisher scripts with no remote. */
function sandbox() {
  const root = temp('origin-quarantine-');
  fs.cpSync(path.join(ROOT, 'scripts/lib'), path.join(root, 'scripts/lib'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'scripts/ci'), path.join(root, 'scripts/ci'), { recursive: true });
  for (const dir of ['infra', 'build-plugins', 'services', 'node_modules']) {
    fs.symlinkSync(fs.realpathSync(path.join(ROOT, dir)), path.join(root, dir));
  }
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  fs.writeFileSync(path.join(root, 'scripts/offload-generated-images-cdn.mjs'), '');
  // The writer lease lives in R2: run the wrapped command directly.
  fs.writeFileSync(path.join(root, 'scripts/ci/with-shard-writer-lock.mjs'), [
    "import { spawnSync } from 'node:child_process';",
    "const argv = process.argv.slice(process.argv.indexOf('--') + 1);",
    "process.exit(spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' }).status ?? 1);",
  ].join('\n'));
  const registry = path.join(root, 'registry-stub.mjs');
  fs.writeFileSync(registry, "process.stdout.write('[]\\n');\n");
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  // Any remote access fails the test loudly.
  for (const tool of ['git', 'ssh', 'gh', 'curl']) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "FORBIDDEN ${tool} $*" >&2\nexit 97\n`, { mode: 0o755 });
  }
  const runnerTemp = path.join(root, 'runner-temp');
  fs.mkdirSync(runnerTemp);
  const page = path.join(root, 'dist', SLUGS.uri.it, 'job');
  fs.mkdirSync(page, { recursive: true });
  fs.writeFileSync(path.join(page, 'index.html'), '<html>job</html>');
  fs.writeFileSync(path.join(root, 'dist', SLUGS.uri.it, 'index.html'), '<html>hub</html>');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    RUNNER_TEMP: runnerTemp,
    SECTION_TREE_LAYOUT_REGISTRY_TOOL: registry,
    SECTION_ORIGIN_QUARANTINE: 'uri-it',
    SHARD_PUSH_MODE: 'delta',
    SHARD_DELTA_CDN_REWRITE: 'changed',
    SHARD_REPO_OVERRIDE: '',
    SHARD_PUSH_PAT: '',
    GITHUB_PAT: '',
    GITHUB_PAT_NANAKO: '',
    SHARD_URI_IT_DEPLOY_KEY: '',
    CF_API_TOKEN: '',
  };
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync('bash', args, { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };
  return { root, runnerTemp, run };
}

describe('real publisher scripts under quarantine', () => {
  it('push stages the copy and writes no ok-marker, with no remote access', () => {
    const { runnerTemp, run } = sandbox();
    const result = run(['scripts/lib/push-section-shard.sh', 'uri', 'it', 'dist']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('SKIPPED push of uri-it (2 files)');
    expect(result.output).not.toContain('FORBIDDEN');
    expect(fs.existsSync(path.join(runnerTemp, 'shard-ok-uri-it'))).toBe(false);
    expect(fs.existsSync(path.join(runnerTemp, 'shard-quarantine-staged-uri-it'))).toBe(true);
    expect(fs.readFileSync(path.join(runnerTemp, 'shard-tree-layout-uri-it'), 'utf8')).toBe('canonical');
    expect(fs.existsSync(path.join(runnerTemp, 'uri-src-it/dist', SLUGS.uri.it, 'job/index.html'))).toBe(true);
  }, 60_000);

  it('without a quarantine the same missing shard still fails closed', () => {
    const { runnerTemp, run } = sandbox();
    const result = run(['scripts/lib/push-section-shard.sh', 'uri', 'it', 'dist'], { SECTION_ORIGIN_QUARANTINE: '' });
    expect(result.status, result.output).not.toBe(0);
    expect(fs.existsSync(path.join(runnerTemp, 'shard-ok-uri-it'))).toBe(false);
    expect(fs.existsSync(path.join(runnerTemp, 'shard-quarantine-staged-uri-it'))).toBe(false);
  }, 60_000);

  it('a targeted fast overlay can never report a quarantined shard as published', () => {
    const { run } = sandbox();
    const result = run(['scripts/lib/push-section-shard.sh', 'uri', 'it', 'dist'], { SHARD_FAST_OVERLAY_ONLY: '1' });
    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain('a fast overlay cannot publish it');
  }, 60_000);

  it('IT group keeps a recoverable tar and a marked manifest, and cannot earn a receipt', () => {
    const { root, runnerTemp, run } = sandbox();
    const sourceSha = 'b'.repeat(40);
    const planDir = path.join(runnerTemp, 'it-publish-plan');
    fs.mkdirSync(planDir, { recursive: true });
    const groups = ['zurigo', 'svizzera', 'small-1', 'small-2', 'small-3', 'small-4']
      .map((id) => ({ id, sections: id === 'small-1' ? ['uri'] : [], files: id === 'small-1' ? 2 : 0 }));
    const plan = {
      schemaVersion: 1, kind: 'it-shard-push-group-plan', sourceRunId: '1', sourceSha, buildId: '2',
      requiredSections: ['uri'], fileCounts: { uri: 2 }, groups,
    };
    const planFile = path.join(planDir, 'it-shard-group-plan.json');
    fs.writeFileSync(planFile, JSON.stringify(plan));
    fs.writeFileSync(path.join(planDir, 'locale-sitemap-manifest-it.json'), JSON.stringify({ version: 2, locale: 'it', entries: [] }));
    fs.writeFileSync(path.join(planDir, 'expired-archive-evidence-it.json'), JSON.stringify({
      schemaVersion: 1, kind: 'expired-archive-publication-evidence', validatorVersion: 'expired-archive-publication-v1',
      locale: 'it', sourceRunId: '1', sourceSha, entries: [],
    }));
    const outputs = path.join(runnerTemp, 'outputs');
    const result = run(['scripts/ci/push-it-shard-group.sh', 'small-1'], {
      IT_SHARD_PLAN_FILE: planFile, SOURCE_RUN_ID: '1', SOURCE_SHA: sourceSha, DEPLOY_BUILD_ID: '2',
      CDN_JOB_START_EPOCH: String(Math.floor(Date.now() / 1000)), GITHUB_RUN_ID: '3', GITHUB_OUTPUT: outputs,
    });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('outcome=quarantined-not-published');
    expect(result.output).not.toContain('FORBIDDEN');
    expect(fs.readFileSync(outputs, 'utf8')).toContain('quarantined=uri');
    const tar = path.join(runnerTemp, 'it-shard-results/uri-dist-it.tar');
    expect(spawnSync('tar', ['-tf', tar], { encoding: 'utf8' }).stdout).toContain(`${SLUGS.uri.it}/job/index.html`);
    const manifestFile = path.join(runnerTemp, 'shard-content-manifests/it/uri.json');
    expect(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).publication).toBe('quarantined-not-published');

    // Same layout the finalizer downloads from the group result artifact.
    const assembleRoot = path.join(runnerTemp, 'assemble');
    const results = path.join(assembleRoot, 'it-shard-results');
    fs.cpSync(path.join(runnerTemp, 'shard-content-manifests'), path.join(results, 'shard-content-manifests'), { recursive: true });
    fs.cpSync(path.join(runnerTemp, 'it-shard-results'), path.join(results, 'it-shard-results'), { recursive: true });
    expect(missingItGroupResults({ plan, group: 'small-1', resultsDir: results })).toEqual(['shard-ok-uri-it']);

    // Assembly accepts exactly this state, and only while the decision says so.
    fs.copyFileSync(path.join(runnerTemp, 'shard-quarantine-staged-uri-it'), path.join(results, 'shard-quarantine-staged-uri-it'));
    fs.mkdirSync(path.join(assembleRoot, 'it-publish-root'), { recursive: true });
    fs.cpSync(planDir, path.join(assembleRoot, 'it-publish-plan'), { recursive: true });
    fs.writeFileSync(path.join(assembleRoot, 'it-publish-root/it-publish-root.tar.zst'), 'stub');
    fs.writeFileSync(path.join(root, 'scripts/lib/parallel-tar.sh'), 'ptar_extract() { :; }\n');
    const assemble = (quarantine: string) => {
      const dir = temp('assemble-run-');
      fs.cpSync(assembleRoot, dir, { recursive: true });
      return run(['scripts/ci/assemble-it-publish-root.sh'], { RUNNER_TEMP: dir, SECTION_ORIGIN_QUARANTINE: quarantine });
    };
    const accepted = assemble('uri-it');
    expect(accepted.status, accepted.output).toBe(0);
    expect(accepted.output).toContain('ok-markers=0 quarantined=1');
    const refused = assemble('');
    expect(refused.status, refused.output).not.toBe(0);
    expect(refused.output).toContain('missing the required ok-marker for uri');
    fs.rmSync(path.join(results, 'it-shard-results/uri-dist-it.tar'));
    const unrecoverable = assemble('uri-it');
    expect(unrecoverable.status, unrecoverable.output).not.toBe(0);
    expect(unrecoverable.output).toContain('no recoverable tar');
  }, 120_000);

  it('strip removes a quarantined subtree: IT only after staging, non-IT always', () => {
    const { root, runnerTemp, run } = sandbox();
    const itDir = path.join(root, 'dist', SLUGS.uri.it);
    const strip = (loc: string, pairs: string) => run(
      ['scripts/lib/strip-section-subtree.sh', 'uri', loc, 'dist'],
      { URI_SHARD_LIVE: 'true', SECTION_ORIGIN_QUARANTINE: pairs },
    );
    expect(strip('it', 'uri-it').output).toContain('KEEPING');
    expect(fs.existsSync(itDir)).toBe(true);
    fs.writeFileSync(path.join(runnerTemp, 'shard-quarantine-staged-uri-it'), '');
    expect(strip('it', 'uri-it').output).toContain('NOT published');
    expect(fs.existsSync(itDir)).toBe(false);
    const enDir = path.join(root, 'dist/en', SLUGS.uri.en);
    fs.mkdirSync(enDir, { recursive: true });
    fs.writeFileSync(path.join(enDir, 'index.html'), 'x');
    const en = strip('en', 'uri-en');
    expect(en.output).toContain('NOT published');
    expect(en.output).not.toContain('keeps serving');
    expect(fs.existsSync(enDir)).toBe(false);
  }, 60_000);
});

describe('section manifest publication state', () => {
  it('accepts only the quarantine state and omits the field for published shards', () => {
    const root = temp('manifest-');
    fs.writeFileSync(path.join(root, 'index.html'), 'x');
    const base = {
      root, prefix: SLUGS.uri.it, locale: 'it', section: 'uri', sourceRunId: '1',
      sourceSha: 'c'.repeat(40), artifactRunId: '2',
    };
    expect(createSectionManifest(base)).not.toHaveProperty('publication');
    expect(createSectionManifest({ ...base, publication: 'quarantined-not-published' }).publication)
      .toBe('quarantined-not-published');
    expect(() => createSectionManifest({ ...base, publication: 'published' })).toThrow(/unsupported publication/);
  });
});

describe('workflow wiring', () => {
  const publishText = readText('.github/workflows/deploy-publish.yml');
  const workflow = YAML.parse(publishText);
  const step = (job: string, name: string) => workflow.jobs[job].steps.find((entry: any) => entry.name === name);
  const decision = '${{ needs.resolve-publish-plan.outputs.origin_quarantine }}';

  it('hands the single decision to every job that writes or validates shards', () => {
    for (const job of ['preflight-section-tree-layouts', 'push-it-shard-groups', 'finalize-it-publish', 'publish-nonit-shards']) {
      expect(workflow.jobs[job].env.SECTION_ORIGIN_QUARANTINE, job).toBe(decision);
      expect([workflow.jobs[job].needs].flat(), job).toContain('resolve-publish-plan');
    }
    expect(workflow.jobs['validate-live'].with.origin_quarantine).toBe(decision);
    expect(workflow.jobs['runtime-watchdog'].needs).toContain('resolve-publish-plan');
  });

  it('writes no group or locale receipt while a shard is skipped', () => {
    expect(step('push-it-shard-groups', 'Write durable IT group receipt').if)
      .toContain("steps.push-section-group.outputs.quarantined == ''");
    expect(step('finalize-it-publish', 'Write durable IT shard receipt').if).toContain('origin_quarantine_locales');
    expect(step('publish-nonit-shards', 'Write durable locale shard receipt').if).toContain('origin_quarantine_locales');
  });

  it('never reports a skipped heartbeat as succeeded, flips no flag and keeps the 97% threshold', () => {
    const heartbeat = step('publish-nonit-shards', 'Heartbeat excluded articolisvizzera non-IT shard').run as string;
    const skipped = heartbeat.indexOf('articolisvizzera_heartbeat_quarantined=true');
    expect(skipped).toBeLessThan(heartbeat.indexOf('articolisvizzera_heartbeat_succeeded=true'));
    expect(heartbeat.slice(skipped)).toMatch(/^[^\n]*\n\s+exit 0/);
    expect(publishText).toContain("ARTICOLISVIZZERA_BUILD_EMIT_SKIP: ${{ vars.ARTICOLISVIZZERA_BUILD_EMIT_SKIP == 'false' && 'false' || 'true' }}");
    expect(readText('.github/workflows/post-deploy-validate-live.yml')).toContain('--sample-min-ok=0.97');
  });

  it('does not dispatch the article rerender writers during an article quarantine', () => {
    for (const name of ['Dispatch article hub rerender after validated publish', 'Dispatch article corpus rerender after validated publish']) {
      expect(step('runtime-watchdog', name).if).toContain("origin_quarantine_articles != 'true'");
    }
  });
});
