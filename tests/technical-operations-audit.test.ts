import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — il supervisore è uno script ESM zero-dependency applicativo
import {
  auditWorkflowFiles,
  auditWorkflowText,
  auditIssueRouting,
  buildL11IssueContract,
  buildL11OperationalMetadata,
  extractDataWritePaths,
  l11OperationalMetadataFinding,
  loadL11OperationalMetadata,
  cronError,
  normalizeTriggers,
  renderL11IssueContract,
  renderMarkdown,
  summarize,
} from '../scripts/ci/technical-operations-audit.mjs';
import { buildCrawlerAggregateShellBody } from '../scripts/generate-crawler-group-workflows.mjs';

function availableL11Metadata(generatedAt = '2026-09-16T12:00:00.000Z') {
  return loadL11OperationalMetadata({ root: path.resolve('.'), generatedAt });
}

describe('technical operations audit', () => {
  it('normalizza le tre forme valide di on', () => {
    expect(normalizeTriggers('push')).toEqual({ push: null });
    expect(normalizeTriggers(['push', 'workflow_dispatch'])).toEqual({ push: null, workflow_dispatch: null });
    expect(normalizeTriggers({ schedule: [{ cron: '0 5 * * *' }] })).toEqual({ schedule: [{ cron: '0 5 * * *' }] });
  });

  it('rifiuta cron con forma o intervallo impossibile', () => {
    expect(cronError('0 5 * * *')).toBeNull();
    expect(cronError('0 5 * *')).toMatch(/5 campi/);
    expect(cronError('60 5 * * *')).toMatch(/fuori intervallo/);
    expect(cronError('0 5 ? * *')).toMatch(/non valido/);
  });

  it('mantiene osservabile il contratto del planner di riscrittura eventi', () => {
    const file = '.github/workflows/event-description-rewrite.yml';
    const source = fs.readFileSync(path.resolve(file), 'utf8');
    const findings = auditWorkflowText(file, source, { root: path.resolve('.') });

    expect(findings.filter((item: any) => [
      'workflow.input-type',
      'workflow.output-not-produced',
    ].includes(item.rule))).toEqual([]);
  });

  it('instrada solo gli errori provati verso il fixer bounded', () => {
    const metadata = availableL11Metadata();
    expect(auditIssueRouting({ error: 1, warning: 4 }, metadata)).toEqual({
      labels: ['operations-audit', 'agent:fix-queued', 'agent:no-age-out'],
      add: 'agent:fix-queued',
      remove: 'operations-audit-review',
      route: 'bounded-fix-queue',
    });
    expect(auditIssueRouting({ error: 0, warning: 26 }, metadata)).toEqual({
      labels: ['operations-audit', 'operations-audit-review', 'agent:no-age-out'],
      add: 'operations-audit-review',
      remove: 'agent:fix-queued',
      route: 'review-only',
    });
  });

  it('espone owner, TTL/SLA e prossima revisione dalla policy canonica L11', () => {
    const generatedAt = '2026-09-16T12:00:00.000Z';
    const metadata = loadL11OperationalMetadata({ root: path.resolve('.'), generatedAt });

    expect(metadata).toMatchObject({
      schemaVersion: 1,
      loopId: 'L11',
      status: 'available',
      owner: 'Chief Operations Assurance',
      ownerType: 'registry-role',
      generatedAt,
      candidateTtlHours: 72,
      ownerSlaHours: 24,
      postMergeVerificationHours: 24,
      deadlineAt: '2026-09-17T12:00:00.000Z',
      expiresAt: '2026-09-19T12:00:00.000Z',
      nextReviewAt: '2026-09-17T12:00:00.000Z',
      lifecycle: {
        candidateTtlHours: 72,
        ownerSlaHours: 24,
        postMergeVerificationHours: 24,
      },
    });
    expect(metadata.owner).not.toMatch(/@/);
  });

  it('rende i metadata visibili nell’avviso warning e resta fail-closed senza policy', () => {
    const generatedAt = '2026-09-16T12:00:00.000Z';
    const unavailable = buildL11OperationalMetadata({
      generatedAt,
      reason: 'registry missing',
    });
    expect(unavailable).toMatchObject({
      status: 'unmeasurable',
      owner: null,
      candidateTtlHours: null,
      ownerSlaHours: null,
      deadlineAt: null,
      expiresAt: null,
      nextReviewAt: null,
      reason: 'registry missing',
    });

    const metadata = loadL11OperationalMetadata({ root: path.resolve('.'), generatedAt });
    const markdown = renderMarkdown({
      filesScanned: 1,
      commit: 'abc',
      generatedAt,
      findings: [],
      operationalMetadata: {
        ...metadata,
        routing: auditIssueRouting({ error: 0, warning: 1 }, metadata),
      },
    });
    expect(markdown).toContain('### Metadata operativi L11');
    expect(markdown).toContain('Chief Operations Assurance');
    expect(markdown).toContain('2026-09-17T12:00:00.000Z');
    expect(markdown).toContain('2026-09-19T12:00:00.000Z');
    expect(markdown).toContain('review-only');
  });

  it('promuove a errore il registry valido ma privo della policy L11', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'technical-operations-l11-missing-'));
    const registryPath = path.resolve('data/loop-fleet/loop-registry.json');
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    const loops = registry.loops.filter((loop: { loopId: string }) => loop.loopId !== 'L11');
    const declaredActionClasses = new Set(
      loops.flatMap((loop: { actionClasses: string[] }) => loop.actionClasses
        .flatMap((value) => value.split('+').map((part) => part.trim()))),
    );
    const withoutL11 = {
      ...registry,
      loops,
      actionAutonomy: Object.fromEntries(
        Object.entries(registry.actionAutonomy).filter(([actionClass]) => declaredActionClasses.has(actionClass)),
      ),
    };
    const relativeRegistryPath = path.join('data', 'loop-fleet', 'loop-registry.json');
    fs.mkdirSync(path.join(root, 'data', 'loop-fleet'), { recursive: true });
    fs.writeFileSync(path.join(root, relativeRegistryPath), `${JSON.stringify(withoutL11)}\n`);

    const metadata = loadL11OperationalMetadata({
      root,
      generatedAt: '2026-09-16T12:00:00.000Z',
      registryPath: relativeRegistryPath,
    });
    const metadataFinding = l11OperationalMetadataFinding(metadata, relativeRegistryPath);

    expect(metadata.status).toBe('unmeasurable');
    expect(metadataFinding).toMatchObject({
      file: relativeRegistryPath,
      rule: 'loop-registry.l11-operational-metadata',
      severity: 'error',
    });
    expect(auditIssueRouting({ error: 1, warning: 0 }, metadata).route).toBe('review-only');
  });

  it('richiede la policy action del registry e rende il passaggio L11 verificabile', () => {
    const generatedAt = '2026-09-16T12:00:00.000Z';
    const metadata = availableL11Metadata(generatedAt);
    const report = {
      commit: 'abc123',
      generatedAt,
      findings: [{
        file: '.github/workflows/example.yml',
        line: 12,
        rule: 'workflow.example',
        severity: 'error',
        message: 'finding',
        evidence: 'evidence',
      }],
    };
    const routing = auditIssueRouting({ error: 1, warning: 0 }, metadata);
    const contract = buildL11IssueContract({
      report,
      metadata,
      routing,
      repository: 'owner/repo',
      runId: '123',
      runAttempt: '1',
    });
    const sameContract = buildL11IssueContract({
      report,
      metadata,
      routing,
      repository: 'owner/repo',
      runId: '123',
      runAttempt: '1',
    });

    expect(contract).toMatchObject({
      schemaVersion: 1,
      loopId: 'L11',
      mode: 'observe-report-only',
      sourceCommit: 'abc123',
      candidateTtlHours: 72,
      expiresAt: '2026-09-19T12:00:00.000Z',
      actionClass: 'issue',
      route: 'bounded-fix-queue',
      remediationPrProofRequired: true,
      remediationPr: null,
      ttl: { hours: 72, expiresAt: '2026-09-19T12:00:00.000Z' },
    });
    expect(contract.candidateId).toMatch(/^lf-candidate-[0-9a-f]{24}$/);
    expect(contract.sourceRecordId).toMatch(/^lf-source-[0-9a-f]{24}$/);
    expect(sameContract).toEqual(contract);
    const rendered = renderL11IssueContract(contract);
    expect(rendered).toContain('<!-- L11_ISSUE_CONTRACT: {');
    expect(rendered).toContain('"candidateId":"lf-candidate-');
    const marker = /<!-- L11_ISSUE_CONTRACT:\s*(\{.*\})\s*-->/m.exec(rendered);
    expect(marker).not.toBeNull();
    expect(JSON.parse(marker![1])).toEqual(contract);
  });

  it('non accoda L11 se il registry non autorizza l’action issue', () => {
    const metadata = {
      ...availableL11Metadata(),
      actionPolicy: { healthy: 'observe', needsReview: 'observe' },
    };
    expect(auditIssueRouting({ error: 1, warning: 0 }, metadata).route).toBe('review-only');
    expect(auditIssueRouting({ error: 1, warning: 0 }).route).toBe('review-only');
  });

  it('coalesca solo i push L11 e conserva report-only fino a schedule/dispatch', () => {
    const supervisor = fs.readFileSync(
      path.resolve('.github/workflows/technical-operations-supervisor.yml'),
      'utf8',
    );
    expect(supervisor).toContain("github.event_name == 'push' && github.ref || github.run_id");
    expect(supervisor).toContain('cancel-in-progress: true');
    expect(supervisor).toContain("github.event_name == 'schedule' || inputs.report_issue == true");
    expect(supervisor).not.toContain('actions: read');
  });

  it('rifiuta chiavi step non supportate da GitHub Actions', () => {
    const source = [
      'name: valid',
      'on: [push]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: parallel',
      '        run: node scripts/example.mjs',
      '        background: true',
      '      - name: join',
      '        wait-all: true',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/valid.yml', source, {
      root: '/repo',
      exists: (candidate: string) => candidate === '/repo/scripts/example.mjs',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.unsupported-step-key')).toHaveLength(2);
  });

  it('non interpreta le espressioni dentro commenti come input runtime', () => {
    const source = [
      '# documentazione: ${{ inputs.not_declared }}',
      'name: comments',
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      known:',
      '        type: string',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: run',
      '        run: |',
      '          # esempio non valutato: ${{ inputs.not_declared }}',
      '          echo "${{ inputs.known }}" # esempio inline non valutato: ${{ inputs.not_declared }}',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/comments.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.input-reference')).toEqual([]);

    const literalHash = auditWorkflowText('.github/workflows/literal-hash.yml', [
      'name: literal-hash',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: run',
      '        run: echo jobs#all ${{ inputs.not_declared }}',
    ].join('\n'), { root: '/repo' });
    expect(literalHash.filter((item: any) => item.rule === 'workflow.input-reference')).toHaveLength(1);
  });

  it('non interpreta il suffisso -inputs di un job come contesto inputs', () => {
    const source = [
      'name: needs-suffix',
      'on: [workflow_dispatch]',
      'jobs:',
      '  validate-inputs:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo ready',
      '  report:',
      '    needs: validate-inputs',
      "    if: ${{ needs.validate-inputs.result == 'success' }}",
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo report',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/needs-suffix.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.input-reference')).toEqual([]);
  });

  it('mantiene osservabili i contratti dei workflow che alimentavano il report L11', () => {
    const files = [
      '.github/workflows/assisted-application-portal-replay.yml',
      '.github/workflows/audit-published-dist.yml',
      '.github/workflows/retired-jobs-archive-observer.yml',
    ];
    const findings = files.flatMap((file) => auditWorkflowText(
      file,
      fs.readFileSync(path.resolve(file), 'utf8'),
      { root: path.resolve('.') },
    ));
    expect(findings).toEqual([]);
  });

  it('segnala riferimenti, step executor, concurrency e scrittura dati senza check', () => {
    const source = [
      'name: broken',
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      known:',
      '        type: string',
      '  schedule:',
      '    - cron: "0 5 * * *"',
      'permissions:',
      '  contents: read',
      'concurrency:',
      '  group: broken',
      '  queue: bogus',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    needs: missing-job',
      '    steps:',
      '      - name: no executor',
      '      - name: write',
      '        id: writer',
      '        run: git add data/result.json && git commit -m result',
      '      - name: reference',
      '        run: echo "${{ steps.missing.outputs.value }} ${{ inputs.unknown }}"',
      '        id: ref',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/broken.yml', source, { root: '/repo' });
    const rules = new Set(findings.map((item: any) => item.rule));
    expect([...rules]).toEqual(expect.arrayContaining([
      'workflow.concurrency-value',
      'workflow.needs-reference',
      'workflow.step-executor',
      'workflow.input-reference',
      'workflow.step-reference',
      'workflow.data-write-without-check',
    ]));
  });

  it('non accredita una validazione disattivata da set +e se non e\u0300 guardata', () => {
    const warningsFor = (runLines: string[]) => {
      const source = [
        'name: validation-errexit',
        'on: [workflow_dispatch]',
        'jobs:',
        '  persist:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - name: persist',
        '        run: |',
        ...runLines.map((line) => `          ${line}`),
        '          git add data/result.json',
        '          git commit -m result',
      ].join('\n');
      return auditWorkflowText('.github/workflows/validation-errexit.yml', source, { root: '/repo' })
        .filter((item: any) => item.rule === 'workflow.data-write-without-check');
    };
    const validate = 'node scripts/ci/validate-workflow-data.mjs --kind example --file data/result.json';

    expect(warningsFor(['set +e', validate])).toHaveLength(1);
    expect(warningsFor([
      'set +e',
      `if ! ${validate}; then`,
      '  echo "::error::validation failed"',
      '  exit 1',
      'fi',
    ])).toEqual([]);
    expect(warningsFor(['set +e', `${validate} || exit 1`])).toEqual([]);
    expect(warningsFor(['set +e', `${validate} || { echo "validation failed"; exit 1; }`])).toEqual([]);
    expect(warningsFor(['set -e', validate])).toEqual([]);
  });

  it('non classifica una ricetta stampata come scrittura dati reale', () => {
    const source = [
      'name: recipe',
      'on: [workflow_dispatch]',
      'jobs:',
      '  baseline:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: instructions',
      '        # A comment may mention a quoted command without executing it.',
      '        run: echo "Download the artifact, then git add data/result.json and git commit"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/recipe.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toEqual([]);
  });

  it('non classifica una lettura JSON rediretta nel job summary come scrittura dati', () => {
    const source = [
      'name: summary',
      'on: [workflow_dispatch]',
      'jobs:',
      '  report:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: emit summary',
      '        run: |',
      '          {',
      '            jq -r .checkedAt data/result.json',
      '          } >> "$GITHUB_STEP_SUMMARY"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/summary.yml', source, { root: '/repo' });

    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toEqual([]);
  });

  it('non classifica una lettura JSON rediretta in RUNNER_TEMP come scrittura dati', () => {
    const source = [
      'name: issue body',
      'on: [workflow_dispatch]',
      'jobs:',
      '  report:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: prepare body',
      '        run: |',
      '          BODY_FILE="$RUNNER_TEMP/report.md"',
      '          {',
      '            cat data/result.json',
      '          } > "$BODY_FILE"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/runner-temp.yml', source, { root: '/repo' });

    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toEqual([]);
  });

  it('maschera una ricetta tra apici singoli prima di valutare una scrittura reale', () => {
    const source = [
      'name: quoted-recipe-before-write',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      "        run: echo 'validate data/result.json before publishing' && git add data/result.json && git commit -m result",
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/quoted-recipe-before-write.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('mantiene il finding per una scrittura reale con path quotato', () => {
    const source = [
      'name: quoted-write',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: commit',
      '        run: git add "data/result.json" && git commit -m result',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/quoted-write.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('rileva una redirezione verso un path dati quotato', () => {
    const source = [
      'name: redirected-write',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      '        run: printf payload > "data/result.json"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/redirected-write.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('non esenta una redirezione successiva al materializzare lo stesso blob HEAD', () => {
    const run = [
      'git show "HEAD:data/x.json" > data/x.json',
      '> data/x.json',
    ].join('\n');

    expect(extractDataWritePaths(run, run)).toEqual(['data/x.json']);
  });

  it('rileva anche il path quotato in una scrittura mista', () => {
    const source = [
      'name: mixed-write',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      '        run: git add data/first.json "data/second.json" && git commit -m result',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/mixed-write.yml', source, { root: '/repo' });
    const writes = findings.filter((item: any) => item.rule === 'workflow.data-write-without-check');
    expect(writes).toHaveLength(2);
    expect(writes.map((item: any) => item.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('data/first.json'),
      expect.stringContaining('data/second.json'),
    ]));
  });

  it('associa il warning ai target di git add, non ai JSON letti dallo stesso step', () => {
    const source = [
      'name: reserve-budget',
      'on: [workflow_dispatch]',
      'jobs:',
      '  reserve:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: reserve and commit',
      '        run: |',
      '          reservation_path="data/generated-reservation.json"',
      '          reservation_input="$RUNNER_TEMP/reservation.json"',
      '          reservation_output="$RUNNER_TEMP/reservation-next.json"',
      '          git show refs/remotes/reservation/main:"$reservation_path" > "$reservation_input"',
      '          node scripts/reserve.mjs --config data/sources.json --snapshot data/snapshot.json --catalogue data/catalogue.json',
      '          cp "$reservation_output" "$reservation_path"',
      '          git add -- "$reservation_path"',
      '          git commit -m reservation',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/reserve-budget.yml', source, { root: '/repo' });
    const writes = findings.filter((item: any) => item.rule === 'workflow.data-write-without-check');

    expect(writes).toHaveLength(1);
    expect(writes[0].message).toContain('data/generated-reservation.json');
    expect(writes[0].message).not.toContain('data/sources.json');
    expect(writes[0].message).not.toContain('data/snapshot.json');
    expect(writes[0].message).not.toContain('data/catalogue.json');
  });

  it('mantiene il contesto di git add dopo una line-continuation', () => {
    const source = [
      'name: continued-add',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: commit',
      '        run: |',
      '          git add \\',
      '            "data/result.json" && git commit -m result',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/continued-add.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('mantiene il contesto di git add dopo continuazioni consecutive', () => {
    const source = [
      'name: continued-add-twice',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: commit',
      '        run: |',
      '          git add \\',
      '            \\',
      '            "data/result.json" && git commit -m result',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/continued-add-twice.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('mantiene il contesto di redirezione dopo una line-continuation', () => {
    const source = [
      'name: continued-redirect',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      '        run: |',
      '          printf payload > \\',
      '            "data/result.json"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/continued-redirect.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('rileva una redirezione dopo continuazioni consecutive', () => {
    const source = [
      'name: continued-redirect-twice',
      'on: [workflow_dispatch]',
      'jobs:',
      '  persist:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      '        run: |',
      '          printf payload > \\',
      '            \\',
      '            "data/result.json"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/continued-redirect-twice.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.data-write-without-check')).toHaveLength(1);
  });

  it('accetta queue:max come estensione supportata da GitHub Actions', () => {
    const source = [
      'name: queue-extension',
      'on: [push]',
      'concurrency:',
      '  group: jobs-data-pipeline',
      '  cancel-in-progress: false',
      '  queue: max',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo ok',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/queue-extension.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.concurrency-key')).toEqual([]);
    expect(findings.filter((item: any) => item.rule === 'workflow.concurrency-value')).toEqual([]);
  });

  it('segnala un output referenziato che il run non produce', () => {
    const source = [
      'name: output',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: producer',
      '        run: echo "actual=yes" >> "$GITHUB_OUTPUT"',
      '      - name: consumer',
      '        run: echo "${{ steps.producer.outputs.expected }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/output.yml', source, { root: '/repo' });
    expect(findings.map((item: any) => item.rule)).toContain('workflow.output-not-produced');
  });

  it('riconosce gli output dell’aggregate crawler tramite alias shell statico', () => {
    const body = buildCrawlerAggregateShellBody([{ slug: 'alpha' }], 1);
    const source = [
      'name: crawler-output-alias',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: aggregate',
      '        id: crawler_aggregate',
      '        run: |',
      ...body.split('\n').map((line) => `          ${line}`),
      '      - name: consumer',
      '        run: echo "${{ steps.crawler_aggregate.outputs.success_count }} ${{ steps.crawler_aggregate.outputs.failure_count }} ${{ steps.crawler_aggregate.outputs.missing_count }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/crawler-output-alias.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('non considera un alias shell dinamico o sovrascritto come GITHUB_OUTPUT', () => {
    const source = [
      'name: dynamic-output-alias',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: producer',
      '        run: |',
      '          output_file="${GITHUB_OUTPUT:-/dev/null}"',
      '          output_file="${OTHER_OUTPUT:-/dev/null}"',
      '          printf \'%s\\n\' "decoy=yes" >> "$output_file"',
      '      - name: consumer',
      '        run: echo "${{ steps.producer.outputs.decoy }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/dynamic-output-alias.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([
      expect.objectContaining({ severity: 'warning', evidence: 'steps.producer.outputs.decoy' }),
    ]);
  });

  it('segue gli output letterali di uno script first-party invocato staticamente', () => {
    const files = new Map([
      ['/repo/scripts/check-health.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'appendFileSync(process.env.GITHUB_OUTPUT, `summary<<EOF\\nhealthy\\nEOF\\n`);',
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: health',
      '        run: node scripts/check-health.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.health.outputs.summary }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce le chiavi letterali passate a un helper shell', () => {
    const files = new Map([
      ['/repo/scripts/wait-health.sh', [
        'emit_output() { printf \'%s=%s\\n\' "$1" "$2" >> "$GITHUB_OUTPUT"; }',
        'emit_output health_result ready',
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-shell-output',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: health',
      '        run: bash scripts/wait-health.sh',
      '      - name: consumer',
      '        run: echo "${{ steps.health.outputs.health_result }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-shell-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('segue writer first-party delegati, helper Github e output key/value', () => {
    const files = new Map([
      ['/repo/scripts/gate.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'function outputLines(decision) {',
        '  return [',
        '    `allow_side_effect=${decision.allow}` ,',
        '    `effective_dry_run=${decision.dryRun}` ,',
        '    `approval_reason=${decision.reason}` ,',
        "  ].join('\\n');",
        '}',
        'export function writeGithubOutputs(decision, outputPath = process.env.GITHUB_OUTPUT) {',
        '  appendFileSync(outputPath, outputLines(decision));',
        '}',
        'writeGithubOutputs({}, process.env.GITHUB_OUTPUT);',
      ].join('\n')],
      ['/repo/scripts/guard.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'function writeGithubOutput(line) {',
        '  appendFileSync(process.env.GITHUB_OUTPUT, `${line}\\n`);',
        '}',
        "writeGithubOutput('skip=false');",
        "writeGithubOutput('body_rereview=true');",
      ].join('\n')],
      ['/repo/scripts/verify.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'function setOutput(name, value) {',
        '  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\\n`);',
        '}',
        "setOutput('verified', 'true');",
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output-writers',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: gate',
      '        id: gate',
      '        run: node scripts/gate.mjs',
      '      - name: guard',
      '        id: guard',
      '        run: node scripts/guard.mjs',
      '      - name: verify',
      '        id: verify',
      '        run: node scripts/verify.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.gate.outputs.allow_side_effect }} ${{ steps.gate.outputs.effective_dry_run }} ${{ steps.gate.outputs.approval_reason }} ${{ steps.guard.outputs.skip }} ${{ steps.guard.outputs.body_rereview }} ${{ steps.verify.outputs.verified }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output-writers.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('segue il wrapper first-party appendGitHubFile solo quando punta a GITHUB_OUTPUT', () => {
    const files = new Map([
      ['/repo/scripts/output-wrapper.mjs', [
        "import fs from 'node:fs';",
        'function appendGitHubFile(envName, line) {',
        '  const file = process.env[envName];',
        '  if (file) fs.appendFileSync(file, `${line}\\n`);',
        '}',
        'function writeOutput(name, value) {',
        "  appendGitHubFile('GITHUB_OUTPUT', `${name}=${value}`);",
        '}',
        "writeOutput('skipped', 'false');",
        "writeOutput('skip-reason', '');",
      ].join('\n')],
      ['/repo/scripts/env-wrapper.mjs', [
        "import fs from 'node:fs';",
        'function appendGitHubFile(envName, line) {',
        '  const file = process.env[envName];',
        '  if (file) fs.appendFileSync(file, `${line}\\n`);',
        '}',
        "appendGitHubFile('GITHUB_ENV', 'skipped=false');",
      ].join('\n')],
    ]);
    const workflow = (script: string) => [
      'name: github-file-wrapper',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - id: producer',
      `        run: node ${script}`,
      '      - name: consumer',
      '        run: echo "${{ steps.producer.outputs.skipped }} ${{ steps.producer.outputs.skip-reason }}"',
    ].join('\n');
    const audit = (script: string) => auditWorkflowText('.github/workflows/github-file-wrapper.yml', workflow(script), {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    }).filter((item: any) => item.rule === 'workflow.output-not-produced');

    expect(audit('scripts/output-wrapper.mjs')).toEqual([]);
    expect(audit('scripts/env-wrapper.mjs').map((item: any) => item.evidence)).toEqual([
      'steps.producer.outputs.skipped',
      'steps.producer.outputs.skip-reason',
    ]);
  });

  it('segue il file passato con --github-output "$GITHUB_OUTPUT" a uno script delegato', () => {
    const planScript = (target: string) => [
      "import fs from 'node:fs';",
      'function parseArgs(argv) { return Object.fromEntries([]); }',
      'function writeGithubOutputs(file, plan) {',
      '  if (!file) return;',
      '  const lines = {',
      '    allowed: String(plan.allowed),',
      '    tail_locales: JSON.stringify(plan.tailLocales || []),',
      '    reason: plan.reason,',
      '  };',
      `  fs.appendFileSync(${target}, \`\${Object.entries(lines).map(([key, value]) => \`\${key}=\${value}\`).join('\\n')}\\n\`);`,
      '}',
      'function main() {',
      '  const args = parseArgs(process.argv.slice(2));',
      '  const reportPath = args.report;',
      "  writeGithubOutputs(args['github-output'], { allowed: true, tailLocales: [], reason: 'ok' });",
      '}',
      'main();',
    ].join('\n');
    const files = new Map([
      ['/repo/scripts/plan.mjs', planScript('file')],
      ['/repo/scripts/plan-report.mjs', planScript('reportPath')],
    ]);
    const workflow = (script: string, target: string, extraKey = '') => [
      'name: flag-output',
      'on: [push]',
      'jobs:',
      '  plan:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: plan',
      '        run: |',
      '          set -euo pipefail',
      `          node ${script} \\`,
      '            --jobs-file "$RUNNER_TEMP/jobs.json" \\',
      `            --github-output ${target} | tee -a "$GITHUB_STEP_SUMMARY"`,
      '      - name: consumer',
      `        run: echo "\${{ steps.plan.outputs.allowed }} \${{ steps.plan.outputs.tail_locales }} \${{ steps.plan.outputs.reason }}${extraKey}"`,
    ].join('\n');
    const audit = (source: string) => auditWorkflowText('.github/workflows/flag-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    }).filter((item: any) => item.rule === 'workflow.output-not-produced');

    expect(audit(workflow('scripts/plan.mjs', '"$GITHUB_OUTPUT"'))).toEqual([]);
    expect(audit(workflow('scripts/plan.mjs', '"${GITHUB_OUTPUT}"'))).toEqual([]);
    // Negativi: una regressione vera resta visibile.
    // 1. il flag riceve un file qualsiasi, non GITHUB_OUTPUT;
    expect(audit(workflow('scripts/plan.mjs', '"$RUNNER_TEMP/plan.txt"')).map((item: any) => item.evidence))
      .toEqual(['steps.plan.outputs.allowed', 'steps.plan.outputs.tail_locales', 'steps.plan.outputs.reason']);
    // 2. la chiave letta non è nella mappa scritta;
    expect(audit(workflow('scripts/plan.mjs', '"$GITHUB_OUTPUT"', ' ${{ steps.plan.outputs.build_id }}')).map((item: any) => item.evidence))
      .toEqual(['steps.plan.outputs.build_id']);
    // 3. lo script legge il flag ma scrive la mappa in un altro file.
    expect(audit(workflow('scripts/plan-report.mjs', '"$GITHUB_OUTPUT"')).map((item: any) => item.evidence))
      .toEqual(['steps.plan.outputs.allowed', 'steps.plan.outputs.tail_locales', 'steps.plan.outputs.reason']);
  });

  it('segue le mappe di output serializzate da helper che ricevono Object.entries', () => {
    const files = new Map([
      ['/repo/scripts/ci/map-output-writer.mjs', [
        "import fs from 'node:fs';",
        "const OUTPUT_FILE = process.env.GITHUB_OUTPUT || '';",
        'function writeOutputs(values) {',
        "  const lines = Object.entries(values).map(([key, value]) => `${key}=${value ?? ''}`);",
        "  if (OUTPUT_FILE) fs.appendFileSync(OUTPUT_FILE, `${lines.join('\\n')}\\n`);",
        '}',
        'function setOutputs(values) {',
        "  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\\n') + '\\n');",
        '}',
        "writeOutputs({ scope_fingerprint: 'hash', daily_key: 'FU-2026-09-01-001' });",
        'setOutputs({ repair_point_blocked: false });',
      ].join('\n')],
      ['/repo/scripts/ci/renamed-map-output-writer.mjs', [
        "import fs from 'node:fs';",
        'function writeOutputs(values) {',
        "  const lines = Object.entries(values).map(([key, value]) => `fixed_${key}=${value}`);",
        "  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\\n')}\\n`);",
        '}',
        "writeOutputs({ daily_key: 'FU-2026-09-01-001' });",
      ].join('\n')],
    ]);
    const workflow = (script: string, keys: string[]) => [
      'name: mapped-output',
      'on: [push]',
      'jobs:',
      '  mapped:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - id: producer',
      `        run: node scripts/ci/${script}`,
      '      - name: consumer',
      `        run: echo "${keys.map((key) => `\${{ steps.producer.outputs.${key} }}`).join(' ')}"`,
    ].join('\n');
    const audit = (source: string) => auditWorkflowText('.github/workflows/mapped-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    }).filter((item: any) => item.rule === 'workflow.output-not-produced').map((item: any) => item.evidence);

    expect(audit(workflow('map-output-writer.mjs', [
      'scope_fingerprint', 'daily_key', 'repair_point_blocked', 'missing_output',
    ]))).toEqual(['steps.producer.outputs.missing_output']);
    expect(audit(workflow('renamed-map-output-writer.mjs', ['daily_key'])))
      .toEqual(['steps.producer.outputs.daily_key']);
  });

  it('prioritizza i comandi eseguiti entro il limite dei riferimenti statici', () => {
    const noiseFiles = Array.from({ length: 20 }, (_, index) => [
      `/repo/scripts/lib/noise-${index}.mjs`,
      'export const value = 1;',
    ] as const);
    const outputFile = ['/repo/scripts/ci/emit-output.mjs', [
      "import fs from 'node:fs';",
      "if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'ready=true\\n');",
    ].join('\n')] as const;
    const files = new Map<string, string>([
      ...noiseFiles,
      outputFile,
    ]);
    const noiseReferences = noiseFiles.map((_, index) => `          NOTE_${index}=scripts/lib/noise-${index}.mjs`);
    const source = [
      'name: bounded-output-scan',
      'on: [push]',
      'jobs:',
      '  bounded:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - id: producer',
      '        run: |',
      ...noiseReferences,
      '          node scripts/ci/emit-output.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.producer.outputs.ready }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/bounded-output-scan.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });

    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce gli output dei producer nel workflow issue-fix', () => {
    const file = '.github/workflows/issue-fix.yml';
    const source = fs.readFileSync(path.resolve(file), 'utf8');
    const targetOutputs = new Set([
      'steps.dispatch_scope.outputs.scope_fingerprint',
      'steps.dispatch_scope.outputs.is_daily_bucket',
      'steps.dispatch_scope.outputs.selected_item_id',
      'steps.dispatch_scope.outputs.daily_key',
      'steps.repair_lease.outputs.repair_point_blocked',
      'steps.tier.outputs.is_aggregate',
    ]);
    const warnings = auditWorkflowText(file, source, { root: path.resolve('.') })
      .filter((item: any) => item.rule === 'workflow.output-not-produced' && targetOutputs.has(item.evidence));

    expect(warnings).toEqual([]);
  });

  it('riconosce le chiavi di un helper che restituisce un template k=${...}', () => {
    const helperScript = (target: string) => [
      "import fs from 'node:fs';",
      'export function formatStepOutputs(result) {',
      "  const reasonText = result.reasons?.length > 0 ? result.reasons.join(',') : 'none';",
      "  return `ready=${result.ready}\\ndispatch_mode=${result.dispatchMode}\\ncorpus_commit=${result.corpus ?? ''}`",
      '    + `\\nreasons=${reasonText}`',
      '    + `\\nfallback_stale=${result.ready === true && result.stale === true}\\n`;',
      '}',
      'const env = process.env;',
      'const reportPath = env.REPORT_PATH;',
      `if (env.GITHUB_OUTPUT) fs.appendFileSync(${target}, formatStepOutputs({ ready: true }));`,
      "if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, 'shadow_ready=true\\n');",
    ].join('\n');
    const files = new Map([
      ['/repo/scripts/dispatch.mjs', helperScript('env.GITHUB_OUTPUT')],
      ['/repo/scripts/dispatch-report.mjs', helperScript('reportPath')],
    ]);
    const workflow = (script: string, extraKey = '') => [
      'name: template-output',
      'on: [push]',
      'jobs:',
      '  dispatch:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: preflight',
      '        id: preflight',
      `        run: node ${script} preflight`,
      '      - name: consumer',
      `        run: echo "\${{ steps.preflight.outputs.ready }} \${{ steps.preflight.outputs.dispatch_mode }} \${{ steps.preflight.outputs.corpus_commit }} \${{ steps.preflight.outputs.reasons }} \${{ steps.preflight.outputs.fallback_stale }}${extraKey}"`,
    ].join('\n');
    const audit = (source: string) => auditWorkflowText('.github/workflows/template-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    }).filter((item: any) => item.rule === 'workflow.output-not-produced').map((item: any) => item.evidence);

    expect(audit(workflow('scripts/dispatch.mjs'))).toEqual([]);
    // Negativi: chiave assente dal template, e template scritto in un report.
    expect(audit(workflow('scripts/dispatch.mjs', ' ${{ steps.preflight.outputs.site_code_commit }}')))
      .toEqual(['steps.preflight.outputs.site_code_commit']);
    expect(audit(workflow('scripts/dispatch-report.mjs'))).toEqual([
      'steps.preflight.outputs.ready',
      'steps.preflight.outputs.dispatch_mode',
      'steps.preflight.outputs.corpus_commit',
      'steps.preflight.outputs.reasons',
      'steps.preflight.outputs.fallback_stale',
    ]);
  });

  it('non estrae una chiave da una stringa passata a una call annidata', () => {
    const files = new Map([
      ['/repo/scripts/nested-output.mjs', [
        "import fs from 'node:fs';",
        'function buildOutput(prefix, value) { return `${prefix}${value}`; }',
        'function formatStepOutputs(value) {',
        "  return buildOutput('fake=', value);",
        '}',
        "fs.appendFileSync(process.env.GITHUB_OUTPUT, formatStepOutputs('value'));",
      ].join('\n')],
    ]);
    const source = [
      'name: nested-output',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: node scripts/nested-output.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.fake }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/nested-output.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([
      expect.objectContaining({ evidence: 'steps.generated.outputs.fake' }),
    ]);
  });

  it('mantiene il sink flag-scoped anche se lo script nomina GITHUB_OUTPUT', () => {
    const files = new Map([
      ['/repo/scripts/flag-report.mjs', [
        "import fs from 'node:fs';",
        'const target = process.argv[2];',
        'if (process.env.GITHUB_OUTPUT) console.log(process.env.GITHUB_OUTPUT);',
        "fs.writeFileSync(target, 'fake=value\\n');",
      ].join('\n')],
    ]);
    const source = [
      'name: flag-report',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: node scripts/flag-report.mjs --github-output "$GITHUB_OUTPUT"',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.fake }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/flag-report.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([
      expect.objectContaining({ evidence: 'steps.generated.outputs.fake' }),
    ]);
  });

  it('non eredita un flag da un path citato in testo stampato', () => {
    const files = new Map([
      ['/repo/scripts/x.mjs', [
        "import { appendFileSync } from 'node:fs';",
        "appendFileSync(process.env.GITHUB_OUTPUT, 'real=value\\n');",
      ].join('\n')],
    ]);
    const source = [
      'name: printed-output-flag',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: |',
      '          printf \'node scripts/x.mjs --github-output "$GITHUB_OUTPUT"\\n\'',
      '          node scripts/x.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.fake }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/printed-output-flag.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([
      expect.objectContaining({ evidence: 'steps.generated.outputs.fake' }),
    ]);
  });

  it('non tratta come riferimento uno script citato in testo stampato da printf/echo', () => {
    const workflow = (run: string[]) => [
      'name: printed-script',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: body',
      '        run: |',
      ...run.map((line) => `          ${line}`),
    ].join('\n');
    const audit = (run: string[]) => auditWorkflowText('.github/workflows/printed-script.yml', workflow(run), {
      root: '/repo',
      exists: () => false,
    }).filter((item: any) => item.rule === 'workflow.script-reference').map((item: any) => item.message);

    expect(audit([
      'if [ "$touched" -eq 1 ]; then',
      "  printf '%s\\n' \\",
      "    '- blocked: run `npx -y tsx@4 generator/tests/shell-contract-coverage.mjs` and `node scripts/missing.mjs` on this branch.' \\",
      '    >> "$body"',
      'fi',
      'echo "see scripts/also-missing.mjs for details" >> "$body"',
    ])).toEqual([]);
    // Negativi: un path eseguito resta un riferimento verificato.
    expect(audit(["node 'scripts/missing.mjs'"])).toEqual(['script referenziato ma non trovato: scripts/missing.mjs']);
    expect(audit(["printf 'start\\n' && node scripts/missing.mjs"])).toEqual(['script referenziato ma non trovato: scripts/missing.mjs']);
    expect(audit(["bash -c 'node scripts/missing.mjs'"])).toEqual(['script referenziato ma non trovato: scripts/missing.mjs']);
    expect(audit(['echo "$(node scripts/missing.mjs)"'])).toEqual(['script referenziato ma non trovato: scripts/missing.mjs']);
  });

  it('riconosce output prodotti da node -e multiline e grep verso GITHUB_OUTPUT', () => {
    const source = [
      'name: inline-output',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: inline producer',
      '        id: inline',
      '        run: |',
      "          node --input-type=module -e '",
      '            console.log("variant_count=1");',
      '            console.log("single_variant=alpha");',
      '            console.log("single_env_json={}");',
      "          ' >> \"$GITHUB_OUTPUT\"",
      '      - name: carry producer',
      '        id: carry',
      '        run: |',
      "          printf '%s\\n' \"$carry\" | grep -E '^carry_(prior_review|prior_commit|fingerprint)=' >> \"$GITHUB_OUTPUT\"",
      '      - name: consumer',
      '        run: echo "${{ steps.inline.outputs.variant_count }} ${{ steps.inline.outputs.single_variant }} ${{ steps.inline.outputs.single_env_json }} ${{ steps.carry.outputs.carry_prior_review }} ${{ steps.carry.outputs.carry_prior_commit }} ${{ steps.carry.outputs.carry_fingerprint }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/inline-output.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce tutte le chiavi in template concatenati', () => {
    const files = new Map([
      ['/repo/scripts/check-health.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'appendFileSync(process.env.GITHUB_OUTPUT, `first=ok\\nsecond=ok` + `third=ok`);',
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output-concatenated',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: health',
      '        run: node scripts/check-health.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.health.outputs.third }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output-concatenated.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce le chiavi di una mappa passata a Object.entries', () => {
    const files = new Map([
      ['/repo/scripts/claim.mjs', [
        'import { appendFileSync } from \'node:fs\';',
        'const values = {',
        '  claim_allowed: true,',
        '  claim_token: result.token || \'\',',
        '};',
        'const lines = Object.entries(values).map(([name, value]) => `${name}=${value}`);',
        'appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join(\'\\n\')}\\n`);',
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output-object',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: claim',
      '        run: node scripts/claim.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.claim.outputs.claim_token }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output-object.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('non tratta decoy letterali o mappe non passati al sink come output', () => {
    const files = new Map([
      ['/repo/scripts/decoys.mjs', [
        "import { appendFileSync } from 'node:fs';",
        "const decoy = 'decoy=yes\\n';",
        'const values = {',
        '  decoy_map: true,',
        '};',
        'const labels = Object.entries(values).map(([name, value]) => `${name}=${value}`);',
        "appendFileSync(process.env.GITHUB_OUTPUT, 'real=yes\\n');",
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output-decoys',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: node scripts/decoys.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.decoy }} ${{ steps.generated.outputs.decoy_map }} ${{ steps.generated.outputs.real }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output-decoys.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    const outputFindings = findings.filter((item: any) => item.rule === 'workflow.output-not-produced');
    expect(outputFindings).toHaveLength(2);
    expect(outputFindings.map((item: any) => item.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('decoy'),
      expect.stringContaining('decoy_map'),
    ]));
    expect(outputFindings.map((item: any) => item.message)).not.toEqual(expect.arrayContaining([
      expect.stringContaining('real'),
    ]));
  });

  it('riconosce gli output prodotti da un heredoc shell diretto verso GITHUB_OUTPUT', () => {
    const source = [
      'name: heredoc-output',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: |',
      '          node --input-type=module - "$CTX_DIR/issue.json" >> "$GITHUB_OUTPUT" <<\'NODE\'',
      "          console.log('ready=true');",
      '          NODE',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.ready }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/heredoc-output.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce anche l’ordine heredoc seguito dalla redirezione verso GITHUB_OUTPUT', () => {
    const source = [
      'name: heredoc-output-reversed',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: generated',
      '        run: |',
      '          node --input-type=module - <<\'NODE\' >> "$GITHUB_OUTPUT"',
      "          console.log('ready=true');",
      '          NODE',
      '      - name: consumer',
      '        run: echo "${{ steps.generated.outputs.ready }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/heredoc-output-reversed.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('riconosce gli output digest sempre emessi dal preflight shadow reale', () => {
    const file = '.github/workflows/translate-pending-logic.yml';
    const source = fs.readFileSync(path.resolve(file), 'utf8');
    const findings = auditWorkflowText(file, source, { root: process.cwd() });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('segue un helper importato da uno script first-party', () => {
    const files = new Map([
      ['/repo/scripts/pull.mjs', [
        "import { emitSkip } from './lib/output.mjs';",
        'emitSkip();',
      ].join('\n')],
      ['/repo/scripts/lib/output.mjs', [
        "import { appendFileSync } from 'node:fs';",
        'export function emitSkip() {',
        "  appendFileSync(process.env.GITHUB_OUTPUT, 'nested=yes\\n');",
        '}',
      ].join('\n')],
    ]);
    const source = [
      'name: delegated-output-import',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: producer',
      '        id: health',
      '        run: node scripts/pull.mjs',
      '      - name: consumer',
      '        run: echo "${{ steps.health.outputs.nested }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/delegated-output-import.yml', source, {
      root: '/repo',
      exists: (candidate: string) => files.has(candidate),
      readFile: (candidate: string) => files.get(candidate) || '',
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.output-not-produced')).toEqual([]);
  });

  it('mantiene separati gli scope tra job e verifica gli output needs dichiarati', () => {
    const source = [
      'name: scoped',
      'on: [push]',
      'jobs:',
      '  producer:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: write',
      '        id: only_here',
      '        run: echo "value=yes" >> "$GITHUB_OUTPUT"',
      '  consumer:',
      '    runs-on: ubuntu-latest',
      '    needs: producer',
      '    steps:',
      '      - name: read',
      '        run: echo "${{ steps.only_here.outputs.value }} ${{ needs.producer.outputs.missing }}"',
      '  unrelated:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: read',
      '        run: echo "${{ needs.producer.result }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/scoped.yml', source, { root: '/repo' });
    expect(findings.map((item: any) => item.rule)).toEqual(expect.arrayContaining([
      'workflow.step-reference',
      'workflow.needs-reference',
      'workflow.needs-output-reference',
    ]));
  });

  it('risolve gli output dichiarati da un reusable workflow locale', () => {
    const source = [
      'name: reusable-consumer',
      'on: [push]',
      'jobs:',
      '  validate:',
      '    uses: ./.github/workflows/post-deploy-validate-dist.yml',
      '  publish:',
      '    runs-on: ubuntu-latest',
      '    needs: validate',
      '    steps:',
      '      - run: echo "${{ needs.validate.outputs.integrity_ok }}"',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/reusable-consumer.yml', source, {
      root: '/repo',
      exists: (candidate: string) => candidate === '/repo/.github/workflows/post-deploy-validate-dist.yml',
      reusableWorkflowOutputs: new Map([
        ['.github/workflows/post-deploy-validate-dist.yml', new Set(['integrity_ok'])],
      ]),
    });
    expect(findings.filter((item: any) => item.rule === 'workflow.needs-output-reference')).toEqual([]);
  });

  it('declassa a warning uno script che vive nel checkout actions/checkout runtime', () => {
    const source = [
      'name: runtime-checkout',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run generated tool',
      '        working-directory: build',
      '        run: node scripts/generated.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/runtime-checkout.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference'))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
    expect(findings.find((item: any) => item.rule === 'workflow.script-reference')?.message)
      .toContain('actions/checkout (build)');
  });

  it('accetta un checkout runtime quando lo stesso step verifica prima il file', () => {
    const source = [
      'name: runtime-checkout-guarded',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run guarded tool',
      '        working-directory: build',
      '        run: |',
      '          test -f scripts/generated.mjs',
      '          node scripts/generated.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/runtime-checkout-guarded.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference')).toEqual([]);
  });

  it('non usa una verifica runtime posta dopo il comando come prova', () => {
    const source = [
      'name: runtime-checkout-after',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run unguarded tool',
      '        working-directory: build',
      '        run: |',
      '          node scripts/generated.mjs',
      '          test -f scripts/generated.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/runtime-checkout-after.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference'))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
  });

  it('ignora un percorso di script citato soltanto in un commento shell', () => {
    const source = [
      'name: commented-script',
      'on: [push]',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: documentation',
      '        run: |',
      '          # esempio: node scripts/does-not-run.mjs',
      '          echo ready',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/commented-script.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference')).toEqual([]);
  });

  it('non considera una ricetta quotata come assertion runtime', () => {
    const source = [
      'name: quoted-runtime-assertion',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run unguarded tool',
      '        working-directory: build',
      '        run: |',
      '          echo "test -f scripts/generated.mjs"',
      "          printf '%s\\n' 'test -f scripts/generated.mjs'",
      '          node scripts/generated.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/quoted-runtime-assertion.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference'))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
  });

  it('non accetta una assertion con fallback che assorbe il fallimento', () => {
    const source = [
      'name: swallowed-runtime-assertion',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run unguarded tool',
      '        working-directory: build',
      '        run: |',
      '          test -f scripts/generated.mjs || true',
      '          node scripts/generated.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/swallowed-runtime-assertion.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference'))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
  });

  it('lega una assertion condizionale solo al ramo then', () => {
    const source = [
      'name: conditional-runtime-assertion',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run guarded tool',
      '        working-directory: build',
      '        run: |',
      '          if test -f "scripts/generated.mjs"; then',
      '            node scripts/generated.mjs',
      '          else',
      '            echo missing',
      '          fi',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/conditional-runtime-assertion.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference')).toEqual([]);
  });

  it('non estende una assertion condizionale al ramo else', () => {
    const source = [
      'name: conditional-runtime-assertion-else',
      'on: [push]',
      'jobs:',
      '  compare:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          path: build',
      '      - name: run unguarded tool',
      '        working-directory: build',
      '        run: |',
      '          if test -f scripts/generated.mjs; then',
      '            node scripts/generated.mjs',
      '          else',
      '            node scripts/generated.mjs',
      '          fi',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/conditional-runtime-assertion-else.yml', source, { root: '/repo' });
    expect(findings.filter((item: any) => item.rule === 'workflow.script-reference'))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
  });

  it('non usa un file omonimo nella root per mascherare working-directory errato', () => {
    const source = [
      'name: cwd',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: run',
      '        working-directory: subdir',
      '        run: node scripts/tool.mjs',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/cwd.yml', source, {
      root: '/repo',
      exists: (candidate: string) => candidate === '/repo/scripts/tool.mjs',
    });
    expect(findings.find((item: any) => item.rule === 'workflow.script-reference')?.severity).toBe('error');
  });

  it('risolve le local action dalla root anche quando lo step dichiara working-directory', () => {
    const source = [
      'name: action-root',
      'on: [push]',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: action',
      '        uses: ./.github/actions/local-check',
      '        working-directory: subdir',
    ].join('\n');
    const findings = auditWorkflowText('.github/workflows/action-root.yml', source, {
      root: '/repo',
      exists: (candidate: string) => candidate === '/repo/.github/actions/local-check/action.yml',
    });
    expect(findings.map((item: any) => item.rule)).not.toContain('workflow.local-action');
  });

  it('scansiona l’inventario reale e non può passare con uno scan vuoto', () => {
    const report = auditWorkflowFiles(process.cwd());
    expect(report.filesScanned).toBeGreaterThanOrEqual(200);
    expect(report.workflowFiles).toHaveLength(report.filesScanned);
    expect(report.workflowNames.length).toBeGreaterThanOrEqual(200);
    expect(report.findings.every((item: any) => item.file.endsWith('.yml') || item.file.endsWith('.yaml'))).toBe(true);
    expect(report.findings.filter((item: any) =>
      /^\.github\/workflows\/crawler-group-\d+(?:-logic)?\.yml$/u.test(item.file)
      && item.rule === 'workflow.output-not-produced',
    )).toEqual([]);
  // The inventory scan is ~21 s in isolation and can reach ~50 s when the
  // full suite shares the runner with other filesystem-heavy workers.
  }, 90_000);

  it('renderizza conteggi e severità nel report', () => {
    const report = {
      filesScanned: 1,
      commit: 'abc',
      generatedAt: '2026-09-12T00:00:00.000Z',
      findings: [{ file: 'a.yml', line: 2, rule: 'r', severity: 'error', message: 'broken' }],
    };
    expect(summarize(report)).toEqual({ error: 1, warning: 0, info: 0, total: 1 });
    expect(renderMarkdown(report)).toContain('Errori: **1**');
    expect(renderMarkdown(report)).toContain('a.yml:2');
  });
});
