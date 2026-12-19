import { decode as decodeHTML } from 'html-entities';
import { readAttr, scanMarkupStartTagGroups } from './html-attr.mjs';

/**
 * Read the posting identity attested by Arca24 detail-page metadata.
 * The URL requested by a crawler is deliberately not used as evidence: a
 * listing URL only identifies what we asked for, not what the response contains.
 *
 * Arca24 currently publishes both `og:url` and a canonical link. Their slugs
 * may differ, so validate the full numeric-ID/title-slug value and compare
 * its numeric source ID while requiring every present attestation to agree
 * and point back to this tenant's detail endpoint.
 */
export function extractArca24DetailId(html = '', expectedHost = '') {
  const hostname = String(expectedHost || '').trim().toLowerCase();
  if (!hostname || typeof html !== 'string' || !html) return '';

  let expectedOrigin = '';
  try {
    const expectedUrl = new URL(`https://${hostname}/`);
    if (
      expectedUrl.protocol !== 'https:' ||
      expectedUrl.hostname !== hostname ||
      expectedUrl.username ||
      expectedUrl.password ||
      expectedUrl.port ||
      expectedUrl.pathname !== '/' ||
      expectedUrl.search ||
      expectedUrl.hash
    ) return '';
    expectedOrigin = expectedUrl.origin;
  } catch {
    return '';
  }

  const { meta = [], link = [] } = scanMarkupStartTagGroups(html, ['meta', 'link']);
  const attestedUrls = [];
  for (const tag of meta) {
    const property = readAttr(tag.raw, 'property').trim().toLowerCase();
    const name = readAttr(tag.raw, 'name').trim().toLowerCase();
    if (property === 'og:url' || name === 'og:url') {
      attestedUrls.push(readAttr(tag.raw, 'content'));
    }
  }
  for (const tag of link) {
    const rel = readAttr(tag.raw, 'rel').trim().toLowerCase().split(/\s+/);
    if (rel.includes('canonical')) attestedUrls.push(readAttr(tag.raw, 'href'));
  }

  if (attestedUrls.length === 0) return '';

  const ids = [];
  for (const rawUrl of attestedUrls) {
    try {
      const decodedUrl = decodeHTML(String(rawUrl || '')).trim();
      const authorityPrefix = /^(?:[a-z][a-z\d+.-]*:)?[\\/]+/i.exec(decodedUrl);
      if (authorityPrefix) {
        const authorityStart = authorityPrefix[0].length;
        let authorityEnd = decodedUrl.length;
        for (const delimiter of ['/', '\\', '?', '#']) {
          const index = decodedUrl.indexOf(delimiter, authorityStart);
          if (index !== -1 && index < authorityEnd) authorityEnd = index;
        }
        if (decodedUrl.slice(authorityStart, authorityEnd).includes('@')) return '';
      }

      const url = new URL(decodedUrl, `${expectedOrigin}/`);
      if (
        url.protocol !== 'https:' ||
        url.origin !== expectedOrigin ||
        url.username ||
        url.password
      ) return '';
      if (!/\/job\/view-job\.php$/i.test(url.pathname)) return '';
      const sourceIds = url.searchParams.getAll('id');
      if (sourceIds.length !== 1) return '';
      const match = sourceIds[0].match(/^(\d+)-([a-z0-9]+(?:-[a-z0-9]+)*)$/);
      if (!match) return '';
      ids.push(match[1]);
    } catch {
      return '';
    }
  }

  return ids.length > 0 && ids.every((id) => id === ids[0]) ? ids[0] : '';
}
