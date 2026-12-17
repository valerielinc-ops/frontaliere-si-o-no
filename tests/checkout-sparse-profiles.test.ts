/**
 * Guard sui profili di sparse-checkout dei workflow.
 *
 * Contesto. Il checkout pieno di questo repo e' ~6'829 MB / 41'707 file, ma il
 * codice e' ~198 MB: il resto e' dato generato. Misurato sulle ultime 100 run
 * prima dell'intervento, il passo Checkout aveva mediana 123s, p90 211s e
 * max 686s. I workflow ora dichiarano, job per job, quali foglie pesanti NON
 * gli servono (`scripts/ci/apply-checkout-profiles.mjs`).
 *
 * Perche' serve un test. Il rischio di uno sparse checkout non e' il giorno in
 * cui lo scrivi: e' il mese dopo, quando qualcuno fa leggere `data/jobs/` a uno
 * script che prima non lo leggeva, e il job muore in produzione con ENOENT
 * mentre la CI resta verde. Questo test trasforma quel caso in un rosso.
 *
 * Il verso del confronto conta: escludere MENO del calcolato e' legittimo (e'
 * una scelta prudente scritta a mano), escludere DI PIU' no.
 */
import { describe, it, expect } from 'vitest';
import { builtinModules } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  verifyCheckoutProfiles,
  literalPathsIn,
  isExcludedBy,
  importedDataOrPublicPathsIn,
  pathsOutsideSparseRules,
  uncoveredAllowListCode,
  uncoveredAllowListOpenedFiles,
  openedByNameIn,
  materializedHeadPathsBeforeRuntime,
} from '../scripts/ci/verify-checkout-profiles.mjs';
import {
  BUCKETS,
  BASELINE_MB,
  TREE_MB,
  CROSSOVER_MB,
  checkoutEntryPoints,
  analyzeAll,
  bucketsReferencedBy,
  inlineModuleEntryPoints,
  transitiveClosure,
} from '../scripts/ci/checkout-profile-analyzer.mjs';
import { stripSourceComments } from '../scripts/lib/source-comments.mjs';
import { importSpecifiers } from '../scripts/ci/check-dependency-free-import-closure.mjs';
import {
  computeProfiledText,
  GLOBAL_TESTS_REQUIRED_SPARSE_PATHS,
  missingGlobalTestsSparsePaths,
  missingTypecheckSparsePaths,
  SOCIAL_COPY_REQUIRED_SPARSE_PATHS,
  sparseIncludesPath,
  TYPECHECK_REQUIRED_SPARSE_PATHS,
} from '../scripts/ci/apply-checkout-profiles.mjs';

const WF_DIR = path.join(process.cwd(), '.github/workflows');
const workflowFiles = fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f)).sort();

/**
 * L'analisi attraversa 204 workflow e segue la chiusura transitiva degli import.
 * Sul worktree sparse il costo misurato supera il minuto; un timeout esplicito
 * evita che il limite di Vitest (5s) o il vecchio cap locale interrompa la
 * verifica prima del risultato.
 */
const TIMEOUT = 180_000;

