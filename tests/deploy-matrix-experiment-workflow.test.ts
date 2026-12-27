import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs, { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path, { resolve } from 'node:path';
import YAML from 'yaml';
import {
  ALLOWED_ENV_KEYS,
  buildMatrix,
  parseVariants,
} from '../scripts/ci/matrix-experiment-variants.mjs';
import {
  JOBS_SEO_GCFREED_PROBE_CANDIDATES,
  JOBS_SEO_GCFREED_PROBE_ENV,
  parseJobsSeoGcFreedProbe,
  parseJobsSeoRetentionProbe,
} from '../build-plugins/shared/jobsSeoRetentionProbe';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOWS_DIR = resolve(ROOT, '.github/workflows');
const WORKFLOW_PATH = resolve(WORKFLOWS_DIR, 'deploy-matrix-experiment.yml');
const WORKFLOW_TEXT = readFileSync(WORKFLOW_PATH, 'utf8');
const WORKFLOW = YAML.parse(WORKFLOW_TEXT) as any;

describe('deploy-matrix-experiment.yml — variant matrix contract', () => {
  it('keeps the explicit build-flag allowlist', () => {
    expect([...ALLOWED_ENV_KEYS].sort()).toEqual([
      'BLOG_IMAGE_CDN_FOLD',
      'BUILD_BENCH',
      'BUILD_EXTRA_NODE_OPTIONS',
      'BUILD_PROFILE',
      'BUILD_STOP_AFTER',
      'CPU_PROFILE',
      'EXPIRED_ARCHIVE_LEDGER',
      'EXPIRED_ARCHIVE_LEDGER_FROM',
      'EXPIRED_ARCHIVE_LEDGER_MIN_MATCH',
      'EXPIRED_ARCHIVE_REUSE_FROM',
      'EXPIRED_JOB_EDGE_SECTIONS',
      'FAST_BUILD',
      'INCREMENTAL_MANIFEST',
      'INCREMENTAL_MANIFEST_VERIFY',
      'JOBS_SEO_GCFREED_PROBE',
      'JOBS_SEO_HTML_GC_INTERVAL_MB',
      'JOBS_SEO_MEM_GC',
      'JOBS_SEO_NATIVE_ROUTE_INDEX',
      'JOBS_SEO_PROGRESSIVE_RELEASE',
      'JOBS_SEO_REUSE',
      'JOBS_SEO_REUSE_PROBE',
      'JOBS_SEO_REUSE_PROBE_MAX',
      'JOBS_SEO_REUSE_PROBE_MIN',
      'JOBS_SEO_REUSE_PROBE_PER_STRATUM',
      'JOBS_SEO_REUSE_PROBE_RATE',
      'JOBS_SEO_REUSE_SKIP_BLOCKS',
      'JOBS_SEO_REUSE_VERIFY',
      'JOBS_SEO_REUSE_VERIFY_SAMPLE',
      'JOBS_SEO_SAMPLE',
      'JOBS_SEO_SECTOR_MEMO',
      'MID_PLUGINS_FAST',
      'PHASE_CPU_PROFILE',
      'POST_WALK_INCREMENTAL',
      'POST_WALK_INCREMENTAL_VERIFY',
      'POST_WALK_IN_FLIGHT',
      'POST_WALK_TARGETED_WALK',
      'POST_WALK_WALK_LANES',
      'PROFILE_GC_MIN_GROWTH_MB',
      'RELATED_SEARCH_CLUSTERS_NO_CACHE',
      'RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS',
      'RELATED_SEARCH_POSTINGS_SPARSE',
      'SEQUENTIAL_PROFILE',
      'UV_THREADPOOL_SIZE',
    ]);
    expect(parseVariants('baseline=JOBS_SEO_NATIVE_ROUTE_INDEX=legacy\ncandidate='))
      .toEqual([
        { name: 'baseline', env: { JOBS_SEO_NATIVE_ROUTE_INDEX: 'legacy' } },
        { name: 'candidate', env: {} },
      ]);
    expect(parseVariants(
      'base=JOBS_SEO_PROGRESSIVE_RELEASE=0\nprogressive=JOBS_SEO_PROGRESSIVE_RELEASE=1',
    )).toEqual([
      { name: 'base', env: { JOBS_SEO_PROGRESSIVE_RELEASE: '0' } },
      { name: 'progressive', env: { JOBS_SEO_PROGRESSIVE_RELEASE: '1' } },
    ]);
  });

  it('declares variants as a multiline string input and keeps monolith comparison opt-in', () => {
    const inputs = WORKFLOW.on.workflow_dispatch.inputs;
    expect(inputs.variants).toMatchObject({ type: 'string', default: 'base=' });
    expect(inputs.chain).toMatchObject({ type: 'string', default: '' });
    expect(inputs.stop_after_jobs_seo).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.profile_job_phases).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.fallback_workers).toMatchObject({
      type: 'choice',
      options: ['1', '2'],
      default: '1',
    });
    expect(WORKFLOW.jobs['build-locale'].env.JOBS_SEO_FALLBACK_WORKERS)
      .toBe('${{ inputs.fallback_workers }}');
    expect(inputs.cpu_profile).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.heap_diagnostics).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.heap_profile).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.compare_monolith).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.compare_variants).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.prep_compare).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.freeze_clock).toMatchObject({ type: 'boolean', default: false });
    for (const jobName of ['build-locale', 'monolith']) {
      expect(WORKFLOW.jobs[jobName].env.JOBS_SEO_PROFILE_PHASES)
        .toBe("${{ inputs.profile_job_phases == true && '1' || '' }}");
    }
  });

  it('keeps the full all-locale canary manual-only', () => {
    expect(WORKFLOW.on).not.toHaveProperty('push');
    expect(WORKFLOW_TEXT).not.toContain('fix/issue-18066');
  });

  it('pins one build id per run and compares variants against base only when asked', () => {
    // Without a shared DEPLOY_BUILD_ID each leg stamps its own Date.now(),
    // so two variants of one commit could never be byte-identical.
    expect(WORKFLOW.jobs['build-locale'].env.DEPLOY_BUILD_ID).toBe('${{ needs.prep.outputs.build_id }}');
    expect(WORKFLOW.jobs.prep.outputs.build_id).toBe('${{ steps.build_id.outputs.build_id }}');
    const job = WORKFLOW.jobs['compare-variants'];
    expect(job.needs).toEqual(expect.arrayContaining(['matrix-setup', 'build-locale']));
    expect(String(job.if)).toContain('inputs.compare_variants == true');
    expect(String(job.if)).toContain("needs.matrix-setup.outputs.variant_count != '1'");
    const run = String((job.steps as Array<Record<string, any>>).at(-1)?.run);
    expect(run).toContain('variant-manifest-*-base');
    expect(run).toContain('compare-dist-manifests.mjs');
    // Identity is judged on RAW hashes: the clock is frozen, nothing is masked.
    expect(WORKFLOW_TEXT).not.toContain('--mask-timestamps');
    const build = (WORKFLOW.jobs['build-locale'].steps as Array<Record<string, any>>)
      .find((step) => String(step.name).startsWith('Build ('));
    expect(String(build?.run)).toContain('--import=${GITHUB_WORKSPACE}/scripts/ci/bench-frozen-clock.mjs');
    expect(WORKFLOW.jobs['build-locale'].env.BENCH_FROZEN_CLOCK_MS)
      .toBe("${{ (inputs.freeze_clock == true || inputs.compare_variants == true) && needs.prep.outputs.build_id || '' }}");
    // Live webcam frames are captured once in prep and replayed by every leg.
    expect(WORKFLOW.jobs['build-locale'].env.OG_WEBCAM_REPLAY_DIR)
      .toBe("${{ inputs.compare_variants == true && format('{0}/data/.bench-inputs/og-border-wait', github.workspace) || '' }}");
    const capture = (WORKFLOW.jobs.prep.steps as Array<Record<string, any>>)
      .find((step) => String(step.name).startsWith('Capture live build inputs once'));
    expect(String(capture?.run)).toContain('--out-dir=data/.bench-inputs/og-border-wait');
    expect(String(capture?.run)).toContain('--manifest-out=data/.bench-inputs/og-border-wait/manifest.json');
    const restore = (WORKFLOW.jobs['build-locale'].steps as Array<Record<string, any>>)
      .find((step) => step.name === 'Restore prepared snapshot (data + thumbnails)');
    expect(restore?.env?.REQUIRE_OG_WEBCAM_REPLAY).toBe('${{ inputs.compare_variants }}');
    expect(String(restore?.run)).toContain('webcam replay manifest missing after prepared snapshot restore');
    // A run with nothing to compare must not read as a pass.
    expect(run).toMatch(/compared" -eq 0[\s\S]*exit 1/u);
  });

  it('writes only namespaced chained caches and uses an experiment-only concurrency group', () => {
    const saveSteps = (WORKFLOW.jobs['build-locale'].steps as Array<Record<string, any>>)
      .filter((step) => step.uses === 'actions/cache/save@v6');
    expect(saveSteps.length).toBe(2);
    expect(saveSteps.every((step) => String(step.with?.key).startsWith('bench-'))).toBe(true);
    expect(saveSteps.map((step) => step.with?.key)).toEqual(expect.arrayContaining([
      'bench-${{ inputs.chain }}-${{ matrix.variant }}-${{ matrix.locale }}-${{ github.run_id }}',
      "bench-${{ inputs.chain }}-${{ matrix.variant }}-${{ matrix.locale }}-${{ steps.current-manifest-key.outputs.digest }}-${{ steps.jobs-seo-html-fingerprint.outputs.fingerprint }}",
    ]));
    expect(WORKFLOW_TEXT).not.toMatch(/hashFiles\([^)]*(?:incremental-html|dist)\/\*\*/u);
    expect(WORKFLOW_TEXT).not.toMatch(/uses:\s*actions\/cache@/u);
    expect(WORKFLOW.concurrency.group).toBe('deploy-matrix-experiment-${{ github.ref_name }}');
    expect(String(WORKFLOW.concurrency.group)).not.toBe('pages-build-run');
  });

  it('scopes every OG cache restore to the raster version source', () => {
    for (const jobName of ['build-locale', 'monolith']) {
      const steps = WORKFLOW.jobs[jobName].steps as Array<Record<string, any>>;
      const resolveVersion = steps.find((step) => step.name === 'Resolve job OG image cache version');
      const cache = steps.find((step) => step.name === 'Cache per-job OG images');
      expect(resolveVersion, `${jobName}: missing OG cache version step`).toBeDefined();
      expect(cache, `${jobName}: missing OG cache restore`).toBeDefined();
      expect(resolveVersion?.id).toBe('job_og_image_version');
      expect(resolveVersion?.run).toContain('./build-plugins/shared/jobOgImageVersion.mjs');
      expect(cache?.uses).toBe('actions/cache/restore@v6');
      expect(String(cache?.with?.key)).toContain(
        'og-jobs-${{ runner.os }}-${{ steps.job_og_image_version.outputs.version }}-',
      );
      expect(String(cache?.with?.['restore-keys']).trim().split('\n')).toEqual([
        'og-jobs-${{ runner.os }}-${{ steps.job_og_image_version.outputs.version }}-',
      ]);
      expect(steps.indexOf(resolveVersion!)).toBeLessThan(steps.indexOf(cache!));
    }
  });

  // Osservatore del budget di capacità (misura 2026-09-19: 3.091 job-minuti/24 h,
  // media 2,14 slot, picco 6, media 5,24 nel plateau 18:30→19:45Z, su un tetto
  // account di 20-22 job). Lo studio scarta il proprio output: il costo va
  // tenuto limitato per costruzione, non per disciplina di chi fa il dispatch.
  describe('budget di capacità', () => {
    it('serializza i dispatch con un gruppo di concorrenza STABILE', () => {
      // `github.run_id` è unico per run: un gruppo che lo contiene non può
      // serializzare nulla ed è ciò che permetteva 6 run vivi insieme.
      // Stabile PER REF (campagna 2026-10-24): un gruppo globale faceva
      // scartare a due branch della stessa campagna il run pendente l'uno
      // dell'altro; per ref resta comunque un solo run vivo per branch.
      const group = String(WORKFLOW.concurrency.group);
      expect(group).toBe('deploy-matrix-experiment-${{ github.ref_name }}');
      expect(group).not.toMatch(/github\.run_id|github\.run_number|github\.sha/u);
      // Un run già partito non va ucciso a metà misura.
      expect(WORKFLOW.concurrency['cancel-in-progress']).toBe(false);
    });

    it('fa girare UNA gamba per volta, cosi\u2019 il tetto dichiarato vale per costruzione', () => {
      // Con 2 un dispatch `variants` multilinea terrebbe due runner di build
      // insieme e il tetto di ~1 slot annunciato in testa al file sarebbe
      // falso proprio nel caso peggiore.
      expect(WORKFLOW.jobs['build-locale'].strategy['max-parallel']).toBe(1);
    });

    it('nessun job di build puo\u2019 girare accanto a un altro nello stesso run', () => {
      // `max-parallel: 1` serializza solo le gambe della matrix. Il job
      // `monolith` di `compare_monolith` condivideva i soli prerequisiti
      // `matrix-setup`/`prep`, quindi partiva in parallelo a `build-locale` e
      // il dispatch teneva DUE runner di build: il tetto di ~1 slot dichiarato
      // in testa al file era falso proprio nella modalita' di confronto.
      expect(WORKFLOW.jobs.monolith.needs).toContain('build-locale');
      // E deve comunque girare quando uno shard fallisce (`fail-fast: false`),
      // altrimenti il termine di paragone sparisce nel giro in cui serve.
      expect(String(WORKFLOW.jobs.monolith.if)).toContain('!cancelled()');

      // Tutti i job che accendono un runner di build devono stare in catena.
      const buildJobs = ['prep', 'build-locale', 'monolith'];
      for (const [index, job] of buildJobs.slice(1).entries()) {
        expect(WORKFLOW.jobs[job].needs, job).toContain(buildJobs[index]);
      }
    });

    it('il gate di scadenza rifiuta una data di CALENDARIO impossibile, non solo la forma', () => {
      const guard = String((WORKFLOW.jobs['matrix-setup'].steps as Array<Record<string, any>>)[0].run);
      // La sola regex lascia passare `2026-02-31`, che non esiste: una scadenza
      // malformata resterebbe attiva invece di fallire subito.
      // Validazione in bash puro: `date -d` e' GNU e non esiste su BSD/macOS,
      // quindi legare il gate all'immagine del runner lo renderebbe una bomba
      // a orologeria il giorno in cui quell'immagine cambia base.
      expect(guard).not.toMatch(/date\s+-u?\s*-d\b/u);
      expect(guard).toMatch(/days_in_month/u);
      // Anno bisestile gestito, altrimenti `2028-02-29` verrebbe respinto.
      expect(guard).toMatch(/% 4 == 0/u);
      expect(guard).toMatch(/% 400 == 0/u);
    });

    it('nessun altro workflow contende i gruppi di concorrenza degli studi', () => {
      // I gruppi ora sono letterali: se un altro workflow ne usasse uno, i due
      // si serializzerebbero a vicenda senza che nessuno l\u2019abbia chiesto.
      const groups = new Map<string, string[]>();
      for (const name of readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.yml'))) {
        let doc: any;
        try {
          doc = YAML.parse(readFileSync(resolve(WORKFLOWS_DIR, name), 'utf8'));
        } catch {
          continue;
        }
        const seen = [doc?.concurrency, ...Object.values(doc?.jobs ?? {}).map((job: any) => job?.concurrency)];
        for (const entry of seen) {
          const group = typeof entry === 'string' ? entry : entry?.group;
          if (typeof group !== 'string' || !group.trim()) continue;
          groups.set(group, [...(groups.get(group) ?? []), name]);
        }
      }
      expect(groups.get('deploy-matrix-experiment-${{ github.ref_name }}')).toEqual(['deploy-matrix-experiment.yml']);
      for (const group of ['cluster-pages-experiment', 'matrix-equivalence', 'post-build-matrix-test']) {
        expect(groups.get(group), group).toEqual([`${group === 'matrix-equivalence' ? 'matrix-equivalence-check' : group}.yml`]);
      }
    });

    it('dichiara una scadenza e la fa valere prima di accendere un runner di build', () => {
      const expiry = String(WORKFLOW.env?.EXPERIMENT_EXPIRES_ON ?? '');
      expect(expiry).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(Number.isNaN(Date.parse(`${expiry}T00:00:00Z`))).toBe(false);

      const setupSteps = WORKFLOW.jobs['matrix-setup'].steps as Array<Record<string, any>>;
      const guard = setupSteps[0];
      expect(String(guard.name)).toMatch(/expiry/iu);
      expect(String(guard.run)).toContain('EXPERIMENT_EXPIRES_ON');

      // `prep` da solo vale ~11 job-minuti a dispatch: senza questa dipendenza
      // girerebbe anche a studio scaduto, perché non ha altri `needs`.
      expect(WORKFLOW.jobs.prep.needs).toContain('matrix-setup');
      expect(WORKFLOW.jobs['build-locale'].needs).toContain('matrix-setup');
    });
  });

  it('builds the expected locale × variant include rows', () => {
    expect(WORKFLOW_TEXT).toContain('node scripts/ci/matrix-experiment-variants.mjs');
    expect(buildMatrix({
      locales: 'it',
      variants: 'base=\nmanifest=INCREMENTAL_MANIFEST=1',
    })).toEqual([
      { locale: 'it', variant: 'base', env_json: '{}', all_locales: false },
      { locale: 'it', variant: 'manifest', env_json: '{"INCREMENTAL_MANIFEST":"1"}', all_locales: false },
    ]);
  });

  it('fails clearly for an invalid name or env key', () => {
    expect(() => parseVariants('BadName=')).toThrow(/invalid variant name/);
    expect(() => parseVariants('bad=NOT_A_BUILD_FLAG=1')).toThrow(/disallowed env key/);
    expect(() => parseVariants('bad=JOBS_SEO_HTML_GC_INTERVAL_MB=256')).toThrow(/expected 512 or 1024/);
  });

  it('keeps compare variants on the complete border-wait corpus', () => {
    expect(() => parseVariants('partial=SKIP_BORDER_WAIT=1')).toThrow(/disallowed env key/);
  });

  it('accepts the benchmark-only stop and sample flags in a variant', () => {
    expect(parseVariants(
      'canary=BUILD_STOP_AFTER=jobsSeoPages,JOBS_SEO_SAMPLE=0.1,BUILD_BENCH=1,JOBS_SEO_REUSE_VERIFY_SAMPLE=0.02',
    )).toEqual([{
      name: 'canary',
      env: {
        BUILD_STOP_AFTER: 'jobsSeoPages',
        JOBS_SEO_SAMPLE: '0.1',
        BUILD_BENCH: '1',
        JOBS_SEO_REUSE_VERIFY_SAMPLE: '0.02',
      },
    }]);
  });

  it('accepts the matching-phase GC checkpoint switch for a same-snapshot memory comparison', () => {
    expect(parseVariants(
      'baseline=RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS=0\ncandidate=RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS=1',
    )).toEqual([
      { name: 'baseline', env: { RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS: '0' } },
      { name: 'candidate', env: { RELATED_SEARCH_CONTEXT_GC_CHECKPOINTS: '1' } },
    ]);
  });

  it('accepts the jobs SEO HTML GC cadence switch for a same-corpus comparison', () => {
    expect(parseVariants(
      'baseline=\ncandidate=JOBS_SEO_HTML_GC_INTERVAL_MB=512',
    )).toEqual([
      { name: 'baseline', env: {} },
      { name: 'candidate', env: { JOBS_SEO_HTML_GC_INTERVAL_MB: '512' } },
    ]);
  });

  // #9613: the extra gcFreed candidates are read from JOBS_SEO_GCFREED_PROBE,
  // not from the `retention_probe` input (JOBS_SEO_RETENTION_PROBE), whose
  // parser rejects them. A variant is the only dispatch channel that can name
  // one of them, so every candidate must survive the variant parser verbatim.
  it('routes exactly one extra gcFreed probe candidate through a variant', () => {
    expect(JOBS_SEO_GCFREED_PROBE_CANDIDATES.length).toBeGreaterThan(0);
    for (const candidate of JOBS_SEO_GCFREED_PROBE_CANDIDATES) {
      expect(() => parseJobsSeoRetentionProbe(candidate)).toThrow(/JOBS_SEO_RETENTION_PROBE/);
      const [variant] = parseVariants(
        `gcfreed-${candidate.toLowerCase()}=${JOBS_SEO_GCFREED_PROBE_ENV}=${candidate},BUILD_STOP_AFTER=jobsSeoPages`,
      );
      expect(variant.env).toEqual({
        [JOBS_SEO_GCFREED_PROBE_ENV]: candidate,
        BUILD_STOP_AFTER: 'jobsSeoPages',
      });
      expect(parseJobsSeoGcFreedProbe(variant.env[JOBS_SEO_GCFREED_PROBE_ENV])).toBe(candidate);
    }
    const [row] = buildMatrix({
      locales: 'it',
      variants: `gcfreed-jobsbytoken=${JOBS_SEO_GCFREED_PROBE_ENV}=jobsByToken`,
    });
    expect(JSON.parse(row.env_json)).toEqual({ [JOBS_SEO_GCFREED_PROBE_ENV]: 'jobsByToken' });
  });

  it('compares a leg with the expired ledger of an earlier leg', () => {
    const rows = buildMatrix({
      locales: 'it',
      variants: 'one=EXPIRED_ARCHIVE_LEDGER=1\ntwo=EXPIRED_ARCHIVE_LEDGER=1,EXPIRED_ARCHIVE_LEDGER_FROM=self:one',
    });
    expect(JSON.parse(rows[1].env_json).EXPIRED_ARCHIVE_LEDGER_FROM).toBe('self:one');
    expect(() => buildMatrix({ variants: 'two=EXPIRED_ARCHIVE_LEDGER_FROM=../one' })).toThrow(/invalid EXPIRED_ARCHIVE_LEDGER_FROM/);
    expect(() => buildMatrix({ variants: 'two=EXPIRED_ARCHIVE_LEDGER_FROM=self:one' })).toThrow(/compares nothing/);
    // The name one leg uploads is the name the other downloads.
    expect(WORKFLOW_TEXT).toContain('name: expired-ledger-${{ matrix.locale }}-${{ matrix.variant }}');
    expect(WORKFLOW_TEXT).toContain('name: expired-ledger-${{ matrix.locale }}-${{ steps.expired-ledger-source.outputs.variant }}');
  });

  it('validates the share of a ledger comparison', () => {
    const legWith = (share: string) => () => buildMatrix({ variants: `two=EXPIRED_ARCHIVE_LEDGER=1,EXPIRED_ARCHIVE_LEDGER_FROM=self:one,EXPIRED_ARCHIVE_LEDGER_MIN_MATCH=${share}` });
    for (const share of ['1', '0.95', '.5']) expect(legWith(share)).not.toThrow();
    for (const share of ['', '0', '0.0', '1.5', '95', '-1', 'x']) expect(legWith(share)).toThrow(/invalid EXPIRED_ARCHIVE_LEDGER_MIN_MATCH/);
  });

  it('judges a short build of the archive lane against the complete one', () => {
    const manifest = 'INCREMENTAL_MANIFEST=1';
    expect(() => buildMatrix({ variants: `corta=${manifest},EXPIRED_ARCHIVE_REUSE_FROM=123:completa` })).not.toThrow();
    expect(() => buildMatrix({ variants: 'corta=EXPIRED_ARCHIVE_REUSE_FROM=123:completa' })).toThrow(/needs INCREMENTAL_MANIFEST=1/);
    expect(() => buildMatrix({ variants: `corta=${manifest},EXPIRED_ARCHIVE_LEDGER=1,EXPIRED_ARCHIVE_REUSE_FROM=123:completa` })).toThrow(/no EXPIRED_ARCHIVE_LEDGER/);
    expect(() => buildMatrix({ variants: `corta=${manifest},EXPIRED_ARCHIVE_REUSE_FROM=main:completa` })).toThrow(/invalid EXPIRED_ARCHIVE_REUSE_FROM/);

    const script = (WORKFLOW.jobs['archive-union'].steps as Array<Record<string, any>>).at(-1)!.run as string;
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-union-'));
    const artifacts = path.join(cwd, 'artifacts');
    const hash = (seed: string) => seed.repeat(64);
    const upload = (run: string, name: string, files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(artifacts, run, name, file)), { recursive: true });
        fs.writeFileSync(path.join(artifacts, run, name, file), text);
      }
    };
    const facts = (digest: string) => ({ 'page-facts-it.tsv': `page\tb/index.html\t${digest}\ta/index.html\nend\t1\n` });
    const pages = (rows: Record<string, string>) => ({ 'manifest-it.txt': Object.entries(rows).map(([file, seed]) => `${hash(seed)}  ${file}\n`).join(''), ...facts('same') });
    // `gh run download <run> --name <name> --dir <dir>` from a folder.
    fs.mkdirSync(path.join(cwd, 'bin'));
    fs.writeFileSync(path.join(cwd, 'bin', 'gh'), '#!/bin/bash\ncp -R "$ARTIFACTS/$3/$5/." "$7/"\n', { mode: 0o755 });
    const union = (rows: object[]) => spawnSync('bash', ['-c', script], {
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(cwd, 'bin')}:${process.env.PATH}`, ARTIFACTS: artifacts, GITHUB_RUN_ID: '200', MATRIX: JSON.stringify(rows) },
    });
    const short = { locale: 'it', variant: 'corta', env_json: JSON.stringify({ EXPIRED_ARCHIVE_REUSE_FROM: '100:completa' }) };
    const base = { locale: 'it', variant: 'base', env_json: '{}' };
    try {
      upload('100', 'variant-manifest-it-completa', pages({ 'a/index.html': 'a', 'b/index.html': 'b' }));
      upload('200', 'variant-manifest-it-corta', pages({ 'a/index.html': 'a' }));
      upload('200', 'archive-build-it-corta', { 'expired-archive-lists/it.txt': '{"type":"header"}\nR\tb/index.html\nW\ta/index.html\n{"type":"footer","rows":2}\n' });
      const same = union([short]);
      expect([same.status, same.stdout]).toEqual([0, expect.stringMatching(/--same-data[\s\S]*EQUAL .*kept=1/)]);
      // Later data: a complete build of the same run is the reference.
      upload('200', 'variant-manifest-it-base', pages({ 'a/index.html': 'a', 'b/index.html': 'c' }));
      const later = union([base, short]);
      expect([later.status, later.stdout]).toEqual([0, expect.stringMatching(/EQUAL .*keptWithOtherText=1/)]);
      expect(later.stdout).not.toContain('--same-data');
      upload('200', 'variant-manifest-it-base', facts('other'));
      const altered = union([base, short]);
      expect([altered.status, altered.stdout]).toEqual([1, expect.stringContaining('more than its suggested jobs is different today, first 1: b/index.html')]);
      upload('200', 'variant-manifest-it-base', pages({ 'a/index.html': 'a', 'b/index.html': 'c', 'c/index.html': 'd' }));
      const lost = union([base, short]);
      expect([lost.status, lost.stdout]).toEqual([1, expect.stringContaining('neither written nor kept, first 1: c/index.html')]);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('fails a leg whose expired ledger comparison proves too little', () => {
    const script = (WORKFLOW.jobs['build-locale'].steps as Array<Record<string, any>>)
      .find((step) => step.name === 'Require an actual expired ledger comparison')!.run as string;
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-step-'));
    const file = path.join(cwd, '.cache', 'expired-ledger', 'it.comparison.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const statusOf = (comparison: object | null): number | null => {
      fs.writeFileSync(file, comparison ? JSON.stringify(comparison) : '');
      return spawnSync('bash', ['-c', script], { cwd, env: { ...process.env, LEDGER_LOCALE: 'it' } }).status;
    };
    try {
      const compared = { status: 'compared', rows: 100, matched: 96, minMatch: 0.95, checked: 70, wrong: 0 };
      expect(statusOf(compared)).toBe(0);
      expect(statusOf({ ...compared, wrong: 3 })).toBe(0);
      expect(statusOf({ ...compared, status: 'low-coverage', matched: 94 })).toBe(1);
      expect(statusOf({ ...compared, matched: 100, minMatch: 1 })).toBe(0);
      expect(statusOf({ ...compared, matched: 100, minMatch: 1, wrong: 1 })).toBe(1);
      expect(statusOf({ ...compared, status: 'empty', checked: 0 })).toBe(1);
      expect(statusOf({ ...compared, status: 'rejected', checked: 0, reason: 'digest mismatch' })).toBe(1);
      expect(statusOf(null)).toBe(1);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('accepts CPU profiling as a variant-local flag', () => {
    expect(parseVariants('profile=CPU_PROFILE=1')).toEqual([{
      name: 'profile',
      env: { CPU_PROFILE: '1' },
    }]);
  });

  it('restores chained caches before production fallbacks and uploads per-variant markers', () => {
    const steps = WORKFLOW.jobs['build-locale'].steps as Array<Record<string, any>>;
    const benchManifest = steps.find((step) => step.name === 'Restore chained incremental manifest');
    const manifest = steps.find((step) => step.name === 'Restore previous incremental manifest');
    const benchHtml = steps.find((step) => step.name === 'Restore chained jobs SEO HTML cache');
    const html = steps.find((step) => step.name === 'Restore previous jobs SEO HTML cache');
    const benchHtmlSave = steps.find((step) => step.name === 'Save chained jobs SEO HTML cache');
    const benchManifestSave = steps.find((step) => step.name === 'Save chained incremental manifest');
    const extract = steps.find((step) => step.name === 'Extract build markers');
    const upload = steps.find((step) => step.name === 'Upload build markers');
    const stop = steps.find((step) => step.name === 'Enforce stop-after jobs SEO control');

    expect(benchManifest?.uses).toBe('actions/cache/restore@v6');
    expect(benchManifest?.with?.key).toBe(
      'bench-${{ inputs.chain }}-${{ matrix.variant }}-${{ matrix.locale }}-${{ github.run_id }}',
    );
    expect(String(benchManifest?.with?.['restore-keys']).trim()).toBe(
      'bench-${{ inputs.chain }}-${{ matrix.variant }}-${{ matrix.locale }}-',
    );
    expect(manifest?.uses).toBe('actions/cache/restore@v6');
    expect(manifest?.with?.key).toBe('incremental-manifest-${{ matrix.locale }}-${{ github.run_id }}');
    expect(String(manifest?.with?.['restore-keys']).trim()).toBe('incremental-manifest-${{ matrix.locale }}-');
    expect(steps.indexOf(benchManifest!)).toBeLessThan(steps.indexOf(manifest!));

    expect(benchHtml?.uses).toBe('actions/cache/restore@v6');
    const benchHtmlKey =
      "bench-${{ inputs.chain }}-${{ matrix.variant }}-${{ matrix.locale }}-${{ steps.current-manifest-key.outputs.digest }}-${{ steps.jobs-seo-html-fingerprint.outputs.fingerprint }}";
    expect(benchHtml?.with?.key).toBe(benchHtmlKey.replace('current-manifest-key', 'previous-manifest-key'));
    expect(benchHtmlSave?.with?.key).toBe(benchHtmlKey);
    expect(benchHtmlSave?.if).toContain("steps.bench-jobs-seo-html-content.outputs.has_files == 'true'");
    expect(benchManifestSave?.if).toContain(
      "steps.current-manifest-key.outputs.present == 'true'",
    );
    expect(html?.uses).toBe('actions/cache/restore@v6');
    expect(html?.with?.key).toBe(
      "jobs-seo-html-${{ matrix.locale }}-${{ steps.previous-manifest-key.outputs.digest }}-${{ steps.jobs-seo-html-fingerprint.outputs.fingerprint }}",
    );
    expect(steps.indexOf(benchHtml!)).toBeLessThan(steps.indexOf(html!));
    expect(extract?.if).toBe('always()');
    expect(extract?.run).toContain('/tmp/build-${BUILD_LOCALE}.log');
    expect(extract?.run).toContain('scripts/ci/report-jobs-seo-build-metrics.mjs');
    expect(extract?.run).toContain('--report-only');
    expect(extract?.run).toContain('--markers-out="$MARKER_FILE"');
    expect(extract?.run).toContain('--stop-after="${BUILD_STOP_AFTER:-}"');
    expect(extract?.run).not.toContain('profile_seconds()');
    expect(stop?.if).toBe('inputs.stop_after_jobs_seo == true');
    expect(WORKFLOW.jobs['build-locale'].env).toMatchObject({
      BUILD_BENCH: '1',
      BUILD_STOP_AFTER: "${{ inputs.stop_after_jobs_seo == true && 'jobsSeoPages' || '' }}",
      CPU_PROFILE: "${{ inputs.cpu_profile == true && '1' || '' }}",
      HEAP_PROFILE: "${{ inputs.heap_profile == true && '1' || '' }}",
      V8_HEAP_DIAGNOSTICS: "${{ inputs.heap_diagnostics == true && '1' || '' }}",
      V8_HEAP_DIAGNOSTICS_FILE: '/tmp/build-v8-heap.json',
    });
    const build = steps.find((step) => String(step.name).startsWith('Build ('));
    // Always the two-process build of production: one process would keep the
    // Rollup graph alive under the emitters and run out of heap.
    expect(build?.run).toContain('npm run build:ci:stage 2>&1');
    expect(build?.run).toContain('npm run build:ci 2>&1');
    expect(build?.run).not.toMatch(/bin\/vite\b/);
    expect(build?.run).toContain('export BUILD_EXTRA_NODE_OPTIONS="${BUILD_EXTRA_NODE_OPTIONS:-}"');
    expect(readFileSync(resolve(ROOT, 'package.json'), 'utf8')).toContain('${BUILD_EXTRA_NODE_OPTIONS:-}');
    expect(build?.run).toContain('BUILD_EXTRA_NODE_OPTIONS="$BUILD_EXTRA_NODE_OPTIONS --cpu-prof');
    expect(build?.run).toContain('--cpu-prof-dir=/tmp/cpuprof');
    expect(build?.run).toContain('--heap-prof-dir=/tmp/heap-profile');
    expect(build?.run).toContain('NODE_OPTIONS');
    expect(build?.run).toContain('skip post-build SPA asset verification');
    expect(build?.run).toContain('build_exit="${PIPESTATUS[0]}"');
    expect(build?.run).toContain('stop_after=${BUILD_STOP_AFTER:-}');
    const prune = steps.find((step) => step.name === 'Prune to locale shard (filesystem-level, mirrors production push_shard)');
    const validate = steps.find((step) => step.name === 'Validate locale shard output');
    expect(prune?.if).toContain("steps.build_step.outputs.stop_after == ''");
    expect(validate?.if).toContain("steps.build_step.outputs.stop_after == ''");
    expect(upload?.with).toMatchObject({
      name: 'build-markers-${{ matrix.locale }}-${{ matrix.variant }}-${{ github.run_id }}',
      'retention-days': 14,
    });
    const cpuUpload = steps.find((step) => step.name === 'Upload CPU profile');
    expect(cpuUpload?.if).toContain('inputs.cpu_profile == true');
    expect(cpuUpload?.uses).toBe('actions/upload-artifact@v7');
    expect(cpuUpload?.with).toMatchObject({
      name: 'cpu-profile-${{ matrix.locale }}-${{ matrix.variant }}-${{ github.run_id }}',
      path: '/tmp/cpuprof/*.cpuprofile',
      'retention-days': 7,
      'if-no-files-found': 'warn',
    });
    const v8Upload = steps.find((step) => step.name === 'Upload V8 heap-space diagnostics');
    expect(v8Upload?.if).toContain('inputs.heap_diagnostics == true');
    expect(v8Upload?.with).toMatchObject({
      name: 'v8-heap-spaces-${{ matrix.locale }}-${{ matrix.variant }}-${{ github.run_id }}',
      path: '/tmp/build-v8-heap.json',
      'retention-days': 7,
      'if-no-files-found': 'warn',
    });
    const heapUpload = steps.find((step) => step.name === 'Upload sampled heap profile');
    expect(heapUpload?.if).toContain('inputs.heap_profile == true');
    expect(heapUpload?.with).toMatchObject({
      name: 'heap-profile-${{ matrix.locale }}-${{ matrix.variant }}-${{ github.run_id }}',
      path: '/tmp/heap-profile/*.heapprofile',
      'retention-days': 7,
      'if-no-files-found': 'warn',
    });
  });

  it('only enables monolith/compare for an explicit single-variant comparison', () => {
    expect(WORKFLOW.jobs['build-locale'].name).toBe('build-locale (${{ matrix.locale }}, ${{ matrix.variant }})');
    expect(WORKFLOW.jobs.monolith.if).toContain('inputs.compare_monolith == true');
    expect(WORKFLOW.jobs.monolith.if).toContain('inputs.stop_after_jobs_seo != true');
    expect(WORKFLOW.jobs.monolith.if).toContain("needs.matrix-setup.outputs.variant_count == '1'");
    expect(WORKFLOW.jobs.compare.if).toContain('inputs.compare_monolith == true');
    expect(WORKFLOW.jobs.compare.if).toContain('inputs.stop_after_jobs_seo != true');
    expect(WORKFLOW.jobs.compare.if).toContain("needs.matrix-setup.outputs.variant_count == '1'");
    expect(WORKFLOW.jobs.monolith.env.BUILD_BENCH).toBe('1');
  });
});
