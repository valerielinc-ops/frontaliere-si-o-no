const MIN_IMPRESSIONS = 100;

function ctrBounds({ clicks, impressions }) {
  const z = 1.96;
  const p = clicks / impressions;
  const center = p + z ** 2 / (2 * impressions);
  const margin = z * Math.sqrt((p * (1 - p) + z ** 2 / (4 * impressions)) / impressions);
  const denominator = 1 + z ** 2 / impressions;
  return [(center - margin) / denominator, (center + margin) / denominator];
}

function assess(page, evidence, verifiedSources, missingInternalLinks) {
  const { current, previous, matchingIntentImpressions } = evidence;
  if (!current || current.impressions < MIN_IMPRESSIONS) return 'insufficient-impressions';
  if (matchingIntentImpressions <= current.impressions / 2) return 'italian-intent-unconfirmed';
  if (!previous || previous.impressions < MIN_IMPRESSIONS) return 'insufficient-comparison';
  if (page.action === 'internal-link') {
    if (current.position >= previous.position) return 'ranking-improvement-unconfirmed';
    if (!missingInternalLinks.has(page.id)) return 'link-gap-unconfirmed';
    return null;
  }

  // Average position can explain a change in CTR. Require a comparable position
  // and separated Wilson intervals before treating the change as a snippet lead.
  if (Math.abs(current.position - previous.position) > 0.5) return 'position-shift';
  const [, currentUpper] = ctrBounds(current);
  const [previousLower] = ctrBounds(previous);
  if (currentUpper >= previousLower) return 'ctr-decline-unconfirmed';
  if (page.requiresSources && !verifiedSources.has(page.id)) return 'sources-unverified';
  return null;
}

export function selectWeeklySeoPage({
  queue,
  snapshot,
  verifiedSources = new Set(),
  missingInternalLinks = new Set(),
}) {
  const evaluations = queue.map(page => {
    const evidence = snapshot.pages.find(row => row.id === page.id);
    const reason = evidence ? assess(page, evidence, verifiedSources, missingInternalLinks) : 'missing-page-evidence';
    return { id: page.id, action: page.action, eligible: reason === null, reason };
  });
  return { candidate: evaluations.find(row => row.eligible) ?? null, evaluations };
}
