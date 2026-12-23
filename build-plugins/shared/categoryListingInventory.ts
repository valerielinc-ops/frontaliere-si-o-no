import { compareNewestJobs, type NewestJobOrderFields } from './newestJobOrder';

export const CATEGORY_LISTING_PAGE_SIZE = 30;
export const CATEGORY_LISTING_MAX_PAGES = 10;

/** Newest first, like every other capped list of active jobs: see compareNewestJobs. */
export function sortCategoryListingJobs<T extends NewestJobOrderFields>(jobs: readonly T[]): T[] {
  return [...jobs].sort(compareNewestJobs);
}
