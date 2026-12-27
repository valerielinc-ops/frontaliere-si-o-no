/**
 * Detail-page field extraction, shared by the runtime crawler and the
 * validator.
 *
 * The gate only means something if validation grades the fields the runtime
 * would actually publish. Until this module existed the two disagreed:
 * `spec-crawler.mjs` merged the tenant-specific Umantis extractor on top of
 * the generic cascade, while `validate.mjs` graded with the generic cascade
 * alone. Every Umantis tenant whose layout the generic cascade cannot read was
 * therefore graded `contentful: false` / `sourceBackedLocation: false` and
 * blocked forever — measured on 2026-09-05: recruitingapp-2924 (Gesundheits-
 * zentrum Fricktal) publishes 6 vacancies with source-backed Rheinfelden AG
 * geography and 1.2-1.9 KB descriptions, while its last validation reported
 * 0% on both. One extractor, two callers: the disagreement cannot come back.
 */

import { extractDetailFields, isSufficientVacancyDescription, textOf } from './extract.mjs';
import { decodeEntities } from './entities.mjs';
import {
  dedupeLocationCandidates,
  resolveSourceBackedSwissGeography,
} from './location-evidence.mjs';
import { extractPageExecutiveDetailFields } from './pageexecutive-detail.mjs';
import { applyShieldtecVacancyHeader } from './shieldtec-detail.mjs';
import { extractUmantisDetailFields, umantisDetailFallbackUrl } from './umantis-detail.mjs';
import { readAttr, scanMarkupStartTags } from '../html-attr.mjs';
import { extractBalancedTagBlockWithStatus } from '../hospital-custom-html-helpers.mjs';
import {
  resolveSwissPostalCodeCanton,
  resolveSwissPostalCodePlace,
} from '../swiss-locality-directory.mjs';
import { normalizeSwissCantonCode, swissMunicipalityCantons } from '../target-swiss-locations.mjs';
import { attestYoustyApprenticeship, parseYoustyApprenticeshipHtml } from '../yousty-job-parser.mjs';
import { ISO_ALPHA2_COUNTRY_CODES } from './country-inventory.mjs';

const PHYSIOSWISS_ACCESSIBLE_TITLE_RX = /^Stellenanzeige\s+(.+?)\s+öffnen\.?$/iu;
const EQE_COMPANY_KEY = 'eqe-ch';
const EQE_VACANCY_CONTENT_OPEN_RX = /<div\b[^>]*\bclass\s*=\s*(["'])[^"']*\bcontentblock-contenttext\b[^"']*\1[^>]*>/giu;
const EQE_OLTEN_WORKPLACE_RX = /\bzur\s+Verstärkung\s+unserer\s+Fertigung\s+in\s+Olten\b/iu;
const EQE_NORTHWEST_REGION_RX = /\bin\s+der\s+Region\s+Nordwestschweiz\b/iu;
const CSEM_VACANCY_PATH_RX = /^\/en\/jobs\/(\d+)\/?$/u;
// In CSEM's vacancy header this SVG pin distinguishes the workplace from
// the neighboring workload and contract type fields.
const CSEM_LOCATION_PIN_PREFIX = 'M8.5 0C3.806 0 0 3.882';

function csemVacancyId(value = '') {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['csem.ch', 'www.csem.ch'].includes(url.host)
      || url.username || url.password) return '';
    return CSEM_VACANCY_PATH_RX.exec(url.pathname)?.[1] || '';
  } catch {
    return '';
  }
}

function csemBlocks(html, className) {
  return scanMarkupStartTags(html, 'div')
    .filter(({ raw }) => readAttr(raw, 'class').split(/\s+/u).includes(className))
    .map(({ end }) => extractBalancedTagBlockWithStatus(html.slice(end), 'div'))
    .filter(({ complete }) => complete)
    .map(({ html: content }) => content);
}

