import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  CORPUS_ACCOUNT_PAUSED,
  CORPUS_REPOSITORY,
  LEGACY_ARTICLE_SHARD_WRITES_PAUSED,
  filterCorpusTargets,
} from '../scripts/ci/lib/corpus-account-pause.mjs';
import { bucketRepoToken } from '../scripts/ci/collect-followup-batch.mjs';
import corpusIdentity from '../scripts/lib/corpus-identity.json';

type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};

type Workflow = {
  jobs?: Record<string, { steps?: Step[]; env?: Record<string, string> }>;
};

type WorkflowContract = {
  file: string;
  corpus: { job: string; names: string[]; explicitFalseNames?: string[]; unguarded?: string[] };
  site?: Array<{ job: string; names: string[] }>;
  pauseNotice?: string;
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SWITCH = join(ROOT, 'scripts/ci/lib/corpus-account-pause.mjs');
const PAUSE_GUARD = "steps.corpus_pause.outputs.paused != 'true'";
const EXPLICIT_PAUSE_AND = /steps\.corpus_pause\.outcome\s*==\s*'success'\s*&&\s*steps\.corpus_pause\.outputs\.paused\s*==\s*'false'/u;
const L0_PUBLIC_EVIDENCE_ALWAYS_STEPS = new Set([
  'audit/id:audit-manifest#0',
  'audit/name:Record canonical L0 evidence#0',
]);
const DEFAULT_PAUSE_NOTICE = '::notice::Corpus repository temporarily unavailable; corpus calls are paused.';

function readWorkflow(relativePath: string): { source: string; document: Workflow } {
  const source = readFileSync(join(ROOT, relativePath), 'utf8');
  return { source, document: YAML.parse(source) as Workflow };
}

function findStep(relativePath: string, jobId: string, name: string): Step {
  const { document } = readWorkflow(relativePath);
  const step = document.jobs?.[jobId]?.steps?.find((candidate) => candidate.name === name);
  expect(step, `${relativePath} / ${jobId} / ${name}`).toBeDefined();
  if (!step) throw new Error(`step non trovato: ${relativePath} / ${jobId} / ${name}`);
  return step;
}

function stepPosition(relativePath: string, jobId: string, name: string): number {
  const { document } = readWorkflow(relativePath);
  const position = document.jobs?.[jobId]?.steps?.findIndex((step) => step.name === name) ?? -1;
  expect(position, `${relativePath} / ${jobId} / ${name}`).toBeGreaterThanOrEqual(0);
  return position;
}

function stripOuterParentheses(value: string): string {
  let expression = value;
  let changed = true;
  while (changed && expression.startsWith('(') && expression.endsWith(')')) {
    changed = false;
    let depth = 0;
    let closesBeforeEnd = false;
    for (let index = 0; index < expression.length; index += 1) {
      if (expression[index] === '(') depth += 1;
      if (expression[index] === ')') depth -= 1;
      if (depth === 0 && index < expression.length - 1) {
        closesBeforeEnd = true;
        break;
      }
    }
    if (!closesBeforeEnd && depth === 0) {
      expression = expression.slice(1, -1).trim();
      changed = true;
    }
  }
  return expression;
}

function normalizeIfWhenPauseIsFalse(value: unknown): string {
  let expression = String(value ?? 'success()').trim();
  expression = expression
    .replace(/steps\.corpus_pause\.outcome\s*==\s*'success'/gu, 'true')
    .replace(/steps\.corpus_pause\.outputs\.paused\s*!=\s*'true'/gu, 'true')
    .replace(/steps\.corpus_pause\.outputs\.paused\s*==\s*'false'/gu, 'true')
    .replace(/steps\.corpus_pause\.outputs\.paused\s*==\s*'true'/gu, 'false')
    .replace(/\(\s*true\s*\)/gu, 'true')
    .replace(/\s*&&\s*true\b/gu, '')
    .replace(/\btrue\s*&&\s*/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  expression = stripOuterParentheses(expression);
  return expression === '' || expression === 'true' ? 'success()' : expression;
}

function originWorkflow(relativePath: string): Workflow {
  const result = spawnSync('git', ['show', `origin/main:${relativePath}`], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  expect(result.status, `git show origin/main:${relativePath}`).toBe(0);
  return YAML.parse(result.stdout) as Workflow;
}

function stepOccurrences(steps: Step[]): Map<string, Step> {
  const occurrences = new Map<string, number>();
  const indexed = new Map<string, Step>();
  for (const step of steps) {
    const base = step.id ? `id:${step.id}` : `name:${step.name ?? ''}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    indexed.set(`${base}#${occurrence}`, step);
  }
  return indexed;
}

const workflowContracts: WorkflowContract[] = [
  {
    file: '.github/workflows/close-recovered-failure-issues.yml',
    corpus: {
      job: 'reconcile',
      names: [],
      unguarded: [
        'Prepare Firebase credentials for cross-repo reads',
        'Load cross-repo token from Remote Config',
        'Close recovered failure issues',
      ],
    },
  },
  {
    file: '.github/workflows/issue-decompose.yml',
    corpus: {
      job: 'decompose',
      names: [],
      explicitFalseNames: [
        'Snapshot corpus for child routing (zero-Claude)',
        'Check decompose child routing (zero-Claude)',
      ],
      unguarded: [
        'Prepare Firebase credentials for corpus routing',
        'Load corpus routing credentials from Remote Config',
      ],
    },
    site: [{ job: 'decompose', names: ['Run Codex Luna Max decompose'] }],
  },
  {
    file: '.github/workflows/license-audit.yml',
    corpus: {
      job: 'audit',
      names: [],
      explicitFalseNames: ['Sync audited blog covers into the corpus publisher'],
    },
    site: [{ job: 'audit', names: ['Run read-only licence audit', 'Keep the read-only report as the final report'] }],
  },
  {
    file: '.github/workflows/loop-l0-data-truth.yml',
    corpus: {
      job: 'audit',
      names: [],
      explicitFalseNames: [
        'Prepare Firebase credentials for stale-manifest recovery',
        'Request bounded publisher recovery for stale manifest',
      ],
    },
    site: [{ job: 'audit', names: ['Audit corpus manifest', 'Record canonical L0 evidence'] }],
    pauseNotice: '::notice::Corpus repository temporarily unavailable; publisher recovery is paused. The public CDN manifest audit and canonical L0 evidence remain enabled.',
  },
  {
    file: '.github/workflows/needs-human-sweep.yml',
    corpus: {
      job: 'failure_verdicts',
      names: [],
      unguarded: [
        'Prepare Firebase credentials for cross-repo reads',
        'Load cross-repo token from Remote Config',
        'Closer verdicts (dry-run, zero-Claude)',
        'Upload closer verdicts',
      ],
    },
    site: [
      { job: 'prepass', names: ['Pre-pass deterministico (zero-Claude)'] },
      { job: 'sweep', names: ['Run Codex Luna Max sweep'] },
    ],
  },
  {
    file: '.github/workflows/post-merge-followup.yml',
    corpus: {
      job: 'followup',
      names: [
      ],
      explicitFalseNames: ['Gate sul conio — corpus (zero-agent)'],
      unguarded: [
        'Prepare Firebase credentials for follow-up routing',
        'Load cross-repo follow-up credentials',
      ],
    },
    site: [{ job: 'followup', names: ['Collect follow-up batch', 'Run Codex Luna Max follow-up triage (batch)', 'Gate sul conio — demota gli item senza condizione di accettazione (zero-agent)'] }],
  },
  {
    file: '.github/workflows/refresh-astra-vehicle-stats.yml',
    corpus: {
      job: 'refresh',
      names: [
        'Read corpus dispatch origin contract',
        'Dispatch weekly Ticino article',
        'Dispatch monthly Switzerland article',
        'Dispatch monthly Ticino article',
        'Fail loudly if an article dispatch failed',
      ],
    },
    site: [{ job: 'refresh', names: ['Refresh ASTRA datasets', 'Job summary'] }],
  },
  {
    file: '.github/workflows/refresh-bfs-stats.yml',
    corpus: {
      job: 'refresh',
      names: [
        'Probe the corpus for an existing announcement article',
        'Dispatch announcement article to the corpus (new quarter only)',
        'Mint App token (primary identity, PAT fallback)',
        'Report a failed corpus dispatch (never silent)',
        'Resolve a recovered corpus dispatch failure',
        'Raise editorial signal for the new quarter (new quarter only)',
        'Note the suppressed editorial signal (article already exists)',
      ],
    },
    site: [{ job: 'refresh', names: ['Refresh BFS stats', 'Job summary'] }],
  },
  {
    file: '.github/workflows/secret-scanning-sweep.yml',
    corpus: { job: 'sweep', names: [], explicitFalseNames: ['Sweep corpus owner repositories'] },
    site: [{ job: 'sweep', names: ['Sweep valerielinc-ops repositories'] }],
  },
  {
    file: '.github/workflows/sync-articles-sitemaps.yml',
    corpus: {
      job: 'sync',
      names: [
        'Verify publisher provenance via read-only metadata API',
        'Escalate a sync that keeps being skipped',
        'Request bounded publisher recovery after persistent skip',
        'Clear the skip escalation',
      ],
      // These keep their original conditions: the pause is carried by the
      // CORPUS_ACCOUNT_PAUSED env of the pull step (skipped=true) and of the
      // downstream asserts, see the dedicated tests below.
      unguarded: [
        'Pull the article corpus and published HTTP surface',
        'Validate article routing integrity',
        'Prepare Firebase credentials for PR publishing',
        'Load publishing credentials from Remote Config',
      ],
    },
    site: [{ job: 'sync', names: ['Coalesce refreshes while the stable PR is open', 'Install sync dependencies'] }],
  },
  {
    file: '.github/workflows/mirror-articles-engine.yml',
    corpus: {
      job: 'mirror',
      names: [
        'Stage the engine and adapted image broker into a clone of the corpus repo',
        'Push the side branch and open the lockstep PR',
      ],
    },
    site: [{ job: 'mirror', names: ['Sanity - the engine actually materialised'] }],
  },
  {
    file: '.github/workflows/sync-crawler-workflows-to-corpus.yml',
    corpus: { job: 'sync', names: ['Deliver generated crawler workflows through a corpus PR'] },
  },
  {
    file: '.github/workflows/sync-loop-clock-to-corpus.yml',
    corpus: { job: 'sync', names: ['Deliver loop-clock workflow contract through a corpus PR'] },
  },
  {
    file: '.github/workflows/sync-articles-sitemaps.yml',
    corpus: {
      job: 'snapshot-discovery-articles',
      names: [
        'Prepare Firebase credentials for PR publishing',
        'Load publishing credentials from Remote Config',
        'Pull and verify ready discovery article routes',
        'Publish discovery-only snapshot through a stable PR',
      ],
    },
    site: [{ job: 'snapshot-discovery-articles', names: ['Confirm the legacy refresh branch is clean for discovery paths'] }],
  },
];

describe('corpus account pause switch', () => {
  it('has one dependency-free node and a true/false CLI', () => {
    const source = readFileSync(SWITCH, 'utf8');
    // Only Node built-ins plus the corpus identity (and the JSON it reads): a workflow with a
    // sparse checkout must list those two files next to this one, checked below.
    const importedModules = [...source.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gmu)].map((match) => match[1]);
    expect(importedModules.length).toBeGreaterThan(0);
    expect(importedModules.every((specifier) => specifier.startsWith('node:') || specifier === '../../lib/corpus-identity.mjs')).toBe(true);
    expect((source.match(/CORPUS_ACCOUNT_PAUSED\s*=/gu) ?? [])).toHaveLength(1);
    expect(CORPUS_ACCOUNT_PAUSED).toBe(true);
    expect(LEGACY_ARTICLE_SHARD_WRITES_PAUSED).toBe(true);
    expect(CORPUS_REPOSITORY).toBe(corpusIdentity.fullName);
    expect(filterCorpusTargets(`valerielinc-ops/frontaliere-si-o-no ${corpusIdentity.fullName}`, true))
      .toBe('valerielinc-ops/frontaliere-si-o-no');
    expect(filterCorpusTargets(`valerielinc-ops/frontaliere-si-o-no ${corpusIdentity.fullName}`, false))
      .toBe(`valerielinc-ops/frontaliere-si-o-no ${corpusIdentity.fullName}`);

    const cli = spawnSync(process.execPath, [SWITCH], { encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout.trim()).toBe('true');
    expect(cli.stderr).toBe('');
    const articleShardCli = spawnSync(process.execPath, [SWITCH, '--legacy-article-shard-writes'], { encoding: 'utf8' });
    expect(articleShardCli.status).toBe(0);
    expect(articleShardCli.stdout.trim()).toBe('true');
    expect(articleShardCli.stderr).toBe('');
  });

  it('every sparse checkout that runs the switch also materialises the corpus identity', () => {
    const workflowDir = join(ROOT, '.github/workflows');
    const withSwitch = readdirSync(workflowDir)
      .filter((name) => name.endsWith('.yml'))
      .filter((name) => /^\s+\/?scripts\/ci\/lib\/corpus-account-pause\.mjs\s*$/mu.test(readFileSync(join(workflowDir, name), 'utf8')));
    expect(withSwitch.length).toBeGreaterThan(0);
    for (const name of withSwitch) {
      const source = readFileSync(join(workflowDir, name), 'utf8');
      expect(source, name).toMatch(/^\s+\/?scripts\/lib\/corpus-identity\.mjs\s*$/mu);
      expect(source, name).toMatch(/^\s+\/?scripts\/lib\/corpus-identity\.json\s*$/mu);
    }
  });

  it('keeps the legacy corpus synchronization workflows paused', () => {
    const cli = spawnSync(process.execPath, [SWITCH, '--consolato-sync'], { encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout.trim()).toBe('true');

    for (const file of [
      'mirror-articles-engine',
      'sync-articles-sitemaps',
      'sync-crawler-workflows-to-corpus',
      'sync-loop-clock-to-corpus',
    ]) {
      const { document } = readWorkflow(`.github/workflows/${file}.yml`);
      const guards = Object.values(document.jobs ?? {}).flatMap((job) => job.steps ?? [])
        .filter((step) => step.id === 'corpus_pause');
      expect(guards).not.toHaveLength(0);
      for (const guard of guards) {
        expect(guard.run).toContain('corpus-account-pause.mjs --consolato-sync');
      }
    }
  });

  it('blocks direct legacy Git transports before loading corpus credentials', () => {
    for (const [file, job, guardName, credentialName] of [
      ['.github/workflows/apply-generator-rewire-to-nanako.yml', 'apply', 'Hold suspended corpus transport before credential loading', 'Load the corpus credential and identity'],
      ['.github/workflows/transport-generator-to-nanako.yml', 'transport', 'Hold suspended corpus transport before credential loading', 'Load the corpus credential and identity'],
      ['.github/workflows/mirror-articles-corpus.yml', 'mirror', 'Hold suspended corpus transport before credential loading', 'Load the corpus credential and identity'],
    ] as const) {
      const { document } = readWorkflow(file);
      const steps = document.jobs?.[job]?.steps ?? [];
      const guard = steps.find((step) => step.name === guardName);
      expect(guard?.run, `${file} guard`).toContain('scripts/ci/lib/corpus-account-pause.mjs');
      expect(steps.indexOf(guard!), `${file} guard order`).toBeLessThan(steps.findIndex((step) => step.name === credentialName));
    }
  });

  it('blocks direct corpus transport scripts before credentials or GitHub calls', () => {
    for (const file of [
      'scripts/ci/sync-crawler-workflows-to-corpus.sh',
      'scripts/ci/sync-loop-clock-to-corpus.sh',
    ]) {
      const result = spawnSync('bash', [join(ROOT, file)], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_WORKSPACE: ROOT,
          CORPUS_GITHUB_PAT: '',
          GITHUB_SHA: '',
        },
      });
      const output = `${result.stdout}${result.stderr}`;
      expect(result.status, file).not.toBe(0);
      expect(output, file).toContain('transport to the former corpus is paused');
      expect(output, file).not.toContain('CORPUS_GITHUB_PAT is required');
    }
  });

  it('non permette il fallback dal corpus al token del sito durante la pausa', () => {
    const env = {
      FOLLOWUP_SITE_REPO: 'valerielinc-ops/frontaliere-si-o-no',
      FOLLOWUP_CORPUS_REPO: CORPUS_REPOSITORY,
      CORPUS_ACCOUNT_PAUSED: 'true',
      CORPUS_GITHUB_PAT: 'corpus-test-token',
      GITHUB_PAT: 'site-test-token',
      GH_TOKEN: 'github-test-token',
    };
    expect(bucketRepoToken(CORPUS_REPOSITORY, env)).toBe('');
    expect(bucketRepoToken('valerielinc-ops/frontaliere-si-o-no', env)).toBe('site-test-token');
  });

  it.each(workflowContracts)('$file guards corpus work and leaves site work unguarded', (contract) => {
    const { source } = readWorkflow(contract.file);
    expect(source).toContain(contract.pauseNotice ?? DEFAULT_PAUSE_NOTICE);
    for (const name of contract.corpus.names) {
      expect(findStep(contract.file, contract.corpus.job, name).if, `${contract.file} / ${name}`)
        .toContain(PAUSE_GUARD);
    }
    for (const name of contract.corpus.explicitFalseNames ?? []) {
      const condition = String(findStep(contract.file, contract.corpus.job, name).if ?? '');
      expect(condition, `${contract.file} / ${name}`).toMatch(EXPLICIT_PAUSE_AND);
      expect(condition, `${contract.file} / ${name}`).not.toMatch(/\|\|/u);
      expect(condition, `${contract.file} / ${name}`).not.toContain(PAUSE_GUARD);
    }
    for (const name of contract.corpus.unguarded ?? []) {
      expect(String(findStep(contract.file, contract.corpus.job, name).if ?? ''), `${contract.file} / ${name}`)
        .not.toContain(PAUSE_GUARD);
    }
    for (const group of contract.site ?? []) {
      for (const name of group.names) {
        expect(String(findStep(contract.file, group.job, name).if ?? ''), `${contract.file} / ${name}`)
          .not.toContain(PAUSE_GUARD);
      }
    }
  });

  it('L0 pause check fails closed when the helper errors or returns an invalid state', () => {
    const file = '.github/workflows/loop-l0-data-truth.yml';
    const pauseCheck = findStep(file, 'audit', 'Check corpus account pause');
    expect(pauseCheck.if).toBe('always()');
    expect(pauseCheck.run).toContain("echo 'paused=true' >> \"$GITHUB_OUTPUT\"");
    expect(findStep(file, 'audit', 'Audit corpus manifest').if).toBe('always()');
    expect(findStep(file, 'audit', 'Record canonical L0 evidence').if).toBe('always()');

    for (const name of workflowContracts.find((contract) => contract.file === file)?.corpus.explicitFalseNames ?? []) {
      const condition = String(findStep(file, 'audit', name).if ?? '');
      expect(condition, name).toMatch(EXPLICIT_PAUSE_AND);
      expect(condition, name).not.toMatch(/\|\|/u);
      expect(condition, name).not.toContain(PAUSE_GUARD);
    }
  });

  it('propaga la pausa anche agli assert downstream della sincronizzazione senza dichiarare un commit', () => {
    const { source } = readWorkflow('.github/workflows/sync-articles-sitemaps.yml');
    for (const name of [
      'Assert the pulled corpus actually reached main',
      'Assert the refresh snapshot was committed',
      'Assert the non-preview sync snapshot was committed',
    ]) {
      const step = findStep('.github/workflows/sync-articles-sitemaps.yml', 'sync', name);
      // The condition is the original one; the pause travels as an env value
      // and the script itself declines to claim a delivery.
      expect(step.if).not.toContain(PAUSE_GUARD);
      expect(step.if).toBe(name === 'Assert the non-preview sync snapshot was committed'
        ? "github.event.inputs.dry_run != 'true'"
        : "github.event.inputs.dry_run != 'true' && steps.commit.outputs.published-via-pr != 'true'");
      expect(step.env?.CORPUS_ACCOUNT_PAUSED).toBe('${{ steps.corpus_pause.outputs.paused }}');
    }
    const pull = findStep('.github/workflows/sync-articles-sitemaps.yml', 'sync', 'Pull the article corpus and published HTTP surface');
    expect(pull.if).toBeUndefined();
    expect(pull.env?.CORPUS_ACCOUNT_PAUSED).toBe('${{ steps.corpus_pause.outputs.paused }}');
    expect(findStep('.github/workflows/sync-articles-sitemaps.yml', 'sync', 'Validate article routing integrity').if)
      .toBe("steps.pull-article-surface.outputs.skipped != 'true'");
    expect(source).toContain('no corpus snapshot was read or committed');
    expect(source).toContain('CORPUS_ACCOUNT_PAUSED');
    const pausedObservation = findStep('.github/workflows/loop-l0-data-truth.yml', 'audit', 'Record paused L0 observation');
    expect(pausedObservation.if).toContain("steps.corpus_pause.outputs.paused == 'true'");
    expect(pausedObservation.run).toContain('paused.json');
    const upload = findStep('.github/workflows/loop-l0-data-truth.yml', 'audit', 'Upload L0 observation and decision');
    expect(upload.with?.['if-no-files-found']).toBe('error');
  });

  it('con la pausa il pull non legge la rete e dichiara skipped; l assert non dichiara consegne', () => {
    const dir = mkdtempSync(join(tmpdir(), 'corpus-pause-'));
    try {
      const output = join(dir, 'out.txt');
      writeFileSync(output, '');
      const env = { ...process.env, CORPUS_ACCOUNT_PAUSED: 'true', GITHUB_OUTPUT: output };
      const pull = spawnSync(process.execPath, [join(ROOT, 'scripts/ci/pull-articles-surface.mjs')], { encoding: 'utf8', env });
      expect(pull.status).toBe(0);
      const written = readFileSync(output, 'utf8');
      expect(written).toContain('skipped=true');
      expect(written).not.toContain('skipped=false');
      const assertRun = spawnSync(process.execPath, [join(ROOT, 'scripts/ci/assert-articles-sync-delivered.mjs')], { encoding: 'utf8', env });
      expect(assertRun.status).toBe(0);
      expect(assertRun.stdout).toContain('delivery not asserted');
      expect(assertRun.stdout).not.toContain('every article this run pulled is committed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('filtra il target corpus prima del piano e riusa la lista filtrata anche nel job di rotazione', () => {
    const { document, source } = readWorkflow('.github/workflows/codex-auth-rotate.yml');
    const resolveTargets = document.jobs?.plan?.steps?.find((step) => step.id === 'resolve_targets');
    expect(resolveTargets?.run).toContain('filterCorpusTargets');
    expect(resolveTargets?.run).toContain('::notice::Corpus repository temporarily unavailable; corpus calls are paused.');
    expect(document.jobs?.plan?.steps?.find((step) => step.id === 'plan')?.env?.CODEX_AUTH_ROTATE_TARGETS)
      .toContain('steps.resolve_targets.outputs.targets');
    expect(document.jobs?.rotate?.env?.CODEX_AUTH_ROTATE_TARGETS)
      .toContain('needs.plan.outputs.targets');
    expect(source).toContain('rotation keeps only the site source target');
  });

  it('passa lo stato della pausa all’action Codex che può usare il bridge corpus', () => {
    for (const [file, stepId] of [
      ['.github/workflows/issue-decompose.yml', 'codex_decompose'],
      ['.github/workflows/post-merge-followup.yml', 'followup'],
    ] as const) {
      const { document } = readWorkflow(file);
      const step = Object.values(document.jobs ?? {})
        .flatMap((job) => job.steps ?? [])
        .find((candidate) => candidate.id === stepId);
      expect(step?.env?.CORPUS_ACCOUNT_PAUSED, `${file} / ${stepId}`)
        .toBe('${{ steps.corpus_pause.outputs.paused }}');
    }
    const decompose = readWorkflow('.github/workflows/issue-decompose.yml').document.jobs?.decompose?.steps
      ?.find((candidate) => candidate.id === 'codex_decompose');
    expect(decompose?.with?.codex_corpus_github_token)
      .toContain('env.CORPUS_GITHUB_PAT || env.GITHUB_PAT');
    const followup = readWorkflow('.github/workflows/post-merge-followup.yml').document.jobs?.followup?.steps
      ?.find((candidate) => candidate.id === 'followup');
    expect(followup?.with?.codex_corpus_github_token)
      .toContain('env.CORPUS_GITHUB_PAT || env.GITHUB_PAT');
  });

  it('esegue il loader prima di azzerare il token corpus in ogni workflow interessato', () => {
    const orderedSteps = [
      ['.github/workflows/close-recovered-failure-issues.yml', 'reconcile', 'Load cross-repo token from Remote Config'],
      ['.github/workflows/issue-decompose.yml', 'decompose', 'Load corpus routing credentials from Remote Config'],
      ['.github/workflows/license-audit.yml', 'audit', 'Load R2, Codex and PR credentials from Remote Config'],
      ['.github/workflows/needs-human-sweep.yml', 'failure_verdicts', 'Load cross-repo token from Remote Config'],
      ['.github/workflows/post-merge-followup.yml', 'followup', 'Load cross-repo follow-up credentials'],
      ['.github/workflows/refresh-astra-vehicle-stats.yml', 'refresh', 'Load secrets from Remote Config'],
      ['.github/workflows/refresh-bfs-stats.yml', 'refresh', 'Load secrets from Remote Config'],
      ['.github/workflows/secret-scanning-sweep.yml', 'sweep', 'Load owner tokens from Remote Config'],
      ['.github/workflows/sync-articles-sitemaps.yml', 'sync', 'Load publishing credentials from Remote Config'],
    ] as const;
    for (const [file, job, loader] of orderedSteps) {
      expect(stepPosition(file, job, 'Clear corpus token while calls are paused'), `${file} clear`)
        .toBe(stepPosition(file, job, loader) + 1);
    }
  });

  it('con costante false conserva le condizioni effettive di origin/main', () => {
    // Solo i workflow MODIFICATI: uno aggiunto non ha una versione su origin/main da confrontare (`git show` fallirebbe)
    // e uno rimosso non ha condizioni correnti. Una PR che non tocca nessun workflow non ha niente da confrontare: e'
    // un esito valido (il test entra nella selezione dei test correlati anche per PR che toccano solo script CI del
    // suo grafo di import, senza nessun workflow), non un'asserzione da forzare con `> 0`.
    const changed = spawnSync('git', ['diff', '--name-only', '--diff-filter=M', 'origin/main...HEAD', '--', '.github/workflows'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(changed.status).toBe(0);
    const workflowPaths = changed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);

    for (const relativePath of workflowPaths) {
      const current = readWorkflow(relativePath).document;
      const origin = originWorkflow(relativePath);
      for (const [jobId, originJob] of Object.entries(origin.jobs ?? {})) {
        const currentSteps = current.jobs?.[jobId]?.steps ?? [];
        const originSteps = originJob?.steps ?? [];
        const currentByKey = stepOccurrences(currentSteps);
        const originByKey = stepOccurrences(originSteps);
        for (const [key, currentStep] of currentByKey) {
          const originStep = originByKey.get(key);
          if (!originStep) continue;
          const currentCondition = normalizeIfWhenPauseIsFalse(currentStep.if)
            // The publisher now verifies the private marker before receipts;
            // this step replaced the old shard-heartbeat proof by design.
            .replaceAll(
              'steps.require-excluded-articolisvizzera-marker.outcome',
              'steps.require-excluded-articolisvizzera-heartbeat.outcome',
            );
          const expectedCondition = relativePath === '.github/workflows/loop-l0-data-truth.yml'
            && L0_PUBLIC_EVIDENCE_ALWAYS_STEPS.has(`${jobId}/${key}`)
            ? 'always()'
            : normalizeIfWhenPauseIsFalse(originStep.if);
          expect(
            currentCondition,
            `${relativePath} / ${jobId} / ${key}`,
          ).toBe(expectedCondition);
        }
      }
    }
  });

  it('rende esplicita la pausa del peer nel drainer, senza fermare il drain del sito', () => {
    const { document } = readWorkflow('.github/workflows/followup-drainer.yml');
    const drain = document.jobs?.drain?.steps?.find((step) => step.name === 'Drain follow-up queue (deterministic, no Claude)');
    expect(drain?.env?.FAIRNESS_PEER_REPO).toContain("steps.corpus_pause.outputs.paused != 'true'");
    expect(drain?.if).toBeUndefined();
  });
});
