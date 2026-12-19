/**
 * Partition Prospective medium 1003280 by the source's tenant tag.
 * Only KSNW and LUKS are documented owners; absent or novel tags are
 * ambiguous and must stop publication rather than count as an exclusion.
 *
 * @param {object} listing
 * @param {'KSNW'|'LUKS'} expectedOwner
 * @returns {boolean}
 */
export function isLuksSharedMediumListing(listing, expectedOwner) {
  if (expectedOwner !== 'KSNW' && expectedOwner !== 'LUKS') {
    throw new Error(`Unknown LUKS/KSNW medium owner ${String(expectedOwner)}`);
  }

  const rawTags = listing?.attributes?.['40'];
  const tags = Array.isArray(rawTags)
    ? rawTags.map((value) => String(value || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const owners = [...new Set(tags.filter((tag) => tag === 'KSNW' || tag === 'LUKS'))];
  const unknownTags = tags.filter((tag) => tag !== 'KSNW' && tag !== 'LUKS');
  if (owners.length !== 1 || unknownTags.length > 0) {
    const ownerEvidence = unknownTags.length > 0
      ? 'unknown or conflicting'
      : owners.length === 0 ? 'missing' : 'conflicting';
    throw new Error(
      `Prospective medium 1003280 listing has ${ownerEvidence} tenant-owner tags: ${tags.join(', ') || '(missing)'}`,
    );
  }

  return owners[0] === expectedOwner;
}
