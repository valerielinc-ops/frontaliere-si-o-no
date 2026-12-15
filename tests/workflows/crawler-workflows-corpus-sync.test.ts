import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  CRAWLER_WORKFLOW_FILES,
  CORPUS_OBSERVER_FILES,
  assertCrawlerManifestDelta,
  prepareCrawlerWorkflowCorpusSync,
} from '../../scripts/ci/prepare-crawler-workflow-corpus-sync.mjs';
import {
  PIN_BODY_SECTIONS,
  UNREFRESHABLE_TITLE,
  unrefreshableAnnotation,
  WATCHDOG_RUNTIME_PATH,
  assertTranslatePendingArtifact,
  assertWatchdogRuntimeDelta,
  evaluateWatchdogTargetAssumptions,
  gitBlobSha,
  manifestDigest,
  renderPinBodySections,
  replacePinBodySections,
} from '../../scripts/ci/translate-watchdog-pin.mjs';

import {
  CRAWLER_GENERATION_PORTABLE_TOKEN_EXPR as PORTABLE_GENERATION_TOKEN_EXPR,
} from '../../scripts/generate-crawler-group-workflows.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const workflowPath = path.join(ROOT, '.github/workflows/sync-crawler-workflows-to-corpus.yml');
const scriptPath = path.join(ROOT, 'scripts/ci/sync-crawler-workflows-to-corpus.sh');
const workflowSource = fs.readFileSync(workflowPath, 'utf8');
const workflow = YAML.parse(workflowSource);
const on = workflow.on ?? workflow.true;
const script = fs.readFileSync(scriptPath, 'utf8');

