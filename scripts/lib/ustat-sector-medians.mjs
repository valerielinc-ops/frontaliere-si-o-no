/**
 * The estimator's sector table, derived from the official wage figures in
 * data/ustat-rss-ticino.json. One rule for every sector, so that no number in
 * salary-estimation.mjs is typed by hand.
 *
 *  - level: junior = «senza funzione di quadro», mid = «quadri inferiori» and
 *    «responsabile esecuzione lavori», senior = «quadri superiori e medi»;
 *  - several divisions: average weighted by their employees;
 *  - a position figure published with limited reliability «( )» counts only if
 *    it is within a quarter of what the whole private sector's ratio gives for
 *    that division (its median × position / total); beyond that the ratio is
 *    used instead;
 *  - a sector whose divisions are all published with limited reliability takes
 *    the private sector's quartile and cross-border ratios;
 *  - an ad whose category names no sector takes the whole private sector;
 *  - a level never pays less than the one under it;
 *  - a level published nowhere: mid is the sector's own median, junior and
 *    senior keep the distance from it that they have in the whole private sector;
 *  - monthly standardised wage × 12, rounded to 500. The standardised wage
 *    includes one twelfth of the 13th salary and of irregular bonuses
 *    (FSO, https://dam-api.bfs.admin.ch/hub/api/dam/assets/24186225/master).
 */

const LEVELS = {
  junior: ['nonManagement'],
  mid: ['lowerManagement', 'supervisor'],
  senior: ['upperManagement'],
};

/** How far a limited figure may stand from the private sector's ratio. */
const LIMITED_TOLERANCE = 0.25;

/** The row of the table used for ads whose category names no sector. */
export const UNCLASSIFIED_SECTOR = 'Unclassified';

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** Weighted by employees; a division without a head count (federal figure) weighs 1. */
const weighted = (entries) => {
  if (!entries.length) return null;
  const weight = entries.reduce((sum, e) => sum + (e.weight || 1), 0);
  return entries.reduce((sum, e) => sum + e.value * (e.weight || 1), 0) / weight;
};

const annual = (monthly) => Math.round((monthly * 12) / 500) * 500;
const ratio = (value) => Math.round(value * 100) / 100;

/** A division's figure for one position, or the declared stand-in for a limited one. */
function positionMonthly(division, key, total) {
  const cell = division.byPosition?.[key];
  if (!cell?.medianMonthlyChf) return null;
  if (cell.reliability !== 'limited') return cell.medianMonthlyChf;
  const fromRatio = (division.medianMonthlyChf * total.byPosition[key].medianMonthlyChf) / total.medianMonthlyChf;
  return Math.abs(cell.medianMonthlyChf / fromRatio - 1) > LIMITED_TOLERANCE ? fromRatio : cell.medianMonthlyChf;
}

function levelMonthly(divisions, keys, total) {
  const found = [];
  for (const d of divisions) {
    const values = keys.map((key) => positionMonthly(d, key, total)).filter(Boolean);
    if (values.length) found.push({ value: mean(values), weight: d.employees });
  }
  return weighted(found);
}

const share = (divisions, field) => weighted(divisions
  .filter((d) => d[field] && d.medianMonthlyChf)
  .map((d) => ({ value: d[field] / d.medianMonthlyChf, weight: d.employees })));

/**
 * @param {object} data data/ustat-rss-ticino.json
 * @param {Record<string, { divisions: string[], proxy?: string[] }>} sectors
 */
export function deriveSectorMedians(data, sectors) {
  const published = (codes) => codes
    .map((code) => (data.divisions[code]?.medianMonthlyChf ? data.divisions[code] : data.federal?.divisions[code]))
    .filter((d) => d?.medianMonthlyChf);
  const total = data.total;
  const relative = (keys) => levelMonthly([total], keys, total) / total.medianMonthlyChf;

  const derive = (rows) => {
    const own = weighted(rows.map((d) => ({ value: d.medianMonthlyChf, weight: d.employees })));
    const quartiles = rows.every((d) => d.reliability === 'limited') ? [total] : rows;
    const level = (name) => levelMonthly(rows, LEVELS[name], total) ?? own * (name === 'mid' ? 1 : relative(LEVELS[name]));
    const junior = level('junior');
    const mid = Math.max(junior, level('mid'));
    const senior = Math.max(mid, level('senior'));
    return {
      junior: annual(junior),
      mid: annual(mid),
      senior: annual(senior),
      p25r: ratio(share(quartiles, 'p25MonthlyChf') ?? share([total], 'p25MonthlyChf')),
      p75r: ratio(share(quartiles, 'p75MonthlyChf') ?? share([total], 'p75MonthlyChf')),
      fronR: ratio(share(quartiles, 'frontierMedianMonthlyChf') ?? share([total], 'frontierMedianMonthlyChf')),
      emp: Math.round(rows.reduce((sum, d) => sum + (d.employees || 0), 0)),
    };
  };

  const table = Object.entries(sectors).map(([sector, { divisions, proxy }]) => {
    let rows = published(divisions);
    if (!rows.length && proxy) rows = published(proxy);
    if (!rows.length) throw new Error(`[ustat] no published figure for ${sector} (${divisions.join(', ')})`);
    return [sector, derive(rows)];
  });
  return Object.fromEntries([...table, [UNCLASSIFIED_SECTOR, derive([total])]]);
}

/** The generated literal of salary-estimation.mjs, between its two markers. */
export function renderSectorTable(table, year) {
  return [
    `// BEGIN-USTAT-SECTORS (RSS ${year}, generated by scripts/update-ustat-rss-ticino.mjs)`,
    'const TICINO_SECTOR_MEDIANS = {',
    ...Object.entries(table).map(([sector, row]) => `  ${sector}: { junior: ${row.junior}, mid: ${row.mid}, senior: ${row.senior}, p25r: ${row.p25r}, p75r: ${row.p75r}, fronR: ${row.fronR}, emp: ${row.emp} },`),
    '};',
    '// END-USTAT-SECTORS',
  ].join('\n');
}
