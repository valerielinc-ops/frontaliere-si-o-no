// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs script, no type declarations
import {
  LEDGER_KEY,
  MAX_KEYS_PER_RUN,
  PURGE_BATCH_SIZE,
  diffAgainstLedger,
  expandPurgeKeysForImportDependents,
  fingerprintStageDir,
  listingLooksTruncated,
  mergeLedger,
  missingRequiredCodeKeys,
  parseLedger,
  parseTransferredKeys,
  planPurge,
  purgeDeadline,
  purgeInBatches,
  readStageAssetSources,
  selectPurgeKeys,
} from '@/scripts/ci/purge-changed-cdn-assets.mjs';

/**
 * NX-SKEW-2b (Refs #9465 / #8612): the CDN purge follows the STATE of R2 against
 * a ledger of what was last purged successfully, not the rclone log of one run.
 *
 * Failure title if this goes red:
 *   «Purge CDN assets: upload interrotto non purgato, ledger R2 ignorato»
 *
 * The sequence this guards: run A uploads assets/shared-services.js and dies
 * (or another prefix fails, ok=0) before purging; run B re-runs, rclone sees
 * the key "Unchanged skipping", its log is empty — and with a log-only purge
 * nobody ever purges it, so the edge serves the old bytes for the full 7-day
 * max-age (deploy 36706485937, 30-09).
 *
 * The time limits on every R2 call (the reason #11318 was reverted) are
 * guarded separately by tests/r2-calls-bounded.test.ts.
 */

const ROOT = resolve(import.meta.dirname, '..');
const PREP = readFileSync(resolve(ROOT, 'scripts/lib/deploy-it-pages-prep.sh'), 'utf-8');

const OLD = '0'.repeat(32);
const NEW = 'f'.repeat(32);
const SAME = 'a'.repeat(32);
const NOW = new Date('2026-10-03T12:00:00Z');

/** The ledger the prep script starts from when R2 holds none yet (read from the script itself). */
const BOOTSTRAP_LEDGER = PREP.match(/printf '(\{"version":1,"keys":\{\}\})\\n' > "\$_pdir\/ledger-in\.json"/)?.[1] ?? '';

const ledgerOf = (keys: Record<string, string>) => ({ version: 1, updatedAt: '2026-10-02T00:00:00Z', build_id: 'prev', keys });
const stateOf = (entries: Record<string, string>) =>
  Object.fromEntries(Object.entries(entries).map(([name, fp]) => [`assets/${name}`, fp]));

/** The full decision the script makes, without the network: plan → select → purge → merge. */
function runOnce({
  logText = '',
  current,
  ledger,
  failBatch = () => false,
  batchSize = PURGE_BATCH_SIZE,
}: {
  logText?: string;
  current: Record<string, string> | null;
  ledger: object | null;
  failBatch?: (urls: string[]) => boolean;
  batchSize?: number;
}) {
  const logKeys = parseTransferredKeys(logText, 'assets');
  const plan = planPurge({ logKeys, current, ledger });
  const { selected } = selectPurgeKeys(plan.candidates);
  const purgeCalls: string[][] = [];
  const result = purgeInBatches(selected, {
    size: batchSize,
    purgeBatch: (urls: string[]) => {
      purgeCalls.push(urls);
      if (failBatch(urls)) throw new Error('cloudflare 500');
    },
  });
  const next =
    plan.mode === 'log-only'
      ? null
      : mergeLedger({
          previous: ledger,
          current,
          purgedKeys: result.purgedKeys,
          buildId: 'run',
          now: NOW,
          keepUnlisted: plan.truncated === true,
        });
  return { plan, selected, purgeCalls, result, next };
}

