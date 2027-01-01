/**
 * Guard sulla rete di sicurezza globale per i workflow rossi e dormienti.
 *
 * Perché serve. Il meccanismo che questo test copre è l'unico che vede i 158
 * file di workflow su 283 che NON hanno uno step `if: failure()`, più le due
 * classi che nessuno step interno potrà mai vedere (startup failure con zero
 * job, workflow che ha smesso di girare). Se si rompe in silenzio si torna
 * esattamente al punto di partenza — `audit-parser-quality` rosso per 438 h
 * senza che nessuno lo sappia — e il modo in cui si rompe in silenzio è sempre
 * lo stesso: il titolo esce dalla famiglia che il chiuditore centrale
 * riconosce, oppure il filtro comincia a scartare quello che doveva tenere.
 *
 * Il caso più importante è il PRIMO: l'accoppiamento apertura/chiusura non ha
 * forma di import, quindi nessun guard che segue gli import lo vede e la CI
 * resta verde mentre le issue diventano immortali. È già successo due volte in
 * questo repo (#5432, #5470), ed è la ragione per cui
 * `tests/failure-issue-closers.test.ts` esiste. Qui si pinna la stessa
 * proprietà per l'opener CENTRALE, che quel test non può vedere perché non è
 * uno step in un YAML.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import {
  isReportableRun,
  isReportableScope,
  isIntentionalFailureWorkflow,
  cronFieldValues,
  maxCronGapMinutes,
  dormancyThresholdMinutes,
  isCoveredIssueStale,
  failureSignature,
  signatureAlreadyRecorded,
  SIGNATURE_MARKER,
  SIGNATURE_MAX_LEN,
  workflowScheduleFromSource,
  workflowNameFromIssue,
  issueMatchSource,
  latestIssuePerWorkflow,
  latestDomainIssuePerWorkflow,
  domainIssueCoverage,
  latestClosedIssuePerWorkflow,
  closedFailureIssueWorkflows,
  closedIssueCoversRun,
  runBody,
  dormantBody,
  isHandledExpectedFailure,
  workflowSourceForRun,
  recoveryVerdict,
  RECOVERY_LISTING_SIZE,
  isTransientGithubApiError,
  withTransientGithubApiRetry,
} from '../scripts/ci/scan-unreported-failures.mjs';
import { TITLE_RE } from '../scripts/ci/close-recovered-failure-issues.mjs';

const TEST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const NOW = Date.now();
const since = new Date(NOW - 75 * 60_000).toISOString();
const fresh = new Date(NOW - 5 * 60_000).toISOString();

describe('letture GitHub API transitorie', () => {
  it.each([408, 425, 429, 500, 502, 503, 504])('classifica HTTP %i come transitorio', (status) => {
    const error = Object.assign(new Error(`gh: Server Error (HTTP ${status})`), { status });
    expect(isTransientGithubApiError(error)).toBe(true);
  });

  it('legge il 502 dalla stderr di gh', () => {
    expect(isTransientGithubApiError({ message: 'Command failed: gh api …', stderr: 'gh: Server Error (HTTP 502)' })).toBe(true);
  });

  it.each([
    'gh: API rate limit exceeded for user ID 123 (HTTP 403)',
    'gh: You have exceeded a secondary rate limit. Please retry later.',
    'gh: Too Many Requests',
  ])('classifica il messaggio di rate limit come transitorio anche senza HTTP 429: %s', (message) => {
    expect(isTransientGithubApiError(new Error(message))).toBe(true);
  });

  it.each([400, 401, 403, 404, 422])('non ritenta HTTP %i senza un messaggio di rate limit', (status) => {
    expect(isTransientGithubApiError(new Error(`gh: HTTP ${status}`))).toBe(false);
  });

  it('ritenta un 502 e restituisce il payload quando il tentativo successivo riesce', () => {
    let calls = 0;
    const sleeps: number[] = [];
    const result = withTransientGithubApiRetry(() => {
      calls += 1;
      if (calls < 2) throw new Error('gh: Server Error (HTTP 502)');
      return '{"jobs":[]}';
    }, { baseDelayMs: 10, sleep: (ms) => sleeps.push(ms) });

    expect(result).toBe('{"jobs":[]}');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([10]);
  });

  it('dopo il budget esaurito rilancia il 502 e mantiene il fail-closed', () => {
    let calls = 0;
    const operation = () => {
      calls += 1;
      throw new Error('gh: Server Error (HTTP 502)');
    };

    expect(() => withTransientGithubApiRetry(operation, {
      retries: 2,
      sleep: () => {},
    })).toThrow('HTTP 502');
    expect(calls).toBe(3);
  });
});

function run(over: Record<string, unknown> = {}) {
  return {
    conclusion: 'failure',
    event: 'schedule',
    head_branch: 'main',
    updated_at: fresh,
    created_at: fresh,
    workflow_name: 'sync-pharmacy-duties',
    ...over,
  };
}

describe('accoppiamento con chi CHIUDE', () => {
  // Se questo test diventa rosso NON si cambia il titolo per farlo passare: si
  // verifica che `close-recovered-failure-issues.mjs` sappia ancora chiudere la
  // famiglia. Un titolo fuori dal suo `TITLE_RE` non viene chiuso da nessuno.
  it('il titolo aperto dallo scanner ricade nella famiglia del chiuditore centrale', () => {
    for (const name of ['sync-pharmacy-duties', 'Audit Parser Quality', 'Translation Scheduler v2 (shadow)']) {
      const m = TITLE_RE.exec(`CI Failure: ${name}`);
      expect(m, `"CI Failure: ${name}" deve essere chiudibile`).not.toBeNull();
      // Il nome catturato è quello che il chiuditore ri-risolve con
      // `gh run list -w <nome>`: deve tornare identico, non troncato.
      expect(m![1]).toBe(name);
    }
  });

  it('lo stesso vale per il titolo della modalità dormienti', () => {
    const m = TITLE_RE.exec('CI Failure: seo-serp-autopilot');
    expect(m).not.toBeNull();
    expect(m![1]).toBe('seo-serp-autopilot');
  });
});

describe('dedup con issue canoniche che dichiarano il workflow nel corpo', () => {
  it('mantiene la precedenza del titolo nella famiglia centrale', () => {
    expect(workflowNameFromIssue({
      title: 'CI Failure: sync-pharmacy-duties',
      body: '**Workflow:** altro-workflow',
    })).toBe('sync-pharmacy-duties');
  });

  it('riconosce una issue di monitor con titolo di dominio', () => {
    expect(workflowNameFromIssue({
      title: '[crawler-health] clinique-generale-ste-anne: crawler unhealthy',
      body: '**Workflow:** crawler-health-monitor\n\nAutomated health check flagged a crawler.',
    })).toBe('crawler-health-monitor');
  });

  it('associa la issue giornaliera del replay portali al workflow solo col nome esatto', () => {
    // Il creator scrive `**Workflow:** <--workflow>`; il run rosso porta il `name:` del workflow.
    const daily = (workflow: string) => ({
      number: 18850,
      title: 'Portal replay giornaliero: regressione sui portali',
      updatedAt: '2026-11-15T08:20:00Z',
      body: `**Workflow:** ${workflow}\n\n<!-- portal-replay-daily -->\n## Replay giornaliero sui portali: verdetto rosso`,
    });
    const exact = latestIssuePerWorkflow([daily('Assisted application portal replay')]);
    expect(exact.get('Assisted application portal replay')).toMatchObject({ number: 18850 });
    expect(latestDomainIssuePerWorkflow([daily('Assisted application portal replay')])
      .get('Assisted application portal replay')).toMatchObject({ number: 18850 });
    // con il suffisso storico lo scanner non la vede: apriva un secondo thread (#18851)
    const suffixed = latestIssuePerWorkflow([daily('Assisted application portal replay (daily)')]);
    expect(suffixed.get('Assisted application portal replay')).toBeUndefined();
  });

  it('non deduce il workflow da testo libero', () => {
    expect(workflowNameFromIssue({
      title: 'A crawler needs attention',
      body: 'The workflow crawler-health-monitor reported a stale crawler.',
    })).toBeNull();
  });

  it('classifica il titolo della famiglia prima del campo nel corpo', () => {
    expect(issueMatchSource({
      title: 'CI Failure: sync-pharmacy-duties',
      body: '**Workflow:** altro-workflow',
    })).toBe('failure-title');
    expect(issueMatchSource({
      title: 'Content grounding: claim non verificati',
      body: '**Workflow:** sync-pharmacy-duties',
    })).toBe('workflow-field');
  });

  it('elenca separatamente la canonica di dominio per poterla citare nel thread di failure', () => {
    const domains = latestDomainIssuePerWorkflow([
      {
        number: 5661,
        title: 'Content grounding: claim non verificati',
        updatedAt: '2026-10-06T18:22:16Z',
        url: 'https://github.com/o/r/issues/5661',
        body: '**Workflow:** Sync article sitemaps, feeds and ticker from the articles API',
      },
      {
        number: 7421,
        title: 'CI Failure: Sync article sitemaps, feeds and ticker from the articles API',
        updatedAt: '2026-10-06T19:00:00Z',
        url: 'https://github.com/o/r/issues/7421',
        body: '**Workflow:** Sync article sitemaps, feeds and ticker from the articles API',
      },
    ]);
    expect(domains.get('Sync article sitemaps, feeds and ticker from the articles API')).toMatchObject({
      number: 5661,
      url: 'https://github.com/o/r/issues/5661',
    });
  });

  it('mantiene il thread failure canonico davanti a una lane di dominio aggiornata dopo', () => {
    const issues = [
      {
        number: 12670,
        title: 'Live-data test rosso: tests/slug-leak-allowlist-liveness.test.ts',
        updatedAt: '2026-10-10T11:51:57Z',
        body: '**Workflow:** live-data gates',
      },
      {
        number: 9453,
        title: 'Workflow Failure: live-data gates',
        updatedAt: '2026-10-10T11:42:33Z',
        body: '**Workflow:** live-data gates',
      },
    ];

    expect(latestIssuePerWorkflow(issues).get('live-data gates')).toEqual({
      number: 9453,
      updatedAt: '2026-10-10T11:42:33Z',
    });
    expect(latestIssuePerWorkflow([...issues].reverse()).get('live-data gates')).toEqual({
      number: 9453,
      updatedAt: '2026-10-10T11:42:33Z',
    });
  });

  it('fra issue della stessa famiglia sceglie ancora la piu recente', () => {
    const issues = [
      {
        number: 9195,
        title: 'SEO gates regression: max-bfs-depth above baseline',
        updatedAt: '2026-09-19T12:39:07Z',
        body: '**Workflow:** cathedral-seo-gates-check',
      },
      {
        number: 9194,
        title: 'SEO gates regression: previous signal',
        updatedAt: '2026-09-19T11:46:18Z',
        body: '**Workflow:** cathedral-seo-gates-check',
      },
    ];

    expect(latestIssuePerWorkflow(issues).get('cathedral-seo-gates-check')).toEqual({
      number: 9195,
      updatedAt: '2026-09-19T12:39:07Z',
    });
    expect(latestIssuePerWorkflow([...issues].reverse()).get('cathedral-seo-gates-check')).toEqual({
      number: 9195,
      updatedAt: '2026-09-19T12:39:07Z',
    });
  });

  it('conserva la chiusura piu recente di una issue di failure', () => {
    const issues = [
      {
        number: 10260,
        title: 'User-value canary: ARPU crash detected',
        closedAt: '2026-09-29T11:34:09Z',
        body: '**Workflow:** user-value-canary',
      },
      {
        number: 9000,
        title: 'CI Failure: user-value-canary',
        closedAt: '2026-09-28T12:00:00Z',
        body: '**Workflow:** user-value-canary',
      },
    ];

    expect(latestClosedIssuePerWorkflow([...issues].reverse()).get('user-value-canary')).toEqual({
      number: 10260,
      closedAt: '2026-09-29T11:34:09Z',
    });
  });

  // Run 36798138310: `gh issue list --state closed --limit 1000` su un repo con
  // più di 1.000 issue chiuse raggiungeva il cap a ogni passata, e 13 rossi
  // senza issue aperta non venivano consegnati («storico delle issue chiuse
  // illeggibile»). Lo storico che serve è quello chiuso dopo l'orizzonte, letto
  // per intero dalla REST paginata.
  it('legge per intero le issue chiuse dopo l\'orizzonte, oltre 1.000 righe, senza le PR', () => {
    const horizon = '2026-09-29T23:50:05Z';
    const filler = (n: number) => ({ number: n, title: `Altro ${n}`, closed_at: '2026-09-30T10:00:00Z', body: '' });
    const pages = Array.from({ length: 12 }, (_, p) => Array.from({ length: 100 }, (_, i) => filler(20_000 + p * 100 + i)));
    pages[11] = pages[11].slice(0, 37);
    pages[10][50] = {
      number: 10706,
      title: 'CI Failure: Rerender Article Hubs',
      closed_at: '2026-09-30T21:00:00Z',
      body: '',
    };
    pages[3][7] = { number: 10650, title: 'CI Failure: Rerender Article Hubs', closed_at: '2026-09-30T08:00:00Z', body: '', pull_request: { url: 'x' } } as never;
    const requested: number[] = [];
    const closed = closedFailureIssueWorkflows(horizon, {
      fetchPage: (page: number) => { requested.push(page); return pages[page - 1] ?? []; },
    });
    expect(requested).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(closed?.get('Rerender Article Hubs')).toEqual({ number: 10706, closedAt: '2026-09-30T21:00:00Z' });
    expect(closedIssueCoversRun(closed?.get('Rerender Article Hubs'), '2026-09-30T20:00:00Z')).toBe(true);
  });

  it('una pagina illeggibile o un listing senza fondo non provano l\'assenza della canonica', () => {
    const horizon = '2026-09-29T23:50:05Z';
    const full = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: 'x', closed_at: horizon, body: '' }));
    expect(closedFailureIssueWorkflows(horizon, { fetchPage: (page: number) => (page === 2 ? null : full) })).toBeNull();
    expect(closedFailureIssueWorkflows(horizon, { fetchPage: () => full, maxPages: 3 })).toBeNull();
    expect(closedFailureIssueWorkflows('not-a-date', { fetchPage: () => [] })).toBeNull();
    expect(closedFailureIssueWorkflows(horizon, { fetchPage: () => [] })?.size).toBe(0);
  });

  it('non usa una issue di dominio chiusa come copertura storica di un failure', () => {
    const domain = {
      number: 5661,
      title: 'Content grounding: claim non verificati',
      closed_at: '2026-09-30T21:00:00Z',
      body: '**Workflow:** sync-articles-sitemaps',
    };
    expect(closedFailureIssueWorkflows('2026-09-29T23:50:05Z', {
      fetchPage: () => [domain],
    })?.get('sync-articles-sitemaps')).toBeUndefined();
  });

  it('non riapre uno storico già coperto ma lascia passare una run nuova', () => {
    const closed = { number: 10260, closedAt: '2026-09-29T11:34:09Z' };
    expect(closedIssueCoversRun(closed, '2026-09-28T18:31:07Z')).toBe(true);
    expect(closedIssueCoversRun(closed, '2026-09-29T11:34:09Z')).toBe(false);
    expect(closedIssueCoversRun(closed, '2026-09-29T11:35:00Z')).toBe(false);
    expect(closedIssueCoversRun(closed, 'not-a-date')).toBe(false);
  });
});

describe('copertura legata allo step-verdetto del monitor', () => {
  const crashJobs = JSON.parse(fs.readFileSync(
    path.join(TEST_ROOT, 'tests/fixtures/scan-unreported-failures-domain-coverage/run-37339354134-jobs.json'),
    'utf8',
  ));
  const verdictJobs = JSON.parse(fs.readFileSync(
    path.join(TEST_ROOT, 'tests/fixtures/verdict-step-registry/run-37121059160-jobs.json'),
    'utf8',
  ));
  const domainIssue = {
    number: 5661,
    title: 'Content grounding: articoli sincronizzati con claim non verificati',
    body: '**Workflow:** Sync article sitemaps, feeds and ticker from the articles API',
    url: 'https://github.com/valerielinc-ops/frontaliere-si-o-no/issues/5661',
  };

  it('fixture reale #5661: il crash fuori dal verdetto va al thread CI standard', () => {
    const signature = failureSignature(crashJobs);
    const result = domainIssueCoverage({
      issue: domainIssue,
      workflowPath: '.github/workflows/sync-articles-sitemaps.yml',
      jobs: crashJobs,
      knownTexts: [`<!-- ${SIGNATURE_MARKER} sync — step: Pull published sitemaps -->`],
      ownerPersisted: false,
    });

    expect(signature).toBe('sync — step: Pull the article corpus');
    expect(result).toMatchObject({ action: 'failure-issue', reason: 'new-signature', signature });
  });

  it('fixture reale del monitor: il rosso sullo step-verdetto resta coperto', () => {
    const result = domainIssueCoverage({
      issue: {
        number: 11887,
        title: '[crawler-health] stellenpartner: crawler unhealthy',
        body: '**Workflow:** crawler-health-monitor',
      },
      workflowPath: '.github/workflows/crawler-health-monitor.yml',
      jobs: verdictJobs,
      knownTexts: [],
      ownerPersisted: true,
    });

    expect(result).toMatchObject({ action: 'covered', reason: 'verdict-step' });
  });

  it('invariante: una firma nuova non può essere scartata dalla copertura di dominio', () => {
    for (const scenario of [
      {
        issue: domainIssue,
        workflowPath: '.github/workflows/sync-articles-sitemaps.yml',
        jobs: crashJobs,
      },
      {
        issue: domainIssue,
        workflowPath: '.github/workflows/unknown-monitor.yml',
        jobs: {
          total_count: 1,
          jobs: [{ name: 'monitor', conclusion: 'failure', steps: [{ name: 'Run monitor', conclusion: 'failure' }] }],
        },
      },
    ]) {
      const result = domainIssueCoverage({
        ...scenario,
        knownTexts: [],
        ownerPersisted: false,
      });
      expect(result.signature).toBeTruthy();
      expect(result.action).toBe('failure-issue');
      expect(result.action).not.toBe('covered');
    }
  });

  it('dati dei job incompleti non autorizzano un duplicato', () => {
    const result = domainIssueCoverage({
      issue: domainIssue,
      workflowPath: '.github/workflows/sync-articles-sitemaps.yml',
      jobs: null,
      knownTexts: null,
      ownerPersisted: false,
    });
    expect(result).toMatchObject({ action: 'defer', reason: 'signature-undetermined' });
  });

  it('payload incompleto: solo una firma nuova autorizza la consegna', () => {
    const incompleteVerdict = {
      total_count: 1,
      jobs: [{
        name: 'check',
        conclusion: 'failure',
        steps: [
          { name: 'Fail if any crawler stale', conclusion: 'failure' },
          { name: 'Step without conclusion' },
        ],
      }],
    };
    const signature = failureSignature(incompleteVerdict);
    expect(domainIssueCoverage({
      issue: { title: '[crawler-health] x', body: '**Workflow:** crawler-health-monitor' },
      workflowPath: '.github/workflows/crawler-health-monitor.yml',
      jobs: incompleteVerdict,
      knownTexts: [`<!-- ${SIGNATURE_MARKER} ${signature} -->`],
      ownerPersisted: false,
    })).toMatchObject({ action: 'defer', reason: 'signature-not-new-and-verdict-undetermined', signature });
    expect(domainIssueCoverage({
      issue: { title: '[crawler-health] x', body: '**Workflow:** crawler-health-monitor' },
      workflowPath: '.github/workflows/crawler-health-monitor.yml',
      jobs: incompleteVerdict,
      knownTexts: [],
      ownerPersisted: false,
    })).toMatchObject({ action: 'failure-issue', signature });
  });
});

describe('isReportableRun — cosa suona l\'allarme', () => {
  it('una run schedulata fallita su main è segnalabile', () => {
    expect(isReportableRun(run(), { since, ignore: new Set() })).toBe(true);
  });

  // Il requisito duro: 1.083 run `cancelled` nella finestra 48 h misurata. Un
  // `|| cancelled()` le avrebbe trasformate tutte in allarmi. La supersessione
  // di un concurrency group NON è un guasto, e il timeout vero ha già il suo
  // proprietario in scan-job-timeouts.mjs.
  it('cancelled NON suona l\'allarme', () => {
    expect(isReportableRun(run({ conclusion: 'cancelled' }), { since, ignore: new Set() })).toBe(false);
  });

  it('nemmeno success, skipped o una run ancora in corso', () => {
    for (const conclusion of ['success', 'skipped', 'neutral', 'timed_out', null]) {
      expect(isReportableRun(run({ conclusion }), { since, ignore: new Set() })).toBe(false);
    }
  });

  it('le run di pull_request restano al ciclo di review della PR', () => {
    for (const event of ['pull_request', 'pull_request_review', 'pull_request_target']) {
      expect(isReportableRun(run({ event }), { since, ignore: new Set() })).toBe(false);
    }
  });

  // `tests.yml` è il caso misurato: 59 run rosse non-PR in 48 h, 52 su branch di
  // feature del fleet di agenti e 7 su main. Le 7 sono guasti di questo repo.
  it('un push su un branch di feature non è un guasto del repo, su main sì', () => {
    expect(isReportableRun(run({ event: 'push', head_branch: 'fix/issue-8412' }), { since, ignore: new Set() })).toBe(false);
    expect(isReportableRun(run({ event: 'push', head_branch: 'main' }), { since, ignore: new Set() })).toBe(true);
  });

  it('una run schedulata è segnalabile anche fuori da main (il cron gira dove gira)', () => {
    expect(isReportableRun(run({ event: 'schedule', head_branch: 'release' }), { since, ignore: new Set() })).toBe(true);
  });

  it('fuori dalla finestra di lookback non si riapre la stessa condizione', () => {
    expect(isReportableRun(run({ updated_at: new Date(NOW - 10 * 3600_000).toISOString() }), { since, ignore: new Set() })).toBe(false);
  });

  it('IGNORE_WORKFLOWS esclude per nome', () => {
    expect(isReportableRun(run(), { since, ignore: new Set(['sync-pharmacy-duties']) })).toBe(false);
  });

  it('non riporta il rosso intenzionale di Quality alerts', () => {
    expect(isIntentionalFailureWorkflow({
      workflow_name: 'Quality alerts',
      workflow_path: '.github/workflows/quality-alerts.yml',
    })).toBe(true);
    expect(isReportableRun(run({
      workflow_name: 'Quality alerts',
      workflow_path: '.github/workflows/quality-alerts.yml',
    }), { since, ignore: new Set() })).toBe(false);
  });

  it('riconosce il contratto per path anche se il nome è cambiato', () => {
    expect(isIntentionalFailureWorkflow({
      workflow_name: 'Renamed quality signal',
      workflow_path: '.github/workflows/quality-alerts.yml',
    })).toBe(true);
  });

  it('non riporta il rosso atteso della misura full-suite dispatch', () => {
    const fullSuite = run({
      workflow_name: 'full-suite dispatch',
      workflow_path: '.github/workflows/full-suite-dispatch.yml',
    });
    expect(isIntentionalFailureWorkflow(fullSuite)).toBe(true);
    expect(isReportableRun(fullSuite, { since, ignore: new Set() })).toBe(false);
  });

  it('mantiene il fallback sul nome per la misura full-suite senza path', () => {
    expect(isIntentionalFailureWorkflow({
      workflow_name: 'full-suite dispatch',
      workflow_path: null,
    })).toBe(true);
  });

  it('non nasconde un normale workflow che fallisce', () => {
    expect(isIntentionalFailureWorkflow({
      workflow_name: 'Quality alerts copy',
      workflow_path: '.github/workflows/quality-alerts-copy.yml',
    })).toBe(false);
    expect(isReportableRun(run({
      workflow_name: 'Quality alerts copy',
      workflow_path: '.github/workflows/quality-alerts-copy.yml',
    }), { since, ignore: new Set() })).toBe(true);
  });
});

describe('startup failure con ZERO job', () => {
  // Run 35343423193 di sync-pharmacy-duties, 2026-09-18T12:12:13Z:
  // `conclusion: failure`, `jobs.total_count: 0`, nessun check-run. Nessuno step
  // `if: failure()` poteva partire, quindi è il caso che giustifica per intero
  // una scansione centrale.
  const zeroJobRun = {
    id: 35343423193,
    event: 'schedule',
    head_branch: 'main',
    created_at: '2026-09-18T12:12:13Z',
    updated_at: '2026-09-18T12:12:20Z',
    html_url: 'https://github.com/o/r/actions/runs/35343423193',
  };

  it('resta segnalabile: il filtro non richiede job falliti', () => {
    expect(isReportableRun({ ...zeroJobRun, conclusion: 'failure', workflow_name: 'x' }, { since: null, ignore: new Set() })).toBe(true);
  });

  it('il corpo lo NOMINA invece di dire "nessun job fallito"', () => {
    const body = runBody({ run: zeroJobRun, workflowName: 'sync-pharmacy-duties', jobs: { total_count: 0, jobs: [] } });
    expect(body).toContain('Startup failure: zero job');
    expect(body).toContain('jobs.total_count: 0');
    expect(body).toContain(zeroJobRun.html_url);
  });

  it('con job falliti riporta job e step, non il ramo startup', () => {
    const body = runBody({
      run: zeroJobRun,
      workflowName: 'audit-parser-quality',
      jobs: {
        total_count: 2,
        jobs: [
          { name: 'audit', conclusion: 'failure', html_url: 'https://x/1', steps: [{ name: 'Run audit', conclusion: 'failure' }] },
          { name: 'ok', conclusion: 'success', html_url: 'https://x/2', steps: [] },
        ],
      },
    });
    expect(body).not.toContain('Startup failure');
    expect(body).toContain('`audit`');
    expect(body).toContain('Run audit');
    expect(body).not.toContain('`ok`');
  });
});

describe('cadenza dichiarata dal cron', () => {
  it('un campo illeggibile rende null e non "ogni minuto"', () => {
    // null è load-bearing: un campo che non si sa leggere non deve diventare né
    // «gira sempre» né «non gira mai», o si apre una issue su una cadenza
    // inventata. Chi chiama salta il workflow e lo dice.
    expect(cronFieldValues('nonsense', 0, 59)).toBeNull();
    expect(cronFieldValues('99', 0, 59)).toBeNull();
    expect(maxCronGapMinutes(['not a cron'])).toBeNull();
    expect(maxCronGapMinutes([])).toBeNull();
  });

  it('liste, range e step si espandono', () => {
    expect([...cronFieldValues('*/15', 0, 59)!]).toEqual([0, 15, 30, 45]);
    expect([...cronFieldValues('1,3', 0, 59)!]).toEqual([1, 3]);
    expect([...cronFieldValues('2-5', 0, 59)!]).toEqual([2, 3, 4, 5]);
  });

  it('misura l\'intervallo massimo fra due esecuzioni', () => {
    expect(maxCronGapMinutes(['17 * * * *'])).toBe(60); // orario
    expect(maxCronGapMinutes(['9,39 * * * *'])).toBe(30); // ogni 30 min
    expect(maxCronGapMinutes(['40 6 * * *'])).toBe(1440); // giornaliero
    expect(maxCronGapMinutes(['0 6,18 * * *'])).toBe(720); // due volte al giorno
    expect(maxCronGapMinutes(['0 */6 * * *'])).toBe(360); // ogni 6 ore
    expect(maxCronGapMinutes(['0 5 * * 1'])).toBe(10080); // settimanale
    expect(maxCronGapMinutes(['0 5 * * MON'])).toBe(10080); // nome del giorno
    expect(maxCronGapMinutes(['0 3 1 * *'])).toBe(44640); // mensile: 31 giorni
  });

  it('misura il vuoto annuale quando il cron è concentrato in un mese', () => {
    for (const month of [1, 12]) {
      expect(maxCronGapMinutes([`40 7 * ${month} *`])).toBe(335 * 1440);
    }
    const januaryGap = maxCronGapMinutes(['40 7 * 1 *'])!;
    expect(dormancyThresholdMinutes(januaryGap)).toBe(3 * 335 * 1440);
  });

  it('misura il vuoto tra fine gennaio e fine marzo per giorni mensili combinati', () => {
    expect(maxCronGapMinutes(['0 3 30,31 * *'])).toBe(58 * 1440);
  });

  it('l\'unione di piu\' cron stringe l\'intervallo, non lo allarga', () => {
    expect(maxCronGapMinutes(['0 6 * * *', '0 18 * * *'])).toBe(720);
  });

  // Il moltiplicatore di grazia è 3 perché il cron di GitHub salta e ritarda.
  // Il fatto che conta: i 55 workflow con ultima run oltre 48 h misurati il
  // 2026-09-18 erano TUTTI settimanali e legittimi, e non devono suonare.
  it('un settimanale legittimo fermo da 10 giorni resta sotto la soglia di grazia', () => {
    const weekly = maxCronGapMinutes(['0 5 * * 1'])!;
    expect(10 * 1440).toBeLessThan(dormancyThresholdMinutes(weekly));
    expect(22 * 1440).toBeGreaterThan(dormancyThresholdMinutes(weekly));
  });
});

