import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const closer = await import('../scripts/ci/close-recovered-failure-issues.mjs');
const { classifyIssue, isFixerExempt, FIXER_EXEMPT_LABELS } = await import('../scripts/lib/classify-issue.mjs');

const CLOUD = closer.CLOUD_RUN_CALLER_REPOSITORY;
const T = (iso: string) => Date.parse(iso);
const entry = (group: string, checkedAt: string, valid: boolean, reasons: string[] = [], callerRepository = CLOUD) => (
  { schemaVersion: 1, group, generationToken: `${Date.parse(checkedAt)}-1`, callerRepository, checkedAt, valid, reasons }
);

describe('recupero di gruppo dal ledger del sito', () => {
  const since = T('2026-12-10T00:00:00Z');
  it('ultima voce Cloud Run dopo il guasto con valid:true = recuperato', () => {
    const r = closer.groupRecoveryFromLedger([entry('03', '2026-12-11T01:00:00Z', true)], '3', since);
    expect(r).toMatchObject({ recovered: true, reason: 'ledger-delivered' });
  });
  it('wait_failed da solo e\' accettato (minoranza di membri falliti), un altro motivo no', () => {
    expect(closer.groupRecoveryFromLedger([entry('03', '2026-12-11T01:00:00Z', false, ['wait_failed'])], '03', since).recovered).toBe(true);
    const bad = closer.groupRecoveryFromLedger([entry('03', '2026-12-11T01:00:00Z', false, ['wait_failed', 'receipt_missing'])], '03', since);
    expect(bad.recovered).toBe(false);
    expect(bad.reason).toBe('ledger-invalid:receipt_missing');
  });
  it('conta l\'ULTIMA voce: una buona vecchia non salva una cattiva recente', () => {
    const entries = [entry('03', '2026-12-11T01:00:00Z', true), entry('03', '2026-12-12T01:00:00Z', false, ['receipt_missing'])];
    expect(closer.groupRecoveryFromLedger(entries, '03', since).recovered).toBe(false);
  });
  it('voci precedenti al guasto, di altri gruppi o di altri firmatari non provano niente', () => {
    expect(closer.groupRecoveryFromLedger([entry('03', '2026-12-09T01:00:00Z', true)], '03', since).reason).toBe('no-ledger-entry-after-failure');
    expect(closer.groupRecoveryFromLedger([entry('04', '2026-12-11T01:00:00Z', true)], '03', since).reason).toBe('no-cloud-run-ledger-entry');
    expect(closer.groupRecoveryFromLedger([entry('03', '2026-12-11T01:00:00Z', true, [], 'valerielinc-ops/frontaliere-si-o-no')], '03', since).recovered).toBe(false);
  });
  it('parseLedgerJsonl CONTA le righe illeggibili (anche JSON non oggetto) e ignora le righe vuote', () => {
    expect(closer.parseLedgerJsonl('{"a":1}\nnon json\n\n{"b":2}\n[1]\n"x"')).toEqual({ entries: [{ a: 1 }, { b: 2 }], unreadable: 3 });
    expect(closer.parseLedgerJsonl('{"a":1}\n\n')).toEqual({ entries: [{ a: 1 }], unreadable: 0 });
  });
});

describe('recupero di membro da crawler-health', () => {
  const since = T('2026-12-10T00:00:00Z');
  const health = (e: object) => ({ crawlers: { felfel: e } });
  it('successo dopo il guasto e status healthy = recuperato', () => {
    expect(closer.memberRecoveryFromHealth(health({ lastSuccessfulRunAt: '2026-12-11T00:00:00Z', status: 'healthy' }), 'felfel', since).recovered).toBe(true);
  });
  it('successo precedente, status rotto, assente o senza successo: resta aperta', () => {
    expect(closer.memberRecoveryFromHealth(health({ lastSuccessfulRunAt: '2026-12-09T00:00:00Z', status: 'healthy' }), 'felfel', since).reason).toBe('last-success-predates-failure');
    expect(closer.memberRecoveryFromHealth(health({ lastSuccessfulRunAt: '2026-12-11T00:00:00Z', status: 'broken' }), 'felfel', since).reason).toBe('status-broken');
    expect(closer.memberRecoveryFromHealth(health({ status: 'healthy' }), 'felfel', since).reason).toBe('no-successful-run-recorded');
    expect(closer.memberRecoveryFromHealth(health({}), 'altro', since).reason).toBe('crawler-not-in-health');
  });
});

