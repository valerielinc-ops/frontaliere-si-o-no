import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  adaptThroughput,
  DEFAULT_EVENTS_PER_SHARD,
  DEFAULT_SHARD_COUNT,
  classifyCodexFailure,
  compareQueueAttemptPriority,
  exponentialBackoffMs,
  isParkedUnchangedRejection,
  mergeRewriteCaches,
  partitionQueue,
  queueStateForEvent,
  recordRejectionMemory,
  rejectionStatus,
  selectShardQueue,
  shouldPersistRejectionMemory,
  summarizeRewriteQueue,
} from '../scripts/lib/event-description-throughput.mjs';
import {
  EVENT_DESCRIPTION_POLICY_VERSION,
  EVENT_DESCRIPTION_PROMPT_VERSION,
  EVENT_DESCRIPTION_REWRITE_MODEL,
  isValidRewriteCacheEntry,
  rewriteCacheKey,
  sourceDescriptionHash,
} from '../scripts/lib/event-description-policy.mjs';
import {
  EVENT_DESCRIPTION_ARTIFACT_KEY_NAME,
  stageEventDescriptionArtifactKey,
} from '../scripts/lib/event-description-artifact-key.mjs';
import { scanImportClosure } from '../scripts/ci/check-dependency-free-import-closure.mjs';

const workflow = readFileSync(path.join(process.cwd(), '.github/workflows/event-description-rewrite.yml'), 'utf8');

test('workflow data PR body writes actual newlines', () => {
  assert.match(workflow, /\]\.join\("\\n"\);/u);
  assert.doesNotMatch(workflow, /\]\.join\("\\\\n"\);/u);
});

test('workflow publishes the site data PR with the site write credential', () => {
  assert.match(workflow, /\$\{GITHUB_PAT:\?GITHUB_PAT was not loaded from Remote Config\}/u);
  assert.match(workflow, /GH_TOKEN="\$GITHUB_PAT" bash scripts\/lib\/open-data-refresh-pr\.sh/u);
  assert.doesNotMatch(workflow, /GITHUB_PAT_NANAKO/u);
});

test('private crawl artifacts use a stable key instead of the rotating Codex login', () => {
  const crawlWorkflow = readFileSync(path.join(process.cwd(), '.github/workflows/crawl-events.yml'), 'utf8');
  assert.match(crawlWorkflow, /ensure-event-description-artifact-key\.mjs/u);
  assert.match(crawlWorkflow, /-pass file:"\$key_file"/u);
  assert.match(crawlWorkflow, /event-description-sources\.jsonl\.key-version/u);
  assert.doesNotMatch(crawlWorkflow, /EVENT_DESCRIPTION_ARTIFACT_KEY:\s*\$\{\{\s*secrets\.CODEX_AUTH_JSON\s*\}\}/u);
  assert.match(workflow, /ensure-event-description-artifact-key\.mjs/u);
  assert.match(workflow, /Skipping a legacy event-description artifact/u);
  assert.match(workflow, /-pass file:"\$key_file"/u);
  assert.doesNotMatch(workflow, /EVENT_DESCRIPTION_ARTIFACT_KEY:\s*\$\{\{\s*secrets\.CODEX_AUTH_JSON\s*\}\}/u);
});

test('artifact key provisioning preserves an existing Remote Config key', () => {
  const existing = 'stable-event-description-key-with-at-least-32-chars';
  const existingTemplate = {
    parameters: {
      [EVENT_DESCRIPTION_ARTIFACT_KEY_NAME]: { defaultValue: { value: existing } },
    },
  };
  const kept = stageEventDescriptionArtifactKey(existingTemplate, 'candidate-that-must-not-replace-it');
  assert.equal(kept.changed, false);
  assert.equal(kept.value, existing);

  const staged = stageEventDescriptionArtifactKey({ parameters: {} }, existing);
  assert.equal(staged.changed, true);
  assert.equal(staged.value, existing);
  assert.equal(staged.template.parameters[EVENT_DESCRIPTION_ARTIFACT_KEY_NAME].defaultValue.value, existing);
});

