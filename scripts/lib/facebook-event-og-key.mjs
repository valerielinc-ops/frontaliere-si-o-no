import {
  generatedImageAssetIdFromPath,
  isSha256Hex,
} from '../../packages/articles/engine/shared/generatedImageRegistry.mjs';

/**
 * Build an immutable public JPEG key bound to the exact registered WebP bytes.
 * Kept apart from facebook-event-og-image.mjs, which loads sharp: the og:image
 * gate needs the name of the derivative, not the encoder.
 */
export function facebookEventOgJpegKey(imageUrl, webpSha256) {
  if (typeof imageUrl !== 'string' || typeof webpSha256 !== 'string') return null;
  const assetId = generatedImageAssetIdFromPath(imageUrl);
  if (!imageUrl.startsWith('/images/events/library/')
    || !imageUrl.endsWith('.webp')
    || !assetId
    || !isSha256Hex(webpSha256)) return null;
  return `images/events/library/${assetId}-${webpSha256}.jpg`;
}
