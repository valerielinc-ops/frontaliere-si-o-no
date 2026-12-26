import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { CODEX_FALLBACK_MODEL } from '../scripts/lib/codex-fallback-contract.mjs';
import {
  VITEST_CHECK_NAME,
  VITEST_EXECUTION_JOB_NAME,
  VITEST_SHARD_NAME_RE,
} from '../scripts/ci/lib/constants.mjs';

/**
 * Guard per il drift descritto in #1602: il nome del check-run vitest è la
 * source-of-truth in `.github/workflows/tests.yml` (`name:` del job), ma due
 * script CI lo consumano in un filtro `jq` — `auto-merge-eval.mjs` (gate 3:
 * HEAD vitest == success) e `pr-autorebase.mjs` (rileva head orfani a 0 vitest).
 * Se il job viene rinominato senza aggiornare la const, entrambi leggono in
 * silenzio length 0 / conclusion "" → heal ri-dispatcha all'infinito e nessuna
 * PR mergia. Questo test fa fallire la suite (= il gate vitest stesso) prima che
 * il drift raggiunga main, e verifica che gli script usino la const condivisa
 * invece di un literal copy-pasted.
 */

const ROOT = resolve(import.meta.dirname, '..');
const TESTS_YML = readFileSync(resolve(ROOT, '.github/workflows/tests.yml'), 'utf-8');
const TESTS_WORKFLOW = YAML.parse(TESTS_YML);
const COLLISION_YML = readFileSync(resolve(ROOT, '.github/workflows/pr-collision-detector.yml'), 'utf-8');
const TESTS_CODE = TESTS_YML.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
const AUTOREBASE = readFileSync(resolve(ROOT, 'scripts/ci/pr-autorebase.mjs'), 'utf-8');
const AUTO_MERGE_EVAL = readFileSync(resolve(ROOT, 'scripts/ci/auto-merge-eval.mjs'), 'utf-8');
const RELATED_RUNNER = readFileSync(resolve(ROOT, 'scripts/ci/run-related-tests.mjs'), 'utf-8');
const RELATED_SCOPE = readFileSync(resolve(ROOT, 'scripts/ci/lib/related-graph-scope.mjs'), 'utf-8');
const TYPECHECK_GATE = readFileSync(resolve(ROOT, 'scripts/ci/check-typecheck-baseline.mjs'), 'utf-8');
const MEMORY_SAMPLE_GATE = readFileSync(resolve(ROOT, 'scripts/ci/sample-mem-during.sh'), 'utf-8');
const TYPECHECK_CONFIG = JSON.parse(readFileSync(resolve(ROOT, 'tsconfig.ci.json'), 'utf-8')) as {
  exclude?: string[];
  compilerOptions?: {
    paths?: Record<string, string[]>;
  };
};
const ARTICLE_OVERLAY = readFileSync(resolve(ROOT, 'services/articlesOverlay.ts'), 'utf-8');
const REVIEW_GATE = readFileSync(resolve(ROOT, 'scripts/ci/review-gate.mjs'), 'utf-8');

function assembleDecision(
  input: Record<string, unknown>,
): { required: boolean; reason: string; degraded?: boolean } {
  const probe = [
    "import { shouldAssembleForRelatedTests } from './scripts/ci/dataset-dependent-tests.mjs';",
    'const input = JSON.parse(process.argv[process.argv.length - 1]);',
    'process.stdout.write(JSON.stringify(shouldAssembleForRelatedTests(input)));',
  ].join('\n');
  return JSON.parse(execFileSync(
    process.execPath,
    ['--input-type=module', '-e', probe, JSON.stringify(input)],
    { cwd: ROOT, encoding: 'utf8' },
  ));
}

