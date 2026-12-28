import { getJobOgPhotoKey } from './jobOgImageCatalog.mjs';

// Keep this version tied to rasterized card pixels. Social metadata changes in
// jobsSeoPagesPlugin must not bump it: doing so invalidates every cached card
// and turns a metadata-only deploy into a multi-hour cold render.
// A version change pushed to main triggers og-jobs-cache-prewarm.yml, which
// fills this version's cache before the next deploy reaches its IT build leg.
export const JOB_OG_IMAGE_VERSION = 'v11-2026-11-09-kicker48';
export const JOB_OG_LANDSCAPE_IMAGE_VERSION = 'v1-landscape';
export const JOB_OG_LANDSCAPE_PATH = '/og/jobs-landscape';
// The archive card has its own raster version so copy or layout changes do not
// invalidate the thousands of per-offer images.
export const ARCHIVED_JOB_OG_IMAGE_VERSION = 'v1-2026-11-03-neutral';

export function versionedJobOgImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint) {
  return buildJobOgImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint, '/og/jobs', JOB_OG_IMAGE_VERSION);
}

export function versionedJobOgLandscapeImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint) {
  return buildJobOgImageUrl(
    baseUrl,
    slug,
    selectedPhotoKey,
    logoFingerprint,
    JOB_OG_LANDSCAPE_PATH,
    JOB_OG_LANDSCAPE_IMAGE_VERSION,
  );
}

export function activeJobOgImageMetadata(baseUrl, slug, selectedPhotoKey, logoFingerprint, landscapeAvailable = false) {
  const landscape = landscapeAvailable === true;
  return {
    url: landscape
      ? versionedJobOgLandscapeImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint)
      : versionedJobOgImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint),
    width: landscape ? 1200 : 1080,
    height: landscape ? 630 : 1350,
    type: 'image/webp',
  };
}

function buildJobOgImageUrl(baseUrl, slug, selectedPhotoKey, logoFingerprint, familyPath, version) {
  if (!slug) return null;
  // The selected photo key changes the CDN URL when role classification changes,
  // without cold-rendering every card through a global image-version bump.
  // The employer-logo fingerprint similarly busts Facebook/CDN caches when
  // the logo manifest path or the underlying logo bytes change.
  const photoKey = selectedPhotoKey || getJobOgPhotoKey(slug);
  const versionedUrl = `${baseUrl}${familyPath}/${slug}.webp?v=${version}`;
  const photoUrl = photoKey ? `${versionedUrl}&photo=${encodeURIComponent(photoKey)}` : versionedUrl;
  return logoFingerprint && logoFingerprint !== 'no-logo'
    ? `${photoUrl}&logo=${encodeURIComponent(logoFingerprint)}`
    : photoUrl;
}

export function archivedJobOgImageUrl(baseUrl) {
  return `${baseUrl}/og/jobs/archive-landing-card.webp?v=${ARCHIVED_JOB_OG_IMAGE_VERSION}&photo=archive-neutral`;
}
