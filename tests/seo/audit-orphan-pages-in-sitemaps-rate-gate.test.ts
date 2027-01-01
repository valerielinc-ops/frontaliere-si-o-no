import { expect, it } from 'vitest';
import { __test } from '../../scripts/audit-orphan-pages-in-sitemaps.mjs';

it.each([[8, false], [20, true]])('valuta %s URL orfane dopo il calcolo sul grafo', (orphans, regressed) => {
  const current = { perSitemap: { example: { total: 100, orphans } } };
  const baseline = { perSitemap: { example: { total: 100, orphans: 5, ratePct: 5 } } };
  const tol = { relPct: 20, absPp: 1, minAbsDelta: 5, maxDeltaPp: 3 };
  expect(__test.compareAgainstBaseline(current, baseline, undefined, tol, 0.25).regressed).toBe(regressed);
});
