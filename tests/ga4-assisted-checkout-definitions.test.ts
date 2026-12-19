import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { AD_PAGE_DIAG_GA4_CUSTOM_METRICS } from '../scripts/lib/ga4-ad-page-diag-definitions.mjs';
import { ASSISTED_CHECKOUT_GA4_CUSTOM_METRICS } from '../scripts/lib/ga4-assisted-checkout-definitions.mjs';
import { OFFER_ADS_SNAPSHOT_GA4_CUSTOM_METRICS } from '../scripts/lib/ga4-offer-ads-snapshot-definitions.mjs';

describe('assisted checkout GA4 metrics', () => {
  it('registers exactly the duration keys emitted by handleSumUpReady', () => {
    const source = readFileSync(new URL('../components/community/JobBoard.tsx', import.meta.url), 'utf8');
    const handler = source.match(/const handleSumUpReady\s*=([\s\S]*?)\n\s*const handleSumUpWidgetError\b/)?.[1];
    expect(handler).toBeDefined();

    const payload = handler?.match(/trackAssistedApplicationEvent\(\s*['"]assisted_application_checkout_ready['"]\s*,\s*(\{[\s\S]*?\})\s*\);/)?.[1];
    expect(payload).toBeDefined();

    const durationKeys: string[] = [];
    function collectDurationKeys(node: ts.Node) {
      if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        const { name } = node;
        if ((ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text.endsWith('_ms')) {
          durationKeys.push(name.text);
        }
      }
      ts.forEachChild(node, collectDurationKeys);
    }

    collectDurationKeys(ts.createSourceFile('payload.ts', `const payload = ${payload};`, ts.ScriptTarget.Latest));
    expect(ASSISTED_CHECKOUT_GA4_CUSTOM_METRICS.map(({ parameterName }) => parameterName).sort())
      .toEqual(durationKeys.sort());
  });

  it('uses milliseconds and valid descriptions without conflicting with existing metrics', () => {
    const existingNames = new Set([
      ...AD_PAGE_DIAG_GA4_CUSTOM_METRICS,
      ...OFFER_ADS_SNAPSHOT_GA4_CUSTOM_METRICS,
    ].map(({ parameterName }) => parameterName));

    for (const metric of ASSISTED_CHECKOUT_GA4_CUSTOM_METRICS) {
      expect(metric.measurementUnit).toBe('MILLISECONDS');
      expect(metric.description.length).toBeLessThanOrEqual(150);
      expect(existingNames.has(metric.parameterName)).toBe(false);
    }
  });
});