describe('profili di sparse-checkout', () => {
  it('il preflight di main materializza solo il verifier e i suoi helper', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'tests.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const job = workflow?.jobs?.['verify-main-push'];
    const checkout = job?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const paths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    expect(job?.if).toContain("github.event_name == 'push'");
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(paths).toEqual([
      '/scripts/ci/lib/constants.mjs',
      '/scripts/ci/lib/main-push-test-reuse.mjs',
      '/scripts/ci/verify-main-push-test-reuse.mjs',
    ]);
  });

  it('non interpreta un suffisso .sh dell allow-list come comando shell', () => {
    expect(checkoutEntryPoints([
      '/scripts/ci/overlay-durable-loop-fleet-ledger.sh',
      '/scripts/ci/loop-fleet-ledger-reconcile.mjs',
    ].join('\n'), {})).toEqual([]);
  });

  it('i monitor che committano solo extra espliciti non trascinano i bucket dati', () => {
    for (const file of [
      'auth-signup-subscriber-monitor.yml',
      'unsubscribe-credential-monitor.yml',
      'autologin-refusal-monitor.yml',
    ]) {
      const workflow = analyzeAll().find((w) => w.file === file);
      const job = workflow?.jobs.find((j) => j.jobId === 'check');
      expect(job, file).toBeDefined();
      expect(job!.needs, file).toContain('docs/');
      expect(job!.needs, file).not.toContain('data/jobs/');
      expect(job!.aboveCrossover, file).toBe(false);
    }
  }, TIMEOUT);

  it('usano la modalita non-cone: i pattern di negazione la richiedono', () => {
    const offenders: string[] = [];
    for (const f of workflowFiles) {
      const doc = YAML.parse(fs.readFileSync(path.join(WF_DIR, f), 'utf8'), { logLevel: 'silent' });
      for (const [jobId, job] of Object.entries<any>(doc?.jobs ?? {})) {
        const step = (job?.steps ?? []).find(
          (s: any) => typeof s?.uses === 'string' && s.uses.startsWith('actions/checkout@'),
        );
        const sparse = step?.with?.['sparse-checkout'];
        if (sparse === undefined) continue;
        if (!String(sparse).includes('!/')) continue; // allow-list: la modalita' cone va bene
        if (step.with['sparse-checkout-cone-mode'] !== false) offenders.push(`${f}:${jobId}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('mantiene l agent issue-fix sul codice ma non sull albero generato pesante', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'issue-fix.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const checkout = workflow?.jobs?.fix?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparse = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(sparse).toContain('/scripts/');
    expect(sparse).toContain('/packages/');
    expect(sparse).toContain('/data/canton-municipalities.json');
    expect(isExcludedBy(sparse, 'scripts/ci/report-workflow-failure.mjs')).toBe(false);
    expect(isExcludedBy(sparse, 'packages/articles/content/it/example.ts')).toBe(false);
    expect(sparse).not.toContain('/public/images/');
    expect(sparse).not.toContain('/data/jobs/');
  });

  it('misura il profilo issue-fix sullo stesso ref e con la stessa allow-list', () => {
    const issueFix = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'issue-fix.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const measurement = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'validate-modified-workflows.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const issueCheckout = issueFix?.jobs?.fix?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const measuredSteps = measurement?.jobs?.checkout_measurement?.steps ?? [];
    const fullCheckout = measuredSteps.find((step: any) => step?.name === 'Full checkout baseline');
    const sparseCheckout = measuredSteps.find((step: any) => step?.name === 'Issue-fix sparse checkout');
    const patterns = (step: any) => String(step?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    expect(measurement?.jobs?.validate?.outputs?.files).toBe('${{ steps.contracts.outputs.files }}');
    expect(String(measurement?.jobs?.checkout_measurement?.if ?? '')).toContain(
      "contains(needs.validate.outputs.files, '.github/workflows/issue-fix.yml')",
    );
    expect(fullCheckout?.with?.ref).toBe('${{ github.event.pull_request.head.sha || github.ref }}');
    expect(sparseCheckout?.with?.ref).toBe('${{ github.event.pull_request.head.sha || github.ref }}');
    expect(fullCheckout?.with?.['fetch-depth']).toBe(0);
    expect(sparseCheckout?.with?.['fetch-depth']).toBe(0);
    expect(fullCheckout?.with?.filter).toBe('blob:none');
    expect(sparseCheckout?.with?.filter).toBe('blob:none');
    expect(sparseCheckout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(patterns(sparseCheckout)).toEqual(patterns(issueCheckout));
    expect(measuredSteps.some((step: any) => String(step?.run ?? '').includes('measure-checkout-profile.mjs'))).toBe(true);
  });

  it('il checkout allow-list di L3 include il helper importato dal runner', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'loop-l3-job-quality.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const checkout = workflow?.jobs?.audit?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparsePaths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry) => entry.trim());
    const runner = fs.readFileSync(path.join(process.cwd(), 'scripts/ci/loop-l3-job-quality.mjs'), 'utf8');

    expect(runner).toMatch(/from ['"]\.\.\/lib\/https-url\.mjs['"]/);
    expect(sparsePaths).toContain('/scripts/lib/https-url.mjs');
  });

  it('il probe Source Liveness non trascina il tree generato nel checkout', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'source-liveness.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const checkout = workflow?.jobs?.liveness?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparsePaths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    expect(checkout?.with?.filter).toBe('blob:none');
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(sparsePaths).toEqual([
      '/.npmrc',
      '/package.json',
      '/package-lock.json',
      '/scripts/load-rc-env.mjs',
      '/scripts/check-source-liveness.mjs',
      '/scripts/lib/fetch-with-ref-timeout.mjs',
      '/scripts/lib/remote-config-template-url.mjs',
      '/scripts/lib/google-service-account-token.mjs',
      '/scripts/lib/source-liveness.mjs',
      '/scripts/lib/int-from-env.mjs',
      '/scripts/lib/monitor-scheda.mjs',
      '/scripts/lib/posthog-client.mjs',
      '/scripts/lib/ga4-service-account.mjs',
      '/scripts/lib/analytics-settled-window.mjs',
      '/scripts/lib/github-issue-creator.mjs',
    ]);
    expect(sparsePaths).not.toContain('/*');
    expect(sparsePaths).not.toContain('/scripts/');
  });

  it('misura Source Liveness confrontando parent e HEAD sullo stesso runner', () => {
    const source = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'source-liveness.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const measurement = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'validate-modified-workflows.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const job = measurement?.jobs?.source_liveness_measurement;
    const steps = job?.steps ?? [];
    const checkouts = steps.filter(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparsePaths = (step: any) => String(step?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);
    const sourceCheckout = source?.jobs?.liveness?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const parentSparse = checkouts.find((step: any) => step?.name === 'Sparse checkout parent');
    const headSparse = checkouts.find((step: any) => step?.name === 'Sparse checkout HEAD');

    expect(String(job?.if ?? '')).toContain(
      "contains(needs.validate.outputs.files, '.github/workflows/source-liveness.yml')",
    );
    expect(checkouts).toHaveLength(4);
    expect(checkouts.map((step: any) => step?.with?.['fetch-depth'])).toEqual([1, 1, 1, 1]);
    expect(checkouts.map((step: any) => step?.with?.filter)).toEqual([
      'blob:none',
      'blob:none',
      'blob:none',
      'blob:none',
    ]);
    expect(checkouts.map((step: any) => step?.with?.path)).toEqual([
      'source-liveness-parent-full',
      'source-liveness-parent-sparse',
      'source-liveness-head-full',
      'source-liveness-head-sparse',
    ]);
    expect(headSparse?.with?.filter).toBe('blob:none');
    expect(sparsePaths(headSparse)).toEqual(sparsePaths(sourceCheckout));
    expect(sparsePaths(parentSparse)).toEqual([
      '/*',
      '!/public/images/',
      '!/data/jobs/',
      '!/data/url-first-seen/',
      '!/data/seo-404-compat/',
      '!/data/translation-cache/',
      '!/packages/articles/content/',
      '!/data/all-known-job-slugs/',
      '!/data/orphan-enriched-data/',
      '!/public/data/',
      '!/data/related-search-candidates.json',
      '!/data/cf-hot-404s.json',
      '!/data/jobs-ai-cache.json',
      '!/data/dist-size-history.jsonl',
      '!/data/jobs-stats-history.json',
      '!/data/url-first-seen.json',
      '!/data/jobs-snapshots-history/',
      '!/data/slug-registry.json',
      '!/data/health-premiums/',
      '!/data/jobs-crawler-summaries/',
    ]);
    expect(steps.some((step: any) => String(step?.run ?? '').includes(
      'measure-source-liveness-checkout.mjs',
    ))).toBe(true);
    const measurementStep = steps.find((step: any) => String(step?.run ?? '').includes(
      'measure-source-liveness-checkout.mjs',
    ));
    expect(String(measurementStep?.run ?? '')).toContain('$RUNNER_TEMP');
    expect(String(measurementStep?.run ?? '')).toContain('$GITHUB_STEP_SUMMARY');
    expect(measurementStep?.env?.PARENT_SHA).toBe('${{ github.event.pull_request.base.sha || github.event.before }}');
    expect(measurementStep?.env?.HEAD_SHA).toBe('${{ github.event.pull_request.head.sha || github.sha }}');
    expect(String(measurementStep?.run ?? '')).toContain(
      '"${{ github.event.pull_request.base.sha || github.ref }}"',
    );
    expect(String(measurementStep?.run ?? '')).toContain(
      '"${{ github.event.pull_request.head.sha || github.sha }}"',
    );
    for (const name of [
      'source-liveness-parent-full',
      'source-liveness-parent-sparse',
      'source-liveness-head-full',
      'source-liveness-head-sparse',
    ]) {
      expect(steps.some((step: any) => String(step?.run ?? '').includes(`${name}.start`))).toBe(true);
      expect(steps.some((step: any) => String(step?.run ?? '').includes(`${name}.end`))).toBe(true);
    }
  });

  it('il gate promotion include il helper del controllo di ingresso diretto', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'deploy.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const checkout = workflow?.jobs?.['validate-promotion-trigger']?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparsePaths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    expect(sparsePaths).toContain('/scripts/ci/translation-deploy-handoff.mjs');
    expect(sparsePaths).toContain('/scripts/lib/is-invoked-directly.mjs');
    expect(isExcludedBy(sparsePaths, 'scripts/lib/is-invoked-directly.mjs')).toBe(false);
  });

  it('estrae solo import veri verso data/public, non stringhe letterali generiche (issue #6149)', () => {
    // `tsc` risolve gli specificatori di import sul disco, non le stringhe
    // passate a `fs.readFileSync` a runtime: quelle le legge il codice quando
    // gira, non il compilatore. Falso positivo reale misurato su
    // build-plugins/*.ts prima di questo restringimento.
    expect([...importedDataOrPublicPathsIn("import x from '../../data/foo.json';")]).toEqual(['data/foo.json']);
    expect([...importedDataOrPublicPathsIn("const p = 'data/foo.json';")]).toEqual([]);
    // import multi-riga (named import lunghi)
    const multiline = "import {\n  a,\n  b,\n} from '../public/data/x.json';";
    expect([...importedDataOrPublicPathsIn(multiline)]).toEqual(['public/data/x.json']);
    // «from» isolato in prosa inglese dentro un commento non e' un import —
    // falso positivo reale osservato in build-plugins/jobsSeoPagesPlugin.ts.
    expect([...importedDataOrPublicPathsIn('// Local placeholder served from `public/images/x.svg`.')]).toEqual([]);
  });

  it('lascia sempre presente la coda leggera: i bucket sono solo foglie pesanti', () => {
    // La sicurezza dell'operazione poggia su questo: cio' che e' escludibile e'
    // un elenco chiuso di percorsi grandi e nominati. Un file piccolo che
    // l'analisi non ha visto resta nel checkout comunque.
    const table = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'scripts/ci/checkout-buckets.json'), 'utf8'));
    expect(table.minMb).toBeGreaterThanOrEqual(10);
    for (const b of BUCKETS) expect(b.mb).toBeGreaterThanOrEqual(table.minMb);
    expect(BASELINE_MB).toBeGreaterThan(0);
    expect(BASELINE_MB).toBeLessThan(TREE_MB * 0.1);
  });

  it('il checkout sparse del typecheck porta il symlink e il target del corpus', () => {
    const source = fs.readFileSync(path.join(WF_DIR, 'tests.yml'), 'utf8');
    expect(missingTypecheckSparsePaths(source, 'tests.yml')).toEqual([]);
    expect(TYPECHECK_REQUIRED_SPARSE_PATHS).toEqual([
      '/data/blog-articles-data.ts',
      '/data/blogImageCdnMirror.ts',
      '/packages/articles/content/blog-articles-data.ts',
      '/packages/articles/content/blogImageCdnMirror.ts',
    ]);
    expect(fs.lstatSync(path.join(process.cwd(), 'data/blogImageCdnMirror.ts')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), 'data/blogImageCdnMirror.ts'))).toBe(true);
    expect(fs.readlinkSync(path.join(process.cwd(), 'data/blogImageCdnMirror.ts'))).toBe(
      '../packages/articles/content/blogImageCdnMirror.ts',
    );
  });

  it('il profilo globale materializza tutti gli input runtime del build', () => {
    const source = fs.readFileSync(path.join(WF_DIR, 'tests.yml'), 'utf8');
    expect(missingGlobalTestsSparsePaths(source, 'tests.yml')).toEqual([]);
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/data/fuel-prices.json');
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/public/data/fuel-prices.json');
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/data/blogImageCdnMirror.ts');
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/data/swiss-articles-data.ts');
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/packages/articles/content/blogImageCdnMirror.ts');
    expect(GLOBAL_TESTS_REQUIRED_SPARSE_PATHS).toContain('/packages/articles/content/seo/seo-blog-7.ts');
  });

  it('se il profilo globale perde un artefatto, il verifier lo segnala', () => {
    const source = `jobs:\n  vitest:\n    steps:\n      - uses: actions/checkout@v7\n        with:\n          sparse-checkout: |\n            /scripts/\n            /data/\n            /packages/articles/content/blog-articles-data.ts\n            /packages/articles/content/swiss-articles-data.ts\n            /packages/articles/content/blogArticleIds.ts\n            /packages/articles/content/routerBlogData.ts\n            /packages/articles/content/routerSwissData.ts\n            /packages/articles/content/blogImageCdnMirror.ts\n            /packages/articles/content/blog-meta-*.ts\n            /packages/articles/content/seo/seo-blog*.ts\n            /packages/articles/content/seo/seoMetadataType.ts\n          sparse-checkout-cone-mode: false\n`;
    const missing = missingGlobalTestsSparsePaths(source, 'synthetic.yml');
    expect(missing).toContain('synthetic.yml:vitest:/public/data/fuel-prices.json');
  });

  it('se un profilo typecheck esclude il target, --check lo segnala esplicitamente', () => {
    const source = `jobs:\n  typecheck:\n    steps:\n      - uses: actions/checkout@v7\n        with:\n          sparse-checkout: |\n            /scripts/\n            !/data/\n            !/packages/articles/content/\n      - run: npm run typecheck:gate\n`;
    expect(missingTypecheckSparsePaths(source, 'synthetic.yml')).toEqual([
      'synthetic.yml:typecheck:/data/blog-articles-data.ts',
      'synthetic.yml:typecheck:/data/blogImageCdnMirror.ts',
      'synthetic.yml:typecheck:/packages/articles/content/blog-articles-data.ts',
      'synthetic.yml:typecheck:/packages/articles/content/blogImageCdnMirror.ts',
    ]);
  });

  it('ignora un checkout secondario in una sottodirectory: tsc non gira li', () => {
    const source = `jobs:\n  typecheck:\n    steps:\n      - uses: actions/checkout@v7\n        with:\n          sparse-checkout: |\n            /data/\n            /packages/articles/content/blog-articles-data.ts\n            /packages/articles/content/blogImageCdnMirror.ts\n      - run: npm run typecheck:gate\n      - uses: actions/checkout@v7\n        with:\n          path: trusted-main\n          sparse-checkout: |\n            /scripts/ci/x.mjs\n`;
    expect(missingTypecheckSparsePaths(source, 'synthetic.yml')).toEqual([]);
  });

  it('riconosce un percorso escluso — la prova che il guard puo davvero fallire', () => {
    // Il caso reale che ha fatto scattare questo controllo: `public/data/` escluso
    // mentre `scripts/ci/guard-data-integrity.mjs` lo legge.
    const excluded = ['public/images/', 'public/data/', 'data/jobs-stats-history.json'];
    expect(isExcludedBy(excluded, 'public/data/jobs.json')).toBe(true);
    expect(isExcludedBy(excluded, 'data/jobs-stats-history.json')).toBe(true);
    // e non deve sbagliare per prefisso: un file direttamente sotto data/ NON
    // sta in `data/jobs/`.
    expect(isExcludedBy(['data/jobs/'], 'data/legacy-cache.json')).toBe(false);
    expect(isExcludedBy(excluded, 'scripts/lib/x.mjs')).toBe(false);
  });

  it('rispetta una reinclusione sparse dopo una negazione', () => {
    const patterns = ['!/data/', '/data/loop-fleet/'];
    expect(isExcludedBy(patterns, 'data/other.json')).toBe(true);
    expect(isExcludedBy(patterns, 'data/loop-fleet/loop-registry.json')).toBe(false);
  });

  it('estrae i percorsi letterali anche dentro un array', () => {
    // La forma che l'analizzatore aveva mancato: due percorsi in un array
    // letterale, dove la normalizzazione delle forme spezzate li fondeva.
    const found = literalPathsIn("const DATA_PREFIXES = ['data/x.json', 'public/data/y.json'];");
    expect([...found].sort()).toEqual(['data/x.json', 'public/data/y.json']);
    expect([...literalPathsIn("readFileSync('../data/z.json')")]).toEqual(['data/z.json']);
    // una URL non e' un percorso locale: il chiamante la scarta col set dei file tracciati
    expect([...literalPathsIn('`${CDN}/data/blog-index.json`')]).toEqual([]);
    expect([...literalPathsIn("// data/jobs-ai-cache.json\nconst file = 'docs/social-ai-automation.md'; // docs/ignored.md")])
      .toEqual(['docs/social-ai-automation.md']);
    expect([...literalPathsIn("pattern=data/jobs/*\nneeded='public/data/needed.json'", 'scripts/check.sh')])
      .toContain('public/data/needed.json');
  });

  it('non conta percorsi citati solo nei commenti del codice', () => {
    const source = stripSourceComments("// data/jobs-ai-cache.json\nconst file = readFileSync('scripts/a.mjs');");
    expect([...bucketsReferencedBy(source)])
      .not.toContain('data/jobs-ai-cache.json');
    expect([...literalPathsIn("// docs/ignored.md\nconst file = 'docs/social-ai-automation.md';")])
      .toEqual(['docs/social-ai-automation.md']);
    expect([...importedDataOrPublicPathsIn("// import content from 'data/ignored.json';\nconst content = 'ok';")])
      .toEqual([]);
  });

  it('l analisi isolata non scambia identificatori Firestore per percorsi del checkout', () => {
    const strictBuckets = (source: string) => bucketsReferencedBy(source, { strictPathTokens: true });
    expect([...strictBuckets("const docs = await orderRef.collection('automation').get();")])
      .not.toContain('docs/');
    expect([...strictBuckets("const names = fs.readdirSync('docs');")])
      .toContain('docs/');
    expect([...strictBuckets("const dir = path.join(ROOT, 'data', 'jobs');")])
      .toContain('data/jobs/');
  });

  it('non combina token di bucket da moduli indipendenti', () => {
    const workflow = analyzeAll().find((item) => item.file === 'deploy-cloud-functions.yml');
    const job = workflow?.jobs.find((item) => item.jobId === 'deploy-functions');
    expect(job?.needs).not.toContain('docs/');
    expect(job?.needs).not.toContain('public/data/');
    expect(job?.needs).not.toContain('data/jobs/');
    expect(job?.aboveCrossover).toBe(false);
  }, TIMEOUT);

  it('preserva regex dopo un commento a blocco e il codice successivo', () => {
    const source = 'const r = /* c */ /[/*]/;\nconst x = import("./real.mjs");';
    const expected = source.replace('/* c */', '       ');
    expect(stripSourceComments(source)).toBe(expected);
  });

  it('restituisce invariato il sorgente senza delimitatori di commento', () => {
    const source = 'const value = 1;\nexport const label = "plain";';
    expect(stripSourceComments(source)).toBe(source);
  });

  it('preserva regex su una nuova riga dopo ASI', () => {
    const source = 'const n = 1\n/[/*]/;\nconst x = import("./real.mjs");';
    const code = stripSourceComments(source);
    expect(code).toContain('/[/*]/;');
    expect(code).toContain('const x = import("./real.mjs");');
  });

  it('non scambia una divisione a capo per una regex senza chiusura sulla riga', () => {
    const source = 'const n = 1\n/2;\nconst x = import("./real.mjs");';
    expect(stripSourceComments(source)).toBe(source);
  });

  it('mantiene entrambi i terminatori CRLF di un commento di riga', () => {
    const source = '// comment\r\nconst after = 1;';
    const expected = source.replace('// comment', ' '.repeat('// comment'.length));
    expect(stripSourceComments(source)).toBe(expected);
  });

  it('riprende il template dopo graffe annidate e un commento nel placeholder', () => {
    const source = 'const value = `outer ${(() => { /* } */ return { nested: { value: 1 } }; })()}`;\nconst after = import("./real.mjs");';
    const code = stripSourceComments(source);
    expect(code).toContain('return { nested: { value: 1 } };');
    expect(code).toContain('const after = import("./real.mjs");');
    expect(code).not.toContain('/* } */');
  });

  it('preserva gli offset UTF-16 del codice dopo emoji nei commenti', () => {
    const source = `const label = "📣"; // data/jobs-ai-cache.json\nimport content from 'data/live.json';`;
    const code = stripSourceComments(source);
    expect(code).toHaveLength(source.length);
    expect(code).toContain("import content from 'data/live.json';");
    expect(code).not.toContain('data/jobs-ai-cache.json');
  });

  it('il job social esclude docs solo quando gli input editoriali puntuali restano coperti', () => {
    const workflow = analyzeAll().find((w) => w.file === 'social-copy-pack.yml');
    const job = workflow?.jobs.find((j) => j.jobId === 'generate');
    expect(job?.needs).not.toContain('docs/');
    expect(job?.exclude).toContain('docs/');
  });

  it('nessun job resta sparse sopra la soglia di convenienza', () => {
    // Misurato: sopra ~1,5 GB di checkout residuo lo sparse e' piu' LENTO del
    // fetch unico, perche' `filter:blob:none` sposta i blob su una seconda
    // richiesta pigra. Un profilo li' sopra e' un difetto, non un'ottimizzazione.
    const bad: string[] = [];
    for (const wf of analyzeAll()) {
      for (const job of wf.jobs) {
        if (job.exclude.length && job.checkoutMb > CROSSOVER_MB) bad.push(`${wf.file}:${job.jobId}`);
      }
    }
    expect(bad).toEqual([]);
  }, TIMEOUT);

  it('porta a checkout pieno i profili nella fascia misurata come lenta con lazy blob', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    for (const file of [
      'update-exchange-history.yml',
      'update-fuel-prices.yml',
      'quality-alerts.yml',
    ]) {
      const workflow = analyzeAll().find((w) => w.file === file);
      const job = workflow?.jobs.find((j) => j.hasCheckout);
      expect(job, file).toBeDefined();
      expect(job!.checkoutMb, file).toBeGreaterThan(CROSSOVER_MB);

      const generated = computeProfiledText(path.join(WF_DIR, file), pkg.scripts);
      expect(generated.text, file).not.toContain('# checkout sparse: generato da scripts/ci/apply-checkout-profiles.mjs');
    }
  }, TIMEOUT);

  it('un job opaco (build/test) non esclude nulla', () => {
    // Un job che builda o testa il sito raggiunge l'albero per vie che nessuna
    // analisi di import vede (glob dei plugin Vite, fixture). Deve restare pieno.
    const bad: string[] = [];
    for (const wf of analyzeAll()) {
      for (const job of wf.jobs) {
        if (job.opaqueBy.length && job.exclude.length) bad.push(`${wf.file}:${job.jobId}`);
      }
    }
    expect(bad).toEqual([]);
  }, TIMEOUT);

  it('il job snapshot di articles-performance-snapshot.yml include packages/articles/content/ (issue #6319 — symlink invisibile)', () => {
    // `services/seo/seo-blog-2.ts` (e i suoi fratelli) sono symlink verso
    // `packages/articles/content/seo/...`: un job che li legge non nomina mai
    // la stringa del bucket reale, quindi senza risoluzione degli alias
    // l'analyzer lo escludeva -> ENOENT a runtime sotto sparse-checkout.
    const wf = analyzeAll().find((w) => w.file === 'articles-performance-snapshot.yml');
    const job = wf?.jobs.find((j) => j.jobId === 'snapshot');
    expect(job?.needs).toContain('packages/articles/content/');
  }, TIMEOUT);

  it('il job Codex social include i riferimenti editoriali letti dal prompt', () => {
    const file = path.join(WF_DIR, 'social-copy-pack.yml');
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    const { text } = computeProfiledText(file, pkg.scripts);
    const workflow = YAML.parse(text, { logLevel: 'silent' });
    const checkout = workflow.jobs.generate.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    const sparse = checkout?.with?.['sparse-checkout'];

    expect(sparse).toBeDefined();
    for (const requiredPath of SOCIAL_COPY_REQUIRED_SPARSE_PATHS) {
      expect(sparseIncludesPath(sparse, requiredPath.slice(1)), requiredPath).toBe(true);
    }
  }, TIMEOUT);

  it('il prewarm OG include le slice job e i byte dei loghi usati nella cache', () => {
    const file = path.join(WF_DIR, 'og-jobs-cache-prewarm.yml');
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    const { text } = computeProfiledText(file, pkg.scripts);
    const workflow = YAML.parse(text, { logLevel: 'silent' });
    for (const [jobId, requiredPaths] of [
      ['prepare', ['data/jobs/by-crawler/example.json', 'public/images/brands/example.webp']],
      ['render', ['public/images/brands/example.webp']],
    ] as const) {
      const checkout = workflow.jobs[jobId].steps.find((step: any) => step.uses === 'actions/checkout@v7');
      const sparse = checkout?.with?.['sparse-checkout'] ?? '/*';
      for (const requiredPath of requiredPaths) {
        expect(sparseIncludesPath(sparse, requiredPath), `${jobId}: ${requiredPath}`).toBe(true);
      }
    }
  }, TIMEOUT);

});

describe('dipendenze runtime dei job workflow', () => {
  it('installa prima degli script ogni pacchetto importato dal job sync', () => {
    const workflow = YAML.parse(fs.readFileSync(path.join(WF_DIR, 'sync-articles-sitemaps.yml'), 'utf8'), {
      logLevel: 'silent',
    });
    const job = workflow.jobs.sync;
    const steps = job.steps as Array<Record<string, unknown>>;
    const packageJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    const packageLock = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package-lock.json'), 'utf8'));
    const stepEntries = steps.map((step) => checkoutEntryPoints(JSON.stringify(step), packageJson.scripts));
    const firstRuntimeStep = stepEntries.findIndex((entries) => entries.length > 0);
    const installStep = steps.findIndex((step) => typeof step.run === 'string'
      && /(?:^|\n)\s*npm\s+(?:ci|install)(?:\s|$)/.test(step.run));
    const entries = [...new Set(stepEntries.flat())];
    const packageImports = new Map<string, string>();
    for (const { rel, src } of transitiveClosure(entries)) {
      for (const specifier of importSpecifiers(src)) {
        if (specifier.startsWith('.') || specifier.startsWith('/')
          || specifier.startsWith('node:') || builtinModules.includes(specifier)) continue;
        if (!packageImports.has(specifier)) packageImports.set(specifier, rel);
      }
    }
    const declared = new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
      ...Object.keys(packageJson.optionalDependencies ?? {}),
    ]);
    const packageName = (specifier: string) => specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    const missing = [...packageImports.keys()].filter((specifier) => !declared.has(packageName(specifier)));
    const unlocked = [...packageImports.keys()].filter((specifier) => {
      const name = packageName(specifier);
      return !packageLock.packages?.[`node_modules/${name}`]?.version;
    });

    expect(firstRuntimeStep).toBeGreaterThanOrEqual(0);
    expect(installStep).toBeGreaterThanOrEqual(0);
    expect(installStep).toBeLessThan(firstRuntimeStep);
    expect([...packageImports.keys()]).toContain('typescript');
    expect(missing).toEqual([]);
    expect(unlocked).toEqual([]);
  }, TIMEOUT);
});

