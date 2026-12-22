import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('social native insights workflow contract', () => {

  it('collects TikTok counters for the nominal midnight schedule even after a delayed start', () => {
    const workflow = YAML.parse(readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8'));
    expect(workflow.on.schedule.map((entry: any) => entry.cron)).toEqual(['15 0 * * *', '15 6,12,18 * * *']);
    const step = workflow.jobs.collect.steps.find((entry: any) => entry.name === 'Collect public TikTok counters');
    expect(step.env.TIKTOK_NOMINAL_SCHEDULE).toBe('${{ github.event.schedule }}');
    expect(step.env.TIKTOK_RUN_ATTEMPT).toBe('${{ github.run_attempt }}');
    const condition = step.run.match(/elif (\[ .*?\] && \[ .*?\]); then/)?.[1];
    expect(condition).toBeTruthy();
    for (const [schedule, attempt, expected] of [
      ['15 0 * * *', '1', 'yes'], ['15 0 * * *', '2', 'no'],
      ['15 6,12,18 * * *', '1', 'no'], ['', '1', 'no'],
    ]) {
      const result = execFileSync('bash', ['-c', `if ${condition}; then echo yes; else echo no; fi`], {
        env: { ...process.env, TIKTOK_NOMINAL_SCHEDULE: schedule, TIKTOK_RUN_ATTEMPT: attempt },
        encoding: 'utf8',
      }).trim();
      expect(result).toBe(expected);
    }
    expect(step.run).toContain('node scripts/tiktok-public-counters.mjs --dry-run');
    expect(step.run).not.toContain('date -u +%H');
  });

  it('skips unrelated native lifecycle downloads in the bounded social workflows', () => {
    for (const [name, job] of [
      ['social-copy-experiment-config.yml', 'publish'],
      ['social-native-insights.yml', 'collect'],
    ]) {
      const workflow = readFileSync(resolve(ROOT, '.github/workflows', name), 'utf8');
      const install = YAML.parse(workflow, { logLevel: 'silent' }).jobs[job]
        .steps.find((step: any) => step.name === 'Install dependencies');

      expect(install?.run, `${name} must skip native dependency lifecycle hooks`).toBe('npm ci --ignore-scripts');
    }
  });

  it('bounds social experiment checkouts to runtime inputs instead of the generated corpus', () => {
    for (const name of ['social-copy-experiment-config.yml', 'social-native-insights.yml']) {
      const workflow = readFileSync(resolve(ROOT, '.github/workflows', name), 'utf8');
      const checkout = YAML.parse(workflow, { logLevel: 'silent' }).jobs
        [name === 'social-copy-experiment-config.yml' ? 'publish' : 'collect']
        .steps.find((step: any) => step.uses?.startsWith('actions/checkout@'));
      const patterns = String(checkout?.with?.['sparse-checkout'] || '')
        .split('\n').map((entry: string) => entry.trim()).filter(Boolean);

      expect(checkout?.with?.['sparse-checkout-cone-mode']).toBe(false);
      expect(patterns).toEqual(expect.arrayContaining([
        '/package.json',
        '/package-lock.json',
        '/packages/*/package.json',
        '/scripts/',
        '/build-plugins/',
        '/docs/',
        '/data/',
        '/data/jobs/',
        '/public/data/',
        '!/data/translation-cache/',
        '!/data/jobs-snapshots-history/',
      ]));
      expect(patterns).not.toContain('/*');
      expect(patterns).not.toContain('/public/');
    }
  });

  it('refreshes the validated Codex pack weekly after Monday insights collection', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-pack.yml'), 'utf8');
    expect(workflow).toContain("- cron: '40 4 * * 1'");
    expect(workflow).not.toContain("- cron: '40 4 1 * *'");
  });

  it('builds briefs regardless of Codex quota and uses a separately budgeted free-provider fallback', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-pack.yml'), 'utf8');
    const budgetStart = workflow.indexOf('      - name: Reserve a rolling seven-day Codex invocation');
    const attributionStart = workflow.indexOf('      - name: Build sanitized GA4 social-copy attribution brief');
    const nativeStart = workflow.indexOf('      - name: Build minimized native social brief and growth scorecard');
    const editorialStart = workflow.indexOf('      - name: Build sanitized published-topic inventory');
    const codexStart = workflow.indexOf('      - name: Generate social copy with Codex');
    const promoteStart = workflow.indexOf('\n  promote:\n');
    const budget = workflow.slice(budgetStart, attributionStart);
    const attribution = workflow.slice(attributionStart, nativeStart);
    const native = workflow.slice(nativeStart, editorialStart);
    const editorial = workflow.slice(editorialStart, codexStart);
    const codex = workflow.slice(codexStart, promoteStart);
    const promote = workflow.slice(promoteStart);

    expect(budgetStart).toBeGreaterThanOrEqual(0);
    expect(attributionStart).toBeGreaterThan(budgetStart);
    expect(nativeStart).toBeGreaterThan(attributionStart);
    expect(editorialStart).toBeGreaterThan(nativeStart);
    expect(codexStart).toBeGreaterThan(editorialStart);
    expect(budget).toContain('FIREBASE_SERVICE_ACCOUNT_JSON: ${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON }}');
    expect(budget).toContain('node scripts/social-copy/reserve-codex-invocation.mjs');
    expect(attribution).not.toContain("if: steps.codex_budget.outputs.allowed == 'true'");
    expect(native).not.toContain("if: steps.codex_budget.outputs.allowed == 'true'");
    expect(editorial).not.toContain("if: steps.codex_budget.outputs.allowed == 'true'");
    expect(codex).toContain("if: steps.codex_budget.outputs.allowed == 'true'");
    expect(codex).toContain('Generate with one free-provider fallback chain');
    expect(codex).toContain('Load free-provider keys from Remote Config');
    expect(codex).toContain('scripts/social-copy/generate-free-model-fallback.mjs');
    expect(codex).toContain('FALLBACK_FAILURES: ${{ steps.free_fallback.outputs.attempt_failures }}');
    expect(codex).toContain("Fallback attempts: `%s`");
    expect(codex).toContain('node scripts/load-rc-env.mjs --only-env=GROQ_API_KEY,OPENROUTER_API_KEY');
    expect(codex).not.toContain('GH_MODELS_PAT');
    expect(codex).toContain("if: steps.codex.outputs.primary_success != 'true'");
    expect(codex).not.toContain("if: always() && steps.codex.outputs.primary_success != 'true'");
    expect(promote).toContain("needs.generate.outputs.pack_generated == 'true'");
    expect(promote).not.toContain("needs.generate.outputs.codex_invocation_allowed == 'true'");
    expect(promote).toContain("printf -- '- Aggiornato il pacchetto di copy social generato da `%s`");
    expect(promote).not.toContain('${GENERATION_PROVIDER}');
  });

  it('restricts production generation and Codex-budget reservations to main', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-pack.yml'), 'utf8');
    const generateStart = workflow.indexOf('\n  generate:\n');
    const promoteStart = workflow.indexOf('\n  promote:\n');
    const generate = workflow.slice(generateStart, promoteStart);
    const budgetStart = generate.indexOf('      - name: Reserve a rolling seven-day Codex invocation');
    const attributionStart = generate.indexOf('      - name: Build sanitized GA4 social-copy attribution brief');
    const budget = generate.slice(budgetStart, attributionStart);

    expect(generateStart).toBeGreaterThanOrEqual(0);
    expect(promoteStart).toBeGreaterThan(generateStart);
    expect(generate).toContain("if: github.ref == 'refs/heads/main'");
    expect(budget).toContain('GITHUB_REF: ${{ github.ref }}');
    expect(budget).toContain('node scripts/social-copy/reserve-codex-invocation.mjs');
  });

  it('persists Firebase credentials between workflow steps before loading Remote Config', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8');
    const prepareStart = workflow.indexOf('      - name: Prepare Firebase credentials');
    const collectStart = workflow.indexOf('      - name: Collect private social post and audience metrics');
    const prepareEnd = workflow.indexOf('\n      - name:', prepareStart + 1);
    const prepare = workflow.slice(prepareStart, prepareEnd < 0 ? undefined : prepareEnd);
    const collectEnd = workflow.indexOf('\n      - name:', collectStart + 1);
    const collect = workflow.slice(collectStart, collectEnd < 0 ? undefined : collectEnd);
    const prepareRun = prepare.match(/        run: \|\n((?:          .*\n?)*)/u)?.[1] || '';
    const collectRun = collect.match(/        run: \|\n((?:          .*\n?)*)/u)?.[1] || '';
    const credentialsFile = prepareRun.indexOf("printf '%s' \"$FIREBASE_SERVICE_ACCOUNT_JSON\" > \"$RUNNER_TEMP/firebase-sa.json\"");
    const persistedCredential = prepareRun.indexOf('echo "GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/firebase-sa.json" >> "$GITHUB_ENV"');
    const loader = collectRun.indexOf('node scripts/load-rc-env.mjs');

    expect(prepareStart).toBeGreaterThanOrEqual(0);
    expect(collectStart).toBeGreaterThan(prepareStart);
    expect(prepareRun).not.toBe('');
    expect(collectRun).not.toBe('');
    expect(credentialsFile).toBeGreaterThanOrEqual(0);
    expect(persistedCredential).toBeGreaterThan(credentialsFile);
    expect(loader).toBeGreaterThanOrEqual(0);
  });

  it('reconciles copy experiment registrations only after the private collector succeeds', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8');
    const collector = workflow.indexOf('      - name: Collect private social post and audience metrics');
    const reconciler = workflow.indexOf('      - name: Reconcile frozen social-copy registrations and winners');
    const stepEnd = workflow.indexOf('\n      - name:', reconciler + 1);
    const step = workflow.slice(reconciler, stepEnd < 0 ? undefined : stepEnd);

    expect(collector).toBeGreaterThanOrEqual(0);
    expect(reconciler).toBeGreaterThan(collector);
    expect(step).toContain('if: ${{ steps.collect.outcome == \'success\' }}');
    expect(step).toContain('node scripts/social-copy/experiment-protocol.mjs');
  });

  it('passes the explicit TikTok Display API eligibility variable to the fail-closed collector', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8');

    expect(workflow).toContain('TIKTOK_DISPLAY_ANALYTICS_APPROVED: ${{ vars.TIKTOK_DISPLAY_ANALYTICS_APPROVED }}');
  });

  it('passes explicit LinkedIn post-metric retention approval to collection and reconciliation', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8');
    const configWorkflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-experiment-config.yml'), 'utf8');

    expect(workflow.match(/LINKEDIN_MEMBER_POST_ANALYTICS_STORAGE_APPROVED: \$\{\{ vars\.LINKEDIN_MEMBER_POST_ANALYTICS_STORAGE_APPROVED \}\}/gu))
      .toHaveLength(2);
    expect(configWorkflow).toContain('LINKEDIN_MEMBER_POST_ANALYTICS_STORAGE_APPROVED: ${{ vars.LINKEDIN_MEMBER_POST_ANALYTICS_STORAGE_APPROVED }}');
  });

  it('passes the TikTok eligibility setting into the Codex performance brief build', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-pack.yml'), 'utf8');
    const stepStart = workflow.indexOf('      - name: Build minimized native social brief and growth scorecard');
    const stepEnd = workflow.indexOf('\n      - name:', stepStart + 1);
    const step = workflow.slice(stepStart, stepEnd < 0 ? undefined : stepEnd);

    expect(stepStart).toBeGreaterThanOrEqual(0);
    expect(step).toContain('TIKTOK_DISPLAY_ANALYTICS_APPROVED: ${{ vars.TIKTOK_DISPLAY_ANALYTICS_APPROVED }}');
    expect(workflow).toContain('including stored snapshots, are included only when');
    expect(workflow).toContain('TIKTOK_DISPLAY_ANALYTICS_APPROVED is exactly true');
  });

  it('reports aggregate stale publish reservations without post identifiers on every insights run', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-native-insights.yml'), 'utf8');
    const reportStart = workflow.indexOf('      - name: Report aggregate stale social publish reservations');
    const reportEnd = workflow.indexOf('\n      - name:', reportStart + 1);
    const step = workflow.slice(reportStart, reportEnd < 0 ? undefined : reportEnd);

    expect(reportStart).toBeGreaterThanOrEqual(0);
    expect(step).toContain('always()');
    expect(step).toContain('node scripts/social-publish-reservations.mjs --summary-all >> "$GITHUB_STEP_SUMMARY"');
    expect(step).not.toContain('native-post-id');
    expect(step).not.toContain('key-hash');
  });

  it('runs the Story insights collector read-only and loads the token in the same shell step', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/instagram-story-insights.yml'), 'utf8');
    const collectStart = workflow.indexOf('      - name: Collect private first-hour and near-24h Story metrics');
    const collectEnd = workflow.indexOf('\n      - name:', collectStart + 1);
    const collect = workflow.slice(collectStart, collectEnd < 0 ? undefined : collectEnd);
    const loadIndex = collect.indexOf('node scripts/load-rc-env.mjs --only-env=INSTAGRAM_ACCESS_TOKEN,FB_PAGE_ACCESS_TOKEN');
    const runIndex = collect.indexOf('node scripts/instagram-story-insights.mjs');
    const analyticsDimensions = readFileSync(resolve(ROOT, 'scripts/analytics-report.mjs'), 'utf8');

    expect(workflow).toContain("- cron: '17 * * * *'");
    expect(workflow).toContain('permissions:\n  contents: read');
    expect(collectStart).toBeGreaterThanOrEqual(0);
    expect(loadIndex).toBeGreaterThanOrEqual(0);
    expect(runIndex).toBeGreaterThan(loadIndex);
    expect(collect).toContain('FB_PAGE_ACCESS_TOKEN');
    expect(collect).toContain('eval "$rc_exports"');
    expect(collect).not.toContain('echo "$rc_exports"');
    expect(analyticsDimensions).toContain('FAQ_SEARCH_CATEGORY_GA4_DIMENSION');
    expect(analyticsDimensions).not.toContain("parameterName: 'details'");
  });

  it('passes the privacy-screened topic discovery brief to the weekly Codex batch', () => {
    const workflow = readFileSync(resolve(ROOT, '.github/workflows/social-copy-pack.yml'), 'utf8');
    const prompt = readFileSync(resolve(ROOT, 'scripts/social-copy/CODEX-PROMPT.md'), 'utf8');
    const sourceStart = workflow.indexOf('      - name: Build sanitized published-topic inventory');
    const codexStart = workflow.indexOf('      - name: Generate social copy with Codex');
    const uploadStart = workflow.indexOf('      - name: Upload generated response', codexStart + 1);
    const sourceStep = workflow.slice(sourceStart, codexStart);
    const codexStep = workflow.slice(codexStart, uploadStart);

    expect(sourceStart).toBeGreaterThanOrEqual(0);
    expect(codexStart).toBeGreaterThan(sourceStart);
    expect(uploadStart).toBeGreaterThan(codexStart);
    expect(sourceStep).toContain('node scripts/social-copy/editorial-source-brief.mjs');
    expect(codexStep).toContain('privacy-screened topic-discovery');
    expect(codexStep).toContain('no headlines, URLs');
    expect(prompt).toContain('topicDiscovery.searchDemand.available');
    expect(prompt).toContain('topicDiscovery.recentPublisherNews.available');
    expect(prompt).toContain('no raw GSC/Suggest query');
  });

  it('limits credentialed social workflows with manual dispatch to main', () => {
    for (const file of [
      '.github/workflows/instagram-story-insights.yml',
      '.github/workflows/social-native-insights.yml',
      '.github/workflows/instagram-insights-snapshot.yml',
      '.github/workflows/social-publish-readiness-watch.yml',
      '.github/workflows/social-copy-experiment-config.yml',
      '.github/workflows/social-copy-assignment-cleanup.yml',
      '.github/workflows/instagram-daily-broadcast.yml',
      '.github/workflows/instagram-reel-experiment.yml',
      '.github/workflows/linkedin-member-daily.yml',
      '.github/workflows/telegram-channel-broadcast.yml',
      '.github/workflows/reddit-jobs-daily-schedule.yml',
      '.github/workflows/tiktok-daily-broadcast.yml',
      '.github/workflows/fb-events-daily-schedule.yml',
      '.github/workflows/fb-articles-daily-schedule.yml',
      '.github/workflows/fb-jobs-daily-schedule.yml',
      '.github/workflows/monitor-telegram-member-count.yml',
      '.github/workflows/topic-candidates-mining.yml',
      '.github/workflows/social-robot-confirm.yml',
    ]) {
      const workflow = readFileSync(resolve(ROOT, file), 'utf8');
      const jobsStart = workflow.indexOf('\njobs:\n');
      const jobBlocks = jobsStart < 0
        ? []
        : workflow.slice(jobsStart + '\njobs:\n'.length)
          .split(/\n(?=  [a-z][a-z0-9_-]*:\n)/u)
          .filter((block) => /^  [a-z][a-z0-9_-]*:\n/u.test(block));

      expect(jobBlocks, file).not.toHaveLength(0);
      for (const jobBlock of jobBlocks) {
        expect(jobBlock, file).toMatch(/^  [a-z][a-z0-9_-]*:\n    if: github\.ref == 'refs\/heads\/main'\n/mu);
      }
    }
  });
});