function extractCsemVacancyLocation(html, url, recordUrl) {
  const requestedId = csemVacancyId(recordUrl || url);
  if (!requestedId || csemVacancyId(url) !== requestedId) return '';
  const mainTags = scanMarkupStartTags(html, 'main');
  if (mainTags.length !== 1) return '';
  const mainSource = html.slice(mainTags[0].end);
  const main = extractBalancedTagBlockWithStatus(mainSource, 'main', mainSource.length);
  if (!main.complete) return '';
  const headers = csemBlocks(main.html, 'head-container').filter((header) =>
    scanMarkupStartTags(header, 'h1').length === 1
      && scanMarkupStartTags(header, 'a').some(({ raw }) =>
        readAttr(raw, 'href') === `https://apps.csem.ch/jobs/register.aspx?jobId=${requestedId}`));
  if (headers.length !== 1) return '';
  const workplaces = csemBlocks(headers[0], 'info-group')
    .flatMap((group) => csemBlocks(group, 'info-item'))
    .filter((item) => scanMarkupStartTags(item, 'path').some(({ raw }) =>
      readAttr(raw, 'd').startsWith(CSEM_LOCATION_PIN_PREFIX)));
  if (workplaces.length !== 1) return '';
  const location = decodeEntities(textOf(workplaces[0])).trim();
  return swissMunicipalityCantons(location).length === 1 ? location : '';
}

/**
 * Remove Physioswiss's accessible action wrapper from a listing title before
 * comparing it with the detail-page H1. The wrapper is UI chrome, not vacancy
 * identity, and the same normalization must run in production and validation.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizePhysioswissListingTitle(value = '') {
  const title = String(value || '').replace(/\s+/g, ' ').trim();
  const match = PHYSIOSWISS_ACCESSIBLE_TITLE_RX.exec(title);
  return String(match?.[1] || title).replace(/\s+/g, ' ').trim();
}

function normalizeDetailRecordTitle(spec, value = '') {
  return spec?.companyKey === 'physioswiss'
    ? normalizePhysioswissListingTitle(value)
    : value;
}

function normalizedLabel(value) {
  return textOf(String(value || '').replace(/&nbsp;/gi, ' '))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedSourceCountryLabel(value) {
  return String(value || '').replace(/&nbsp;/giu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase();
}

function configuredCountryCode(value, aliases) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (/^[A-Za-z]{2}$/u.test(raw)) {
    const code = raw.toUpperCase();
    return ISO_ALPHA2_COUNTRY_CODES.has(code) ? code : '';
  }
  if (!raw || !aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return '';
  const wanted = normalizedLabel(raw);
  const codes = [...new Set(Object.entries(aliases)
    .filter(([alias]) => normalizedLabel(alias) === wanted)
    .map(([, code]) => String(code || '').trim().toUpperCase()))];
  return codes.length === 1 && ISO_ALPHA2_COUNTRY_CODES.has(codes[0]) ? codes[0] : '';
}

function configuredSourceCountryCode(value, countryMap) {
  const wanted = normalizedSourceCountryLabel(value);
  if (!wanted || !countryMap || typeof countryMap !== 'object' || Array.isArray(countryMap)) return '';
  const codes = [...new Set(Object.entries(countryMap)
    .filter(([label]) => normalizedSourceCountryLabel(label) === wanted)
    .map(([, code]) => String(code || '').trim().toUpperCase()))];
  return codes.length === 1 && ISO_ALPHA2_COUNTRY_CODES.has(codes[0]) ? codes[0] : '';
}

function normalizedEqeVacancyTitle(value = '') {
  return normalizedLabel(value).replace(/\s+mehr\s+erfahren\s*$/u, '').trim();
}

/**
 * Read only EQE's vacancy-owned content block. Its detail pages print the
 * company seat (Olten) again in the footer, while the actual workplace is
 * declared in the role prose. Keeping this source contract here means runtime
 * and validation see the same evidence and the footer can never become the
 * vacancy location.
 *
 * The broad "Region Nordwestschweiz" declaration is authoritative but cannot
 * be mapped to one Swiss canton. Represent it as an explicit unresolved result
 * so neither a stale listing location nor the employer seat can replace it.
 * The municipality Olten is accepted only in EQE's reviewed manufacturing
 * sentence inside the title-matched vacancy block.
 *
 * @param {string} html
 * @param {string} recordTitle
 * @returns {{ matched: boolean, unresolved: boolean, locationCandidates: Array<Record<string, string>> }}
 */