/**
 * Allow-list sparse (issue di #9835). Fino al 2026-09-25 `verifyCheckoutProfiles`
 * saltava ogni sparse che non comincia con `/*` («non li si giudica qui»), e
 * l'analizzatore seguiva i symlink solo se il bersaglio era materializzato,
 * risolvendone gli import dalla cartella del LINK. #9835 e' cosi' arrivata su
 * main con un watchdog che importava `build-plugins/shared/articleSectionCore.mjs`
 * — symlink verso `packages/articles/engine/shared/` — senza il bersaglio nella
 * sua allow-list: ERR_MODULE_NOT_FOUND alla prima run (36128534394) con la CI
 * verde. Questi casi falliscono senza il fix.
 */
describe('allow-list sparse: il codice caricato deve essere materializzato', () => {
  const OLD_WATCHDOG_LIST = [
    'scripts/runtime-reliability-watch.mjs',
    'scripts/',
    'scripts/load-rc-env.mjs',
    'scripts/lib/**',
    'infra/cloudflare-worker/**',
    'build-plugins/shared/cantonResolvers.mjs',
    'build-plugins/shared/articleSectionCore.mjs',
  ];
  const WATCHDOG_ENTRIES = ['scripts/runtime-reliability-watch.mjs', 'scripts/load-rc-env.mjs', 'scripts/lib/github-issue-creator.mjs'];

  it('la chiusura contiene il symlink E il suo bersaglio', () => {
    // La verita' del link e' git, non il filesystem: il caso vale anche dove il
    // bersaglio non e' materializzato.
    const closure = transitiveClosure(['scripts/ci/cdn-chunk-graph.mjs'], { staticOnly: true }).map((r) => r.rel);
    expect(closure).toContain('build-plugins/shared/articleSectionCore.mjs');
    expect(closure).toContain('packages/articles/engine/shared/articleSectionCore.mjs');
  });

  it('boccia la allow-list del watchdog arrivata su main con #9835, e accetta quella corretta', () => {
    // The core now also imports its generated sibling (canton sections), which
    // the #9835 list misses for the same reason: both targets are reported.
    // The new home freshness import reaches the Worker route table, adding
    // these shared modules to the loaded closure as well.
    expect(uncoveredAllowListCode(OLD_WATCHDOG_LIST, WATCHDOG_ENTRIES, { cone: false }).sort())
      .toEqual([
        'build-plugins/shared/fuelRouteSlugs.mjs',
        'build-plugins/shared/redirectStubMarker.mjs',
        'build-plugins/shared/weeklyEmployersRoutes.mjs',
        'packages/articles/engine/shared/articleSectionCore.mjs',
        'packages/articles/engine/shared/cantonArticleSectionCore.generated.mjs',
        'services/publicConfigConstants.mjs',
      ]);
    const doc = YAML.parse(fs.readFileSync(path.join(WF_DIR, 'runtime-reliability-watch.yml'), 'utf8'));
    const checkout = doc.jobs.watch.steps.find((st: any) => String(st?.uses).startsWith('actions/checkout@'));
    const lines = String(checkout.with['sparse-checkout']).split('\n').map((l: string) => l.trim()).filter(Boolean);
    expect(uncoveredAllowListCode(lines, WATCHDOG_ENTRIES, { cone: false })).toEqual([]);
  }, TIMEOUT);

  it('riconosce un file aperto per nome dalla radice, non una stringa qualsiasi', () => {
    // `PROJECT_ROOT` e non `ROOT`: lo scanner dei dati vivi legge `join(ROOT`
    // in un test come una lettura dal checkout, anche dentro una stringa, e
    // con il `data/jobs/` nominato piu' sopra segnalava questo file.
    const source = [
      "const workflow = resolve(process.cwd(), '.github/workflows/deploy-request.yml');",
      "const ledger = path.join(PROJECT_ROOT, 'data/blog-cover-ledger.json');",
      "const policy = fs.readFileSync('./scripts/ci/policy.json', 'utf8');",
      "console.log('rigenera con scripts/ci/apply-checkout-profiles.mjs');",
      "const output = path.join(outDir, 'report.json');",
    ].join('\n');
    expect([...openedByNameIn(source)].sort()).toEqual([
      '.github/workflows/deploy-request.yml',
      'data/blog-cover-ledger.json',
      'scripts/ci/policy.json',
    ]);
  });

  it('verifica la allow-list del reconciler publish, inclusi i moduli importati', () => {
    const OLD_DISPATCHER_LIST = [
      '/scripts/ci/lib/run-listing-window.mjs',
      '/scripts/lib/is-invoked-directly.mjs',
      '/scripts/lib/githubApiHeaders.mjs',
      '/scripts/ci/publish-receipts.mjs',
      // publish-receipts.mjs imports the file-free IT group contract; the old
      // list is only meant to lack the reconciler itself.
      '/scripts/ci/it-shard-group-contract.mjs',
      '/functions/src/githubApiHeaders.js',
    ];
    const DISPATCHER_ENTRIES = [
      'scripts/ci/request-latest-publish.mjs',
      'scripts/ci/publish-receipts.mjs',
      'scripts/ci/lib/run-listing-window.mjs',
      'scripts/lib/is-invoked-directly.mjs',
      'scripts/lib/githubApiHeaders.mjs',
    ];
    // The old list lacks the reconciler and the modules it imports for the
    // classified publish retry (classifier, evidence reader, blocked issue,
    // rebuild request).
    expect([...uncoveredAllowListCode(OLD_DISPATCHER_LIST, DISPATCHER_ENTRIES, { cone: false })].sort())
      .toEqual([
        'scripts/ci/deploy-failure-classifier.mjs',
        'scripts/ci/deploy-rearm-request.mjs',
        'scripts/ci/lib/deploy-blocked-issue.mjs',
        'scripts/ci/lib/deploy-job-failure-signature.mjs',
        'scripts/ci/lib/deploy-run-evidence.mjs',
        'scripts/ci/request-latest-publish.mjs',
        'scripts/lib/int-from-env.mjs',
      ]);
    const doc = YAML.parse(fs.readFileSync(path.join(WF_DIR, 'deploy-request.yml'), 'utf8'));
    const checkout = doc.jobs.request.steps.find((st: any) => String(st?.uses).startsWith('actions/checkout@'));
    const lines = String(checkout.with['sparse-checkout']).split('\n').map((l: string) => l.trim()).filter(Boolean);
    expect(uncoveredAllowListOpenedFiles(lines, DISPATCHER_ENTRIES, { cone: false })).toEqual([]);
  }, TIMEOUT);

  it('verifica davvero le allow-list, non le salta', () => {
    // Pavimento sul numero, non uguaglianza: se lo scanner smette di
    // riconoscerle, l'insieme dei problemi resta vuoto e il guard sopra passa
    // VERDE su un repo rotto — il modo in cui questo controllo era gia' morto.
    const { allowListsVerified } = verifyCheckoutProfiles();
    expect(allowListsVerified).toBeGreaterThanOrEqual(30);
  }, TIMEOUT);

  it('nessuna allow-list sparse lascia fuori codice che il job carica o apre per nome', () => {
    // Prima di questo test il verifier girava solo da riga di comando: #21511 ha
    // fatto importare a `locale-router.js` `build-plugins/shared/weeklyEmployersRoutes.mjs`
    // e le allow-list di `post-deploy-validate-dist.yml` (fast-gate) e di
    // `license-audit.yml` non lo materializzavano. Il primo ha tenuto rosse 5 run
    // consecutive di `deploy-publish.yml` (ERR_MODULE_NOT_FOUND nello step
    // "Build non-IT sitemap family bridge evidence"), con la CI della PR verde.
    // Ora l'import che esce da un'allow-list rende rossa la PR che lo introduce.
    const { allowListProblems } = verifyCheckoutProfiles();
    expect(allowListProblems).toEqual([]);
  }, TIMEOUT);

  it('il fast-gate del publisher materializza tutto il codice che carica, non solo i suoi entry point', () => {
    const doc = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'post-deploy-validate-dist.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const checkout = doc.jobs['fast-gate'].steps.find((st: any) => String(st?.uses).startsWith('actions/checkout@'));
    const lines = String(checkout.with['sparse-checkout']).split('\n').map((l: string) => l.trim()).filter(Boolean);
    const entries = [
      'scripts/ci/publisher-fast-gate.mjs',
      'scripts/ci/build-sitemap-family-bridge-evidence.mjs',
    ];
    expect(uncoveredAllowListCode(lines, entries, { cone: false })).toEqual([]);

    // L'elenco che ha rotto 5 run (49551857795 ... 49795011763): stesso job
    // senza le due righe aggiunte da #21904. Il guard deve nominarle entrambe.
    const OLD_FAST_GATE_LIST = lines.filter((l: string) => ![
      'build-plugins/shared/weeklyEmployersRoutes.mjs',
      'scripts/lib/retired-job-postings.mjs',
    ].includes(l.replace(/^\//, '')));
    expect(OLD_FAST_GATE_LIST.length).toBe(lines.length - 2);
    expect(uncoveredAllowListCode(OLD_FAST_GATE_LIST, entries, { cone: false }).sort()).toEqual([
      'build-plugins/shared/weeklyEmployersRoutes.mjs',
      'scripts/lib/retired-job-postings.mjs',
    ]);
  }, TIMEOUT);

  it('decide la corrispondenza con git, sintassi non-cone e cone', () => {
    const paths = ['scripts/x.mjs', 'scripts/ci/y.mjs', 'nested/scripts/z.mjs', 'build-plugins/a.mjs', 'root.json'];
    // non-cone: `scripts/` vale a ogni profondita', una negazione ancorata toglie.
    expect(pathsOutsideSparseRules(['scripts/', '!/scripts/ci/'], paths, { cone: false }))
      .toEqual(['scripts/ci/y.mjs', 'build-plugins/a.mjs', 'root.json']);
    // cone: directory intere, i file della radice sempre inclusi.
    expect(pathsOutsideSparseRules(['scripts'], paths, { cone: true }))
      .toEqual(['nested/scripts/z.mjs', 'build-plugins/a.mjs']);
  });

  it('segue gli import statici di heredoc e `node -e`, non quelli dinamici', () => {
    const text = [
      "node --input-type=module <<'NODE'",
      "import { probeRuntime } from './scripts/runtime-reliability-watch.mjs';",
      'NODE',
      'node -e "import(\'./scripts/lazy-only.mjs\')"',
    ].join('\n');
    expect(inlineModuleEntryPoints(text)).toEqual(['scripts/runtime-reliability-watch.mjs']);
  });
});

describe('materializzazioni sparse dichiarate nel workflow', () => {
  it('copre solo i file tracked copiati da HEAD prima dell esecuzione nell observer', () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.join(WF_DIR, 'retired-jobs-archive-observer.yml'), 'utf8'),
      { logLevel: 'silent' },
    );
    const job = workflow?.jobs?.observe;
    const checkout = job?.steps?.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const materialized = materializedHeadPathsBeforeRuntime(job?.steps);

    expect(String(checkout?.with?.['sparse-checkout'] ?? '').trim()).toBe('scripts');
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(true);
    expect([...materialized].sort()).toEqual([
      '.github/backfill-expired-from-history-progress.tsv',
      'build-plugins/shared/cantonResolvers.mjs',
      'data/canton-municipalities.json',
      'data/canton-url-slugs.json',
      'data/swiss-locality-postal-codes.json',
    ]);
  });

  it.each([
    [
      'destination differs from source',
      'git show "HEAD:data/canton-url-slugs.json" > data/other.json',
    ],
    [
      'source is not HEAD',
      'git show "origin/main:data/canton-url-slugs.json" > data/canton-url-slugs.json',
    ],
    [
      'source is not tracked',
      'git show "HEAD:data/not-a-tracked-file.json" > data/not-a-tracked-file.json',
    ],
  ])('does not cover a %s', (_description, copyCommand) => {
    const materialized = materializedHeadPathsBeforeRuntime([
      { run: 'mkdir -p data' },
      { run: copyCommand },
      { run: 'node scripts/ci/check-retired-jobs-archived.mjs' },
    ]);

    expect([...materialized]).toEqual([]);
  });

  it('non copre materiale dichiarato dopo il primo comando runtime', () => {
    const materialized = materializedHeadPathsBeforeRuntime([
      { run: 'node scripts/ci/check-retired-jobs-archived.mjs' },
      { run: 'mkdir -p data\ngit show "HEAD:data/canton-url-slugs.json" > data/canton-url-slugs.json' },
    ]);

    expect([...materialized]).toEqual([]);
  });
});

