import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ADSENSE_SNIPPET,
  ANALYTICS_SNIPPET,
  GTAG_SNIPPET,
  META_PIXEL_BASE_CODE,
  THIRD_PARTY_DOCUMENT_GUARD_SNIPPET,
  POSTHOG_SNIPPET,
} from '../build-plugins/constants';
import { readBuildPluginSource } from './helpers/buildPluginSource';

const source = readBuildPluginSource(resolve(__dirname, '..', 'build-plugins/staticPagesPlugin.ts'));
const spaBranchStart = source.indexOf('if (hasSpaBundle) {');
const spaBranchEnd = source.indexOf('// Fallback: redirect to SPA', spaBranchStart);
const spaBranch = source.slice(spaBranchStart, spaBranchEnd);

describe('static-page analytics ownership', () => {
  it('keeps the standalone analytics contract for bundle-less pages', () => {
    expect(ANALYTICS_SNIPPET).toContain(GTAG_SNIPPET);
    expect(ANALYTICS_SNIPPET).toContain(META_PIXEL_BASE_CODE);
    expect(ANALYTICS_SNIPPET).toContain(POSTHOG_SNIPPET);
    expect(ANALYTICS_SNIPPET).toContain(ADSENSE_SNIPPET);
    expect(ANALYTICS_SNIPPET).toContain(THIRD_PARTY_DOCUMENT_GUARD_SNIPPET);
  });

  it('does not bootstrap standalone PostHog on pages that hydrate the SPA', () => {
    expect(spaBranchStart).toBeGreaterThanOrEqual(0);
    expect(spaBranchEnd).toBeGreaterThan(spaBranchStart);
    expect(spaBranch).toContain('${SPA_ANALYTICS_SNIPPET}');
    expect(spaBranch).not.toContain('${ANALYTICS_SNIPPET}');
    expect(source).toContain('const SPA_ANALYTICS_SNIPPET');
    expect(source).toContain('${GTAG_SNIPPET}');
    expect(source).toContain('${META_PIXEL_BASE_CODE}');
    expect(source).toContain('${ADSENSE_SNIPPET}');
    expect(source).toContain('${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}');
    expect(spaBranch).not.toContain('${POSTHOG_SNIPPET}');
  });
});
