import { describe, it, expect } from 'vitest';
import {
  isDistinctiveToken,
  citedFiles,
  citedTokens,
  suggestedActionText,
  hasFalsifiableAcceptance,
  mostSpecificToken,
  detectAlreadyResolved,
  closingMergedPr,
  closedIssueRefs,
  parseFollowupItems,
  dailyBucketSourcePrNumbers,
} from '../scripts/ci/followup-resolution-match.mjs';

// Locks the conservative matcher shared by the issue-fix.yml pre-flight gate
// (check-issue-already-resolved.mjs) and the scheduled reconciler
// (reconcile-followups.mjs). A false positive here = the gate drops a REAL bug,
// so the bias is "miss a resolved issue rather than flag a live one".

describe('isDistinctiveToken', () => {
  it('accepts tokens carrying code punctuation', () => {
    expect(isDistinctiveToken('markStale()')).toBe(true);
    expect(isDistinctiveToken('obj.method()')).toBe(true); // dot-member + parens
    expect(isDistinctiveToken("type === 'x'")).toBe(true);
    expect(isDistinctiveToken('count >= 2')).toBe(true);
    expect(isDistinctiveToken('a => b')).toBe(true);
  });

  it('treats a bare `name.ext`-shaped token as a file path, not a code token', () => {
    // `foo.bar` is indistinguishable from a filename → rejected (citedFiles handles paths).
    expect(isDistinctiveToken('foo.bar')).toBe(false);
  });

  it('rejects bare prose words and plain identifiers (precision over recall)', () => {
    expect(isDistinctiveToken('refactor')).toBe(false); // single prose word, no punctuation
    expect(isDistinctiveToken('handle the edge case')).toBe(false); // prose phrase
    expect(isDistinctiveToken('abc')).toBe(false); // too short
    expect(isDistinctiveToken('x'.repeat(81))).toBe(false); // too long
  });

  it('rejects bare file paths (handled by citedFiles, not token match)', () => {
    expect(isDistinctiveToken('scripts/foo.mjs')).toBe(false);
    expect(isDistinctiveToken('build-plugins/bar.ts')).toBe(false);
  });

  it('rejects file line anchors as citation metadata, not code tokens', () => {
    expect(isDistinctiveToken('scripts/ci/review-gate.mjs:L410')).toBe(false);
    expect(isDistinctiveToken('scripts/ci/review-gate.mjs:431')).toBe(false);
    expect(isDistinctiveToken('scripts/ci/review-gate.mjs:L410-L431')).toBe(false);
  });

  it('rejects bare funnel field/helper names — they occur in cited files independent of any fix (#1647)', () => {
    // REVIEW.md L92 fields: present in slug/redirect/orphan-merge files INDEPENDENTLY of any
    // prescribed fix. A bare occurrence must NOT qualify as distinctive, or a coincidental
    // hit short-circuits the gate and drops a still-pending redirect/canonical fix.
    expect(isDistinctiveToken('previousSlugs')).toBe(false);
    expect(isDistinctiveToken('mergedCount')).toBe(false);
    expect(isDistinctiveToken('getList')).toBe(false);
    expect(isDistinctiveToken('markStale')).toBe(false);
    expect(isDistinctiveToken('expect')).toBe(false); // bare vitest matcher name
    // …but the punctuated forms still qualify:
    expect(isDistinctiveToken('previousSlugs.push(')).toBe(true);
    expect(isDistinctiveToken('getList()')).toBe(true);
  });

  it('STILL accepts those field names when carrying code punctuation (real prescribed signal)', () => {
    // With code punctuation (call / member / comparison) the token is the actual prescribed
    // code shape → legitimate evidence, not a coincidental bare field name.
    expect(isDistinctiveToken('markStale()')).toBe(true); // call
    expect(isDistinctiveToken('mergedCount >= 1')).toBe(true); // comparison
    expect(isDistinctiveToken('job.previousSlugs')).toBe(true); // dot-member
    expect(isDistinctiveToken('getList()')).toBe(true); // call
  });

  it('does NOT short-circuit on a bare funnel field present for unrelated reasons (#1647 false-positive)', () => {
    // Issue prescribes a real (absent) fix AND happens to mention the bare field name.
    // The bare field must not produce evidence; with the prescribed token absent → proceed.
    const body = [
      '- Original text:',
      '  > redirect bridge for renamed jobs not persisted',
      '- Suggested action: call `writeRedirectBridge()` so `previousSlugs` is persisted',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/lib/slug-history-journal.mjs',
      // file references previousSlugs (it is a slug builder) but lacks the prescribed call
      readFile: () => 'export function build(job) { return job.previousSlugs ?? []; }',
    };
    expect(detectAlreadyResolved(body, io).resolved).toBe(false);
  });
});

