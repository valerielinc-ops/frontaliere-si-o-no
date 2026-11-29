import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  CORPUS_ACCOUNT_PAUSED,
  CORPUS_REPOSITORY,
  filterCorpusTargets,
} from '../scripts/ci/lib/corpus-account-pause.mjs';
import { bucketRepoToken } from '../scripts/ci/collect-followup-batch.mjs';

type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
};

type Workflow = {
  jobs?: Record<string, { steps?: Step[]; env?: Record<string, string> }>;
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SWITCH = join(ROOT, 'scripts/ci/lib/corpus-account-pause.mjs');
const PAUSE_GUARD = "steps.corpus_pause.outputs.paused != 'true'";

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

const workflowContracts = [
  {
    file: '.github/workflows/close-recovered-failure-issues.yml',
    corpus: {
      job: 'reconcile',
      names: [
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
      names: [
        'Prepare Firebase credentials for corpus routing',
        'Load corpus routing credentials from Remote Config',
        'Snapshot corpus for child routing (zero-Claude)',
        'Check decompose child routing (zero-Claude)',
      ],
    },
    site: [{ job: 'decompose', names: ['Run Codex Luna Max decompose'] }],
  },
  {
    file: '.github/workflows/license-audit.yml',
    corpus: {
      job: 'audit',
      names: ['Sync audited blog covers into the corpus publisher'],
    },
    site: [{ job: 'audit', names: ['Run read-only licence audit', 'Keep the read-only report as the final report'] }],
  },
  {
    file: '.github/workflows/loop-l0-data-truth.yml',
    corpus: {
      job: 'audit',
      names: [
        'Prepare Firebase credentials for stale-manifest recovery',
        'Load publisher recovery credentials from Remote Config',
        'Request bounded publisher recovery for stale manifest',
      ],
    },
    site: [{ job: 'audit', names: ['Audit corpus manifest', 'Record canonical L0 evidence'] }],
  },
  {
    file: '.github/workflows/needs-human-sweep.yml',
    corpus: {
      job: 'failure_verdicts',
      names: [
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
        'Prepare Firebase credentials for follow-up routing',
        'Load cross-repo follow-up credentials',
        'Gate sul conio — corpus (zero-agent)',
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
    corpus: { job: 'sweep', names: ['Sweep nanakokyobashi-rgb repositories'] },
    site: [{ job: 'sweep', names: ['Sweep valerielinc-ops repositories'] }],
  },
  {
    file: '.github/workflows/sync-articles-sitemaps.yml',
    corpus: {
      job: 'sync',
      names: [
        'Verify publisher provenance via read-only metadata API',
        'Prepare Firebase credentials for PR publishing',
        'Load publishing credentials from Remote Config',
        'Pull the article corpus and published HTTP surface',
        'Validate article routing integrity',
        'Escalate a sync that keeps being skipped',
        'Request bounded publisher recovery after persistent skip',
        'Clear the skip escalation',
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
    expect(source).not.toMatch(/^\s*import\s/m);
    expect((source.match(/CORPUS_ACCOUNT_PAUSED\s*=/gu) ?? [])).toHaveLength(1);
    expect(CORPUS_ACCOUNT_PAUSED).toBe(true);
    expect(CORPUS_REPOSITORY).toBe('nanakokyobashi-rgb/frontaliere-articles');
    expect(filterCorpusTargets('valerielinc-ops/frontaliere-si-o-no nanakokyobashi-rgb/frontaliere-articles', true))
      .toBe('valerielinc-ops/frontaliere-si-o-no');
    expect(filterCorpusTargets('valerielinc-ops/frontaliere-si-o-no nanakokyobashi-rgb/frontaliere-articles', false))
      .toBe('valerielinc-ops/frontaliere-si-o-no nanakokyobashi-rgb/frontaliere-articles');

    const cli = spawnSync(process.execPath, [SWITCH], { encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout.trim()).toBe('true');
    expect(cli.stderr).toBe('');
  });

  it('non permette il fallback dal corpus al token del sito durante la pausa', () => {
    const env = {
      FOLLOWUP_SITE_REPO: 'valerielinc-ops/frontaliere-si-o-no',
      FOLLOWUP_CORPUS_REPO: CORPUS_REPOSITORY,
      CORPUS_ACCOUNT_PAUSED: 'true',
      GITHUB_PAT_NANAKO: 'nanako-test-token',
      GITHUB_PAT: 'site-test-token',
      GH_TOKEN: 'github-test-token',
    };
    expect(bucketRepoToken(CORPUS_REPOSITORY, env)).toBe('');
    expect(bucketRepoToken('valerielinc-ops/frontaliere-si-o-no', env)).toBe('site-test-token');
  });

  it.each(workflowContracts)('$file guards corpus work and leaves site work unguarded', (contract) => {
    const { source } = readWorkflow(contract.file);
    expect(source).toContain('::notice::Corpus account paused:');
    for (const name of contract.corpus.names) {
      expect(findStep(contract.file, contract.corpus.job, name).if, `${contract.file} / ${name}`)
        .toContain(PAUSE_GUARD);
    }
    for (const group of contract.site ?? []) {
      for (const name of group.names) {
        expect(String(findStep(contract.file, group.job, name).if ?? ''), `${contract.file} / ${name}`)
          .not.toContain(PAUSE_GUARD);
      }
    }
  });

  it('propaga la pausa anche agli assert downstream della sincronizzazione senza dichiarare un commit', () => {
    const { source } = readWorkflow('.github/workflows/sync-articles-sitemaps.yml');
    for (const name of [
      'Assert the pulled corpus actually reached main',
      'Assert the refresh snapshot was committed',
      'Assert the non-preview sync snapshot was committed',
    ]) {
      expect(findStep('.github/workflows/sync-articles-sitemaps.yml', 'sync', name).if)
        .toContain("steps.gate.outputs.skipped != 'true'");
    }
    expect(source).toContain('no corpus snapshot was read or committed');
    expect(source).toContain('CORPUS_ACCOUNT_PAUSED');
  });

  it('filtra il target corpus prima del piano e riusa la lista filtrata anche nel job di rotazione', () => {
    const { document, source } = readWorkflow('.github/workflows/codex-auth-rotate.yml');
    const resolveTargets = document.jobs?.plan?.steps?.find((step) => step.id === 'resolve_targets');
    expect(resolveTargets?.run).toContain('filterCorpusTargets');
    expect(resolveTargets?.run).toContain('::notice::Corpus account paused:');
    expect(document.jobs?.plan?.steps?.find((step) => step.id === 'plan')?.env?.CODEX_AUTH_ROTATE_TARGETS)
      .toContain('steps.resolve_targets.outputs.targets');
    expect(document.jobs?.rotate?.env?.CODEX_AUTH_ROTATE_TARGETS)
      .toContain('needs.plan.outputs.targets');
    expect(source).toContain('the site source target remains active');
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
  });

  it('rende esplicita la pausa del peer nel drainer, senza fermare il drain del sito', () => {
    const { document } = readWorkflow('.github/workflows/followup-drainer.yml');
    const drain = document.jobs?.drain?.steps?.find((step) => step.name === 'Drain follow-up queue (deterministic, no Claude)');
    expect(drain?.env?.FAIRNESS_PEER_REPO).toContain("steps.corpus_pause.outputs.paused != 'true'");
    expect(drain?.if).toBeUndefined();
  });
});
