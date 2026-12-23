/**
 * Pre-deploy check of the agent search Worker: the index must build from the
 * live sources, complete, before `wrangler deploy` (deploy run 50816351127
 * shipped a Worker whose every build failed on a 403 from the site).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkAgentSearchBuild, itemsBySection } from '../scripts/agent-search-build-check.mjs';

const PAGES = ['tool', 'border', 'premiums', 'faq', 'jobs', 'jobHub', 'jobMarket'];
const index = (partial = false, pages = PAGES) => ({
  indexedArticles: 4 + pages.length,
  docs: Array.from({ length: 4 + pages.length }, (_, i) => [i, 0]),
  articles: [['blog', 'a'], ['canton-ti', 'b'], ['canton-zh', 'c'], ['glossary', 'd'], ...pages.map((kind) => [kind, kind])],
  ...(partial ? { partial: true } : {}),
});

const COUNTS = { blog: 1, 'canton-*': 2, glossary: 1, tool: 1, border: 1, premiums: 1, faq: 1, jobs: 1, jobHub: 1, jobMarket: 1 };

describe('agent-search-build-check', () => {
  it('counts the items per section, the canton sections as one', () => {
    expect(itemsBySection(index())).toEqual(COUNTS);
    expect(itemsBySection(undefined)).toEqual({});
  });

  it('passes a complete build and logs its counts', async () => {
    const lines: string[] = [];
    const counts = await checkAgentSearchBuild({ build: async () => index(), log: (line: string) => lines.push(line) });
    expect(counts).toEqual(COUNTS);
    expect(lines[0]).toMatch(/11 items, 11 documents in/);
  });

  it('fails a build that throws, like the 403 of deploy 50816351127', async () => {
    const build = async () => {
      throw new Error('agent-search: https://frontaliereticino.ch/sitemap-glossario.xml answered 403');
    };
    await expect(checkAgentSearchBuild({ build, log: () => {} })).rejects.toThrow(/answered 403/);
  });

  it('fails a partial build, with the Worker warning as the cause', async () => {
    const build = async () => {
      console.warn('agent-search: glossary and guides left out of this build: answered 403');
      return index(true);
    };
    await expect(checkAgentSearchBuild({ build, log: () => {} })).rejects.toThrow(/partial .*answered 403/);
  });

  it('fails a build without the calculators and job hubs, not filled before the deploy', async () => {
    const build = async () => index(false, ['tool']);
    await expect(checkAgentSearchBuild({ build, log: () => {} })).rejects.toThrow(/no page of kind border, premiums, faq, jobs, jobHub, jobMarket/);
  });

  it('runs in the deploy workflow before wrangler deploy', () => {
    const workflow = readFileSync('.github/workflows/deploy-agent-search-worker.yml', 'utf8');
    const check = workflow.indexOf('node scripts/agent-search-build-check.mjs');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(workflow.indexOf('command: deploy'));
  });
});
