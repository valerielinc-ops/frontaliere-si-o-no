import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const workflow = fs.readFileSync(path.resolve('.github/workflows/translate-pending-logic.yml'), 'utf8');
const portableWorkflow = fs.readFileSync(path.resolve('.github/corpus-workflows/translate-pending.yml'), 'utf8');
const portableContract = JSON.parse(fs.readFileSync(path.resolve('.github/corpus-workflows/contract.json'), 'utf8'));
const titleFixScript = fs.readFileSync(path.resolve('scripts/fix-untranslated-titles.mjs'), 'utf8');
const descriptionFixScript = fs.readFileSync(path.resolve('scripts/fix-untranslated-descriptions.mjs'), 'utf8');
const cascadeScript = fs.readFileSync(path.resolve('scripts/relocalize-pending-jobs.mjs'), 'utf8');
const mopupScript = fs.readFileSync(path.resolve('scripts/local-mt-mopup.mjs'), 'utf8');
const commitHelper = fs.readFileSync(path.resolve('scripts/lib/git-commit-data.sh'), 'utf8');
const UPLOAD_ARTIFACT_V7_SHA = '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a';
const RUN_WIDE_TRANSLATION_DEADLINE_MS = 12_600_000;
const PHASE_2C_DEADLINE_MS = 10_200_000;
const RECOVERY_READY = "(github.run_attempt == 1 || steps.recovery_guard.outcome == 'success')";
const AUTOMATIC_TRANSLATION_RUN = "(github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && env.TRANSLATION_MANUAL_OVERRIDE != 'true'))";
const TITLE_REPAIR_LANE = "((github.event_name == 'schedule' && github.event.schedule == '0 7 * * *') || (github.event_name == 'workflow_dispatch' && env.TRANSLATION_MANUAL_OVERRIDE != 'true' && inputs.repair_lane == 'titles'))";
const DESCRIPTION_REPAIR_LANE = "((github.event_name == 'schedule' && github.event.schedule != '0 7 * * *') || (github.event_name == 'workflow_dispatch' && env.TRANSLATION_MANUAL_OVERRIDE != 'true' && inputs.repair_lane == 'descriptions'))";

type YamlMapping = Record<string, unknown>;

function isYamlMapping(value: unknown): value is YamlMapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTranslationSteps(document: string): YamlMapping[] {
  const parsed: unknown = YAML.parse(document);
  if (!isYamlMapping(parsed) || !isYamlMapping(parsed.jobs) ||
      !isYamlMapping(parsed.jobs.translate) || !Array.isArray(parsed.jobs.translate.steps)) {
    throw new Error('translate workflow must define jobs.translate.steps');
  }
  return parsed.jobs.translate.steps.map((step, index) => {
    if (!isYamlMapping(step)) throw new Error(`translate workflow step ${index} must be a mapping`);
    return step;
  });
}

function sha256(document: string) {
  return createHash('sha256').update(document).digest('hex');
}

function expectedIf(label: string, sourceIf: string) {
  return label === 'portable artifact' ? `${sourceIf} && ${RECOVERY_READY}` : sourceIf;
}

