// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chunk = vi.hoisted(() => ({ fails: false }));
vi.mock('@/services/resilientImport', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/resilientImport')>();
  return {
    ...original,
    resilientImport: (...args: Parameters<typeof original.resilientImport>) =>
      chunk.fails ? Promise.reject(new Error('chunk gone')) : original.resilientImport(...args),
  };
});

import { useEmployerBrand } from '@/hooks/useEmployerBrand';

beforeEach(() => { chunk.fails = false; });

describe('useEmployerBrand', () => {
  it('is pending on a curated company until its copy arrives', async () => {
    const { result } = renderHook(() => useEmployerBrand('lidl'));
    expect(result.current).toEqual({ brand: null, pending: true });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.brand?.brandKey).toBe('lidl');
  });

  it.each([null, 'azienda-sconosciuta', 'constructor'])('is never pending for %j', (slug) => {
    const { result } = renderHook(() => useEmployerBrand(slug));
    expect(result.current).toEqual({ brand: null, pending: false });
  });

  it('drops the brand of the previous company as soon as the page changes', async () => {
    const { result, rerender } = renderHook(({ slug }) => useEmployerBrand(slug), { initialProps: { slug: 'lidl' as string | null } });
    await waitFor(() => expect(result.current.brand?.brandKey).toBe('lidl'));
    rerender({ slug: 'manor-ag' });
    expect(result.current).toEqual({ brand: null, pending: true });
    await waitFor(() => expect(result.current.brand?.brandKey).toBe('manor-ag'));
  });

  it('settles with no brand when the chunk cannot be loaded', async () => {
    chunk.fails = true;
    const { result } = renderHook(() => useEmployerBrand('lidl'));
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toEqual({ brand: null, pending: false });
  });
});
