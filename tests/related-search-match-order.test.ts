/**
 * TokenIndex picks where to start reading (the shortest lists, the role's own
 * jobs) to avoid walking every posting list. Whatever it picks, the listing is
 * the one of the plain definition: jobs with every token first, then jobs with
 * fewer tokens by score, corpus order inside each score, capped.
 */
import { describe, expect, it } from 'vitest';

import { TokenIndex } from '../build-plugins/relatedSearchClustersPlugin';

type Job = { id: number; canton: string; roles: string[] };

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function plainListing(
  jobs: Job[], lists: number[][], maxJobs: number, minScore: number, accept: (job: Job, idx: number) => boolean,
): number[] {
  const score = jobs.map((_, idx) => lists.filter((list) => list.includes(idx)).length);
  const out: number[] = [];
  for (let wanted = lists.length; wanted >= Math.min(minScore, lists.length); wanted--) {
    jobs.forEach((job, idx) => {
      if (score[idx] === wanted && accept(job, idx)) out.push(idx);
    });
  }
  return out.slice(0, maxJobs);
}

describe('TokenIndex.matchingJobs', () => {
  const rand = random(20261225);
  const jobs: Job[] = Array.from({ length: 700 }, (_, id) => ({
    id, canton: ['TI', 'ZH', 'GR', ''][Math.floor(rand() * 4)], roles: [],
  }));
  // From a rare word to one found in most jobs.
  const shares = [0.004, 0.02, 0.08, 0.3, 0.6, 0.95];
  const listOf = (share: number) => jobs.map((_, idx) => idx).filter(() => rand() < share);

  it('returns the plain listing on every mix of list sizes, floors and filters', () => {
    let orFilled = 0;
    let restricted = 0;
    for (let round = 0; round < 1_500; round++) {
      const lists = Array.from({ length: 1 + Math.floor(rand() * 5) }, () => listOf(shares[Math.floor(rand() * shares.length)]));
      const tokens = lists.map((_, i) => `t${i}`);
      const index = new TokenIndex(jobs as never);
      index.seedPostings('it', tokens.map((token, i) => ({ token, list: lists[i] })));
      const minScore = 1 + Math.floor(rand() * 2);
      const maxJobs = [3, 40, 1_000][Math.floor(rand() * 3)];
      const role = rand() < 0.5 ? listOf(shares[Math.floor(rand() * 4)]) : null;
      const cantonCodes = rand() < 0.3 ? new Set(['TI', 'GR']) : undefined;
      const accept = (_job: unknown, idx: number) => role === null || role.includes(idx);

      const expected = plainListing(jobs, lists, maxJobs, minScore,
        (job, idx) => accept(job, idx) && (!cantonCodes || cantonCodes.has(job.canton)));
      const found = index.matchingJobs('it', tokens, maxJobs, minScore, accept as never, { cantonCodes, within: role ?? undefined });
      expect(found.map((job) => (job as unknown as Job).id)).toEqual(expected);
      // A probe may stop early, but its floor holds exactly when the listing's does.
      const floor = 1 + Math.floor(rand() * 5);
      if (floor <= maxJobs) {
        const probed = index.matchingJobs('it', tokens, maxJobs, minScore, accept as never,
          { cantonCodes, within: role ?? undefined, stopWhenAtLeast: floor });
        expect(probed.length >= floor).toBe(expected.length >= floor);
      }

      if (expected.some((idx) => lists.some((list) => !list.includes(idx)))) orFilled++;
      if (role) restricted++;
    }
    // Not a vacuous pass.
    expect(orFilled).toBeGreaterThan(300);
    expect(restricted).toBeGreaterThan(300);
  });

  it('leaves no score behind for the next query', () => {
    const index = new TokenIndex(jobs as never);
    index.seedPostings('it', [
      { token: 'a', list: [1, 2, 3] }, { token: 'b', list: [2, 3, 4] }, { token: 'c', list: [5] },
    ]);
    const ids = () => index.matchingJobs('it', ['a', 'b', 'c'], 10, 1).map((job) => (job as unknown as Job).id);
    expect(ids()).toEqual([2, 3, 1, 4, 5]);
    // A probe that stops early, and one that never reaches its floor.
    index.matchingJobs('it', ['a', 'b', 'c'], 10, 1, undefined, { stopWhenAtLeast: 2 });
    index.matchingJobs('it', ['a', 'b', 'c'], 10, 2, undefined, { stopWhenAtLeast: 9 });
    expect(ids()).toEqual([2, 3, 1, 4, 5]);
  });
});