describe('crawler workflow corpus transport', () => {
  it('ha trigger main sui portable artifact e schedule di recupero', () => {
    expect(on.push.branches).toEqual(['main']);
    expect(on.push.paths).toContain('.github/corpus-workflows/**');
    expect(on.schedule?.length).toBeGreaterThan(0);
    expect(on.workflow_dispatch).toBeDefined();
  });

  it('usa sparse checkout e legge la credenziale cross-repo dal template server', () => {
    const checkout = workflow.jobs.sync.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    expect(checkout.with['sparse-checkout']).toContain('/.github/corpus-workflows/');
    expect(checkout.with['sparse-checkout']).toContain('/scripts/lib/corpus-github-pat.mjs');
    expect(checkout.with['sparse-checkout']).toContain('/scripts/ci/lib/corpus-transport-guard.sh');
    expect(workflowSource).toContain('FIREBASE_SERVICE_ACCOUNT_JSON: ${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON }}');
    expect(workflowSource).toContain('const token = await readCorpusGitHubPat()');
    expect(workflowSource).toContain('CORPUS_GITHUB_PAT: token');
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflowSource).not.toMatch(/(?<!CORPUS_)GITHUB_PAT|APP_TOKEN/);
  });

  it('materializza la closure degli import del gate body prima di aprire la PR corpus', () => {
    const checkout = workflow.jobs.sync.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    const sparsePaths = new Set(String(checkout.with['sparse-checkout'])
      .split(/\r?\n/)
      .map((entry) => entry.trim().replace(/^\//, ''))
      .filter(Boolean));
    const pending = [path.join(ROOT, 'scripts/ci/pr-body-check-gate.mjs')];
    const visited = new Set<string>();

    while (pending.length > 0) {
      const current = pending.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const source = fs.readFileSync(current, 'utf8');
      for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\s*)['"](\.[^'"]+)['"]/g)) {
        pending.push(path.resolve(path.dirname(current), match[1]));
      }
    }

    const missing = [...visited]
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .filter((file) => !sparsePaths.has(file))
      .sort();
    expect(missing).toEqual([]);
  });

  it('ritenta con backoff e fallisce loud dopo tre tentativi', () => {
    expect(workflowSource).toContain('for (const attempt of [1, 2, 3])');
    expect(workflowSource).toContain('const delay = attempt * 30');
    expect(workflowSource).toMatch(/transport exhausted 3 attempts/);
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  });

  it('non dichiara successo se il gate body non e eseguibile', () => {
    expect(script).toContain('::error::crawler transport body PR non verificabile');
    expect(script).toContain('exit "$gate_status"');
    expect(script).not.toContain('::warning::crawler transport body PR non verificabile');
  });

  it('pusha normalmente solo una branch PR e deduplica aggiornando quella aperta', () => {
    expect(script).toContain('gh pr list --repo "$target_repo" --state open');
    expect(script).toContain('--state open --limit 1000');
    expect(script).toContain('gh pr create --repo "$target_repo" --base main --head "$head_ref"');
    expect(script).toContain('git push -u origin "HEAD:$target_branch"');
    expect(script).not.toMatch(/git push[^\n]*(--force|HEAD:main|origin main)/);
    expect(script).toContain('branch updated, body kept except its watchdog pin sections');
    expect(script.indexOf('assert_transport_paths origin/main...HEAD'))
      .toBeLessThan(script.indexOf('git push -u origin "HEAD:$target_branch"'));
  });

  // Corpus PR 2066: il body dichiarava il pin del primo trasporto mentre il diff,
  // ritrasportato, ne portava un altro. Sulla PR gia' aperta si riscrivono SOLO
  // le sezioni del pin, e solo dopo il gate del body; titolo, label e resto no.
  it('sulla PR gia aperta aggiorna solo le sezioni del pin, passando dal gate del body', () => {
    const openBranch = script.slice(script.indexOf('if [ -n "$open_number" ]; then\n  # Non riscrivere'), script.indexOf('\nelse\n  if ! gh pr create'));
    expect(openBranch.length).toBeGreaterThan(0);
    // Invocazioni reali (argomento quotato o variabile), non i messaggi `::error::`.
    const edits = [...script.matchAll(/gh pr edit ["$][^\n]*/g)].map((match) => match[0]);
    expect(edits).toEqual(['gh pr edit "$open_number" --repo "$target_repo" --body-file "$updated_body"; then']);
    expect(openBranch).toContain(edits[0]);
    expect(openBranch).toContain('gh pr view "$open_number" --repo "$target_repo" --json body --jq .body > "$current_body"');
    const update = openBranch.indexOf('--update-body "$current_body" "$pin_state" "$updated_body"');
    const gate = openBranch.indexOf('pr-body-check-gate.mjs" --body-file "$updated_body"');
    const edit = openBranch.indexOf('gh pr edit');
    expect(update).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(update);
    expect(edit).toBeGreaterThan(gate);
    expect(openBranch).toContain('[ "$update_gate_status" -ne 0 ]');
    // Il ramo di creazione resta quello di prima e la PR aperta non ne passa.
    expect(openBranch).not.toContain('gh pr create');
    expect(script.slice(script.indexOf('\nelse\n  if ! gh pr create'))).not.toContain('gh pr edit');
    expect(script).not.toMatch(/gh pr edit[^\n]*(--title|--add-label|--remove-label|--body ")/);
  });

  it('deriva dal contratto l allowlist dei workflow esecutivi e rifiuta delete', () => {
    expect(script).toContain('expected_transport_paths=');
    expect(script).toContain('contract.artifacts.map');
    expect(script).toContain('contract.observers.map');
    expect(script).toContain('assert_transport_paths --cached');
    expect(script).toContain('assert_transport_paths origin/main...HEAD');
    expect(script).toContain('scripts/ci/lib/crawler-generation-group-ids.mjs');
    expect(script).toContain('--assert-manifest-delta');
    expect(script).toContain('git diff --cached --diff-filter=D --name-only');
    expect(script).toMatch(/refuses artifact deletion/);
    expect(script).not.toMatch(/content\/|engine\/|host\//);
  });

  it('normalizza un mapping owned duplicato dopo una riattestazione o un merge', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-duplicate-manifest-'));
    try {
      const manifestPath = path.join(tmp, 'scripts/ci/loop-sync-manifest.json');
      const baseline = { site: '1111111111111111', corpus: '1111111111111111', alignedAt: '2026-01-01' };
      const adaptedContract = {
        path: 'generator/data/crawler-cross-repo-contract.json',
        sitePath: '.github/corpus-workflows/contract.json',
        mode: 'adapted',
        adaptationIssue: 'https://github.com/nanakokyobashi-rgb/frontaliere-articles/issues/1314',
        reason: 'legacy corpus adaptation',
        baseline,
      };
      const identicalContract = {
        path: adaptedContract.path,
        sitePath: adaptedContract.sitePath,
        mode: 'identical',
        baseline: { ...baseline },
      };
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ files: [adaptedContract, identicalContract] })}\n`);

      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-01-01',
      });

      const prepared = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const contractEntries = prepared.files.filter((entry: any) =>
        entry.sitePath === '.github/corpus-workflows/contract.json');
      expect(contractEntries).toHaveLength(1);
      expect(contractEntries[0]).toMatchObject({
        path: identicalContract.path,
        sitePath: identicalContract.sitePath,
        mode: 'identical',
      });
      expect(contractEntries[0]).not.toHaveProperty('reason');
      expect(contractEntries[0]).not.toHaveProperty('adaptationIssue');

      expect(() => assertCrawlerManifestDelta({
        baseManifest: { files: [adaptedContract, identicalContract] },
        currentManifest: prepared,
      })).not.toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('conserva il metadata storico adaptationIssue quando il contratto e gia identical', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-identical-metadata-'));
    try {
      const manifestPath = path.join(tmp, 'scripts/ci/loop-sync-manifest.json');
      const entry = {
        path: 'generator/data/crawler-cross-repo-contract.json',
        sitePath: '.github/corpus-workflows/contract.json',
        mode: 'identical',
        adaptationIssue: 'https://github.com/nanakokyobashi-rgb/frontaliere-articles/issues/1314',
        reason: 'legacy corpus adaptation',
        baseline: { site: '1111111111111111', corpus: '1111111111111111', alignedAt: '2026-01-01' },
      };
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ files: [entry] })}\n`);

      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-01-01',
      });

      const prepared = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(prepared.files).toContainEqual(expect.objectContaining({
        sitePath: entry.sitePath,
        mode: 'identical',
        adaptationIssue: entry.adaptationIssue,
        reason: entry.reason,
      }));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserva il vincolo remoteDigestRequired sul contratto gia identical', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-remote-digest-'));
    try {
      const manifestPath = path.join(tmp, 'scripts/ci/loop-sync-manifest.json');
      const entry = {
        path: 'generator/data/crawler-cross-repo-contract.json',
        sitePath: '.github/corpus-workflows/contract.json',
        mode: 'identical',
        reason: 'remote digest is required before reattestation',
        remoteDigestRequired: true,
        baseline: { site: '1111111111111111', corpus: '1111111111111111', alignedAt: '2026-01-01' },
      };
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ files: [entry] })}\n`);

      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-01-01',
      });

      const prepared = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(prepared.files).toContainEqual(expect.objectContaining({
        sitePath: entry.sitePath,
        mode: 'identical',
        reason: entry.reason,
        remoteDigestRequired: true,
      }));
      expect(() => assertCrawlerManifestDelta({
        baseManifest: { files: [entry] },
        currentManifest: prepared,
      })).not.toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('converge il riferimento adaptationIssue senza reason quando il corpus ha gia perso la motivazione testuale', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-adaptation-issue-only-'));
    try {
      const manifestPath = path.join(tmp, 'scripts/ci/loop-sync-manifest.json');
      const entry = {
        path: 'generator/data/crawler-cross-repo-contract.json',
        sitePath: '.github/corpus-workflows/contract.json',
        mode: 'adapted',
        adaptationIssue: 'https://github.com/valerielinc-ops/frontaliere-si-o-no/issues/9478',
        baseline: { site: '1111111111111111', corpus: '1111111111111111', alignedAt: '2026-01-01' },
      };
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ files: [entry] })}\n`);

      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-01-01',
      });

      const prepared = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const contractEntry = prepared.files.find((candidate: any) => (
        candidate.sitePath === '.github/corpus-workflows/contract.json'
      ));
      expect(contractEntry).toMatchObject({
        path: entry.path,
        sitePath: entry.sitePath,
        mode: 'identical',
      });
      expect(contractEntry).not.toHaveProperty('adaptationIssue');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('converge il mapping adattato dell observer con coupling snapshot dopo il test corpus-only', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-observer-adaptation-'));
    try {
      const manifestPath = path.join(tmp, 'scripts/ci/loop-sync-manifest.json');
      const observerEntry = {
        path: 'generator/tests/crawler-cross-repo-artifacts.test.mjs',
        sitePath: '.github/corpus-workflows/observers/generator/tests/crawler-cross-repo-artifacts.test.mjs',
        mode: 'adapted',
        adaptationIssue: 'https://github.com/nanakokyobashi-rgb/frontaliere-articles/pull/3801',
        reason: 'corpus-only transport regression is verified in the corpus',
        couplingSnapshot: [
          { path: 'generator/data/crawler-cross-repo-contract.json', mode: 'identical' },
        ],
        baseline: { site: '1111111111111111', corpus: '1111111111111111', alignedAt: '2026-11-13' },
      };
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ files: [observerEntry] })}\n`);

      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-11-14',
      });

      const prepared = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const preparedObserver = prepared.files.find((entry: any) => (
        entry.sitePath === observerEntry.sitePath
      ));
      expect(preparedObserver).toMatchObject({
        path: observerEntry.path,
        sitePath: observerEntry.sitePath,
        mode: 'identical',
        couplingSnapshot: observerEntry.couplingSnapshot,
      });
      expect(preparedObserver).not.toHaveProperty('adaptationIssue');
      expect(preparedObserver).not.toHaveProperty('reason');

      const adaptedBase = structuredClone(prepared);
      const adaptedBaseObserver = adaptedBase.files.find((entry: any) => (
        entry.sitePath === observerEntry.sitePath
      ));
      Object.assign(adaptedBaseObserver, {
        mode: observerEntry.mode,
        adaptationIssue: observerEntry.adaptationIssue,
        reason: observerEntry.reason,
      });
      expect(() => assertCrawlerManifestDelta({
        baseManifest: adaptedBase,
        currentManifest: prepared,
      })).not.toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('descrive nel body generato il delta reale, senza conteggi fissi del catalogo', () => {
    expect(script).toContain('i file di trasporto effettivamente presenti nel diff della branch');
    expect(script).toContain('il trasporto resta limitato ai file elencati dal diff');
    expect(script).not.toMatch(/24 workflow crawler eseguibili|sette observer dedicati|32 baseline/);
  });

  it('emette stati espliciti nel body per evitare un finding Important del review-gate', () => {
    const bodyStart = script.indexOf('## Non implementato (ancora)');
    const bodyEnd = script.indexOf('\nBODY', bodyStart);
    expect(bodyStart).toBeGreaterThanOrEqual(0);
    expect(bodyEnd).toBeGreaterThan(bodyStart);
    const body = script.slice(bodyStart, bodyEnd);
    expect(body).toContain('- in questa PR, per scelta:');
    expect(body).toContain('**Motivo:**');
    expect(body).toContain('**Prossimo passo:**');
    expect(body).toContain('- blocked:');
    expect(body).not.toContain('\n- by construction:');
    expect(body).not.toContain('\n- per scelta:');
  });

  it('lo script di consegna e sintatticamente valido', () => {
    expect(() => execFileSync('bash', ['-n', scriptPath], { stdio: 'pipe' })).not.toThrow();
  });

  it('recupera branch remoto orfano quando il primo pr create fallisce', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-remote-'));
    try {
      const seed = path.join(tmp, 'seed');
      const remote = path.join(tmp, 'corpus.git');
      const bin = path.join(tmp, 'bin');
      const state = path.join(tmp, 'create-failed-once');
      const calls = path.join(tmp, 'gh-calls');
      fs.mkdirSync(path.join(seed, 'scripts/ci'), { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(seed, 'scripts/ci/loop-sync-manifest.json'), JSON.stringify({
        files: [
          {
            path: 'generator/data/corpus-owned.json',
            mode: 'corpus-only',
            reason: 'fixture owned only by corpus',
          },
        ],
      }));
      execFileSync('git', ['init', '-b', 'main'], { cwd: seed, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'test'], { cwd: seed });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: seed });
      execFileSync('git', ['add', '.'], { cwd: seed });
      execFileSync('git', ['commit', '-m', 'seed'], { cwd: seed, stdio: 'pipe' });
      execFileSync('git', ['clone', '--bare', seed, remote], { stdio: 'pipe' });

      const ghStub = path.join(bin, 'gh');
      fs.writeFileSync(ghStub, `#!/usr/bin/env bash
