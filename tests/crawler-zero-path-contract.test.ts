// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  CRAWLER_ABORT_KINDS,
  WORKDAY_COOLDOWN_ABORT_KIND,
} from '../scripts/lib/crawler-fetch-outcome.mjs';

/**
 * OBSERVER (static) — "Template crawler: uscita senza pubblicazione senza nome,
 * o prova di zero accettata senza timbro del parser".
 *
 * A run that ends without publishing leaves the exit-guard receipt
 * `total: 0, earlyExit: true`. Whether the monitor can say WHY depends on two
 * things this file pins:
 *
 *   - in the standard template, every such exit goes through
 *     `finishWithoutPublish({ kind })` with a name from `CRAWLER_ABORT_KINDS`;
 *   - the custom runners (their own `registerCrawlerSummaryGuard(` call, no
 *     template) that still give the guard no counters, or never report an
 *     abort cause, are a debt that may only shrink.
 *
 * The behaviour itself is tested in crawler-template-zero-outcome.test.ts.
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(REPO_ROOT, 'scripts');
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const runners = fs.readdirSync(SCRIPTS_DIR)
  .filter((name) => /^update-.*-jobs\.mjs$/.test(name))
  .sort()
  .map((name) => ({ name, source: fs.readFileSync(path.join(SCRIPTS_DIR, name), 'utf8') }));

/** Argument lists of every `registerCrawlerSummaryGuard(...)` call in a source. */
function summaryGuardCalls(source: string): string[][] {
  return [...source.matchAll(/registerCrawlerSummaryGuard\(([^()]*)\)/g)]
    .map((match) => match[1].split(',').map((arg) => arg.trim()).filter(Boolean));
}

