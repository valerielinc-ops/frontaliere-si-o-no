import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';
import { GROUP_IDS, createCrawlerGenerationSentinel } from '../scripts/lib/crawler-generation-contract.mjs';
import {
  CRAWLER_GENERATION_PORTABLE_TOKEN_EXPR as PORTABLE_GENERATION_TOKEN_EXPR,
} from '../scripts/generate-crawler-group-workflows.mjs';
import { collectRelativeImportClosure } from './helpers/collectRelativeImportClosure';
import { classifyIssue } from '../scripts/lib/classify-issue.mjs';

const root = path.resolve(import.meta.dirname, '..');
const orchestratorPath = '.github/workflows/orchestrate-crawlers.yml';
const observerPath = '.github/corpus-workflows/observers/workflows/crawler-generation-observer-shadow.yml';
const uploadArtifactV7Sha = '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a';
const shadowFinalizeName = 'Finalize translation shadow preflight v2 observation';
const shadowUploadName = 'Upload translation shadow preflight v2 artifacts';
const CODEX_BUDGET_RESOLVER = 'Resolve Codex reserve budget';
const CODEX_MAX_CALLS_REPO_EXPR = '${{ vars.FREE_TRANSLATE_CODEX_MAX_CALLS }}';
const CODEX_PHASES = [
  'Phase 2a.2: Fix untranslated titles (free cascade, before descriptions)',
  'Phase 2b: Translate pending jobs (cascade top-up)',
  'Phase 2d: Fix untranslated titles (free cascade)',
  'Phase 2e: Fix untranslated descriptions (free cascade)',
];
const shadowCascadeEnv = {
  SHADOW_RUN_ATTEMPT: '${{ github.run_attempt }}',
  SHADOW_RUN_ID: '${{ github.run_id }}',
  SHADOW_SOURCE_REPOSITORY: '${{ github.repository }}',
  SHADOW_SOURCE_WORKFLOW: '${{ github.workflow_ref }}',
  SHADOW_WORKFLOW_BLOB_SHA: '${{ github.workflow_sha }}',
};
const recoveryReady = "(github.run_attempt == 1 || steps.recovery_guard.outcome == 'success')";
const expectedShadowHashes = {
  cascadeRun: '32dac0d952132cfd66c261cf4c4cd3c45b99dc2ba019fbb0a0f0d01a745a4718',
  finalize: '820bd133d1bd7156079a1fd44d875bcdc7ce2390f743c0cf7eae8fab7b9d0cd2',
  upload: '3cd267dc8289079f0cd74fb4fab019a457ecfed652769535c3190f55a8d81d89',
};

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function cloneDocument<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function expectedPortableRecoveryStep(sourceStep: any) {
  return {
    ...cloneDocument(sourceStep),
    if: `${sourceStep.if} && ${recoveryReady}`,
  };
}

function findUniqueStep(steps: any[], name: string) {
  const indexes = steps.flatMap((step, index) => step.name === name ? [index] : []);
  expect(indexes, `${name}: expected exactly one step`).toHaveLength(1);
  const index = indexes[0];
  return { index, step: steps[index] };
}

// Il portable NON e' piu' congelato su `origin/main`. Quel confronto
// (`expect(currentDocument).toEqual(baseDocument)`) rendeva rossa QUALUNQUE PR
// che lo cambiasse, quindi era soddisfacibile solo da un commit diretto su
// `main` — cioe' dall'unico percorso che salta questo gate, visto che
// `tests.yml` gira solo `on: pull_request`. #7355 ha rigenerato il portable
// correttamente dalla sorgente e ha comunque potuto rompere l'adiacenza della
// terna shadow, perche' il test non era nemmeno selezionabile (#7514, #7580).
//
// L'invariante che quel congelamento proteggeva — nessun drift non rivisto
// sull'artefatto AUTO-GENERATED — e' coperto in forma piu' forte e
// soddisfacibile da `portable == render(sorgente)`, che verificano
// tests/crawler-generation-barrier-workflows.test.ts e
// tests/generate-crawler-group-workflows.test.ts: vietano la modifica a mano e
// permettono la rigenerazione corretta, dove l'uguaglianza con `main` vietava
// entrambe. Qui restano il contratto shadow e l'equivalenza step-per-step con
// la sorgente in albero, che e' il confronto giusto per una PR.
function expectCurrentShadowContract(currentDocument: any, sourceDocument: any) {
  expect(currentDocument.concurrency).toBeUndefined();
  expect(currentDocument.jobs.translate.concurrency).toEqual({
    group: 'jobs-data-pipeline',
    'cancel-in-progress': false,
    queue: 'max',
  });

  const currentSteps = currentDocument.jobs.translate.steps;
  const sourceSteps = sourceDocument.jobs.translate.steps;
  const cascadeName = 'Phase 2b: Translate pending jobs (cascade top-up)';
  const currentCascade = findUniqueStep(currentSteps, cascadeName).step;
  const sourceCascade = findUniqueStep(sourceSteps, cascadeName).step;
  expect(currentCascade.id).toBe('translation_shadow_preflight_v2_decision');
  expect(typeof currentCascade.run).toBe('string');
  expect(sha256(currentCascade.run)).toBe(expectedShadowHashes.cascadeRun);
  expect(Object.fromEntries(Object.keys(shadowCascadeEnv).map((key) => [
    key, currentCascade.env[key],
  ]))).toEqual(shadowCascadeEnv);
  expect(currentCascade).toEqual(sourceCascade);

  const finalize = findUniqueStep(currentSteps, shadowFinalizeName);
  const upload = findUniqueStep(currentSteps, shadowUploadName);
  const rollup = findUniqueStep(currentSteps, 'Roll up translation observability history');
  expect(finalize.index + 1).toBe(upload.index);
  expect(upload.index + 1).toBe(rollup.index);
  expect(Object.keys(finalize.step).sort()).toEqual([
    'continue-on-error', 'env', 'id', 'if', 'name', 'run',
  ]);
  expect(Object.keys(finalize.step.env).sort()).toEqual([
    'SHADOW_DEFAULT_COMPANY_KEY', 'SHADOW_DEFAULT_DRY_RUN', 'SHADOW_DEFAULT_MAX_JOBS',
    'SHADOW_DEFAULT_MOPUP_MAX_JOBS', 'SHADOW_DEFAULT_SKIP_HOUSEKEEPING',
    'SHADOW_DEFAULT_SKIP_TRANSLATE', 'SHADOW_EVENT_ACTION', 'SHADOW_EVENT_NAME',
    'SHADOW_EXPECTED_CONTRACT_DIGEST', 'SHADOW_EXPECTED_DECISION_DIGEST',
    'SHADOW_FINAL_TRANSLATION_COMMIT', 'SHADOW_OBSERVED_JOB_STATUS', 'SHADOW_RUN_ATTEMPT',
    'SHADOW_RUN_ID', 'SHADOW_SOURCE_COMMIT', 'SHADOW_SOURCE_REPOSITORY',
    'SHADOW_SOURCE_WORKFLOW', 'SHADOW_WORKFLOW_BLOB_SHA',
  ]);
  expect(Object.keys(upload.step).sort()).toEqual([
    'continue-on-error', 'if', 'name', 'uses', 'with',
  ]);
  expect(Object.keys(upload.step.with).sort()).toEqual([
    'if-no-files-found', 'name', 'path', 'retention-days',
  ]);
  expect(finalize.step).toEqual(expectedPortableRecoveryStep(
    findUniqueStep(sourceSteps, shadowFinalizeName).step,
  ));
  expect(upload.step).toEqual(expectedPortableRecoveryStep(
    findUniqueStep(sourceSteps, shadowUploadName).step,
  ));
  expect(sha256(JSON.stringify(finalize.step))).toBe(expectedShadowHashes.finalize);
  expect(sha256(JSON.stringify(upload.step))).toBe(expectedShadowHashes.upload);
  expect(upload.step.uses).toBe(`actions/upload-artifact@${uploadArtifactV7Sha}`);
  expect(findUniqueStep(currentSteps, 'Upload translation observability report').step)
    .toEqual(expectedPortableRecoveryStep(
      findUniqueStep(sourceSteps, 'Upload translation observability report').step,
    ));
}