describe('mostSpecificToken', () => {
  it('picks the token carrying the richest code structure', () => {
    expect(mostSpecificToken(['markStale()', 'previousSlugs:'])).toBe('markStale()');
    expect(mostSpecificToken([])).toBe(null);
  });
});

describe('citedFiles', () => {
  const fileExists = (p: string) => p === 'scripts/ci/foo.mjs' || p === 'components/Bar.tsx';

  it('extracts backticked paths that resolve, stripping :Lnnn suffix', () => {
    const body = 'Suggested action: fix in `scripts/ci/foo.mjs:L42-L48` and `components/Bar.tsx`';
    expect(citedFiles(body, fileExists).sort()).toEqual(['components/Bar.tsx', 'scripts/ci/foo.mjs']);
  });

  it('recovers a legacy quoted source path without widening token scope', () => {
    const target = '.github/workflows/crawler-group-01.yml';
    const body = [
      '### 1. Legacy crawler item',
      '- Original text:',
      `  > \`${target}:L261-L267\`: the old call site drops the exit code`,
      '- Suggested action: preserve `git-commit-data.sh --extra-only` while handling its result.',
    ].join('\n');
    expect(citedFiles(body, (path) => path === target)).toEqual([target]);
  });

  it('resolves a plain path in an explicit Suggested action', () => {
    const target = 'scripts/ci/verify-crawler-contract-provenance.mjs';
    const body = [
      '### 1. Runtime provenance item',
      `- Suggested action: extend (${target}) with \`createRawFetcher(\` and \`CONTRACT.siteRuntimePaths\`.`,
    ].join('\n');
    expect(citedFiles(body, (path) => path === target)).toEqual([target]);
  });

  it('resolves plain paths before sentence periods and closing Markdown brackets', () => {
    const target = 'scripts/ci/verify-crawler-contract-provenance.mjs';
    for (const suffix of ['.', ']']) {
      const body = `- Suggested action: update ${target}${suffix}`;
      expect(citedFiles(body, (path) => path === target)).toEqual([target]);
    }
  });

  it('does not treat an incidental prose path as a cited file without Suggested action', () => {
    const body = 'Rationale: the already-fixed twin is documented in `scripts/ci/foo.mjs`.';
    expect(citedFiles(body, fileExists)).toEqual([]);
  });

  it('ignores paths without a slash and non-existent files', () => {
    expect(citedFiles('see `package.json` and `scripts/ci/missing.mjs`', fileExists)).toEqual([]);
  });

  it('extracts an existing path from the non-backticked Target file field', () => {
    const body = [
      'Target repository: valerielinc-ops/frontaliere-si-o-no',
      'Target file: scripts/ci/foo.mjs',
    ].join('\n');
    expect(citedFiles(body, fileExists)).toEqual(['scripts/ci/foo.mjs']);
  });
});

it('propaga il Target file non backtickato fino al matcher end-to-end', () => {
  const target = 'scripts/ci/foo.mjs';
  const body = [
    '### 1. Runtime guard',
    `- Target file: ${target}`,
    '- Suggested action: chiamare `newGuard()` prima del ritorno.',
  ].join('\n');
  const io = {
    fileExists: (file: string) => file === target,
    readFile: (file: string) => (file === target ? 'newGuard();' : null),
  };

  expect(detectAlreadyResolved(body, io)).toEqual({
    resolved: true,
    evidence: [{ file: target, tok: 'newGuard()' }],
    files: [target],
    tokens: ['newGuard()'],
  });
});

