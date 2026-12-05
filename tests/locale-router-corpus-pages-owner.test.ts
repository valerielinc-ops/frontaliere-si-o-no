/**
 * One constant names the account that publishes the editorial corpus on GitHub
 * Pages. Moving to another account is a one-line change in the Worker plus the
 * single source of shard owners; this test keeps the two in step.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — standalone JavaScript Worker.
import * as router from '../infra/cloudflare-worker/locale-router.js';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';

const ROOT = path.resolve(__dirname, '..');
const owners: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'scripts/lib/section-shard-owners.json'), 'utf8'),
);

describe('corpus Pages owner of the Worker', () => {
  it.each(['articolifrontaliere', 'articolisvizzera'])('equals the owner of %s in section-shard-owners.json', (section) => {
    expect(router.CORPUS_PAGES_OWNER).toBe(owners[section]);
  });

  it('is the owner of the corpus API base used by the build and the browser', () => {
    expect(DEFAULT_ARTICLES_API_BASE).toBe(`https://${router.CORPUS_PAGES_OWNER}.github.io/frontaliere-articles`);
    expect(router.ARTICLES_API_BASE_INJECTED_URL).toBe(DEFAULT_ARTICLES_API_BASE);
  });

  it('is the only place in the Worker that spells the owner or its github.io host', () => {
    const source = fs.readFileSync(path.join(ROOT, 'infra/cloudflare-worker/locale-router.js'), 'utf8');
    const owner = router.CORPUS_PAGES_OWNER as string;
    const code = source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    expect(code.filter((line) => line.includes(owner))).toHaveLength(1);
    expect(code.filter((line) => line.includes('.github.io'))).toHaveLength(1);
  });
});