/**
 * Drip della newsletter: checkout parziale (perf-plan email senders, punto 4).
 *
 * Il checkout pieno del drip costava ~135-141 s per leggere da Firestore
 * e spedire. Il profilo era stato tolto in #11775 perche' l'analisi lessicale
 * metteva `data/jobs/` (702 MB) nei `needs` per un indizio debole (costante
 * `JOBS: 'jobs'`, frasi dei cataloghi di traduzione): il profilo risultante
 * pesava oltre 1 GB e il fetch pigro lo rendeva piu' lento del checkout pieno.
 * Ora l'analisi del drip e' stretta (per modulo, senza commenti, senza cataloghi
 * di traduzione) e il profilo e' sotto i 400 MB. Il winback resta a checkout
 * pieno perche' la CI, su un albero completo, trova nella sua chiusura 6.829 MB
 * di dipendenze (`data/jobs/`, `public/images/` e altri percorsi), che un
 * worktree sparse privo di `data/` e `public/` non mostra.
 *
 * Il test fallisce se un modulo importato dallo script, un percorso letterale
 * dei suoi moduli o un import di dati esce dal profilo: e' il caso del mese dopo,
 * quando qualcuno fa leggere `data/jobs/` a un modulo che prima non lo leggeva.
 */
describe('drip: checkout parziale', () => {
  const CASES = [
    { file: 'send-onboarding-drip.yml', job: 'drip', maxMb: 400 },
  ];
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));

  const load = (file: string, jobId: string) => {
    const workflow = YAML.parse(fs.readFileSync(path.join(WF_DIR, file), 'utf8'), { logLevel: 'silent' });
    const job = workflow?.jobs?.[jobId];
    const checkouts = (job?.steps ?? []).filter(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    const sparse = String(checkouts[0]?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim())
      .filter(Boolean);
    return { job, checkouts, sparse };
  };

  it('drip: il winback resta a checkout pieno', () => {
    const file = 'newsletter-dormant-winback.yml';
    const source = fs.readFileSync(path.join(WF_DIR, file), 'utf8');
    const workflow = YAML.parse(source, { logLevel: 'silent' });
    const job = workflow?.jobs?.['dormant-winback'];
    const checkout = (job?.steps ?? []).find(
      (step: any) => step?.name === 'Checkout' && typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );

    expect(checkout).toBeDefined();
    expect(checkout?.with?.['sparse-checkout']).toBeUndefined();
    expect(source).toContain('checkout profile: intentionally full');
  });

  for (const { file, job: jobId, maxMb } of CASES) {
    it(`${file}: profilo sparse non-cone senza passo che lo disabilita`, () => {
      const { job, checkouts, sparse } = load(file, jobId);
      expect(checkouts).toHaveLength(1);
      expect(checkouts[0].with['sparse-checkout-cone-mode']).toBe(false);
      expect(sparse[0]).toBe('/*');
      // Le due foglie pesanti che i job non leggono sono escluse.
      expect(sparse).toContain('!/data/jobs/');
      expect(sparse).toContain('!/public/images/');
      const runs = (job.steps ?? []).map((step: any) => String(step?.run ?? '')).join('\n');
      expect(runs).not.toMatch(/sparse-checkout\s+(?:disable|set|add)/);
      expect(fs.readFileSync(path.join(WF_DIR, file), 'utf8')).not.toContain('checkout profile: intentionally full');
    });

    it(`${file}: il checkout risultante resta sotto la soglia di convenienza`, () => {
      const analysis = analyzeAll().find((w) => w.file === file);
      const analyzed = analysis?.jobs.find((j) => j.jobId === jobId);
      expect(analyzed).toBeDefined();
      expect(analyzed!.aboveCrossover).toBe(false);
      expect(analyzed!.needs).not.toContain('data/jobs/');
      expect(analyzed!.needs).not.toContain('public/images/');
      expect(analyzed!.checkoutMb).toBeLessThanOrEqual(maxMb);
      expect(analyzed!.checkoutMb).toBeLessThan(CROSSOVER_MB);
    }, TIMEOUT);

    it(`${file}: nessun modulo importato, percorso letterale o import di dati esce dal profilo`, () => {
      const { job, sparse } = load(file, jobId);
      const runs = (job.steps ?? []).map((step: any) => String(step?.run ?? '')).join('\n');
      const entries = checkoutEntryPoints(runs, pkg.scripts);
      expect(entries.length).toBeGreaterThan(0);
      const closure = transitiveClosure(entries);
      expect(closure.length).toBeGreaterThan(10);

      const outside: string[] = [];
      for (const { rel, src } of closure) {
        if (isExcludedBy(sparse, rel)) outside.push(`${rel} (modulo caricato)`);
        const code = /\.(?:mjs|cjs|js|mts|cts|tsx?)$/i.test(rel) ? stripSourceComments(src) : src;
        for (const literal of literalPathsIn(code, rel)) {
          if (isExcludedBy(sparse, literal)) outside.push(`${rel} -> ${literal} (percorso letterale)`);
        }
        for (const imported of importedDataOrPublicPathsIn(code)) {
          if (isExcludedBy(sparse, imported)) outside.push(`${rel} -> ${imported} (import di dati)`);
        }
      }
      expect(
        outside,
        `${file}: un modulo del job legge un percorso escluso dal checkout parziale. Se la dipendenza e' accidentale rendila leggera; se e' reale togli il profilo (e documenta la misura).`,
      ).toEqual([]);
      expect(closure.some(({ rel }) => rel.startsWith('data/jobs/') || rel.startsWith('public/images/'))).toBe(false);
    }, TIMEOUT);
  }

  it('lo script del drip resta sul perimetro del test: l\'entry point e\' quello atteso', () => {
    const drip = load('send-onboarding-drip.yml', 'drip');
    const runs = (job: any) => (job.steps ?? []).map((step: any) => String(step?.run ?? '')).join('\n');
    expect(checkoutEntryPoints(runs(drip.job), pkg.scripts)).toContain('scripts/send-onboarding-drip.mjs');
  });
});