describe('suggestedActionText scoping', () => {
  it('returns only the Suggested action region when present (not Original text)', () => {
    const body = [
      '- Original text:',
      '  > old `legacyFlag` value here',
      '- Suggested action: replace with `newFlag()` call',
    ].join('\n');
    const region = suggestedActionText(body);
    expect(region).toContain('newFlag()');
    expect(region).not.toContain('legacyFlag');
  });

  it('keeps the legacy Funnel impact line outside Suggested action', () => {
    const body = [
      '- Suggested action: replace with `newFlag()` call',
      '- Funnel impact: the old issue cites `legacyFlag()` here',
    ].join('\n');
    expect(suggestedActionText(body)).toContain('newFlag()');
    expect(suggestedActionText(body)).not.toContain('legacyFlag()');
    expect(citedTokens(body)).toEqual(['newFlag()']);
  });

  it('evaluates the new format without Funnel impact', () => {
    const body = [
      '- Source: reviewer',
      '- Suggested action: call `newFlag()` in `scripts/ci/parser.mjs`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: () => 'export function run() { newFlag(); }',
    };
    expect(body).not.toContain('Funnel impact');
    expect(hasFalsifiableAcceptance(body)).toBe(true);
    expect(detectAlreadyResolved(body, io).resolved).toBe(true);
  });

  it('falls back to whole body for free-form issues', () => {
    const body = 'no structured sections, just `someToken()` inline';
    expect(suggestedActionText(body)).toContain('someToken()');
  });
});

describe('citedTokens', () => {
  it('pulls distinctive tokens only from the Suggested action region', () => {
    const body = [
      '- Original text:',
      '  > current `staleConst` is wrong',
      '- Suggested action: add `markStale()` to the parser',
    ].join('\n');
    const toks = citedTokens(body);
    expect(toks).toContain('markStale()');
    // The Original-text token must NOT leak in — it is in the file because work is NOT done.
    expect(toks).not.toContain('staleConst');
  });
});

