import { useEffect, useState } from 'react';
import type { EmployerBrand } from '@/services/employerBrands';
import { EMPLOYER_BRAND_NAMES } from '@/services/employerBrandKeys';
import { resilientImport } from '@/services/resilientImport';

/**
 * The curated brand of a company page. Its copy loads only for the curated
 * slugs: `pending` stays true until that load settles, and a failed load
 * settles with no brand.
 */
export function useEmployerBrand(slug: string | null): { brand: EmployerBrand | null; pending: boolean } {
  const curatedSlug = slug && EMPLOYER_BRAND_NAMES.has(slug) ? slug : null;
  const [loaded, setLoaded] = useState<{ slug: string; brand: EmployerBrand | null } | null>(null);
  useEffect(() => {
    if (!curatedSlug) return;
    let alive = true;
    resilientImport(() => import('@/services/employerBrands'), (m) => typeof m.getEmployerBrandBySlug === 'function')
      .then((m) => m.getEmployerBrandBySlug(curatedSlug), () => null)
      .then((brand) => { if (alive) setLoaded({ slug: curatedSlug, brand }); });
    return () => { alive = false; };
  }, [curatedSlug]);
  const settled = curatedSlug && loaded?.slug === curatedSlug ? loaded : null;
  return { brand: settled?.brand ?? null, pending: Boolean(curatedSlug) && !settled };
}
