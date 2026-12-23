/**
 * Our own search statistics never belong in a public page.
 *
 * 2,242 `/ricerca/` pages told the reader "According to Google Search Console
 * the cluster delivered 16 impressions and 0 clicks", and printed the
 * impressions of every similar search in brackets. `buildSeoPageHtml` calls
 * this guard on every static SEO page, so the sentence cannot come back from
 * any plugin that reads the same dataset.
 *
 * Pages that carry an employer's own ad text opt out (`containsEmployerText`).
 *
 * It matches the pair "<number> impressions … <number> clicks" inside one text
 * node, in the four languages. The words alone are fine: a vacancy for an SEO
 * specialist legitimately names Search Console, impressions and clicks.
 */
const NUMBER = String.raw`\d[\d.,'’\s\u00a0\u202f]*`;
const SEARCH_METRICS_RE = new RegExp(
  String.raw`${NUMBER}impress(?:ion|ions|ionen|ioni)\b[^<]{0,80}?${NUMBER}(?:clicks?|clics?|klicks?|clic)\b`,
  'i',
);

export function findSearchMetrics(html: string): string | null {
  // Cheap prefilter: almost no page contains the word at all.
  if (!html.includes('mpress')) return null;
  return SEARCH_METRICS_RE.exec(html)?.[0] ?? null;
}

export function assertNoSearchMetrics(html: string, canonicalUrl: string): void {
  const found = findSearchMetrics(html);
  if (found) {
    throw new Error(`[seo-page-shell] search statistics in a public page (${canonicalUrl}): "${found}"`);
  }
}