describe('tests.yml dataset assembly predicate (#B4)', () => {
  it('skips the repository-dependent blog ledger verifier on the pre-checkout fast path', () => {
    const start = TESTS_YML.indexOf('- name: Start independent source gates');
    const nextStep = TESTS_YML.indexOf('\n      - name:', start + 1);
    const ledgerVerifier = TESTS_YML.slice(start, nextStep === -1 ? TESTS_YML.length : nextStep);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(ledgerVerifier).toContain('verify-blog-cover-ledger.mjs');
    expect(ledgerVerifier).toContain("steps.body_contract.outcome != 'failure'");
    expect(ledgerVerifier).toContain("steps.ledger_scope.outputs.ledger_only != 'true'");
  });

  it('falls back to executing the assembly when classification is unresolved', () => {
    for (const input of [
      {
        eventName: 'pull_request',
        changedPaths: ['README.md'],
        changedStatus: 'complete',
        selectedTests: ['tests/not-classifiable.test.ts'],
        // Omitted on purpose: an unresolvable classifier result is not safe to
        // interpret as "independent".
      },
      {
        eventName: 'pull_request',
        changedPaths: ['README.md'],
        changedStatus: 'partial',
        selectedTests: [],
        unreadableCount: 0,
      },
      {
        eventName: 'push',
        changedPaths: ['README.md'],
        changedStatus: 'complete',
        selectedTests: [],
        unreadableCount: 0,
      },
      {
        eventName: 'pull_request',
        changedPaths: ['scripts/assemble-jobs-dataset.mjs'],
        changedStatus: 'complete',
        selectedTests: [],
        unreadableCount: 0,
      },
    ]) {
      expect(assembleDecision(input).required).toBe(true);
    }
  });

  it('uses the existing dataset partition for known related tests', () => {
    // The partition guard itself inspects sources but does not read the
    // assembled dataset; use a real reader to pin the required branch.
    expect(assembleDecision({
      eventName: 'pull_request',
      changedPaths: ['README.md'],
      changedStatus: 'complete',
      selectedTests: ['tests/job-locale-completeness.test.ts'],
      unreadableCount: 0,
    }).required).toBe(true);

    expect(assembleDecision({
      eventName: 'pull_request',
      changedPaths: ['README.md'],
      changedStatus: 'complete',
      selectedTests: ['tests/ci-vitest-check-name.test.ts'],
      unreadableCount: 0,
    }).required).toBe(false);
  });

  it('keeps the full commit history treeless and gates both assemble steps', () => {
    const checkoutStart = TESTS_YML.indexOf('- uses: actions/checkout@v7');
    const setupStart = TESTS_YML.indexOf('- name: Setup Node.js', checkoutStart);
    const checkout = TESTS_YML.slice(checkoutStart, setupStart);
    const cacheStart = TESTS_YML.indexOf('- name: Cache assemble-jobs output');
    const assembleStart = TESTS_YML.indexOf('- name: Assemble + migrate');
    const relatedStart = TESTS_YML.indexOf('- name: vitest related (PR diff)', assembleStart);
    const cache = TESTS_YML.slice(cacheStart, assembleStart);
    const assemble = TESTS_YML.slice(assembleStart, relatedStart);

    expect(checkout).toContain('fetch-depth: 0');
    expect(checkout).toContain('filter: tree:0');
    expect(cache).toContain("steps.assemble.outputs.required == 'true'");
    expect(assemble).toContain("steps.assemble.outputs.required == 'true'");
    expect(TESTS_YML).toContain('node scripts/ci/run-related-tests.mjs --select-only');
  });

  it('vincola il consumer related alla decisione Assemble e fail-safe', () => {
    const relatedStart = TESTS_YML.indexOf('- name: vitest related (PR diff)');
    const nextStep = TESTS_YML.indexOf('\n      - name:', relatedStart + 1);
    const related = TESTS_YML.slice(relatedStart, nextStep === -1 ? TESTS_YML.length : nextStep);

    expect(related).toContain("ASSEMBLE_REQUIRED: ${{ steps.assemble.outputs.required || 'true' }}");
    expect(related).toContain('case "$ASSEMBLE_REQUIRED" in');
    expect(related).toContain('VITEST_DATASET_GROUP=independent');
    expect(related).toContain('unexpected Assemble + migrate decision');
    expect(related).toMatch(/true\)[\s\S]*node scripts\/ci\/run-related-tests\.mjs/);
    expect(related).toMatch(/false\)[\s\S]*VITEST_DATASET_GROUP=independent/);
  });

  it('il job vitest usa un checkout completo per il verdetto related', () => {
    const doc = YAML.parse(TESTS_YML, { logLevel: 'silent' }) as any;
    const checkout = (doc?.jobs?.vitest?.steps ?? []).find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    expect(checkout, 'il job vitest ha perso il passo di checkout').toBeTruthy();
    expect(checkout.with['sparse-checkout-cone-mode']).toBeUndefined();
    expect(checkout.with['sparse-checkout']).toBeUndefined();
    expect(checkout.with['fetch-depth']).toBe(0);
    expect(checkout.with.filter).toBe('tree:0');
  });

  it('mantiene il typecheck bounded anche con il checkout completo', () => {
    expect(TYPECHECK_GATE).toContain('const TSC_PROJECT = path.join(ROOT, \'tsconfig.ci.json\')');
    expect(TYPECHECK_GATE).toContain("'--project', project");
    expect(TYPECHECK_CONFIG.exclude).toContain('tests');
    expect(TYPECHECK_CONFIG.exclude).toContain('packages/articles/content');
    expect(TYPECHECK_CONFIG.exclude).toContain('data/blog-articles-data.ts');
    expect(TYPECHECK_CONFIG.exclude).toContain('data/swiss-articles-data.ts');
    expect(TYPECHECK_CONFIG.exclude).toContain('services/locales/blog-body');
    expect(TYPECHECK_CONFIG.exclude).toContain('services/locales/blog-body-ch');
    expect(TYPECHECK_CONFIG.exclude).toContain('services/locales/blog-meta-*.ts');
    expect(TYPECHECK_GATE).toContain("'--listFiles'");
    expect(TYPECHECK_GATE).toContain('typecheck metrics — project=tsconfig.ci.json');
    expect(MEMORY_SAMPLE_GATE).toContain('peak_rss=');
    expect(TESTS_YML).toContain("hashFiles('package-lock.json', 'tsconfig.json', 'tsconfig.ci.json'");
  });

  it('ferma gli alias dei registry sulla boundary declaration-only CI', () => {
    const paths = TYPECHECK_CONFIG.compilerOptions?.paths;
    const boundary = './scripts/ci/typecheck-boundary/article-registry.d.ts';
    expect(paths?.['@/data/blog-articles-data']).toEqual([boundary]);
    expect(paths?.['@/data/swiss-articles-data']).toEqual([boundary]);
    expect(paths?.['@/packages/articles/content/blog-articles-data']).toEqual([boundary]);
    expect(paths?.['@/packages/articles/content/swiss-articles-data']).toEqual([boundary]);
    expect(readFileSync(resolve(ROOT, boundary), 'utf8')).toContain('export interface Article');
    expect(readFileSync(resolve(ROOT, boundary), 'utf8')).toContain('export declare const ARTICLES');
    expect(readFileSync(resolve(ROOT, boundary), 'utf8')).toContain('export declare const SWISS_ARTICLES');
    expect(ARTICLE_OVERLAY).toContain("from '@/packages/articles/content/blog-articles-data'");
  });

  it('marca come `degraded` i rami fail-safe, cosi un no-op permanente e visibile', () => {
    // Un `required: true` che dice «questo diff usa il dataset» e' la feature
    // che lavora; uno che dice «non ho potuto guardare» e' lo skip spento.
    // Senza il discriminante i due sono indistinguibili nel log.
    expect(assembleDecision({
      eventName: 'pull_request',
      changedPaths: ['README.md'],
      changedStatus: 'complete',
      selectedTests: [],
      unreadableCount: 3,
    })).toMatchObject({ required: true, degraded: true });

    expect(assembleDecision({
      eventName: 'pull_request',
      changedPaths: ['README.md'],
      changedStatus: 'partial',
      selectedTests: [],
      unreadableCount: 0,
    })).toMatchObject({ required: true, degraded: true });

    // Una richiesta legittima NON e' degradata: il warning deve restare raro.
    expect(assembleDecision({
      eventName: 'pull_request',
      changedPaths: ['data/jobs/by-crawler/x.json'],
      changedStatus: 'complete',
      selectedTests: [],
      unreadableCount: 0,
    }).degraded).toBeUndefined();

    expect(RELATED_RUNNER).toContain('::warning::');
    expect(RELATED_RUNNER).toContain('decision.degraded');
  });
});