describe('custom runners: zero-path debt (ratchet, may only go down)', () => {
  const customRunners = runners.filter(({ source }) => source.includes('registerCrawlerSummaryGuard('));

  it('parses every guard registration it counts', () => {
    // If a runner starts passing a call expression as an argument, the regex
    // above stops seeing that registration and the budgets below go blind.
    for (const { name, source } of customRunners) {
      const registrations = source.split('registerCrawlerSummaryGuard(').length - 1;
      expect(summaryGuardCalls(source), name).toHaveLength(registrations);
    }
  });

  it('does not grow the set of runners whose exit guard has no counters', () => {
    // A two-argument guard writes `discovered: null, parsed: null, abortKind:
    // null` on every early exit: the monitor sees a zero with no evidence.
    //
    // RATCHET (two-sided) — measured on origin/main d25732d2cca (2026-10-04),
    // after the interroll runner was instrumented. This PR instruments the
    // Giorgio Armani runner too. The budget must EQUAL the count: lower it in
    // the same PR that instruments a runner; never raise it. Reproduce with:
    //   node -e "const fs=require('fs');let n=0;for(const f of fs.readdirSync('scripts')){if(!/^update-.*-jobs\.mjs$/.test(f))continue;const s=fs.readFileSync('scripts/'+f,'utf8');if([...s.matchAll(/registerCrawlerSummaryGuard\(([^()]*)\)/g)].some(m=>m[1].split(',').filter(a=>a.trim()).length===2))n++}console.log(n)"
    // 99 → 98: update-jysk-jobs.mjs now passes `summaryCounts` as the third
    // argument. Its discovery and post-parser assignments populate the
    // counters, and both zero paths name the validated `no-jobs-parsed` kind,
    // so this runner no longer has the null-counter guard shape.
    // 98 → 97: update-fnz-jobs.mjs now passes `summaryCounts` as the third
    // argument. Its discovery and post-parser assignments populate the
    // counters, and its zero paths name the validated `no-jobs-parsed` kind,
    // so this runner no longer has the null-counter guard shape.
    const TWO_ARGUMENT_GUARD_BUDGET = 97;
    const offenders = customRunners
      .filter(({ source }) => summaryGuardCalls(source).some((args) => args.length === 2))
      .map(({ name }) => name);
    expect(
      offenders.length,
      'A runner registers the exit guard without counters. Pass a mutable counts '
        + 'object as third argument (see update-hugo-boss-jobs.mjs) instead of raising the budget.',
    ).toBeLessThanOrEqual(TWO_ARGUMENT_GUARD_BUDGET);
    // Two-sided: slack under the budget would let a NEW uninstrumented runner
    // pass in silence (the class behind the anonymous interroll receipt).
    expect(
      offenders.length,
      `RATCHET STALE: the count fell below the budget (a runner was instrumented or removed). `
        + `Lower TWO_ARGUMENT_GUARD_BUDGET to ${offenders.length} in this same PR. Offenders: ${offenders.join(', ')}`,
    ).toBeGreaterThanOrEqual(TWO_ARGUMENT_GUARD_BUDGET);
  });

  it('does not grow the set of runners that never report an abort cause', () => {
    // Custom runner = registers its own guard. "Never reports" = the source
    // neither assigns `abortKind` (`abortKind =` / `abortKind:`) nor calls
    // `markCrawlerSummaryAbortKind(`. A comment that merely mentions the word
    // does not count as reporting.
    //
    // RATCHET (two-sided) — measured on origin/main d25732d2cca (2026-10-04).
    // The budget must EQUAL the count: lower it in the same PR in which a
    // runner starts naming its bail-out; never raise it. Reproduce with:
    //   node -e "const fs=require('fs');let n=0;for(const f of fs.readdirSync('scripts')){if(!/^update-.*-jobs\.mjs$/.test(f))continue;const s=fs.readFileSync('scripts/'+f,'utf8');if(s.includes('registerCrawlerSummaryGuard(')&&!/abortKind\s*[:=]|markCrawlerSummaryAbortKind\(/.test(s))n++}console.log(n)"
    // 104 → 103: the zero-job exits in
    // update-casale-jobs.mjs, update-citta-di-lugano-jobs.mjs,
    // update-ems-chemie-jobs.mjs, update-ferrovia-retica-jobs.mjs,
    // update-helsinn-jobs.mjs, update-jysk-jobs.mjs, and
    // update-sintetica-jobs.mjs now name their bail-out. Each
    // call/assignment is in the runner's pre-return path and uses the shared
    // `no-jobs-parsed` vocabulary, so the debt count really decreased rather
    // than the guard being bypassed.
    // 103 → 102: update-capri-holdings-jobs.mjs now names its classified
    // retryable-response and connection-level fetch exits with the shared
    // `markCrawlerSummaryAbortKind` receipt before preserving stored jobs.
    // 102 → 101: update-fnz-jobs.mjs now names its zero-job bail-out. FNZ
    // also rethrows a failed Workday listing instead of converting it to an
    // empty result. The assignment is in the runner's pre-return path and
    // uses the shared `no-jobs-parsed` vocabulary, so the debt count really
    // decreased rather than the guard being bypassed.
    const NO_ABORT_KIND_BUDGET = 101;
    const offenders = customRunners
      .filter(({ source }) => !/abortKind\s*[:=]|markCrawlerSummaryAbortKind\(/.test(source))
      .map(({ name }) => name);
    expect(
      offenders.length,
      'A custom runner bails out without ever setting counts.abortKind. Name the '
        + 'exit with a CRAWLER_ABORT_KINDS value instead of raising the budget.',
    ).toBeLessThanOrEqual(NO_ABORT_KIND_BUDGET);
    expect(
      offenders.length,
      `RATCHET STALE: the count fell below the budget (a runner now names its bail-out or was removed). `
        + `Lower NO_ABORT_KIND_BUDGET to ${offenders.length} in this same PR. Offenders: ${offenders.join(', ')}`,
    ).toBeGreaterThanOrEqual(NO_ABORT_KIND_BUDGET);
  });
});

describe('JYSK runner: named zero outcomes', () => {
  const source = read('scripts/update-jysk-jobs.mjs');

  it('records both discovery and parser zero paths before returning', () => {
    expect(source).toContain("registerCrawlerSummaryGuard(JYSK_KEY, 'JYSK', summaryCounts);");
    expect(source.match(/summaryCounts\.abortKind = 'no-jobs-parsed';/g) ?? []).toHaveLength(2);
    expect(source).toContain('summaryCounts.discovered = detailUrls.length;');
    expect(source).toContain(
      'const observedJobs = Array.isArray(crawlResult?.observedJobs) ? crawlResult.observedJobs : null;',
    );
    expect(source).toContain('summaryCounts.parsed = observedJobs?.length ?? null;');

    const discoveryExit = source.indexOf('if (discovery.sourceZero)');
    const parserExit = source.indexOf('if (stats.total === 0)');
    expect(discoveryExit).toBeGreaterThan(-1);
    expect(parserExit).toBeGreaterThan(discoveryExit);

    const discoveryReturn = source.indexOf('return;', discoveryExit);
    const parserReturn = source.indexOf('return;', parserExit);
    expect(source.indexOf("summaryCounts.abortKind = 'no-jobs-parsed';", discoveryExit))
      .toBeLessThan(discoveryReturn);
    expect(source.indexOf("summaryCounts.abortKind = 'no-jobs-parsed';", parserExit))
      .toBeLessThan(parserReturn);
  });
});

describe('standard template: no unnamed exit', () => {
  const template = read('scripts/lib/crawler-template.mjs');
  const pipelineStart = template.indexOf('export async function runStandardCrawlerPipeline(');
  const pipeline = template.slice(pipelineStart);

  it('finds the pipeline body', () => {
    expect(pipelineStart).toBeGreaterThan(-1);
  });

  it('allows only named fetch exits or a parser-proven filtered-empty success', () => {
    // The transport bail-outs inside the fetch `catch` predate the single exit
    // and already name their cause. A Workday cooldown uses
    // `finishWithoutPublish` and is checked against the shared vocabulary in
    // the following test. A filtered-empty run is the one successful early
    // completion: it must be guarded by a positive discovery count and write a
    // non-abort receipt. Any other bare return is unnamed.
    const bareReturns = pipeline.split(/^\s*return;\s*$/m).slice(0, -1);
    expect(bareReturns.length).toBeGreaterThan(0);
    for (const before of bareReturns) {
      const block = before.slice(before.lastIndexOf('if ('));
      const namedFetchBoundaryExit = /counts\.abortKind\s*=\s*'(?:connection-level-fetch|retryable-http-response)'/.test(block);
      const filteredEmptySuccess = block.startsWith('if (filteredEmptySnapshot) {')
        && block.includes("lastFetchOutcome: 'filtered_empty'")
        && block.includes('earlyExit: false')
        && block.includes('exitCode: 0');
      expect(
        namedFetchBoundaryExit || filteredEmptySuccess,
        `unnamed early exit:\n${block}`,
      ).toBe(true);
    }
    expect(pipeline.match(/const filteredEmptySnapshot =([\s\S]*?);/)?.[1])
      .toMatch(/counts\.discovered\s*>\s*0/);
  });

  it('names every finishWithoutPublish exit with a known abort kind', () => {
    const exits = [...pipeline.matchAll(/return finishWithoutPublish\(\{\s*kind:\s*([^,}\n]+)/g)]
      .map((match) => match[1].trim());
    expect(exits.length).toBeGreaterThan(0);
    // A call written in a shape the regex above does not parse would escape
    // the per-exit check below: every call site must be one it parsed.
    expect(pipeline.split('finishWithoutPublish(').length - 1).toBe(exits.length);
    // Checked per exit: the name is one string literal, the shared Workday
    // cooldown constant, or a ternary between two literals. Any other variable
    // or a call (`kind: someVar`) is a computed name this scan cannot vouch for.
    const LITERAL_OR_TERNARY = /^(?:'[^']+'|WORKDAY_COOLDOWN_ABORT_KIND|[\w.]+\s*\?\s*'[^']+'\s*:\s*'[^']+')$/;
    for (const expression of exits) {
      expect(expression, `computed abort kind: ${expression}`).toMatch(LITERAL_OR_TERNARY);
    }
    const kinds = exits.flatMap((expression) => expression === 'WORKDAY_COOLDOWN_ABORT_KIND'
      ? [WORKDAY_COOLDOWN_ABORT_KIND]
      : [...expression.matchAll(/'([^']+)'/g)].map((m) => m[1]));
    for (const kind of kinds) {
      expect(CRAWLER_ABORT_KINDS.has(kind), `unknown abort kind '${kind}'`).toBe(true);
    }
    for (const required of ['missing-detail-url', 'no-jobs-parsed', 'thin-source-all', 'source-extraction-failed']) {
      expect(kinds).toContain(required);
    }
  });

  it('never assigns an abort kind outside the shared vocabulary', () => {
    const assigned = [...template.matchAll(/counts\.abortKind\s*=\s*'([^']+)'/g)].map((match) => match[1]);
    for (const kind of assigned) {
      expect(CRAWLER_ABORT_KINDS.has(kind), `unknown abort kind '${kind}'`).toBe(true);
    }
  });
});

describe('proof of zero: the stamp, not the wiring', () => {
  it('keeps the pipeline default distinguishable from an explicit opt-out', () => {
    const template = read('scripts/lib/crawler-template.mjs');
    // A `= false` default would turn "runner said nothing" into "runner opted
    // out" and silently restore one-PR-per-company wiring.
    expect(template).not.toMatch(/allowAuthoritativeEmptySnapshot\s*=\s*false/);
  });

  it('never lets a runner opt in to a zero with no validator and no stamp path', () => {
    // `allowAuthoritativeEmptySnapshot: true` without a validator proves
    // nothing by itself; a runner written that way believes it is wired.
    const offenders = runners
      .filter(({ source }) => /allowAuthoritativeEmptySnapshot:\s*true/.test(source)
        && !source.includes('validateAuthoritativeSnapshot'))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });
});