describe('purge follows R2 state, not one run\'s upload log', () => {
  it('interrupted upload: key new in R2, log EMPTY → still purged on the next run', () => {
    const current = stateOf({ 'shared-services.js': NEW, 'App.js': SAME });
    const ledger = ledgerOf({ 'assets/shared-services.js': OLD, 'assets/App.js': SAME });
    const { plan, selected } = runOnce({ logText: '', current, ledger });
    expect(plan.mode).toBe('ledger');
    expect(selected).toEqual(['assets/shared-services.js']);
  });

  it('the log-only purge selects nothing for the same case (what the ledger fixes)', () => {
    const { plan, selected } = runOnce({ logText: '', current: null, ledger: null });
    expect(plan.mode).toBe('log-only');
    expect(selected).toEqual([]);
  });

  it('a key unchanged between ledger and R2 is not purged (warm edge preserved)', () => {
    const current = stateOf({ 'App.js': SAME, 'it-core.js': SAME });
    const ledger = ledgerOf({ 'assets/App.js': SAME, 'assets/it-core.js': SAME });
    expect(diffAgainstLedger(current, ledger)).toEqual([]);
    const { selected, purgeCalls, next } = runOnce({ current, ledger });
    expect(selected).toEqual([]);
    expect(purgeCalls).toEqual([]);
    expect(next!.keys).toEqual(ledger.keys);
  });

  it('a key new to R2 and absent from the ledger is purged', () => {
    expect(diffAgainstLedger(stateOf({ 'NewChunk.js': NEW }), ledgerOf({}))).toEqual(['assets/NewChunk.js']);
  });

  it('this run\'s uploads are purged too, even if the ledger already matches (belt and braces)', () => {
    const current = stateOf({ 'router.js': SAME });
    const ledger = ledgerOf({ 'assets/router.js': SAME });
    const logText = JSON.stringify({ level: 'info', msg: 'Copied (replaced existing)', object: 'router.js' });
    expect(runOnce({ logText, current, ledger }).selected).toEqual(['assets/router.js']);
  });

  it('no valid ledger: every stage key starts dirty and is recorded only after its batch succeeds (review of #11508)', () => {
    // An earlier run uploaded NEW for a.js and its purge failed: R2 already
    // holds NEW, the edge still serves OLD, and this run's upload log is empty.
    // A baseline read from R2 would call a.js clean; the empty ledger does not.
    const bootstrap = parseLedger(BOOTSTRAP_LEDGER);
    expect(bootstrap, 'the prep script must start from an empty v1 ledger').toEqual({ version: 1, keys: {} });

    const failed = runOnce({ current: stateOf({ 'a.js': NEW }), ledger: bootstrap, failBatch: () => true });
    expect(failed.plan.mode).toBe('ledger');
    expect(failed.selected).toEqual(['assets/a.js']);
    expect(failed.next!.keys).not.toHaveProperty('assets/a.js');

    const ok = runOnce({ current: stateOf({ 'a.js': NEW }), ledger: failed.next });
    expect(ok.selected).toEqual(['assets/a.js']);
    expect(ok.next!.keys['assets/a.js']).toBe(NEW);
  });
});

describe('a purge budget keeps the progress (deploy 37271618085: 27,177 keys, 12,570 in 300 s)', () => {
  it('stops starting batches at the deadline; the ledger keeps the purged keys and the next run finishes the rest', () => {
    const current = stateOf({ 'a.js': NEW, 'b.js': NEW, 'c.js': NEW, 'd.js': NEW });
    const bootstrap = parseLedger(BOOTSTRAP_LEDGER);
    let clock = 0;
    const seen: number[] = [];
    const first = purgeInBatches(Object.keys(current).sort(), {
      size: 2,
      deadline: 1,
      now: () => clock,
      purgeBatch: (_urls: string[], { remainingMs }: { remainingMs: number }) => {
        seen.push(remainingMs);
        clock += 1;
      },
    });
    expect(first.purgedKeys).toEqual(['assets/a.js', 'assets/b.js']);
    expect(first.notAttempted).toEqual(['assets/c.js', 'assets/d.js']);
    expect(first.failed).toEqual([]);
    expect(seen, 'a batch never gets more time than the budget has left').toEqual([1]);

    const afterFirst = mergeLedger({ previous: bootstrap, current, purgedKeys: first.purgedKeys, buildId: 'r1', now: NOW });
    expect(diffAgainstLedger(current, afterFirst)).toEqual(['assets/c.js', 'assets/d.js']);

    const second = runOnce({ current, ledger: afterFirst });
    expect(second.selected).toEqual(['assets/c.js', 'assets/d.js']);
    expect(diffAgainstLedger(current, second.next)).toEqual([]);
  });

  it('a budget only applies with a ledger to remember what it left untried (review of #11641)', () => {
    expect(purgeDeadline('ledger', 255_000, 1_000)).toBe(256_000);
    expect(purgeDeadline('ledger', 0, 1_000)).toBe(Infinity);
    expect(purgeDeadline('log-only', 255_000, 1_000)).toBe(Infinity);

    // Acceptance: log-only, budget already spent, an executable key in the
    // log → it is still attempted, not dropped with the log.
    const logText = JSON.stringify({ level: 'info', msg: 'Copied (replaced existing)', object: 'router.js' });
    const plan = planPurge({ logKeys: parseTransferredKeys(logText, 'assets'), current: null, ledger: null });
    expect(plan.mode).toBe('log-only');
    let clock = 10;
    const r = purgeInBatches(plan.candidates, {
      deadline: purgeDeadline(plan.mode, 1, 0),
      now: () => clock,
      purgeBatch: () => { clock += 1; },
    });
    expect(r.purgedKeys).toEqual(['assets/router.js']);
    expect(r.notAttempted).toEqual([]);
  });

  it('without a deadline every batch is attempted', () => {
    const r = purgeInBatches(['assets/a.js', 'assets/b.js', 'assets/c.js'], { size: 1, purgeBatch: () => {} });
    expect(r.purgedKeys).toHaveLength(3);
    expect(r.notAttempted).toEqual([]);
  });
});

