import { JOB_CANON_VACANCY_SHARD_PROOF } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';

import { exactVacancyPath, isExactVacancyOwnerId } from './job-canton-detail-path.mjs';
export { exactVacancyPath, isExactVacancyOwnerId } from './job-canton-detail-path.mjs';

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
