import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('archivia la holding e mantiene programmato il crawler di gruppo', () => {
  const key = 'averecura-holding-ag';
  const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const manifest = json('data/crawler-manifest.json').manifest.map(({ slug }: { slug: string }) => slug);
  const assignments = json('data/crawler-group-assignments.json').groups.flat();
  const roster = Object.values(json('scripts/ci/crawler-generation-roster.json').groups).flat();
  for (const scheduled of [manifest, assignments, roster]) {
    expect(scheduled).not.toContain(key);
    expect(scheduled).toContain('averecura');
  }
  expect(json('data/crawler-quarantine.json').retired[key]).toMatchObject({ issue: 24409, homeGroup: 17 });
  expect(existsSync(`data/jobs/by-crawler/${key}.json`)).toBe(false);
  expect(json(`data/jobs/expired/by-crawler/${key}.json`)).toEqual([
    expect.objectContaining({ companyKey: key, expiredAt: expect.any(String) }),
  ]);
});
