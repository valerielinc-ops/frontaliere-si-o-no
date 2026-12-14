import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { assertNoGitUrlRewrite } from '../scripts/lib/git-url-rewrite-guard.mjs';

function makeConfigRepo(): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-url-rewrite-'));
  execFileSync('git', ['init', '--quiet', dir]);
  return {
    dir,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(dir, 'empty-global-config'),
    },
  };
}

describe('Git URL rewrite guard', () => {
  it('blocks an approved-looking remote when Git would rewrite it to GitHub', () => {
    const { dir, env } = makeConfigRepo();
    try {
      execFileSync('git', [
        '-C', dir,
        'config',
        'url.https://github.com/.insteadOf',
        'https://forgejo.example.invalid/',
      ]);

      expect(() => assertNoGitUrlRewrite('https://forgejo.example.invalid/owner/corpus.git', {
        cwd: dir,
        env,
      })).toThrow('Git URL rewrite applies to corpus source; refusing access');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows a rewrite prefix that does not match the selected remote', () => {
    const { dir, env } = makeConfigRepo();
    try {
      execFileSync('git', [
        '-C', dir,
        'config',
        'url.file:///private-corpus/.insteadOf',
        'https://another-forgejo.example.invalid/',
      ]);

      expect(() => assertNoGitUrlRewrite('https://forgejo.example.invalid/owner/corpus.git', {
        cwd: dir,
        env,
      })).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed when effective Git configuration cannot be read', () => {
    expect(() => assertNoGitUrlRewrite('https://forgejo.example.invalid/owner/corpus.git', {
      cwd: path.join(os.tmpdir(), 'missing-git-url-rewrite-cwd'),
    })).toThrow('cannot verify Git URL rewrite configuration for corpus source');
  });
});
