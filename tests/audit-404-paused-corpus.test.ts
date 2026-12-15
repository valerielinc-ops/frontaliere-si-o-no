// @vitest-environment node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import corpusIdentity from '../scripts/lib/corpus-identity.json';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = resolve(ROOT, 'scripts/audit-404-risk.mjs');

describe('audit-404-risk corpus pause', () => {
  it('fails closed before invoking Git when article section shards belong to the paused corpus owner', () => {
    const slugs = JSON.parse(readFileSync(resolve(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8')) as Record<string, unknown>;
    const owners = Object.assign(
      {},
      ...['section-shard-owners.json', 'section-shard-site-owners.json'].map((file) => (
        JSON.parse(readFileSync(resolve(ROOT, 'scripts/lib', file), 'utf8')) as Record<string, string>
      )),
    ) as Record<string, string>;
    const corpusOwnedSections = Object.entries(owners)
      .filter(([section, owner]) => section in slugs && owner === corpusIdentity.articleShardOwner)
      .map(([section]) => section);

    expect(corpusOwnedSections).toEqual(expect.arrayContaining(['articolifrontaliere', 'articolisvizzera']));

    const dir = mkdtempSync(join(tmpdir(), 'audit404-corpus-pause-'));
    try {
      const bin = join(dir, 'bin');
      const gitLog = join(dir, 'git-invoked.txt');
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), '#!/bin/sh\nprintf \'invoked\\n\' >> "$GIT_STUB_LOG"\nexit 97\n', { mode: 0o755 });

      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
          GIT_STUB_LOG: gitLog,
        },
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('corpus-owned article section shard reads are paused');
      expect(existsSync(gitLog)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
