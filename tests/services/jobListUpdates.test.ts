import { describe, expect, it, vi } from 'vitest';
import { stableListUpdate, withJobDetail } from '@/services/jobListUpdates';

interface Job { id: string; title: string; description?: string; tags?: string[] }

const first: Job = { id: 'a', title: 'Addetto logistica' };
const second: Job = { id: 'b', title: 'Cuoco' };

describe('withJobDetail', () => {
  it('writes the detail over that job only, on a new list', () => {
    const list = [first, second];
    const next = withJobDetail(list, 'a', { description: 'Turni del mattino' });
    expect(next).not.toBe(list);
    expect(next[0]).toEqual({ ...first, description: 'Turni del mattino' });
    expect(next[1]).toBe(second);
    expect(list[0]).toBe(first);
    expect(first).not.toHaveProperty('description');
  });

  it('returns the list itself when the job is not in it', () => {
    const list = [first, second];
    expect(withJobDetail(list, 'z', { description: 'x' })).toBe(list);
  });

  it('returns the list itself when the job already has every field of the detail', () => {
    const tags = ['muletto'];
    const list = [{ ...first, description: 'Turni', tags }, second];
    expect(withJobDetail(list, 'a', { description: 'Turni', tags })).toBe(list);
    expect(withJobDetail(list, 'a', {})).toBe(list);
  });

  it('still writes a field that differs, or that the detail empties', () => {
    const list = [{ ...first, description: 'Turni' }];
    expect(withJobDetail(list, 'a', { description: 'Turni di notte' })[0].description).toBe('Turni di notte');
    const emptied = withJobDetail(list, 'a', { description: undefined });
    expect(emptied).not.toBe(list);
    expect(emptied[0].description).toBeUndefined();
  });
});

describe('stableListUpdate', () => {
  it('gives the same object for the same starting list, computing it once', () => {
    const compute = vi.fn((list: Job[]) => withJobDetail(list, 'a', { description: 'Turni' }));
    const update = stableListUpdate(compute);
    const list = [first, second];
    const next = update(list);
    expect(update(list)).toBe(next);
    expect(update(list)).toBe(next);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('keeps one result per starting list when two alternate, as with a pending transition', () => {
    const update = stableListUpdate((list: Job[]) => withJobDetail(list, 'a', { description: 'Turni' }));
    const before = [first];
    const withCatalogue = [first, second];
    const results = [before, withCatalogue, before, withCatalogue].map(update);
    expect(results[2]).toBe(results[0]);
    expect(results[3]).toBe(results[1]);
    expect(results[0]).toHaveLength(1);
    expect(results[1]).toHaveLength(2);
  });

  it('keeps a chain of updates stable', () => {
    const detail = stableListUpdate((list: Job[]) => withJobDetail(list, 'a', { description: 'Turni' }));
    const added = stableListUpdate((list: Job[]) => [...list, second]);
    const list = [first];
    expect(detail(added(list))).toBe(detail(added(list)));
  });
});
