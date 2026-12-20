/**
 * pr-body-closing-ref-monitor — il fixer non chiude al merge una issue che un
 * monitor o reconciler chiude da sé sulla misura.
 *
 * Una issue `[crawler-health] <slug>: crawler unhealthy` la apre e la risolve
 * `crawler-health-monitor.yml`: lo step che seleziona le aperte con quel
 * prefisso e chiama `github-issue-creator.mjs --resolve` quando il crawler
 * torna `healthy`. Se il body della PR del fix dice `Closes #N`, GitHub la
 * chiude al MERGE, prima che un crawl abbia eseguito il codice nuovo; la misura
 * successiva la trova ancora rotta, la riapre, e il fixer riparte
 * (2026-10-02/03: #10945, #10947, #10948, #11089). `closingRefFor` emette quindi
 * `Addresses #N` per quel prefisso.
 *
 * Anche il titolo fisso `Tracking GA4: ...` è monitor-owned: il workflow
 * `tracking-health-monitor.yml` lo apre su alarm e lo risolve solo su
 * `recovered`, dopo aver misurato ore complete.
 *
 * `Addresses` è sicuro SOLO finché il closer esiste e seleziona la stessa
 * famiglia: senza, la issue resterebbe aperta per sempre. I test legano le
 * regex del generatore ai filtri/titoli dei closer e alle loro prove di recupero.
 *
 * Se questo test diventa rosso: «Closes su issue monitor-owned: il closer o il
 * prefisso del titolo non coincidono più».
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import {
  ARTICLE_HUB_LANDING_WATCHDOG_CLOSE_TITLE_RE,
  ADSENSE_HOURLY_MONITOR_CLOSE_TITLE_RE,
  BORDER_LIVE_DATA_WATCHDOG_CLOSE_TITLE_RE,
  BUILD_JOB_EMAIL_AFFINITY_CLOSE_TITLE_RE,
  CLOUD_FUNCTION_ERROR_MONITOR_CLOSE_TITLE_RE,
  CRAWLER_FAILURE_MONITOR_CLOSE_TITLE_RE,
  CRAWLER_HEALTH_MONITOR_CLOSE_TITLE_RE,
  CRAWLER_DATA_QUALITY_STALE_ACTIVE_MONITOR_CLOSE_TITLE_RE,
  DEPLOY_SKEW_MONITOR_CLOSE_TITLE_RE,
  GLOSSARIO_DEFINITIONS_MONITOR_CLOSE_TITLE_RE,
  HYDRATED_ARTICLE_PARITY_MONITOR_CLOSE_TITLE_RE,
  LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE,
  LOOP_L4_ALERT_RETURN_MONITOR_CLOSE_TITLE_RE,
  MONITOR_OWNED_CLOSE_TITLE_RE,
  PORTAL_STOP_MONITOR_CLOSE_TITLE_RE,
  PHARMACY_DATA_HEALTH_MONITOR_CLOSE_TITLE_RE,
  PLATE_AUCTION_READINESS_MONITOR_CLOSE_TITLE_RE,
  REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE,
  SEO_CTR_TEMPLATE_MONITOR_CLOSE_TITLE_RE,
  TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE,
  SOCIAL_INSTAGRAM_SETUP_MONITOR_CLOSE_TITLE_RE,
  SOCIAL_READINESS_CRASH_MONITOR_CLOSE_TITLE_RE,
  UPDATE_FUEL_PRICES_MONITOR_CLOSE_TITLE_RE,
  closingRefFor,
} from '../scripts/lib/pr-body-generator-contract.mjs';
import { CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY } from '../scripts/lib/seo-ctr-page-acceptance-identity.mjs';
import { LOOP_ISSUE_BINDINGS } from '../scripts/lib/loop-fleet-issue.mjs';
import { CORPUS_RUNNER_LABEL } from '../scripts/lib/classify-issue.mjs';
import { ISSUE_FAMILY_LABEL as REVENUE_SIGNAL_ISSUE_FAMILY_LABEL, ISSUE_TITLE as REVENUE_SIGNAL_ISSUE_TITLE } from '../scripts/lib/revenue-signals.mjs';
import { ISSUE_FAMILY_LABEL as TRACKING_HEALTH_ISSUE_FAMILY_LABEL, ISSUE_TITLE as TRACKING_HEALTH_ISSUE_TITLE } from '../scripts/lib/tracking-health.mjs';
import { ISSUE_TITLE_PREFIX as LIVE_DATA_TEST_ISSUE_TITLE_PREFIX, issueTitleFor as liveDataTestIssueTitleFor } from '../scripts/ci/report-live-data-test-files.mjs';
import { listLiveDataMonitorTests } from '../scripts/ci/live-data-test-guard.mjs';
import {
  API_ISSUE_TITLE,
  JOB_ALERT_API_ISSUE_TITLE,
  JOB_ALERT_MISSING_ISSUE_TITLE,
  MISSING_ISSUE_TITLE,
  ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE,
  ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES,
} from '../scripts/lib/orchestrator-heartbeat-issue-contract.mjs';
import {
  API_ISSUE_TITLE as MONITOR_API_ISSUE_TITLE,
  JOB_ALERT_API_ISSUE_TITLE as MONITOR_JOB_ALERT_API_ISSUE_TITLE,
  JOB_ALERT_MISSING_ISSUE_TITLE as MONITOR_JOB_ALERT_MISSING_ISSUE_TITLE,
  MISSING_ISSUE_TITLE as MONITOR_MISSING_ISSUE_TITLE,
} from '../scripts/ci/orchestrator-heartbeat.mjs';
import {
  ISSUE_TITLE_PREFIX,
  functionReconcile,
  titleFor,
} from '../scripts/cloud-function-error-issue-sync.mjs';
const crawlerFailureCloser = await import('../scripts/ci/close-recovered-failure-issues.mjs');
const { closeRecoveredPortalStops } = await import('../scripts/assisted-application/report-portal-stop.mjs');

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MONITOR_WORKFLOW = '.github/workflows/crawler-health-monitor.yml';
const REVENUE_SIGNAL_WORKFLOW = '.github/workflows/revenue-signal-monitor.yml';
const TRACKING_HEALTH_WORKFLOW = '.github/workflows/tracking-health-monitor.yml';
const ADSENSE_HOURLY_WORKFLOW = '.github/workflows/adsense-hourly-monitor.yml';
const PHARMACY_DATA_HEALTH_WORKFLOW = '.github/workflows/pharmacy-data-health-monitor.yml';
const SEO_CTR_MONITOR_SOURCE = 'scripts/monitor-seo-ctr-by-template.mjs';
type LongTitleMonitorOwner = { issueNumber: number; title: string; matcher: RegExp; path: string; openTitle?: string };
const LONG_TITLE_MONITOR_OWNERS: LongTitleMonitorOwner[] = [
  { issueNumber: 22401, title: TRACKING_HEALTH_ISSUE_TITLE, matcher: TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE, path: TRACKING_HEALTH_WORKFLOW },
  { issueNumber: 22403, title: 'Revenue AdSense: calo oltre il 20% sulla settimana precedente', matcher: ADSENSE_HOURLY_MONITOR_CLOSE_TITLE_RE, path: ADSENSE_HOURLY_WORKFLOW },
  { issueNumber: 22404, title: 'Article hub landing degraded: missing grid or stale article set', matcher: ARTICLE_HUB_LANDING_WATCHDOG_CLOSE_TITLE_RE, path: '.github/workflows/article-hub-landing-watchdog.yml' },
  { issueNumber: 22405, title: 'Border live-data degraded: stale wait-times or broken webcams', matcher: BORDER_LIVE_DATA_WATCHDOG_CLOSE_TITLE_RE, path: '.github/workflows/border-live-data-watchdog.yml' },
  { issueNumber: 22406, title: 'job_email_affinity: profilo di affinità dai clic non costruito', matcher: BUILD_JOB_EMAIL_AFFINITY_CLOSE_TITLE_RE, path: '.github/workflows/build-job-email-affinity.yml' },
  { issueNumber: 22407, title: 'Deploy skew IT+CH: moduli JS incoerenti visti da utenti reali', matcher: DEPLOY_SKEW_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/deploy-skew-monitor.yml' },
  { issueNumber: 22408, title: '[glossario-definitions] term pages shipping placeholder DefinedTerm.description', matcher: GLOSSARIO_DEFINITIONS_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/glossario-definitions-monitor.yml' },
  { issueNumber: 22409, title: 'Hydrated article parity: the hub renders articles the client does not have', matcher: HYDRATED_ARTICLE_PARITY_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/hydrated-article-parity.yml' },
  { issueNumber: 22410, title: '[pharmacy-data-health] dato farmacie degradato (copertura/freschezza/fetch/conflitti)', matcher: PHARMACY_DATA_HEALTH_MONITOR_CLOSE_TITLE_RE, path: PHARMACY_DATA_HEALTH_WORKFLOW },
  { issueNumber: 22411, title: 'Plate-auction readiness probe crashed: blocked sources unwatched', matcher: PLATE_AUCTION_READINESS_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/refresh-plate-auctions.yml' },
  { issueNumber: 22412, title: 'instagram publishing setup requires owner action — Meta identity or credentials', matcher: SOCIAL_INSTAGRAM_SETUP_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/social-publish-readiness-watch.yml', openTitle: '$CH publishing setup requires owner action — Meta identity or credentials' },
  { issueNumber: 22413, title: 'Social readiness monitor crashed: social-publish-readiness-watch failing', matcher: SOCIAL_READINESS_CRASH_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/social-publish-readiness-watch.yml' },
  { issueNumber: 22414, title: 'Dataset carburanti per cantone rifiutato (update-fuel-prices)', matcher: UPDATE_FUEL_PRICES_MONITOR_CLOSE_TITLE_RE, path: '.github/workflows/update-fuel-prices.yml' },
];
const CRAWLER_FAILURE_CLOSER_WORKFLOW = '.github/workflows/close-recovered-failure-issues.yml';
const CRAWLER_DATA_QUALITY_WORKFLOW = '.github/workflows/crawler-data-quality-audit.yml';
const PORTAL_STOP_WORKFLOW = '.github/workflows/assisted-application-agent.yml';
const ORCHESTRATOR_HEARTBEAT_SOURCE = 'scripts/ci/orchestrator-heartbeat.mjs';
const ORCHESTRATOR_HEARTBEAT_WORKFLOW = '.github/workflows/orchestrator-heartbeat.yml';

type Step = { name?: string; run?: string; if?: string; env?: Record<string, unknown>; with?: Record<string, unknown> };
type Workflow = { on?: Record<string, unknown>; jobs?: Record<string, { steps?: Step[] }> };

async function monitorWorkflow(): Promise<Workflow> {
  const raw = await fs.readFile(path.join(REPO, MONITOR_WORKFLOW), 'utf-8');
  return YAML.parse(raw) as Workflow;
}

async function monitorSteps(): Promise<Step[]> {
  const wf = await monitorWorkflow();
  return Object.values(wf.jobs ?? {}).flatMap((job) => job.steps ?? []);
}

async function crawlerFailureCloserWorkflow(): Promise<Workflow> {
  const raw = await fs.readFile(path.join(REPO, CRAWLER_FAILURE_CLOSER_WORKFLOW), 'utf-8');
  return YAML.parse(raw) as Workflow;
}

async function portalStopWorkflow(): Promise<Workflow> {
  const raw = await fs.readFile(path.join(REPO, PORTAL_STOP_WORKFLOW), 'utf-8');
  return YAML.parse(raw) as Workflow;
}

function isCrawlerMemberTarget(
  value: unknown,
): value is { kind: 'member'; slug: string; group: string; key: string } {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return candidate.kind === 'member'
    && typeof candidate.slug === 'string'
    && typeof candidate.group === 'string'
    && typeof candidate.key === 'string';
}

/** Lo step che RISOLVE le issue: chiama il creator con `--resolve`. */
function findCloser(steps: Step[]): Step | undefined {
  return steps.find((s) => /github-issue-creator\.mjs\s+--resolve/.test(s.run ?? ''));
}

