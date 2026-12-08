import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGGREGATE_CANTON_CODE, fetchAllJobs, fetchJobDetailData, fetchJobsForCanton } from '../../services/jobsService';
import { selectJobBoardInventory } from '../../services/jobBoardInventory';

const inventory = [
  { id: 'ticino', canton: 'TI' },
  { id: 'st-gallen', canton: 'SG' },
  { id: 'aargau', canton: 'AG' },
  { id: 'jura', canton: 'JU' },
  { id: 'unassigned' },
  { id: 'st-gallen', canton: 'SG' },
].map((job) => ({ ...job, title: 'Ruolo', company: 'Esempio SA' }));

afterEach(() => vi.unstubAllGlobals());

describe('national job-board inventory', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('loads every canton from the same %s slim snapshot used by SEO', async (locale) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(inventory), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const [loaded, sameSnapshot] = await Promise.all([
      fetchJobsForCanton(AGGREGATE_CANTON_CODE, locale),
      fetchAllJobs(locale),
    ]);
    expect(sameSnapshot).toBe(loaded);
    expect(await fetchAllJobs(locale)).toBe(loaded);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(`/data/jobs-${locale}-index.json`);
    expect(loaded).toEqual(inventory);
    expect(selectJobBoardInventory(loaded, AGGREGATE_CANTON_CODE).map((job) => job.id))
      .toEqual(['ticino', 'st-gallen', 'aargau', 'jura', 'unassigned']);
  });

  it('shares detail requests and retries a failed detail lookup', async () => {
    const detail = { description: 'Dati del posto' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(detail)));
    vi.stubGlobal('fetch', fetchMock);

    const first = fetchJobDetailData('shared-test-job');
    expect(fetchJobDetailData('shared-test-job')).toBe(first);
    await expect(first).rejects.toThrow('HTTP 503');
    await expect(fetchJobDetailData('shared-test-job')).resolves.toEqual(detail);
    await expect(fetchJobDetailData('shared-test-job')).resolves.toEqual(detail);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps pending detail requests shared beyond the completed cache capacity', async () => {
    const complete: Array<() => void> = [];
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => {
      complete.push(() => resolve(new Response('{}')));
    }));
    vi.stubGlobal('fetch', fetchMock);

    const requests = Array.from({ length: 51 }, (_, i) => fetchJobDetailData(`pending-${i}`));
    expect(fetchJobDetailData('pending-0')).toBe(requests[0]);
    expect(fetchMock).toHaveBeenCalledTimes(requests.length);
    complete.forEach(resolve => resolve());
    await Promise.all(requests);
  });

  it('continues to fetch only the requested shard for a canton route', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([inventory[0]]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('indexedDB', undefined);

    expect(await fetchJobsForCanton('TI', 'it')).toEqual([inventory[0]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/data/jobs-by-canton/TI-it.json');
  });
});