describe('soglia di dormienza — il pavimento assoluto', () => {
  // Regressione misurata: senza pavimento, il dry-run sul repo vero segnalava 8
  // workflow VIVI fermi da 1-3 h, perché per una cadenza di 20 min «tre cadenze
  // mancate» è un'ora — e un'ora di ritardo qui è normale.
  it('una cadenza corta non suona dopo un\'ora: sotto 24 h non è dormienza', () => {
    const every20min = maxCronGapMinutes(['*/20 * * * *'])!;
    expect(every20min * 3).toBe(60); // ciò che diceva la versione senza pavimento
    expect(dormancyThresholdMinutes(every20min)).toBe(24 * 60);
    expect(3 * 60).toBeLessThan(dormancyThresholdMinutes(every20min));
  });

  it('un orario deve aver mancato 24 esecuzioni, non 3', () => {
    expect(dormancyThresholdMinutes(maxCronGapMinutes(['47 * * * *'])!)).toBe(24 * 60);
  });

  it('oltre il pavimento comanda la cadenza: settimanale a 21 giorni, mensile a 93', () => {
    expect(dormancyThresholdMinutes(maxCronGapMinutes(['0 5 * * 1'])!)).toBe(21 * 1440);
    expect(dormancyThresholdMinutes(maxCronGapMinutes(['0 3 1 * *'])!)).toBe(3 * 44640);
  });

  // I 31 workflow dormienti misurati stanno fra 13 e 114 giorni. A cadenza
  // oraria e giornaliera suonano già a 13 giorni; un SETTIMANALE no, e non deve:
  // 13 giorni sono meno di tre cadenze, ed è lo stesso motivo per cui i 55
  // workflow fermi da oltre 48 h erano tutti settimanali legittimi. Il caso
  // limite del settimanale è il più lento del parco insieme al mensile.
  it('un dormiente da 13 giorni suona a cadenza oraria e giornaliera', () => {
    for (const cron of ['47 * * * *', '40 6 * * *']) {
      expect(13 * 1440).toBeGreaterThan(dormancyThresholdMinutes(maxCronGapMinutes([cron])!));
    }
  });

  it('un settimanale suona a 21 giorni e un mensile a 93, non prima', () => {
    const weekly = dormancyThresholdMinutes(maxCronGapMinutes(['0 5 * * 1'])!);
    expect(13 * 1440).toBeLessThan(weekly);
    expect(114 * 1440).toBeGreaterThan(weekly);
    expect(114 * 1440).toBeGreaterThan(dormancyThresholdMinutes(maxCronGapMinutes(['0 3 1 * *'])!));
  });
});

