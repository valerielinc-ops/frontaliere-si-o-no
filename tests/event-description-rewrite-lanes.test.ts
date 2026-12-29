// @vitest-environment node
/**
 * The rewriter end to end, with a fake `codex` binary: batches in flight at
 * once, one breaker for all the lanes, and a retry that names what the check
 * refused. Every text here is synthetic.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sourceDescriptionHash } from '../scripts/lib/event-description-policy.mjs';

const REPO = path.resolve(__dirname, '..');
const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const daysAhead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** `codex exec … --output-last-message FILE`: reads the prompt, logs the call, writes the answer. */
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const prompt = fs.readFileSync(0, 'utf8');
const events = JSON.parse(prompt.slice(prompt.lastIndexOf('{"events":'))).events;
const log = path.join(process.env.FAKE_CODEX_DIR, 'calls.jsonl');
const write = (row) => fs.appendFileSync(log, JSON.stringify(row) + '\\n');
write({ at: 'start', ids: events.map((event) => event.id), retry: events.map((event) => event.retry ?? null) });
const good = {
  it: "L'incontro propone un momento di musica per il pubblico. La serata si svolge nella sede indicata.",
  en: 'The evening offers a moment of music for the public. It takes place at the listed venue.',
  de: 'Der Abend bietet einen musikalischen Moment für das Publikum. Er findet am genannten Ort statt.',
  fr: 'La soirée propose un moment de musique pour le public. Elle se déroule dans le lieu indiqué.',
};
const invented = { ...good, en: 'The evening offers music by the Blue Harbour Quartet. It takes place at the listed venue.' };
setTimeout(() => {
  write({ at: 'end', ids: events.map((event) => event.id) });
  const rewrites = events.map((event) => ({
    id: event.id,
    ...(process.env.FAKE_CODEX_MODE === 'invented' && !event.retry ? invented : good),
  }));
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify({ rewrites }));
}, 400);
`;

function run(events: number, args: string[], mode = 'good') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'event-rewrite-lanes-'));
  created.push(root);
  // A missing `…broker…` binary fails to start with an error the rewriter
  // reads as the broker being gone, which is what opens the breaker.
  const codex = path.join(root, mode === 'gone' ? 'broker-gone' : 'codex.cjs');
  if (mode !== 'gone') fs.writeFileSync(codex, FAKE_CODEX, { mode: 0o755 });
  const records = Array.from({ length: events }, (_, index) => {
    const description = `Synthetic private paragraph number ${index} about an evening with music, neighbours, a small stage and warm drinks for everyone who comes along.`;
    return { id: `lane-${index}`, description, sourceDescriptionHash: sourceDescriptionHash({ description }) };
  });
  fs.writeFileSync(path.join(root, 'sources.json'), JSON.stringify(records.map((record) => ({
    id: record.id, sourceDescription: record.description, sourceDescriptionHash: record.sourceDescriptionHash,
  }))));
  fs.writeFileSync(path.join(root, 'events.json'), JSON.stringify({
    events: records.map((record, index) => ({
      id: record.id, title: `Serata ${index}`, startDate: daysAhead(3), canton: 'TI', sourceDescriptionHash: record.sourceDescriptionHash,
    })),
  }));
  const result = spawnSync(process.execPath, [
    path.join(REPO, 'scripts/event-description-rewrite.mjs'),
    '--source-export', path.join(root, 'sources.json'),
    '--dataset', path.join(root, 'events.json'),
    '--cache', path.join(root, 'cache.json'),
    '--shard-count', '1',
    '--batch-size', '1',
    '--quota-backoff-base-ms', '0',
    '--quota-backoff-max-ms', '0',
    '--output-cache', path.join(root, 'accepted.json'),
    '--stats-output', path.join(root, 'stats.json'),
    ...args,
  ], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, CODEX_BIN: codex, CODEX_AUTH_BROKER_SOCKET: '', FAKE_CODEX_DIR: root, FAKE_CODEX_MODE: mode },
  });
  expect(result.status, result.stderr).toBe(0);
  const log = path.join(root, 'calls.jsonl');
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  let open = 0;
  let peak = 0;
  for (const call of calls) {
    open += call.at === 'start' ? 1 : -1;
    peak = Math.max(peak, open);
  }
  return {
    stats: JSON.parse(fs.readFileSync(path.join(root, 'stats.json'), 'utf8')),
    accepted: JSON.parse(fs.readFileSync(path.join(root, 'accepted.json'), 'utf8')),
    starts: calls.filter((call) => call.at === 'start'),
    peak,
    output: result.stdout,
  };
}

describe('event description rewriter', () => {
  it('keeps one batch in flight unless asked for more', () => {
    expect(run(4, []).peak).toBe(1);
  });

  it('two lanes share the queue: every event once, all accepted', () => {
    const { stats, accepted, starts, peak } = run(6, ['--parallel-batches', '2']);
    expect(peak).toBe(2);
    expect(starts.flatMap((call) => call.ids).sort()).toEqual(Array.from({ length: 6 }, (_, index) => `lane-${index}`));
    expect(stats).toMatchObject({ selected: 6, accepted: 6, rejected: 0, calls: 6, parallelBatches: 2 });
    expect(Object.keys(accepted.entries)).toHaveLength(6);
    expect(stats.observedElapsedMs).toBeLessThanOrEqual(stats.durationMs);
  });

  it('a failing provider stops both lanes and accounts for every event', () => {
    const { stats } = run(8, ['--parallel-batches', '2'], 'gone');
    expect(stats).toMatchObject({ circuitOpen: true, circuitReason: 'transport', accepted: 0, rejected: 8 });
    expect(stats.calls).toBeLessThan(8);
  });

  it('a retry says which words were refused, and only the model reads them', () => {
    const { stats, starts, accepted, output } = run(1, [], 'invented');
    expect(starts).toHaveLength(2);
    expect(starts[0].retry).toEqual([null]);
    expect(starts[1].retry).toEqual([{ reason: 'new-name', refused: ['Blue Harbour Quartet'] }]);
    expect(stats).toMatchObject({ accepted: 1, rejected: 0, retries: 1 });
    expect(JSON.stringify([stats, accepted])).not.toContain('Harbour');
    expect(output).not.toContain('Harbour');
  }, 30_000);
});
