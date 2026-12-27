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
  .replace(/^-|-$/g, '')
  // «Sankt Gallen» and «Saint-Gall» abbreviate to the same first word.
  .replace(/(^|-)(sankt|saint)(?=-)/g, '$1st');

const addressWords = (slug) => String(slug ?? '')
  .replace(/(-(?=[0-9a-z]*\d)[0-9a-z]{6,8})+$/, '')
  .replace(/-\d{1,2}$/, '')
  .split('-');

/**
 * The cantons of a town as an address spells it. The register knows «St. Gallen»
 * and not «Sankt Gallen», «Saint-Imier» and not «St Imier»: the spelling as
 * written goes first, the «st» form only when the register has no such name.
 */
function townCantons(words) {
  const lookup = (name) => swissMunicipalityCantons(name, { includeOfficialLocalities: true });
  const written = lookup(words.join(' '));
  if (written.length > 0 || !/^(?:sankt|saint)$/.test(words[0])) return written;
  return lookup(['st', ...words.slice(1)].join(' '));
}

/** The town an address ends with, past a canton code and a collision suffix; '' without one. */
export function townAtEndOfAddress(slug) {
  const words = addressWords(slug);
  // «…-buchs-ag»: the two letters are the canton, the town is before them.
  if (words.length > 1 && /^[a-z]{2}$/.test(words.at(-1))) words.pop();
  for (let size = Math.min(4, words.length); size > 0; size -= 1) {
    const name = words.slice(-size);
    if (name.join('').length < 3) continue;
    if (townCantons(name).length > 0) return name.join('-');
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
  const named = normalized(town);
  const names = (value) => `-${normalized(value)}-`.includes(`-${named}-`);
  const known = records.flatMap((record) => [
    record?.location, record?.addressLocality, record?.slug, ...Object.values(record?.slugByLocale ?? {}),
  ]).filter(Boolean);
  // The whole name: «Bad Zurzach» is not «Bad Ragaz». «bern» is named by
  // «Bern Bümpliz», and «st-gallen» by «St. Gallen und Umgebung».
  if (!known.some(names)) return true;
  // «…-buchs-ag» is not the Buchs of canton SG.
  const canton = addressWords(slug).at(-1);
  const cantons = townCantons(town.split('-'));
  if (cantons.length < 2 || !cantons.some((code) => code.toLowerCase() === canton)) return false;
  const placed = records.filter((record) => record?.canton
    && [record.location, record.addressLocality].filter(Boolean).some(names));
  return placed.length > 0
    && !placed.some((record) => String(record.canton).toLowerCase() === canton)
    && !known.some((value) => `-${normalized(value)}-`.includes(`-${named}-${canton}-`));
}