describe('translation observability workflow', () => {
  it('does not acquire the crawler Firestore lease for the translation caller', () => {
    const parsed: any = YAML.parse(workflow);
    expect(parsed.env?.DATA_PIPELINE_LEASE).toBeUndefined();
    expect(workflow).toContain("(inputs.max_jobs || '900') != '900'");
    expect(workflow).toContain("(inputs.mopup_max_jobs || '6000') != '6000'");
    expect(parsed.on?.workflow_call?.inputs?.repair_lane).toMatchObject({
      default: 'descriptions',
      type: 'string',
    });
  });

  it('advances true-final state only on successful non-dry source and portable runs', () => {
    for (const [label, document] of [['source', workflow], ['portable artifact', portableWorkflow]]) {
      const steps = parseTranslationSteps(document);
      const parsed: any = YAML.parse(document);
      expect(parsed.jobs.translate['timeout-minutes'], `${label}: workflow margin changed`).toBe(350);
      const final = steps.find((step) => step.name === 'Capture final translation observability (shadow)');
      if (!final || typeof final.name !== 'string' || typeof final.if !== 'string' || typeof final.run !== 'string') {
        throw new Error(`${label}: final observability step must define name, if, and run`);
      }
      expect(final, `${label}: final observability step missing`).toMatchObject({
        if: expectedIf(label, "always() && steps.translation_observability_before.outputs.ready == 'true'"),
      });
      expect(final.run).toContain('--state data/translation-observability-state.json');
      expect(final.run).toContain('--state-output data/translation-observability-state.json');
      expect(final.run).toContain('--advance-state "${{ job.status == \'success\' && inputs.dry_run != true }}"');
    }
  });

  it('captures baseline after markers and final stats only after the final persistence barrier', () => {
    const before = workflow.indexOf('Capture translation observability baseline');
    const marker = workflow.indexOf('Flag wrong-language job titles');
    const mopup = workflow.indexOf('Phase 2c mop-up');
    const persist = workflow.indexOf('Re-assemble dataset after Phase 2c mop-up');
    const titleFix = workflow.indexOf('Fix untranslated titles (free cascade)');
    const titleCommit = workflow.indexOf('Commit title fixes');
    const descriptionFix = workflow.indexOf('Phase 2e: Fix untranslated descriptions (free cascade)');
    const descriptionCommit = workflow.indexOf('Commit description fixes');
    const trueFinal = workflow.indexOf('Re-assemble true-final translation dataset');
    const statsAfter = workflow.indexOf('Log translation stats (after)');
    const final = workflow.indexOf('Capture final translation observability (shadow)');
    const commit = workflow.indexOf('Commit translations');
    const finalize = workflow.indexOf('Finalize translation observability report');
    const rollup = workflow.indexOf('Roll up translation observability history');
    expect(before).toBeGreaterThan(marker);
    expect(persist).toBeGreaterThan(mopup);
    expect(workflow.slice(mopup, persist)).not.toContain('scatter-jobs-to-slices.mjs');
    expect(trueFinal).toBeGreaterThan(titleFix);
    expect(trueFinal).toBeGreaterThan(titleCommit);
    expect(descriptionFix).toBeGreaterThan(titleCommit);
    expect(descriptionCommit).toBeGreaterThan(descriptionFix);
    expect(trueFinal).toBeGreaterThan(descriptionFix);
    expect(trueFinal).toBeGreaterThan(descriptionCommit);
    expect(commit).toBeGreaterThan(persist);
    expect(commit).toBeLessThan(titleFix);
    expect(statsAfter).toBeGreaterThan(trueFinal);
    expect(statsAfter).toBeGreaterThan(titleCommit);
    expect(final).toBeGreaterThan(trueFinal);
    expect(final).toBeGreaterThan(statsAfter);
    expect(finalize).toBeGreaterThan(final);
    expect(rollup).toBeGreaterThan(finalize);
    expect(workflow.slice(final, finalize)).toContain('if: always()');
    expect(workflow).toContain('steps.commit_description_fixes.outputs.final_commit || steps.commit_title_fixes.outputs.final_commit || steps.commit_translations.outputs.final_commit');
    expect(workflow).toContain("retention-days: 14");
    expect(workflow).toContain('inputs.dry_run != true');
    expect(workflow).not.toContain('translation-shadow-plan.mjs');

    const steps: any[] = YAML.parse(workflow).jobs.translate.steps;
    const mopupIndex = steps.findIndex((step) => step.name === 'Phase 2c mop-up: local MT (Argos Translate, in-process)');
    expect(steps[mopupIndex + 1]).toMatchObject({
      name: 'Re-assemble dataset after Phase 2c mop-up',
      run: 'node scripts/assemble-jobs-dataset.mjs --projection-only',
    });
    expect(steps.slice(mopupIndex + 1).some((step) => step.run === 'node scripts/scatter-jobs-to-slices.mjs')).toBe(false);
    expect(titleFixScript).toContain('BY_CRAWLER_DIR');
    expect(titleFixScript).toContain('export function persistTitleFixWork({');
    expect(titleFixScript).toContain('writeJson(path.join(byCrawlerDir, file), sliceCache.get(file));');
    expect(titleFixScript).toContain('const result = await runTitleFixCandidatePool({');
    expect(titleFixScript).toContain('isTitleRepairQueueVerdict');
    expect(titleFixScript).toContain('const currentVerdict = titleRepairDetectorVerdict({');
    expect(titleFixScript).toContain('const translatedVerdict = titleRepairDetectorVerdict({');
    expect(titleFixScript).toContain('if (translatedVerdict.untranslated)');
    expect(descriptionFixScript).toContain('BY_CRAWLER_DIR');
    expect(descriptionFixScript).toContain('writeJson(state.slicePath, state.sliceData)');
    expect(descriptionFixScript).toContain('orderDescriptionFixTasksAcrossSlices');
    expect(descriptionFixScript).toContain('isDescriptionSourceCopy,');
    expect(descriptionFixScript).toContain('sourceLocaleTextCandidates(job, \'description\')');
    expect(descriptionFixScript).toContain('sourceLocaleTextForTranslation(job, \'description\', 120)');
    expect(descriptionFixScript).toContain('if (!sourceDescriptions.some((source) =>');
    expect(descriptionFixScript).toContain('source.length >= 120 && isDescriptionSourceCopy(existing, source)');
    expect(descriptionFixScript).not.toContain('if (existing.toLowerCase() !== sourceDesc.toLowerCase()) continue;');
    expect(descriptionFixScript).toContain('if (isNewLanguage && isAcceptable && translated.length >= 120)');

    for (const [label, document] of [['source', workflow], ['portable artifact', portableWorkflow]]) {
      const statsStep = parseTranslationSteps(document)
        .find((step) => step.name === 'Log translation stats (after)');
      expect(statsStep, `${label}: after stats step missing`).toMatchObject({
        if: expectedIf(label, "always() && steps.checkout.outcome == 'success' && inputs.skip_translate != true"),
      });
      expect(statsStep?.run, `${label}: after stats must use the publication-tree helper`)
        .toContain('TRANSLATION_STATS_AFTER_TREE=1');
      expect(statsStep?.run).toContain('node scripts/log-translation-stats.mjs after');
      expect(statsStep?.run).toContain('data/translation-stats-history.json');
    }
    expect(commitHelper).toContain('append_translation_stats_to_index');
    expect(commitHelper).toContain('TRANSLATION_STATS_AFTER_TREE');
    expect(commitHelper).toContain('git archive --format=tar "$tree_sha" data/jobs/by-crawler');
    // The stats blob enters the PRIVATE index, through the helper that first
    // proves the blob is in the local object store.
    expect(commitHelper).toContain('stage_isolated_blob "$tmp_index" "100644" "$stats_blob" "data/translation-stats-history.json"');
    expect(commitHelper).toContain('GIT_INDEX_FILE="$index_file" git update-index --add --cacheinfo');
    expect(commitHelper).toContain('Deliberately do NOT fast-forward refs/heads/main after the push');
  });

  it('bounds Phases 2d/2e from the shared clock and persists the current slice before stopping', () => {
    const source: any = YAML.parse(workflow);
    const timeoutMs = source.jobs.translate['timeout-minutes'] * 60 * 1000;
    // One run-wide envelope for every translation lane (Argos 2a/2c, title
    // 2d, description 2e). 140min is the measured post-translation queue
    // (up to five slice commits at 5-47min each) plus the ~6min spent before
    // the run-clock marker; 70min/110min let runs 35871986449, 35897636278
    // and 35726632397 hit the 350min cap before slugs, cache and deploy.
    expect(timeoutMs - RUN_WIDE_TRANSLATION_DEADLINE_MS, 'translation deadline must leave 140min for the queue')
      .toBe(140 * 60 * 1000);

    for (const [label, document] of [['source', workflow], ['portable artifact', portableWorkflow]]) {
      const steps = parseTranslationSteps(document);
      const parsed: any = YAML.parse(document);
      expect(parsed.env, `${label}: shared clock must be required`).toMatchObject({
        TRANSLATE_RUN_CLOCK_REQUIRED: '1',
      });
      const clock = steps.find((step) => step.name === 'Initialize translation run clock');
      expect(clock, `${label}: run clock initializer missing`).toMatchObject({
        if: 'inputs.skip_translate != true',
      });
      expect(clock?.run, `${label}: initializer must verify the marker`)
        .toContain('markRunStart(Date.now())');
      expect(clock?.run).toContain('readRunStartMs()');
      expect(clock).not.toHaveProperty('continue-on-error');
      expect(steps.findIndex((step) => step.name === 'Initialize translation run clock'))
        .toBeLessThan(steps.findIndex((step) => step.name === 'Phase 2a: Local MT bulk translate (Argos)'));
      const stalePrepass = steps.find((step) => step.name === 'Phase 2 pre: Repair stale source-copy descriptions (bounded)');
      expect(stalePrepass, `${label}: stale description prepass missing`).toMatchObject({
        id: 'repair_stale_descriptions',
        if: "inputs.skip_translate != true && inputs.dry_run != true && (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && env.TRANSLATION_MANUAL_OVERRIDE != 'true'))",
        'continue-on-error': true,
        env: {
          UNTRANSLATED_DESCRIPTION_FIX_STALE_ONLY: '1',
          UNTRANSLATED_DESCRIPTION_FIX_DEADLINE_MS: label === 'portable artifact' ? '900000' : '900000',
          UNTRANSLATED_DESCRIPTION_FIX_PREPASS_MAX_RAW: "${{ vars.UNTRANSLATED_DESCRIPTION_FIX_PREPASS_MAX }}",
        },
      });
      expect(stalePrepass?.run, `${label}: stale prepass must normalize its max`).toContain('parseBoundedPrepassMax()');
      expect(stalePrepass?.run).toContain('local ceiling=250');
      expect(stalePrepass?.run).toContain('local fallback=100');
      expect(stalePrepass?.run).toContain('node scripts/fix-untranslated-descriptions.mjs --stale-only --max "$prepass_max"');
      const stalePrepassReport = steps.find((step) => step.name === 'Report stale-description prepass outcome');
      expect(stalePrepassReport, `${label}: stale description prepass report missing`).toMatchObject({
        if: label === 'portable artifact'
          ? `always() && steps.repair_stale_descriptions.outcome != 'skipped' && ${RECOVERY_READY}`
          : "always() && steps.repair_stale_descriptions.outcome != 'skipped'",
        env: {
          PREPASS_OUTCOME: '${{ steps.repair_stale_descriptions.outcome }}',
          PREPASS_MAX: '${{ steps.repair_stale_descriptions.outputs.max }}',
        },
      });
      expect(stalePrepassReport?.run, `${label}: stale prepass report must surface the tolerated failure`)
        .toContain('::warning title=Translation stale-description prepass failed::');
      const failureReporter = steps.find((step) => step.name === 'Report failure to GitHub Issues');
      expect(failureReporter, `${label}: workflow failure reporter missing`).toMatchObject({
        if: label === 'portable artifact'
          ? `always() && (failure() || steps.repair_stale_descriptions.outcome == 'failure') && (steps.site_checkout_primary.outcome == 'success' || steps.site_checkout_retry.outcome == 'success') && ${RECOVERY_READY}`
          : "always() && (failure() || steps.repair_stale_descriptions.outcome == 'failure')",
      });
      expect(failureReporter?.with, `${label}: stale prepass failure must enter the alert path`)
        .toMatchObject({
          context: expect.stringContaining('Prepass descrizioni stale: ${{ steps.repair_stale_descriptions.outcome }}'),
        });
      expect(steps.findIndex((step) => step.name === 'Initialize translation run clock'))
        .toBeLessThan(steps.findIndex((step) => step.name === 'Phase 2 pre: Repair stale source-copy descriptions (bounded)'));
      expect(steps.findIndex((step) => step.name === 'Phase 2 pre: Repair stale source-copy descriptions (bounded)'))
        .toBeLessThan(steps.findIndex((step) => step.name === 'Assemble dataset'));
      const mopup = steps.find((step) => step.name === 'Phase 2c mop-up: local MT (Argos Translate, in-process)');
      const titleFix = steps.find((step) => step.name === 'Phase 2d: Fix untranslated titles (free cascade)');
      const titleCommit = steps.find((step) => step.name === 'Commit title fixes');
      const descriptionFix = steps.find((step) => step.name === 'Phase 2e: Fix untranslated descriptions (free cascade)');
      const descriptionCommit = steps.find((step) => step.name === 'Commit description fixes');
      const bulk = steps.find((step) => step.name === 'Phase 2a: Local MT bulk translate (Argos)');
      expect(bulk, `${label}: Phase 2a missing`).toMatchObject({
        env: { LOCAL_MT_MOPUP_DEADLINE_MS: String(RUN_WIDE_TRANSLATION_DEADLINE_MS) },
      });
      // 2c stops at its own ceiling, inside the envelope: the rest belongs to
      // the commit and the Phase 2d/2e lanes (budget test below).
      expect(mopup, `${label}: Phase 2c missing`).toMatchObject({
        env: { LOCAL_MT_MOPUP_DEADLINE_MS: String(PHASE_2C_DEADLINE_MS) },
      });
      expect(titleFix, `${label}: Phase 2d missing`).toMatchObject({
        if: expectedIf(label, `always() && !cancelled() && steps.checkout.outcome == 'success' && ${TITLE_REPAIR_LANE} && inputs.skip_translate != true && inputs.dry_run != true && steps.repair_lane_budget.outputs.run == 'true'`),
        env: { UNTRANSLATED_TITLE_FIX_DEADLINE_MS: String(RUN_WIDE_TRANSLATION_DEADLINE_MS) },
      });
      expect(titleCommit, `${label}: title commit missing`).toMatchObject({
        if: expectedIf(label, `always() && !cancelled() && steps.checkout.outcome == 'success' && ${TITLE_REPAIR_LANE} && inputs.skip_translate != true && inputs.dry_run != true && steps.repair_lane_budget.outputs.run == 'true'`),
      });
      expect(descriptionFix, `${label}: Phase 2e missing`).toMatchObject({
        if: expectedIf(label, `always() && !cancelled() && steps.checkout.outcome == 'success' && ${DESCRIPTION_REPAIR_LANE} && inputs.skip_translate != true && inputs.dry_run != true && steps.repair_lane_budget.outputs.run == 'true'`),
        env: { UNTRANSLATED_DESCRIPTION_FIX_DEADLINE_MS: String(RUN_WIDE_TRANSLATION_DEADLINE_MS) },
      });
      expect(descriptionCommit, `${label}: description commit missing`).toMatchObject({
        if: expectedIf(label, `always() && !cancelled() && steps.checkout.outcome == 'success' && ${DESCRIPTION_REPAIR_LANE} && inputs.skip_translate != true && inputs.dry_run != true && steps.repair_lane_budget.outputs.run == 'true'`),
      });
    }

    expect(titleFixScript).toContain("import { resolveRunStartMs, windowedDeadlineMs } from './lib/translate-run-clock.mjs';");
    expect(titleFixScript).toMatch(/const RUN_START_MS = resolveRunStartMs\(\);/);
    expect(titleFixScript).toContain('Number(process.env.UNTRANSLATED_TITLE_FIX_DEADLINE_MS)');
    const titlePopulation = titleFixScript.slice(
      titleFixScript.indexOf('// Discover the whole queue before calling the cascade.'),
      titleFixScript.indexOf('candidates.sort('),
    );
    expect(titlePopulation).toMatch(/for \(const file of files\) \{[\s\S]*?if \(!budgetOk\(\)\) \{\s+collectionDeadlineReached = true;\s+break;\s+\}\s+const slicePath/);

    const pool = titleFixScript.slice(titleFixScript.indexOf('export function runTitleFixCandidatePool'));
    expect(pool.match(/if \(!budgetOk\(\)\)/g)?.length).toBeGreaterThanOrEqual(1);
    expect(titleFixScript).toContain('let deadlineReached = false;');
    const persistence = titleFixScript.slice(titleFixScript.indexOf('export function persistTitleFixWork'));
    expect(persistence.indexOf('writeJson(path.join(byCrawlerDir, file), sliceCache.get(file));')).toBeGreaterThanOrEqual(0);
    expect(pool.indexOf('deadlineReached = true;')).toBeGreaterThanOrEqual(0);
    expect(titleFixScript.indexOf('const result = await runTitleFixCandidatePool({'))
      .toBeGreaterThan(titleFixScript.indexOf('for (const file of files)'));

    expect(descriptionFixScript).toContain("import { resolveRunStartMs } from './lib/translate-run-clock.mjs';");
    expect(descriptionFixScript).toMatch(/const RUN_START_MS = resolveRunStartMs\(\);/);
    expect(descriptionFixScript).toContain('Number(process.env.UNTRANSLATED_DESCRIPTION_FIX_DEADLINE_MS)');
    const descriptionPopulation = descriptionFixScript.slice(
      descriptionFixScript.indexOf('// Read the whole candidate population before applying MAX.'),
      descriptionFixScript.indexOf('// Only run the batch when invoked directly'),
    );
    const descriptionLoop = descriptionFixScript;
    // The finite cap is applied only after every slice has contributed to one
    // globally ordered candidate queue; the pool still checks the shared
    // deadline before starting each task.
    expect(descriptionPopulation).toContain('const sliceTaskGroups = []');
    expect(descriptionPopulation).toContain('tasks: collectDescriptionFixTasks(jobs, {');
    expect(descriptionPopulation).toContain('staleOnly: STALE_ONLY');
    expect(descriptionPopulation).toContain('orderDescriptionFixTasksAcrossSlices(sliceTaskGroups, popularity, { now: candidateNow })');
    expect(descriptionPopulation).toMatch(/for \(const file of files\) \{[\s\S]*?if \(!budgetOk\(\)\) \{\s+deadlineReached = true;\s+break;\s+\}\s+const slicePath/);
    expect(descriptionLoop.match(/if \(!budgetOk\(\)\)/g)?.length).toBeGreaterThanOrEqual(1);
    const descriptionPool = descriptionFixScript.slice(
      descriptionFixScript.indexOf('export async function runDescriptionFixPool('),
      descriptionFixScript.indexOf('async function main('),
    );
    expect(descriptionPool).toMatch(/while \(next < tasks\.length\) \{\s+if \(!budgetOk\(\)\) \{ outcome = 'deadline'; break; \}/);
    expect(descriptionFixScript).toContain("if (outcome === 'deadline') deadlineReached = true;");
    expect(descriptionFixScript).toContain('let deadlineReached = false;');
    expect(descriptionFixScript).toContain('if (sliceState.inFlight === 0) persistSlice(sliceState);');
    expect(descriptionFixScript).toContain('for (const state of sliceStates) persistSlice(state);');

    for (const [label, script] of [['cascade', cascadeScript], ['local-MT mop-up', mopupScript]]) {
      expect(script, `${label}: shared run-clock resolver missing`).toContain('resolveRunStartMs');
      expect(script, `${label}: budget must resolve through the shared clock`)
        .toMatch(/const RUN_START_MS = resolveRunStartMs\(\);/);
    }
  });

  it('remains parseable and leaves the translation engine/dispatch commands unchanged', () => {
    const doc: any = YAML.parse(workflow);
    const runs = doc.jobs.translate.steps.map((step: any) => step.run || '').join('\n');
    expect(runs).toContain('node scripts/relocalize-pending-jobs.mjs "${ARGS[@]}"');
    expect(runs).toContain('node scripts/local-mt-mopup.mjs --max-jobs "$INPUT_MOPUP_MAX_JOBS"');
    expect(runs).toContain('node scripts/assemble-jobs-dataset.mjs --projection-only');
    expect(runs).not.toContain('gh workflow run');
  });

  it('bounds the Argos semantic rollout: repair default on, kill-switch, finite cap and telemetry artifact (#9677)', () => {
    const disabledWorkflow = fs.readFileSync(path.resolve('.github/workflows/translate-pending.yml'), 'utf8');
    for (const [label, document] of [
      ['source', workflow],
      ['portable artifact', portableWorkflow],
      ['disabled source', disabledWorkflow],
    ]) {
      const steps = parseTranslationSteps(document);
      const phases = [
        ['phase-2a', 'Phase 2a: Local MT bulk translate (Argos)'],
        ['phase-2c', 'Phase 2c mop-up: local MT (Argos Translate, in-process)'],
      ];
      for (const [phase, name] of phases) {
        const step = steps.find((candidate) => candidate.name === name);
        const env = step?.env as Record<string, unknown> | undefined;
        expect(env, `${label}: ${name} env missing`).toBeDefined();
        // The bounded repair is enabled when the repo variable is unset; an
        // explicit 0 remains the immediate shadow rollback.
        expect(env?.LOCAL_MT_LANG_AWARE_OVERWRITE, `${label}: ${phase} kill-switch`)
          .toBe("${{ vars.LOCAL_MT_LANG_AWARE_OVERWRITE || '1' }}");
        // Cap: a finite default even when the repo variable is unset.
        expect(env?.LOCAL_MT_SEMANTIC_MAX_OVERWRITES, `${label}: ${phase} semantic cap`)
          .toBe("${{ vars.LOCAL_MT_SEMANTIC_MAX_OVERWRITES || '100' }}");
        // Rollback is the #9676 guard in the policy module: no second error stop.
        expect(env, `${label}: ${phase} duplicate error stop`).not.toHaveProperty('LOCAL_MT_SEMANTIC_MAX_CONSECUTIVE_ERRORS');
        expect(env?.LOCAL_MT_SEMANTIC_TELEMETRY_PATH, `${label}: ${phase} telemetry path`)
          .toBe(`\${{ runner.temp }}/local-mt-semantic-telemetry-${phase}.json`);
        expect(env?.LOCAL_MT_SEMANTIC_CANDIDATES_PATH, `${label}: ${phase} candidate sample path`)
          .toBe(`\${{ runner.temp }}/local-mt-semantic-candidates-${phase}.json`);
      }
      const upload = steps.find((step) => step.name === 'Upload Argos semantic telemetry');
      expect(upload, `${label}: semantic telemetry upload missing`).toMatchObject({
        'continue-on-error': true,
        uses: `actions/upload-artifact@${UPLOAD_ARTIFACT_V7_SHA}`,
      });
      expect(String(upload?.if)).toContain('always()');
      expect(upload?.with).toMatchObject({ 'if-no-files-found': 'warn' });
      expect(String(upload?.with?.path)).toContain('${{ runner.temp }}/local-mt-semantic-telemetry-*.json');
      expect(String(upload?.with?.path)).toContain('${{ runner.temp }}/local-mt-semantic-candidates-*.json');
      // The e5 model shares .cache/transformers with Opus-MT: an immutable key
      // that already hits would never save it, so the key must be one the
      // e5-bearing directory was saved under.
      const modelCache = steps.find((step) => step.uses === 'actions/cache@v6'
        && (step.with as Record<string, unknown> | undefined)?.path === '.cache/transformers');
      expect(modelCache?.with, `${label}: model cache`).toMatchObject({ key: 'local-mt-models-v2-opus-e5' });
      expect(String((modelCache?.with as Record<string, unknown>)['restore-keys'])).toContain('opus-mt-models-');
      expect(document, `${label}: stale model cache key`).not.toContain('key: opus-mt-models-v1');
    }
  });

  it('routes the pre-description title repair through Codex Luna Max in its default position', () => {
    for (const [label, document] of [['source', workflow], ['portable artifact', portableWorkflow]]) {
      const steps = parseTranslationSteps(document);
      const setupIndex = steps.findIndex((step) => step.id === 'setup_claude_haiku_fallback');
      const titleIndex = steps.findIndex((step) => step.name === 'Phase 2a.2: Fix untranslated titles (free cascade, before descriptions)');
      expect(setupIndex, `${label}: Codex broker step missing`).toBeGreaterThanOrEqual(0);
      expect(titleIndex, `${label}: pre-description title lane missing`).toBeGreaterThanOrEqual(0);
      expect(setupIndex, `${label}: broker must start before title lane`).toBeLessThan(titleIndex);
      expect(steps[titleIndex]?.env).toMatchObject({
        CODEX_AUTH_BROKER_SOCKET: '${{ steps.setup_claude_haiku_fallback.outputs.codex_auth_broker_socket }}',
        FREE_TRANSLATE_CODEX_MAX_MS: '900000',
        FREE_TRANSLATE_CODEX_LANES: '3',
        FREE_TRANSLATE_CODEX_BATCH_MAX_TEXTS: '10',
        FREE_TRANSLATE_CODEX_BATCH_MAX_CHARS: '3000',
      });
      expect(steps[titleIndex]?.env).not.toHaveProperty('FREE_TRANSLATE_CODEX_TIER');
    }
  });

  it('wires only shadow preflight v2 through source, generated artifact, and hash contract', () => {
    for (const [label, document] of [['source', workflow], ['portable artifact', portableWorkflow]]) {
      const steps = parseTranslationSteps(document);
      const cascade = steps.find((step) => step.name === 'Phase 2b: Translate pending jobs (cascade top-up)');
      const finalize = steps.find((step) => step.name === 'Finalize translation shadow preflight v2 observation');
      const upload = steps.find((step) => step.name === 'Upload translation shadow preflight v2 artifacts');
      expect(cascade, `${label}: decision step id missing`).toMatchObject({
        id: 'translation_shadow_preflight_v2_decision',
      });
      const cascadeRun = cascade?.run;
      if (typeof cascadeRun !== 'string') {
        throw new Error(`${label}: cascade wiring must be a string`);
      }
      expect(cascadeRun, `${label}: cascade wiring missing`).toContain('--shadow-preflight-v2-output "$RUNNER_TEMP/translation-shadow-preflight-v2-decision.json"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-runner-temp "$RUNNER_TEMP"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-repository "$SHADOW_SOURCE_REPOSITORY"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-workflow "$SHADOW_SOURCE_WORKFLOW"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-run-id "$SHADOW_RUN_ID"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-run-attempt "$SHADOW_RUN_ATTEMPT"');
      expect(cascadeRun).toContain('--shadow-preflight-v2-workflow-blob-sha "$SHADOW_WORKFLOW_BLOB_SHA"');
      expect(cascadeRun).toContain('--mode capture');
      expect(cascadeRun).toContain("expected_decision_digest=''");
      expect(cascadeRun).toContain("expected_contract_digest=''");
      expect(cascadeRun).toContain('if [[ "$binding" =~ ^expected_decision_digest=sha256:[a-f0-9]{64}$ ]]; then');
      expect(cascadeRun).toContain('elif [[ "$binding" =~ ^expected_contract_digest=sha256:[a-f0-9]{64}$ ]]; then');
      expect(cascadeRun).toContain("printf 'expected_decision_digest=%s\\n' \"$expected_decision_digest\" >> \"$GITHUB_OUTPUT\"");
      expect(cascadeRun).toContain("printf 'expected_contract_digest=%s\\n' \"$expected_contract_digest\" >> \"$GITHUB_OUTPUT\"");
      expect(cascadeRun).toContain('>> "$GITHUB_OUTPUT"');
      expect(cascadeRun).toContain('legacy_status=$?');
      expect(cascadeRun).toContain('exit "$legacy_status"');
      expect(cascadeRun.indexOf('node scripts/relocalize-pending-jobs.mjs'))
        .toBeLessThan(cascadeRun.indexOf('--mode capture'));
      expect(cascade?.env, `${label}: dry-run must not alter Phase 2b`).not.toHaveProperty('RELOCALIZE_DRY_RUN');
      expect(JSON.stringify(cascade), `${label}: Phase 2b must not consume dry-run`).not.toContain('inputs.dry_run');
      expect(finalize, `${label}: finalizer missing`).toMatchObject({
        if: expectedIf(label, "always() && steps.checkout.outcome == 'success'"),
        'continue-on-error': true,
        env: {
          SHADOW_FINAL_TRANSLATION_COMMIT: '${{ steps.commit_description_fixes.outputs.final_commit || steps.commit_title_fixes.outputs.final_commit || steps.commit_translations.outputs.final_commit }}',
        },
      });
      expect(finalize?.run).toContain('node scripts/translation-shadow-preflight-v2.mjs');
      expect(finalize?.run).toContain('--final-translation-commit "$SHADOW_FINAL_TRANSLATION_COMMIT"');
      expect(finalize?.run).toContain('--expected-decision-digest "$SHADOW_EXPECTED_DECISION_DIGEST"');
      expect(finalize?.run).toContain('--expected-contract-digest "$SHADOW_EXPECTED_CONTRACT_DIGEST"');
      expect(finalize?.run).toContain('--source-repository "$SHADOW_SOURCE_REPOSITORY"');
      expect(finalize?.run).toContain('--source-workflow "$SHADOW_SOURCE_WORKFLOW"');
      expect(finalize?.run).toContain('--workflow-blob-sha "$SHADOW_WORKFLOW_BLOB_SHA"');
      expect(finalize?.env).toMatchObject({
        SHADOW_EXPECTED_DECISION_DIGEST: '${{ steps.translation_shadow_preflight_v2_decision.outputs.expected_decision_digest }}',
        SHADOW_EXPECTED_CONTRACT_DIGEST: '${{ steps.translation_shadow_preflight_v2_decision.outputs.expected_contract_digest }}',
        SHADOW_RUN_ATTEMPT: '${{ github.run_attempt }}',
        SHADOW_RUN_ID: '${{ github.run_id }}',
        SHADOW_SOURCE_REPOSITORY: '${{ github.repository }}',
        SHADOW_SOURCE_WORKFLOW: '${{ github.workflow_ref }}',
        SHADOW_WORKFLOW_BLOB_SHA: '${{ github.workflow_sha }}',
      });
      expect(upload).toMatchObject({
        'continue-on-error': true,
        uses: `actions/upload-artifact@${UPLOAD_ARTIFACT_V7_SHA}`,
      });
      expect(upload?.with).toMatchObject({
        'retention-days': 14,
        'if-no-files-found': 'warn',
      });
      expect(JSON.stringify(upload?.with)).toContain('translation-shadow-preflight-v2-decision.json');
      expect(JSON.stringify(upload?.with)).toContain('translation-shadow-preflight-v2-observation.json');
      expect(JSON.stringify(upload?.with)).not.toContain('translation-shadow-preflight-v2/');
      expect(document).not.toContain('translation-shadow-plan.mjs');
      const uploadSteps = steps.filter((step) => typeof step.uses === 'string'
        && step.uses.startsWith('actions/upload-artifact@'));
      expect(uploadSteps.length).toBeGreaterThan(0);
      expect(uploadSteps.every((step) => step.uses === `actions/upload-artifact@${UPLOAD_ARTIFACT_V7_SHA}`))
        .toBe(true);
    }

    expect(portableContract.siteRuntimePaths).toEqual(expect.arrayContaining([
      'scripts/lib/translation-shadow-preflight-v2.mjs',
      'scripts/translation-shadow-preflight-v2.mjs',
    ]));
    const translateArtifact = portableContract.artifacts.find((artifact: any) => artifact.file === 'translate-pending.yml');
    expect(translateArtifact).toMatchObject({ sourceLogic: 'translate-pending-logic.yml' });
    expect(translateArtifact.sourceSha256).toBe(sha256(workflow));
    expect(translateArtifact.artifactSha256).toBe(sha256(portableWorkflow));
  });
});