function extractEqeVacancyLocation(html = '', recordTitle = '') {
  const source = String(html || '');
  const expectedTitle = normalizedEqeVacancyTitle(recordTitle);
  // The listing title is the vacancy identity. An empty title cannot select a
  // page block: treating it as a wildcard lets the first generic content block
  // lend its location to an unrelated record.
  if (!expectedTitle) return { matched: false, unresolved: false, locationCandidates: [] };

  EQE_VACANCY_CONTENT_OPEN_RX.lastIndex = 0;
  let block;
  while ((block = EQE_VACANCY_CONTENT_OPEN_RX.exec(source))) {
    const rest = source.slice(block.index + block[0].length);
    const balanced = extractBalancedTagBlockWithStatus(rest, 'div', rest.length);
    if (!balanced.complete) continue;
    const content = balanced.html;
    // Resume after this block's own closing tag. This avoids re-reading nested
    // content blocks and keeps the next candidate at the same page depth.
    EQE_VACANCY_CONTENT_OPEN_RX.lastIndex = block.index
      + block[0].length
      + content.length
      + '</div>'.length;
    const heading = /<h2\b[^>]*>([\s\S]{1,500}?)<\/h2>/iu.exec(content);
    if (!heading) continue;
    const observedTitle = normalizedEqeVacancyTitle(heading[1]);
    if (!observedTitle || observedTitle !== expectedTitle) continue;
    const vacancyText = textOf(content.replace(/&nbsp;/giu, ' '));
    if (EQE_OLTEN_WORKPLACE_RX.test(vacancyText)) {
      return {
        matched: true,
        unresolved: false,
        locationCandidates: [{
          location: 'Olten',
          addressLocality: 'Olten',
          addressCountry: 'CH',
        }],
      };
    }
    if (EQE_NORTHWEST_REGION_RX.test(vacancyText)) {
      return {
        matched: true,
        unresolved: true,
        locationCandidates: [],
      };
    }
    return { matched: true, unresolved: true, locationCandidates: [] };
  }
  return { matched: false, unresolved: false, locationCandidates: [] };
}

/**
 * Read a configured workplace label from a detail page.
 *
 * Some employer pages include both the vacancy's workplace and the company's
 * head office in their structured data and footer. A spec may name the exact
 * heading or metadata key for the per-vacancy workplace, so that label can be
 * preferred over unrelated company addresses.
 *
 * @param {string} html
 * @param {string} label
 * @param {string} metadataClass Exact wrapper class token that opts into labelled metadata extraction
 * @returns {string}
 */
export function extractLabelledDetailValue(html = '', label = '', metadataClass = '') {
  const result = extractLabelledDetailValueOutcome(html, label, metadataClass);
  return result.status === 'resolved' ? result.value : '';
}

/**
 * Preserve the distinction between absent labelled evidence and conflicting
 * values across exact headings and the optional configured metadata block.
 * Returning the first match would hide conflicts and let a later fallback
 * treat ambiguous workplace evidence as missing.
 *
 * @param {string} html
 * @param {string} label
 * @param {string} metadataClass
 * @returns {{ status: 'missing' | 'resolved' | 'ambiguous', value: string, values: string[], matchCount: number }}
 */