describe('the ledger records only what was actually purged', () => {
  it('one batch of two fails → its keys keep the old fingerprint and are the only ones retried', () => {
    const names = ['a.js', 'b.js', 'c.js', 'd.js'];
    const current = stateOf(Object.fromEntries(names.map((n) => [n, NEW])));
    const ledger = ledgerOf(Object.fromEntries(names.map((n) => [`assets/${n}`, OLD])));
    const failing = new Set(['assets/c.js', 'assets/d.js']);
    const first = runOnce({
      current,
      ledger,
      batchSize: 2,
      failBatch: (urls) => urls.some((u) => failing.has(new URL(u).pathname.slice(1))),
    });
    expect(first.purgeCalls.length).toBe(first.result.batches);
    expect(first.result.failed.map((f: { keys: string[] }) => f.keys)).toEqual([[...failing]]);
    expect(first.next!.keys['assets/a.js']).toBe(NEW);
    expect(first.next!.keys['assets/b.js']).toBe(NEW);
    expect(first.next!.keys['assets/c.js']).toBe(OLD);
    expect(first.next!.keys['assets/d.js']).toBe(OLD);
    expect(first.next!.build_id).toBe('run');
    expect(first.next!.updatedAt).toBe(NOW.toISOString());

    // Next deploy: nothing re-uploaded (empty log), R2 unchanged.
    const second = runOnce({ current, ledger: first.next });
    expect(second.selected).toEqual([...failing]);
    expect(Object.values(second.next!.keys).every((fp) => fp === NEW)).toBe(true);
  });

  it('a key never purged and not yet in the ledger stays absent, i.e. dirty', () => {
    const current = stateOf({ 'x.js': NEW });
    const next = mergeLedger({ previous: ledgerOf({}), current, purgedKeys: [], buildId: 'b', now: NOW });
    expect(next.keys).toEqual({});
    expect(diffAgainstLedger(current, next)).toEqual(['assets/x.js']);
  });

  it('keys gone from the build drop out of the ledger (it stays one bundle in size)', () => {
    const next = mergeLedger({
      previous: ledgerOf({ 'assets/kept.js': SAME, 'assets/deleted.js': OLD }),
      current: stateOf({ 'kept.js': SAME }),
      purgedKeys: [],
      buildId: 'b',
      now: NOW,
    });
    expect(Object.keys(next.keys)).toEqual(['assets/kept.js']);
  });
});

describe('a short stage never wipes the ledger', () => {
  const names = ['a.js', 'b.js', 'c.js', 'd.js'];
  const ledger = ledgerOf(Object.fromEntries(names.map((n) => [`assets/${n}`, SAME])));

  it('stage under half the ledger → listed keys still diffed and purged, unlisted keys kept', () => {
    const { plan, selected, next } = runOnce({ current: stateOf({ 'a.js': NEW }), ledger });
    expect(plan.truncated).toBe(true);
    expect(selected).toEqual(['assets/a.js']);
    expect(next!.keys).toEqual({ ...ledger.keys, 'assets/a.js': NEW });
  });

  it('a stage with at least half the ledger is trusted: keys gone drop out', () => {
    const half = stateOf({ 'a.js': SAME, 'b.js': SAME });
    expect(listingLooksTruncated(half, ledger)).toBe(false);
    expect(Object.keys(runOnce({ current: half, ledger }).next!.keys)).toEqual(['assets/a.js', 'assets/b.js']);
  });

  it('an empty ledger never makes a stage look truncated', () => {
    expect(listingLooksTruncated({}, ledgerOf({}))).toBe(false);
  });
});