describe('verdetto dai dati del sito', () => {
  const since = T('2026-12-10T00:00:00Z');
  const good = [entry('03', '2026-12-11T01:00:00Z', true)];
  const issue = (labels: string[] = []) => ({ number: 5, title: 't', labels });
  it('gruppo: chiude con la voce di ledger sana, tiene senza', () => {
    const target = { kind: 'group', group: '03' };
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: good, health: null, sinceMs: since })).toMatchObject({ action: 'close' });
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: [], health: null, sinceMs: since })).toMatchObject({ action: 'keep' });
  });
  it('membro: servono health E ledger del suo gruppo', () => {
    const target = { kind: 'member', slug: 'felfel', key: 'felfel', group: '03' };
    const health = { crawlers: { felfel: { lastSuccessfulRunAt: '2026-12-11T00:00:00Z', status: 'healthy' } } };
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: good, health, sinceMs: since })).toMatchObject({ action: 'close', reason: 'member-health-and-group-ledger' });
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: [], health, sinceMs: since }).action).toBe('keep');
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: good, health: { crawlers: {} }, sinceMs: since }).action).toBe('keep');
  });
  it('fail-closed: dati illeggibili, istante ignoto, target non risolto, pin del proprietario', () => {
    const target = { kind: 'group', group: '03' };
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: null, health: null, sinceMs: since }).reason).toBe('ledger-unreadable');
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: good, health: null, sinceMs: NaN }).reason).toBe('failure-time-unknown');
    expect(closer.siteRecoveryVerdict({ issue: issue(), target: { kind: 'unresolvable' }, ledgerEntries: good, health: null, sinceMs: since }).reason).toBe('target-not-resolvable');
    expect(closer.siteRecoveryVerdict({ issue: issue(['keep-open']), target, ledgerEntries: good, health: null, sinceMs: since }).reason).toBe('pinned');
  });
  it('ledger con una consegna valida dopo il guasto SEGUITA da una riga malformata: keep (fail-closed)', () => {
    const target = { kind: 'group', group: '03' };
    const valid = JSON.stringify(entry('03', '2026-12-11T01:00:00Z', true));
    for (const tail of ['{"schemaVersion":1,"group":"03","checkedAt":"2026-12-12T0', 'non json', '[]']) {
      const ledger = closer.parseLedgerJsonl(`${valid}\n${tail}\n`);
      expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledger, health: null, sinceMs: since }))
        .toEqual({ action: 'keep', reason: 'ledger-has-unreadable-lines' });
    }
    // anche per un membro, anche con health sano
    const member = { kind: 'member', slug: 'felfel', key: 'felfel', group: '03' };
    const health = { crawlers: { felfel: { lastSuccessfulRunAt: '2026-12-11T00:00:00Z', status: 'healthy' } } };
    expect(closer.siteRecoveryVerdict({ issue: issue(), target: member, ledger: closer.parseLedgerJsonl(`${valid}\nrotta`), health, sinceMs: since }).action).toBe('keep');
  });
  it('ledger interamente valido: comportamento invariato (chiude con la consegna sana, tiene con quella invalida)', () => {
    const target = { kind: 'group', group: '03' };
    const text = [entry('03', '2026-12-11T01:00:00Z', true), entry('04', '2026-12-12T01:00:00Z', false, ['receipt_missing'])].map((e) => JSON.stringify(e)).join('\n');
    const ledger = closer.parseLedgerJsonl(`${text}\n`);
    expect(ledger.unreadable).toBe(0);
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledger, health: null, sinceMs: since })).toMatchObject({ action: 'close' });
    expect(closer.siteRecoveryVerdict({ issue: issue(), target: { kind: 'group', group: '04' }, ledger, health: null, sinceMs: since }).action).toBe('keep');
    // la forma storica con array integro resta accettata
    expect(closer.siteRecoveryVerdict({ issue: issue(), target, ledgerEntries: ledger.entries, health: null, sinceMs: since }).action).toBe('close');
  });
  it('lastFailureAtMs: apertura o ultima ricorrenza 🔁', () => {
    const at = closer.lastFailureAtMs({ createdAt: '2026-12-01T00:00:00Z' }, [{ body: '🔁 again', createdAt: '2026-12-05T00:00:00Z' }, { body: 'ciao', createdAt: '2026-12-09T00:00:00Z' }]);
    expect(at).toBe(T('2026-12-05T00:00:00Z'));
  });

  it('keeps site evidence open when the recurrence thread could not be read', () => {
    const issue = { number: 7, createdAt: '2026-12-01T00:00:00Z' };
    const target = { kind: 'group', group: '03' };
    const sinceMs = closer.lastFailureAtMs(issue, null);

    expect(sinceMs).toBeNaN();
    expect(closer.siteRecoveryVerdict({
      issue,
      target,
      ledgerEntries: [entry('03', '2026-12-19T00:00:00Z', true)],
      health: null,
      sinceMs,
    })).toMatchObject({ action: 'keep', reason: 'failure-time-unknown' });
  });

  it('non chiude sul ledger sano precedente all’ultima ricorrenza 🔁', () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const issue = { number: 6, createdAt: new Date(now - 3 * day).toISOString() };
    const comments = [{ body: '🔁 nuova ricorrenza', createdAt: new Date(now - day).toISOString() }];
    const ledgerEntries = [entry('03', new Date(now - 2 * day).toISOString(), true)];
    const target = { kind: 'group', group: '03' };

    expect(closer.siteRecoveryVerdict({
      issue,
      target,
      ledgerEntries,
      health: null,
      sinceMs: closer.lastFailureAtMs(issue, []),
    }).action).toBe('close');
    expect(closer.siteRecoveryVerdict({
      issue,
      target,
      ledgerEntries,
      health: null,
      sinceMs: closer.lastFailureAtMs(issue, comments),
    })).toMatchObject({ action: 'keep', reason: 'no-ledger-entry-after-failure' });
  });
});

