/**
 * Pre-deploy check of the agent search Worker: the index must build from the
 * live sources, complete, before `wrangler deploy` (deploy run 50816351127
 * shipped a Worker whose every build failed on a 403 from the site).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkAgentSearchBuild, itemsBySection } from '../scripts/agent-search-build-check.mjs';

const index = (partial = false) => ({
  indexedArticles: 4,
  docs: [[0, 0], [1, 0], [2, 0], [3, 0]],
  articles: [['blog', 'a'], ['canton-ti', 'b'], ['canton-zh', 'c'], ['glossary', 'd']],
  ...(partial ? { partial: true } : {}),
});

describe('agent-search-build-check', () => {
  it('counts the items per section, the canton sections as one', () => {
    expect(itemsBySection(index())).toEqual({ blog: 1, 'canton-*': 2, glossary: 1 });
    expect(itemsBySection(undefined)).toEqual({});
  });

  it('passes a complete build and logs its counts', async () => {
    const lines: string[] = [];
    const counts = await checkAgentSearchBuild({ build: async () => index(), log: (line: string) => lines.push(line) });
    expect(counts).toEqual({ blog: 1, 'canton-*': 2, glossary: 1 });
    expect(lines[0]).toMatch(/4 items, 4 documents in/);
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

  it('runs in the deploy workflow before wrangler deploy', () => {
    const workflow = readFileSync('.github/workflows/deploy-agent-search-worker.yml', 'utf8');
    const check = workflow.indexOf('node scripts/agent-search-build-check.mjs');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(workflow.indexOf('command: deploy'));
  });
});
