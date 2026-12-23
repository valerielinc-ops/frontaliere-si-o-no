/**
 * The two national editorial sections are served from their R2 mirror only. The
 * rule: no *.github.io host in the code of the Worker, and none in its traffic
 * (tests/locale-router-shard-mirror.test.ts runs the eight units on a network
 * where every such host answers 200).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — standalone JavaScript Worker.
import * as router from '../infra/cloudflare-worker/locale-router.js';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';

const ROOT = path.resolve(__dirname, '..');
const WORKER_DIR = path.join(ROOT, 'infra/cloudflare-worker');
const { owner } = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/lib/corpus-identity.json'), 'utf8'));

describe('source of the editorial sections', () => {
  it.each(fs.readdirSync(WORKER_DIR).filter((name) => /\.m?js$/.test(name)))('%s names neither a github.io host nor the corpus account', (name) => {
    const code = fs.readFileSync(path.join(WORKER_DIR, name), 'utf8')
      .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    expect(code.filter((line) => line.includes('github.io'))).toEqual([]);
    expect(code.filter((line) => line.includes(owner))).toEqual([]);
  });

  it('gives the editorial sections no origin host', () => {
    expect(Object.keys(router.SECTION_ORIGIN).filter((section) => section.startsWith('articoli'))).toEqual([]);
  });

  it('serves corpus alias lookup and browser injection from the shared API read endpoint', () => {
    expect(router.ARTICLES_API_BASE_INJECTED_URL).toBe(DEFAULT_ARTICLES_API_BASE);
  });
});