/**
 * Estrae la regex del filtro jq `select(.title | test("…"))` e la decodifica
 * come stringa jq (stesso escaping di JSON), cioè la regex che jq esegue.
 */
function closerTitleRegexSource(run: string): string | null {
  const m = run.match(/select\(\s*\.title\s*\|\s*test\(\s*("(?:[^"\\]|\\.)*")\s*\)\s*\)/);
  if (!m) return null;
  return JSON.parse(m[1]) as string;
}

describe('closingRefFor sulle issue di un monitor', () => {
  const crawlerHealth = [{ name: 'crawler-health' }];

  it('usa Addresses per L4 finché il loop non chiude dopo tre outcome schedule misurati', async () => {
    const title = LOOP_ISSUE_BINDINGS.L4.loopTitles[0];
    expect(LOOP_L4_ALERT_RETURN_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 21001, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21001',
      keyword: 'Addresses',
      aggregate: false,
    });
    expect(closingRefFor({ number: 21001, title: `${title} (duplicate)`, body: '', labels: [] })?.keyword).toBe('Closes');

    const loopScript = await fs.readFile(path.join(REPO, 'scripts/ci/loop-l4-alert-return.mjs'), 'utf8');
    expect(loopScript).toContain('const LOOP_ISSUE = LOOP_ISSUE_BINDINGS.L4;');
    expect(loopScript).toContain('resolveIssueImpl({ loopId: LOOP_ID, loopTitles: [ISSUE_TITLE]');
  });

  it('usa Addresses per le issue per-file del monitor live-data, solo sul titolo/path esatto', async () => {
    const file = 'tests/crawler-regression-quality-guards.test.ts';
    const title = liveDataTestIssueTitleFor(file);
    expect(title).toBe(`${LIVE_DATA_TEST_ISSUE_TITLE_PREFIX}${file}`);
    expect(LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 22319, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #22319', keyword: 'Addresses', aggregate: false,
    });

    for (const unrelatedTitle of [
      `${title} (duplicate)`,
      'Live-data test rosso: tests/../crawler-regression-quality-guards.test.ts',
      'Live-data test rosso: scripts/crawler-regression-quality-guards.test.ts',
      'Live-data test rosso: tests/crawler-regression-quality-guards.ts',
    ]) {
      expect(LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE.test(unrelatedTitle)).toBe(false);
      expect(closingRefFor({ number: 22319, title: unrelatedTitle, body: '', labels: [] })?.keyword).toBe('Closes');
    }

    const liveDataInventory = listLiveDataMonitorTests();
    expect(liveDataInventory.length).toBeGreaterThan(0);
    expect(liveDataInventory.every((path) => LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE.test(
      liveDataTestIssueTitleFor(path),
    ))).toBe(true);
    expect(liveDataInventory.some((path) => /\.test\.(?:mts|cts)$/i.test(path))).toBe(false);
    expect(liveDataInventory.some((path) => /[A-Z]/.test(path.slice('tests/'.length, path.lastIndexOf('.test.'))))).toBe(true);

    const reporter = await fs.readFile(path.join(REPO, 'scripts/ci/report-live-data-test-files.mjs'), 'utf8');
    expect(reporter).toContain('title: issueTitleFor(file)');
    expect(reporter).toContain("if (result?.status === 'passed')");
    expect(reporter).toContain('resolveByNumber');
    const workflow = YAML.parse(await fs.readFile(path.join(REPO, '.github/workflows/live-data-gates.yml'), 'utf8')) as Workflow;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    const perFileReporter = steps.find((step) => step.run?.includes('scripts/ci/report-live-data-test-files.mjs'));
    expect(perFileReporter?.if).toContain("steps.vitest.outcome == 'success'");
    expect(perFileReporter?.if).toContain("steps.vitest.outcome == 'failure'");
  });

  it('usa Addresses solo per l’allarme stale data-quality risolto dall’audit misurato', async () => {
    const title = '[data-quality] housekeeping: record attivi non ricrawlati da 60 giorni';
    expect(CRAWLER_DATA_QUALITY_STALE_ACTIVE_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({
      number: 21738,
      title,
      body: '<!-- crawler-data-quality:active-records-stale-over-60-days -->',
      labels: [{ name: 'crawler-data-quality' }],
    })).toMatchObject({ line: 'Addresses #21738', keyword: 'Addresses', aggregate: false });

    const duplicateTitle = `${title} (duplicate)`;
    expect(CRAWLER_DATA_QUALITY_STALE_ACTIVE_MONITOR_CLOSE_TITLE_RE.test(duplicateTitle)).toBe(false);
    expect(closingRefFor({ number: 21738, title: duplicateTitle, body: '', labels: [] })?.keyword).toBe('Closes');

    const workflow = YAML.parse(
      await fs.readFile(path.join(REPO, CRAWLER_DATA_QUALITY_WORKFLOW), 'utf8'),
    ) as Workflow;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    expect(workflow.on?.schedule).toBeTruthy();
    expect(steps.some((step) => (
      step.run?.includes('scripts/ci/crawler-data-quality-candidates.mjs')
      && step.run.includes('--execute true')
    ))).toBe(true);
    const packetBuilder = steps.find((step) => step.name === 'Build bounded data-quality action packet');
    expect(packetBuilder?.env?.SOURCE_REF).toBe('${{ github.ref }}');
    expect(packetBuilder?.run).toContain('--source-ref "$SOURCE_REF"');

    const candidateSource = await fs.readFile(
      path.join(REPO, 'scripts/ci/crawler-data-quality-candidates.mjs'),
      'utf8',
    );
    expect(candidateSource).toContain(`title: '${title}'`);
    expect(candidateSource).toContain("key: 'active-records-stale-over-60-days'");
    expect(candidateSource).toContain("report?.sourceRef !== 'refs/heads/main'");
    expect(candidateSource).toContain("action.kind === 'close'");
  });

  it('usa Addresses solo per il titolo tracking esatto risolto dopo recovered', async () => {
    expect(TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE.test(TRACKING_HEALTH_ISSUE_TITLE)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(TRACKING_HEALTH_ISSUE_TITLE)).toBe(true);
    expect(closingRefFor({
      number: 21585,
      title: TRACKING_HEALTH_ISSUE_TITLE,
      body: '',
      labels: [{ name: TRACKING_HEALTH_ISSUE_FAMILY_LABEL }],
    })).toMatchObject({ line: 'Addresses #21585', keyword: 'Addresses', aggregate: false });
    expect(TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE.test(`${TRACKING_HEALTH_ISSUE_TITLE} (duplicate)`)).toBe(false);
    expect(closingRefFor({
      number: 21585,
      title: `${TRACKING_HEALTH_ISSUE_TITLE} (duplicate)`,
      body: '',
      labels: [{ name: TRACKING_HEALTH_ISSUE_FAMILY_LABEL }],
    })?.keyword).toBe('Closes');
    expect(closingRefFor({
      number: 21585,
      title: TRACKING_HEALTH_ISSUE_TITLE,
      body: '',
      labels: [],
    })).toMatchObject({ line: 'Addresses #21585', keyword: 'Addresses' });

    const workflow = YAML.parse(
      await fs.readFile(path.join(REPO, TRACKING_HEALTH_WORKFLOW), 'utf8'),
    ) as Workflow;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    const titleArg = `--title "${TRACKING_HEALTH_ISSUE_TITLE}"`;
    const opener = steps.find((step) => step.run?.includes(titleArg) && step.run.includes(`--label ${TRACKING_HEALTH_ISSUE_FAMILY_LABEL}`));
    const closer = steps.find((step) => step.run?.includes('--resolve') && step.run.includes(titleArg));
    expect(opener?.if).toContain("steps.monitor.outputs.status == 'alarm'");
    expect(closer?.if).toContain("steps.monitor.outputs.status == 'recovered'");
  });

  it('usa Addresses solo per il titolo revenue esatto risolto dopo la streak misurata', async () => {
    expect(REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE.test(REVENUE_SIGNAL_ISSUE_TITLE)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(REVENUE_SIGNAL_ISSUE_TITLE)).toBe(true);
    expect(closingRefFor({
      number: 21586,
      title: REVENUE_SIGNAL_ISSUE_TITLE,
      body: '',
      labels: [{ name: REVENUE_SIGNAL_ISSUE_FAMILY_LABEL }],
    })).toMatchObject({ line: 'Addresses #21586', keyword: 'Addresses', aggregate: false });
    expect(REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE.test(`${REVENUE_SIGNAL_ISSUE_TITLE} (duplicate)`)).toBe(false);
    expect(closingRefFor({
      number: 21586,
      title: `${REVENUE_SIGNAL_ISSUE_TITLE} (duplicate)`,
      body: '',
      labels: [{ name: REVENUE_SIGNAL_ISSUE_FAMILY_LABEL }],
    })?.keyword).toBe('Closes');
    expect(closingRefFor({
      number: 21586,
      title: REVENUE_SIGNAL_ISSUE_TITLE,
      body: '',
      labels: [],
    })).toMatchObject({ line: 'Addresses #21586', keyword: 'Addresses' });

    const workflow = YAML.parse(
      await fs.readFile(path.join(REPO, REVENUE_SIGNAL_WORKFLOW), 'utf8'),
    ) as Workflow;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    const titleArg = `--title "${REVENUE_SIGNAL_ISSUE_TITLE}"`;
    const opener = steps.find((step) => step.run?.includes(titleArg) && step.run.includes(`--label ${REVENUE_SIGNAL_ISSUE_FAMILY_LABEL}`));
    const closer = steps.find((step) => step.run?.includes('--resolve') && step.run.includes(titleArg));
    expect(opener?.if).toContain("steps.monitor.outputs.status == 'alarm'");
    expect(closer?.if).toContain("steps.monitor.outputs.status == 'recovered'");
  });

  it('usa Addresses solo per i titoli AdSense e pharmacy esatti, con opener e resolver accoppiati', async () => {
    const monitorCases = [
      {
        number: 16396,
        title: 'Revenue AdSense: calo oltre il 20% sulla settimana precedente',
        matcher: ADSENSE_HOURLY_MONITOR_CLOSE_TITLE_RE,
        workflowPath: ADSENSE_HOURLY_WORKFLOW,
      },
      {
        number: 21313,
        title: '[pharmacy-data-health] dato farmacie degradato (copertura/freschezza/fetch/conflitti)',
        matcher: PHARMACY_DATA_HEALTH_MONITOR_CLOSE_TITLE_RE,
        workflowPath: PHARMACY_DATA_HEALTH_WORKFLOW,
      },
    ];

    for (const monitorCase of monitorCases) {
      expect(monitorCase.matcher.test(monitorCase.title)).toBe(true);
      expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(monitorCase.title)).toBe(true);
      expect(monitorCase.matcher.test(`${monitorCase.title} (duplicate)`)).toBe(false);
      expect(closingRefFor({ number: monitorCase.number, title: monitorCase.title, body: '', labels: [] })).toMatchObject({
        line: `Addresses #${monitorCase.number}`,
        keyword: 'Addresses',
        aggregate: false,
      });
      expect(closingRefFor({ number: monitorCase.number, title: `${monitorCase.title} (duplicate)`, body: '', labels: [] })?.keyword).toBe('Closes');

      const workflow = YAML.parse(await fs.readFile(path.join(REPO, monitorCase.workflowPath), 'utf8')) as Workflow;
      const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
      const titleArg = `--title "${monitorCase.title}"`;
      const opener = steps.find((step) => step.run?.includes(titleArg) && !step.run.includes('--resolve'));
      const closer = steps.find((step) => step.run?.includes(titleArg) && step.run.includes('--resolve'));
      expect(opener?.run).toContain('--exact-title');
      expect(closer?.run).toContain('--exact-title');
    }
  });

  it('usa Addresses per i titoli SEO CTR del monitor e conserva il closer sulla recovery misurata', async () => {
    const title = 'SEO CTR sotto soglia: template Farmacie (directory)';
    expect(SEO_CTR_TEMPLATE_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 21249, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21249',
      keyword: 'Addresses',
      aggregate: false,
    });

    for (const unrelatedTitle of [
      'SEO CTR sotto soglia',
      'SEO CTR sotto soglia: famiglia Farmacie (directory)',
      'SEO CTR: famiglia ad alto volume non censita nel registro (farmacie)',
      'SEO CTR sotto soglia: template ',
      'SEO template Farmacie (directory)',
    ]) {
      expect(SEO_CTR_TEMPLATE_MONITOR_CLOSE_TITLE_RE.test(unrelatedTitle)).toBe(false);
      expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(unrelatedTitle)).toBe(false);
      expect(closingRefFor({ number: 21249, title: unrelatedTitle, body: '', labels: [] })?.keyword).toBe('Closes');
    }

    const source = await fs.readFile(path.join(REPO, SEO_CTR_MONITOR_SOURCE), 'utf8');
    expect(source).toContain('return `SEO CTR sotto soglia: template ${family.label}`');
    expect(source).toContain('title: ctrBelowTargetTitle(family),');
    expect(source).toContain('await resolveGithubIssue(ctrBelowTargetTitle(family), { exactTitle: true, workflow: \'SEO CTR by template\' });');
    expect(source).toContain('if (ctrFamilyRecovered({ counted, ctr, target }))');
    expect(source).toContain('else await closeRecoveredFamilyIssue(family);');
  });

  it('usa Addresses solo per #21488 con titolo e URL esatti del closer page-specifico', async () => {
    const { issueNumber, issueTitle, path: issuePath, url } = CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY;
    const issueBody = `Pagina monitorata: \`${issuePath}\``;
    expect(closingRefFor({ number: issueNumber, title: issueTitle, body: issueBody })).toMatchObject({
      line: `Addresses #${issueNumber}`,
      keyword: 'Addresses',
      aggregate: false,
    });
    expect(closingRefFor({ number: issueNumber + 1, title: issueTitle, body: issueBody })?.keyword).toBe('Closes');
    expect(closingRefFor({ number: issueNumber, title: `${issueTitle} (duplicate)`, body: issueBody })?.keyword).toBe('Closes');
    expect(closingRefFor({ number: issueNumber, title: issueTitle, body: issuePath }).keyword).toBe('Closes');
    expect(closingRefFor({ number: issueNumber, title: issueTitle, body: `\`${issuePath}child/\`` })?.keyword).toBe('Closes');

    const monitor = await fs.readFile(path.join(REPO, SEO_CTR_MONITOR_SOURCE), 'utf8');
    const acceptance = await fs.readFile(path.join(REPO, 'scripts/lib/seo-ctr-page-acceptance.mjs'), 'utf8');
    expect(monitor).toContain('resolveGithubIssueByNumber(CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.issueNumber');
    expect(monitor).toContain("queryRegex: '.*'");
    expect(monitor).toContain("process.env.GITHUB_REF === 'refs/heads/main'");
    expect(monitor).toContain('pageUrlEquals: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.url');
    expect(monitor).toContain("{ segments: ['operator'], minImpressions: MIN_PAGE_IMPRESSIONS }");
    expect(monitor).toContain('segmentFamilyRows(');
    expect(monitor).toContain('await evaluateCarTransferGrowthIssue({ state, nowIso });');
    expect(monitor).not.toContain('segmentation.segments.operator?.impressions');
    expect(acceptance).toContain('CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr');
    expect(acceptance).toContain('minimumPostMergeWindowSpanDays');
    expect(url).toContain(issuePath);
  });

  it.each(LONG_TITLE_MONITOR_OWNERS)('tratta solo il titolo monitor esatto come Addresses: $title', async (monitorOwner) => {
    const issueNumber = monitorOwner.issueNumber;
    expect(monitorOwner.matcher.test(monitorOwner.title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(monitorOwner.title)).toBe(true);
    expect(monitorOwner.matcher.test(`${monitorOwner.title} (duplicate)`)).toBe(false);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(`${monitorOwner.title} (duplicate)`)).toBe(false);
    expect(closingRefFor({ number: issueNumber, title: monitorOwner.title, body: '', labels: [] })).toMatchObject({
      line: `Addresses #${issueNumber}`,
      keyword: 'Addresses',
      aggregate: false,
    });
    expect(closingRefFor({ number: issueNumber, title: `${monitorOwner.title} (duplicate)`, body: '', labels: [] })?.keyword).toBe('Closes');

    const workflow = YAML.parse(await fs.readFile(path.join(REPO, monitorOwner.path), 'utf8')) as Workflow;
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    const openTitleArg = `--title "${monitorOwner.openTitle ?? monitorOwner.title}"`;
    const resolveTitleArg = `--title "${monitorOwner.title}"`;
    const opener = steps.find((step) => (step.run ?? '').includes(openTitleArg) && !(step.run ?? '').includes('--resolve'));
    const closer = steps.find((step) => (step.run ?? '').includes(resolveTitleArg) && (step.run ?? '').includes('--resolve'));
    expect(opener?.run).toContain('--exact-title');
    expect(closer?.run).toContain('--exact-title');
  });

  it('copre i 13 workflow title-owned che richiedono exact-title opt-in', () => {
    expect(LONG_TITLE_MONITOR_OWNERS).toHaveLength(13);
  });

  it('usa Addresses solo per i titoli esatti che il watchdog apre e risolve', async () => {
    expect(ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES).toEqual([
      MISSING_ISSUE_TITLE,
      API_ISSUE_TITLE,
      JOB_ALERT_MISSING_ISSUE_TITLE,
      JOB_ALERT_API_ISSUE_TITLE,
    ]);
    expect([
      MONITOR_MISSING_ISSUE_TITLE,
      MONITOR_API_ISSUE_TITLE,
      MONITOR_JOB_ALERT_MISSING_ISSUE_TITLE,
      MONITOR_JOB_ALERT_API_ISSUE_TITLE,
    ]).toEqual(ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES);

    for (const [index, title] of ORCHESTRATOR_HEARTBEAT_ISSUE_TITLES.entries()) {
      const issueNumber = 21730 + index;
      expect(ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
      expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
      expect(closingRefFor({ number: issueNumber, title, body: '', labels: [] })).toMatchObject({
        line: `Addresses #${issueNumber}`,
        keyword: 'Addresses',
      });
      expect(ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE.test(`${title} (duplicate)`)).toBe(false);
    }

    expect(closingRefFor({
      number: 21730,
      title: 'Orchestrator heartbeat: scheduled run missing (unrelated suffix)',
      body: '',
      labels: [],
    })?.keyword).toBe('Closes');

    const source = await fs.readFile(path.join(REPO, ORCHESTRATOR_HEARTBEAT_SOURCE), 'utf8');
    expect(source).toContain("labels: ['Bug', 'workflow-watchdog']");
    expect(source).toContain('resolveGithubIssue(missingIssueTitle');
    expect(source).toContain('resolveGithubIssue(apiIssueTitle');
    expect(source).toContain("if (report.state === 'observed' || report.state === 'running')");
    expect(source).toContain('missingIssueTitle: MISSING_ISSUE_TITLE');
    expect(source).toContain('apiIssueTitle: API_ISSUE_TITLE');
    expect(source).toContain('missingIssueTitle: JOB_ALERT_MISSING_ISSUE_TITLE');
    expect(source).toContain('apiIssueTitle: JOB_ALERT_API_ISSUE_TITLE');

    const workflow = YAML.parse(
      await fs.readFile(path.join(REPO, ORCHESTRATOR_HEARTBEAT_WORKFLOW), 'utf8'),
    ) as Workflow;
    const checkout = Object.values(workflow.jobs ?? {})
      .flatMap((job) => job.steps ?? [])
      .find((step) => step.name === 'Checkout heartbeat runtime');
    const sparsePaths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry) => entry.trim());
    expect(sparsePaths).toContain(ORCHESTRATOR_HEARTBEAT_SOURCE);
    expect(sparsePaths).toContain('scripts/lib/orchestrator-heartbeat-issue-contract.mjs');
  });

  it('emette Addresses per una issue [crawler-health]', async () => {
    const res = closingRefFor({
      number: 10945,
      title: '[crawler-health] coop-ticino: crawler unhealthy',
      body: '',
      labels: crawlerHealth,
    })!;
    expect(res.keyword).toBe('Addresses');
    expect(res.line).toBe('Addresses #10945');
    expect(res.aggregate).toBe(false);
    expect(res.reason).toMatch(/monitor/);
  });

  it('emette Addresses per il titolo prodotto dal monitor Cloud Function Errors', () => {
    const title = titleFor({ name: 'processcandidateproposalrefresh' });
    expect(CLOUD_FUNCTION_ERROR_MONITOR_CLOSE_TITLE_RE.source).toBe(`^${ISSUE_TITLE_PREFIX}`);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 21891, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21891', keyword: 'Addresses', aggregate: false,
    });

    const completeMeasurement = {
      functions: [],
      window: { hours: 24, to: '2026-12-17T08:00:00.000Z' },
      complete: true,
      minErrors: 5,
    };
    const reconcile = functionReconcile(completeMeasurement);
    expect(reconcile.confirmations).toBe(1);
    expect(reconcile.verdictFor({ title })).toMatchObject({ clean: true, complete: true });
    expect(functionReconcile({ ...completeMeasurement, complete: false })
      .verdictFor({ title })).toMatchObject({ clean: false, complete: false });
  });

  it('emette Addresses per Crawler Failure: Run <slug> e lo lega al reconciler health+ledger', async () => {
    const title = 'Crawler Failure: Run fust';
    expect(CRAWLER_FAILURE_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(CRAWLER_FAILURE_MONITOR_CLOSE_TITLE_RE.test('Crawler Failure: Run ')).toBe(false);
    expect(closingRefFor({ number: 21936, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21936', keyword: 'Addresses', aggregate: false,
    });

    const workflow = await crawlerFailureCloserWorkflow();
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    expect(workflow.on?.schedule, `${CRAWLER_FAILURE_CLOSER_WORKFLOW} deve girare in automatico`).toBeTruthy();
    expect(steps.some((step) => (step.run ?? '').includes('scripts/ci/close-recovered-failure-issues.mjs'))).toBe(true);

    const resolvedTarget = crawlerFailureCloser.crawlerSiteEvidenceTarget({ title, workflow: 'Run fust' });
    if (!isCrawlerMemberTarget(resolvedTarget)) {
      throw new Error('Expected the Fust failure issue to resolve to a member target.');
    }
    const target = resolvedTarget;
    expect(target).toMatchObject({ kind: 'member', slug: 'fust', group: '23' });
    const sinceMs = Date.parse('2026-12-17T00:00:00.000Z');
    const ledgerEntries = [{
      group: target.group,
      callerRepository: crawlerFailureCloser.CLOUD_RUN_CALLER_REPOSITORY,
      checkedAt: '2026-12-18T00:00:00.000Z',
      valid: true,
      reasons: [],
    }];
    const healthy = {
      crawlers: {
        [target.key]: { lastSuccessfulRunAt: '2026-12-18T00:00:00.000Z', status: 'healthy' },
      },
    };
    expect(crawlerFailureCloser.siteRecoveryVerdict({
      issue: { title }, target, ledgerEntries, health: healthy, sinceMs,
    })).toMatchObject({ action: 'close', reason: 'member-health-and-group-ledger' });
    expect(crawlerFailureCloser.siteRecoveryVerdict({
      issue: { title }, target, ledgerEntries,
      health: { crawlers: { [target.key]: { lastSuccessfulRunAt: '2026-12-18T00:00:00.000Z', status: 'broken' } } },
      sinceMs,
    })).toMatchObject({ action: 'keep' });
  });

  it('emette Addresses per gli alert del corpus runner e lo lega al filtro del closer', async () => {
    const title = 'Workflow Failure: Corpus backup (R2 offsite)';
    const issue = {
      number: 22403,
      title,
      body: '',
      labels: [{ name: CORPUS_RUNNER_LABEL }],
    };
    expect(closingRefFor(issue)).toMatchObject({
      line: 'Addresses #22403',
      keyword: 'Addresses',
      aggregate: false,
      reason: expect.stringContaining('runner Cloud Run esterno'),
    });
    expect(crawlerFailureCloser.isGitHubActionsFailureIssue(issue)).toBe(false);
    expect(closingRefFor({
      ...issue,
      labels: [{ name: 'Corpus-Runner' }],
    })?.keyword).toBe('Addresses');
    expect(closingRefFor({ ...issue, labels: [] })?.keyword).toBe('Addresses');
    expect(crawlerFailureCloser.isGitHubActionsFailureIssue({ ...issue, labels: [] })).toBe(true);
    expect(closingRefFor({ ...issue, title: 'Generic fixture title', labels: [] })?.keyword).toBe('Closes');
    expect(closingRefFor({
      ...issue,
      title: 'Generic fixture title',
      labels: [{ name: `${CORPUS_RUNNER_LABEL}-shadow` }],
    })?.keyword).toBe('Addresses');
  });

  it('emette Addresses per portal-stop e lega il closer alla recovery key esatta', async () => {
    const portalStopKey = 'a'.repeat(64);
    const title = `[portal-stop] [recovery-key:${portalStopKey}] adecco.example.test: pagina non superata su /quick-apply`;
    expect(PORTAL_STOP_MONITOR_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(title)).toBe(true);
    expect(closingRefFor({ number: 21893, title, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21893', keyword: 'Addresses', aggregate: false,
    });
    const legacyTitle = '[portal-stop] rcf.adecco.com: pagina non superata su /quick-apply/legacy/*';
    expect(PORTAL_STOP_MONITOR_CLOSE_TITLE_RE.test(legacyTitle)).toBe(false);
    expect(MONITOR_OWNED_CLOSE_TITLE_RE.test(legacyTitle)).toBe(false);
    expect(closingRefFor({ number: 21893, title: legacyTitle, body: '', labels: [] })).toMatchObject({
      line: 'Addresses #21893', keyword: 'Addresses', aggregate: false,
    });
    expect(closingRefFor({ number: 21894, title: '[portal-stop-unclassified] [source-key:abc] host: reason', body: '', labels: [] }))
      .toMatchObject({ line: 'Closes #21894', keyword: 'Closes', aggregate: false });

    const workflow = await portalStopWorkflow();
    const steps = Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
    expect(steps.some((step) => (step.run ?? '').includes('scripts/assisted-application/report-portal-stop.mjs'))).toBe(true);

    const prefixes: string[] = [];
    const resolutions: number[] = [];
    const consumed: unknown[] = [];
    const result = await closeRecoveredPortalStops({
      host: 'adecco.example.test', channel: 'synthetic', mode: 'submit', step: 3, stage: 'submitted', round: 2, portalStopKey,
    }, {
      orderId: 'order-123',
      findOpenIssues: async (prefix) => {
        prefixes.push(prefix);
        return [{ number: 21893, title }];
      },
      findClosedIssues: async () => [],
      readPendingRecovery: async () => ({ recovery: { key: portalStopKey, round: 2 } }),
      resolveIssueByNumber: async (number) => {
        resolutions.push(number);
        return { persisted: true };
      },
      consumeRecovery: async (value) => { consumed.push(value); return true; },
    });
    expect(result).toMatchObject({ closed: 1, lookupFailed: false, consumed: true });
    expect(prefixes).toEqual([`[portal-stop] [recovery-key:${portalStopKey}] `]);
    expect(resolutions).toEqual([21893]);
    expect(consumed).toEqual([expect.objectContaining({ key: portalStopKey, round: 2 })]);
  });

  it('lascia Closes alla stessa issue con un titolo ordinario', async () => {
    const res = closingRefFor({ number: 10945, title: 'Fix crawler Coop', body: '', labels: crawlerHealth })!;
    expect(res.keyword).toBe('Closes');
    expect(res.line).toBe('Closes #10945');
  });

  it('il prefisso conta solo in testa al titolo', async () => {
    const res = closingRefFor({
      number: 12,
      title: 'Rivedere le issue [crawler-health] aperte',
      body: '',
      labels: [],
    })!;
    expect(res.keyword).toBe('Closes');
  });

  it('un riferimento a una PR resta Closes anche con il prefisso', async () => {
    const res = closingRefFor({
      number: 10995,
      title: '[crawler-health] coop-ticino: crawler unhealthy',
      body: '',
      labels: crawlerHealth,
      pull_request: { url: 'https://example.invalid/pulls/10995' },
    })!;
    expect(res.keyword).toBe('Closes');
    expect(res.reason).toBe('pull-request-ref');
  });

  it('una follow-up aggregata resta Addresses come prima', async () => {
    const res = closingRefFor({
      number: 5834,
      title: 'follow-up(#1): 3 items deferred — x',
      body: '',
      labels: [{ name: 'follow-up' }],
    })!;
    expect(res.keyword).toBe('Addresses');
    expect(res.aggregate).toBe(true);
  });
});

describe('accoppiamento con il closer di crawler-health-monitor.yml', () => {
  it('lo step che risolve le issue esiste, gira a cron e filtra con lo stesso prefisso', async () => {
    const steps = await monitorSteps();
    const closer = findCloser(steps);
    expect(
      closer,
      `${MONITOR_WORKFLOW} non ha più uno step che chiama github-issue-creator.mjs --resolve: `
        + 'con Addresses le issue [crawler-health] resterebbero aperte per sempre. '
        + 'Ripristina il closer oppure togli il prefisso da MONITOR_OWNED_CLOSE_TITLE_RE.',
    ).toBeTruthy();

    const source = closerTitleRegexSource(closer!.run!);
    expect(
      source,
      `lo step «${closer!.name}» non seleziona più le issue con select(.title | test("…")): `
        + 'il test non può provare che chiuda le stesse issue a cui il generatore scrive Addresses.',
    ).not.toBeNull();
    expect(
      source,
      `Closes su issue [crawler-health]: il closer del monitor («${closer!.name}») `
        + 'e CRAWLER_HEALTH_MONITOR_CLOSE_TITLE_RE non selezionano più lo stesso prefisso.',
    ).toBe(CRAWLER_HEALTH_MONITOR_CLOSE_TITLE_RE.source);

    const wf = await monitorWorkflow();
    expect(
      wf.on?.schedule,
      `${MONITOR_WORKFLOW} non gira più a cron: il closer non passerebbe mai da solo.`,
    ).toBeTruthy();
  });

  it('i titoli che il monitor apre e ricostruisce per --resolve sono quelli del generatore', async () => {
    const steps = await monitorSteps();
    const closer = findCloser(steps)!;
    // Il titolo è letterale nello script: `title="[crawler-health] ${slug}: …"`.
    // Lo si rende con uno slug vero e lo si passa alla regex del generatore.
    const templatesOf = (s: Step) =>
      [...(s.run ?? '').matchAll(/title="([^"]*\$\{slug\}[^"]*)"/g)].map((m) => m[1]);
    const closerTemplates = templatesOf(closer);
    const openerTemplates = steps.filter((s) => s !== closer).flatMap(templatesOf);
    expect(closerTemplates.length, 'il closer non ricostruisce più il titolo da ${slug}').toBeGreaterThan(0);
    expect(openerTemplates.length, 'nessuno step apre più issue con un titolo da ${slug}').toBeGreaterThan(0);
    for (const tpl of [...openerTemplates, ...closerTemplates]) {
      const rendered = tpl.replace('${slug}', 'coop-ticino');
      expect(
        MONITOR_OWNED_CLOSE_TITLE_RE.test(rendered),
        `il monitor apre/risolve «${rendered}», che MONITOR_OWNED_CLOSE_TITLE_RE non riconosce: `
          + 'il fixer tornerebbe a scrivere Closes.',
      ).toBe(true);
      expect(closingRefFor({ number: 1, title: rendered, body: '', labels: [] })!.keyword).toBe('Addresses');
    }
  });
});