describe('detectAlreadyResolved (end-to-end matcher)', () => {
  const body = [
    '### 1. Add stale-marking to parser',
    '- Original text:',
    '  > the parser never marks `oldBehavior`',
    '- Suggested action: call `markStale()` inside `scripts/ci/parser.mjs`',
  ].join('\n');

  it('flags resolved when the prescribed token is present in the cited file', () => {
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: (p: string) => (p === 'scripts/ci/parser.mjs' ? 'export function run() { markStale(); }' : null),
    };
    const res = detectAlreadyResolved(body, io);
    expect(res.resolved).toBe(true);
    expect(res.evidence).toEqual([{ file: 'scripts/ci/parser.mjs', tok: 'markStale()' }]);
  });

  it('does not let a regex containing a comment opener hide a later executable call', () => {
    const source = 'const n = 1\n/[/*]/;\nmarkStale();';
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: () => source,
    };
    expect(detectAlreadyResolved(body, io, { acceptanceToken: 'markStale()' }).resolved).toBe(true);
  });

  it('uses the explicit Acceptance token and matches a real call with arguments', () => {
    const explicitBody = [
      '- Target file: `scripts/update-manor-jobs.mjs`',
      '- Suggested action: add `stripSiteTitleSuffix()` before persisting the title',
      '- Acceptance token: `stripSiteTitleSuffix()`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/update-manor-jobs.mjs',
      readFile: () => [
        'export function stripSiteTitleSuffix(rawTitle) { return rawTitle; }',
        'const title = stripSiteTitleSuffix(rawTitle);',
      ].join('\n'),
    };
    const res = detectAlreadyResolved(explicitBody, io, { acceptanceToken: '`stripSiteTitleSuffix()`' });
    expect(res.tokens).toEqual(['stripSiteTitleSuffix()']);
    expect(res.evidence).toEqual([{ file: 'scripts/update-manor-jobs.mjs', tok: 'stripSiteTitleSuffix()' }]);
    expect(res.resolved).toBe(true);
  });

  it('does not treat the function declaration alone as an Acceptance-token match', () => {
    const explicitBody = [
      '- Target file: `scripts/update-manor-jobs.mjs`',
      '- Suggested action: add `stripSiteTitleSuffix()` before persisting the title',
      '- Acceptance token: `stripSiteTitleSuffix()`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/update-manor-jobs.mjs',
      readFile: () => 'export function stripSiteTitleSuffix() { return "unchanged"; }',
    };
    expect(detectAlreadyResolved(explicitBody, io, { acceptanceToken: '`stripSiteTitleSuffix()`' }).resolved).toBe(false);
  });

  it('does not turn cited file line anchors into extra unresolved tokens', () => {
    const body = [
      '### 1. Emit the normalized finding key',
      '- Suggested action: expose `findingKey()` in `scripts/ci/review-gate.mjs:L410`',
      '### 2. Converge moved citations',
      '- Suggested action: use `citationConfirmed()` in `scripts/ci/review-gate.mjs:L431`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/review-gate.mjs',
      readFile: () => 'export function findingKey() {}\nexport function citationConfirmed() {}',
    };
    const res = detectAlreadyResolved(body, io);
    expect(res.tokens).toEqual(['findingKey()', 'citationConfirmed()']);
    expect(res.resolved).toBe(true);
  });

  it('does NOT flag when the prescribed token is absent (work still pending)', () => {
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: () => 'export function run() { /* nothing yet */ }',
    };
    expect(detectAlreadyResolved(body, io).resolved).toBe(false);
  });

  it('does NOT flag on Original-text token only (status-quo present ≠ done)', () => {
    // File still contains the status-quo `oldBehavior` the issue wants changed.
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: () => 'export function run() { oldBehavior(); }',
    };
    expect(detectAlreadyResolved(body, io).resolved).toBe(false);
  });

  it('does NOT flag when there is no cited file', () => {
    const noFile = '- Suggested action: call `markStale()` somewhere';
    const io = { fileExists: () => false, readFile: () => null };
    expect(detectAlreadyResolved(noFile, io).resolved).toBe(false);
  });

  it('does NOT flag when there is no distinctive token', () => {
    const noTok = '- Suggested action: improve `scripts/ci/parser.mjs` readability';
    const io = { fileExists: (p: string) => p === 'scripts/ci/parser.mjs', readFile: () => 'anything' };
    expect(detectAlreadyResolved(noTok, io).resolved).toBe(false);
  });

  it('tolerates unreadable files (readFile null) without throwing', () => {
    const io = { fileExists: () => true, readFile: () => null };
    expect(detectAlreadyResolved(body, io).resolved).toBe(false);
  });

  // ── False-positive safety: the reviewer 🔴 — a coincidental bare field-name match
  //    must NOT short-circuit and drop a still-pending fix. ──────────────────────────
  it('does NOT flag when only a BARE field name is cited and the prescribed code token is absent', () => {
    // Body cites a slug/redirect builder; the ONLY backticked span in Suggested action is a
    // bare `previousSlugs` (no punctuation). It is no longer distinctive → no token → proceed,
    // even though the file legitimately contains the field independently of the fix.
    const bareBody = [
      '### Restore redirects',
      '- Suggested action: ensure `previousSlugs` are preserved in `scripts/ci/slug-builder.mjs`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/slug-builder.mjs',
      // File contains the field name as part of unrelated existing code — must NOT count.
      readFile: () => 'const out = { previousSlugs: job.previousSlugs ?? [] };',
    };
    const res = detectAlreadyResolved(bareBody, io);
    expect(res.tokens).toEqual([]); // bare identifier rejected → no distinctive token
    expect(res.resolved).toBe(false); // → proceed (run the fixer), do not drop the fix
  });

  it('does NOT short-circuit when only SOME (not all) prescribed tokens are present', () => {
    // Two prescribed tokens; only one happens to be in the file. The bar is ALL tokens
    // present — a partial match proves the fix is incomplete → proceed.
    const twoTokBody = [
      '- Suggested action: add `mergedCount >= 1` guard and call `markStale()` in',
      '  `scripts/ci/parser.mjs`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      // Contains `mergedCount >= 1` but NOT `markStale()`.
      readFile: () => 'if (mergedCount >= 1) { /* TODO: still need markStale call */ }',
    };
    const res = detectAlreadyResolved(twoTokBody, io);
    expect(res.evidence.length).toBeGreaterThan(0); // one token did match…
    expect(res.resolved).toBe(false); // …but not ALL → proceed (do not drop the fix)
  });

  it('flags resolved only when ALL prescribed tokens are present', () => {
    const twoTokBody = [
      '- Suggested action: add `mergedCount >= 1` guard and call `markStale()` in',
      '  `scripts/ci/parser.mjs`',
    ].join('\n');
    const io = {
      fileExists: (p: string) => p === 'scripts/ci/parser.mjs',
      readFile: () => 'if (mergedCount >= 1) { markStale(); }',
    };
    expect(detectAlreadyResolved(twoTokBody, io).resolved).toBe(true);
  });

  // ── Total / defensive: a malformed body or faulty resolver must never throw. ──────
  it('does NOT throw on a malformed / non-string body → proceed', () => {
    const io = { fileExists: () => true, readFile: () => 'whatever' };
    expect(() => detectAlreadyResolved(null, io)).not.toThrow();
    expect(detectAlreadyResolved(undefined, io).resolved).toBe(false);
    // @ts-expect-error
    expect(detectAlreadyResolved({ not: 'a string' }, io).resolved).toBe(false);
  });

  it('does NOT throw when the resolver itself throws → proceed', () => {
    const io = {
      fileExists: () => true,
      readFile: () => {
        throw new Error('git show exploded');
      },
    };
    expect(() => detectAlreadyResolved(body, io)).not.toThrow();
    expect(detectAlreadyResolved(body, io).resolved).toBe(false);
  });

  it('does NOT throw when io is missing/partial → proceed', () => {
    // @ts-expect-error — missing readFile
    expect(detectAlreadyResolved(body, {}).resolved).toBe(false);
    expect(() => detectAlreadyResolved(body, undefined)).not.toThrow();
  });
});

