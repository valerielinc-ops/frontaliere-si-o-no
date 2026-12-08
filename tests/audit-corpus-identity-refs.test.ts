// @vitest-environment node
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ALLOWLISTED_FILES,
  ALLOWLISTED_LINES,
  SKIPPED_PREFIXES,
  auditFile,
  auditFiles,
  collectWorkingTreeFiles,
  formatReport,
} from '../scripts/ci/audit-corpus-identity-refs.mjs';

const ROOT = path.resolve(__dirname, '..');
const OLD = 'nanakokyobashi-rgb';

describe('audit-corpus-identity-refs: classification', () => {
  it('counts code, workflow and config lines that name the former owner or its credentials', () => {
    const code = auditFile('scripts/x.mjs', `const REPO = '${OLD}/frontaliere-articles';\nconst t = process.env.GITHUB_PAT_NANAKO;\n`);
    expect(code.runtime.map((f) => [f.line, f.pattern])).toEqual([[1, 'old-owner'], [2, 'old-pat']]);
    const yaml = auditFile('.github/workflows/w.yml', '  PAT: ${{ secrets.ARTICLES_REPO_PAT }}\n  run: gh pr list --repo ' + OLD + '/x\n');
    expect(yaml.runtime.map((f) => f.pattern)).toEqual(['old-articles-pat', 'old-owner']);
    const renamed = auditFile('.github/workflows/w.yml', 'group: transport-generator-to-nanako\n');
    expect(renamed.runtime).toEqual([]);
  });

  it('lets comments, historical links and dated documents through', () => {
    const lines = [
      `// the corpus used to live in ${OLD}/frontaliere-articles`,
      `# ${OLD}/frontaliere-articles runs it`,
      ` * ${OLD}`,
      `const note = 'see ${OLD}/frontaliere-articles#1570';`,
      `const run = 'https://github.com/${OLD}/frontaliere-articles/actions/runs/123';`,
    ].join('\n');
    const result = auditFile('scripts/y.mjs', lines);
    expect(result.runtime).toEqual([]);
    expect(result.comment).toHaveLength(3);
    expect(result.historical).toHaveLength(2);
    const doc = auditFile('docs/AGENTS-HISTORY.md', `Incident: ${OLD}/frontaliere-uri-it denied`);
    expect(doc.runtime).toEqual([]);
    expect(doc.allowlisted).toHaveLength(1);
  });

  it('does not let a historical link hide a live reference on the same line', () => {
    const result = auditFile('scripts/z.mjs', `const a = ['${OLD}/frontaliere-articles#12', '${OLD}/frontaliere-articles'];`);
    expect(result.runtime).toHaveLength(1);
  });

  it('allows the trusted-author lists only on their own line of their own file', () => {
    expect(ALLOWLISTED_LINES.length).toBeGreaterThan(0);
    const trusted = `const CLAIM_ACTOR_RE = /^(?:${OLD}|valerielinc-ops)$/i;\nconst other = '${OLD}';`;
    const inClaim = auditFile('scripts/ci/pr-fixer-claim.mjs', trusted);
    expect(inClaim.allowlisted).toHaveLength(1);
    expect(inClaim.runtime).toHaveLength(1);
    const elsewhere = auditFile('scripts/ci/other.mjs', trusted);
    expect(elsewhere.runtime).toHaveLength(2);
  });

  it('allows only exact corpus history and provenance lines', () => {
    const tick = String.fromCharCode(96);
    const escapedTick = `${String.fromCharCode(92)}${tick}`;
    const noteLine = `  const note = ${tick}🔗 **Debito verso il gemello (drainer, zero-Claude)**: ${escapedTick}ARTICLES_REPO_PAT${escapedTick}${tick};`;
    const note = auditFile(
      'scripts/ci/followup-drainer.mjs',
      `${noteLine}\nconst live = process.env.ARTICLES_REPO_PAT;`,
    );
    expect(note.allowlisted).toHaveLength(1);
    expect(note.runtime).toHaveLength(1);

    const unsafeNotes = [
      `${noteLine.slice(0, -2)} ${String.fromCharCode(36)}{process.env.ARTICLES_REPO_PAT}${tick};`,
      `${noteLine.slice(0, -2)} nanakokyobashi-rgb${tick};`,
      `${noteLine.slice(0, -2)} GITHUB_PAT_NANAKO${tick};`,
    ];
    for (const unsafeLine of unsafeNotes) {
      const unsafeNote = auditFile('scripts/ci/followup-drainer.mjs', unsafeLine);
      expect(unsafeNote.allowlisted).toEqual([]);
      expect(unsafeNote.runtime).toHaveLength(1);
    }

    const manifest = auditFile(
      'scripts/ci/loop-sync-manifest.json',
      '  "reason": "provenance GITHUB_PAT_NANAKO",\n  "env": "GITHUB_PAT_NANAKO",\n  "note": "ARTICLES_REPO_PAT",',
    );
    expect(manifest.allowlisted).toHaveLength(1);
    expect(manifest.runtime).toHaveLength(2);

    for (const file of ['scripts/ci/translate-queue-recovery.mjs', 'scripts/lib/corpus-repository.mjs']) {
      const owner = auditFile(
        file,
        "export const HISTORICAL_CORPUS_OWNERS = Object.freeze(['nanakokyobashi-rgb']);\nconst live = 'nanakokyobashi-rgb';",
      );
      expect(owner.allowlisted).toHaveLength(1);
      expect(owner.runtime).toHaveLength(1);
    }
  });

  it('skips corpus content and node_modules, and reports a readable summary', () => {
    const report = auditFiles([
      { path: `${SKIPPED_PREFIXES.find((prefix) => prefix.endsWith('/content/'))}blog/x.ts`, content: OLD },
      { path: 'node_modules/x/index.js', content: OLD },
      { path: 'scripts/live.mjs', content: `x('${OLD}')` },
    ]);
    expect(report.files).toBe(1);
    expect(report.runtime).toHaveLength(1);
    expect(formatReport(report)).toContain('RUNTIME scripts/live.mjs:1 [old-owner]');
  });

  it('keeps every allowlisted file justified', () => {
    for (const entry of ALLOWLISTED_FILES) expect(entry.reason.length).toBeGreaterThan(10);
  });
});

describe('audit-corpus-identity-refs: the repository', () => {
  it('has no runtime reference to the former corpus account', () => {
    const report = auditFiles(collectWorkingTreeFiles(ROOT));
    const offenders = report.runtime
      .map((finding) => `${finding.path}:${finding.line} ${finding.text}`);
    expect(offenders).toEqual([]);
  });
});