test('merge job falls back to the immutable run snapshot when moving main is incomplete', () => {
  const validationStart = workflow.indexOf('- name: Validate main snapshot runtime');
  const recoveryStart = workflow.indexOf('- name: Recover immutable run snapshot');
  const setupStart = workflow.indexOf('- name: Setup Node.js', recoveryStart);
  assert.ok(validationStart >= 0, 'main snapshot validation step not found');
  assert.ok(recoveryStart > validationStart, 'immutable snapshot recovery must follow validation');
  assert.ok(setupStart > recoveryStart, 'runtime setup must follow immutable snapshot recovery');

  const validation = workflow.slice(validationStart, recoveryStart);
  const recovery = workflow.slice(recoveryStart, setupStart);
  for (const requiredPath of [
    'package.json',
    'package-lock.json',
    'scripts/merge-event-description-rewrites.mjs',
    'scripts/assemble-events-dataset.mjs',
    'scripts/load-rc-env.mjs',
    'scripts/lib/open-data-refresh-pr.sh',
    'scripts/lib/compare-merge-base.sh',
    'scripts/ci/pr-body-check-gate.mjs',
    'data/events-description-rewrites.json',
    'data/events.json',
    'public/data/events.json',
  ]) {
    assert.match(validation, new RegExp(requiredPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(validation, /echo 'ready=true' >> "\$GITHUB_OUTPUT"/u);
  assert.match(validation, /echo 'ready=false' >> "\$GITHUB_OUTPUT"/u);
  assert.match(recovery, /if: steps\.main_snapshot\.outputs\.ready != 'true'/u);
  assert.match(recovery, /ref: \$\{\{ github\.sha \}\}/u);
});

test('workflow defaults stay linked to the planner defaults', () => {
  assert.match(workflow, new RegExp(`default: '${DEFAULT_SHARD_COUNT}'`));
  assert.match(workflow, new RegExp(`default: '${DEFAULT_EVENTS_PER_SHARD}'`));
  assert.match(workflow, /cron: '0 \* \* \* \*'/u);
  assert.match(workflow, /loop_clock:/u);
  assert.match(workflow, /\[loop-clock \{0\}\]/u);
  assert.match(workflow, /check-event-description-admission\.mjs/u);
  assert.match(workflow, /--recent-stats-dir/u);
});

test('generated data PR body describes deterministic rejection resolution without an unmeasured performance claim', () => {
  assert.match(workflow, /voci accettate e quelle di rifiuto dello stesso evento sono risolte in modo deterministico/u);
  assert.doesNotMatch(workflow, /merge elimina la memoria/u);
});

test('admission skip summary does not execute shell command substitutions', () => {
  assert.match(workflow, /printf '%s\\n' "- Esito: saltata prima del plan; motivo: \$\{reason\} \(\$\{detail\}\)\."/u);
  assert.doesNotMatch(workflow, /motivo: `\$reason`/u);
});

test('the rewriter never has more batches in flight than the broker has lanes, and the input cap covers the shard', () => {
  const lanes = Number(workflow.match(/broker_max_concurrency: '(\d)'/u)?.[1]);
  const batches = Number(workflow.match(/--parallel-batches (\d)/u)?.[1]);
  assert.ok(lanes > 1);
  assert.equal(batches, lanes);
  // 299,452 characters covered 31 of the 40 events of a shard (run 52560428637).
  const cap = Number(workflow.match(/--max-total-input-chars (\d+)/u)?.[1]);
  assert.ok(cap >= DEFAULT_EVENTS_PER_SHARD * 10_000, `cap ${cap}`);
});

test('GitHub Actions reads use bounded retry and keep optional observations optional', () => {
  assert.match(workflow, /scripts\/ci\/run-gh-read\.mjs/u);
  assert.match(workflow, /node scripts\/load-rc-env\.mjs --only-env=GITHUB_PAT/u);
  assert.doesNotMatch(workflow, /^\s+gh run list\s*\\/mu);
  assert.doesNotMatch(workflow, /^\s+gh pr list\s*\\/mu);

  const admissionStart = workflow.indexOf('- name: Check rewrite admission');
  const previousStateStart = workflow.indexOf('- name: Read previous run state');
  const sourceStart = workflow.indexOf('- name: Locate latest private crawl input');
  const recentStart = workflow.indexOf('- name: Download recent successful run state');
  const nextStep = (start) => workflow.indexOf('\n      - name: ', start + 1);
  const admission = workflow.slice(admissionStart, previousStateStart);
  const previousState = workflow.slice(previousStateStart, sourceStart);
  const source = workflow.slice(sourceStart, recentStart);
  const recent = workflow.slice(recentStart, nextStep(recentStart));

  assert.match(admission, /node scripts\/ci\/run-gh-read\.mjs run list/u);
  assert.match(admission, /node scripts\/ci\/run-gh-read\.mjs pr list/u);
  assert.doesNotMatch(admission, /continuing without/u);
  assert.match(previousState, /continuing without historical state/u);
  assert.match(source, /continuing without incremental input/u);
  assert.match(source, /has_incremental=false/u);
  assert.match(recent, /continuing without historical throughput state/u);
  assert.match(recent, /recent-run-ids\.txt/u);
});

test('planner emits every workflow output without replacing existing step outputs', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'event-description-plan-'));
  const outputPath = path.join(root, 'github-output');
  writeFileSync(outputPath, 'existing=kept\n');

  const stdout = execFileSync(process.execPath, [
    path.join(process.cwd(), 'scripts/plan-event-description-rewrite.mjs'),
    '--requested-shards', String(DEFAULT_SHARD_COUNT),
    '--requested-events-per-shard', String(DEFAULT_EVENTS_PER_SHARD),
    '--github-output', outputPath,
  ], { encoding: 'utf8' });
  const plan = JSON.parse(stdout);
  const outputs = Object.fromEntries(readFileSync(outputPath, 'utf8').trim().split('\n').map((line) => {
    const separator = line.indexOf('=');
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));

  assert.deepEqual(outputs, {
    existing: 'kept',
    effective_shards: String(plan.effectiveShards),
    events_per_shard: String(plan.eventsPerShard),
    quota_error_threshold: String(plan.quotaErrorThreshold),
    circuit_breaker_threshold: String(plan.circuitBreakerThreshold),
    shard_matrix: JSON.stringify(plan.shardMatrix),
    direction: plan.direction,
    reason: plan.reason,
  });
});

test('adaptive planner stays dependency-free for its no-npm-ci workflow job', () => {
  const { files, packageImports } = scanImportClosure({
    entries: ['scripts/plan-event-description-rewrite.mjs'],
  });
  assert.equal(packageImports.length, 0);
  assert.deepEqual(files, [
    'scripts/lib/event-description-throughput-plan.mjs',
    'scripts/plan-event-description-rewrite.mjs',
  ]);
});

test('pre-install shard initialization stays dependency-free', () => {
  const initializationStart = workflow.indexOf('- name: Initialize private shard artifact');
  const setupStart = workflow.indexOf('- name: Setup Node.js', initializationStart);
  assert.ok(initializationStart >= 0, 'pre-install initialization step not found');
  assert.ok(setupStart > initializationStart, 'initialization must remain before runtime setup');
  const initialization = workflow.slice(initializationStart, setupStart);
  assert.match(initialization, /node scripts\/initialize-event-description-shard\.mjs/u);
  assert.doesNotMatch(initialization, /node scripts\/event-description-rewrite\.mjs/u);

  const { files, packageImports } = scanImportClosure({
    entries: ['scripts/initialize-event-description-shard.mjs'],
  });
  assert.equal(packageImports.length, 0);
  assert.deepEqual(files, [
    'scripts/initialize-event-description-shard.mjs',
    'scripts/lib/event-description-empty-shard.mjs',
    'scripts/lib/event-description-throughput-plan.mjs',
  ]);
});

test('hash partition is deterministic, disjoint and exhaustive', () => {
  const queue = Array.from({ length: 97 }, (_, index) => ({ id: `event-${index}` }));
  const first = partitionQueue(queue, 4);
  const second = partitionQueue(queue, 4);
  assert.deepEqual(first, second);

  const memberships = new Map();
  for (const [shardIndex, shard] of first.entries()) {
    for (const record of shard) {
      assert.equal(memberships.has(record.id), false, `duplicate ${record.id}`);
      memberships.set(record.id, shardIndex);
    }
  }
  assert.deepEqual([...memberships.keys()].sort(), queue.map((record) => record.id).sort());
  assert.deepEqual(selectShardQueue(queue, { shardCount: 4, shardIndex: 2, limit: 3 }), first[2].slice(0, 3));
});

test('cache merge is idempotent and stable when shard artifacts overlap', () => {
  const base = { schemaVersion: 1, entries: { base: { id: 'base', value: 'main' } } };
  const shards = [
    { entries: { one: { id: 'one' }, duplicate: { id: 'duplicate', value: 'z' } } },
    { entries: { two: { id: 'two' }, duplicate: { id: 'duplicate', value: 'a' } } },
  ];
  const merged = mergeRewriteCaches(base, shards);
  const repeated = mergeRewriteCaches(merged, shards);
  assert.deepEqual(repeated.entries, merged.entries);
  assert.equal(merged.entries.base.value, 'main');
  assert.equal(merged.entries.duplicate.value, 'a');
});

test('rejection memory contains only safe fields and follows cooldown and parking', () => {
  const sourceHash = sourceDescriptionHash({ description: 'Synthetic private source prose.' });
  const memory = {};
  const event = { id: 'event-memory', sourceDescriptionHash: sourceHash };
  const first = recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T00:00:00.000Z') });
  assert.deepEqual(Object.keys(first).sort(), [
    'code', 'id', 'lastAttemptAt', 'policyVersion', 'promptVersion', 'rejectedRuns', 'sourceDescriptionHash',
  ]);
  assert.doesNotMatch(JSON.stringify(memory), /Synthetic private source prose|rewrite text/u);
  assert.equal(rejectionStatus(first, { id: event.id, sourceHash, now: new Date('2026-10-07T00:30:00.000Z') }), 'waiting');
  assert.equal(rejectionStatus(first, { id: event.id, sourceHash, now: new Date('2026-10-07T01:00:00.000Z') }), 'retryable');
  const second = recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T01:00:00.000Z') });
  assert.equal(second.rejectedRuns, 2);
  assert.equal(rejectionStatus(second, { id: event.id, sourceHash, now: new Date('2026-10-07T02:59:59.000Z') }), 'waiting');
  assert.equal(rejectionStatus(second, { id: event.id, sourceHash, now: new Date('2026-10-07T03:00:00.000Z') }), 'retryable');
  const third = recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T03:00:00.000Z') });
  assert.equal(third.rejectedRuns, 3);
  assert.equal(rejectionStatus(third, { id: event.id, sourceHash, now: new Date('2026-10-07T03:01:00.000Z') }), 'parked');
  assert.equal(rejectionStatus(third, {
    id: event.id,
    sourceHash,
    now: new Date('2026-10-07T03:01:00.000Z'),
    policyVersion: `${EVENT_DESCRIPTION_POLICY_VERSION}-next`,
  }), 'retryable');
  assert.equal(third.policyVersion, EVENT_DESCRIPTION_POLICY_VERSION);
  assert.equal(third.promptVersion, EVENT_DESCRIPTION_PROMPT_VERSION);
});

test('parked unchanged fallback is skipped until policy or prompt changes', () => {
  const sourceHash = sourceDescriptionHash({ description: 'Synthetic source with no additional supported wording.' });
  const event = { id: 'event-parked-unchanged', sourceDescriptionHash: sourceHash };
  const memory = {};
  recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T00:00:00.000Z') });
  recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T01:00:00.000Z') });
  recordRejectionMemory(memory, event, 'new-name', { now: new Date('2026-10-07T03:00:00.000Z') });
  const parkedUnchanged = recordRejectionMemory(memory, event, 'parked-unchanged', {
    now: new Date('2026-10-07T04:00:00.000Z'),
  });

  assert.equal(rejectionStatus(parkedUnchanged, { id: event.id, sourceHash, now: new Date('2026-10-07T05:00:00.000Z') }), 'parked');
  assert.equal(isParkedUnchangedRejection(parkedUnchanged, { id: event.id, sourceHash }), true);
  assert.equal(isParkedUnchangedRejection(parkedUnchanged, {
    id: event.id,
    sourceHash,
    policyVersion: `${EVENT_DESCRIPTION_POLICY_VERSION}-next`,
  }), false);
  assert.equal(isParkedUnchangedRejection(parkedUnchanged, {
    id: event.id,
    sourceHash,
    promptVersion: `${EVENT_DESCRIPTION_PROMPT_VERSION}-next`,
  }), false);
  assert.equal(isParkedUnchangedRejection(parkedUnchanged, {
    id: event.id,
    sourceHash: sourceDescriptionHash({ description: 'Changed synthetic source.' }),
  }), false);
});

test('input-budget skips do not consume definitive rejection memory', () => {
  assert.equal(shouldPersistRejectionMemory({ definitive: true, code: 'input-budget' }), false);
  assert.equal(shouldPersistRejectionMemory({ definitive: true, code: 'new-name' }), true);
  assert.equal(shouldPersistRejectionMemory({ definitive: false, code: 'new-name' }), false);
});

test('selection ranks never-attempted events ahead of retries and reports queue states', () => {
  assert.equal(compareQueueAttemptPriority({ selectionClass: 'new' }, { selectionClass: 'retryable' }) < 0, true);
  assert.equal(compareQueueAttemptPriority({ selectionClass: 'retryable' }, { selectionClass: 'new' }) > 0, true);
  const hashes = ['a', 'b', 'c', 'd', 'e'].map((suffix) => sourceDescriptionHash({ description: `Synthetic source ${suffix}.` }));
  const dataset = { events: hashes.map((hash, index) => ({ id: `event-${index}`, sourceDescriptionHash: hash })) };
  const memory = {};
  recordRejectionMemory(memory, { id: 'event-1', sourceDescriptionHash: hashes[1] }, 'new-name', { now: new Date('2026-10-06T20:00:00.000Z') });
  recordRejectionMemory(memory, { id: 'event-2', sourceDescriptionHash: hashes[2] }, 'new-name', { now: new Date('2026-10-06T00:00:00.000Z') });
  recordRejectionMemory(memory, { id: 'event-2', sourceDescriptionHash: hashes[2] }, 'new-name', { now: new Date('2026-10-06T01:00:00.000Z') });
  recordRejectionMemory(memory, { id: 'event-2', sourceDescriptionHash: hashes[2] }, 'new-name', { now: new Date('2026-10-06T03:00:00.000Z') });
  recordRejectionMemory(memory, { id: 'event-3', sourceDescriptionHash: hashes[3] }, 'new-name', { now: new Date('2026-10-06T23:30:00.000Z') });
  const cache = { entries: {}, rejections: memory };
  const sourceRecords = [
    { id: 'event-0', sourceDescriptionHash: hashes[0] },
    { id: 'event-1', sourceDescription: '' },
    { id: 'event-2', sourceDescriptionHash: sourceDescriptionHash({ description: 'Different source prose.' }) },
    { id: 'event-3', sourceDescriptionHash: hashes[3] },
  ];
  assert.equal(queueStateForEvent(dataset.events[0], cache, { now: new Date('2026-10-07T00:00:00.000Z') }), 'new');
  assert.equal(queueStateForEvent(dataset.events[1], cache, { now: new Date('2026-10-07T00:00:00.000Z') }), 'retryable');
  assert.equal(queueStateForEvent(dataset.events[2], cache, { now: new Date('2026-10-07T00:00:00.000Z') }), 'parked');
  assert.equal(queueStateForEvent(dataset.events[3], cache, { now: new Date('2026-10-07T00:00:00.000Z') }), 'waiting');
  assert.deepEqual(summarizeRewriteQueue(dataset, cache, {
    now: new Date('2026-10-07T00:00:00.000Z'),
    sourceRecords,
  }), {
    pending: 5,
    toAttempt: 3,
    neverAttempted: 2,
    retryable: 1,
    waitingRetry: 1,
    parked: 1,
    accepted: 0,
    pendingWithoutInputText: 2,
    pendingWithMismatchedSourceFingerprint: 1,
    workable: 4,
  });
});

test('queue accepts only policy-displayable rewrites and keeps already visible content closed', () => {
  const makeEntry = (id, sourceHash, descriptions) => ({
    id,
    sourceDescriptionHash: sourceHash,
    description: descriptions.it,
    descriptionByLocale: descriptions,
    model: EVENT_DESCRIPTION_REWRITE_MODEL,
    promptVersion: EVENT_DESCRIPTION_PROMPT_VERSION,
    rewrittenAt: '2026-12-28T08:00:00.000Z',
  });
  const safeDescriptions = {
    it: 'L’appuntamento propone attività culturali. La scheda riporta informazioni per i visitatori.',
    en: 'The event presents cultural activities. The listing provides information for visitors.',
    de: 'Die Veranstaltung bietet kulturelle Aktivitäten. Der Eintrag enthält Informationen für Besucher.',
    fr: 'Le rendez-vous propose des activités culturelles. La fiche donne des informations aux visiteurs.',
  };

  const policyEvent = {
    id: 'event-policy-cache',
    title: 'Visita culturale',
    venue: 'Sala civica',
    price: { amount: 10, currency: 'CHF', isFree: false },
    sourceDescription: 'An event welcomes visitors. The listing describes cultural activities for the public.',
  };
  const policyHash = sourceDescriptionHash({ description: policyEvent.sourceDescription });
  const rejectedDescriptions = {
    it: 'L’ingresso costa 10 CHF. La visita si svolge alla Sala civica.',
    en: 'Admission costs 10 CHF. The visit takes place at the civic hall.',
    de: 'Der Eintritt kostet 10 CHF. Der Besuch findet im Stadtsaal statt.',
    fr: 'L’entrée coûte 10 CHF. La visite a lieu dans la salle civique.',
  };
  const policyEntry = makeEntry(policyEvent.id, policyHash, rejectedDescriptions);
  const policyCache = { entries: { [rewriteCacheKey(policyEvent.id, policyHash)]: policyEntry } };
  const policyRecord = { ...policyEvent, sourceDescriptionHash: policyHash };
  const policyDatasetEvent = { id: policyEvent.id, sourceDescriptionHash: policyHash, price: policyEvent.price };

  assert.equal(isValidRewriteCacheEntry(policyEntry, { id: policyEvent.id, sourceHash: policyHash }), true);
  assert.equal(queueStateForEvent(policyDatasetEvent, policyCache, { sourceRecord: policyRecord }), 'new');

  const oldHash = sourceDescriptionHash({ description: 'The earlier synthetic source mentions a different visit.' });
  const oldSourceDescription = 'The earlier synthetic source mentions a different visit.';
  const currentRecord = {
    id: 'event-hash-mismatch',
    sourceDescription: 'A new synthetic source announces a local gathering for visitors.',
  };
  const currentHash = sourceDescriptionHash({ description: currentRecord.sourceDescription });
  const oldEntry = makeEntry(currentRecord.id, oldHash, safeDescriptions);
  const mismatchCache = { entries: { [rewriteCacheKey(currentRecord.id, oldHash)]: oldEntry } };
  const mismatchEvent = { id: currentRecord.id, sourceDescriptionHash: currentHash };
  assert.equal(queueStateForEvent(mismatchEvent, mismatchCache, {
    sourceRecord: { ...currentRecord, sourceDescriptionHash: currentHash },
  }), 'new');

  const visibleRecord = {
    id: 'event-already-visible',
    sourceDescription: 'A synthetic cultural listing shares local visitor information.',
  };
  const visibleHash = sourceDescriptionHash({ description: visibleRecord.sourceDescription });
  const visibleEntry = makeEntry(visibleRecord.id, visibleHash, safeDescriptions);
  const visibleEvent = {
    id: visibleRecord.id,
    sourceDescriptionHash: visibleHash,
    description: safeDescriptions.it,
    descriptionByLocale: safeDescriptions,
    descriptionRewriteValidated: true,
  };
  const visibleCache = { entries: { [rewriteCacheKey(visibleRecord.id, visibleHash)]: visibleEntry } };
  assert.equal(queueStateForEvent(visibleEvent, visibleCache, {
    sourceRecord: { ...visibleRecord, sourceDescriptionHash: visibleHash },
  }), 'accepted');

  const summary = summarizeRewriteQueue({ events: [policyDatasetEvent, mismatchEvent, visibleEvent] }, {
    entries: { ...policyCache.entries, ...mismatchCache.entries, ...visibleCache.entries },
  }, {
    sourceRecords: [
      policyRecord,
      { id: currentRecord.id, sourceDescription: oldSourceDescription, sourceDescriptionHash: oldHash },
      { ...visibleRecord, sourceDescriptionHash: visibleHash },
    ],
  });
  assert.equal(summary.accepted, 1);
  assert.equal(summary.pending, 2);
  assert.equal(summary.pendingWithMismatchedSourceFingerprint, 1);

  const rewriteSource = readFileSync(path.join(process.cwd(), 'scripts/event-description-rewrite.mjs'), 'utf8');
  assert.match(rewriteSource, /queueStateForEvent\(\{ \.\.\.current, sourceDescriptionHash: hash \}, cache, \{ sourceRecord: record \}\)/u);
  assert.match(rewriteSource, /if \(state === 'accepted'\) continue/u);
  assert.match(rewriteSource, /isParkedUnchangedRejection\(cache\.rejections\?\.\[recordKey\]/u);
  assert.doesNotMatch(rewriteSource, /if \(isValidRewriteCacheEntry\(cached/u);
});

test('rejection deltas merge deterministically and accepted entries clear memory', () => {
  const sourceHash = sourceDescriptionHash({ description: 'Synthetic source for deterministic merge.' });
  const event = { id: 'event-merge-rejection', sourceDescriptionHash: sourceHash };
  const first = {};
  const second = {};
  recordRejectionMemory(first, event, 'new-name', { now: new Date('2026-10-07T00:00:00.000Z') });
  recordRejectionMemory(second, event, 'new-name', { now: new Date('2026-10-07T01:00:00.000Z') });
  recordRejectionMemory(second, event, 'new-name', { now: new Date('2026-10-07T03:00:00.000Z') });
  const key = `${event.id}::${sourceHash}`;
  const accepted = { id: event.id, sourceDescriptionHash: sourceHash, value: 'accepted' };
  const merged = mergeRewriteCaches({ entries: {}, rejections: {} }, [
    { entries: {}, rejections: first },
    { entries: { [key]: accepted }, rejections: second },
  ]);
  assert.equal(merged.rejections[key], undefined);
  const repeated = mergeRewriteCaches(merged, [{ entries: {}, rejections: second }]);
  assert.deepEqual({ entries: repeated.entries, rejections: repeated.rejections, schemaVersion: repeated.schemaVersion }, {
    entries: merged.entries,
    rejections: merged.rejections,
    schemaVersion: merged.schemaVersion,
  });
  assert.equal(merged.mergeStats.duplicateRejectionKeys, 1);
});

test('quota state steps down, holds below threshold, and ramps up without errors', () => {
  assert.deepEqual(adaptThroughput({ requestedShards: 3, requestedEventsPerShard: 40 }), {
    shards: 3,
    eventsPerShard: 40,
    direction: 'default',
    reason: 'no-previous-run-state',
  });
  assert.deepEqual(adaptThroughput({
    requestedShards: 4,
    requestedEventsPerShard: 40,
    previousState: { effectiveShards: 3, eventsPerShard: 40, quotaErrors: 2 },
  }), {
    shards: 2,
    eventsPerShard: 32,
    direction: 'down',
    reason: 'previous-run-quota-errors-2',
  });
  assert.deepEqual(adaptThroughput({
    requestedShards: 4,
    requestedEventsPerShard: 40,
    previousState: { effectiveShards: 3, eventsPerShard: 40, quotaErrors: 1 },
  }).direction, 'hold');
  assert.deepEqual(adaptThroughput({
    requestedShards: 4,
    requestedEventsPerShard: 40,
    previousState: { effectiveShards: 2, eventsPerShard: 32, quotaErrors: 0 },
  }), {
    shards: 3,
    eventsPerShard: 40,
    direction: 'up',
    reason: 'previous-run-without-quota-errors',
  });
});

test('broker failure classification drives exponential backoff', () => {
  assert.equal(classifyCodexFailure(new Error('HTTP 429 rate limit exceeded')), 'quota');
  assert.equal(classifyCodexFailure(new Error('Codex auth broker execution timed out')), 'timeout');
  assert.equal(classifyCodexFailure(new Error('Codex auth broker temporarily unavailable')), 'transport');
  assert.equal(exponentialBackoffMs(1, 100, 350), 100);
  assert.equal(exponentialBackoffMs(2, 100, 350), 200);
  assert.equal(exponentialBackoffMs(3, 100, 350), 350);
});
