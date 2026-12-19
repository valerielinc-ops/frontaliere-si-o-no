/**
 * Partition Prospective medium 1005736 by its source workplace owner.
 *
 * Only a positively identified sibling owner is an intentional exclusion.
 * Missing or novel workplace values are ambiguous and must fail the crawl
 * rather than disappear from one company's snapshot.
 *
 * @param {object} listing
 * @param {'baloise'|'helvetia'} expectedOwner
 * @returns {boolean}
 */
export function isBaloiseHelvetiaMediumListing(listing, expectedOwner) {
  if (expectedOwner !== 'baloise' && expectedOwner !== 'helvetia') {
    throw new Error(`Unknown Baloise/Helvetia medium owner ${String(expectedOwner)}`);
  }

  const workplace = String(listing?.szas?.sza_workplace || '').trim();
  if (!workplace) {
    throw new Error('Prospective medium 1005736 listing has no workplace owner evidence');
  }

  const owner = /^baloise\b/i.test(workplace)
    ? 'baloise'
    : /^helvetia\b/i.test(workplace)
      ? 'helvetia'
      : null;
  if (!owner) {
    throw new Error(`Prospective medium 1005736 has an unknown workplace owner: ${workplace}`);
  }

  return owner === expectedOwner;
}
