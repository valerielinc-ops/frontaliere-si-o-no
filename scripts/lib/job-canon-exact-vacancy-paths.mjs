import { createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { loadCantonUrlSlugs } from './canton-url-slugs.mjs';
import { JOB_CANON_VACANCY_SHARD_PROOF } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';

const LOCALES = ['it', 'en', 'de', 'fr'];
const DETAIL_PATH = /^(?:(\/(en|de|fr))?\/[a-z-]+\/)([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
const RESERVED_LEAF = /^(?:azienda|company|unternehmen|entreprise)-/;
let roots;

export function exactVacancyPath(value) {
  if (typeof value !== 'string') throw new Error('Missing exact vacancy path');
  const match = DETAIL_PATH.exec(value);
  if (!match || RESERVED_LEAF.test(match[3])) throw new Error('Invalid exact vacancy path');
  const locale = match[2] ?? 'it';
  const slug = match[3];
  const root = value.slice(0, -(slug.length + 1));
  if (!roots) {
    const cantonSlugFile = loadCantonUrlSlugs();
    const { resolveCantonSection } = createCantonResolvers({ cantonSlugFile, municipalitiesFile: { cantons: {} } });
    roots = new Map(LOCALES.flatMap((key) =>
      Object.keys(cantonSlugFile.cantons).map((canton) =>
        [`${key === 'it' ? '' : '/' + key}/${resolveCantonSection(key, canton)}/`, canton])));
  }
  const canton = roots.get(root);
  if (!canton) throw new Error('Unrecognized exact vacancy canton namespace');
  return { canton, locale, root, slug };
}

export function isExactVacancyOwnerId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

/** Validate, then order exact vacancy paths for the release digest.
 * @param {unknown} value
 * @param {string} slug
 * @returns {Record<string, { destination: string, ownerId: string, proof?: typeof JOB_CANON_VACANCY_SHARD_PROOF }>}
 */
export function canonicalJobCanonExactVacancyPaths(value, slug) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error('Invalid exact vacancy redirects');
  }
  const entries = Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return Object.fromEntries(entries.map(([source, claim]) => {
    const usesProof = claim && typeof claim === 'object' && Object.hasOwn(claim, 'proof');
    if (!claim || typeof claim !== 'object' || Array.isArray(claim) || Object.keys(claim).length !== (usesProof ? 3 : 2)
      || (usesProof && claim.proof !== JOB_CANON_VACANCY_SHARD_PROOF)
      || !isExactVacancyOwnerId(claim.ownerId)) throw new Error('Invalid exact vacancy owner');
    const { destination, ownerId } = claim;
    const from = exactVacancyPath(source);
    const to = exactVacancyPath(destination);
    if (from.slug !== slug || from.root !== to.root || source === destination) {
      throw new Error('Invalid exact vacancy redirect scope');
    }
    return [source, usesProof ? { destination, ownerId, proof: JOB_CANON_VACANCY_SHARD_PROOF } : { destination, ownerId }];
  }));
}

/**
 * @param {unknown} value
 * @param {string} slug
 * @param {string} buildId
 * @returns {Record<string, { target: string, locale: string, ownerId: string, sourcePostingUrlHref: string, buildId: string }>}
 */
export function canonicalJobHistoricalRoutePaths(value, slug, buildId) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length
    || typeof buildId !== 'string' || !/^[0-9]{1,20}$/.test(buildId)) {
    throw new Error('Invalid historical job route namespace');
  }
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([source, claim]) => {
    if (!claim || typeof claim !== 'object' || Array.isArray(claim) || Object.keys(claim).length !== 5) {
      throw new Error('Invalid historical job route claim');
    }
    const { target, locale, ownerId, sourcePostingUrlHref, buildId: generation } = claim;
    const from = exactVacancyPath(source);
    const to = exactVacancyPath(target);
    const posting = new URL(sourcePostingUrlHref);
    if (from.slug !== slug || source === target || from.locale !== locale || to.locale !== locale
      || !isExactVacancyOwnerId(ownerId) || generation !== buildId
      || !['http:', 'https:'].includes(posting.protocol) || posting.username || posting.password
      || posting.href !== sourcePostingUrlHref) throw new Error('Invalid historical job route scope');
    return [source, { target, locale, ownerId, sourcePostingUrlHref, buildId }];
  }));
}
