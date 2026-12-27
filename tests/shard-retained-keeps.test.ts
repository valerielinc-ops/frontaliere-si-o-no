// Archive pages a short build left online stay in the shard: with the plain and
// the hash layout, and back to a build of everything. Real publisher; see
// shard-retained-pages.test.ts for every case.
import { expect, it } from 'vitest';

import { ordinaryLimit } from '../scripts/lib/expired-archive-lane.mjs';
import {
  ARCHIVE, FIRST, LIVE, archived, bare, published, push, scope, section, seed, service, useSection, useShard,
} from './helpers/shardPush';

useShard();

it('keeps them, says when many other pages go, and returns to a build of everything', () => {
  const bares = (name: string, length: number) => Object.fromEntries(Array.from({ length }, (_, i) => [`${name}-${i}`, bare(`${name} ${i}`)]));
  // Enough other pages not to meet the guard on large shrinks first.
  const stay = bares('stay', 110);
  expect(push({ ...FIRST, ...stay, ...bares('gone', 101) }, { run: '100' }).status).toBe(0);

  const short = push({ ...LIVE, ...stay }, { retained: ARCHIVE });
  expect(short.status, short.output).toBe(0);
  expect(short.output).toContain('retained=3 (fast-lane=0) overridden=0 written=0 removed-declared=0 removed-undeclared=0 removed-ordinary=101 losses=0');
  expect(short.output).toContain(`::warning::${scope}: 101 pages that are not archive ones removed`);
  expect(short.notices[section]).toEqual([expect.stringMatching(/^101 pagine che non sono d'archivio .* prime 20: /)]);
  const online = published();
  expect(Object.keys(online)).toHaveLength(117);
  expect(online).toMatchObject({ job: 'open job, edited', old1: 'closed 1', old2: 'closed 2', old3: 'closed 3' });
  expect(service('.shard-carried')).toBe('3');
  expect([ordinaryLimit(500), ordinaryLimit(323_853)]).toEqual([100, 3_238]);

  // Rendered again and dropped as declared; the third is still only online.
  const next = push({ ...LIVE, ...stay, old1: archived('closed 1, new text') }, { retained: ['old3'], written: ['old1'], dropped: ['old2'] });
  expect([next.status, next.notices], next.output).toEqual([0, {}]);
  const then = published();
  expect(then).toMatchObject({ old1: 'closed 1, new text', old3: 'closed 3' });
  expect(then).not.toHaveProperty('old2');

  // The option off, as a build of today.
  const back = push({ ...FIRST, ...stay });
  expect(back.status, back.output).toBe(0);
  expect(published()).toMatchObject({ old1: 'closed 1', old2: 'closed 2', old3: 'closed 3', job: 'open job' });
  expect(() => service('.shard-carried')).toThrow();
}, 120_000);

it('keeps them in the hash layout', () => {
  useSection('zurigo');
  seed();
  const short = push(LIVE, { retained: ARCHIVE });
  expect(short.status, short.output).toBe(0);
  expect(short.output).not.toContain('using full overlay');
  expect(published()).toEqual({
    '': 'section root', job: 'open job, edited', other: 'other job',
    old1: 'closed 1', old2: 'closed 2', old3: 'closed 3', nude: 'old address without a record',
  });
}, 120_000);