describe('trusted GitHub CLI process deadline (#16248)', () => {
  it('bounds every workflow GitHub CLI call and the pre-checkout probe', () => {
    const workflow = YAML.parse(TESTS_YML, { logLevel: 'silent' }) as any;
    expect(workflow.env?.TRUSTED_GH_TIMEOUT_SECONDS).toBe('60');

    const unbounded = TESTS_YML.split('\n').filter((line) => {
      const isCliCall =
        line.includes('"$TRUSTED_GH_BIN" api ') ||
        line.includes('"$TRUSTED_GH_BIN" pr view ') ||
        line.includes('"$TRUSTED_GH_BIN" pr comment ') ||
        line.includes('"$TRUSTED_GH_BIN" pr review ');
      return isCliCall && !line.includes('timeout --kill-after=1s');
    });
    expect(unbounded).toEqual([]);

    const boundedShellCalls = TESTS_YML.split('\n').filter((line) =>
      line.includes('timeout --kill-after=1s "${TRUSTED_GH_TIMEOUT_SECONDS:-60}s" "$TRUSTED_GH_BIN" api ') ||
      line.includes('timeout --kill-after=1s "${TRUSTED_GH_TIMEOUT_SECONDS:-60}s" "$TRUSTED_GH_BIN" pr view ') ||
      line.includes('timeout --kill-after=1s "${TRUSTED_GH_TIMEOUT_SECONDS:-60}s" "$TRUSTED_GH_BIN" pr comment ') ||
      line.includes('timeout --kill-after=1s "${TRUSTED_GH_TIMEOUT_SECONDS:-60}s" "$TRUSTED_GH_BIN" pr review '),
    );
    // Keep the census explicit: a newly added trusted CLI call must update
    // this contract and carry the same process deadline. 24th: the re-review
    // guard reads the HEAD subject to close the gate on WIP checkpoints (F7,
    // #18684).
    expect(boundedShellCalls).toHaveLength(24);

    expect(TESTS_YML).toContain("const raw = cp.execFileSync(\n                  'timeout',");
    expect(TESTS_YML).toContain("`${process.env.TRUSTED_GH_TIMEOUT_SECONDS || '60'}s`");
    expect(REVIEW_GATE).toContain('process.env.TRUSTED_GH_TIMEOUT_SECONDS');
    expect(REVIEW_GATE).toContain('timeout: REVIEW_GATE_GH_TIMEOUT_MS');
    expect(REVIEW_GATE).toContain("killSignal: 'SIGKILL'");
  });
});

