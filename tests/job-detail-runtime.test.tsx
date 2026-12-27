// @vitest-environment jsdom
/**
 * What an open ad loads on demand: its JobPosting builder, and the hook that waits for it.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobListing } from '@/components/community/JobBoard';
import { buildDetailJobPosting } from '@/services/jobs/jobDetailRuntime';

const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();

const job = {
  id: 'job-fixture-1',
  slug: 'addetto-logistica-esempio-mendrisio-1',
  title: 'Addetto logistica',
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: 'https://jobs.example.ch/addetto-1',
  description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
  salaryMin: 52000,
  salaryMax: 61000,
  currency: 'CHF',
  salarySource: 'reported',
  datePosted: daysAgo(3),
  crawledAt: daysAgo(1),
} as unknown as JobListing;

const build = (overrides: Partial<JobListing> = {}, rawLogo: string | null = '/images/brands/esempio.png') =>
  buildDetailJobPosting({ ...job, ...overrides }, {
    locale: 'it',
    canonicalUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/addetto/',
    origin: 'https://frontaliereticino.ch',
    rawLogo,
  }) as Record<string, any>;

describe('buildDetailJobPosting', () => {
  it('keeps every field Google requires', () => {
    const posting = build();
    expect(posting).toMatchObject({
      '@type': 'JobPosting',
      title: 'Addetto logistica',
      hiringOrganization: { name: 'Esempio Logistica SA' },
      jobLocation: { address: { addressLocality: 'Mendrisio', addressRegion: 'TI', postalCode: '6850' } },
      baseSalary: { currency: 'CHF', value: { minValue: 52000, maxValue: 61000 } },
    });
    expect(posting.description).toContain('Preparazione degli ordini');
    expect(posting.datePosted).toBeTruthy();
    expect(posting.employmentType).toBeTruthy();
    expect(posting.jobLocation.address.streetAddress).toBeTruthy();
  });

  it('gives Google a fetchable logo', () => {
    expect(build().hiringOrganization.logo).toBe('https://frontaliereticino.ch/images/brands/esempio.png');
    expect(build({}, 'data:image/svg+xml,abc').hiringOrganization.logo)
      .toBe('https://frontaliereticino.ch/icons/icon-512x512.png');
  });

  // The builder decides what an incomplete record is worth: no substitute value on the way in.
  it.each(['title', 'company'] as const)('hands the builder an empty %s as it is, and keeps its refusal', async (field) => {
    vi.resetModules();
    const builder = vi.fn().mockReturnValue(null);
    vi.doMock('@/build-plugins/shared/jobPostingSchema', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/build-plugins/shared/jobPostingSchema')>()),
      buildJobPostingSchema: builder,
    }));
    const runtime = await import('@/services/jobs/jobDetailRuntime');
    expect(runtime.buildDetailJobPosting({ ...job, [field]: '' }, {
      locale: 'it',
      canonicalUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/addetto/',
      origin: 'https://frontaliereticino.ch',
      rawLogo: null,
    })).toBeNull();
    expect(builder).toHaveBeenCalledTimes(1);
    expect(builder.mock.calls[0][0][field]).toBe('');
    vi.doUnmock('@/build-plugins/shared/jobPostingSchema');
  });
});

describe('useJobDetailRuntime', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('@/services/resilientImport');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for nothing while no ad is open', async () => {
    const { useJobDetailRuntime } = await import('@/hooks/useJobDetailRuntime');
    const { result } = renderHook(() => useJobDetailRuntime(null));
    expect(result.current).toEqual({ runtime: null, placeRuntime: null, pending: false });
  });

  it('is pending, then hands over the runtime', async () => {
    const { useJobDetailRuntime } = await import('@/hooks/useJobDetailRuntime');
    const { result } = renderHook(() => useJobDetailRuntime('ad-a'));
    expect(result.current).toEqual({ runtime: null, placeRuntime: null, pending: true });
    await waitFor(() => expect(result.current.runtime?.buildDetailJobPosting).toBeTypeOf('function'));
    expect(result.current.placeRuntime).toBe(result.current.runtime);
    expect(result.current.pending).toBe(false);
  });

  it('stops holding the side column after the wait, and adds no late place facts to that ad', async () => {
    vi.useFakeTimers();
    let arrive = (_file: object) => {};
    vi.doMock('@/services/resilientImport', () => ({
      resilientImport: () => new Promise<object>((resolve) => { arrive = resolve; }),
    }));
    const { PLACE_FACTS_MAX_WAIT_MS, useJobDetailRuntime } = await import('@/hooks/useJobDetailRuntime');
    const { result, rerender } = renderHook((viewKey: string) => useJobDetailRuntime(viewKey), { initialProps: 'ad-a' });
    act(() => { vi.advanceTimersByTime(PLACE_FACTS_MAX_WAIT_MS - 1); });
    expect(result.current.pending).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.pending).toBe(false);

    const file = { buildDetailJobPosting: () => null };
    await act(async () => { arrive(file); });
    // JobPosting and FAQ get the file; the painted column does not grow.
    expect(result.current.runtime).toBe(file);
    expect(result.current.placeRuntime).toBeNull();
    rerender('ad-b');
    expect(result.current.placeRuntime).toBe(file);
    rerender('ad-a');
    expect(result.current.placeRuntime).toBe(file);
  });

  it('stops waiting when the file does not load, and asks again the next time', async () => {
    const load = vi.fn().mockRejectedValue(new Error('offline'));
    vi.doMock('@/services/resilientImport', () => ({ resilientImport: load }));
    const { loadJobDetailRuntime, useJobDetailRuntime } = await import('@/hooks/useJobDetailRuntime');
    const { result } = renderHook(() => useJobDetailRuntime('ad-a'));
    await waitFor(() => expect(result.current).toEqual({ runtime: null, placeRuntime: null, pending: false }));
    await expect(loadJobDetailRuntime()).rejects.toThrow('offline');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