function extractLabelledDetailValueOutcome(html = '', label = '', metadataClass = '') {
  const wanted = normalizedLabel(label);
  if (!wanted) return { status: 'missing', value: '', values: [], matchCount: 0 };
  const source = String(html || '');
  const headings = /<h([1-6])\b[^>]*>([\s\S]{0,500}?)<\/h\1>/gi;
  const distinctValues = new Map();
  let matchCount = 0;
  const addValue = (value) => {
    const normalized = normalizedLabel(value);
    if (normalized && !distinctValues.has(normalized)) distinctValues.set(normalized, value);
  };
  let heading;
  while ((heading = headings.exec(source))) {
    if (normalizedLabel(heading[2]) !== wanted) continue;
    matchCount++;
    const afterHeading = source.slice(headings.lastIndex);
    const nextHeading = /<h[1-6]\b/i.exec(afterHeading);
    const section = afterHeading.slice(0, nextHeading ? nextHeading.index : 1500);
    const paragraph = /<p\b[^>]*>([\s\S]{1,500}?)<\/p>/i.exec(section);
    const value = paragraph ? textOf(paragraph[1].replace(/&nbsp;/gi, ' ')) : '';
    if (value) addValue(value);
  }

  const metadataClassToken = String(metadataClass || '').trim();
  if (metadataClassToken && !/\s/u.test(metadataClassToken)) {
    // Some source pages render labelled metadata as adjacent child divs rather
    // than headings and paragraphs. Restrict this source to an explicit
    // configured wrapper class and an exact configured label so generic page
    // chrome called "Location" cannot become vacancy evidence.
    for (const opening of scanMarkupStartTags(source, 'div')) {
      if (!readAttr(opening.raw, 'class').split(/\s+/u).includes(metadataClassToken)) continue;
      const container = extractBalancedTagBlockWithStatus(
        source.slice(opening.end),
        'div',
        Math.max(1, source.length - opening.end),
      );
      if (!container.complete) continue;
      const children = directDivChildren(container.html);
      for (let index = 0; index + 1 < children.length; index += 1) {
        if (normalizedLabel(children[index]) !== wanted) continue;
        matchCount++;
        const value = textOf(children[index + 1].replace(/&nbsp;/gi, ' '))
          .replace(/\s+/g, ' ')
          .trim();
        if (value) addValue(value);
      }
    }
  }

  const values = [...distinctValues.values()];
  if (values.length > 1) return { status: 'ambiguous', value: '', values, matchCount };
  if (values.length === 1) return { status: 'resolved', value: values[0], values, matchCount };
  return { status: 'missing', value: '', values: [], matchCount };
}

function directDivChildren(html = '') {
  const source = String(html || '');
  const children = [];
  let cursor = 0;
  while (cursor < source.length) {
    const opening = /^\s*<div\b[^>]*>/iu.exec(source.slice(cursor));
    if (!opening) return source.slice(cursor).trim() ? [] : children;
    const contentStart = cursor + opening[0].length;
    const child = extractBalancedTagBlockWithStatus(
      source.slice(contentStart),
      'div',
      Math.max(1, source.length - contentStart),
    );
    if (!child.complete) return [];
    const closingStart = contentStart + child.html.length;
    const closing = /^<\/div\s*>/iu.exec(source.slice(closingStart));
    if (!closing) return [];
    children.push(child.html);
    cursor = closingStart + closing[0].length;
  }
  return children;
}

function reviewedLocationCantonOverride(spec, value) {
  const overrides = spec?.detailLocationCantonOverrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return '';
  const key = normalizedLabel(value);
  const entry = Object.entries(overrides).find(([label]) => normalizedLabel(label) === key)?.[1];
  return normalizeSwissCantonCode(entry || '');
}

function labelledLocationEvidence(value, spec) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  // A choice of broad work areas does not identify one workplace. Refuse it
  // explicitly so the page-wide company address cannot fall back in.
  if (/\b(?:oder|or)\b|\s\/\s/i.test(raw)) return null;
  const workplace = raw.replace(/\s+Einsatzgebiet\b[\s\S]*$/i, '').trim();
  const suffix = /^(.*?)\s*\(([A-Za-z]{2,3})\)(?:\s+.*)?$/.exec(workplace);
  const addressRegion = normalizeSwissCantonCode(suffix?.[2] || '');
  const addressLocality = String(suffix?.[1] || '').trim();
  if (!addressRegion || !addressLocality) {
    const reviewedCanton = reviewedLocationCantonOverride(spec, raw);
    if (reviewedCanton) {
      return {
        location: raw,
        addressLocality: raw,
        addressRegion: reviewedCanton,
        addressCountry: 'CH',
      };
    }
    return { location: raw };
  }
  return {
    location: addressLocality,
    addressLocality,
    addressRegion,
    addressCountry: 'CH',
  };
}

