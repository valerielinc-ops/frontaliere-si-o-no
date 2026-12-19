import { decode as decodeHTML } from 'html-entities';
import { normalizeSourceExpiryDate } from './source-expiry-date.mjs';

const CITTA_DI_LUGANO_CONCORSI_URL = 'https://www.lugano.ch/la-mia-citta/amministrazione/albo-comunale/concorsi.html';

export function officialCompetitionDocumentUrl(value = '') {
  try {
    const url = new URL(decodeHTML(String(value || '').trim()), CITTA_DI_LUGANO_CONCORSI_URL);
    if (url.protocol !== 'https:' || !['lugano.ch', 'www.lugano.ch'].includes(url.host)) return '';
    // The CMS names current files Allegato1.pdf. The unid identifies the
    // competition document. Older links use a unique filename in the path.
    if (/\/downloadConcorsi$/i.test(url.pathname)
      && /^[a-z0-9]+$/i.test(url.searchParams.get('unid') || '')
      && /\.pdf$/i.test(url.searchParams.get('name') || '')) return url.href;
    if (/\/downloadConcorsi\/[^/]+\.pdf$/i.test(url.pathname)) return url.href;
  } catch {
    // Malformed source URL.
  }
  return '';
}

export function officialCompetitionDetailUrl(value = '') {
  try {
    const url = new URL(decodeHTML(String(value).trim()), CITTA_DI_LUGANO_CONCORSI_URL);
    if (url.origin !== 'https://www.lugano.ch'
      || !/^\/concorsi\/[a-f0-9]{32}\/[a-z0-9-]+\.html$/i.test(url.pathname)
      || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

export function competitionDocumentFromDetail(html, detailUrl) {
  const competition = officialCompetitionDetailUrl(detailUrl);
  if (!competition) return '';
  const id = competition.pathname.split('/')[2].toLowerCase();
  return [...html.matchAll(/<a\b[^>]*\shref\s*=\s*["']([^"']+)["']/gi)]
    .map(([, href]) => officialCompetitionDocumentUrl(href))
    .find((url) => url && new URL(url).searchParams.get('unid')?.toLowerCase() === id) || '';
}

// Older slices already carry the official board deadline separately from the
// synthetic JobPosting window. Require both crawler and document ownership.
export function luganoCompetitionDeadline(job) {
  if (job?.companyKey !== 'citta-di-lugano' || !officialCompetitionDocumentUrl(job.url)) return '';
  const deadline = normalizeSourceExpiryDate(job.deadline);
  return deadline.length === 10 ? deadline : '';
}
