/** Snapshot of the sampled URLs at inspection time. Google returns the most
 * recent crawl, not the first index date. Keep top performers and random
 * sitemap URLs separate so the sample is never presented as a sitewide rate. */
export function jobDiscoverySnapshot(selected, rows, observedAt) {
  const groups = new Map();
  let indexedActive = 0;
  let activeWithKnownVerdict = 0;
  let activeUnknown = 0;
  for (const row of rows) {
    if (row.pageState !== 'ok') continue;
    const key = JSON.stringify([row.sample, row.employer, row.canton, row.locale]);
    if (!groups.has(key)) {
      groups.set(key, {
        sample: row.sample, employer: row.employer, canton: row.canton, locale: row.locale,
        active: 0, indexed: 0, knownVerdicts: 0, unknownVerdicts: 0,
        firstWeekKnownVerdicts: 0, firstWeekIndexed: 0,
      });
    }
    const group = groups.get(key);
    group.active += 1;
    if (row.inspectionError || !['PASS', 'FAIL', 'NEUTRAL'].includes(row.indexVerdict)) {
      group.unknownVerdicts += 1;
      activeUnknown += 1;
      continue;
    }
    const indexed = row.indexVerdict === 'PASS' ? 1 : 0;
    group.knownVerdicts += 1;
    group.indexed += indexed;
    activeWithKnownVerdict += 1;
    indexedActive += indexed;
    const age = Date.parse(observedAt) - Date.parse(row.catalogFirstSeenAt);
    if (age >= 0 && age < 7 * 86400000) {
      group.firstWeekKnownVerdicts += 1;
      group.firstWeekIndexed += indexed;
    }
  }
  return {
    observedAt, selected, attempted: rows.length, inspected: rows.filter(r => !r.inspectionError).length,
    skipped: selected - rows.length, indexedActive, activeWithKnownVerdict, activeUnknown,
    groups: [...groups.values()], rows,
  };
}