describe('literal property Acceptance tokens', () => {
  const token = "workflow: 'fast-publish-section-nightly.yml'";
  const file = 'functions/src/loopClockTable.js';
  const body = [
    `- Target file: \`${file}\``,
    `- Suggested action: add \`${token}\` to the nightly dispatch table`,
    `- Acceptance token: \`${token}\``,
  ].join('\n');

  const detect = (source: string) => detectAlreadyResolved(body, {
    fileExists: (path) => path === file,
    readFile: (path) => path === file ? source : null,
  }, { acceptanceToken: token });

  const operationalTable = (row: string, before = '') => [
    before,
    'const entries = [',
    `  ${row},`,
    '];',
    'export const LOOP_CLOCK_ENTRIES = Object.freeze(entries.map((entry) => Object.freeze(entry)));',
  ].filter(Boolean).join('\n');

  it('matches a literal-valued property in executable object code', () => {
    const source = operationalTable(
      "{ id: 'corpus-section-nightly-restage', repo: 'corpus', workflow: 'fast-publish-section-nightly.yml', everyMinutes: 60 }",
    );

    expect(detect(source)).toMatchObject({
      resolved: true,
      evidence: [{ file, tok: token }],
    });
  });

  it('matches the same literal value when the source uses double quotes', () => {
    const source = operationalTable("{ id: 'corpus-section-nightly-restage', workflow: \"fast-publish-section-nightly.yml\" }");
    expect(detect(source).resolved).toBe(true);
  });

  it.each([
    ['a comment', operationalTable("{ /* workflow: 'fast-publish-section-nightly.yml' */ workflow: 'other.yml' }")],
    ['a string literal', operationalTable(`{ note: ${JSON.stringify(token)}, workflow: 'other.yml' }`)],
    ['a template string', operationalTable("{ note: `workflow: 'fast-publish-section-nightly.yml'`, workflow: 'other.yml' }")],
    ['a regular-expression literal', operationalTable("{ pattern: /workflow: 'fast-publish-section-nightly\\.yml'/, workflow: 'other.yml' }")],
    ['a type declaration', operationalTable("{ workflow: 'other.yml' }", "interface Runner { workflow: 'fast-publish-section-nightly.yml' }")],
    [
      'a type alias',
      operationalTable("{ workflow: 'other.yml' }", "type Runner = { workflow: 'fast-publish-section-nightly.yml' };"),
    ],
    [
      'a block label',
      operationalTable("{ workflow: 'other.yml' }", "if (enabled) { workflow: 'fast-publish-section-nightly.yml'; }"),
    ],
    ['a different property', operationalTable("{ workflowName: 'fast-publish-section-nightly.yml' }")],
    ['a different literal value', operationalTable("{ workflow: 'fast-publish-section-hourly.yml' }")],
    [
      'a disconnected object outside the dispatch table',
      operationalTable("{ workflow: 'other.yml' }", "const unrelated = { workflow: 'fast-publish-section-nightly.yml' };"),
    ],
  ])('does not match token-like text in %s', (_description, source) => {
    expect(detect(source).resolved).toBe(false);
  });

  it('fails closed for unsupported literal-property tokens in a disconnected object', () => {
    const statusToken = "status: 'active'";
    const statusBody = [
      `- Target file: \`${file}\``,
      `- Suggested action: preserve the active state with \`${statusToken}\``,
      `- Acceptance token: \`${statusToken}\``,
    ].join('\n');
    const result = detectAlreadyResolved(statusBody, {
      fileExists: (path) => path === file,
      readFile: () => "const unrelated = { status: 'active' };",
    }, { acceptanceToken: statusToken });

    expect(result.resolved).toBe(false);
    expect(result.evidence).toEqual([]);
  });
});