describe('«issue aperta» non significa «allarme vivo»', () => {
  // Caso misurato sul campo: `rerender-article-hubs` con 9 run rosse che
  // deduplicavano su #6650, aperta il 2026-08-27 e parcheggiata `needs-human`.
  // L'allarme esisteva e non allarmava: trattare «aperta» come «coperta»
  // riprodurrebbe lo stesso silenzio un livello più in là.
  it('una issue toccata di recente non viene disturbata', () => {
    const now = Date.parse('2026-09-18T18:00:00Z');
    expect(isCoveredIssueStale('2026-09-18T15:00:00Z', now)).toBe(false);
    expect(isCoveredIssueStale('2026-09-17T19:00:00Z', now)).toBe(false);
  });

  it('una issue parcheggiata da settimane è silenzio, e la ricorrenza va registrata', () => {
    const now = Date.parse('2026-09-18T18:00:00Z');
    expect(isCoveredIssueStale('2026-08-27T10:00:00Z', now)).toBe(true);
  });

  it('una data illeggibile conta come silenzio, non come freschezza', () => {
    // Fail-safe nel verso giusto: meglio un commento in piu' che il silenzio.
    expect(isCoveredIssueStale(null)).toBe(true);
    expect(isCoveredIssueStale(undefined)).toBe(true);
    expect(isCoveredIssueStale('non-una-data')).toBe(true);
  });

  it('la soglia è configurabile e il confine è esattamente 24 h', () => {
    const now = Date.parse('2026-09-18T18:00:00Z');
    expect(isCoveredIssueStale('2026-09-17T17:59:00Z', now)).toBe(true);
    expect(isCoveredIssueStale('2026-09-17T18:01:00Z', now)).toBe(false);
    expect(isCoveredIssueStale('2026-09-18T16:00:00Z', now, 1)).toBe(true);
  });
});

