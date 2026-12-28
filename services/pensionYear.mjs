/**
 * Use the newest published dataset whose year is not in the future (UTC).
 * For years before the first available edition, fall back to that edition.
 * @template T
 * @param {ReadonlyArray<{year: number, federal: T}>} editions
 * @param {Date} [now]
 */
export function pensionEditionForDate(editions, now = new Date()) {
  const year = now.getUTCFullYear();
  const ordered = [...editions].sort((a, b) => b.year - a.year);
  return ordered.find((edition) => edition.year <= year) ?? ordered[ordered.length - 1];
}

/**
 * Materialize only explicit pension placeholders, leaving historical examples
 * and unrelated years/amounts in the same source untouched.
 * @param {string} copy
 * @param {{year: number, federal: typeof import('../data/pension-parameters/2026.json').federal}} edition
 */
export function formatPensionCopy(copy, { year, federal }) {
  if (!copy.includes('{pension.')) return copy;
  const amounts = {
    year,
    avsMin: federal.avs.minMonthlyCHF,
    avsMax: federal.avs.maxMonthlyCHF,
    avsCouple: federal.avs.maxMonthlyCHF * 1.5,
    avsMax30Years: Math.round((federal.avs.maxMonthlyCHF * 30) / federal.avs.fullContributionYears),
    lppEntry: federal.lpp.entryThresholdCHF,
    lppDeduction: federal.lpp.coordinationDeductionCHF,
    lppMax: federal.lpp.maxInsuredSalaryCHF,
    pillar3a: federal.pillar3a.maxWithLppCHF,
    pillar3aWithoutLpp: federal.pillar3a.maxWithoutLppCHF,
  };
  const separators = { plain: '', dot: '.', comma: ',', space: ' ', curly: '’', apostrophe: "'" };
  return copy.replace(/\{pension\.(\w+)\.(plain|dot|comma|space|curly|apostrophe)\}/g, (token, amount, separator) =>
    Object.hasOwn(amounts, amount)
      ? String(amounts[amount]).replace(/\B(?=(\d{3})+(?!\d))/g, separators[separator])
      : token);
}

/** @template T @param {T} content @param {(copy: string) => string} format @returns {T} */
export function renderPensionContent(content, format) {
  const visit = (value) => {
    if (typeof value === 'string') return format(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [format(key), visit(item)]));
    }
    return value;
  };
  return /** @type {T} */ (visit(content));
}