describe('closingMergedPr (explicit done-but-open via merged PR cross-ref)', () => {
  it('flags the multi-issue `Closes #a #b #c` gotcha — GitHub closed only #a, #b/#c stay open', () => {
    const prs = [{ number: 1320, title: 'fix: x', body: 'Closes #100 #2035 #2036' }];
    expect(closingMergedPr(2035, prs)).toBe(1320);
    expect(closingMergedPr(2036, prs)).toBe(1320);
  });

  it('flags `Supersedes #N` (GitHub never auto-closes supersede)', () => {
    expect(closingMergedPr(2031, [{ number: 2042, body: 'Supersedes #2031 — memory-safe retry' }])).toBe(2042);
  });

  it('accepts the closing-keyword variants on the same line as the ref', () => {
    expect(closingMergedPr(7, [{ number: 9, body: 'Fixes #7' }])).toBe(9);
    expect(closingMergedPr(7, [{ number: 9, body: 'Resolved #7 in passing' }])).toBe(9);
    expect(closingMergedPr(7, [{ number: 9, title: 'closed #7', body: '' }])).toBe(9);
  });

  it('flags a comma/`and`-separated closing list (`Closes #a, #b and #c`)', () => {
    expect(closingMergedPr(7, [{ number: 9, body: 'Closes #5, #6 and #7' }])).toBe(9);
  });

  it('does NOT flag a bare mention without a closing keyword (Related: #N)', () => {
    expect(closingMergedPr(7, [{ number: 9, body: 'Related: #7\nSee also #7 for context' }])).toBeNull();
  });

  it('does NOT flag when the keyword and ref are on DIFFERENT lines', () => {
    expect(closingMergedPr(7, [{ number: 9, body: 'Closes #8\nUnrelated note about #7' }])).toBeNull();
  });

  it('does not continue a closing list across a newline', () => {
    expect(closedIssueRefs('Closes #12\n#99 resta aperta')).toEqual([12]);
  });

  it('does NOT flag when a word breaks the ref-run (`Fixes #8 and touches #N`) — adv #2', () => {
    expect(closingMergedPr(2123, [{ number: 9, body: 'Fixes #8 and touches #2123 in passing' }])).toBeNull();
  });

  it('guards against numeric prefix collisions — #2035 must not match #20350', () => {
    expect(closingMergedPr(2035, [{ number: 9, body: 'Closes #20350' }])).toBeNull();
    expect(closingMergedPr(35, [{ number: 9, body: 'Closes #2035' }])).toBeNull();
  });

  it('returns null on empty/invalid input (proceed-safe)', () => {
    expect(closingMergedPr(7, [])).toBeNull();
    expect(closingMergedPr(7, null)).toBeNull();
    expect(closingMergedPr(0, [{ number: 9, body: 'Closes #0' }])).toBeNull();
    expect(closingMergedPr(NaN, [{ number: 9, body: 'Closes #5' }])).toBeNull();
  });
});

