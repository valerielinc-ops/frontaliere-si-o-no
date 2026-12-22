import { JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER } from '../build-plugins/shared/jobBoardEditorialBridgeMarker.mjs';
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { EDITORIAL_BELOW_FLOOR_BRIDGE_COPY } from '../build-plugins/jobEditorialLanding';
import { buildEditorialBelowFloorBridgeHtml } from '../build-plugins/shared/editorialBelowFloorBridge';
import { resolveCantonSection } from '../build-plugins/shared/cantonSection';

describe('weekend intent below-floor bridge output', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('renders the localized noindex bridge for %s', (locale) => {
    const localePrefix = locale === 'it' ? '' : `/${locale}`;
    const targetPath = `${localePrefix}/${resolveCantonSection(locale, 'TI')}/`;
    const html = buildEditorialBelowFloorBridgeHtml(locale, targetPath);
    const page = new JSDOM(html).window.document;
    const copy = EDITORIAL_BELOW_FLOOR_BRIDGE_COPY[locale];

    expect(page.documentElement.lang).toBe(locale);
    expect(page.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex,follow');
    expect(page.querySelector('link[rel="canonical"]')).toBeNull();
    expect(html).toContain(JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER);
    expect(page.title).toBe(copy.title);
    expect(page.querySelector('main p')?.textContent).toContain(copy.description);
    expect(page.querySelector(`main a[href="${targetPath}"]`)?.textContent).toBe(copy.ctaLabel);
    expect(page.querySelector('link[rel="alternate"][hreflang]')).toBeNull();
  });
});