describe('stage fingerprints: the R2 state after a successful copy --checksum', () => {
  const dir = mkdtempSync(join(tmpdir(), 'purge-stage-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'sub'), { recursive: true });
  writeFileSync(join(dir, 'App.js'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'App.js.map'), '{"version":3}');
  writeFileSync(join(dir, 'sub', 'font.woff2'), 'woff');
  const md5 = (s: string) => createHash('md5').update(s).digest('hex');

  it('is the MD5 of each local file, keyed under the prefix, maps left out, subdirs walked', () => {
    expect(fingerprintStageDir(dir, 'assets')).toEqual({
      'assets/App.js': md5('export const a = 1;\n'),
      'assets/sub/font.woff2': md5('woff'),
    });
  });
});

describe('reverse import closure: purge unchanged importers of changed modules', () => {
  it('walks static, side-effect, dynamic, absolute, and extensionless local imports', () => {
    const sources = {
      'assets/entry.js': 'import { value } from "./shared.js"; import "./side.js"; import("./lazy");',
      'assets/lazy.js': 'export { value } from "/assets/shared.js";',
      'assets/side.js': 'export const side = true;',
      'assets/shared.js': 'export const value = 1;',
    };
    expect(expandPurgeKeysForImportDependents(['assets/shared.js'], sources)).toEqual([
      'assets/shared.js',
      'assets/entry.js',
      'assets/lazy.js',
    ]);
  });

  it('does not traverse external or computed URLs', () => {
    const sources = {
      'assets/entry.js': 'import x from "react"; import(`./${name}.js`);',
      'assets/shared.js': 'export const value = 1;',
    };
    expect(expandPurgeKeysForImportDependents(['assets/shared.js'], sources)).toEqual(['assets/shared.js']);
  });

  it('reads executable staged assets but skips maps and binary files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'purge-stage-sources-'));
    mkdirSync(join(dir, 'nested'), { recursive: true });
    writeFileSync(join(dir, 'entry.js'), 'import "./nested/shared.js";');
    writeFileSync(join(dir, 'nested', 'shared.js'), 'export const value = 1;');
    writeFileSync(join(dir, 'entry.js.map'), '{}');
    writeFileSync(join(dir, 'font.woff2'), 'woff');
    try {
      expect(readStageAssetSources(dir, 'assets')).toEqual({
        'assets/entry.js': 'import "./nested/shared.js";',
        'assets/nested/shared.js': 'export const value = 1;',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an unchanged dependent dirty when its expanded purge batch fails', () => {
    const current = stateOf({ 'shared.js': SAME, 'entry.js': SAME });
    const previous = ledgerOf({ 'assets/shared.js': SAME, 'assets/entry.js': SAME });
    const next = mergeLedger({
      previous,
      current,
      purgedKeys: [],
      attemptedKeys: ['assets/entry.js'],
      buildId: 'b',
      now: NOW,
    });
    expect(next.keys).not.toHaveProperty('assets/entry.js');
    expect(diffAgainstLedger(current, next)).toEqual(['assets/entry.js']);
  });
});

describe('the stored ledger', () => {
  it('a stored ledger that is not v1 is not trusted', () => {
    expect(parseLedger('{"version":2,"keys":{}}')).toBeNull();
    expect(parseLedger('not json')).toBeNull();
    expect(parseLedger('{"version":1,"keys":[]}')).toBeNull();
    expect(parseLedger('{"version":1,"keys":{}}')).not.toBeNull();
  });
});

describe('selection rules still hold on the ledger diff', () => {
  it('the publish gate requires every selected executable key, but ignores source maps and data', () => {
    expect(missingRequiredCodeKeys(
      ['assets/App.js', 'assets/App.js.map', 'assets/app.css', 'assets/data.json'],
      ['assets/App.js'],
    )).toEqual(['assets/app.css']);
    expect(missingRequiredCodeKeys(['assets/App.js.map', 'assets/data.json'], [])).toEqual([]);
    expect(missingRequiredCodeKeys(['assets/App.js'], ['assets/App.js'])).toEqual([]);
  });

  it('source maps are neither tracked nor purged', () => {
    const logText = JSON.stringify({ level: 'info', msg: 'Copied (new)', object: 'App.js.map' });
    const { selected } = runOnce({ logText, current: stateOf({ 'App.js': NEW }), ledger: ledgerOf({}) });
    expect(selected).toEqual(['assets/App.js']);
  });

  it('code above MAX_KEYS_PER_RUN is purged in full', () => {
    const names = Array.from({ length: MAX_KEYS_PER_RUN + 5 }, (_, i) => `c${i}.js`);
    const current = stateOf(Object.fromEntries(names.map((n) => [n, NEW])));
    const { selected } = runOnce({ current, ledger: ledgerOf({}) });
    expect(selected).toHaveLength(names.length);
  });
});

// ── deploy-it-pages-prep.sh wiring ──────────────────────────────────────────

/** Body of `_publish_cdn_r2` without comments and blank lines (nested helpers included). */
function publishBody(): string[] {
  const lines = PREP.split('\n');
  const start = lines.findIndex((l) => /^_publish_cdn_r2\(\)\s*\{/.test(l));
  expect(start, '_publish_cdn_r2 not found').toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && /^\}\s*$/.test(l));
  return lines
    .slice(start + 1, end)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
}

/** The `if` conditions enclosing line `at` (single-line `if …; fi` ignored). */
function enclosingConditions(body: string[], at: number): string[] {
  const stack: string[] = [];
  for (let i = 0; i < at; i++) {
    const l = body[i];
    if (/^(if|elif)\b/.test(l) && !/\bfi\s*$/.test(l)) {
      if (l.startsWith('elif')) stack.pop();
      stack.push(l);
    } else if (/^fi\b/.test(l)) stack.pop();
  }
  return stack;
}

describe('deploy-it-pages-prep.sh — the purge is driven by state, not gated on ok or the log', () => {
  const body = publishBody();
  const statefulAt = body.findIndex(
    (l, i) => /purge-changed-cdn-assets\.mjs "\$_assets_log" assets \\$/.test(l) && (body[i + 1] ?? '').includes('--stage-dir='),
  );

  it('invokes the stateful purge with the stage, the ledger and an output ledger', () => {
    expect(statefulAt, 'stateful purge-changed-cdn-assets.mjs call not found').toBeGreaterThan(-1);
    const call = body.slice(statefulAt, statefulAt + 3).join(' ');
    for (const flag of ['--stage-dir="$stage/assets"', '--ledger-in=', '--ledger-out=', '--build-id=']) {
      expect(call, `${flag} not wired`).toContain(flag);
    }
  });

  it('keys on the assets/ sync outcome and the ledger state — not on ok, not on a non-empty log', () => {
    const conds = enclosingConditions(body, statefulAt);
    expect(conds.filter((c) => /"\$ok"/.test(c)), 'purge gated on the whole-payload ok').toEqual([]);
    expect(conds.filter((c) => /-s "\$_assets_log"/.test(c)), 'purge gated on a non-empty upload log').toEqual([]);
    expect(conds.some((c) => /"\$assets_sync_ok" = 1/.test(c) && /"\$_ledger_state" = present/.test(c))).toBe(true);
  });

  it('the log-only fallback gets no budget (nothing would remember the keys it left)', () => {
    const fallbackAt = body.findIndex(
      (l, i) => /purge-changed-cdn-assets\.mjs "\$_assets_log" assets \\$/.test(l) && !(body[i + 1] ?? '').includes('--stage-dir='),
    );
    expect(fallbackAt, 'log-only purge call not found').toBeGreaterThan(-1);
    expect(body[fallbackAt]).not.toMatch(/CDN_PURGE_BUDGET_MS/);
    expect(body[fallbackAt - 1]).not.toMatch(/CDN_PURGE_BUDGET_MS/);
  });

  it('the stateful purge runs under its own budget, 45 s below the outer timeout', () => {
    expect(statefulAt).toBeGreaterThan(0);
    expect(body[statefulAt - 1]).toMatch(/CDN_PURGE_BUDGET_MS="\$\(\( \(_t_purge > 90 \? _t_purge - 45 : _t_purge \/ 2\) \* 1000 \)\)"/);
    expect(body[statefulAt]).toMatch(/timeout -k 10 "\$_t_purge" node scripts\/ci\/purge-changed-cdn-assets\.mjs/);
  });

  it('revalidates build/start/complete immediately before both internal purge calls', () => {
    const purges = body
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => /purge-changed-cdn-assets\.mjs "\$_assets_log" assets \\$/.test(line));
    expect(purges).toHaveLength(2);
    for (const { index } of purges) {
      expect(body.slice(Math.max(0, index - 3), index)).toContain('if _r2_revalidate_publish_window; then');
    }
    expect(PREP).toContain('_r2_revalidate_publish_window() {');
    expect(PREP).toContain('cdn-build-id.txt cdn-publish-start-id.txt cdn-publish-complete-id.txt');
    expect(PREP).toContain('[ "$_start" != "$_publish_token" ]');
    expect(PREP).toContain('_publish_nonce');
    expect(PREP).toContain('od -An -N8 -tu8 /dev/urandom');
    expect(PREP).toContain("printf '%020s' \"$_publish_nonce\" | tr ' ' 0");
    expect(PREP).not.toContain('BASHPID');
    expect(PREP).toContain('--require-code-complete');
  });

  it('reads the ledger BEFORE the assets sync; a missing one starts empty, with no R2 listing and no seed', () => {
    const readAt = body.findIndex((l) => /copyto "\$bkt\/\$_ledger_key" "\$_pdir\/ledger-in\.json"/.test(l));
    const bootAt = body.findIndex((l) => l.includes(`printf '${BOOTSTRAP_LEDGER}\\n' > "$_pdir/ledger-in.json"`));
    const assetsAt = body.findIndex((l) => /^_r2_sync \d+ "\$stage\/assets"/.test(l));
    expect(Math.min(readAt, bootAt, assetsAt)).toBeGreaterThan(-1);
    expect(readAt).toBeLessThan(bootAt);
    expect(bootAt).toBeLessThan(assetsAt);
    expect(body.filter((l) => /list-objects-v2|--seed\b/.test(l)), 'no R2 listing or seed on the push path').toEqual([]);
  });

  it('fail-open: no `return` between the ledger read and the assets sync (the deploy never waits on the ledger)', () => {
    const readAt = body.findIndex((l) => /copyto "\$bkt\/\$_ledger_key"/.test(l));
    const assetsAt = body.findIndex((l) => /^_r2_sync \d+ "\$stage\/assets"/.test(l));
    expect(body.slice(readAt, assetsAt).filter((l) => /^return\b|[;&|]\s*return\b/.test(l))).toEqual([]);
    expect(PREP).not.toContain('refusing assets/ sync');
  });

  it('a later prefix failing keeps the marker withheld and routes purge through the coherence guard', () => {
    const guardAt = body.findIndex((l) => /^if \[ "\$ok" != 1 \]; then$/.test(l));
    expect(guardAt).toBeGreaterThan(-1);
    const branch = body.slice(guardAt, body.indexOf('fi', guardAt));
    expect(branch.some((l) => l.includes('_purge_r2_changed_assets'))).toBe(true);
    expect(branch.some((l) => /cdn-build-id\.txt/.test(l))).toBe(false);
    expect(branch[branch.length - 1]).toBe('return 0');
    const markerAt = body.findIndex((l) => /copyto "\$stage\/cdn-build-id\.txt"/.test(l));
    const lastPurgeAt = body.lastIndexOf('_purge_r2_changed_assets');
    expect(markerAt, 'success path: purge first, marker after').toBeGreaterThan(lastPurgeAt);
  });

  it('the ledger is written only after the purge, no-store, outside assets/, and only releases are immutable', () => {
    expect(LEDGER_KEY.startsWith('assets/'), 'ledger inside assets/ would be in the janitor\'s scope').toBe(false);
    expect(PREP).toContain(`_ledger_key="${LEDGER_KEY}"`);
    const putAt = body.findIndex((l) => /copyto "\$_pdir\/ledger-out\.json" "\$bkt\/\$_ledger_key"/.test(l));
    expect(putAt).toBeGreaterThan(statefulAt);
    expect(body.slice(putAt, putAt + 4).join(' ')).toMatch(/Cache-Control: no-store/);
    const immutableSyncs = body.filter((l) => /_r2_sync .*immutable/.test(l));
    expect(immutableSyncs).toHaveLength(3);
    expect(immutableSyncs.some((l) => /\$_hashed_assets_stage.*assets .*immutable/.test(l))).toBe(true);
    expect(immutableSyncs.some((l) => /\$stage\/assets\/releases.*assets\/releases/.test(l))).toBe(true);
    expect(immutableSyncs.some((l) => /\$job_canon_release_dir.*job-canon\/releases\/\$DEPLOY_BUILD_ID.*immutable/.test(l))).toBe(true);
    expect(body.filter((l) => /_r2_sync .*"\$stage\/assets".*immutable/.test(l))).toEqual([]);
  });
});