// Powers the post-merge-followup grandchild-suppression gate
// (is-followup-fix-pr.mjs): a merged PR closing a `follow-up` issue is a
// follow-up FIX → skip triage so it can't mint a grandchild follow-up.
// MUST agree with closingMergedPr on what a "closing ref" is (shared regex).
describe('serialized daily item boundaries', () => {
  const serializedBreak = '\\n\\n';

  it('recognizes a stable item without a title after a serialized boundary', () => {
    const body = [
      '### FU-2026-10-07-001 — first item',
      '- State: open',
      '- Sources: PR #8102' + serializedBreak + '### FU-2026-10-07-002',
      '- State: done',
      '- Sources: PR #8101',
    ].join('\n');

    const items = parseFollowupItems(body);
    expect(items.map((item) => [item.id, item.state])).toEqual([
      ['FU-2026-10-07-001', 'open'],
      ['FU-2026-10-07-002', 'done'],
    ]);
    expect(items[0].raw.endsWith(serializedBreak)).toBe(true);
    expect(items[0].text.includes(serializedBreak)).toBe(false);
    expect(dailyBucketSourcePrNumbers(body)).toEqual([8102, 8101]);
  });

  it('does not create a phantom item from an escaped heading inside inline code', () => {
    const inlineCode = String.fromCharCode(96);
    const body = [
      '### FU-2026-10-07-001 — first item',
      '- State: open',
      '- Suggested action: use ' + inlineCode + serializedBreak
        + '### FU-2026-10-07-002 — example' + inlineCode + ' as an example',
      '- Sources: PR #8102',
    ].join('\n');

    const items = parseFollowupItems(body);
    expect(items.map((item) => [item.id, item.title, item.state])).toEqual([
      ['FU-2026-10-07-001', 'first item', 'open'],
    ]);
    expect(dailyBucketSourcePrNumbers(body)).toEqual([8102]);
  });
});

describe('closedIssueRefs (closing-keyword issue refs in a PR body)', () => {
  it('extracts a single closing ref', () => {
    expect(closedIssueRefs('Fixes #1834')).toEqual([1834]);
  });

  it('extracts every ref in a multi-issue closing list (`Closes #a #b #c`)', () => {
    expect(closedIssueRefs('Closes #100 #2035 #2036')).toEqual([100, 2035, 2036]);
  });

  it('extracts comma/`and`-separated lists and dedupes', () => {
    expect(closedIssueRefs('Closes #5, #6 and #7\nCloses #6')).toEqual([5, 6, 7]);
  });

  it('handles all closing-keyword variants (close/fix/resolve/supersede)', () => {
    expect(closedIssueRefs('Supersedes #2031')).toEqual([2031]);
    expect(closedIssueRefs('Resolved #7 in passing')).toEqual([7]);
    expect(closedIssueRefs('closed #9')).toEqual([9]);
  });

  it('ignores bare mentions without a closing keyword', () => {
    expect(closedIssueRefs('Related: #7\nSee also #8 for context')).toEqual([]);
  });

  it('stops the run at a word break (`Fixes #8 and touches #N`) — only #8 closes', () => {
    expect(closedIssueRefs('Fixes #8 and touches #2123 in passing')).toEqual([8]);
  });

  it('returns [] on non-string / empty input (proceed-safe)', () => {
    expect(closedIssueRefs('')).toEqual([]);
    expect(closedIssueRefs(null as unknown as string)).toEqual([]);
    expect(closedIssueRefs(undefined as unknown as string)).toEqual([]);
  });
});
