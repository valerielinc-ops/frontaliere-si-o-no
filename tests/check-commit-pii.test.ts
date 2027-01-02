import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findGenericPiiKinds } from '../scripts/ci/check-commit-pii.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('generic CI PII checks', () => {
  it('recognizes home paths, common personal mail, and Swiss and Italian mobile formats', () => {
    const homePath = ['', 'home', 'fixture-user', 'workspace'].join('/');
    const windowsHome = ['C:', 'Users', 'fixture-user', 'workspace'].join('\\');
    const personalEmail = ['fixture.user', ['gmail', 'com'].join('.')].join('@');
    const italianMobile = ['+39', '333', '123', '4567'].join(' ');
    const swissMobile = ['+41', '79', '123', '45', '67'].join(' ');

    expect(findGenericPiiKinds([
      homePath,
      windowsHome,
      personalEmail,
      italianMobile,
      swissMobile,
    ].join('\n'))).toEqual([
      'home path',
      'Windows home path',
      'personal email address',
      'Italian mobile number',
      'Swiss mobile number',
    ]);
  });

  it('does not classify a custom-domain address or ordinary numbers as a match', () => {
    const customAddress = ['team', ['frontaliere', 'example'].join('.')].join('@');
    expect(findGenericPiiKinds(`Contatto ${customAddress}; evento 2027-01-02; id 123456.`)).toEqual([]);
  });
});

describe('Git hooks and privacy contract', () => {
  it('uses one fail-closed scanner for staged content and commit messages', () => {
    const preCommit = readFileSync(join(ROOT, '.githooks/pre-commit'), 'utf8');
    const commitMsg = readFileSync(join(ROOT, '.githooks/commit-msg'), 'utf8');
    const scanner = readFileSync(join(ROOT, 'scripts/ci/check-commit-pii.sh'), 'utf8');
    expect(preCommit).toContain('bash scripts/ci/check-commit-pii.sh staged');
    expect(commitMsg).toContain('bash scripts/ci/check-commit-pii.sh message "$1"');
    expect(preCommit.indexOf('bash scripts/ci/check-commit-pii.sh staged'))
      .toBeLessThan(preCommit.indexOf('# ── Environment detection'));
    expect(scanner).toContain('git rev-parse --git-path info/pii-blocklist.txt');
    expect(scanner).toContain('grep -q -i -E -f');
    expect(scanner).toContain('GITHUB_ACTIONS');
    expect(scanner).toContain('CI');
    expect(scanner).not.toContain('grep -n');
  });

  it('documents the runner checks and their detection limits', () => {
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('Nei runner CI la blocklist privata non viene copiata');
    expect(agents).toContain('Non riconoscono nomi di persona né indirizzi su domini personalizzati');
    expect(agents).toContain('Se manca o non è leggibile, il commit si ferma.');
  });
});