describe('VITEST_CHECK_NAME (#1602 drift guard)', () => {
  it('matcha byte-per-byte il name: del job required in tests.yml', () => {
    // Estrae il `name:` del job `vitest:` (può essere quotato o no).
    const m = TESTS_YML.match(/^[ \t]*vitest:\s*\n\s*name:\s*(.+?)\s*$/m);
    expect(m, 'job `vitest:` con `name:` non trovato in tests.yml').toBeTruthy();
    const jobName = (m![1] || '').replace(/^['"]|['"]$/g, '');
    expect(jobName).toBe(VITEST_CHECK_NAME);
  });

  it('il check required è il job che esegue il percorso pesante', () => {
    const m = TESTS_YML.match(/^\s*vitest:\s*\n\s*name:\s*(.+?)\s*$/m);
    expect(m, 'job `vitest:` con `name:` non trovato in tests.yml').toBeTruthy();
    const jobName = (m![1] || '').replace(/^['"]|['"]$/g, '');
    expect(jobName).toBe(VITEST_EXECUTION_JOB_NAME);
  });

  it('è il valore atteso (cattura un rename involontario della const stessa)', () => {
    expect(VITEST_CHECK_NAME).toBe('vitest (unit + integration)');
  });

  it('entrambi gli script importano la const invece di un literal nel filtro jq', () => {
    for (const [name, src] of [
      ['pr-autorebase.mjs', AUTOREBASE],
      ['auto-merge-eval.mjs', AUTO_MERGE_EVAL],
    ] as const) {
      // Tollerante ai co-import dallo STESSO modulo (es. auto-merge-eval.mjs
      // importa anche REDFLAG_IMPORTANT_RE): l'intento è "VITEST_CHECK_NAME viene
      // da constants.mjs", non "è l'UNICO named import". Un match esatto sulla
      // riga rompeva legittimamente all'aggiunta di un secondo import condiviso.
      expect(
        /import\s*\{[^}]*\bVITEST_CHECK_NAME\b[^}]*\}\s*from\s*'\.\/lib\/constants\.mjs'/.test(src),
        `${name} non importa VITEST_CHECK_NAME da './lib/constants.mjs'`,
      ).toBe(true);
      // Nessun literal hardcoded dentro un `select(.name == "...")` (eseguibile).
      expect(
        src.includes('select(.name == "vitest (unit + integration)")'),
        `${name} usa ancora il literal hardcoded in jq invece della const`,
      ).toBe(false);
    }
  });

  // Generalizzazione (feedback backlog-agent #3): non solo i 2 consumer noti —
  // NESSUN nuovo script sotto scripts/ci/ deve reintrodurre il literal. Coglie
  // un futuro helper che copia-incolla "vitest (unit + integration)" invece di
  // importare la const, all'author-time invece che in una follow-up issue.
  it('nessuno script in scripts/ci/ hardcoda il literal vitest check-name (oltre constants.mjs)', () => {
    const CI_DIR = resolve(ROOT, 'scripts/ci');
    // Comment-aware: il literal nei docstring/commenti (es. che DESCRIVONO il
    // check name) è legittimo — solo l'uso ESEGUIBILE è drift. Salta le righe
    // che sono commenti (`//`, `*`, `/*`).
    const isCommentLine = (l: string) => /^\s*(\/\/|\*|\/\*)/.test(l);
    const offenders: string[] = [];
    for (const entry of readdirSync(CI_DIR, { recursive: true, encoding: 'utf-8' })) {
      if (!entry.endsWith('.mjs')) continue;
      if (entry.replace(/\\/g, '/').endsWith('lib/constants.mjs')) continue; // la source-of-truth
      const src = readFileSync(resolve(CI_DIR, entry), 'utf-8');
      const hit = src.split('\n').some((l) => l.includes('vitest (unit + integration)') && !isCommentLine(l));
      if (hit) offenders.push(entry);
    }
    expect(offenders, `script con literal hardcoded ESEGUIBILE (devono importare VITEST_CHECK_NAME): ${offenders.join(', ')}`)
      .toEqual([]);
  });
});

/**
 * Contratto single-job post de-sharding (#2882): il percorso pesante di
 * tests.yml esegue UN solo job required che contiene anche l’esecuzione —
 * non esiste più un job `vitest-shard:` con matrice. Il preflight site-only su
 * push a main verifica evidenza esistente e non esegue test. Il vecchio
 * companion body-only aveva un check distinto e non contiene la suite.
 * `VITEST_SHARD_NAME_RE` e
 * `vitestVerdictIsTransientCancellation` RESTANO in scripts/ci/lib (dormienti):
 * senza check-run shard l'heal ritorna `false`, che è il comportamento CORRETTO
 * nel nuovo mondo — un vitest=failure sull'HEAD è sempre un fail reale, mai un
 * mascheramento da shard `cancelled` collassato dall'aggregatore. Questo guard
 * fissa il contratto single-job del percorso pesante: una futura re-introduzione
 * dello sharding DEVE aggiornare consapevolmente sia tests.yml sia l'heal (la
 * unit `vitest-check-selection.test.ts` copre la funzione).
 */
describe('vitest single-job contract (#2882 de-sharding)', () => {
  it('tests.yml ha il job `vitest:` e NESSUN job `vitest-shard:`', () => {
    expect(/^[ \t]*vitest:[ \t]*$/m.test(TESTS_YML), 'job `vitest:` mancante in tests.yml').toBe(true);
    expect(
      /^[ \t]*vitest-shard:[ \t]*$/m.test(TESTS_YML),
      'job `vitest-shard:` ancora presente — de-sharding incompleto (aggiorna anche l’heal in vitestCheck.mjs)',
    ).toBe(false);
  });

  it('VITEST_SHARD_NAME_RE resta sano: matcha un nome shard ma NON l’aggregatore', () => {
    // Dormiente ma non rotto: se lo sharding torna deve ancora distinguere i due.
    expect(VITEST_SHARD_NAME_RE.test('vitest shard 1/4')).toBe(true);
    expect(VITEST_SHARD_NAME_RE.test(VITEST_CHECK_NAME)).toBe(false);
  });
});

/**
 * Contratto del JOB FUSO: quattro cancelli nel job pesante, un check-run
 * required e nessun companion body-only. Le asserzioni verificano il
 * percorso pesante.
 *
 * `collision`, `contract`, `typecheck` e `vitest` erano quattro job. Ora sono
 * quattro famiglie di step in un job solo, e due invarianti nate da incidenti
 * reali sopravvivono solo se restano scritte qui.
 *
 * 1. IL LOCK DELLE LABEL. Il job `collision` portava un `concurrency:` proprio,
 *    gruppo `pr-collision-detector`, condiviso con lo scan periodico di
 *    `pr-collision-detector.yml`: senza, due scan concorrenti si pestano sulla
 *    label `collision-risk` — la race che ha prodotto il main-red #1454↔#1459.
 *    Le concurrency di GitHub Actions esistono solo a livello job/workflow, mai
 *    a livello step, quindi l'unico posto dove quel lock può vivere adesso è
 *    l'intero job fuso. Toglierlo «per throughput» riapre la race su dato di
 *    produzione, e non lo direbbe nessun altro segnale.
 *
 * 2. IL LOCK NON DEVE MORDERE SU MAIN. Su `push` non c'è nessuna label da
 *    contendere (gli step di collision sono `pull_request`-only) e accodare i
 *    run di main in un gruppo globale con cancellazione attiva li farebbe
 *    sfrattare da run più recenti — cioè distruggerebbe il verdetto di salute
 *    di main che il `concurrency:` top-level protegge (vedi il describe sotto).
 */
describe('job fuso: un check-run pesante, quattro cancelli, un lock', () => {
  const jobsBody = TESTS_YML.slice(TESTS_YML.indexOf('\njobs:'));
  const jobKeys = [...jobsBody.matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)].map((m) => m[1]);
  const vitestStart = jobsBody.indexOf('\n  vitest:\n');
  const vitestTail = jobsBody.slice(vitestStart + 1);
  const nextJob = vitestTail.slice(1).search(/^ {2}[A-Za-z0-9_-]+:$/m);
  const vitestBody = nextJob === -1 ? vitestTail : vitestTail.slice(0, nextJob + 1);

  // Il preflight di main non produce il check required e non esegue test.
  // `vitest` resta l'unico job che produce il verdetto richiesto.
  // `collision` porta un lock `concurrency` GLOBALE — il detector scrive la
  // label `collision-risk` su TUTTE le PR aperte, non solo sulla propria — e le
  // concurrency di GitHub esistono solo a livello job/workflow, mai di step.
  // Tenerlo sul job fuso metteva quindi in fila la suite da ~18 minuti di OGNI
  // PR dietro ogni altra PR aperta e dietro lo scan cron, con
  // `cancel-in-progress: false`: GitHub tiene 1 running + 1 pending, la terza
  // veniva sfrattata a `cancelled`, nessun `success`, auto-merge fermo. Ora il
  // lock copre solo i sei step di chiamate API che lo richiedono davvero.
  // `contract` e `typecheck` restano nel job che produce il check-run gating.
  // UN job pesante, di nuovo, ma per una ragione DIVERSA da quella di #6555;
  // il preflight site-only e' leggero e nessun companion metadata produce un
  // secondo check required.
  // Il detector di collisioni resta fuori da questo workflow: e' uno SWEEPER
  // repo-wide (ricalcola le label di tutte le PR aperte da dati vivi) e vive
  // nel workflow dedicato. Ora parte anche sul percorso event-driven
  // `pull_request`, ma mantiene il proprio mutex globale senza condividere il
  // gruppo di `tests.yml`: nessun lock del detector accoda o sfratta la suite
  // required. `contract` e `typecheck` restano qui e restano bloccanti.
  it('tests.yml mantiene un solo job required e nessun lock di job', () => {
    // `post-review` (autorebase + opt-in auto-merge) gira DOPO il required,
    // non produce il check del ruleset e non puo' colorare la run.
    expect(jobKeys).toEqual(['verify-main-push', 'vitest', 'post-review']);
    expect(TESTS_WORKFLOW.jobs.vitest.name).toBe(VITEST_CHECK_NAME);
    expect(TESTS_WORKFLOW.jobs.vitest.needs).toBe('verify-main-push');
    expect(TESTS_WORKFLOW.jobs['verify-main-push'].name).toBe('verify main push Vitest reuse');
    expect(TESTS_WORKFLOW.jobs['verify-main-push'].outputs.verified)
      .toContain("steps.verify.outcome == 'success'");
    expect(TESTS_WORKFLOW.jobs['verify-main-push'].steps.some(
      (step: any) => /run-related-tests|vitest run/.test(step?.run ?? ''),
    )).toBe(false);
    expect(
      /^ {4}concurrency:/m.test(jobsBody),
      'un `concurrency:` di JOB e\' tornato in tests.yml: un gruppo globale ' +
        'qui accoda la suite da ~18 min di ogni PR dietro quella di tutte le ' +
        'altre (1 running + 1 pending, la terza sfrattata a `cancelled`), ed e\' ' +
        'la causa meccanica del «sopra ~5 PR aperte i merge rallentano».',
    ).toBe(false);
  });

  it('i cancelli che DEVONO essere bloccanti girano in quel job', () => {
    for (const [what, re] of [
      ['contract', /PR-body completeness \+ multi-issue Closes/],
      ['source guards', /check-sibling-patterns\.mjs/],
      ['typecheck', /npm run typecheck:gate/],
      ['vitest related', /run-related-tests\.mjs/],
    ] as const) {
      expect(re.test(vitestBody), `famiglia \`${what}\` non trovata nel job pesante`).toBe(true);
    }
  });

  // Il detector NON deve rientrare qui. Se qualcuno lo rimette, si riporta
  // dietro il suo `concurrency` globale — e con esso la serializzazione della
  // suite fra PR — oppure lo lascia senza lock, riaprendo la race sulle label
  // (main-red #1454↔#1459). Il posto giusto resta
  // `pr-collision-detector.yml`, che ora ha anche il trigger event-driven.
  it('il detector di collisioni NON vive in tests.yml', () => {
    expect(
      /pr-collision-detector\.mjs/.test(vitestBody),
      'il detector e\' tornato in tests.yml: e\' uno sweeper repo-wide e va su ' +
        'cron in pr-collision-detector.yml, non su un evento per-PR.',
    ).toBe(false);
  });

  it('il detector event-driven non può cancellare run tests tramite concurrency condivisa', () => {
    // Il detector è uno sweeper repo-wide, ma il trigger PR riduce la finestra
    // prima del merge. Il lock resta nel workflow dedicato e non condivide la
    // concurrency del job required `tests.yml`.
    expect(COLLISION_YML).toMatch(/^\s+pull_request_target:/m);
    expect(COLLISION_YML).toMatch(/concurrency:\s*\n\s+group:\s*pr-collision-detector/);
    expect(COLLISION_YML).toMatch(/cancel-in-progress:\s*false/);
    expect(TESTS_CODE).not.toContain('pr-collision-detector');
  });

  it('limita i worker del related run per evitare oversubscription', () => {
    const vitestRuns = [...TESTS_YML.matchAll(/- name: vitest related \([^\n]+\)[\s\S]*?(?=\n      - name:|\n      #|$)/g)].map(
      (match) => match[0],
    );
    expect(vitestRuns).toHaveLength(1);
    for (const run of vitestRuns) {
      expect(run).toContain('VITEST_MAX_WORKERS: 1');
      expect(run).toContain('VITEST_POOL: forks');
    }
    expect(TESTS_YML).toContain('node_modules/.vite-related');
  });

  it('include tutti i root applicativi nel grafo related', () => {
    // La selezione dei file del grafo vive in `lib/related-graph-scope.mjs`:
    // il runner e il contratto del checkout qui sotto devono leggerla dalla
    // STESSA sede, o il gate certifica un insieme che il runner non usa.
    expect(RELATED_RUNNER).toContain('isGraphSourceFile');
    expect(RELATED_SCOPE).toContain('GRAPH_PROJECT_RE');
    expect(RELATED_RUNNER).toContain('!alwaysExcludedTests.has(file)');
    expect(RELATED_SCOPE).toContain("file.startsWith('.github/')");
    expect(RELATED_SCOPE).toContain("!file.includes('/')");
    expect(RELATED_RUNNER).toContain('file !== \'scripts/ci/run-related-tests.mjs\'');
    expect(RELATED_RUNNER).toContain('sourceRe.test(file)');
    expect(RELATED_RUNNER).not.toContain('implicitTestDependencyRe');
    expect(RELATED_RUNNER).toContain('The conservative full-suite fallback is disabled');
    expect(RELATED_RUNNER).toContain('stopWithoutFullSuite');
    expect(RELATED_RUNNER).toContain('const visited = new Set()');
    expect(RELATED_RUNNER).toContain("import { stripSourceComments } from '../lib/source-comments.mjs';");
    expect(RELATED_RUNNER).toContain('const code = stripSourceComments(source);');
    expect(RELATED_RUNNER).not.toContain('function stripComments');
    expect(RELATED_RUNNER).toContain('CHANGED_PATHS_STATUS_FILE');
    expect(RELATED_RUNNER).toContain("changedStatus !== 'complete'");
    expect(RELATED_RUNNER).toContain('listCorpusWideTests');
    expect(RELATED_RUNNER).toContain('VITEST_SKIP_CORPUS_WIDE');
  });

  it('tests.yml conserva il checkout completo e il fail-safe del corpus', () => {
    const checkout = (YAML.parse(TESTS_YML, { logLevel: 'silent' }) as any).jobs.vitest.steps.find(
      (step: any) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
    );
    expect(checkout?.with?.['sparse-checkout-cone-mode']).toBeUndefined();
    expect(checkout?.with?.['sparse-checkout']).toBeUndefined();
    expect(TESTS_YML).toContain('changed-paths-status.txt');
    expect(TESTS_YML).toContain('partial > changed-paths-status.txt');
    expect(TESTS_YML).toContain('frontaliere-articles');
    expect(TESTS_YML).toContain('hard repository-tool budget');
  });

  it('usa il diff locale quando il compare API fallisce su push/merge queue', () => {
    expect(TESTS_YML).toContain(
      'if [ ! -s changed-paths.txt ] && [ -z "$PR_NUMBER" ] && [ -n "${compare_base:-}" ] && [ -n "$AFTER_SHA" ]; then',
    );
    expect(TESTS_YML).toContain('git diff --name-only "$compare_base" "$AFTER_SHA" > "$local_diff_file"');
    expect(TESTS_YML).toContain('if ! mv "$local_diff_file" changed-paths.txt 2>/dev/null; then');
    expect(TESTS_YML).toContain('return 1');
    expect(TESTS_YML).toContain(
      'if [ "$(cat changed-paths-status.txt 2>/dev/null || true)" = "complete" ]; then',
    );
    expect(TESTS_YML).toContain('fallback su diff locale degli SHA');
  });

  it('recupera il diff locale quando compare raggiunge il cap dei 300 file', () => {
    const start = TESTS_YML.indexOf('- name: Collect changed paths');
    const end = TESTS_YML.indexOf('\n      - name:', start + 1);
    const collector = TESTS_YML.slice(start, end < 0 ? undefined : end);
    const capFallback = collector.slice(collector.indexOf('if [ "$count" -ge "$cap" ]'));

    expect(collector).toContain('use_local_sha_diff()');
    expect(collector).toContain('local_sha_diff_complete=false');
    expect(collector).toContain('local_sha_diff_complete=true');
    expect(capFallback).toContain('use_local_sha_diff true');
    expect(capFallback).toContain('diff locale completo: $count path toccati');
    expect(capFallback).toContain('[ "$local_sha_diff_complete" != "true" ]');
    expect(capFallback).toContain("printf '%s\\n' partial > changed-paths-status.txt");
  });

  it('materializza gli artifact del diff sul solo percorso PR trusted', () => {
    const collector = TESTS_YML.match(/- name: Collect changed paths[\s\S]*?(?=\n      - name:)/)?.[0] || '';
    expect(collector).toContain("github.event_name == 'workflow_dispatch'");
    expect(collector).toContain('github.event.pull_request.number || inputs.pr');
    expect(collector).toContain("github.base_ref || 'main'");
    expect(collector).toContain(': > changed-paths.txt');
    expect(collector).toContain('changed-paths-status.txt');
  });

  it('usa un bundle deterministico e non scarica il diff completo nelle review incrementali', () => {
    expect(TESTS_YML).toContain('review-bundle.md');
    const prefetch = YAML.parse(TESTS_YML).jobs.vitest.steps.find((step: any) => step.id === 'prefetch');
    expect(prefetch.env.INCREMENTAL_BASE).toBe('${{ steps.tier.outputs.incremental_base }}');
    expect(prefetch.run).toContain('node "$REVIEW_POLICY_ROOT/scripts/ci/prefetch-review-diff.mjs" || exit 1');
    expect(prefetch.run).not.toContain('gh pr diff');
    expect(TESTS_YML).toContain('review-code-files.txt');
    expect(TESTS_YML).toContain('delta-files.txt');
    expect(TESTS_YML).toContain(`set_tier incremental-high ${CODEX_FALLBACK_MODEL} 35`);
    expect(TESTS_YML).toContain(`set_tier incremental ${CODEX_FALLBACK_MODEL} 35`);
    expect(TESTS_YML).toContain('Read `REVIEW.md` first');
  });

  it('abilita e persiste la Node compile cache del job comune', () => {
    expect(TESTS_YML).toContain('NODE_COMPILE_CACHE: node_modules/.cache/node-compile');
    expect(TESTS_YML).toContain('node_modules/.cache/node-compile');
  });

  // Il lock non e' piu' CONDIZIONALE, e' CIRCOSCRITTO: sta su un job che
  // esiste solo su `pull_request`. La proprieta' da difendere e' sempre la
  // stessa — i run di `push` su main non devono accodarsi in un gruppo globale
  // con `cancel-in-progress: false`, o si distrugge il verdetto di salute di
  // main (14 run su 30 cancellati, 47%) — ma ora la ottiene il `if:` del job
  // invece di un'espressione dentro `group:`. Piu' semplice e piu' difficile da
  // rompere: se il job non parte, non c'e' nessun gruppo da contendere.


  // Fondere i job fonde anche gli AMBIENTI, e questo è costato un giro di CI.
  // `scripts/load-rc-env.mjs` scrive ~92 variabili di Remote Config su
  // `$GITHUB_ENV`, che vale per TUTTI gli step successivi dello stesso job —
  // non solo per quello che l'ha eseguito. Finché `collision` era un job a sé
  // vitest non vedeva mai quell'ambiente; nel job fuso lo vedeva, e 14 test su
  // 11 file sono andati rossi (run 32937626053): tutti quelli che asseriscono
  // un comportamento a ambiente pulito — «rejects when no email provider
  // configured», «an empty environment mints
  // the pre-#5685 code». Il rimedio è l'ORDINE, quindi va difeso l'ordine.
  // Invariante RAFFORZATA il 2026-08-26. Prima si difendeva un ORDINE («la
  // famiglia collision per ultima»), cioe' una convenzione che il prossimo
  // edit poteva rompere in silenzio. Ora `load-rc-env.mjs` non sta piu' in
  // questo workflow affatto: l'inquinamento di `$GITHUB_ENV` — ~92 variabili
  // di Remote Config visibili a OGNI step successivo dello stesso job, che
  // avevano reso rossi 14 test su 11 file (run 32937626053, tutti quelli che
  // asseriscono un comportamento a ambiente PULITO) — e' impossibile per
  // costruzione, non per ordinamento.
  it('nessun segreto di Remote Config viene caricato in questo workflow', () => {
    expect(
      /load-rc-env\.mjs/.test(TESTS_YML),
      'load-rc-env.mjs e\' tornato in tests.yml: scrive ~92 variabili su ' +
        '$GITHUB_ENV, visibili a ogni step successivo dello stesso job, e ' +
        'vitest ha test che asseriscono un ambiente PULITO.',
    ).toBe(false);
  });

  it('ogni famiglia sopravvive al rosso di un’altra (`!cancelled()`)', () => {
    // Le famiglie indipendenti sono orchestrate da due step: il primo attende
    // i source guard, il secondo raccoglie i gate detached. Entrambi devono
    // partire anche se un gate precedente ha fallito; il body contract resta
    // invece una precondizione esplicita per non eseguire codice dopo un body
    // PR non valido.
    for (const first of [
      'Run source guards in parallel',
      'Start independent source gates',
    ]) {
      const step = (YAML.parse(TESTS_YML) as any).jobs.vitest.steps.find(
        (candidate: any) => candidate?.name === first,
      );
      expect(step, `step \`${first}\` senza \`if:\``).toBeTruthy();
      expect(step.if, `\`${first}\` non ha \`!cancelled()\`: un cancello rosso a monte lo spegne`)
        .toContain('!cancelled()');
    }
  });
});

/**
 * Il verdetto su main deve poter ARRIVARE IN FONDO.
 *
 * I push diretti su main e le merge queue devono attraversare lo stesso gate
 * blocking della PR: il verde deve restare una prova anche fuori dal percorso
 * pull request. Le PR hanno invece una corsia per PR+HEAD: una review nuova
 * può avanzare in parallelo e l'head precedente resta osservabile, ma il gate
 * exact-head impedisce che un verdetto stantio autorizzi il merge.
 *
 * AGENTS.md fa dipendere una regola operativa esplicita da questo segnale
 * («main rosso blocca a cascata, priorità assoluta main verde»): senza verdetto
 * la regola non è applicabile e una regressione su main resta invisibile finché
 * non la eredita per caso una PR.
 *
 * Il contratto fissato qui: tests.yml valida PR, push diretti su main e merge
 * queue. Questo test fallisce se uno dei trigger viene rimosso senza aggiornare
 * esplicitamente il comportamento atteso.
 */
describe('main health-signal contract (verdetto non cancellabile)', () => {
  const concurrencyBlock = (() => {
    // Blocco `concurrency:` top-level (non indentato) fino alla prossima chiave
    // top-level. Evita di matchare un eventuale `concurrency:` di job.
    const m = TESTS_YML.match(/^concurrency:\s*\n((?:[ \t]+.*\n?)*)/m);
    return m ? m[1] : '';
  })();

  it('il blocco concurrency top-level esiste ed è parsabile', () => {
    expect(concurrencyBlock, 'blocco `concurrency:` top-level non trovato in tests.yml').not.toBe('');
    expect(concurrencyBlock).toMatch(/cancel-in-progress:/);
  });

  it('le run non vengono cancellate e la corsia è separata per PR+HEAD', () => {
    const m = concurrencyBlock.match(/cancel-in-progress:\s*(.+?)\s*$/m);
    expect(m, '`cancel-in-progress:` non trovato').toBeTruthy();
    const value = (m![1] || '').replace(/^['"]|['"]$/g, '');
    expect(value).toBe('false');
    expect(concurrencyBlock).toMatch(/github\.event\.pull_request\.number/);
    expect(concurrencyBlock).toMatch(/github\.event\.pull_request\.head\.sha/);
  });

  it('salta Vitest sui push a main solo con evidenza esatta gia verde sulla PR', () => {
    const onBlock = TESTS_YML.match(/^on:\s*\n((?:[ \t]+.*\n?|\s*#.*\n)*)/m)?.[1] ?? '';
    expect(/push:\s*\n\s*branches:\s*\[?\s*main/.test(onBlock), 'tests.yml deve avere un trigger push su main').toBe(true);
    expect(TESTS_WORKFLOW.jobs['verify-main-push'].if).toContain("github.ref == 'refs/heads/main'");
    expect(TESTS_WORKFLOW.jobs['verify-main-push']['timeout-minutes']).toBe(3);
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain('always()');
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain('!cancelled()');
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain("github.event_name != 'push'");
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain("needs.verify-main-push.result != 'success'");
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain("needs.verify-main-push.outputs.verified != 'true'");
    expect(TESTS_WORKFLOW.jobs.vitest.if).toContain("needs.verify-main-push.outputs.reuse != 'true'");
    expect(TESTS_WORKFLOW.jobs['verify-main-push'].permissions).toEqual({
      actions: 'read',
      checks: 'read',
      contents: 'read',
      'pull-requests': 'read',
    });
    const testedTreeStep = TESTS_WORKFLOW.jobs.vitest.steps.find(
      (step: any) => step?.name === 'Record tested merge tree for main health signal',
    );
    expect(testedTreeStep?.if).toContain("github.event_name == 'pull_request'");
    expect(testedTreeStep?.if).toContain("steps.event_tree_checkout.outcome == 'success'");
    expect(testedTreeStep?.run).toContain("git rev-parse 'HEAD^{tree}'");
    expect(testedTreeStep?.run).toContain('CI tested merge tree');
  });

  it('mantiene i trigger PR, push main e merge queue', () => {
    expect(TESTS_YML).toMatch(/^\s+pull_request:\s*$/m);
    expect(TESTS_YML).toMatch(/^\s+merge_group:\s*$/m);
  });

  it('prepara il diff per merge_group prima del related runner', () => {
    const start = TESTS_YML.indexOf('- name: Collect changed paths');
    const end = TESTS_YML.indexOf('\n      - name:', start + 1);
    const collectStep = TESTS_YML.slice(start, end < 0 ? undefined : end);
    expect(collectStep).toContain("github.event_name == 'merge_group'");
    expect(collectStep).toContain('MERGE_GROUP_BASE_SHA');
    expect(collectStep).toContain('github.event.merge_group.base_sha');
    expect(collectStep).toContain('compare_base="$BEFORE_SHA"');
    expect(collectStep).toContain('compare_base="$MERGE_GROUP_BASE_SHA"');
    const branchStart = collectStep.indexOf('elif [ "$GITHUB_EVENT_NAME" = "merge_group" ]; then');
    const branchEnd = collectStep.indexOf('\n          else', branchStart);
    const missingMergeGroupBase = collectStep.slice(branchStart, branchEnd < 0 ? undefined : branchEnd);
    expect(missingMergeGroupBase).toContain(': > changed-paths.txt');
    expect(missingMergeGroupBase).toMatch(/printf '%s\\n' error > changed-paths-status\.txt/);
  });

  it('il gate Number gira su ogni percorso che può portare codice su main', () => {
    const start = TESTS_YML.indexOf('- name: Run source guards in parallel');
    const end = TESTS_YML.indexOf('\n      - name:', start + 1);
    const step = TESTS_YML.slice(start, end < 0 ? undefined : end);
    expect(start, 'source guard orchestrator non trovato').toBeGreaterThanOrEqual(0);
    expect(step).toContain('check-number-env-fallback.mjs');
    expect(step).toContain("github.event_name == 'push'");
    expect(step).toContain("github.event_name == 'merge_group'");
    expect(step).toContain("github.event_name == 'pull_request'");
    expect(step).toContain('continue-on-error: true');
  });
});