function sourcePdfApplyUrl(html, spec) {
  const allowedHost = String(spec?.detailApplyUrlHost || '').trim().toLowerCase();
  const pathPrefix = String(spec?.detailApplyUrlPathPrefix || '').trim();
  if (spec?.detailFormat !== 'pdf' || !allowedHost || !pathPrefix.startsWith('/')) return '';
  const anchor = /<a\b[^>]*\bdata-prospector-pdf-apply-url\s*=\s*(["'])true\1[^>]*>/i.exec(String(html || ''))?.[0];
  const href = anchor ? readAttr(anchor, 'href') : '';
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:'
      || url.hostname.toLowerCase() !== allowedHost
      || !url.pathname.startsWith(pathPrefix)
      || url.username
      || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

/**
 * LIP Suisse's WordPress JobPosting schema currently shifts the workplace
 * value into `postalCode`: some pages publish a numeric CAP, others publish a
 * locality name, while the ordinary address slots are empty or contain the
 * agency street address. The field is still source-owned, so recover it only
 * for specs that explicitly declare this source contract and only through the
 * official Swiss locality directory.
 *
 * @param {any} detail
 * @param {{ detailPostalCodeLocation?: boolean }} spec
 * @returns {any}
 */
function normalizeSourcePostalLocation(detail, spec) {
  if (spec?.detailPostalCodeLocation !== true) return detail;
  const candidates = Array.isArray(detail?.locationCandidates) ? detail.locationCandidates : [];
  const candidate = candidates.find((entry) => String(entry?.postalCode || '').trim());
  if (!candidate) return detail;
  const rawPostalCode = String(candidate.postalCode || '').replace(/\s+/g, ' ').trim();
  if (!rawPostalCode) return detail;

  let normalized;
  if (/^\d{4}$/.test(rawPostalCode)) {
    const place = resolveSwissPostalCodePlace(rawPostalCode);
    const canton = place?.canton || resolveSwissPostalCodeCanton(rawPostalCode);
    if (!canton) return detail;
    normalized = {
      ...candidate,
      // Keep a source-provided street/address string when the CAP is shared
      // by several official localities; do not choose one municipality.
      location: place?.locality || candidate.location || rawPostalCode,
      addressLocality: place?.locality || '',
      addressRegion: canton,
      addressCountry: 'CH',
      postalCode: rawPostalCode,
    };
  } else {
    const geography = resolveSourceBackedSwissGeography({
      location: rawPostalCode,
      addressLocality: rawPostalCode,
    });
    if (!geography) return detail;
    normalized = {
      ...candidate,
      location: geography.location,
      addressLocality: rawPostalCode,
      addressRegion: geography.canton,
      addressCountry: 'CH',
      postalCode: '',
    };
  }

  return {
    ...detail,
    location: normalized.location,
    addressLocality: normalized.addressLocality || '',
    addressRegion: normalized.addressRegion || '',
    addressCountry: normalized.addressCountry || '',
    country: normalized.addressCountry || '',
    locationCandidates: [normalized],
    authoritativeLocationConflict: false,
  };
}

/**
 * @param {{ platform?: string, companyKey?: string, detailPostalCodeLocation?: boolean, detailLocationLabel?: string, detailLocationMetadataClass?: string, detailCountryLabel?: string, detailCountryMap?: Record<string, string>, detailCountryAliases?: Record<string, string> }} spec
 * @param {string} html
 * @param {string} url
 * @param {{ detailExtractor?: (html: string, url: string, opts?: { recordUrl?: string, recordTitle?: string }) => any, recordUrl?: string, recordTitle?: string }} [opts]
 * @returns {any}
 */
export function extractRuntimeDetailFields(spec, html, url, opts = {}) {
  const tenantExtractor = typeof opts.detailExtractor === 'function' ? opts.detailExtractor : null;
  const base = tenantExtractor
    || (spec?.platform === 'pageexecutive.com'
      ? extractPageExecutiveDetailFields
      : extractDetailFields);
  const recordTitle = normalizeDetailRecordTitle(spec, opts.recordTitle);
  let detail = base(html, url, {
    recordUrl: opts.recordUrl,
    recordTitle,
    allowPostalCodeOnly: spec?.detailPostalCodeLocation === true,
  });
  detail = normalizeSourcePostalLocation(detail, spec);
  const preLabelCountryEvidence = [detail.addressCountry, detail.country]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (spec?.companyKey === 'shieldtec') return applyShieldtecVacancyHeader(detail, html);
  if (spec?.companyKey === 'csem') {
    const location = extractCsemVacancyLocation(html, url, opts.recordUrl);
    // The vacancy header supplies the complete location verdict. A missing
    // or ambiguous place must also suppress generic and listing evidence.
    return {
      ...detail,
      location,
      locationCandidates: location ? [{ location, addressLocality: location }] : [],
      addressLocality: location,
      addressRegion: '',
      addressCountry: '',
      country: '',
      postalCode: '',
      streetAddress: '',
      authoritativeLocationConflict: !location,
    };
  }
  if (spec?.companyKey === EQE_COMPANY_KEY) {
    const eqeLocation = extractEqeVacancyLocation(html, recordTitle);
    const [candidate] = eqeLocation.locationCandidates;
    // EQE's source-specific result is authoritative for every detail page,
    // including a title mismatch or an unrecognised/empty vacancy block. A
    // rejected result must stay fail-closed so neither generic page-wide
    // candidates nor the listing/employer-seat fallbacks can repopulate it.
    detail.locationCandidates = eqeLocation.locationCandidates;
    detail.location = candidate?.location || '';
    detail.addressLocality = candidate?.addressLocality || '';
    detail.addressRegion = candidate?.addressRegion || '';
    detail.addressCountry = candidate?.addressCountry || '';
    detail.country = candidate?.addressCountry || '';
    detail.postalCode = '';
    detail.streetAddress = '';
    detail.authoritativeLocationConflict = !eqeLocation.matched
      || eqeLocation.unresolved
      || eqeLocation.locationCandidates.length === 0;
  }
  if (spec?.platform === 'yousty.ch') {
    if (spec.youstyCompanyProfile) {
      const identity = attestYoustyApprenticeship(html, url, opts.recordUrl, spec);
      if (!identity) throw new Error('Yousty: apprenticeship detail identity or year is unverified');
      detail.youstyApprenticeshipId = identity;
    }
    const yousty = parseYoustyApprenticeshipHtml(html, url);
    if (isSufficientVacancyDescription(yousty.description)) {
      detail.description = yousty.description;
    }
    // The Yousty parser is source-scoped to the vacancy's native workplace
    // block. Its empty result is authoritative too: page-wide chrome must not
    // become source-backed geography just because the native block is absent.
    detail.locationCandidates = yousty.locationCandidates;
    const [candidate] = yousty.locationCandidates;
    detail.location = candidate?.location || '';
    detail.addressLocality = candidate?.addressLocality || '';
    detail.addressRegion = candidate?.addressRegion || '';
    detail.addressCountry = candidate?.addressCountry || '';
    detail.country = candidate?.addressCountry || '';
    detail.postalCode = candidate?.postalCode || '';
    detail.streetAddress = candidate?.streetAddress || '';
    if (yousty.applyUrl) detail.applyUrl = yousty.applyUrl;
  }
  const pdfApplyUrl = sourcePdfApplyUrl(html, spec);
  if (pdfApplyUrl) detail.applyUrl = pdfApplyUrl;
  // Yousty's parser owns the source-scoped workplace result, including an
  // empty result, so generic label extraction cannot repopulate or overwrite it.
  const labelledLocationResult = (spec?.platform === 'yousty.ch'
    || spec?.companyKey === EQE_COMPANY_KEY)
    ? { status: 'missing', value: '', values: [] }
    : extractLabelledDetailValueOutcome(
      html,
      spec?.detailLocationLabel,
      spec?.detailLocationMetadataClass,
    );
  const sourceCountryConfigured = typeof spec?.detailCountryLabel === 'string'
    && spec.detailCountryLabel.trim() !== '';
  let sourceCountryCode = '';
  if (sourceCountryConfigured) {
    const sourceCountryMetadataClass = typeof spec.detailLocationMetadataClass === 'string'
      && spec.detailLocationMetadataClass.trim() !== ''
      ? spec.detailLocationMetadataClass
      : '';
    const countryResult = sourceCountryMetadataClass
      ? extractLabelledDetailValueOutcome(
        html,
        spec.detailCountryLabel,
        sourceCountryMetadataClass,
      )
      : { status: 'missing', value: '', values: [], matchCount: 0 };
    const countryLabel = countryResult.value.replace(/\s+/g, ' ').trim();
    const countryMap = spec.detailCountryMap;
    const mappedCountryCode = countryResult.status === 'resolved'
      && countryResult.matchCount === 1
      ? configuredSourceCountryCode(countryLabel, countryMap)
      : '';
    const exactLocation = labelledLocationResult.status === 'resolved'
      && labelledLocationResult.matchCount === 1;
    if (!ISO_ALPHA2_COUNTRY_CODES.has(mappedCountryCode) || !exactLocation) {
      detail.authoritativeLocationConflict = true;
      detail.sourceCountryEvidence = { status: 'unknown' };
      return detail;
    }
    sourceCountryCode = mappedCountryCode;
  }
  if (labelledLocationResult.status === 'ambiguous') {
    // Conflicting values in a configured workplace block declare a location
    // without identifying one. Keep that conflict authoritative so the shared
    // resolver cannot fall back to generic page, listing, or employer data.
    detail.workplaceLabels = labelledLocationResult.values;
    detail.authoritativeLocationConflict = true;
    return detail;
  }
  const labelledLocation = labelledLocationResult.status === 'resolved'
    ? labelledLocationResult.value
    : '';
  if (labelledLocation) {
    // The named source heading describes the vacancy's workplace. Replace the
    // page-wide address candidates so a company address in JSON-LD/footer
    // cannot outrank it during the shared Swiss geography resolution.
    detail.workplaceLabels = [labelledLocation];
    const evidence = labelledLocationEvidence(labelledLocation, spec);
    if (!evidence) {
      detail.authoritativeLocationConflict = true;
      return detail;
    }
    const labelledCountry = String(evidence.addressCountry || evidence.country || '').trim();
    if (sourceCountryConfigured && sourceCountryCode && labelledCountry
      && (!/^[A-Z]{2}$/.test(labelledCountry) || labelledCountry !== sourceCountryCode)) {
      detail.authoritativeLocationConflict = true;
      detail.sourceCountryEvidence = { status: 'conflict' };
      return detail;
    }
    detail.location = evidence.location;
    detail.locationCandidates = [sourceCountryConfigured && sourceCountryCode
      ? { ...evidence, addressCountry: sourceCountryCode, country: sourceCountryCode }
      : evidence];
    detail.addressLocality = evidence.addressLocality || '';
    detail.addressRegion = evidence.addressRegion || '';
    detail.addressCountry = evidence.addressCountry || '';
    detail.country = evidence.addressCountry || '';
    detail.postalCode = '';
    detail.streetAddress = '';
  }
  if (sourceCountryConfigured && sourceCountryCode) {
    const existingCountryConflicts = preLabelCountryEvidence.some((value) => (
      configuredCountryCode(value, spec.detailCountryAliases) !== sourceCountryCode
    ));
    if (existingCountryConflicts) {
      detail.authoritativeLocationConflict = true;
      detail.sourceCountryEvidence = { status: 'conflict' };
      return detail;
    }
    detail.addressCountry = sourceCountryCode;
    detail.country = sourceCountryCode;
    detail.sourceCountryEvidence = { status: 'resolved', countryCode: sourceCountryCode };
  }
  if (spec?.platform !== 'umantis.com') return detail;
  // A tenant extractor read the very same page: its output is the whole
  // verdict, EMPTY FIELDS INCLUDED. An empty location means "nothing here
  // passed my verification", not "nobody looked yet", and an empty description
  // means the vacancy boundary this tenant requires was not on the page. The
  // generic re-derivation applies none of that verification, so running it on
  // top silently undoes it: measured on 2026-09-06, `extractApleonaDetailFields`
  // over a real Umantis-served detail page had `location`, `locationCandidates`
  // and `description` all repopulated — its canton gate and its mandatory
  // vacancy-specific section bypassed. The two former guards
  // (`locationGateRejected`, non-empty `locationCandidates`) could not express
  // that: no contract obliged a tenant to raise the flag, none of the four
  // tenant extractors in this repo raises it when it simply found nothing, and
  // the description branch had no guard at all.
  //
  // A tenant that DOES want the generic chain composes it explicitly, by
  // calling this function without a `detailExtractor` — which is exactly what
  // `recruitingapp-2649-job-parser.mjs` does inside its own extractor.
  if (tenantExtractor) return detail;

  const umantisDetail = extractUmantisDetailFields(html);
  if (isSufficientVacancyDescription(umantisDetail.description)) {
    detail.description = umantisDetail.description;
  }
  if (!detail.locationCandidates?.length
    && umantisDetail.locationCandidates?.length) {
    detail.locationCandidates = umantisDetail.locationCandidates;
    const [candidate] = umantisDetail.locationCandidates;
    detail.location = candidate.location;
    detail.addressCountry = candidate.addressCountry;
  }
  return detail;
}

/**
 * The detail URL to retry when the first one does not serve the page.
 *
 * Umantis answers some tenants' `/Vacancies/<id>/Description/1` with a 302 to
 * a session-bound URL. The runtime already retried on the tenant-specific
 * fallback; the validator did not, so it graded those pages `reachable: false`
 * and scored the whole spec near zero — recruitingapp-2924 (Gesundheitszentrum
 * Fricktal) graded 0.10 on 2026-09-05 while the runtime published 6 vacancies
 * from the very same URLs. Same rule, both callers.
 *
 * @param {{ platform?: string }} spec
 * @param {number|string|undefined} status HTTP status the first attempt returned
 * @param {string} url
 * @returns {string} the URL to retry, or '' when there is nothing to retry
 */
export function runtimeDetailFallbackUrl(spec, status, url) {
  if (spec?.platform !== 'umantis.com') return '';
  const code = Number(status);
  if (!(code >= 300 && code < 400)) return '';
  return umantisDetailFallbackUrl(url) || '';
}

/**
 * The location fields a listing row carries once the platform's own listing
 * evidence is folded in.
 *
 * On Umantis the vacancy's location lives in the listing row, not on the
 * detail page, and both the runtime and the synthesiser have to fold it in the
 * same way — otherwise the validator grades rows poorer than the ones the
 * crawler will publish. Row values always win: the listing evidence only fills
 * what the generic extraction left empty.
 *
 * @param {Record<string, any>} row
 * @param {Record<string, any>|undefined} evidence
 * @returns {Record<string, any>} the fields to spread over the row, empty when there is no evidence
 */
export function listingEvidenceFields(row = {}, evidence) {
  if (!evidence) return {};
  const rowHasConcreteLocationEvidence = Boolean(
    row.location || row.addressLocality || row.locationCandidates?.length,
  );
  const projectedEvidence = evidence.sourceTitleAlternatives && rowHasConcreteLocationEvidence ? null : evidence;
  const evidenceCandidates = projectedEvidence
    ? Array.isArray(projectedEvidence.locationCandidates)
      ? projectedEvidence.locationCandidates
      : [projectedEvidence]
    : [];
  return {
    location: row.location || projectedEvidence?.location || '',
    addressLocality: row.addressLocality || projectedEvidence?.addressLocality || '',
    addressRegion: row.addressRegion || projectedEvidence?.addressRegion || '',
    addressCountry: row.addressCountry || projectedEvidence?.addressCountry || '',
    postalCode: row.postalCode || projectedEvidence?.postalCode || '',
    streetAddress: row.streetAddress || projectedEvidence?.streetAddress || '',
    // Folding the same evidence twice must not grow the row: the crawler and
    // the synthesiser both apply this function, and a validator run that
    // re-applies it over an already-folded row would otherwise publish the
    // same place twice as separate evidence. Identity is the address, so
    // `f(f(row, e), e)` equals `f(row, e)`.
    locationCandidates: dedupeLocationCandidates([...(row.locationCandidates || []), ...evidenceCandidates]),
  };
}
