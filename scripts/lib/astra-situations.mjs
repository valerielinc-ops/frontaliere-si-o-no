// Shared ASTRA DATEX II parser and reducer. The implementation lives under
// functions/src so the scheduled writer and the legacy collector use one
// revocation/version contract.
export * from '../../functions/src/astraDatex.js';
import {
  applyAstraPublication,
  parseAstraSituations,
  projectAstraRoadNotices,
} from '../../functions/src/astraDatex.js';

const FOLLOWED_ROAD = /(?:^|[^a-z0-9])a\s*(?:2|13)(?!\d)/iu;
const CUSTOMS = /(?<!\p{L})(?:dogana|douane)(?!\p{L})/iu;

/**
 * "true" keeps the comparison on. A UTC time ("2027-01-03T10:00:00Z") keeps it
 * on until then, so a trial ends by itself. Anything else is off.
 */
export function astraShadowActive(value, now) {
  if (value === 'true') return true;
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(value ?? '') && now < Date.parse(value);
}

/**
 * Where the notices in force end up: on the two followed roads, or dropped and
 * why. `customs` counts those that name a customs office, and how many of them
 * carry the coded location that a border projection needs. Counts only.
 */
export function countAstraFollowedPlaces(xml, requestedAt, now) {
  const { state } = applyAstraPublication(null, parseAstraSituations(xml), { mode: 'full', requestedAt });
  const notices = projectAstraRoadNotices(state, { now });
  const selected = new Set(notices.map((notice) => `${notice.situationId}:${notice.recordId}`));
  const roads = { A2: 0, A13: 0 };
  for (const notice of notices) roads[notice.road]++;
  const dropped = { noText: 0, otherRoad: 0, outsideStretchOrLater: 0 };
  const customs = { named: 0, located: 0 };
  for (const { situation } of state.situations) {
    for (const record of situation.records) {
      if (record.cancel || record.revokedComment || record.suspended
        || (record.validFrom !== null && now < record.validFrom)
        || (record.validTo !== null && now >= record.validTo)) continue;
      const text = Object.values(record.titleByLocale).join(' ');
      if (CUSTOMS.test(text)) {
        customs.named++;
        if (record.location) customs.located++;
      }
      if (selected.has(`${situation.id}:${record.id}`)) continue;
      if (!text) dropped.noText++;
      else if (!FOLLOWED_ROAD.test(text)) dropped.otherRoad++;
      else dropped.outsideStretchOrLater++;
    }
  }
  return { roads, dropped, customs };
}