describe('quale prova serve a una issue', () => {
  it('Workflow Failure: Crawler Group NN -> gruppo, anche col suffisso storico', () => {
    expect(closer.crawlerSiteEvidenceTarget({ title: 'Workflow Failure: Crawler Group 03 (sparse cross-repo execution)', workflow: 'Crawler Group 03 (sparse cross-repo execution)' }))
      .toEqual({ kind: 'group', group: '03' });
  });
  it('Crawler Failure: Run <slug> -> membro con chiave dalla slice e gruppo dal workflow generato', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
    fs.writeFileSync(path.join(dir, 'crawler-group-07.yml'), [
      'name: Crawler Group 07 (2 crawlers)',
      'jobs:',
      '  g:',
      '    steps:',
      '      - name: Launch efg',
      '        id: crawler-launch-efg',
      '        env:',
      '          JOBS_SLICE_FILE: data/jobs/by-crawler/efg-international.json',
      '      - name: Run efg',
      '        id: crawler-efg',
    ].join('\n'));
    expect(closer.crawlerSiteEvidenceTarget({ title: 'Crawler Failure: Run efg', workflow: 'Run efg' }, dir))
      .toEqual({ kind: 'member', slug: 'efg', group: '07', key: 'efg-international' });
    expect(closer.crawlerSiteEvidenceTarget({ title: 'Crawler Failure: Run sconosciuto', workflow: 'Run sconosciuto' }, dir)).toEqual({ kind: 'unresolvable', slug: 'sconosciuto' });
    expect(closer.crawlerSiteEvidenceTarget({ title: 'Workflow Failure: Publish article data API', workflow: 'Publish article data API' }, dir)).toBeNull();
  });
});

describe('triage: label corpus-runner', () => {
  const title = 'Workflow Failure: Publish article data API';
  it('non va a agent:fix ne\' in coda, e dichiara l\'allarme', () => {
    const d = classifyIssue(title, ['Bug', 'corpus-runner', 'priority:high'], '');
    expect(d.route).toBe('none');
    expect(d.autofix).toBe(false);
    expect(d.corpusRunnerAlarm).toBe(true);
  });
  it('lo stesso titolo senza label resta instradabile (la label e\' il discriminante)', () => {
    const d = classifyIssue(title, ['Bug', 'priority:high'], '');
    expect(d.corpusRunnerAlarm).toBe(false);
    expect(d.route).not.toBe('none');
  });
  it('anche un titolo crawler con la label non va a fix', () => {
    const d = classifyIssue('Crawler Failure: Run felfel', ['corpus-runner'], '');
    expect(d.route).toBe('none');
  });
  it('e\' esente dal ciclo come un pin: drainer e age-out la lasciano aperta', () => {
    expect(FIXER_EXEMPT_LABELS).toContain('corpus-runner');
    expect(isFixerExempt(['corpus-runner'])).toBe(true);
  });
  it('il workflow di triage commenta una volta e esce prima del routing', () => {
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'issue-triage.yml'), 'utf8');
    const detect = wf.indexOf('corpusRunnerAlarm===true');
    const marker = wf.indexOf('<!-- CORPUS_RUNNER_ALARM -->');
    const routing = wf.indexOf('# --- Routing via PAT');
    expect(detect).toBeGreaterThan(0);
    expect(marker).toBeGreaterThan(detect);
    expect(wf.indexOf('orchestratore', marker)).toBeGreaterThan(marker);
    expect(routing).toBeGreaterThan(marker);
  });
});