set -euo pipefail
if [ "$1 $2" = "api user" ]; then
  printf '%s\\n' 'consolatoliechtenstein-art'
elif [ "$1 $2" = "pr list" ]; then
  printf '%s\\n' "$GH_STUB_LIST_JSON"
elif [ "$1 $2" = "pr create" ]; then
  printf '%s\\n' create >> "$GH_STUB_CALLS"
  if [ ! -f "$GH_STUB_STATE" ]; then
    touch "$GH_STUB_STATE"
    exit 1
  fi
  printf '%s\\n' 'https://example.test/pull/1'
else
  exit 2
fi
`);
      fs.chmodSync(ghStub, 0o700);
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CORPUS_GITHUB_PAT: 'test-token-not-a-secret',
        CORPUS_TRANSPORT_TEST_FIXTURE: 'true',
        GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
        GITHUB_WORKSPACE: ROOT,
        CRAWLER_SYNC_TARGET_URL: remote,
        GH_STUB_STATE: state,
        GH_STUB_CALLS: calls,
        GH_STUB_LIST_JSON: '[]',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      };
      expect(() => execFileSync('bash', [scriptPath], { cwd: ROOT, env, stdio: 'pipe' })).toThrow();
      expect(execFileSync('git', ['--git-dir', remote, 'branch', '--list', 'crawler-workflows-lockstep-*'], { encoding: 'utf8' }))
        .toContain('crawler-workflows-lockstep-0123456789ab');

      // Simula main avanzato dopo il push orfano: il retry deve creare un vero
      // merge commit, quindi l'identità Git deve essere configurata PRIMA del merge.
      fs.writeFileSync(path.join(seed, 'main-advanced.txt'), 'advanced\n');
      execFileSync('git', ['add', 'main-advanced.txt'], { cwd: seed });
      execFileSync('git', ['commit', '-m', 'advance main'], { cwd: seed, stdio: 'pipe' });
      execFileSync('git', ['push', remote, 'main'], { cwd: seed, stdio: 'pipe' });

      expect(() => execFileSync('bash', [scriptPath], { cwd: ROOT, env, stdio: 'pipe' })).not.toThrow();
      expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['create', 'create']);
      const transportedGroup = execFileSync('git', [
        '--git-dir', remote,
        'show',
        'crawler-workflows-lockstep-0123456789ab:.github/workflows/crawler-group-01.yml',
      ], { encoding: 'utf8' });
      expect(transportedGroup).toContain('sparse cross-repo execution');
      expect(transportedGroup).toContain(`crawler-generation-${PORTABLE_GENERATION_TOKEN_EXPR}-group-01`);
      expect(transportedGroup).toContain('node scripts/crawler-group-generation-finalizer.mjs');
      expect(transportedGroup).toContain('uses: actions/upload-artifact@v7');
      expect(transportedGroup).toContain('retention-days: 14');
      const transportedContract = JSON.parse(execFileSync('git', [
        '--git-dir', remote,
        'show',
        'crawler-workflows-lockstep-0123456789ab:generator/data/crawler-cross-repo-contract.json',
      ], { encoding: 'utf8' }));
      expect(transportedContract.crawlerGeneration).toMatchObject({
        mode: 'shadow',
        artifactRetentionDays: 14,
        dispatchesTranslation: false,
      });
      expect(transportedContract.siteRuntimePaths).toContain('scripts/lib/crawler-generation-receipt.mjs');
      expect(transportedContract.siteRuntimePaths).toContain('scripts/crawler-generation-observer.mjs');
      expect(execFileSync('git', [
        '--git-dir', remote,
        'show',
        'crawler-workflows-lockstep-0123456789ab:.github/workflows/crawler-generation-observer-shadow.yml',
      ], { encoding: 'utf8' })).toContain('crawler-generation-sentinel-${{ inputs.generation_token }}');
      expect(execFileSync('git', [
        '--git-dir', remote,
        'show',
        'crawler-workflows-lockstep-0123456789ab:generator/tests/crawler-cross-repo-artifacts.test.mjs',
      ], { encoding: 'utf8' })).toContain('crawler unici');
      const transportedLoopManifest = JSON.parse(execFileSync('git', [
        '--git-dir', remote,
        'show',
        'crawler-workflows-lockstep-0123456789ab:scripts/ci/loop-sync-manifest.json',
      ], { encoding: 'utf8' }));
      const ownedMappings = transportedLoopManifest.files.filter((entry: any) =>
        entry.sitePath?.startsWith('.github/corpus-workflows/'));
      expect(ownedMappings).toHaveLength(CRAWLER_WORKFLOW_FILES.length + CORPUS_OBSERVER_FILES.length + 1);
      expect(ownedMappings).toEqual(expect.arrayContaining(CORPUS_OBSERVER_FILES.map(({ source, target }) => ({
        path: target,
        sitePath: `.github/corpus-workflows/${source}`,
        mode: 'identical',
        baseline: expect.objectContaining({ site: expect.any(String), corpus: expect.any(String) }),
      }))));
      expect(transportedLoopManifest.files.find((entry: any) =>
        entry.path === 'generator/data/corpus-owned.json').reason).toBe('fixture owned only by corpus');
      expect(Number(execFileSync('git', [
        '--git-dir', remote,
        'rev-list', '--count', '--merges', 'crawler-workflows-lockstep-0123456789ab',
      ], { encoding: 'utf8' }).trim())).toBeGreaterThan(0);

      const callsAfterRecovery = fs.readFileSync(calls, 'utf8');
      const forkLike = {
        ...env,
        GH_STUB_LIST_JSON: JSON.stringify([{
          number: 99,
          headRefName: 'crawler-workflows-lockstep-foreign',
          baseRefName: 'main',
          headRepositoryOwner: { login: 'foreign-owner' },
          headRepository: { name: 'frontaliere-articles' },
          author: { login: 'consolatoliechtenstein-art' },
          isCrossRepository: true,
        }]),
      };
      expect(() => execFileSync('bash', [scriptPath], { cwd: ROOT, env: forkLike, stdio: 'pipe' }))
        .toThrow();
      expect(fs.readFileSync(calls, 'utf8')).toBe(callsAfterRecovery);

      // Una branch remota orfana contaminata deve fallire sul delta completo
      // prima del push, lasciando il ref remoto byte-per-byte invariato.
      const contaminatedSha = 'fedcba9876543210fedcba9876543210fedcba98';
      const contaminatedBranch = `crawler-workflows-lockstep-${contaminatedSha.slice(0, 12)}`;
      execFileSync('git', ['fetch', remote, 'crawler-workflows-lockstep-0123456789ab'], {
        cwd: seed,
        stdio: 'pipe',
      });
      execFileSync('git', ['checkout', '-b', contaminatedBranch, 'FETCH_HEAD'], {
        cwd: seed,
        stdio: 'pipe',
      });
      fs.writeFileSync(path.join(seed, 'unexpected.txt'), 'must never be transported\n');
      execFileSync('git', ['add', 'unexpected.txt'], { cwd: seed });
      execFileSync('git', ['commit', '-m', 'contaminate orphan'], { cwd: seed, stdio: 'pipe' });
      execFileSync('git', ['push', remote, contaminatedBranch], { cwd: seed, stdio: 'pipe' });
      const before = execFileSync('git', ['--git-dir', remote, 'rev-parse', contaminatedBranch], {
        encoding: 'utf8',
      }).trim();
      expect(() => execFileSync('bash', [scriptPath], {
        cwd: ROOT,
        env: { ...env, GITHUB_SHA: contaminatedSha },
        stdio: 'pipe',
      })).toThrow();
      const after = execFileSync('git', ['--git-dir', remote, 'rev-parse', contaminatedBranch], {
        encoding: 'utf8',
      }).trim();
      expect(after).toBe(before);

      const manifestSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const manifestBranch = `crawler-workflows-lockstep-${manifestSha.slice(0, 12)}`;
      execFileSync('git', ['fetch', remote, 'crawler-workflows-lockstep-0123456789ab'], {
        cwd: seed,
        stdio: 'pipe',
      });
      execFileSync('git', ['checkout', '-B', manifestBranch, 'FETCH_HEAD'], {
        cwd: seed,
        stdio: 'pipe',
      });
      const loopManifestPath = path.join(seed, 'scripts/ci/loop-sync-manifest.json');
      const loopManifest = JSON.parse(fs.readFileSync(loopManifestPath, 'utf8'));
      loopManifest.files.find((entry: any) => entry.path === 'generator/data/corpus-owned.json').reason =
        'contaminated non-owned entry';
      fs.writeFileSync(loopManifestPath, `${JSON.stringify(loopManifest, null, 2)}\n`);
      execFileSync('git', ['add', 'scripts/ci/loop-sync-manifest.json'], { cwd: seed });
      execFileSync('git', ['commit', '-m', 'contaminate non-owned manifest entry'], {
        cwd: seed,
        stdio: 'pipe',
      });
      execFileSync('git', ['push', remote, manifestBranch], { cwd: seed, stdio: 'pipe' });
      const manifestBefore = execFileSync('git', ['--git-dir', remote, 'rev-parse', manifestBranch], {
        encoding: 'utf8',
      }).trim();
      expect(() => execFileSync('bash', [scriptPath], {
        cwd: ROOT,
        env: { ...env, GITHUB_SHA: manifestSha },
        stdio: 'pipe',
      })).toThrow();
      const manifestAfter = execFileSync('git', ['--git-dir', remote, 'rev-parse', manifestBranch], {
        encoding: 'utf8',
      }).trim();
      expect(manifestAfter).toBe(manifestBefore);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);
  it('REGRESSIONE corpus #2008: una branch di trasporto in conflitto con main viene rigenerata, non lascia il trasporto fermo', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-conflict-'));
    try {
      const seed = path.join(tmp, 'seed');
      const remote = path.join(tmp, 'corpus.git');
      const bin = path.join(tmp, 'bin');
      const calls = path.join(tmp, 'gh-calls');
      const manifestPath = path.join(seed, 'scripts/ci/loop-sync-manifest.json');
      const manifest = (reason: string) => JSON.stringify({
        files: [{ path: 'generator/data/corpus-owned.json', mode: 'corpus-only', reason }],
      });
      fs.mkdirSync(path.join(seed, 'scripts/ci'), { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(manifestPath, manifest('fixture owned only by corpus'));
      const git = (args: string[], cwd = seed) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
      git(['init', '-b', 'main']);
      git(['config', 'user.name', 'test']);
      git(['config', 'user.email', 'test@example.com']);
      git(['add', '.']);
      git(['commit', '-m', 'seed']);
      execFileSync('git', ['clone', '--bare', seed, remote], { stdio: 'pipe' });

      const ghStub = path.join(bin, 'gh');
      fs.writeFileSync(ghStub, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$GH_STUB_CALLS"
if [ "$1 $2" = "api user" ]; then
  printf '%s\\n' 'consolatoliechtenstein-art'
elif [ "$1 $2" = "pr list" ]; then
  printf '%s\\n' "$GH_STUB_LIST_JSON"
elif [ "$1 $2" = "pr create" ]; then
  printf '%s\\n' 'https://example.test/pull/1'
elif [ "$1 $2" = "pr close" ]; then
  exit 0
else
  exit 2
fi
`);
      fs.chmodSync(ghStub, 0o700);
      const branch = 'crawler-workflows-lockstep-0123456789ab';
      const rebuiltBranch = `${branch}-rebuilt`;
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CORPUS_GITHUB_PAT: 'test-token-not-a-secret',
        CORPUS_TRANSPORT_TEST_FIXTURE: 'true',
        GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
        GITHUB_WORKSPACE: ROOT,
        CRAWLER_SYNC_TARGET_URL: remote,
        GH_STUB_CALLS: calls,
        GH_STUB_LIST_JSON: '[]',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      };
      // Prima consegna: branch + PR aperta.
      execFileSync('bash', [scriptPath], { cwd: ROOT, env, stdio: 'pipe' });
      const delivered = execFileSync('git', ['--git-dir', remote, 'rev-parse', branch], { encoding: 'utf8' }).trim();

      // main del corpus cambia la stessa riga del manifest: il merge della
      // branch di trasporto con main va in conflitto.
      fs.writeFileSync(manifestPath, manifest('reason updated on corpus main'));
      git(['add', '.']);
      git(['commit', '-m', 'corpus main moves the manifest']);
      git(['push', remote, 'main']);
      const mainTip = git(['rev-parse', 'HEAD']).trim();

      const openPr = JSON.stringify([{
        number: 2008,
        headRefName: branch,
        baseRefName: 'main',
        headRepositoryOwner: { login: 'consolatoliechtenstein-art' },
        headRepository: { name: 'frontaliere-articles' },
        author: { login: 'consolatoliechtenstein-art' },
        isCrossRepository: false,
      }]);
      expect(() => execFileSync('bash', [scriptPath], {
        cwd: ROOT,
        env: { ...env, GH_STUB_LIST_JSON: openPr },
        stdio: 'pipe',
      })).not.toThrow();

      // La vecchia branch non viene riscritta (niente force-push)…
      expect(execFileSync('git', ['--git-dir', remote, 'rev-parse', branch], { encoding: 'utf8' }).trim()).toBe(delivered);
      // …la consegna rinasce su una branch nuova figlia di main, senza merge…
      expect(execFileSync('git', ['--git-dir', remote, 'rev-parse', `${rebuiltBranch}^`], { encoding: 'utf8' }).trim()).toBe(mainTip);
      expect(Number(execFileSync('git', ['--git-dir', remote, 'rev-list', '--count', '--merges', `${mainTip}..${rebuiltBranch}`], { encoding: 'utf8' }).trim())).toBe(0);
      // …conserva la riga di main e riporta il trasporto.
      const transported = JSON.parse(execFileSync('git', ['--git-dir', remote, 'show', `${rebuiltBranch}:scripts/ci/loop-sync-manifest.json`], { encoding: 'utf8' }));
      expect(transported.files.find((entry: { path: string }) => entry.path === 'generator/data/corpus-owned.json').reason)
        .toBe('reason updated on corpus main');
      expect(transported.files.some((entry: { sitePath?: string }) => entry.sitePath?.startsWith('.github/corpus-workflows/'))).toBe(true);
      // La PR in conflitto viene chiusa PRIMA di aprire la nuova: resta una sola PR di trasporto.
      const ghCalls = fs.readFileSync(calls, 'utf8').split('\n');
      const close = ghCalls.findIndex((line) => line.startsWith('pr close 2008') && line.includes('--delete-branch'));
      const creates = ghCalls.map((line, i) => (line.startsWith('pr create') ? i : -1)).filter((i) => i >= 0);
      expect(close).toBeGreaterThan(-1);
      expect(creates).toHaveLength(2);
      expect(creates[1]).toBeGreaterThan(close);
      expect(ghCalls[creates[1]]).toContain(`--head ${rebuiltBranch}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('lo sparse checkout del job contiene ogni script Node che la consegna esegue, con i suoi import', () => {
    const checkout = workflow.jobs.sync.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    const sparsePaths = new Set(String(checkout.with['sparse-checkout'])
      .split(/\r?\n/)
      .map((entry) => entry.trim().replace(/^\//, ''))
      .filter(Boolean));
    const pending = [...script.matchAll(/\$site_root\/(scripts\/[A-Za-z0-9_./-]+\.mjs)/g)]
      .map((match) => path.join(ROOT, match[1]));
    expect(pending.length).toBeGreaterThan(0);
    const visited = new Set<string>();
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const source = fs.readFileSync(current, 'utf8');
      for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\s*)['"](\.[^'"]+)['"]/g)) {
        pending.push(path.resolve(path.dirname(current), match[1]));
      }
    }
    const missing = [...visited]
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .filter((file) => !sparsePaths.has(file))
      .sort();
    expect(missing).toEqual([]);
    expect(on.push.paths).toContain('scripts/ci/translate-watchdog-pin.mjs');
  });
});

// Il corpus tiene un pin sul blob di `translate-pending.yml` nel runtime del
// suo watchdog. Corpus #1998 e #2052: il trasporto consegnava il workflow nuovo
// senza il pin e la PR di lockstep restava rossa finche' qualcuno non lo
// rinfrescava a mano (20 ore su #2052).
describe('crawler workflow corpus transport — pin del watchdog translate', () => {
  const TRANSLATE_WORKFLOW = '.github/workflows/translate-pending.yml';
  const MANIFEST = 'scripts/ci/loop-sync-manifest.json';
  const WATCHDOG_REASON = 'fixture: runtime corpus-only del watchdog translate';
  const siteArtifact = fs.readFileSync(path.join(ROOT, '.github/corpus-workflows/translate-pending.yml'));
  const runtimeSource = (pin: string) => [
    "export const TARGET_WORKFLOW_PATH = '.github/workflows/translate-pending.yml';",
    `export const TARGET_WORKFLOW_BLOB_SHA = '${pin}';`,
    "const ALLOWED_EVENTS = new Set(['schedule', 'workflow_dispatch']);",
    "export const holds = (job) => job?.name === 'translate' && job?.status === 'in_progress';",
    '',
  ].join('\n');

  /** Corpus finto con workflow, runtime del watchdog e manifest coerenti fra loro. */
  function setupCorpus(tmp: string, { workflow, siteRoot = ROOT }: { workflow: Buffer | string; siteRoot?: string }) {
    const seed = path.join(tmp, 'seed');
    const remote = path.join(tmp, 'corpus.git');
    const bin = path.join(tmp, 'bin');
    const bodyCopy = path.join(tmp, 'pr-body.md');
    const pin = gitBlobSha(Buffer.from(workflow));
    const runtime = runtimeSource(pin);
    fs.mkdirSync(path.join(seed, 'scripts/ci'), { recursive: true });
    fs.mkdirSync(path.join(seed, '.github/workflows'), { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(seed, TRANSLATE_WORKFLOW), workflow);
    fs.writeFileSync(path.join(seed, WATCHDOG_RUNTIME_PATH), runtime);
    fs.writeFileSync(path.join(seed, MANIFEST), `${JSON.stringify({
      files: [
        { path: 'generator/data/corpus-owned.json', mode: 'corpus-only', reason: 'fixture owned only by corpus' },
        {
          path: WATCHDOG_RUNTIME_PATH,
          mode: 'corpus-only',
          reason: WATCHDOG_REASON,
          baseline: { site: null, corpus: manifestDigest(Buffer.from(runtime)), alignedAt: '2026-01-01' },
        },
      ],
    }, null, 2)}\n`);
    const git = (args: string[], cwd = seed) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
    git(['init', '-b', 'main']);
    git(['config', 'user.name', 'test']);
    git(['config', 'user.email', 'test@example.com']);
    git(['add', '.']);
    git(['commit', '-m', 'seed']);
    execFileSync('git', ['clone', '--bare', seed, remote], { stdio: 'pipe' });

    const ghStub = path.join(bin, 'gh');
    fs.writeFileSync(ghStub, `#!/usr/bin/env bash
set -euo pipefail
if [ "$1 $2" = "api user" ]; then
  printf '%s\\n' 'consolatoliechtenstein-art'
elif [ "$1 $2" = "pr list" ]; then
  printf '%s\\n' "\${GH_STUB_LIST_JSON:-[]}"
elif [ "$1 $2" = "pr view" ]; then
  # Come gh pr view --jq .body: il body seguito da un newline.
  cat "$GH_STUB_BODY"; printf '\\n'
elif [ "$1 $2" = "pr create" ] || [ "$1 $2" = "pr edit" ]; then
  printf '%s\\n' "$1 $2" >> "$GH_STUB_BODY.calls"
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--body-file" ]; then cp "$2" "$GH_STUB_BODY"; fi
    shift
  done
  printf '%s\\n' 'https://example.test/pull/1'
else
  exit 2
fi
`);
    fs.chmodSync(ghStub, 0o700);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CORPUS_GITHUB_PAT: 'test-token-not-a-secret',
      CORPUS_TRANSPORT_TEST_FIXTURE: 'true',
      GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
      GITHUB_WORKSPACE: siteRoot,
      CRAWLER_SYNC_TARGET_URL: remote,
      GH_STUB_BODY: bodyCopy,
      // Con FORCE_COLOR i `console.log` numerici dello script escono colorati
      // e i suoi confronti interi falliscono: l'esito non deve dipendere dal terminale.
      FORCE_COLOR: '0',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const branch = 'crawler-workflows-lockstep-0123456789ab';
    const show = (ref: string) => execFileSync('git', ['--git-dir', remote, 'show', ref], { encoding: 'utf8' });
    const run = (extraEnv: Record<string, string> = {}) => execFileSync('bash', [path.join(siteRoot, 'scripts/ci/sync-crawler-workflows-to-corpus.sh')], {
      cwd: siteRoot,
      env: { ...env, ...extraEnv },
      stdio: 'pipe',
      encoding: 'utf8',
    });
    const changedPaths = () => execFileSync('git', ['--git-dir', remote, 'diff', '--name-only', 'main', branch], { encoding: 'utf8' })
      .split('\n').filter(Boolean);
    const watchdogEntry = () => JSON.parse(show(`${branch}:${MANIFEST}`)).files
      .find((entry: { path: string }) => entry.path === WATCHDOG_RUNTIME_PATH);
    return { remote, branch, pin, runtime, bodyCopy, show, run, changedPaths, watchdogEntry };
  }

  it('cambio di translate-pending.yml: pin e baseline del manifest rinfrescati nello stesso commit', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-pin-'));
    try {
      const corpus = setupCorpus(tmp, { workflow: 'name: workflow rivisto in passato\n' });
      corpus.run();

      // L'albero consegnato e' quello in cui il test del corpus passa: pin = blob
      // sha del workflow nuovo, digest del manifest = sha256[0..16] del runtime.
      const deliveredBlob = execFileSync('git', ['--git-dir', corpus.remote, 'rev-parse', `${corpus.branch}:${TRANSLATE_WORKFLOW}`], { encoding: 'utf8' }).trim();
      expect(deliveredBlob).toBe(gitBlobSha(siteArtifact));
      const deliveredRuntime = corpus.show(`${corpus.branch}:${WATCHDOG_RUNTIME_PATH}`);
      expect(deliveredRuntime).toBe(runtimeSource(deliveredBlob));
      expect(corpus.watchdogEntry()).toEqual({
        path: WATCHDOG_RUNTIME_PATH,
        mode: 'corpus-only',
        reason: WATCHDOG_REASON,
        baseline: { site: null, corpus: manifestDigest(Buffer.from(deliveredRuntime)), alignedAt: '2026-01-01' },
      });
      expect(corpus.changedPaths()).toEqual(expect.arrayContaining([TRANSLATE_WORKFLOW, WATCHDOG_RUNTIME_PATH, MANIFEST]));
      // Un solo commit: workflow e pin non possono arrivare separati.
      expect(execFileSync('git', ['--git-dir', corpus.remote, 'rev-list', '--count', `main..${corpus.branch}`], { encoding: 'utf8' }).trim()).toBe('1');
      expect(execFileSync('git', ['--git-dir', corpus.remote, 'log', '-1', '--format=%B', corpus.branch], { encoding: 'utf8' }))
        .toContain('Refresh translate watchdog pin');
      const body = fs.readFileSync(corpus.bodyCopy, 'utf8');
      expect(body).toContain(`pin del watchdog rinfrescato: \`${corpus.pin}\` → \`${deliveredBlob}\``);
      expect(body.indexOf('pin del watchdog rinfrescato')).toBeLessThan(body.indexOf('## Non implementato (ancora)'));
      expect(body).not.toContain(UNREFRESHABLE_TITLE);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('translate-pending.yml invariato: il runtime del watchdog non viene toccato', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-pin-'));
    try {
      const corpus = setupCorpus(tmp, { workflow: siteArtifact });
      corpus.run();
      const changed = corpus.changedPaths();
      expect(changed).toContain(MANIFEST);
      expect(changed).not.toContain(WATCHDOG_RUNTIME_PATH);
      expect(changed).not.toContain(TRANSLATE_WORKFLOW);
      expect(corpus.show(`${corpus.branch}:${WATCHDOG_RUNTIME_PATH}`)).toBe(corpus.runtime);
      expect(corpus.watchdogEntry().baseline.corpus).toBe(manifestDigest(Buffer.from(corpus.runtime)));
      expect(fs.readFileSync(corpus.bodyCopy, 'utf8')).not.toContain('pin del watchdog');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('workflow nuovo senza job translate: pin NON rinfrescato, avviso nel body e job rosso col titolo stabile', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-pin-'));
    try {
      // Sito finto: stessi script, ma un artifact translate-pending senza il job
      // `translate` (rinominato), dichiarato coerentemente dal contratto.
      // Contiene SOLO i path dello sparse checkout del job: la consegna deve
      // riuscire con quelli. `realpath`: gli script riconoscono il proprio
      // avvio confrontando argv con il path reale del modulo.
      const siteRoot = path.join(fs.realpathSync(tmp), 'site');
      const source = path.join(siteRoot, '.github/corpus-workflows');
      const checkout = workflow.jobs.sync.steps.find((step: any) => step.uses === 'actions/checkout@v7');
      for (const entry of String(checkout.with['sparse-checkout']).split(/\r?\n/)) {
        const relative = entry.trim().replace(/^\//, '').replace(/\/$/, '');
        if (!relative) continue;
        fs.mkdirSync(path.dirname(path.join(siteRoot, relative)), { recursive: true });
        fs.cpSync(path.join(ROOT, relative), path.join(siteRoot, relative), { recursive: true });
      }
      const renamed = siteArtifact.toString('utf8').replace(/^ {2}translate:$/m, '  translate_all:');
      expect(renamed).not.toBe(siteArtifact.toString('utf8'));
      fs.writeFileSync(path.join(source, 'translate-pending.yml'), renamed);
      const sha256 = (content: Buffer | string) => execFileSync('shasum', ['-a', '256'], { input: content, encoding: 'utf8' }).slice(0, 64);
      const contractPath = path.join(source, 'contract.json');
      const contract = fs.readFileSync(contractPath, 'utf8');
      expect(contract.split(sha256(siteArtifact))).toHaveLength(2);
      fs.writeFileSync(contractPath, contract.replace(sha256(siteArtifact), sha256(renamed)));

      const corpus = setupCorpus(tmp, { workflow: 'name: workflow rivisto in passato\n', siteRoot });
      let failure: { status?: number; stdout?: string } = {};
      try {
        corpus.run();
      } catch (error) {
        failure = error as typeof failure;
      }
      expect(failure.status).toBe(1);
      expect(failure.stdout).toContain(unrefreshableAnnotation('error', '').slice(0, -2));
      expect(failure.stdout).toMatch(/^::error title=Lockstep crawler%3A pin del watchdog translate non rinfrescabile[^\n]*job `translate` assente dal workflow$/m);

      // La consegna e' avvenuta comunque: il rosso del corpus e' il segnale.
      expect(corpus.show(`${corpus.branch}:${TRANSLATE_WORKFLOW}`)).toBe(renamed);
      expect(corpus.changedPaths()).not.toContain(WATCHDOG_RUNTIME_PATH);
      expect(corpus.show(`${corpus.branch}:${WATCHDOG_RUNTIME_PATH}`)).toBe(corpus.runtime);
      expect(corpus.watchdogEntry().baseline.corpus).toBe(manifestDigest(Buffer.from(corpus.runtime)));
      const body = fs.readFileSync(corpus.bodyCopy, 'utf8');
      const pending = body.slice(body.indexOf('## Non implementato (ancora)'));
      expect(pending).toContain(`- blocked: decisione del proprietario. ${UNREFRESHABLE_TITLE}`);
      expect(pending).toContain('**Motivo:** job `translate` assente dal workflow. **Prossimo passo:**');
      expect(body).not.toContain('pin del watchdog rinfrescato');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('assert_translate_pending_artifact fallisce su un artifact diverso dal contratto o senza il gate richiesto', () => {
    // La guardia gira dopo la copia e prima che qualunque file venga messo in stage.
    expect(script).toMatch(/^assert_translate_pending_artifact\(\) \{$/m);
    const prepared = script.indexOf('"$site_root/.github/corpus-workflows" "$PWD"\nassert_translate_pending_artifact\n');
    expect(prepared).toBeGreaterThan(-1);
    expect(prepared).toBeLessThan(script.indexOf('git add -- '));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-artifact-'));
    try {
      const sourceDir = path.join(ROOT, '.github/corpus-workflows');
      const delivered = path.join(tmp, TRANSLATE_WORKFLOW);
      fs.mkdirSync(path.dirname(delivered), { recursive: true });
      fs.writeFileSync(delivered, siteArtifact);
      expect(() => assertTranslatePendingArtifact({ sourceDir, corpusRoot: tmp })).not.toThrow();

      fs.writeFileSync(delivered, `${siteArtifact.toString('utf8')}# mirror stantio\n`);
      expect(() => assertTranslatePendingArtifact({ sourceDir, corpusRoot: tmp })).toThrow(/does not match the contract/);
      fs.rmSync(delivered);
      expect(() => assertTranslatePendingArtifact({ sourceDir, corpusRoot: tmp })).toThrow(/missing from the corpus checkout/);

      // Contratto e artifact coerenti fra loro, ma senza il gate `repair_lane_budget`.
      const gateless = siteArtifact.toString('utf8').replace(/^(\s+)id: repair_lane_budget$/m, '$1id: other_gate');
      const staleSource = path.join(tmp, 'source');
      fs.mkdirSync(staleSource);
      fs.writeFileSync(path.join(staleSource, 'contract.json'), JSON.stringify({
        artifacts: [{
          file: 'translate-pending.yml',
          artifactSha256: execFileSync('shasum', ['-a', '256'], { input: gateless, encoding: 'utf8' }).slice(0, 64),
        }],
      }));
      fs.writeFileSync(delivered, gateless);
      expect(() => assertTranslatePendingArtifact({ sourceDir: staleSource, corpusRoot: tmp }))
        .toThrow(/lacks the required gate step `repair_lane_budget`/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rinfresca solo se il workflow rispetta le presunzioni statiche del runtime del watchdog', () => {
    const runtime = runtimeSource('0'.repeat(40));
    const workflowText = siteArtifact.toString('utf8');
    const violations = (text: string) => evaluateWatchdogTargetAssumptions({ workflow: text, runtime });
    expect(violations(workflowText)).toEqual([]);
    expect(violations(workflowText.replace(/^ {2}translate:$/m, '  translate_all:')))
      .toEqual(['job `translate` assente dal workflow']);
    expect(violations(workflowText.replace(/^ {6}group: jobs-data-pipeline$/m, '      group: another-mutex')).join('\n'))
      .toContain('non tiene il mutex `jobs-data-pipeline`');
    expect(violations(workflowText.replace(/^ {6}cancel-in-progress: false$/m, '      cancel-in-progress: true')).join('\n'))
      .toContain('cancel-in-progress: false');
    expect(violations(workflowText.replace(/^ {4}timeout-minutes: 350$/m, '    timeout-minutes: 720')).join('\n'))
      .toContain('non e\' un intero entro 350');
    expect(violations(workflowText.replace(/^ {2}workflow_dispatch:$/m, '  push:')).join('\n'))
      .toContain('trigger fuori dagli eventi ammessi dal watchdog');
    expect(violations(workflowText.replace(/^jobs:$/m, 'concurrency: jobs-data-pipeline\njobs:')).join('\n'))
      .toContain('`concurrency` a livello di workflow');
    // Il mutex deve stare sul SOLO job bersaglio: un guard dentro il mutex
    // (in blocco o inline) cambia chi e' il detentore.
    const otherJobs = [...workflowText.slice(workflowText.indexOf('\njobs:\n')).matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)]
      .map((match) => match[1])
      .filter((name) => name !== 'translate');
    expect(otherJobs.length).toBeGreaterThan(0);
    const guard = otherJobs[0];
    expect(violations(workflowText.replace(
      `\n  ${guard}:\n`,
      `\n  ${guard}:\n    concurrency:\n      group: jobs-data-pipeline\n      cancel-in-progress: false\n`,
    ))).toEqual([`il job \`${guard}\` dichiara \`concurrency\`: il mutex \`jobs-data-pipeline\` deve stare sul solo job \`translate\``]);
    expect(violations(workflowText.replace(`\n  ${guard}:\n`, `\n  ${guard}:\n    concurrency: another-group\n`)).join('\n'))
      .toContain(`il job \`${guard}\` dichiara \`concurrency\``);
    expect(violations(workflowText.replace(`\n  ${guard}:\n`, `\n  "${guard}":\n`)).join('\n'))
      .toContain('job in forma non generata');
    // Runtime che non dichiara piu' il job bersaglio: nessun rinfresco alla cieca.
    expect(evaluateWatchdogTargetAssumptions({ workflow: workflowText, runtime: 'export const X = 1;\n' }))
      .toHaveLength(1);
  });

  it('il path del runtime nell allowlist ammette solo la riga del pin e la sua baseline', () => {
    const base = runtimeSource('a'.repeat(40));
    const workflowBytes = Buffer.from('name: consegnato\n');
    const pinned = runtimeSource(gitBlobSha(workflowBytes));
    expect(assertWatchdogRuntimeDelta({ baseRuntime: base, currentRuntime: base, workflowBytes })).toBeNull();
    expect(assertWatchdogRuntimeDelta({ baseRuntime: base, currentRuntime: pinned, workflowBytes }))
      .toEqual({ previousPin: 'a'.repeat(40), nextPin: gitBlobSha(workflowBytes) });
    expect(() => assertWatchdogRuntimeDelta({ baseRuntime: base, currentRuntime: `${pinned}export const smuggled = 1;\n`, workflowBytes }))
      .toThrow(/beyond its target workflow pin/);
    expect(() => assertWatchdogRuntimeDelta({ baseRuntime: base, currentRuntime: runtimeSource('b'.repeat(40)), workflowBytes }))
      .toThrow(/does not match the delivered workflow/);
    expect(() => assertWatchdogRuntimeDelta({ baseRuntime: undefined, currentRuntime: pinned, workflowBytes }))
      .toThrow(/may not add or remove/);
    expect(script.indexOf('--describe "$PWD" "$pin_state"'))
      .toBeLessThan(script.indexOf('git push -u origin "HEAD:$target_branch"'));

    const entry = (corpus: string, reason = WATCHDOG_REASON) => ({
      path: WATCHDOG_RUNTIME_PATH,
      mode: 'corpus-only',
      reason,
      baseline: { site: null, corpus, alignedAt: '2026-01-01' },
    });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-manifest-'));
    try {
      // Manifest reale del trasporto: il preparatore aggiunge le voci owned.
      fs.mkdirSync(path.join(tmp, 'scripts/ci'), { recursive: true });
      fs.writeFileSync(path.join(tmp, MANIFEST), JSON.stringify({ files: [entry('1111111111111111')] }));
      prepareCrawlerWorkflowCorpusSync({
        sourceDir: path.join(ROOT, '.github/corpus-workflows'),
        corpusRoot: tmp,
        alignedAt: '2026-01-01',
      });
      const prepared = fs.readFileSync(path.join(tmp, MANIFEST), 'utf8');
      const delta = (current: ReturnType<typeof entry>, watchdogRuntimeDigest?: string) => () => {
        const currentManifest = JSON.parse(prepared);
        currentManifest.files[0] = current;
        assertCrawlerManifestDelta({
          baseManifest: { files: [entry('1111111111111111')] },
          currentManifest,
          watchdogRuntimeDigest,
        });
      };
      const outsideOwned = /outside its owned baselines/;
      expect(delta(entry('1111111111111111'))).not.toThrow();
      // La deroga vale solo per il digest del file realmente nel checkout…
      expect(delta(entry('2222222222222222'), '2222222222222222')).not.toThrow();
      expect(delta(entry('2222222222222222'))).toThrow(outsideOwned);
      expect(delta(entry('2222222222222222'), '3333333333333333')).toThrow(outsideOwned);
      // …e solo per `baseline.corpus`: nessun altro campo della voce puo' cambiare.
      expect(delta(entry('2222222222222222', 'reason riscritta'), '2222222222222222')).toThrow(outsideOwned);

      // Una branch persistente puo' ricevere un record corpus-side in mezzo ai
      // mapping già trasportati quando il suo merge con main è pulito. L'ordine
      // non è parte del contratto, ma una mutazione del record resta vietata.
      const reordered = JSON.parse(prepared);
      reordered.files.reverse();
      expect(() => assertCrawlerManifestDelta({
        baseManifest: { files: [entry('1111111111111111')] },
        currentManifest: reordered,
      })).not.toThrow();

      const baseWithCorpusEntry = {
        files: [
          { path: 'generator/data/corpus-owned.json', mode: 'corpus-only', reason: 'stable' },
          entry('1111111111111111'),
        ],
      };
      const mutatedCorpusEntry = JSON.parse(prepared);
      mutatedCorpusEntry.files.push({
        path: 'generator/data/corpus-owned.json',
        mode: 'corpus-only',
        reason: 'changed outside transport ownership',
      });
      expect(() => assertCrawlerManifestDelta({
        baseManifest: baseWithCorpusEntry,
        currentManifest: mutatedCorpusEntry,
      })).toThrow(outsideOwned);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // Corpus PR 2066: primo trasporto col pin `bb1c1e69…`, ritrasporto dopo un
  // cambio di translate-pending.yml col pin `befa1307…`, body fermo al primo.
  // Titolo di fallimento: «Lockstep crawler: il body della PR di trasporto
  // dichiara un pin diverso dal diff».
  describe('body della PR gia aperta: la riga del pin segue la consegna', () => {
    const { implemented: IMPL, pending: PEND } = PIN_BODY_SECTIONS;
    const pinLine = (from: string, to: string) => `${IMPL.legacyPrefix} \`${from}\` → \`${to}\` (resto della riga).\n`;
    const blockedLine = `${PEND.legacyPrefix}: il pin resta \`x\`. **Motivo:** m. **Prossimo passo:** p.\n`;
    const head = [
      '## Implementato',
      '',
      '- in questa PR: primo bullet del trasporto.',
      '- in questa PR: secondo bullet,',
      '  con una riga di continuazione.',
    ].join('\n');
    const tail = [
      '',
      '## Non implementato (ancora)',
      '',
      '- in questa PR, per scelta: bullet fisso. **Motivo:** m. **Prossimo passo:** p.',
      '- blocked: review del corpus.',
    ].join('\n');
    const sections = (lines: { implemented?: string; pending?: string }) => renderPinBodySections(lines);

    it('con i marcatori sostituisce solo il loro interno e lascia byte per byte il resto', () => {
      const created = sections({ implemented: pinLine('a'.repeat(40), 'b'.repeat(40)) });
      const body = `${head}\n${created.implemented}- in questa PR: aggiunto dall'orchestratore dopo la creazione.\n${tail}\n${created.pending}\nCloses #4242\n\n### Review\n\nnota libera\n`;
      const next = sections({ implemented: pinLine('a'.repeat(40), 'c'.repeat(40)), pending: blockedLine });
      const { body: updated, changed } = replacePinBodySections(body, next);
      expect(changed).toBe(true);
      expect(updated).toBe(body
        .replace(created.implemented, next.implemented)
        .replace(created.pending, next.pending));
      expect(updated.split(IMPL.legacyPrefix)).toHaveLength(2);
      expect(updated).not.toContain('b'.repeat(40));
      // Contenuto invariato: nessuna scrittura richiesta.
      expect(replacePinBodySections(updated, next)).toEqual({ body: updated, changed: false });
      // Il pin che smette di cambiare svuota la sezione ma ne lascia i marcatori.
      const emptied = replacePinBodySections(updated, sections({})).body;
      expect(emptied).toContain(`${IMPL.start}\n${IMPL.end}\n- in questa PR: aggiunto`);
      expect(emptied).not.toContain(IMPL.legacyPrefix);
      expect(emptied).not.toContain(PEND.legacyPrefix);
    });

    it('senza marcatori sostituisce la riga generata in place, senza duplicarla', () => {
      const body = `${head}\n${pinLine('a'.repeat(40), 'b'.repeat(40))}${tail}\n\nAddresses nanakokyobashi-rgb/frontaliere-articles#1314\n`;
      const next = sections({ implemented: pinLine('a'.repeat(40), 'c'.repeat(40)) });
      const { body: updated } = replacePinBodySections(body, next);
      expect(updated).toBe(`${head}\n${next.implemented}${tail}\n${next.pending}\nAddresses nanakokyobashi-rgb/frontaliere-articles#1314\n`);
      expect(updated.split(IMPL.legacyPrefix)).toHaveLength(2);
      // Una seconda passata trova i marcatori e non cambia niente.
      expect(replacePinBodySections(updated, next).changed).toBe(false);
    });

    it('senza riga ne marcatori inserisce le sezioni dopo l ultimo bullet di quella giusta', () => {
      const body = `${head}\n\nCloses #4242\n${tail}\n`;
      const next = sections({ implemented: pinLine('a'.repeat(40), 'c'.repeat(40)), pending: blockedLine });
      expect(replacePinBodySections(body, next).body)
        .toBe(`${head}\n${next.implemented}\nCloses #4242\n${tail}\n${next.pending}`);
    });

    it('preserva i CRLF di un body modificato dalla UI e fallisce chiuso su marcatori ambigui', () => {
      const created = sections({ implemented: pinLine('a'.repeat(40), 'b'.repeat(40)) });
      const lf = `${head}\n${created.implemented}${tail}\n${created.pending}`;
      const crlf = lf.replace(/\n/g, '\r\n');
      const next = sections({ implemented: pinLine('a'.repeat(40), 'c'.repeat(40)) });
      const { body: updated } = replacePinBodySections(crlf, next);
      expect(updated).toBe(replacePinBodySections(lf, next).body.replace(/\n/g, '\r\n'));
      expect(() => replacePinBodySections(`${lf}${IMPL.start}\n`, next)).toThrow(/non accoppiati/);
      expect(() => replacePinBodySections('nessuna sezione\n', next)).toThrow(/assente dal body/);
      expect(() => replacePinBodySections(lf, { implemented: 'riga senza marcatori\n', pending: next.pending }))
        .toThrow(/coppia di marcatori/);
    });

    it('ritrasporto su PR aperta: il body dichiara il pin del diff, il testo dell orchestratore resta', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-sync-pin-body-'));
      try {
        // Sito finto con i soli path dello sparse checkout del job, per poter
        // cambiare translate-pending.yml (e il suo hash nel contratto) fra due trasporti.
        const siteRoot = path.join(fs.realpathSync(tmp), 'site');
        const source = path.join(siteRoot, '.github/corpus-workflows');
        const checkout = workflow.jobs.sync.steps.find((step: any) => step.uses === 'actions/checkout@v7');
        for (const entry of String(checkout.with['sparse-checkout']).split(/\r?\n/)) {
          const relative = entry.trim().replace(/^\//, '').replace(/\/$/, '');
          if (!relative) continue;
          fs.mkdirSync(path.dirname(path.join(siteRoot, relative)), { recursive: true });
          fs.cpSync(path.join(ROOT, relative), path.join(siteRoot, relative), { recursive: true });
        }
        const sha256 = (content: Buffer | string) => execFileSync('shasum', ['-a', '256'], { input: content, encoding: 'utf8' }).slice(0, 64);
        const reworked = `${siteArtifact.toString('utf8')}# ritrasporto dopo un cambio del workflow\n`;

        const corpus = setupCorpus(tmp, { workflow: 'name: workflow rivisto in passato\n', siteRoot });
        const calls = `${corpus.bodyCopy}.calls`;
        corpus.run();
        const created = fs.readFileSync(corpus.bodyCopy, 'utf8');
        const firstLine = `pin del watchdog rinfrescato: \`${corpus.pin}\` → \`${gitBlobSha(siteArtifact)}\``;
        expect(created).toContain(`${IMPL.start}\n- in questa PR: ${firstLine}`);
        expect(created).toContain(`${PEND.start}\n${PEND.end}\n`);

        // L'orchestratore arricchisce il body dopo la creazione.
        const orchestrated = `${created.replace(`${IMPL.end}\n`, `${IMPL.end}\n- in questa PR: nota dell'orchestratore aggiunta dopo la creazione.\n`)}\nCloses #4242\n`;
        fs.writeFileSync(corpus.bodyCopy, orchestrated);

        // Il sito cambia translate-pending.yml: il ritrasporto porta un pin nuovo.
        fs.writeFileSync(path.join(source, 'translate-pending.yml'), reworked);
        const contractPath = path.join(source, 'contract.json');
        fs.writeFileSync(contractPath, fs.readFileSync(contractPath, 'utf8').replace(sha256(siteArtifact), sha256(reworked)));
        const openPr = JSON.stringify([{
          number: 2066,
          headRefName: corpus.branch,
          baseRefName: 'main',
          headRepositoryOwner: { login: 'consolatoliechtenstein-art' },
          headRepository: { name: 'frontaliere-articles' },
          author: { login: 'consolatoliechtenstein-art' },
          isCrossRepository: false,
        }]);
        corpus.run({ GH_STUB_LIST_JSON: openPr });

        const deliveredPin = /^export const TARGET_WORKFLOW_BLOB_SHA = '([a-f0-9]{40})';$/m
          .exec(corpus.show(`${corpus.branch}:${WATCHDOG_RUNTIME_PATH}`))?.[1];
        expect(deliveredPin).toBe(gitBlobSha(reworked));
        const updated = fs.readFileSync(corpus.bodyCopy, 'utf8');
        expect(updated).toBe(orchestrated.replace(firstLine, `pin del watchdog rinfrescato: \`${corpus.pin}\` → \`${deliveredPin}\``));
        expect(fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean)).toEqual(['pr create', 'pr edit']);

        // Stessa consegna di nuovo: body gia' allineato, nessuna scrittura.
        corpus.run({ GH_STUB_LIST_JSON: openPr });
        expect(fs.readFileSync(corpus.bodyCopy, 'utf8')).toBe(updated);
        expect(fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean)).toEqual(['pr create', 'pr edit']);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }, 60_000);
  });
});