describe('cadenze rare: il cron non si scarta in silenzio', () => {
  // Difetto trovato in review: con una finestra fissa di 70 giorni un cron
  // mensile sul giorno 29/30/31 aveva UNA sola occorrenza (febbraio quei giorni
  // non li ha), cadeva nel ramo `fires.length < 2` e quel workflow restava fuori
  // dal controllo di dormienza.
  it('un mensile sul 29, 30 o 31 viene misurato invece di essere scartato', () => {
    for (const day of [29, 30, 31]) {
      const gap = maxCronGapMinutes([`0 3 ${day} * *`]);
      expect(gap, `giorno ${day} deve avere una cadenza misurabile`).not.toBeNull();
      // Il salto vero comprende febbraio, quindi e' piu' di un mese.
      expect(gap!).toBeGreaterThan(44640);
    }
  });

  it('una cadenza da 4 anni resta null: dichiarata, non inventata', () => {
    expect(maxCronGapMinutes(['0 3 29 2 *'])).toBeNull();
  });

  it('una cadenza corta non paga la finestra lunga', () => {
    const t0 = Date.now();
    for (let i = 0; i < 20; i += 1) maxCronGapMinutes(['47 * * * *']);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('lettura del cron dal file di workflow', () => {
  it('prende name e cron dichiarati, ignorando i commenti', () => {
    const { name, crons } = workflowScheduleFromSource([
      'name: my-workflow # con commento',
      'on:',
      '  schedule:',
      "    - cron: '47 * * * *'",
      "    - cron: '52 5 * * *' # giornaliero",
      'jobs:',
      '  scan:',
      '    steps: []',
    ].join('\n'));
    expect(name).toBe('my-workflow');
    expect(crons).toEqual(['47 * * * *', '52 5 * * *']);
  });

  it('un workflow senza schedule non ha cron', () => {
    expect(workflowScheduleFromSource('name: x\non:\n  workflow_dispatch:\njobs: {}').crons).toEqual([]);
  });

  // Difetto trovato in review: la versione precedente troncava al primo `jobs:`
  // testuale per restare dentro `on:`. In YAML l'ordine delle chiavi è libero,
  // quindi un workflow che dichiara `jobs:` PRIMA di `on:` rendeva zero cron e
  // usciva in silenzio dal controllo di dormienza — non sorvegliato, e
  // indistinguibile da un workflow senza cadenza.
  it('trova il cron anche se `jobs:` è dichiarato PRIMA di `on:`', () => {
    const { name, crons } = workflowScheduleFromSource([
      'name: ordine-invertito',
      'jobs:',
      '  scan:',
      '    runs-on: ubuntu-latest',
      '    steps: []',
      'on:',
      '  schedule:',
      "    - cron: '0 5 * * 1'",
    ].join('\n'));
    expect(name).toBe('ordine-invertito');
    expect(crons).toEqual(['0 5 * * 1']);
  });

  it('una riga di cron commentata non conta come cadenza', () => {
    const { crons } = workflowScheduleFromSource([
      'name: x',
      'on:',
      '  schedule:',
      "    # - cron: '0 3 * * *'   disattivato",
      "    - cron: '0 5 * * *'",
    ].join('\n'));
    expect(crons).toEqual(['0 5 * * *']);
  });
});

describe('il perimetro è UNO: il rientro si misura dove si misura il rosso', () => {
  // Difetto trovato in review sul guard di rientro: confrontava il rosso di
  // `main` con «l'ultima run completata» qualunque fosse, quindi una run verde
  // su un branch di feature o su una PR — la maggioranza qui, 610 su 930 in
  // 48 h — veniva letta come guarigione e SOPPRIMEVA il rosso di `main`.
  // `isReportableScope` è la sola definizione di perimetro, usata da entrambi i
  // lati: due predicati che non si parlano sono già stati un difetto qui.
  it('un verde su branch di feature NON è nel perimetro, quindi non può guarire main', () => {
    expect(isReportableScope({ event: 'push', head_branch: 'fix/issue-1', conclusion: 'success' })).toBe(false);
    expect(isReportableScope({ event: 'pull_request', head_branch: 'main', conclusion: 'success' })).toBe(false);
  });

  it('un verde su main o da schedule è nel perimetro e può guarire', () => {
    expect(isReportableScope({ event: 'push', head_branch: 'main', conclusion: 'success' })).toBe(true);
    expect(isReportableScope({ event: 'schedule', head_branch: 'whatever', conclusion: 'success' })).toBe(true);
  });

  it('il perimetro non guarda l\'esito: vale identico per un rosso e per un verde', () => {
    const scope = { event: 'schedule', head_branch: 'main' };
    expect(isReportableScope({ ...scope, conclusion: 'failure' }))
      .toBe(isReportableScope({ ...scope, conclusion: 'success' }));
  });

  it('isReportableRun e isReportableScope concordano sul perimetro', () => {
    // Se un giorno divergessero, il rosso selezionato e il verde che lo chiude
    // parlerebbero di due popolazioni diverse: e' esattamente il difetto.
    for (const ev of ['schedule', 'push', 'pull_request', 'workflow_dispatch']) {
      for (const br of ['main', 'fix/x']) {
        const r = { conclusion: 'failure', event: ev, head_branch: br, updated_at: fresh, workflow_name: 'x' };
        expect(isReportableRun(r, { since: null, ignore: new Set() }))
          .toBe(isReportableScope(r, { ignore: new Set() }));
      }
    }
  });

  it('IGNORE vale su entrambi i lati del perimetro', () => {
    expect(isReportableScope({ event: 'schedule', head_branch: 'main', workflow_name: 'x' }, { ignore: new Set(['x']) })).toBe(false);
  });
});

describe('corpo della issue: job illeggibili vs nessun job fallito', () => {
  const run = {
    id: 1, event: 'schedule', head_branch: 'main',
    created_at: '2026-09-18T12:00:00Z', updated_at: '2026-09-18T12:01:00Z',
    html_url: 'https://github.com/o/r/actions/runs/1',
  };

  it('una lettura dei job fallita NON si spaccia per «nessun job fallito»', () => {
    const body = runBody({ run, workflowName: 'x', jobs: null, jobsReadable: false });
    expect(body).toContain('lettura dei job NON riuscita');
    expect(body).not.toContain('fallimento a livello di run');
  });

  it('job leggibili senza fallimenti restano il caso «a livello di run»', () => {
    const body = runBody({ run, workflowName: 'x', jobs: { total_count: 2, jobs: [] }, jobsReadable: true });
    expect(body).toContain('fallimento a livello di run');
    expect(body).not.toContain('lettura dei job NON riuscita');
  });
});

describe('failure atteso già trattato dal monitor', () => {
  const workflowSource = fs.readFileSync(
    path.join(process.cwd(), '.github', 'workflows', 'crawler-health-monitor.yml'),
    'utf8',
  );

  function jobs(overrides: Record<string, unknown> = {}) {
    return {
      total_count: 1,
      jobs: [{
        name: 'check',
        conclusion: 'failure',
        steps: [
          { name: 'Open issues for stale crawlers', conclusion: 'success' },
          { name: 'Fail if any crawler stale', conclusion: 'failure' },
          { name: 'Report unexpected failure to GitHub Issues', conclusion: 'skipped' },
        ],
        ...overrides,
      }],
    };
  }

  it('non apre una CI Failure quando il failgate è l’unico rosso e il reporter interno è skipped', () => {
    expect(isHandledExpectedFailure({ source: workflowSource, jobs: jobs() })).toBe(true);
  });

  it('resta fail-closed se l’opener della issue per-crawler fallisce', () => {
    expect(isHandledExpectedFailure({
      source: workflowSource,
      jobs: jobs({
        steps: [
          { name: 'Open issues for stale crawlers', conclusion: 'failure' },
          { name: 'Fail if any crawler stale', conclusion: 'failure' },
          { name: 'Report unexpected failure to GitHub Issues', conclusion: 'skipped' },
        ],
      }),
    })).toBe(false);
  });

  it('resta fail-closed se un altro step fallisce o i job sono illeggibili', () => {
    expect(isHandledExpectedFailure({
      source: workflowSource,
      jobs: jobs({
        steps: [
          { name: 'Open issues for stale crawlers', conclusion: 'success' },
          { name: 'Commit updated health state', conclusion: 'failure' },
          { name: 'Fail if any crawler stale', conclusion: 'failure' },
          { name: 'Report unexpected failure to GitHub Issues', conclusion: 'skipped' },
        ],
      }),
    })).toBe(false);
    expect(isHandledExpectedFailure({ source: workflowSource, jobs: null })).toBe(false);
  });

  it('non sopprime un reporter eseguito per un crash fuori dal failgate', () => {
    expect(isHandledExpectedFailure({
      source: workflowSource,
      jobs: jobs({
        steps: [
          { name: 'Open issues for stale crawlers', conclusion: 'success' },
          { name: 'Fail if any crawler stale', conclusion: 'skipped' },
          { name: 'Report unexpected failure to GitHub Issues', conclusion: 'success' },
        ],
      }),
    })).toBe(false);
  });

  it('usa il workflow al head_sha della run, non quello corrente', () => {
    const currentSource = workflowSource;
    const historicalSource = currentSource.replace(/\bid:\s*failgate\b/, 'id: historical-gate');
    const headSha = 'a'.repeat(40);
    const repo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY || '{owner}/{repo}';
    const read = vi.fn(() => Buffer.from(historicalSource, 'utf8').toString('base64'));
    const resolved = workflowSourceForRun({
      workflowPath: '.github/workflows/crawler-health-monitor.yml',
      head_sha: headSha,
    }, { read });

    expect(resolved).toBe(historicalSource);
    expect(isHandledExpectedFailure({ source: currentSource, jobs: jobs() })).toBe(true);
    expect(isHandledExpectedFailure({ source: resolved, jobs: jobs() })).toBe(false);
    expect(read).toHaveBeenCalledWith([
      'api', '-X', 'GET',
      `repos/${repo}/contents/.github/workflows/crawler-health-monitor.yml?ref=${headSha}`,
      '--jq', '.content // empty',
    ], { allowFailure: true });
  });
});

describe('failure video già consegnato dal reporter di dominio', () => {
  const workflowPath = '.github/workflows/social-video-publish.yml';
  const workflowSource = fs.readFileSync(path.join(process.cwd(), workflowPath), 'utf8');
  const jobs = (steps: Array<{ name: string; conclusion: string }>) => ({
    total_count: 1,
    jobs: [{
      name: 'publish',
      conclusion: 'failure',
      steps,
    }],
  });
  const reportedFailureSteps = [
    { name: 'Process YouTube Shorts', conclusion: 'success' },
    { name: 'Report failed video publication', conclusion: 'success' },
    { name: 'Fail if a video channel could not complete', conclusion: 'failure' },
  ];

  it('riconosce il solo failgate quando il reporter di dominio è riuscito', () => {
    expect(isHandledExpectedFailure({
      workflowPath,
      source: workflowSource,
      jobs: jobs(reportedFailureSteps),
    })).toBe(true);
  });

  it('resta fail-closed se il reporter fallisce, viene saltato o fallisce un altro step', () => {
    for (const steps of [
      reportedFailureSteps.map((step) => step.name === 'Report failed video publication'
        ? { ...step, conclusion: 'failure' }
        : step),
      reportedFailureSteps.map((step) => step.name === 'Report failed video publication'
        ? { ...step, conclusion: 'skipped' }
        : step),
      [...reportedFailureSteps, { name: 'Persist posted ledgers', conclusion: 'failure' }],
    ]) {
      expect(isHandledExpectedFailure({ workflowPath, source: workflowSource, jobs: jobs(steps) })).toBe(false);
    }
  });

  it('richiede il percorso social esatto, il failgate e il reporter collegato', () => {
    expect(isHandledExpectedFailure({ source: workflowSource, jobs: jobs(reportedFailureSteps) })).toBe(false);
    expect(isHandledExpectedFailure({
      workflowPath: '.github/workflows/other.yml',
      source: workflowSource,
      jobs: jobs(reportedFailureSteps),
    })).toBe(false);
    expect(isHandledExpectedFailure({
      workflowPath,
      source: workflowSource.replace('Report failed video publication', 'Report channel issue'),
      jobs: jobs(reportedFailureSteps),
    })).toBe(false);
  });
});

describe('la finestra di lookback non è tarata sulla cadenza del cron', () => {
  // Difetto da NON ereditare dal gemello del corpus (#1569): lookback di 40 min
  // contro un cron strozzato da GitHub a 3,4-5,2 h, due fallimenti mancati per
  // 79 secondi e per 70,6 minuti. La finestra deve coprire un ritardo di ore.
  it('la finestra copre un cron strozzato a 5,2 ore', () => {
    const lookbackMinutes = 24 * 60;
    expect(lookbackMinutes).toBeGreaterThan(5.2 * 60);
    // e anche il caso peggiore osservato di una passata saltata del tutto
    expect(lookbackMinutes).toBeGreaterThan(2 * 5.2 * 60);
  });

  it('una run rossa di 20 ore fa resta dentro la finestra', () => {
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const twentyHoursAgo = new Date(Date.now() - 20 * 3600_000).toISOString();
    expect(isReportableRun(
      { conclusion: 'failure', event: 'schedule', head_branch: 'main', updated_at: twentyHoursAgo, workflow_name: 'x' },
      { since, ignore: new Set() },
    )).toBe(true);
  });
});

describe('corpo della issue di dormienza', () => {
  it('dice perché nessun failure() poteva accorgersene', () => {
    const body = dormantBody({
      workflowName: 'seo-serp-autopilot',
      crons: ['0 5 * * 1'],
      gapMinutes: 10080,
      lastRunAt: '2026-08-01T05:00:00Z',
      thresholdHours: 504,
    });
    expect(body).toContain('ha smesso di girare');
    expect(body).toContain('0 5 * * 1');
    expect(body).toContain('2026-08-01T05:00:00Z');
    expect(body).toContain('non FALLISCE');
  });

  it('dichiara l\'assenza di run invece di lasciare un campo vuoto', () => {
    const body = dormantBody({
      workflowName: 'x', crons: ['0 5 * * 1'], gapMinutes: 10080, lastRunAt: null, thresholdHours: 504,
    });
    expect(body).toContain('nessuna run registrata');
  });
});

describe('«issue aperta e attiva» non significa «questo guasto è già segnalato» (2026-09-19)', () => {
  /**
   * Il guasto reale, ricostruito dai dati. `isCoveredIssueStale` misura se una
   * ISSUE è ferma; non misura se il GUASTO è ancora quello. La issue #9247 —
   * aperta da questo stesso scanner l'11:46Z del 19/09 per un rosso del 18/09
   * in `build-locale`, poi etichettata `needs-human` e tenuta calda dal triage
   * — ha fatto passare per «già segnalato» un guasto ENTRATO alle 20:54Z, in
   * un job diverso e a monte del build. Dieci ore e ventiquattro minuti, 78
   * run rosse, zero commenti, scanner verde a ogni passata oraria.
   */
  const INCIDENTE = {
    total_count: 6,
    jobs: [
      { name: 'validate production promotion trigger', conclusion: 'success', steps: [] },
      {
        name: 'approve production promotion',
        conclusion: 'failure',
        steps: [
          { name: 'Checkout promotion gate', conclusion: 'success' },
          { name: 'Verify required reviewers and environment attestation', conclusion: 'failure' },
        ],
      },
      { name: 'build-locale', conclusion: 'skipped', steps: [] },
    ],
  };
  /** Quello che #9247 descrive davvero: tre gambe di matrice, un solo guasto. */
  const VECCHIO = {
    total_count: 6,
    jobs: ['fr', 'en', 'de'].map((l) => ({
      name: `build-locale (${l})`,
      conclusion: 'failure',
      steps: [{ name: `Build (BUILD_LOCALE=${l})`, conclusion: 'failure' }],
    })),
  };

  it('le gambe di una matrice collassano in UNA firma', () => {
    // Altrimenti la firma cambierebbe a ogni combinazione di locali caduti, e
    // ogni passata oraria leggerebbe «guasto nuovo»: la valanga, non l'allarme.
    expect(failureSignature(VECCHIO)).toBe('build-locale — step: Build');
  });

  it('nomina il job e lo step veri del guasto del 19/09', () => {
    expect(failureSignature(INCIDENTE))
      .toBe('approve production promotion — step: Verify required reviewers and environment attestation');
  });

  it('LA RIPARAZIONE: la firma del 19/09 è nuova per il thread di #9247', () => {
    const thread = [`corpo di #9247 …\n<!-- ${SIGNATURE_MARKER} ${failureSignature(VECCHIO)} -->`];
    expect(signatureAlreadyRecorded(thread, failureSignature(VECCHIO)!)).toBe(true);
    // Questa riga è tutta la differenza fra dieci ore di silenzio e un commento.
    expect(signatureAlreadyRecorded(thread, failureSignature(INCIDENTE)!)).toBe(false);
  });

  it('una firma già registrata resta silenziosa: nessun commento per passata', () => {
    const thread = ['x', `<!-- ${SIGNATURE_MARKER} ${failureSignature(INCIDENTE)} -->`];
    expect(signatureAlreadyRecorded(thread, failureSignature(INCIDENTE)!)).toBe(true);
  });

  it('richiede il marker delimitato e non confonde prefissi o suffissi', () => {
    const shorter = 'same-job — step: Build';
    const longer = 'same-job — step: Build and verify';
    const markerFor = (signature: string) => `<!-- ${SIGNATURE_MARKER} ${signature} -->`;

    expect(signatureAlreadyRecorded([markerFor(longer)], shorter)).toBe(false);
    expect(signatureAlreadyRecorded([markerFor(shorter)], longer)).toBe(false);
    expect(signatureAlreadyRecorded([markerFor(shorter)], shorter)).toBe(true);
    expect(signatureAlreadyRecorded([markerFor(longer)], longer)).toBe(true);
  });

  it('il marker non si confonde col testo libero della issue', () => {
    // Un body riscritto a mano che CITA il job non deve valere come
    // registrazione: il marker lo scrive questo file e lo legge questo file.
    expect(signatureAlreadyRecorded(
      ['ho guardato `approve production promotion` e mi sembra a posto'],
      failureSignature(INCIDENTE)!,
    )).toBe(false);
  });

  it('job illeggibili → nessuna firma, quindi nessuna novità affermata', () => {
    // In dubbio si TACE sulla novità (la staleness resta la rete sotto a 24 h):
    // affermarla a ogni passata oraria sarebbe un commento all'ora.
    expect(failureSignature(null)).toBeNull();
    expect(failureSignature({ total_count: 3, jobs: [] })).toBeNull();
    expect(signatureAlreadyRecorded([], '')).toBe(true);
  });

  it('uno startup failure ha una firma propria, perché è una condizione distinta', () => {
    expect(failureSignature({ total_count: 0, jobs: [] })).toBe('startup-failure: zero job');
  });

  it('una run `cancelled` non arriva mai fin qui', () => {
    // La firma «zero job» non può nascere da una cancellazione di coda: il
    // perimetro scarta tutto ciò che non è `conclusion: failure` prima.
    expect(isReportableRun(
      { conclusion: 'cancelled', event: 'push', head_branch: 'main', updated_at: new Date().toISOString() },
      { since: new Date(Date.now() - 3600_000).toISOString() },
    )).toBe(false);
  });
});

describe('la firma resta iniettiva anche quando è troppo lunga per essere leggibile', () => {
  const manyJobs = (n: number) => ({
    total_count: n,
    jobs: Array.from({ length: n }, (_, i) => ({
      name: `job-numero-${String(i).padStart(3, '0')}-con-un-nome-abbastanza-lungo`,
      conclusion: 'failure',
      steps: [{ name: 'step', conclusion: 'failure' }],
    })),
  });

  it('due guasti che condividono i primi 300 caratteri NON collassano', () => {
    // Troncare e basta sarebbe un silenzio: su una matrice larga le coppie
    // iniziali sono identiche e cambia solo la coda, quindi il secondo guasto
    // verrebbe letto come «già registrato» e non commentato. Di nuovo un
    // allarme mancato — la classe di guasto che questo file ripara.
    const a = failureSignature(manyJobs(20))!;
    const b = failureSignature(manyJobs(21))!;
    expect(a.slice(0, SIGNATURE_MAX_LEN)).toBe(b.slice(0, SIGNATURE_MAX_LEN));
    expect(a).not.toBe(b);
    expect(signatureAlreadyRecorded([`<!-- ${SIGNATURE_MARKER} ${a} -->`], b)).toBe(false);
  });

  it('il prefisso resta leggibile: la firma non diventa un hash opaco', () => {
    const sig = failureSignature(manyJobs(20))!;
    expect(sig.startsWith('job-numero-000-')).toBe(true);
    expect(sig).toMatch(/sha [0-9a-f]{12}\)$/);
  });

  it('una firma corta non viene toccata', () => {
    expect(failureSignature({
      total_count: 1,
      jobs: [{ name: 'a', conclusion: 'failure', steps: [{ name: 'b', conclusion: 'failure' }] }],
    })).toBe('a — step: b');
  });
});

describe('rientro dopo il rosso (#9478 riaperta con sette verdi nel perimetro)', () => {
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  // Forma reale del 2026-09-24: rosso push su main, poi sette verdi push/schedule.
  const red = { id: '903', created_at: ago(17 * 60), html_url: 'https://example.invalid/r/903' };
  const listing = [
    { id: '910', status: 'completed', conclusion: 'success', created_at: ago(7), event: 'schedule', head_branch: 'main' },
    { id: '909', status: 'completed', conclusion: 'success', created_at: ago(5 * 60), event: 'push', head_branch: 'main' },
    { id: '908', status: 'completed', conclusion: 'success', created_at: ago(6 * 60), event: 'push', head_branch: 'main' },
    { id: '907', status: 'completed', conclusion: 'success', created_at: ago(7 * 60), event: 'schedule', head_branch: 'main' },
    { id: '906', status: 'completed', conclusion: 'success', created_at: ago(14 * 60), event: 'schedule', head_branch: 'main' },
    { id: '905', status: 'completed', conclusion: 'success', created_at: ago(15 * 60), event: 'push', head_branch: 'main' },
    { id: '904', status: 'completed', conclusion: 'success', created_at: ago(16 * 60), event: 'push', head_branch: 'main' },
    { id: '903', status: 'completed', conclusion: 'failure', created_at: red.created_at, event: 'push', head_branch: 'main' },
  ];
  const opts = { workflowName: 'Sync crawler workflows to the corpus repo', ignore: new Set<string>() };

  it('sette verdi nel perimetro dopo il rosso: rientrato, decide il piu recente', () => {
    const v = recoveryVerdict(listing, red, opts);
    expect(v.recovered).toBe(true);
    expect(v.green?.id).toBe('910');
  });

  it('un listing vuoto o illeggibile non prova niente: inconcludente, non «ancora rosso»', () => {
    expect(recoveryVerdict([], red, opts)).toMatchObject({ recovered: false, inconclusive: true });
    expect(recoveryVerdict(null, red, opts)).toMatchObject({ recovered: false, inconclusive: true });
  });

  it('un listing corto che salta la run rossa e incoerente', () => {
    const v = recoveryVerdict(listing.slice(0, 1).map((r) => ({ ...r, conclusion: 'cancelled' })), red, opts);
    expect(v).toMatchObject({ recovered: false, inconclusive: true });
    expect(v.reason).toContain('903');
  });

  it('una pagina piena di run piu recenti puo non contenere il rosso: non e incoerente', () => {
    const full = Array.from({ length: RECOVERY_LISTING_SIZE }, (_, i) => ({
      id: String(1000 + i), status: 'completed', conclusion: 'failure', created_at: ago(10 + i), event: 'push', head_branch: 'main',
    }));
    expect(recoveryVerdict(full, red, opts)).toMatchObject({ recovered: false, inconclusive: false });
  });

  it('un cancelled o una run in corso DOPO il verde non nasconde il rientro', () => {
    const v = recoveryVerdict([
      { id: '912', status: 'in_progress', conclusion: null, created_at: ago(1), event: 'schedule', head_branch: 'main' },
      { id: '911', status: 'completed', conclusion: 'cancelled', created_at: ago(3), event: 'push', head_branch: 'main' },
      ...listing,
    ], red, opts);
    expect(v.recovered).toBe(true);
    expect(v.green?.id).toBe('910');
  });

  it('un nuovo rosso dopo il verde resta rosso', () => {
    const v = recoveryVerdict([
      { id: '911', status: 'completed', conclusion: 'failure', created_at: ago(3), event: 'schedule', head_branch: 'main' },
      ...listing,
    ], red, opts);
    expect(v).toMatchObject({ recovered: false, inconclusive: false });
  });

  it('un verde fuori perimetro (branch di feature) non guarisce main', () => {
    const v = recoveryVerdict([
      { id: '904', status: 'completed', conclusion: 'success', created_at: ago(60), event: 'push', head_branch: 'fix/issue-1' },
      { id: '903', status: 'completed', conclusion: 'failure', created_at: red.created_at, event: 'push', head_branch: 'main' },
    ], red, opts);
    expect(v).toMatchObject({ recovered: false, inconclusive: false });
  });
});
