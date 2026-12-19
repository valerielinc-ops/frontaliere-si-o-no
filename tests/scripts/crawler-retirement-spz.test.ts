// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      readdir: vi.fn().mockResolvedValue(['spz.json', 'paraplegie.json']),
    },
  };
});

const { listCrawlerSlugs } = await import('../../scripts/check-crawler-health.mjs');

describe('spz retirement', () => {
  it('excludes the historical slice and still discovers the active successor', async () => {
    expect(await listCrawlerSlugs()).toEqual(['paraplegie']);
  });
});
