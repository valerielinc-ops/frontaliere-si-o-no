import { describe, expect, it } from 'vitest';

import { createPostingIdentityIndex } from '../scripts/backfill-expired-from-history.mjs';
import { stablePostingIdentities } from '../scripts/lib/job-identity.mjs';

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `posting-${n}`, slug: `posto-${n}`, companyKey: 'grande-datore',
  url: `https://jobs.example/vacancy/${n}`, sourceIdentity: `jobs.example/vacancy/${n}`, ...over,
});

/** What the index replaces: every row of the archive, compared one by one. */
const scan = (entry: object, archive: Iterable<object>) => {
  const wanted = stablePostingIdentities(entry);
  return [...archive].filter((other) => [...stablePostingIdentities(other)].some((identity) => wanted.has(identity)));
};

describe('indice delle schede per annuncio', () => {
  const archive = Array.from({ length: 300 }, (_, n) => row(n % 120, { id: n % 7 ? `posting-${n % 120}` : `copy-${n}`, slug: `posto-${n}` }));

  it('finds the same rows as a full scan of the archive', () => {
    const index = createPostingIdentityIndex(archive);
    for (let n = 0; n < 140; n += 1) {
      const entry = row(n);
      const found = index.sharing(entry);
      expect(new Set(found)).toEqual(new Set(scan(entry, archive)));
      expect(found.size === 0).toBe(n >= 120);
    }
  });

  it('finds a row under an identity it gained, and no longer after it left', () => {
    const legacy: Record<string, unknown> = { slug: 'posto-vecchio', title: 'Scheda senza fonte', companyKey: 'grande-datore' };
    const index = createPostingIdentityIndex([legacy]);
    const entry = row(900);
    expect(index.sharing(entry).size).toBe(0);
    Object.assign(legacy, { id: entry.id, sourceIdentity: entry.sourceIdentity });
    index.add(legacy);
    expect([...index.sharing(entry)]).toEqual([legacy]);
    index.remove(legacy);
    expect(index.sharing(entry).size).toBe(0);
  });

  it('reads only the rows of the posting, whatever the size of the archive', () => {
    let reads = 0;
    const counted = Array.from({ length: 2000 }, (_, n) => Object.defineProperty(row(n), 'sourceIdentity', {
      enumerable: true, get: () => { reads += 1; return `jobs.example/vacancy/${n}`; },
    }));
    const index = createPostingIdentityIndex(counted);
    reads = 0;
    for (let n = 0; n < 2000; n += 1) index.sharing(row(n));
    expect(reads).toBe(0);
  });
});
