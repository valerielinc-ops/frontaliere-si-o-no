/**
 * Controllo di scala sulle variazioni annue dei premi LAMal.
 *
 * Origine: le pagine dei bambini mostravano aumenti del 38-42 % fra il 2025 e il
 * 2026 (Ticino +41,54 %, Berna +38,83 %), quando l'aumento ufficiale dei
 * minorenni era del 4,9 %. Lo snapshot 2025 conteneva il premio minimo fra i
 * sotto-gruppi del BAG, cioè lo sconto dal terzo figlio (K3-K5), mentre quello
 * del 2026 conteneva la tariffa ordinaria (K1): due misure diverse, confrontate
 * come se fossero la stessa.
 *
 * Una variazione fuori scala significa quindi «i due anni non misurano la
 * stessa cosa», non «i premi sono raddoppiati». Il calcolo usa due segnali,
 * perché la sola mediana non basta: a Zugo, dove i premi 2026 sono scesi davvero,
 * lo stesso errore dava una mediana del 13,8 % ma variazioni per cassa oltre il
 * 120 %.
 *
 * Soglie calibrate sulle tariffe ufficiali 2024→2025, 2025→2026 e 2026→2027 di
 * tutti i 26 cantoni e delle tre classi d'età (KIN, JUG, ERW):
 * - mediana reale più ampia: −11,8 % (adulti, Zugo, 2025→2026);
 * - quota reale di casse oltre ±40 %: al massimo il 4 % (una cassa a Glarona).
 * Con lo snapshot sbagliato ognuno dei 26 cantoni supera almeno una soglia.
 *
 * Modulo puro, senza dipendenze Node: lo usano il producer dei premi, il
 * validatore del workflow e il generatore delle pagine.
 */

/** |mediana| oltre la quale i due anni non sono confrontabili. */
export const MAX_MEDIAN_CHANGE_PCT = 20;
/** Variazione della singola cassa che conta come anomala. */
export const OUTLIER_FUND_CHANGE_PCT = 40;
/** Quota di casse anomale oltre la quale il confronto è scartato. */
export const MAX_OUTLIER_FUND_SHARE = 0.2;

const AGE_CLASSES = ['KIN', 'JUG', 'ERW'];
/** Pseudo-cantoni del BAG per assicurati senza domicilio cantonale: tre casse, nessuna pagina. */
const NON_CANTON_CODES = new Set(['ZE', 'ZR']);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * @param {number[]} deltasPct variazioni percentuali per cassa, stessa classe e cantone
 * @returns {{ outOfScale: boolean, medianPct: number | null, outlierShare: number }}
 */
export function assessYoyScale(deltasPct) {
  const deltas = deltasPct.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (deltas.length === 0) return { outOfScale: false, medianPct: null, outlierShare: 0 };
  const medianPct = median(deltas);
  const outliers = deltas.filter((value) => Math.abs(value) > OUTLIER_FUND_CHANGE_PCT).length;
  const outlierShare = outliers / deltas.length;
  return {
    outOfScale: Math.abs(medianPct) > MAX_MEDIAN_CHANGE_PCT
      // Una cassa sola può cambiare tariffa in modo netto: servono almeno due anomalie.
      || (outliers >= 2 && outlierShare >= MAX_OUTLIER_FUND_SHARE),
    medianPct,
    outlierShare,
  };
}

/** Premio standard medio per cassa di un cantone e di una classe d'età. */
function standardPremiums(snapshot, canton, ageClass) {
  const sums = new Map();
  for (const block of Object.values(snapshot?.premiums ?? {})) {
    if (block?.canton !== canton) continue;
    for (const [insurerId, entry] of Object.entries(block.insurers ?? {})) {
      const price = entry?.byAgeClass?.[ageClass]?.standard;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue;
      const current = sums.get(insurerId) ?? { sum: 0, count: 0 };
      sums.set(insurerId, { sum: current.sum + price, count: current.count + 1 });
    }
  }
  return new Map([...sums].map(([id, { sum, count }]) => [id, sum / count]));
}

/**
 * Elenca i cantoni e le classi d'età in cui due snapshot non sono confrontabili.
 * @returns {string[]} un messaggio per problema; lista vuota = confronto valido
 */
export function healthPremiumYoyProblems(current, prior) {
  if (!current?.year || !prior?.year || current.year !== prior.year + 1) {
    return [`snapshots are not consecutive years: ${prior?.year ?? 'missing'} → ${current?.year ?? 'missing'}`];
  }
  const cantons = [...new Set(Object.values(current.premiums ?? {}).map((block) => block?.canton))]
    .filter((canton) => typeof canton === 'string' && !NON_CANTON_CODES.has(canton))
    .sort();
  const problems = [];
  for (const canton of cantons) {
    for (const ageClass of AGE_CLASSES) {
      const now = standardPremiums(current, canton, ageClass);
      const before = standardPremiums(prior, canton, ageClass);
      const deltas = [...now].flatMap(([id, price]) => {
        const old = before.get(id);
        return old ? [(price / old - 1) * 100] : [];
      });
      const { outOfScale, medianPct, outlierShare } = assessYoyScale(deltas);
      if (!outOfScale) continue;
      problems.push(
        `${canton} ${ageClass} ${prior.year}→${current.year}: median ${medianPct.toFixed(2)}%, `
        + `${Math.round(outlierShare * 100)}% of ${deltas.length} funds beyond ±${OUTLIER_FUND_CHANGE_PCT}%`,
      );
    }
  }
  return problems;
}

/** Blocca un confronto fuori scala prima che lo snapshot venga committato. */
export function assertHealthPremiumYoyScale(current, prior) {
  const problems = healthPremiumYoyProblems(current, prior);
  if (problems.length === 0) return;
  throw new Error(
    'health-premiums year-over-year change is out of scale: the two snapshots do not measure the same tariff '
    + `(check child tiers, deductible, accident cover and premium regions).\n- ${problems.join('\n- ')}`,
  );
}
