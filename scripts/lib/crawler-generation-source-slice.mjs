import { canonicalJson } from './canonical-json-digest.mjs';

function sourceProjection(slice) {
  if (!slice || typeof slice !== 'object' || !Array.isArray(slice.jobs)) return null;
  if (slice.jobs.some((job) => !job || typeof job !== 'object' || Array.isArray(job))) return null;
  return {
    ...slice,
    jobs: slice.jobs.map(({ titleByLocale, descriptionByLocale, needsRetranslation, ...job }) => {
      const sourceLang = String(job.sourceLang || 'it').trim().toLowerCase() || 'it';
      const titleLang = String(job.titleSourceLang || sourceLang).trim().toLowerCase() || sourceLang;
      return [job, titleByLocale?.[sourceLang] ?? null, titleByLocale?.[titleLang] ?? null,
        descriptionByLocale?.[sourceLang] ?? null];
    }),
  };
}

export function crawlerSourceBlobMatches(readBlob, actualOid, slice) {
  const expectedOid = slice.blobOid;
  if (slice.state === 'absent') return actualOid === null && expectedOid === null;
  if (!actualOid || !expectedOid) return false;
  if (actualOid === expectedOid) return true;
  try {
    const expected = sourceProjection(JSON.parse(readBlob(expectedOid)));
    const actual = sourceProjection(JSON.parse(readBlob(actualOid)));
    return expected !== null && actual !== null && canonicalJson(expected) === canonicalJson(actual);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}
