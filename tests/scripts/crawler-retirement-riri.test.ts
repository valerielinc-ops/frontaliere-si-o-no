// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      readdir: vi.fn().mockResolvedValue(['riri.json', 'oerlikon.json']),
    },
  };
});

const { listCrawlerSlugs } = await import('../../scripts/check-crawler-health.mjs');
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

describe('riri retirement', () => {
  it('leaves the health report while the active successor stays in it', async () => {
    expect(await listCrawlerSlugs()).toEqual(['oerlikon']);
  });

  it('is no longer scheduled, and oerlikon still is', () => {
    const manifest = readJson('data/crawler-manifest.json').manifest.map(({ slug }: { slug: string }) => slug);
    const pinned = readJson('data/crawler-group-assignments.json').groups.flat();
    const roster = Object.values(readJson('scripts/ci/crawler-generation-roster.json').groups).flat();
    for (const scheduled of [manifest, pinned, roster]) {
      expect(scheduled).not.toContain('riri');
      expect(scheduled).toContain('oerlikon');
    }
  });
});
