import { BASE_URL, buildCanonicalBridgePage } from '../constants';
import { EDITORIAL_BELOW_FLOOR_BRIDGE_COPY, type JobLandingLocale } from '../jobEditorialLanding';
import { JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER } from './jobBoardEditorialBridgeMarker.mjs';

export function buildEditorialBelowFloorBridgeHtml(locale: JobLandingLocale, targetPath: string): string {
 const bridgeCopy = EDITORIAL_BELOW_FLOOR_BRIDGE_COPY[locale];
 return buildCanonicalBridgePage({
  canonicalUrl: `${BASE_URL}${targetPath}`,
  pathLabel: targetPath,
  title: bridgeCopy.title,
  description: bridgeCopy.description,
  body: `${JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER} ${bridgeCopy.description}`,
  ctaLabel: bridgeCopy.ctaLabel,
  lang: locale,
  noindex: true,
  crossPageSignals: false,
 });
}