describe('crawler generation dispatch quota fallback wiring', () => {
  it('gives every generation dispatcher step the read fallback', () => {
    const workflow = YAML.parse(fs.readFileSync(orchestratorPath, 'utf8'));
    const steps = workflow.jobs.dispatch.steps as Array<{ run?: string; env?: Record<string, string> }>;
    const dispatcherSteps = steps.filter((step) => step.run?.includes('scripts/crawler-generation-dispatch.mjs'));
    expect(dispatcherSteps).toHaveLength(4);
    for (const step of dispatcherSteps) {
      expect(step.env?.CRAWLER_GENERATION_READ_FALLBACK_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
    }
  });
});

describe('crawler generation PR B workflow wiring', () => {
  it('keeps the current portable translation baseline and every generation group token/ref/hash-bound', () => {
    const portableTranslate = '.github/corpus-workflows/translate-pending.yml';
    const portableCurrent = YAML.parse(fs.readFileSync(portableTranslate, 'utf8'));
    expect(portableCurrent.concurrency).toBeUndefined();
    expect(portableCurrent.jobs.translate.concurrency).toEqual({
      group: 'jobs-data-pipeline',
      'cancel-in-progress': false,
      queue: 'max',
    });
    expect(portableCurrent.jobs.translate).toMatchObject({
      needs: 'translate_queue_guard',
      if: "needs.translate_queue_guard.outputs.run == 'true'",
    });
    expect(portableCurrent.jobs.translate_queue_guard.concurrency).toBeUndefined();
    const queueGuard = portableCurrent.jobs.translate_queue_guard.steps
      .find((step: any) => step.id === 'translate_queue_guard');
    expect(queueGuard?.run).toContain('/actions/workflows/translate-pending.yml/runs?per_page=');
    expect(queueGuard?.run).toContain('.status == "queued"');
    expect(queueGuard?.run).toContain('.status == "pending"');
    expect(queueGuard?.run).toContain('.status == "waiting"');
    expect(queueGuard?.run).toContain('.status == "requested"');
    expect(queueGuard?.run).toContain('for run_status in queued pending waiting requested in_progress');
    expect(queueGuard?.run).toContain('per_page=${status_page_size}&page=${status_page}&status=${run_status}');
    expect(queueGuard?.run).toContain('if [ "$status_returned_count" -lt "$status_page_size" ]; then break; fi');
    expect(queueGuard?.run).not.toMatch(/"\$status_total_count" -gt/);
    expect(queueGuard?.run).toContain('remaining_seconds');
    expect(queueGuard?.run).toContain('call_timeout_seconds');
    expect(queueGuard?.run).toContain('timeout --kill-after=0s');
    expect(queueGuard?.run).toContain('guard_total_timeout_seconds=120');
    expect(queueGuard?.run).not.toContain('--paginate');
    expect(queueGuard?.run).toContain('GITHUB_RUN_ID');
    expect(queueGuard?.run).toContain('current_run_path');
    expect(queueGuard?.run).toContain('created_at');
    expect(queueGuard?.run).toContain('oldest_run_id');
    expect(queueGuard?.run).toContain('sort -k1,1 -k2,2n');
    expect(queueGuard?.run).toContain('TRANSLATION_MANUAL_OVERRIDE');
    expect(queueGuard?.run).toContain('run=false');
    expect(queueGuard?.run).not.toContain('fail_open');
    expect(queueGuard?.run).toContain('workflow_dispatch');
    expect(queueGuard?.env?.TRANSLATION_MANUAL_OVERRIDE).toBe('${{ env.TRANSLATION_MANUAL_OVERRIDE }}');
    expect(portableCurrent.env?.TRANSLATION_MANUAL_OVERRIDE).toContain('inputs.skip_translate');
    const sourceTranslate = YAML.parse(fs.readFileSync(
      '.github/workflows/translate-pending-logic.yml',
      'utf8',
    ));
    expectCurrentShadowContract(portableCurrent, sourceTranslate);
    // La sonda che tiene onesto il contratto qui sopra. Prima mutava
    // `timeout-minutes`, che veniva intercettato SOLO dall'uguaglianza con
    // `origin/main`: tolta quella, la stessa mutazione non proverebbe piu'
    // niente. Ora la sonda infila uno step estraneo dentro la terna shadow —
    // esattamente la rottura di #7355, un passo estraneo fra finalize
    // e upload — e pretende il rosso. Se qualcuno indebolisce o cancella
    // l'adiacenza invece di ripararla, e' questa riga a cadere.
    const adjacencyProbe = cloneDocument(portableCurrent);
    const probeSteps = adjacencyProbe.jobs.translate.steps;
    probeSteps.splice(findUniqueStep(probeSteps, shadowFinalizeName).index + 1, 0, {
      name: 'Intruder step wedged into the shadow triple',
      run: 'true',
    });
    expect(() => expectCurrentShadowContract(adjacencyProbe, sourceTranslate))
      .toThrowError();
    const currentTriggerDeploy = portableCurrent.jobs.translate.steps
      .find((step: any) => step.name === 'Record durable translation completeness handoff');
    const sourceTriggerDeploy = sourceTranslate.jobs.translate.steps
      .find((step: any) => step.name === 'Record durable translation completeness handoff');
    expect(currentTriggerDeploy).toBeDefined();
    expect(sourceTriggerDeploy).toBeDefined();
    expect(currentTriggerDeploy).toEqual(expectedPortableRecoveryStep(sourceTriggerDeploy));
    const contract = JSON.parse(fs.readFileSync('.github/corpus-workflows/contract.json', 'utf8'));
    for (const group of GROUP_IDS) {
      const workflowPath = `.github/corpus-workflows/crawler-group-${group}.yml`;
      const workflowSource = fs.readFileSync(workflowPath, 'utf8');
      const crawler = YAML.parse(workflowSource);
      // Il baseline no-unreviewed-drift (#7135) NON e' piu' `origin/main`, per
      // la stessa ragione della terna shadow qui sopra: pretendere l'uguaglianza
      // con `main` rende rossa ogni PR che rigenera un gruppo, quindi era
      // soddisfacibile solo dal commit diretto su `main`. Il suo stesso commento
      // lo ammetteva, dovendo sottrarre a mano il delta rivisto di #7471 «finche'
      // non e' mergiato». Misurato: #7570 ha cambiato due `-logic.yml` senza
      // rigenerare, e la riparazione era immergiabile proprio per questa riga.
      //
      // Il drift che quel confronto inseguiva resta chiuso, e piu' stretto: le
      // due uguaglianze sha256 qui sotto legano OGNI artefatto alla sua sorgente
      // attraverso `contract.json`, e tests/generate-crawler-group-workflows.test.ts
      // rigenera i 25 gruppi e li confronta byte a byte. Una modifica a mano
      // dell'artefatto resta rossa; una rigenerazione corretta ora passa.
      expect(crawler.concurrency).toEqual({
        group: `jobs-crawler-group-${group}`,
        'cancel-in-progress': false,
      });
      expect(crawler['run-name']).toBe(`crawler-generation-${PORTABLE_GENERATION_TOKEN_EXPR}-group-${group}`);
      expect(crawler.on.workflow_dispatch.inputs.generation_token)
        .toMatchObject({ required: false, default: '', type: 'string' });
      const job = Object.values(crawler.jobs)[0] as any;
      expect(job.env.CRAWLER_GENERATION_TOKEN).toBe(PORTABLE_GENERATION_TOKEN_EXPR);
      const siteCheckouts = job.steps.filter((step: any) => step.with?.repository === 'valerielinc-ops/frontaliere-si-o-no');
      expect(siteCheckouts).toHaveLength(2);
      expect(siteCheckouts.every((step: any) => step.with.ref === "${{ inputs.site_code_commit || 'main' }}"))
        .toBe(true);
      const artifact = contract.artifacts.find((entry: any) => entry.file === `crawler-group-${group}.yml`);
      expect(artifact?.artifactSha256).toBe(sha256(workflowSource));
      expect(artifact?.sourceSha256).toBe(sha256(fs.readFileSync(
        `.github/workflows/${artifact.sourceLogic}`,
        'utf8',
      )));
    }
    for (const artifact of contract.artifacts) {
      expect(
        sha256(fs.readFileSync(`.github/corpus-workflows/${artifact.file}`, 'utf8')),
        `${artifact.file}: artifact hash drift`,
      ).toBe(artifact.artifactSha256);
      expect(
        sha256(fs.readFileSync(`.github/workflows/${artifact.sourceLogic}`, 'utf8')),
        `${artifact.file}: source hash drift`,
      ).toBe(artifact.sourceSha256);
    }
    expect(contract.crawlerGeneration).toMatchObject({ mode: 'shadow', dispatchesTranslation: false });
  });

  it('non riattiva l artefatto A/B invalidato nel percorso di traduzione', () => {
    const sourceTranslate = YAML.parse(fs.readFileSync(
      '.github/workflows/translate-pending-logic.yml',
      'utf8',
    ));
    const portableTranslate = YAML.parse(fs.readFileSync(
      '.github/corpus-workflows/translate-pending.yml',
      'utf8',
    ));
    for (const document of [sourceTranslate, portableTranslate]) {
      const steps = document.jobs.translate.steps;
      const cascade = findUniqueStep(steps, 'Phase 2b: Translate pending jobs (cascade top-up)');
      const mopUp = findUniqueStep(steps, 'Phase 2c mop-up: local MT (Argos Translate, in-process)');
      expect(steps.some((step: any) => step.name === 'Upload thinking A/B rows')).toBe(false);
      expect(mopUp.index).toBeGreaterThan(cascade.index);
      // Decisione del proprietario H7 (2026-10-05, DECISIONS.md), che supera
      // quella del 2026-09-25 («Codex solo dopo Argos»): Codex Luna Max entra
      // nella cascata 2b come riserva quando le chiavi falliscono, con un tetto
      // per run. Il broker parte quindi prima della 2b; il resolver comune
      // propaga il tetto effettivo e la 2b non porta un override per-step.
      const setupIndex = steps.findIndex((step: any) => step.id === 'setup_claude_haiku_fallback');
      expect(setupIndex).toBeGreaterThan(-1);
      expect(setupIndex).toBeLessThan(cascade.index);
      const resolver = findUniqueStep(steps, CODEX_BUDGET_RESOLVER);
      expect(resolver.index).toBeLessThan(cascade.index);
      expect(resolver.step.env?.FREE_TRANSLATE_CODEX_MAX_CALLS_REPO).toBe(CODEX_MAX_CALLS_REPO_EXPR);
      expect(resolver.step.run).toContain('preserving effective setting');
      expect(resolver.step.run).toContain('FREE_TRANSLATE_CODEX_MAX_CALLS=350');
      const cascadeEnv = steps[cascade.index].env ?? {};
      expect(cascadeEnv.CODEX_AUTH_BROKER_SOCKET).toBeDefined();
      expect(cascadeEnv.FREE_TRANSLATE_CODEX_MAX_CALLS).toBeUndefined();
      for (const phaseName of CODEX_PHASES) {
        const phase = findUniqueStep(steps, phaseName).step;
        // Descrizioni (2b, 2e): 25 righe per richiesta; titoli (2a.2, 2d): 10.
        expect(phase.env?.FREE_TRANSLATE_CODEX_BATCH_MAX_TEXTS, phaseName).toBe(/Phase 2[be]:/.test(phaseName) ? '25' : '10');
        expect(phase.env?.FREE_TRANSLATE_CODEX_BATCH_MAX_CHARS, phaseName).toBe('3000');
        expect(phase.env?.FREE_TRANSLATE_CODEX_TIER, phaseName).toBeUndefined();
      }
      const maxCalls = 30;
      expect(Number.isInteger(maxCalls) && maxCalls > 0).toBe(true);
      expect(cascadeEnv.TRANSLATION_THINKING_AB).toBeUndefined();
      // The experiment is intentionally declared as an opt-in input by the
      // companyServed observation PR; only an unconditional enablement would
      // reactivate it on scheduled translation runs.
      expect(JSON.stringify(document)).not.toMatch(/TRANSLATION_THINKING_AB:\s*["']1["']/);
    }
  });

  it('wires checkpointed generation dispatch and an always-run sentinel without return_run_details', () => {
    const source = fs.readFileSync(orchestratorPath, 'utf8');
    const parsed = YAML.parse(source);
    const steps = parsed.jobs.dispatch.steps;
    const preflight = steps.find((step: any) => step.name === 'Preflight crawler generation shadow transport');
    const dispatch = steps.find((step: any) => step.name === 'Dispatch crawler generation wave');
    const sentinel = steps.find((step: any) => step.name === 'Dispatch crawler generation sentinel');
    const waveOutcome = steps.find((step: any) => step.name === 'Assert crawler generation wave outcome');
    const cleanup = steps.find((step: any) => step.name === 'Cleanup accepted crawler generation ref');
    const failureReporter = steps.find((step: any) => step.name === 'Report failure to GitHub Issues');
    expect(preflight).not.toHaveProperty('continue-on-error');
    expect(dispatch.id).toBe('generation_wave');
    expect(dispatch.if).toBe("steps.generation_preflight.outputs.ready == 'true'");
    expect(dispatch.if).not.toMatch(/reasons|warnings|length/);
    expect(dispatch.run).toContain('scripts/crawler-generation-dispatch.mjs dispatch-groups');
    const runGenerationToken = '${{ github.run_id }}-${{ github.run_attempt }}';
    for (const step of [dispatch, sentinel, cleanup]) {
      expect(step.env.GENERATION_TOKEN).toBe(runGenerationToken);
      expect(step.run).toContain('--generation-token "$GENERATION_TOKEN"');
    }
    expect(source).not.toMatch(/GENERATION_TOKEN:\s+\$\{\{\s*inputs\./);
    expect(dispatch.run).toContain('--corpus-code-commit "$CORPUS_CODE_COMMIT"');
    expect(dispatch.env.CORPUS_CODE_COMMIT).toContain('steps.generation_preflight.outputs.corpus_commit');
    expect(dispatch.env.CORPUS_CODE_COMMIT).not.toContain('unavailable');
    expect(dispatch.env.SITE_CODE_COMMIT).toContain('steps.generation_preflight.outputs.site_code_commit');
    expect(dispatch.env.SITE_CODE_COMMIT).toContain('github.sha');
    expect(dispatch.env.SHADOW_READY).toBe('${{ steps.generation_preflight.outputs.ready }}');
    expect(sentinel.if).toBe('always()');
    expect(sentinel.id).toBe('generation_sentinel');
    expect(sentinel.run).toContain('scripts/crawler-generation-dispatch.mjs dispatch-sentinel');
    expect(sentinel.run).toContain('--contract ".github/corpus-workflows/contract.json"');
    expect(sentinel.run).toContain('[ "$SHADOW_READY" != "true" ]');
    expect(sentinel.env.SHADOW_READY).toContain('steps.generation_wave.outputs.shadow_ready');
    expect(waveOutcome).toMatchObject({
      if: 'always()',
      env: {
        GENERATION_PREFLIGHT_READY: "${{ steps.generation_preflight.outputs.ready || 'false' }}",
        GENERATION_PREFLIGHT_MODE: "${{ steps.generation_preflight.outputs.dispatch_mode || 'unknown' }}",
        GENERATION_PREFLIGHT_REASONS: "${{ steps.generation_preflight.outputs.reasons || 'unknown' }}",
        GENERATION_WAVE_OUTCOME: "${{ steps.generation_wave.outcome || 'skipped' }}",
        GENERATION_WAVE_STARTED: "${{ steps.generation_wave.outputs.shadow_ready || 'false' }}",
      },
    });
    expect(waveOutcome.run).toContain('crawler generation wave not launched');
    expect(waveOutcome.run).toContain('$GENERATION_PREFLIGHT_REASONS');
    expect(waveOutcome.run).toContain('dry-run=true');
    // #6876: the declared pause is green, any other preflight that is not ready stays red.
    const assertOutcome = (env: Record<string, string>) => spawnSync('bash', ['-c', waveOutcome.run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '', DRY_RUN: 'false', GENERATION_PREFLIGHT_READY: 'false', GENERATION_PREFLIGHT_REASONS: 'prova',
        GENERATION_WAVE_OUTCOME: 'skipped', GENERATION_WAVE_STARTED: 'false', ...env,
      },
    }).status;
    expect(assertOutcome({ GENERATION_PREFLIGHT_MODE: 'paused' })).toBe(0);
    expect(assertOutcome({ GENERATION_PREFLIGHT_MODE: 'blocked' })).toBe(1);
    expect(assertOutcome({ GENERATION_PREFLIGHT_MODE: 'unknown' })).toBe(1);
    expect(assertOutcome({ GENERATION_PREFLIGHT_MODE: 'shadow', GENERATION_PREFLIGHT_READY: 'true' })).toBe(1);
    const checkpointUpload = steps.find((step: any) => step.name === 'Upload crawler generation dispatch checkpoint');
    expect(checkpointUpload).toMatchObject({
      if: 'always()',
      'continue-on-error': true,
      uses: 'actions/upload-artifact@v7',
      with: {
        path: '${{ runner.temp }}/crawler-generation-dispatch/',
        'if-no-files-found': 'warn',
        'retention-days': 14,
      },
    });
    expect(checkpointUpload.with.name).toContain('${{ github.run_id }}-${{ github.run_attempt }}');
    expect(cleanup.if).toContain("steps.generation_wave.outputs.shadow_ready == 'true'");
    expect(cleanup.if).toContain("steps.generation_sentinel.outcome == 'success'");
    expect(cleanup.if).toContain("steps.generation_sentinel.outputs.accepted == 'true'");
    expect(cleanup.run).toContain('scripts/crawler-generation-dispatch.mjs cleanup-ref');
    expect(cleanup.env).not.toHaveProperty('GITHUB_PAT_NANAKO');
    expect(JSON.stringify(cleanup)).not.toContain('secrets.GITHUB_PAT_NANAKO');
    expect(failureReporter.if).toBe('failure()');
    expect(failureReporter.run).toContain('scripts/lib/github-issue-creator.mjs');
    expect(failureReporter.run).toContain('--title "Workflow Failure: ${{ github.workflow }}"');
    expect(source).not.toContain('return_run_details');
    // Issue di CONDIZIONE sul fallback arretrato: aperta e chiusa dallo stesso
    // step, solo quando il preflight è pronto (un blocco non prova niente).
    const staleCode = steps.find((step: any) => step.name === 'Report crawler wave pinned to stale site code');
    expect(staleCode.if).toBe("always() && steps.generation_preflight.outputs.ready == 'true'");
    expect(staleCode['continue-on-error']).toBe(true);
    expect(staleCode.env.ISSUE_TITLE).toBe(
      'Ondata crawler su codice arretrato: fallback di contratto oltre il genitore atteso',
    );
    expect(staleCode.env.FALLBACK_STALE).toBe('${{ steps.generation_preflight.outputs.site_code_fallback_stale }}');
    expect(staleCode.env.FALLBACK_REASON).toBe('${{ steps.generation_preflight.outputs.site_code_fallback_reason }}');
    expect(staleCode.env.SUPERSEDED_BY).toBe('${{ steps.generation_preflight.outputs.site_code_fallback_superseded_by }}');
    expect(staleCode.env.COMMITS_BEHIND_MAIN).toBe('${{ steps.generation_preflight.outputs.site_code_commits_behind_main }}');
    expect(staleCode.run).toContain('if [ "$FALLBACK_STALE" != "true" ]; then');
    expect(staleCode.run).toContain('scripts/lib/github-issue-creator.mjs --resolve');
    expect(staleCode.run.match(/--title "\$ISSUE_TITLE"/g)).toHaveLength(2);
    // Si apre solo se l'ondata è partita: niente issue da un dry-run o da uno
    // step dell'ondata fallito. La guardia sta DOPO il ramo `--resolve`.
    expect(staleCode.env.DRY_RUN).toBe("${{ inputs.dry_run || 'false' }}");
    expect(staleCode.env.GENERATION_WAVE_OUTCOME).toBe("${{ steps.generation_wave.outcome || 'skipped' }}");
    const launchGuard = 'if [ "$DRY_RUN" = "true" ] || [ "$GENERATION_WAVE_OUTCOME" != "success" ]; then';
    expect(staleCode.run).toContain(launchGuard);
    expect(staleCode.run.indexOf(launchGuard)).toBeGreaterThan(staleCode.run.indexOf('--resolve'));
    expect(staleCode.run.indexOf(launchGuard)).toBeLessThan(staleCode.run.lastIndexOf('--title "$ISSUE_TITLE"'));
    // Issue di condizione senza fix di codice: `keep-open` la tiene fuori dal
    // routing del triage, che altrimenti la manda dritta al fixer.
    expect(staleCode.run).toContain('--label keep-open');
    expect(classifyIssue(staleCode.env.ISSUE_TITLE, ['priority:high', 'Bug', 'keep-open']).route).toBe('none');
    expect(preflight.env.GENERATION_PREFLIGHT_OUTPUT).toBe('${{ runner.temp }}/crawler-generation-dispatch/preflight.json');
    const translationDispatch = steps.find((step: any) => step.name === 'Dispatch translate-pending (Valerie)');
    expect(translationDispatch.env.GENERATION_PREFLIGHT_READY).toContain('steps.generation_preflight.outputs.ready');
    expect(translationDispatch.env.GENERATION_PREFLIGHT_REASONS).toContain('steps.generation_preflight.outputs.reasons');
    expect(translationDispatch.run).toContain('does not make the blocked crawler wave green');
    expect(translationDispatch.if).toBe("always() && !cancelled() && inputs.dry_run != 'true'");
    expect(translationDispatch['continue-on-error']).toBe(true);
    expect(translationDispatch.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(translationDispatch.run).toContain('repos/${GITHUB_REPOSITORY}/actions/workflows/translate-pending-site.yml/dispatches');
    const siteTranslation = YAML.parse(fs.readFileSync('.github/workflows/translate-pending-site.yml', 'utf8'));
    expect(siteTranslation.on.schedule.map((entry: { cron: string }) => entry.cron)).toEqual(['0 7 * * *', '0 13 * * *', '0 1 * * *']);
    const portableTranslation = YAML.parse(fs.readFileSync('.github/corpus-workflows/translate-pending.yml', 'utf8'));
    expect(Object.keys(portableTranslation.on)).toEqual(['workflow_dispatch']);
    expect(siteTranslation.jobs.translate.concurrency).toEqual({ group: 'translate-pending-site', 'cancel-in-progress': false });
    expect(siteTranslation.jobs.translate_queue_guard.steps[0].run).toContain('/workflows/translate-pending-site.yml/runs');
    expect(siteTranslation.jobs.translate_timeout_recovery).toBeDefined();
    const recoveryGuard = siteTranslation.jobs.translate.steps.find((step: { id?: string }) => step.id === 'recovery_guard');
    expect(recoveryGuard.if).toContain('github.run_attempt > 1');
    expect(recoveryGuard.run).toContain('Start a new translate-pending-site.yml run on main');
    expect(recoveryGuard.run).toContain('exit 1');
    const observerSource = fs.readFileSync(observerPath, 'utf8');
    const sentinelValidation = YAML.parse(observerSource)
      .jobs.sentinel.steps.find((step: any) => step.name === 'Validate manual sentinel binding before checkout');
    expect(sentinelValidation.env.CORPUS_CODE_COMMIT).toBe('${{ github.sha }}');
    expect(sentinelValidation.run).toContain('envelope.corpusCodeCommit !== process.env.CORPUS_CODE_COMMIT');
    expect(observerSource).toContain('crawler-cross-repo-contract.json');
    expect(observerSource).toContain('expectedGroupKeys');
    expect(observerSource).toContain('$groupCount');
    expect(observerSource).not.toContain('keys == ["01","02"');
    expect(observerSource).not.toContain('unique | length == 24');
  });

  it('materializes the complete dispatcher import closure in the orchestrator sparse checkout', () => {
    const workflow = YAML.parse(fs.readFileSync(orchestratorPath, 'utf8'));
    const checkout = workflow.jobs.dispatch.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    const sparsePaths = checkout.with['sparse-checkout']
      .split('\n')
      .map((value: string) => value.trim().replace(/^\//, ''))
      .filter(Boolean);
    const isMaterialized = (runtimePath: string) => sparsePaths.some(
      (sparsePath: string) => runtimePath === sparsePath || runtimePath.startsWith(`${sparsePath}/`),
    );
    const closure = collectRelativeImportClosure(root, 'scripts/crawler-generation-dispatch.mjs');
    expect(closure).toContain('functions/src/githubApiHeaders.js');
    expect(closure).toContain('functions/src/crawlerGenerationRelayGrant.js');
    expect(closure).toContain('functions/src/crawlerGenerationRelayGrantPublisher.mjs');
    expect(closure.filter((runtimePath) => !isMaterialized(runtimePath))).toEqual([]);
    expect(sparsePaths).toContain('functions/package.json');
    expect(sparsePaths).toContain('functions/package-lock.json');
    const functionsPackage = JSON.parse(fs.readFileSync(path.join(root, 'functions/package.json'), 'utf8'));
    const steps = workflow.jobs.dispatch.steps;
    const setupNode = steps.find((step: any) => step.name === 'Setup Node for Firebase Admin dispatch dependency');
    const installRuntime = steps.find((step: any) => step.name === 'Install crawler dispatcher runtime dependencies');
    const preflight = steps.find((step: any) => step.name === 'Preflight crawler generation shadow transport');
    expect(setupNode.with['node-version']).toBe(Number(functionsPackage.engines.node));
    expect(functionsPackage.dependencies['firebase-admin']).toBeTruthy();
    expect(installRuntime).toMatchObject({ run: 'npm ci --omit=dev', 'working-directory': 'functions' });
    expect(steps.indexOf(installRuntime)).toBeLessThan(steps.indexOf(preflight));
  });

  it('rifiuta un contratto runtime che dichiara file assenti dal sorgente del sito', () => {
    const contract = JSON.parse(fs.readFileSync('.github/corpus-workflows/contract.json', 'utf8'));
    expect(contract.siteRuntimePaths).toContain('scripts/lib/global-data-pipeline-lease.mjs');
    const missing = contract.siteRuntimePaths.filter((runtimePath: string) =>
      !fs.existsSync(path.join(root, runtimePath)));
    expect(missing).toEqual([]);
  });

  it('uses event-specific run identity, skips legacy events server-side and coalesces heavy work by probe token', () => {
    const source = fs.readFileSync(observerPath, 'utf8');
    const workflow = YAML.parse(source);
    expect(workflow.on.workflow_run.workflows).toEqual(GROUP_IDS.map(
      (group) => `Crawler Group ${group} (sparse cross-repo execution)`,
    ));
    expect(workflow.on.workflow_run.branches).toEqual(['crawler-generation-shadow-*']);
    expect(workflow['run-name']).toContain('github.event.workflow_run.id');
    expect(workflow.jobs.probe.if).toContain("!startsWith(github.event.workflow_run.display_title, 'crawler-generation--group-')");
    expect(workflow.jobs.probe.if).toContain("startsWith(github.event.workflow_run.head_branch, 'crawler-generation-shadow-')");
    const probeScript = workflow.jobs.probe.steps[0].run;
    for (const binding of [
      '.id == $runId',
      '.repository.full_name == $repository',
      '.path == $workflowPath or .path == ($workflowPath + "@" + $workflowRef)',
      '.name == $workflowName or .name == $title',
      '.head_sha == $headSha',
      '.path == ".github/workflows/crawler-generation-observer-shadow.yml"',
      '.display_title == $title',
      '.name == "Crawler Generation Observer (shadow)" or .name == $title',
      '.event == "workflow_dispatch"',
      '.head_branch == $workflowRef',
      '.head_sha | type == "string"',
      '.run_attempt | type == "number"',
      '.status == "completed"',
    ]) expect(probeScript).toContain(binding);
    expect(probeScript).toContain('github_get_with_retry()');
    expect(probeScript).toContain('gh api --method GET');
    expect(probeScript.match(/gh api/g)).toHaveLength(1);
    expect(JSON.stringify(workflow.jobs.probe.steps)).not.toContain('actions/checkout');
    expect(workflow.jobs.observe_event.concurrency.group).toContain('needs.probe.outputs.generation_token');
    expect(workflow.jobs.observe_event.concurrency['cancel-in-progress']).toBe(true);
  });

  it('adds bounded read-only six-hour reconciliation without changing heavy concurrency', () => {
    const source = fs.readFileSync(observerPath, 'utf8');
    const workflow = YAML.parse(source);
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch', 'workflow_run']);
    expect(workflow.on.schedule).toEqual([{ cron: '23 2,8,14,20 * * *' }]);
    expect(workflow.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(workflow.jobs.reconcile_select.strategy).toBeUndefined();
    expect(workflow.jobs.reconcile_scheduled.strategy['max-parallel']).toBe(2);
    expect(workflow.jobs.reconcile_scheduled.concurrency.group)
      .toBe('crawler-generation-observer-${{ matrix.generation.generation_token }}');
    expect(workflow.jobs.observe_event.concurrency.group)
      .toBe('crawler-generation-observer-${{ needs.probe.outputs.generation_token }}');
    const scheduledSource = JSON.stringify(workflow.jobs.reconcile_select);
    expect(scheduledSource).toContain('crawler-generation-observer-selector.mjs');
    expect(scheduledSource).toContain('--contract');
    expect(scheduledSource).not.toMatch(/POST|git push|gh issue|secrets\./);
    expect(JSON.stringify(workflow.jobs.reconcile_scheduled)).toContain('--timed-out');
    for (const jobName of ['sentinel', 'observe_event', 'reconcile_scheduled']) {
      const upload = workflow.jobs[jobName].steps.find((step: any) => (
        step.uses === 'actions/upload-artifact@v7'
        && String(step.with.name).startsWith('crawler-generation-observer-')
      ));
      expect(upload.with.name).not.toContain('github.run_id');
      expect(upload.with.overwrite).toBe(true);
      expect(upload.with['retention-days']).toBe(14);
    }
  });

  it('keeps observe=false when the triggering run ID is not bound by the sentinel', () => {
    const workflow = YAML.parse(fs.readFileSync(observerPath, 'utf8'));
    // The test launches multiple shells after other tests may have used the
    // coordinator's `gh` shim. Pin the temporary probe double explicitly so
    // Bash's command hash cannot bypass it.
    const script = `hash -p "$PROBE_GH" gh\n${workflow.jobs.probe.steps[0].run}`;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-probe-'));
    try {
      const payload = path.join(root, 'payload');
      const bin = path.join(root, 'bin');
      fs.mkdirSync(payload);
      fs.mkdirSync(bin);
      const contractResponse = path.join(root, 'contract-response.json');
      const contractSource = fs.readFileSync(
        path.resolve(import.meta.dirname, '../.github/corpus-workflows/contract.json'),
        'utf8',
      );
      fs.writeFileSync(contractResponse, JSON.stringify({
        encoding: 'base64',
        content: Buffer.from(contractSource, 'utf8').toString('base64'),
      }));
      const sentinel = createCrawlerGenerationSentinel({
        generationToken: '9001-2',
        siteCodeCommit: 'a'.repeat(40),
        corpusCodeCommit: 'b'.repeat(40),
        groupRunIds: Object.fromEntries(GROUP_IDS.map((group, index) => [
          group, String(10_000 + index),
        ])),
      });
      fs.writeFileSync(
        path.join(payload, 'crawler-generation-sentinel.json'),
        JSON.stringify(sentinel),
      );
      const archive = path.join(root, 'sentinel.zip');
      execFileSync('zip', ['-q', archive, 'crawler-generation-sentinel.json'], { cwd: payload });
      const artifactJson = path.join(root, 'artifacts.json');
      fs.writeFileSync(artifactJson, JSON.stringify({
        total_count: 1,
        artifacts: [{
          id: 77,
          name: 'crawler-generation-sentinel-9001-2',
          expired: false,
          size_in_bytes: fs.statSync(archive).size,
          workflow_run: { id: 88 },
        }],
      }));
      const sentinelRunJson = path.join(root, 'sentinel-run.json');
      const validSentinelRun = {
        id: 88,
        repository: { full_name: 'consolatoliechtenstein-art/frontaliere-articles' },
        name: 'crawler-generation-sentinel-9001-2',
        path: '.github/workflows/crawler-generation-observer-shadow.yml',
        display_title: 'crawler-generation-sentinel-9001-2',
        event: 'workflow_dispatch',
        head_branch: 'crawler-generation-shadow-9001-2',
        head_sha: 'b'.repeat(40),
        run_attempt: 1,
        status: 'in_progress',
        conclusion: null,
      };
      fs.writeFileSync(sentinelRunJson, JSON.stringify(validSentinelRun));
      const triggerRunJson = path.join(root, 'trigger-run.json');
      const validTriggerRun = {
        id: 10_000,
        repository: { full_name: 'consolatoliechtenstein-art/frontaliere-articles' },
        name: 'crawler-generation-9001-2-group-01',
        display_title: 'crawler-generation-9001-2-group-01',
        path: '.github/workflows/crawler-group-01.yml',
        event: 'workflow_dispatch',
        head_branch: 'crawler-generation-shadow-9001-2',
        head_sha: 'b'.repeat(40),
        run_attempt: 1,
        status: 'completed',
        conclusion: 'success',
      };
      fs.writeFileSync(triggerRunJson, JSON.stringify(validTriggerRun));
      const gh = path.join(bin, 'gh');
      const callLog = path.join(root, 'gh-calls');
      fs.writeFileSync(gh, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$PROBE_CALL_LOG"
case "$*" in
  *"/contents/generator/data/crawler-cross-repo-contract.json?ref="*) cat "$PROBE_CONTRACT_RESPONSE" ;;
  *"/actions/artifacts?name="*) cat "$PROBE_ARTIFACT_JSON" ;;
  *"/actions/runs/88"*) cat "$PROBE_SENTINEL_RUN_JSON" ;;
  *"/actions/artifacts/77/zip"*) cat "$PROBE_ARCHIVE" ;;
  *"--jq .status"*)
    if [[ "$*" == *"/actions/runs/10022"* ]] \
        && [ -n "\${PROBE_TRANSIENT_STATUS_ONCE:-}" ] \
        && [ ! -f "$PROBE_TRANSIENT_MARKER" ]; then
      printf '%s' "$PROBE_TRANSIENT_STATUS_ONCE" > "$PROBE_TRANSIENT_MARKER"
      case "$PROBE_TRANSIENT_STATUS_ONCE" in
        429|500) exit 22 ;;
        transport) exit 1 ;;
        *) exit 91 ;;
      esac
    fi
    printf '%s\\n' completed
    ;;
  *"/actions/runs/"*) cat "$PROBE_TRIGGER_RUN_JSON" ;;
  *) exit 91 ;;
esac
`);
      fs.chmodSync(gh, 0o755);
      const output = path.join(root, 'github-output');
      execFileSync('bash', ['-c', script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_TOKEN: 'test',
          REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
          TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
          TRIGGER_RUN_ID: '99999',
          TRIGGER_HEAD_SHA: 'b'.repeat(40),
          PROBE_ROOT: path.join(root, 'probe'),
          GITHUB_OUTPUT: output,
          PROBE_ARTIFACT_JSON: artifactJson,
          PROBE_ARCHIVE: archive,
          PROBE_CONTRACT_RESPONSE: contractResponse,
          PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
          PROBE_TRIGGER_RUN_JSON: triggerRunJson,
          PROBE_CALL_LOG: callLog,
          PROBE_GH: gh,
        },
      });
      expect(fs.readFileSync(output, 'utf8')).toBe('observe=false\n');

      fs.writeFileSync(output, '');
      fs.writeFileSync(callLog, '');
      execFileSync('bash', ['-c', script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_TOKEN: 'test',
          REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
          TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
          TRIGGER_RUN_ID: '10000',
          TRIGGER_HEAD_SHA: 'b'.repeat(40),
          PROBE_ROOT: path.join(root, 'probe-positive'),
          GITHUB_OUTPUT: output,
          PROBE_ARTIFACT_JSON: artifactJson,
          PROBE_ARCHIVE: archive,
          PROBE_CONTRACT_RESPONSE: contractResponse,
          PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
          PROBE_TRIGGER_RUN_JSON: triggerRunJson,
          PROBE_CALL_LOG: callLog,
          PROBE_GH: gh,
        },
      });
      expect(fs.readFileSync(output, 'utf8')).toContain('observe=true\n');
      expect(fs.readFileSync(output, 'utf8')).toContain('generation_token=9001-2\n');
      const calls = fs.readFileSync(callLog, 'utf8');
      expect(calls.match(/\/actions\/runs\//g)).toHaveLength(GROUP_IDS.length + 2);
      expect(calls).not.toContain('/artifacts?name=crawler-group-');

      for (const transientKind of ['429', '500', 'transport']) {
        fs.writeFileSync(output, '');
        fs.writeFileSync(callLog, '');
        const transientMarker = path.join(root, `transient-last-status-${transientKind}`);
        execFileSync('bash', ['-c', script], {
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GH_TOKEN: 'test',
            REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
            TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
            TRIGGER_RUN_ID: '10000',
            TRIGGER_HEAD_SHA: 'b'.repeat(40),
            PROBE_ROOT: path.join(root, `probe-transient-last-status-${transientKind}`),
            GITHUB_OUTPUT: output,
            PROBE_ARTIFACT_JSON: artifactJson,
            PROBE_ARCHIVE: archive,
            PROBE_CONTRACT_RESPONSE: contractResponse,
            PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
            PROBE_TRIGGER_RUN_JSON: triggerRunJson,
            PROBE_CALL_LOG: callLog,
            PROBE_GH: gh,
            PROBE_TRANSIENT_STATUS_ONCE: transientKind,
            PROBE_TRANSIENT_MARKER: transientMarker,
          },
        });
        expect(fs.readFileSync(output, 'utf8')).toContain('observe=true\n');
        expect(fs.readFileSync(transientMarker, 'utf8')).toBe(transientKind);
        expect(fs.readFileSync(callLog, 'utf8').match(/\/actions\/runs\//g)).toHaveLength(GROUP_IDS.length + 3);
      }

      fs.writeFileSync(output, '');
      fs.writeFileSync(callLog, '');
      execFileSync('bash', ['-c', script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_TOKEN: 'test',
          REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
          TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
          TRIGGER_RUN_ID: '10000',
          TRIGGER_HEAD_SHA: 'c'.repeat(40),
          PROBE_ROOT: path.join(root, 'probe-corpus-drift'),
          GITHUB_OUTPUT: output,
          PROBE_ARTIFACT_JSON: artifactJson,
          PROBE_ARCHIVE: archive,
          PROBE_CONTRACT_RESPONSE: contractResponse,
          PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
          PROBE_TRIGGER_RUN_JSON: triggerRunJson,
          PROBE_CALL_LOG: callLog,
          PROBE_GH: gh,
        },
      });
      expect(fs.readFileSync(output, 'utf8')).toBe('observe=false\n');
      expect(fs.readFileSync(callLog, 'utf8')).not.toContain('/actions/artifacts/77/zip');

      for (const [label, triggerOverride] of [
        ['path', { path: '.github/workflows/untrusted-producer.yml' }],
        ['name', { name: 'Crawler Group 02 (sparse cross-repo execution)' }],
      ] as const) {
        fs.writeFileSync(triggerRunJson, JSON.stringify({ ...validTriggerRun, ...triggerOverride }));
        fs.writeFileSync(output, '');
        fs.writeFileSync(callLog, '');
        execFileSync('bash', ['-c', script], {
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GH_TOKEN: 'test',
            REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
            TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
            TRIGGER_RUN_ID: '10000',
            TRIGGER_HEAD_SHA: 'b'.repeat(40),
            PROBE_ROOT: path.join(root, `probe-spoofed-trigger-${label}`),
            GITHUB_OUTPUT: output,
            PROBE_ARTIFACT_JSON: artifactJson,
            PROBE_ARCHIVE: archive,
            PROBE_CONTRACT_RESPONSE: contractResponse,
            PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
            PROBE_TRIGGER_RUN_JSON: triggerRunJson,
            PROBE_CALL_LOG: callLog,
            PROBE_GH: gh,
          },
        });
        expect(fs.readFileSync(output, 'utf8')).toBe('observe=false\n');
        expect(fs.readFileSync(callLog, 'utf8')).not.toContain('/actions/artifacts?name=');
      }
      fs.writeFileSync(triggerRunJson, JSON.stringify(validTriggerRun));

      fs.writeFileSync(sentinelRunJson, JSON.stringify({
        ...validSentinelRun,
        path: '.github/workflows/untrusted-producer.yml',
      }));
      fs.writeFileSync(output, '');
      fs.writeFileSync(callLog, '');
      execFileSync('bash', ['-c', script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_TOKEN: 'test',
          REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
          TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
          TRIGGER_RUN_ID: '10000',
          TRIGGER_HEAD_SHA: 'b'.repeat(40),
          PROBE_ROOT: path.join(root, 'probe-spoofed-owner'),
          GITHUB_OUTPUT: output,
          PROBE_ARTIFACT_JSON: artifactJson,
          PROBE_ARCHIVE: archive,
          PROBE_CONTRACT_RESPONSE: contractResponse,
          PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
          PROBE_TRIGGER_RUN_JSON: triggerRunJson,
          PROBE_CALL_LOG: callLog,
          PROBE_GH: gh,
        },
      });
      expect(fs.readFileSync(output, 'utf8')).toBe('observe=false\n');
      expect(fs.readFileSync(callLog, 'utf8')).toContain('/actions/runs/88');
      expect(fs.readFileSync(callLog, 'utf8')).not.toContain('/actions/artifacts/77/zip');
      fs.writeFileSync(sentinelRunJson, JSON.stringify(validSentinelRun));

      const oversizedArchive = path.join(root, 'sentinel-oversized.zip');
      fs.writeFileSync(
        path.join(payload, 'crawler-generation-sentinel.json'),
        'x'.repeat(128 * 1024),
      );
      execFileSync('zip', ['-q', oversizedArchive, 'crawler-generation-sentinel.json'], { cwd: payload });
      fs.writeFileSync(artifactJson, JSON.stringify({
        total_count: 1,
        artifacts: [{
          id: 77,
          name: 'crawler-generation-sentinel-9001-2',
          expired: false,
          size_in_bytes: fs.statSync(oversizedArchive).size,
          workflow_run: { id: 88 },
        }],
      }));
      fs.writeFileSync(output, '');
      fs.writeFileSync(callLog, '');
      const oversizedProbeRoot = path.join(root, 'probe-oversized');
      execFileSync('bash', ['-c', script], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_TOKEN: 'test',
          REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
          TRIGGER_TITLE: 'crawler-generation-9001-2-group-01',
          TRIGGER_RUN_ID: '10000',
          TRIGGER_HEAD_SHA: 'b'.repeat(40),
          PROBE_ROOT: oversizedProbeRoot,
          GITHUB_OUTPUT: output,
          PROBE_ARTIFACT_JSON: artifactJson,
          PROBE_ARCHIVE: oversizedArchive,
          PROBE_CONTRACT_RESPONSE: contractResponse,
          PROBE_SENTINEL_RUN_JSON: sentinelRunJson,
          PROBE_TRIGGER_RUN_JSON: triggerRunJson,
          PROBE_CALL_LOG: callLog,
          PROBE_GH: gh,
        },
      });
      expect(fs.readFileSync(output, 'utf8')).toBe('observe=false\n');
      expect(fs.existsSync(path.join(
        oversizedProbeRoot,
        'crawler-generation-sentinel-77.json',
      ))).toBe(false);
      expect(fs.readFileSync(callLog, 'utf8').match(/\/actions\/runs\//g)).toHaveLength(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
