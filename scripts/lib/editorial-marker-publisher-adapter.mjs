import { LOCALES } from '../ci/locale-publish-provenance.mjs';
import { verifyEditorialMarkerReceipts } from './editorial-marker-receipt-verifier.mjs';

const SECTION = 'articolisvizzera';

function localeSet(languages) {
  if (!Array.isArray(languages) || languages.some((locale) => !LOCALES.includes(locale))) {
    throw new Error('Invalid publish plan locale population');
  }
  const result = new Set(languages);
  if (result.size !== languages.length) throw new Error('Duplicate publish plan locale');
  return result;
}

/**
 * Bind an authenticated origin identity to the trusted source resolver output
 * and verify the corresponding fresh, authenticated marker projection.
 * The caller owns authentication of those inputs, the exclusion decision,
 * and the existing downstream payload admission, including partial fallback.
 * The sourcePlanRunAttempt string is the source_run_attempt output carried
 * alongside this same resolve-publish-plan snapshot. It comes from the
 * workflow's validate-source-build job, outside the resolver JSON.
 */
export function verifyExcludedEditorialMarkers({
  section, emissionSkipped, sourcePlan, sourcePlanRunAttempt, origin, targets, publicKeys, packets, phase, locale, projection, now,
}) {
  if (section !== SECTION || emissionSkipped !== true) {
    throw new Error('Marker verification requires excluded articolisvizzera emission');
  }
  if (sourcePlan?.allowed !== true || sourcePlan.sourceConclusion !== 'success'
    || !Number.isSafeInteger(origin?.sourceRunId) || origin.sourceRunId < 1
    || sourcePlan.sourceRunId !== String(origin.sourceRunId)
    || sourcePlan.sourceSha !== origin.sourceSha || sourcePlan.buildId !== origin.buildId) {
    throw new Error('Source publish plan does not match authenticated origin admission');
  }

  if (!Number.isSafeInteger(origin.sourceAttempt) || origin.sourceAttempt < 1
    || sourcePlanRunAttempt !== String(origin.sourceAttempt)) {
    throw new Error('Source publish plan attempt does not match authenticated origin admission');
  }

  const healthy = localeSet(sourcePlan.healthyLocales);
  const tail = localeSet(sourcePlan.tailLocales);
  const stale = localeSet(sourcePlan.staleLocales);
  for (const language of LOCALES) {
    // Source-ready deferred tails are stale until payload publication. Both
    // kinds of admitted source are eligible for the separate marker proof.
    if (healthy.has(language) === tail.has(language) || stale.has(language) === healthy.has(language)) {
      throw new Error('Source publish plan does not admit an unambiguous four-locale handoff');
    }
    if (typeof targets?.[language]?.path !== 'string'
      || targets[language].path.split('/')[1] !== `frontaliere-${SECTION}-${language}`) {
      throw new Error('Invalid excluded editorial shard target');
    }
  }
  if (sourcePlan.mode !== (stale.size === 0 ? 'full' : 'partial')) {
    throw new Error('Source publish plan mode does not match locale handoff');
  }

  const locales = Object.fromEntries(LOCALES.map((language) => [language, healthy.has(language) || tail.has(language)]));
  return verifyEditorialMarkerReceipts({
    admission: { ...origin, locales }, targets, publicKeys, packets, phase, locale, projection, now,
  });
}
