import { describe, expect, it, vi } from 'vitest';

import { slugNamesRecordPlace, verifiedExpiredArchiveRoute } from '../build-plugins/shared/expiredArchiveOwner';
import { insertJobBoardNoindexTargetMarker, markJobBoardNoindexTargetHtml } from '../build-plugins/shared/expiredCrossLocaleBridge';
import { ExpiredRecordMemo } from '../build-plugins/shared/expiredRecordMemo';

describe('ExpiredRecordMemo', () => {
  it('computes a value once per record and key, also when it is undefined', () => {
    const memo = new ExpiredRecordMemo();
    const [a, b] = [{}, {}];
    const compute = vi.fn(() => undefined as string | undefined);
    for (const record of [a, a, b, a]) for (const key of ['it', 'de']) expect(memo.get(record, key, compute)).toBeUndefined();
    expect(compute).toHaveBeenCalledTimes(4);
  });

  it('keeps nothing without a record', () => {
    const memo = new ExpiredRecordMemo();
    let n = 0;
    expect([memo.get(undefined, 'k', () => ++n), memo.get(undefined, 'k', () => ++n)]).toEqual([1, 2]);
    expect(memo.size).toBe(0);
  });

  it('drops the least recently used record at the limit', () => {
    const memo = new ExpiredRecordMemo(2);
    const [a, b, c] = [{}, {}, {}];
    const read = (record: object, value: string) => memo.get(record, 'k', () => value);
    read(a, 'a1'); read(b, 'b1');
    expect(read(a, 'a2')).toBe('a1');
    read(c, 'c1');
    expect(memo.size).toBe(2);
    expect(read(a, 'a3')).toBe('a1');
    expect(read(b, 'b2')).toBe('b2');
  });

  it('computes a value that reads another one of the same record', () => {
    const memo = new ExpiredRecordMemo(1);
    const record = {};
    expect(memo.get(record, 'outer', () => `${memo.get(record, 'inner', () => 'x')}y`)).toBe('xy');
    expect(memo.get(record, 'inner', () => 'z')).toBe('x');
  });
});

describe('what the expired sweep no longer repeats', () => {
  const job = { title: 'Koch', company: 'Beispiel AG', location: 'Bern', canton: 'BE', slug: 'koch-beispiel-bern', slugByLocale: { de: 'koch-beispiel-bern' }, previousSlugsByLocale: { de: ['koch-beispiel-zuerich'] } };

  it('a remembered place verdict gives the same answer', () => {
    for (const slug of ['koch-beispiel-bern', 'koch-beispiel-zuerich', 'altro']) {
      const place = vi.fn(slugNamesRecordPlace);
      for (const locale of ['de', 'it']) {
        expect(verifiedExpiredArchiveRoute(job, slug, locale, false, undefined, place), `${locale} ${slug}`)
          .toBe(verifiedExpiredArchiveRoute(job, slug, locale));
      }
    }
    expect(verifiedExpiredArchiveRoute(job, 'koch-beispiel-bern', 'de')).toBe(true);
    expect(verifiedExpiredArchiveRoute(job, 'koch-beispiel-zuerich', 'de')).toBe(false);
  });

  it('marks a page known to be noindex like the page read for its robots tag, once', () => {
    const page = '<html><head><title>x</title><meta name="robots" content="noindex,follow">\n</head><body></body></html>';
    const marked = insertJobBoardNoindexTargetMarker(page);
    expect(marked).not.toBe(page);
    expect(marked).toBe(markJobBoardNoindexTargetHtml(page));
    expect(insertJobBoardNoindexTargetMarker(marked)).toBe(marked);
  });
});
