/**
 * An archived posting must not hand an open one the address of a third town
 * (#23573): the visitor of «…-interlaken» would land on the advert in
 * Schöftland. Archive records carry such addresses from older merges, and the
 * reconciliation replays them when their posting is listed again.
 *
 * Refusing is safe: the address stays on the archive record, which the caller
 * then keeps with its pages.
 */
import { swissMunicipalityCantons } from './target-swiss-locations.mjs';

const normalized = (value) => String(value ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '');

/** The town an address ends with, past a canton code and a collision suffix; '' without one. */
export function townAtEndOfAddress(slug) {
  const words = String(slug ?? '')
    .replace(/(-(?=[0-9a-z]*\d)[0-9a-z]{6,8})+$/, '')
    .replace(/-\d{1,2}$/, '')
    .split('-');
  // «…-buchs-ag»: the two letters are the canton, the town is before them.
  if (words.length > 1 && /^[a-z]{2}$/.test(words.at(-1))) words.pop();
  for (let size = Math.min(4, words.length); size > 0; size -= 1) {
    const name = words.slice(-size);
    if (name.join('').length < 3) continue;
    if (swissMunicipalityCantons(name.join(' '), { includeOfficialLocalities: true }).length > 0) return name.join('-');
  }
  return '';
}

/**
 * Whether the address names a town found nowhere in the records: not in their
 * places and not in their current addresses (an employer's town belongs to its
 * postings, wherever they are).
 */
export function namesTownOfNeither(slug, ...records) {
  const town = townAtEndOfAddress(slug);
  if (!town) return false;
  const known = records
    .flatMap((record) => [
      record?.location, record?.addressLocality, record?.slug, ...Object.values(record?.slugByLocale ?? {}),
    ])
    .filter(Boolean)
    .map((value) => `-${normalized(value)}-`);
  // «bern» is named by «Bern Bümpliz», and «st-gallen» by «St. Gallen und Umgebung».
  return !town.split('-')
    .filter((word) => word.length > 2)
    .some((word) => known.some((value) => value.includes(`-${word}-`)));
}
