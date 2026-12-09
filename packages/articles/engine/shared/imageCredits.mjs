/**
 * Credits for published blog cover images (P14): Wikimedia Commons photos and
 * records produced by the shared generated-image engine.
 *
 * Owner decision, 2026-10-03: «recuperiamo autore e licenza, corregendo i dati
 * strutturati. se dobbiamo mostrare un testo facciamo lo vedere in fondo
 * all'articolo». Until this module, every article ImageObject declared the
 * cover as «© Frontaliere Ticino. Tutti i diritti riservati», created by the
 * site, even when the cover is a CC BY-SA photo by somebody else — which also
 * contradicts the terms page (services/legal/terms.ts: third-party images
 * «restano soggette alle loro licenze»).
 *
 * ONE module, no dependencies, for every surface that shows a cover: the static
 * article page (ogPagesPlugin.ts), the RSS feeds (rssFeeds.mjs), the SPA (it
 * imports `imageCreditParts`) and the corpus generator, which validates the
 * records it writes with `validateImageCreditRecord`. A second copy of the
 * wording or of the licence rules would drift silently (AGENTS.md #6), so the
 * copy lives here and nowhere else. Browser-safe on purpose: no `node:` import,
 * the reader takes `fs` as a parameter.
 *
 * ── The data ──────────────────────────────────────────────────────────────
 * One JSON record per cover FILE, `image-credits/blog/<cover-basename>.json`,
 * written by the corpus generator (`content/image-credits/…` in the corpus,
 * `packages/articles/content/image-credits/…` once pulled into the site). The
 * key is the hero path the renderers already resolve, so a cover reused by
 * another article inherits its credit and an `/og-image.png` fallback gets
 * none. An inferred record is an explicit no-credit decision: it keeps the
 * audit trail without claiming a provider or licence, and renders exactly as
 * before (the site defaults of `imageObjectLd` and no visible line).
 *
 * ── An unknown author ─────────────────────────────────────────────────────
 * `author.name === null`. Allowed only for CC0, public domain and Flickr
 * «no known restrictions», where attribution is not required. The visible line
 * (shown for Flickr Commons only: public domain and CC0 have none, see below)
 * then says «autore sconosciuto» and the ImageObject creator is
 * `UNKNOWN_AUTHOR_NAME`: `imageObjectLd` falls back to the SITE as creator when
 * no creator is passed, which is the false claim this module removes, and the
 * Commons uploader or Commons itself are never the author. When curation knows
 * the responsible institution it sets it as `author.name` (type Organization)
 * instead, and the line names it.
 *
 * ── No visible line for public domain and CC0 ─────────────────────────────
 * Owner decision, 2026-10-05, on «credito per le immagini in pubblico dominio
 * o CC0 (la licenza non lo richiede): cosa facciamo?» → «Togliere il credito».
 * A cover in the `pd` or `cc0` family whose record does not say that
 * attribution is required gets no visible line on any surface (static article
 * page, the 44 hand-written pages, RSS `content:encoded`, SPA): they all render
 * `imageCreditParts`, which returns `null` for it (`hasVisibleImageCredit`).
 * The structured data stays as it is for historical sources; generated media
 * instead names the provider terms and the site as its generator. Flickr «no
 * known restrictions» is not public domain nor CC0, so its line stays (the
 * decision named only those two).
 */

import {
  isLicensedPhotoRecord,
  LICENSED_PHOTO_PROVIDERS,
  createGeneratedImageRecordValidator,
  validateGeneratedImageRecord,
} from './generatedImageRegistry.mjs';

export const IMAGE_CREDIT_SCHEMA_VERSION = 1;

/** The historical source in schema 1. */
export const IMAGE_CREDIT_SOURCE = 'wikimedia-commons';
/** The source used by the shared generated-image engine. */
export const IMAGE_CREDIT_GENERATED_SOURCE = 'generated-provider';
/** A licensed real photo selected by the shared image engine. */
export const IMAGE_CREDIT_LICENSED_PHOTO_SOURCE = 'licensed-photo';
/** An explicit record for a cover whose provider/licence is not demonstrated. */
export const IMAGE_CREDIT_INFERRED_SOURCE = 'inferred';
export const IMAGE_CREDIT_SOURCES = Object.freeze([
  IMAGE_CREDIT_SOURCE,
  IMAGE_CREDIT_GENERATED_SOURCE,
  IMAGE_CREDIT_LICENSED_PHOTO_SOURCE,
  IMAGE_CREDIT_INFERRED_SOURCE,
]);

/** Licence families a record may carry. Anything else is rejected. */
export const IMAGE_CREDIT_LICENCE_FAMILIES = Object.freeze([
  'cc-by',
  'cc-by-sa',
  'cc0',
  'pd',
  'no-known-restrictions',
  'fal',
  'other-attribution',
  'pexels',
  'pixabay',
]);

/** Families whose licence does not require attribution: the credit is a courtesy. */
const COURTESY_FAMILIES = new Set(['cc0', 'pd', 'no-known-restrictions']);

/**
 * Families whose cover gets no visible credit line (owner decision 2026-10-05,
 * module header) unless the record says the licence requires attribution.
 */
const NO_VISIBLE_CREDIT_FAMILIES = new Set(['cc0', 'pd']);

/** Families whose licence must be linked by its own URL (CC 3.0 §4(a), 4.0 §3(a)(1)(C), FAL). */
const LICENCE_URL_REQUIRED = new Set(['cc-by', 'cc-by-sa', 'fal']);

/** Licence URL used when a record of that family carries none. */
const FAMILY_DEFAULT_LICENCE_URL = Object.freeze({
  cc0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'no-known-restrictions': 'https://www.flickr.com/commons/usage/',
});

/** Copyright notice of the families that have no copyright holder to name. */
const FAMILY_COPYRIGHT_NOTICE = Object.freeze({
  cc0: 'CC0',
  pd: 'Public domain',
  'no-known-restrictions': 'No known copyright restrictions',
});

/** ImageObject creator name when the author is unknown (see the module header). */
export const UNKNOWN_AUTHOR_NAME = 'Unknown author';

const COMMONS_FILE_PAGE_PREFIX = 'https://commons.wikimedia.org/wiki/File:';
const IMAGE_CREATOR_ID_PREFIX = 'https://frontaliereticino.ch/#image-creator-';

/**
 * Produce a compact, deterministic fragment for a name-only image creator.
 *
 * Wikimedia's attribution text often contains a real display name but no
 * profile URL. Those records are still repeated entities in every article
 * that reuses the photographer's cover. A site-scoped graph id lets crawlers
 * join those occurrences without pretending that an unverified Commons
 * profile exists. Keep a hash of the complete seed beside the readable slug
 * so names that share a prefix cannot collide after truncation or slugging.
 *
 * The hash is deliberately local and browser-safe; this module is imported by
 * the SPA as well as by the Node build.
 * @param {string} seed
 * @returns {string}
 */
function imageCreatorKey(seed) {
  const normalized = String(seed).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const readable = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'unknown';
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
  }
  return `${readable}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Resolve the graph identity for the creator projected into an ImageObject.
 *
 * A verified profile URL remains the strongest identity and is emitted as-is.
 * Named records without one receive a stable id derived from type + name, so
 * repeated cover credits do not remain anonymous. An unknown author is not a
 * real shared entity: scope its fallback to the Commons file (or cover) so
 * separate unknown photographers are never merged under one placeholder.
 *
 * @param {ImageCreditRecord} record
 * @returns {string}
 */
function imageCreatorId(record) {
  const author = record.author;
  if (author.name && author.url) return author.url;
  const seed = author.name
    ? `${author.type}:${author.name}`
    : `${author.type}:${record.commons?.pageUrl ?? record.photo?.pageUrl ?? record.cover}`;
  return `${IMAGE_CREATOR_ID_PREFIX}${imageCreatorKey(seed)}`;
}

/** Display-length guards: a value longer than this is a description, not a name. */
const MAX_LENGTH = Object.freeze({ authorName: 150, attribution: 200, title: 255, licenceName: 80 });

/**
 * @typedef {'cc-by' | 'cc-by-sa' | 'cc0' | 'pd' | 'no-known-restrictions' | 'fal' | 'other-attribution'} ImageCreditLicenceFamily
 * @typedef {'it' | 'en' | 'de' | 'fr'} ImageCreditLocale
 * @typedef {{
 *   title: string,
 *   pageUrl: string,
 *   pageId?: number,
 *   width?: number,
 *   height?: number,
 *   revision?: string,
 *   aliases?: string[],
 * }} ImageCreditCommons
 * @typedef {{
 *   provider: 'wikimedia' | 'pexels' | 'pixabay',
 *   title: string,
 *   pageUrl: string,
 *   width?: number,
 *   height?: number,
 * }} ImageCreditPhoto
 * @typedef {{
 *   text: string | null,
 *   name: string | null,
 *   url: string | null,
 *   type: 'Person' | 'Organization',
 * }} ImageCreditAuthor
 * @typedef {{
 *   name: string,
 *   url: string | null,
 *   family: ImageCreditLicenceFamily,
 *   attributionRequired: boolean,
 * }} ImageCreditLicence
 * @typedef {{ by: string, at: string, note: string }} ImageCreditCuration
 * @typedef {{
 *   schema: 1,
 *   cover: string,
 *   source: 'wikimedia-commons' | 'generated-provider' | 'licensed-photo' | 'inferred',
 *   commons?: ImageCreditCommons,
 *   photo?: ImageCreditPhoto,
 *   author?: ImageCreditAuthor,
 *   attribution?: string | null,
 *   licence?: ImageCreditLicence,
 *   restrictions?: string[],
 *   modified?: 'cropped' | 'resized',
 *   fetchedAt?: string,
 *   status: 'ok' | 'review',
 *   curation?: ImageCreditCuration | null,
 *   evidence?: 'inferred',
 *   provider?: null,
 *   verifiedAt?: string,
 *   generated?: object,
 * }} ImageCreditRecord
 * @typedef {{
 *   creator: { '@type': 'Person' | 'Organization', '@id'?: string, name: string, url?: string },
 *   creditText: string,
 *   copyrightNotice: string,
 *   license: string,
 *   acquireLicensePage: string,
 *   isBasedOn?: string,
 *   description?: string,
 * }} ImageCreditImageObjectFields
 * @typedef {{
 *   kind: 'text' | 'title' | 'author' | 'licence',
 *   text: string,
 *   href: string | null,
 *   isolate: boolean,
 *   open: string,
 *   close: string,
 * }} ImageCreditSegment
 * @typedef {{ locale: ImageCreditLocale, segments: ImageCreditSegment[], text: string }} ImageCreditParts
 * @typedef {{ valid: boolean, errors: string[] }} ImageCreditValidation
 * @typedef {{
 *   readFileSync: (path: string, encoding: 'utf-8') => string,
 *   existsSync?: (path: string) => boolean,
 * }} ImageCreditFs
 * @typedef {{ get: (cover: string | null | undefined) => ImageCreditRecord | null }} ImageCreditReader
 */

/**
 * The visible line, per locale. Licence names stay as published («CC BY-SA
 * 4.0», «CC0», «GODL-India») except public domain and Flickr Commons, which are
 * descriptions rather than names and are therefore translated.
 */
export const IMAGE_CREDIT_COPY = Object.freeze({
  it: Object.freeze({
    label: 'Immagine di copertina',
    labelSeparator: ': ',
    quoteOpen: '«',
    quoteClose: '»',
    by: ' di ',
    unknownAuthor: 'autore sconosciuto',
    via: 'tramite Wikimedia Commons',
    viaPexels: 'tramite Pexels',
    viaPixabay: 'tramite Pixabay',
    generatedVia: 'generata con IA tramite frontaliereticino.ch',
    modified: Object.freeze({ cropped: 'ritagliata e ridimensionata', resized: 'ridimensionata' }),
    licenceNames: Object.freeze({
      pd: 'pubblico dominio',
      'no-known-restrictions': 'nessuna restrizione di copyright nota',
    }),
  }),
  en: Object.freeze({
    label: 'Cover image',
    labelSeparator: ': ',
    quoteOpen: '“',
    quoteClose: '”',
    by: ' by ',
    unknownAuthor: 'author unknown',
    via: 'via Wikimedia Commons',
    viaPexels: 'via Pexels',
    viaPixabay: 'via Pixabay',
    generatedVia: 'generated with AI by frontaliereticino.ch',
    modified: Object.freeze({ cropped: 'cropped and resized', resized: 'resized' }),
    licenceNames: Object.freeze({
      pd: 'public domain',
      'no-known-restrictions': 'no known copyright restrictions',
    }),
  }),
  de: Object.freeze({
    label: 'Titelbild',
    labelSeparator: ': ',
    quoteOpen: '„',
    quoteClose: '“',
    by: ' von ',
    unknownAuthor: 'Urheber unbekannt',
    via: 'via Wikimedia Commons',
    viaPexels: 'via Pexels',
    viaPixabay: 'via Pixabay',
    generatedVia: 'mit KI von frontaliereticino.ch generiert',
    modified: Object.freeze({ cropped: 'zugeschnitten und skaliert', resized: 'skaliert' }),
    licenceNames: Object.freeze({
      pd: 'gemeinfrei',
      'no-known-restrictions': 'keine bekannten urheberrechtlichen Beschränkungen',
    }),
  }),
  // French typography: no-break space (U+00A0) before the colon and inside the
  // guillemets. The literal character, not `&nbsp;`, because the same strings
  // also land in RSS XML, where `&nbsp;` is not a defined entity.
  fr: Object.freeze({
    label: 'Image de couverture',
    labelSeparator: ' : ',
    quoteOpen: '« ',
    quoteClose: ' »',
    by: ' par ',
    unknownAuthor: 'auteur inconnu',
    via: 'via Wikimedia Commons',
    viaPexels: 'via Pexels',
    viaPixabay: 'via Pixabay',
    generatedVia: 'générée avec l’IA par frontaliereticino.ch',
    modified: Object.freeze({ cropped: 'recadrée et redimensionnée', resized: 'redimensionnée' }),
    licenceNames: Object.freeze({
      pd: 'domaine public',
      'no-known-restrictions': 'aucune restriction de droit d’auteur connue',
    }),
  }),
});

// ── Small helpers ──────────────────────────────────────────────────────────

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is string} */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** @param {unknown} value */
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * HTML and XML text/attribute escaping. `&#39;` rather than `&apos;` so the
 * same output is valid in both an HTML attribute and an XML element.
 * @param {string} value
 */
function escapeMarkup(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The value only when it is an absolute https URL; links in the visible credit
 * are emitted from this and nothing else.
 * @param {unknown} value
 * @returns {string | null}
 */
function httpsUrlOrNull(value) {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** @param {unknown} locale @returns {ImageCreditLocale} */
function resolveLocale(locale) {
  return locale === 'en' || locale === 'de' || locale === 'fr' ? locale : 'it';
}

// ── Keys and URLs ──────────────────────────────────────────────────────────

const COVER_PATH_RX =
  /^(?:https?:\/\/[^/?#]+(?:\/[^?#]*)?)?\/images\/blog\/([^/?#]+)\.(?:webp|png|jpe?g|avif)(?:[?#].*)?$/i;
const COVER_KEY_RX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The record key of a cover: the basename of `/images/blog/<key>.<ext>`.
 *
 * Accepts the site-relative path the renderer resolves (`/images/blog/x.webp`)
 * and the absolute forms the registry carries (CDN or raw GitHub URL, which
 * still end in `/images/blog/x.webp`). Anything else — `/og-image.png`,
 * `/images/places/…`, a thumbnail sub-folder — has no credit record by
 * construction and yields `null`.
 *
 * @param {unknown} pathOrUrl
 * @returns {string | null}
 */
export function coverKey(pathOrUrl) {
  if (typeof pathOrUrl !== 'string') return null;
  const match = pathOrUrl.trim().match(COVER_PATH_RX);
  if (!match) return null;
  const key = match[1];
  return COVER_KEY_RX.test(key) && !key.includes('..') ? key : null;
}

/**
 * Canonical form of a licence URL: https, and for Creative Commons the deed
 * root with a trailing slash (no `deed.xx`, no `legalcode`). `null` for
 * anything that is not an http(s) URL.
 *
 *   http://creativecommons.org/publicdomain/zero/1.0/deed.en
 *     → https://creativecommons.org/publicdomain/zero/1.0/
 *   https://creativecommons.org/licenses/by-sa/4.0
 *     → https://creativecommons.org/licenses/by-sa/4.0/
 *
 * @param {unknown} url
 * @returns {string | null}
 */
export function normaliseLicenceUrl(url) {
  if (typeof url !== 'string') return null;
  let candidate = url.trim();
  if (!candidate) return null;
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.protocol = 'https:';
  const host = parsed.hostname.toLowerCase();
  if (host === 'creativecommons.org' || host === 'www.creativecommons.org') {
    parsed.hostname = 'creativecommons.org';
    let pathname = parsed.pathname.replace(/\/(?:deed|legalcode)(?:\.[A-Za-z-]+)?\/?$/i, '/');
    if (!pathname.endsWith('/')) pathname += '/';
    parsed.pathname = pathname;
    parsed.search = '';
    parsed.hash = '';
  }
  return parsed.href;
}

/**
 * Whether an author URL may be linked: a Commons user page, a Wikipedia user
 * page or article, a Wikidata item, or a Flickr profile — https, no query, no
 * redlink, no special page. Every other external URL stays unlinked, so the
 * page never links somewhere a Commons uploader chose.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function isAllowedAuthorUrl(url) {
  if (typeof url !== 'string') return false;
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
  if (parsed.search || parsed.hash) return false;
  /** @type {string} */
  let pathname;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }
  // Special pages (e.g. Special:EmailUser), canonical and in the site's locales.
  if (/(?:^|\/)(?:Special|Speciale|Spezial|Spécial):/i.test(pathname)) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'commons.wikimedia.org') return /^\/wiki\/User:[^/]+$/.test(pathname);
  if (/^(?:[a-z0-9-]+\.)?(?:m\.)?wikipedia\.org$/.test(host)) return /^\/wiki\/[^/].*$/.test(pathname);
  if (host === 'www.wikidata.org' || host === 'wikidata.org' || host === 'm.wikidata.org') {
    return /^\/wiki\/Q[1-9][0-9]*$/.test(pathname);
  }
  if (host === 'www.flickr.com' || host === 'flickr.com') return /^\/(?:people|photos)\/[^/]+\/?$/.test(pathname);
  if (host === 'www.pexels.com' || host === 'pexels.com') return /^\/@[^/]+\/?$/.test(pathname);
  if (host === 'pixabay.com' || host === 'www.pixabay.com') return /^\/users\/[^/]+\/?$/.test(pathname);
  return false;
}

// ── Validation ─────────────────────────────────────────────────────────────

const TOP_LEVEL_KEYS = new Set([
  'schema', 'cover', 'source', 'commons', 'photo', 'author', 'attribution', 'licence',
  'restrictions', 'modified', 'fetchedAt', 'status', 'curation', 'generated',
  'evidence', 'provider', 'verifiedAt',
]);
const COMMONS_KEYS = new Set(['title', 'pageUrl', 'pageId', 'width', 'height', 'revision', 'aliases']);
const PHOTO_KEYS = new Set(['provider', 'title', 'pageUrl', 'width', 'height']);
const AUTHOR_KEYS = new Set(['text', 'name', 'url', 'type']);
const LICENCE_KEYS = new Set(['name', 'url', 'family', 'attributionRequired']);
const CURATION_KEYS = new Set(['by', 'at', 'note']);

/** C0/C1 controls and bidi overrides/isolates: the generator strips them; a record must not carry them. */
const CONTROL_OR_BIDI_RX = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
const EMAIL_RX = /[^\s@<>()[\]]+@[^\s@<>()[\]]+\.[A-Za-z]{2,}/;
const OBFUSCATED_EMAIL_RX = /[([]\s*(?:at|@)\s*[)\]]/i;
/** Fields holding text written by people, where an e-mail address must never be published. */
const PERSON_TEXT_FIELDS = new Set(['author.text', 'author.name', 'attribution', 'curation.by', 'curation.note']);
const COVER_FIELD_RX = /^\/images\/blog\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:webp|png|jpe?g|avif)$/;

/**
 * @param {Record<string, unknown>} object
 * @param {Set<string>} allowed
 * @param {string} where
 * @param {string[]} errors
 */
function rejectUnknownKeys(object, allowed, where, errors) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) errors.push(`${where}: unknown field "${key}"`);
  }
}

/**
 * Every string leaf of a value, with its path.
 * @param {unknown} value
 * @param {string} path
 * @param {Array<[string, string]>} out
 */
function collectStrings(value, path, out) {
  if (typeof value === 'string') {
    out.push([path, value]);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${path}[${index}]`, out));
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) collectStrings(item, path ? `${path}.${key}` : key, out);
  }
  return out;
}

/**
 * @param {unknown} value
 * @param {string} where
 * @param {number} max
 * @param {string[]} errors
 */
function checkDisplayString(value, where, max, errors) {
  if (!isNonEmptyString(value)) {
    errors.push(`${where} must be a non-empty string`);
    return;
  }
  if (value !== value.trim()) errors.push(`${where} has leading or trailing whitespace`);
  if (value.length > max) errors.push(`${where} is longer than ${max} characters`);
}

/**
 * Validates a schema-1 credit record. Never throws.
 *
 * The rules are the ones the visible line and the ImageObject depend on: a
 * known licence family, https links only (the author link only on the
 * allowlisted hosts), the licence linked by its own URL where the licence
 * demands it, a name wherever attribution is required, and no value that the
 * page must not publish (an e-mail address, a control or bidi-override
 * character, or `/images/`, which the engine would mistake for the hero path).
 *
 * @param {unknown} record
 * @param {{ legacyVisionRegistry?: unknown, legacyVisionRegistries?: readonly unknown[], legacyVisionRegistryValidators?: readonly ((record: unknown) => { valid: boolean, errors: string[] })[] }} [options]
 * @returns {ImageCreditValidation}
 */
export function validateImageCreditRecord(record, {
  legacyVisionRegistry = null,
  legacyVisionRegistries = [],
  legacyVisionRegistryValidators = [],
} = {}) {
  /** @type {string[]} */
  const errors = [];
  if (!isPlainObject(record)) return { valid: false, errors: ['record must be an object'] };
  rejectUnknownKeys(record, TOP_LEVEL_KEYS, 'record', errors);

  if (record.schema !== IMAGE_CREDIT_SCHEMA_VERSION) errors.push(`schema must be ${IMAGE_CREDIT_SCHEMA_VERSION}`);
  if (typeof record.cover !== 'string' || !COVER_FIELD_RX.test(record.cover) || coverKey(record.cover) === null) {
    errors.push('cover must be a site path /images/blog/<file>');
  }
  const inferredSource = record.source === IMAGE_CREDIT_INFERRED_SOURCE;
  const generatedSource = record.source === IMAGE_CREDIT_GENERATED_SOURCE;
  const licensedPhotoSource = record.source === IMAGE_CREDIT_LICENSED_PHOTO_SOURCE;
  if (!IMAGE_CREDIT_SOURCES.includes(record.source)) {
    errors.push(`source must be one of ${IMAGE_CREDIT_SOURCES.join(', ')}`);
  }

  // Inferred records are deliberately minimal. They document that the cover
  // is published but its provider/licence is not demonstrated; no renderer is
  // allowed to turn this into a public credit claim.
  if (inferredSource) {
    if (record.evidence !== 'inferred') errors.push('evidence must be "inferred" for inferred records');
    if (record.provider !== null) errors.push('provider must be null for inferred records');
    if (typeof record.verifiedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.verifiedAt)) {
      errors.push('verifiedAt must be a YYYY-MM-DD date for inferred records');
    }
    if (record.status !== 'review') errors.push('status must be "review" for inferred records');
    if (record.generated !== undefined) errors.push('generated is not allowed for inferred records');
    if (record.photo !== undefined) errors.push('photo is not allowed for inferred records');
    return { valid: errors.length === 0, errors };
  }

  if (generatedSource) {
    if (!isPlainObject(record.generated)) {
      errors.push('generated must be an object for generated-provider records');
    } else {
      const registries = [
        ...(legacyVisionRegistry === null || legacyVisionRegistry === undefined ? [] : [legacyVisionRegistry]),
        ...(Array.isArray(legacyVisionRegistries) ? legacyVisionRegistries : []),
      ];
      const strictValidation = validateGeneratedImageRecord(record.generated);
      const preparedValidators = Array.isArray(legacyVisionRegistryValidators)
        ? legacyVisionRegistryValidators.filter((validator) => typeof validator === 'function')
        : [];
      const validations = strictValidation.valid
        ? [strictValidation]
        : preparedValidators.length
          ? preparedValidators.map((validator) => validator(record.generated))
          : registries.length
            ? registries.map((registry) => createGeneratedImageRecordValidator(registry)(record.generated))
            : [strictValidation];
      const generatedValidation = validations.find((validation) => validation.valid) || validations[0];
      if (!generatedValidation.valid) {
        errors.push(`generated record is invalid: ${generatedValidation.errors.join(', ')}`);
      }
      if (record.generated.scope !== 'article-hero') {
        errors.push('generated.scope must be article-hero for blog covers');
      }
      if (record.generated.imageUrl !== record.cover) {
        errors.push('generated.imageUrl must match cover');
      }
    }
  } else if (record.generated !== undefined) {
    errors.push('generated is only allowed for generated-provider records');
  }
  if (!licensedPhotoSource && record.photo !== undefined) {
    errors.push('photo is only allowed for licensed-photo records');
  }

  const commons = record.commons;
  if (licensedPhotoSource) {
    if (record.generated !== undefined) errors.push('generated is not allowed for licensed-photo records');
    if (!isPlainObject(record.photo)) {
      errors.push('photo must be an object for licensed-photo records');
    } else {
      const photo = record.photo;
      rejectUnknownKeys(photo, PHOTO_KEYS, 'photo', errors);
      if (!LICENSED_PHOTO_PROVIDERS.includes(photo.provider)) {
        errors.push(`photo.provider must be one of ${LICENSED_PHOTO_PROVIDERS.join(', ')}`);
      }
      checkDisplayString(photo.title, 'photo.title', MAX_LENGTH.title, errors);
      if (typeof photo.pageUrl !== 'string' || httpsUrlOrNull(photo.pageUrl) === null) {
        errors.push('photo.pageUrl must be an https URL');
      } else if (photo.provider === 'wikimedia' && !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(photo.pageUrl)) {
        errors.push('Wikimedia photo.pageUrl must be a Commons file page');
      } else if (photo.provider === 'pexels' && !/^https:\/\/www\.pexels\.com\/photo\//i.test(photo.pageUrl)) {
        errors.push('Pexels photo.pageUrl must be a Pexels photo page');
      } else if (photo.provider === 'pixabay' && !/^https:\/\/pixabay\.com\/(?:photos|users)\//i.test(photo.pageUrl)) {
        errors.push('Pixabay photo.pageUrl must be a Pixabay page');
      }
      for (const field of ['width', 'height']) {
        if (photo[field] !== undefined && !isPositiveInteger(photo[field])) {
          errors.push(`photo.${field} must be a positive integer`);
        }
      }
    }
    if (commons !== undefined) errors.push('commons is not allowed for licensed-photo records');
  } else if (!isPlainObject(commons)) {
    errors.push('commons must be an object');
  } else {
    rejectUnknownKeys(commons, COMMONS_KEYS, 'commons', errors);
    checkDisplayString(commons.title, 'commons.title', MAX_LENGTH.title, errors);
    if (typeof commons.title === 'string' && /^file:/i.test(commons.title)) {
      errors.push('commons.title must not carry the "File:" prefix');
    }
    if (generatedSource) {
      if (typeof commons.pageUrl !== 'string' || httpsUrlOrNull(commons.pageUrl) === null) {
        errors.push('commons.pageUrl must be an https provider terms URL for generated records');
      } else if (isPlainObject(record.generated) && commons.pageUrl !== record.generated.licenseUrl) {
        errors.push('commons.pageUrl must match generated.licenseUrl');
      }
    } else if (typeof commons.pageUrl !== 'string' || !commons.pageUrl.startsWith(COMMONS_FILE_PAGE_PREFIX)) {
      errors.push(`commons.pageUrl must start with ${COMMONS_FILE_PAGE_PREFIX}`);
    } else if (typeof commons.title === 'string') {
      // The file page must be the page of THIS file: a record whose link and
      // title disagree would credit one photo and link the licence of another.
      let pageTitle = null;
      try {
        const parsed = new URL(commons.pageUrl);
        if (!parsed.search && !parsed.hash) {
          pageTitle = decodeURIComponent(parsed.pathname.slice('/wiki/File:'.length)).replace(/_/g, ' ');
        }
      } catch {
        pageTitle = null;
      }
      if (pageTitle !== commons.title) errors.push('commons.pageUrl is not the file page of commons.title');
    }
    for (const field of ['pageId', 'width', 'height']) {
      if (commons[field] !== undefined && !isPositiveInteger(commons[field])) {
        errors.push(`commons.${field} must be a positive integer`);
      }
    }
    if (commons.revision !== undefined && !isNonEmptyString(commons.revision)) {
      errors.push('commons.revision must be a non-empty string');
    }
    if (commons.aliases !== undefined
      && (!Array.isArray(commons.aliases) || !commons.aliases.every(isNonEmptyString))) {
      errors.push('commons.aliases must be an array of non-empty strings');
    }
  }

  const author = record.author;
  const licence = record.licence;
  if (!isPlainObject(author)) {
    errors.push('author must be an object');
  } else {
    rejectUnknownKeys(author, AUTHOR_KEYS, 'author', errors);
    if (author.text !== null && !isNonEmptyString(author.text)) errors.push('author.text must be a string or null');
    if (author.name !== null) checkDisplayString(author.name, 'author.name', MAX_LENGTH.authorName, errors);
    if (author.url !== null && !isAllowedAuthorUrl(author.url)) {
      errors.push('author.url must be null or an https Commons/Wikipedia/Wikidata/Flickr profile URL');
    }
    if (author.name === null && author.url !== null) errors.push('author.url without author.name');
    if (author.type !== 'Person' && author.type !== 'Organization') {
      errors.push('author.type must be "Person" or "Organization"');
    }
  }

  if (record.attribution !== null) {
    checkDisplayString(record.attribution, 'attribution', MAX_LENGTH.attribution, errors);
  }

  if (!isPlainObject(licence)) {
    errors.push('licence must be an object');
  } else {
    rejectUnknownKeys(licence, LICENCE_KEYS, 'licence', errors);
    checkDisplayString(licence.name, 'licence.name', MAX_LENGTH.licenceName, errors);
    const family = licence.family;
    const knownFamily = typeof family === 'string' && IMAGE_CREDIT_LICENCE_FAMILIES.includes(family);
    if (!knownFamily) errors.push(`licence.family must be one of ${IMAGE_CREDIT_LICENCE_FAMILIES.join(', ')}`);
    if (typeof licence.attributionRequired !== 'boolean') errors.push('licence.attributionRequired must be a boolean');
    if (licence.url !== null) {
      const normalised = normaliseLicenceUrl(licence.url);
      if (normalised === null || httpsUrlOrNull(licence.url) === null) {
        errors.push('licence.url must be null or an https URL');
      } else if (normalised !== licence.url) {
        errors.push(`licence.url must be normalised (${normalised})`);
      }
    }
    if (knownFamily && LICENCE_URL_REQUIRED.has(String(family)) && licence.url === null) {
      errors.push(`licence.url is required for ${family}`);
    }
    if ((family === 'cc-by' || family === 'cc-by-sa')
      && typeof licence.url === 'string' && !licence.url.startsWith('https://creativecommons.org/licenses/')) {
      errors.push(`licence.url of ${family} must be a creativecommons.org licence`);
    }
    // A name is required wherever the licence requires attribution. An
    // unknown author is a courtesy-only case (see the module header).
    const requiresAttribution = !COURTESY_FAMILIES.has(String(family)) || licence.attributionRequired === true;
    if (requiresAttribution && isPlainObject(author) && author.name === null) {
      errors.push('author.name is required when the licence requires attribution');
    }
  }

  if (!Array.isArray(record.restrictions) || !record.restrictions.every(isNonEmptyString)) {
    errors.push('restrictions must be an array of non-empty strings');
  }
  if (record.modified !== 'cropped' && record.modified !== 'resized') {
    errors.push('modified must be "cropped" or "resized"');
  }
  if (typeof record.fetchedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.fetchedAt)) {
    errors.push('fetchedAt must be a YYYY-MM-DD date');
  }
  if (record.status !== 'ok' && record.status !== 'review') errors.push('status must be "ok" or "review"');
  if (record.curation !== null) {
    if (!isPlainObject(record.curation)) {
      errors.push('curation must be null or an object');
    } else {
      rejectUnknownKeys(record.curation, CURATION_KEYS, 'curation', errors);
      for (const field of ['by', 'at', 'note']) {
        if (!isNonEmptyString(record.curation[field])) errors.push(`curation.${field} must be a non-empty string`);
      }
    }
  }

  for (const [path, value] of collectStrings(record, '', [])) {
    if (CONTROL_OR_BIDI_RX.test(value)) errors.push(`${path} contains a control or bidi-override character`);
    if (path !== 'cover' && path !== 'generated.imageUrl' && value.includes('/images/')) {
      errors.push(`${path} contains "/images/"`);
    }
    // People's text only: a file title such as «Logo@2x.png» is not an address.
    if (PERSON_TEXT_FIELDS.has(path) && (EMAIL_RX.test(value) || OBFUSCATED_EMAIL_RX.test(value))) {
      errors.push(`${path} contains an e-mail address`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Convert one validated engine photo record into the schema consumed by every
 * article renderer. The conversion is deliberately strict: a CC BY/CC BY-SA
 * cover that cannot become a complete visible credit is rejected before it can
 * reach static HTML, SPA JSON-LD or the corpus ledger.
 *
 * @param {Record<string, unknown>} record
 * @returns {ImageCreditRecord}
 */
export function imageCreditRecordFromGeneratedImageRecord(record) {
  if (!isLicensedPhotoRecord(record) || record.scope !== 'article-hero') {
    throw new Error('only licensed article-hero records can become blog image credits');
  }
  const family = String(record.licenseFamily || '').trim().toLowerCase();
  const photoProvider = String(record.provider || '').trim().toLowerCase();
  const title = String(record.photoTitle || record.assetId || '').replace(/^File:/i, '').trim();
  const pageUrl = String(record.sourcePageUrl || '').trim();
  const authorName = String(record.author?.name || '').trim();
  const authorUrl = isAllowedAuthorUrl(record.author?.url) ? record.author.url : null;
  const licenceUrl = normaliseLicenceUrl(record.licenseUrl);
  const credit = {
    schema: IMAGE_CREDIT_SCHEMA_VERSION,
    cover: String(record.imageUrl || ''),
    source: IMAGE_CREDIT_LICENSED_PHOTO_SOURCE,
    photo: {
      provider: photoProvider,
      title,
      pageUrl,
      ...(Number.isInteger(record.sourceWidth) ? { width: record.sourceWidth } : {}),
      ...(Number.isInteger(record.sourceHeight) ? { height: record.sourceHeight } : {}),
    },
    author: {
      text: authorName || null,
      name: authorName || null,
      url: authorUrl,
      type: 'Person',
    },
    attribution: null,
    licence: {
      name: String(record.license || '').trim(),
      url: licenceUrl,
      family,
      attributionRequired: family === 'cc-by' || family === 'cc-by-sa',
    },
    restrictions: Array.isArray(record.restrictions) ? [...record.restrictions] : [],
    modified: Array.isArray(record.modifications) && record.modifications.includes('cropped') ? 'cropped' : 'resized',
    fetchedAt: String(record.generatedAt || '').slice(0, 10),
    status: 'ok',
    curation: null,
  };
  const validation = validateImageCreditRecord(credit);
  if (!validation.valid) throw new Error(`licensed article-hero credit is invalid: ${validation.errors.join(', ')}`);
  return credit;
}

// ── Reader ─────────────────────────────────────────────────────────────────

/** @param {unknown} error */
function isMissingFileError(error) {
  const code = isPlainObject(error) ? error.code : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Load the source registries that can contain persisted blog-cover records.
 * A record is still accepted only when it matches an asset in one of these
 * registry envelopes exactly (`validateGeneratedImageRecordWithRegistry`).
 * The site keeps the blog registry separately; the corpus keeps the shared
 * generated-image registry.
 *
 * @param {ImageCreditFs} fs
 * @param {string | undefined} root
 * @param {(message: string) => void} warn
 * @returns {unknown[]}
 */
function readLegacyVisionRegistries(fs, root, warn) {
  if (typeof root !== 'string' || !isNonEmptyString(root)) return [];
  const normalizedRoot = root.replace(/[\\/]+$/, '');
  const registryPaths = [
    `${normalizedRoot}/data/generated-image-registry.json`,
    `${normalizedRoot}/data/blog-generated-image-registry.json`,
    `${normalizedRoot}/public/data/generated-image-registry.json`,
  ];
  const registries = [];
  for (const registryPath of registryPaths) {
    /** @type {string} */
    let raw;
    try {
      if (typeof fs.existsSync === 'function' && !fs.existsSync(registryPath)) continue;
      raw = String(fs.readFileSync(registryPath, 'utf-8'));
    } catch (error) {
      if (isMissingFileError(error)) continue;
      warn(`[image-credits] ${registryPath}: registry unreadable (${errorMessage(error)}) — legacy generated credits may be omitted`);
      continue;
    }
    try {
      const registry = JSON.parse(raw);
      if (isPlainObject(registry)) registries.push(registry);
      else warn(`[image-credits] ${registryPath}: registry must be an object — legacy generated credits may be omitted`);
    } catch (error) {
      warn(`[image-credits] ${registryPath}: registry is not JSON (${errorMessage(error)}) — legacy generated credits may be omitted`);
    }
  }
  return registries;
}

/** @template T @param {T} value @returns {T} */
function deepFreeze(value) {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/**
 * Reads credit records by cover, from the first candidate directory that has
 * the file (`<dir>/blog/<cover-key>.json`). Candidates, not one path, for the
 * same two-repo reason as `loadArticleReviewOverrides`: the corpus keeps the
 * records under `content/image-credits`, the site pulls them under
 * `packages/articles/content/image-credits`.
 *
 * Lazy and cached per key. `get` returns `null` — never throws — for a cover
 * that is not `/images/blog/…`, for a missing record, and for a record that is
 * unreadable, invalid, keyed to another cover or not publishable
 * (`status: "review"`); those last cases also warn, once per key, because a
 * record that exists and is dropped means the page silently keeps the site
 * defaults.
 *
 * Uses only `existsSync` and `readFileSync`, so a minimal in-memory `fs` works.
 *
 * @param {ImageCreditFs} fs
 * @param {string | readonly string[]} candidateDirs
 * @param {{ warn?: (message: string) => void, legacyVisionRegistry?: unknown, legacyVisionRegistries?: readonly unknown[], legacyVisionRegistryRoot?: string }} [options]
 * @returns {ImageCreditReader}
 */
export function createImageCreditReader(fs, candidateDirs, options = {}) {
  const dirs = (typeof candidateDirs === 'string' ? [candidateDirs] : [...candidateDirs])
    .filter(isNonEmptyString)
    .map((dir) => dir.replace(/[\\/]+$/, ''));
  const warn = typeof options.warn === 'function'
    ? options.warn
    : (/** @type {string} */ message) => console.warn(message);
  const legacyVisionRegistries = [
    ...(options.legacyVisionRegistry === null || options.legacyVisionRegistry === undefined
      ? []
      : [options.legacyVisionRegistry]),
    ...(Array.isArray(options.legacyVisionRegistries) ? options.legacyVisionRegistries : []),
    ...readLegacyVisionRegistries(fs, options.legacyVisionRegistryRoot, warn),
  ];
  const legacyVisionRegistryValidators = legacyVisionRegistries.map((registry) => (
    createGeneratedImageRecordValidator(registry)
  ));
  /** @type {Map<string, ImageCreditRecord | null>} */
  const cache = new Map();

  /** @param {string} key @returns {ImageCreditRecord | null} */
  const load = (key) => {
    for (const dir of dirs) {
      const file = `${dir}/blog/${key}.json`;
      /** @type {string} */
      let raw;
      try {
        if (typeof fs.existsSync === 'function' && !fs.existsSync(file)) continue;
        raw = String(fs.readFileSync(file, 'utf-8'));
      } catch (error) {
        if (isMissingFileError(error)) continue;
        warn(`[image-credits] ${file}: unreadable (${errorMessage(error)}) — cover rendered without credit`);
        return null;
      }
      /** @type {unknown} */
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        warn(`[image-credits] ${file}: not JSON (${errorMessage(error)}) — cover rendered without credit`);
        return null;
      }
      const { valid, errors } = validateImageCreditRecord(parsed, {
        legacyVisionRegistries,
        legacyVisionRegistryValidators,
      });
      if (!valid) {
        warn(`[image-credits] ${file}: invalid record (${errors.join('; ')}) — cover rendered without credit`);
        return null;
      }
      const record = /** @type {ImageCreditRecord} */ (parsed);
      if (coverKey(record.cover) !== key) {
        warn(`[image-credits] ${file}: cover ${record.cover} does not match the file name — cover rendered without credit`);
        return null;
      }
      if (record.source === IMAGE_CREDIT_INFERRED_SOURCE) {
        // The audit record is valid but intentionally carries no public credit.
        return null;
      }
      if (record.status !== 'ok') {
        warn(`[image-credits] ${file}: status "${record.status}" is not publishable — cover rendered without credit`);
        return null;
      }
      return deepFreeze(record);
    }
    return null;
  };

  return {
    get(cover) {
      try {
        const key = coverKey(cover);
        if (!key) return null;
        if (!cache.has(key)) cache.set(key, load(key));
        return cache.get(key) ?? null;
      } catch (error) {
        warn(`[image-credits] ${String(cover)}: ${errorMessage(error)} — cover rendered without credit`);
        return null;
      }
    },
  };
}

// ── Projections ────────────────────────────────────────────────────────────

/**
 * The URL the licence links to: the licence's own URL, the canonical URL of
 * its family, or — when Commons gives none (public domain, Swisstopo,
 * Copernicus) — the Commons file page, which states the terms.
 * @param {ImageCreditRecord} record
 */
function licenceHref(record) {
  const family = record.licence.family;
  return record.licence.url
    ?? (family === 'cc0' || family === 'no-known-restrictions' ? FAMILY_DEFAULT_LICENCE_URL[family] : null)
    ?? (isLicensedPhotoCredit(record) ? record.photo.pageUrl : record.commons.pageUrl);
}

/** @param {ImageCreditRecord} record @param {ImageCreditLocale} locale */
function licenceLabel(record, locale) {
  const family = record.licence.family;
  if (family === 'pd' || family === 'no-known-restrictions') return IMAGE_CREDIT_COPY[locale].licenceNames[family];
  return record.licence.name;
}

/** Whom the credit names: the requested attribution, else the author. @param {ImageCreditRecord} record */
function creditedName(record) {
  return record.attribution ?? record.author.name;
}

/** @param {ImageCreditRecord} record */
function isGeneratedRecord(record) {
  return record?.source === IMAGE_CREDIT_GENERATED_SOURCE;
}

/** @param {ImageCreditRecord | null | undefined} record */
function isLicensedPhotoCredit(record) {
  return record?.source === IMAGE_CREDIT_LICENSED_PHOTO_SOURCE;
}

/** @param {ImageCreditRecord} record @param {ImageCreditLocale} locale */
function photoProviderCopy(record, locale) {
  if (record?.photo?.provider === 'pexels') return IMAGE_CREDIT_COPY[locale].viaPexels;
  if (record?.photo?.provider === 'pixabay') return IMAGE_CREDIT_COPY[locale].viaPixabay;
  return IMAGE_CREDIT_COPY[locale].via;
}

/** @param {ImageCreditRecord | null | undefined} record */
function isInferredRecord(record) {
  return record?.source === IMAGE_CREDIT_INFERRED_SOURCE;
}

/**
 * Whether the credited name already names Wikimedia Commons — a credit line the
 * licensor wrote as «© Yann Forget / Wikimedia Commons». Shown verbatim (the
 * licence requires the requested line), so neither the credit text nor the
 * visible line adds Commons a second time.
 * @param {string | null} name
 */
function namesWikimediaCommons(name) {
  return typeof name === 'string' && /wikimedia commons/i.test(name);
}

/**
 * The ImageObject fields of a credited cover, to spread into `imageObjectLd`
 * after `url`, in place of the site defaults it would otherwise fill in.
 * The five fields Google's image-licence metadata documents, plus `isBasedOn`
 * (the source page) and, for a licensed photo, a machine-readable description
 * of the crop/resize modification.
 *
 *   creator           Person/Organization from the record, never the site,
 *                     Commons or the uploader; a known profile URL is also
 *                     emitted as its stable @id
 *   creditText        «{attribution ?? author} / Wikimedia Commons»
 *   copyrightNotice   the attribution when it is a «©» line, else «© {author}»;
 *                     CC0 / Public domain / No known copyright restrictions
 *   license           licence URL (file page when Commons gives none)
 *   acquireLicensePage the Commons file page
 *
 * @param {ImageCreditRecord} record
 * @returns {ImageCreditImageObjectFields}
 */
export function imageObjectCreditFields(record) {
  if (isInferredRecord(record)) return {};
  const pageUrl = isGeneratedRecord(record)
    ? record.generated.licenseUrl
    : isLicensedPhotoCredit(record) ? record.photo.pageUrl : record.commons.pageUrl;
  const authorName = record.author.name;
  const credited = creditedName(record) ?? UNKNOWN_AUTHOR_NAME;
  const family = record.licence.family;
  const fixedNotice = isGeneratedRecord(record)
    ? 'Generated media; provider terms apply.'
    : family === 'cc0' || family === 'pd' || family === 'no-known-restrictions'
    ? FAMILY_COPYRIGHT_NOTICE[family]
    : null;
  const attribution = record.attribution;
  const copyrightNotice = fixedNotice
    ?? (attribution && attribution.startsWith('©') ? attribution : `© ${authorName ?? credited}`);
  const fields = {
    creator: {
      '@type': record.author.type,
      // A verified profile URL is used as the canonical identity. Name-only
      // records receive a deterministic site-scoped id; otherwise every
      // repeated Commons credit is an anonymous Person/Organization node.
      '@id': imageCreatorId(record),
      name: authorName ?? UNKNOWN_AUTHOR_NAME,
      ...(authorName && record.author.url ? { url: record.author.url } : {}),
    },
    // An attribution the licensor already wrote as «… / Wikimedia Commons»
    // is not suffixed a second time.
    creditText: isGeneratedRecord(record)
      ? `${credited} (generated media)`
      : isLicensedPhotoCredit(record)
        ? `${credited} / ${record.photo.provider === 'pexels' ? 'Pexels' : record.photo.provider === 'pixabay' ? 'Pixabay' : 'Wikimedia Commons'}`
        : namesWikimediaCommons(credited) ? credited : `${credited} / Wikimedia Commons`,
    copyrightNotice,
    license: licenceHref(record),
    acquireLicensePage: pageUrl,
  };
  if (!isGeneratedRecord(record)) fields.isBasedOn = pageUrl;
  if (isLicensedPhotoCredit(record)) {
    fields.description = record.modified === 'cropped'
      ? 'Cropped and resized derivative of the licensed source.'
      : 'Resized derivative of the licensed source.';
  }
  return fields;
}

/**
 * Commons file title as a work title: without the file extension.
 * @param {string} title
 */
function workTitle(title) {
  return title.replace(/\.[A-Za-z0-9]{2,5}$/, '') || title;
}

/**
 * @param {ImageCreditSegment['kind']} kind
 * @param {string} text
 * @param {{ href?: string | null, isolate?: boolean, open?: string, close?: string }} [extra]
 * @returns {ImageCreditSegment}
 */
function segment(kind, text, extra = {}) {
  return {
    kind,
    text,
    href: extra.href ?? null,
    isolate: extra.isolate ?? false,
    open: extra.open ?? '',
    close: extra.close ?? '',
  };
}

/**
 * Whether a cover's credit is shown as a visible line. `false` for public
 * domain and CC0 when the record does not mark attribution as required (owner
 * decision 2026-10-05, module header); `true` for every other family. The
 * ImageObject fields do not depend on it.
 *
 * @param {ImageCreditRecord} record
 * @returns {boolean}
 */
export function hasVisibleImageCredit(record) {
  if (isInferredRecord(record)) return false;
  const licence = record?.licence;
  if (!licence) return true;
  return !(NO_VISIBLE_CREDIT_FAMILIES.has(String(licence.family)) && licence.attributionRequired !== true);
}

/**
 * The visible credit as ordered segments, for any renderer (static HTML, RSS,
 * React). `title` and `author` segments are names in any script and are meant
 * to be isolated (`<bdi>`); every `href` is an https URL.
 *
 *   it  Immagine di copertina: «{title}» di {author}, {licence}, tramite Wikimedia Commons ({ritagliata e ridimensionata | ridimensionata}).
 *   en  Cover image: “{title}” by {author}, {licence}, via Wikimedia Commons ({cropped and resized | resized}).
 *   de  Titelbild: „{title}“ von {author}, {licence}, via Wikimedia Commons ({zugeschnitten und skaliert | skaliert}).
 *   fr  Image de couverture : « {title} » par {author}, {licence}, via Wikimedia Commons ({recadrée et redimensionnée | redimensionnée}).
 *
 * With an attribution « di {author}» becomes «, {attribution}»; with an
 * unknown author it becomes «, autore sconosciuto». When the credited name
 * already names Wikimedia Commons («© Yann Forget / Wikimedia Commons»), the
 * «, tramite Wikimedia Commons» phrase is dropped: Commons is named once.
 * `null` when the record lacks what the line needs (title, https file page,
 * licence name), and for public domain and CC0, which get no visible line
 * (`hasVisibleImageCredit`).
 *
 * @param {ImageCreditRecord} record
 * @param {string} locale
 * @returns {ImageCreditParts | null}
 */
export function imageCreditParts(record, locale) {
  if (isInferredRecord(record)) return null;
  const loc = resolveLocale(locale);
  const copy = IMAGE_CREDIT_COPY[loc];
  const pageUrl = httpsUrlOrNull(isGeneratedRecord(record)
    ? record?.generated?.licenseUrl
    : isLicensedPhotoCredit(record) ? record?.photo?.pageUrl : record?.commons?.pageUrl);
  const title = isLicensedPhotoCredit(record) ? record?.photo?.title : record?.commons?.title;
  if (!pageUrl || !isNonEmptyString(title) || !isNonEmptyString(record?.licence?.name)) return null;
  if (!hasVisibleImageCredit(record)) return null;

  const credited = creditedName(record);
  const authorHref = record.author.name ? httpsUrlOrNull(record.author.url) : null;
  const modifiedNote = copy.modified[record.modified === 'cropped' ? 'cropped' : 'resized'];

  /** @type {ImageCreditSegment[]} */
  const raw = [
    segment('text', `${copy.label}${copy.labelSeparator}`),
    segment('title', workTitle(title), { href: pageUrl, isolate: true, open: copy.quoteOpen, close: copy.quoteClose }),
  ];
  if (record.attribution) {
    raw.push(segment('text', ', '), segment('author', record.attribution, { href: authorHref, isolate: true }));
  } else if (credited) {
    raw.push(segment('text', copy.by), segment('author', credited, { href: authorHref, isolate: true }));
  } else {
    raw.push(segment('text', `, ${copy.unknownAuthor}`));
  }
  const via = isGeneratedRecord(record)
    ? `, ${copy.generatedVia}`
    : isLicensedPhotoCredit(record)
      ? `, ${photoProviderCopy(record, loc)}`
      : namesWikimediaCommons(credited) ? '' : `, ${copy.via}`;
  raw.push(
    segment('text', ', '),
    segment('licence', licenceLabel(record, loc), { href: httpsUrlOrNull(licenceHref(record)) ?? pageUrl }),
    segment('text', `${via} (${modifiedNote}).`),
  );

  // Adjacent plain-text segments merged, so a renderer never has to.
  /** @type {ImageCreditSegment[]} */
  const segments = [];
  for (const part of raw) {
    const previous = segments[segments.length - 1];
    if (part.kind === 'text' && previous && previous.kind === 'text') {
      segments[segments.length - 1] = { ...previous, text: previous.text + part.text };
    } else {
      segments.push(part);
    }
  }
  const text = segments.map((part) => `${part.open}${part.text}${part.close}`).join('');
  return { locale: loc, segments, text };
}

const LINK_ATTRIBUTES = 'target="_blank" rel="noopener" class="underline underline-offset-2"';

/**
 * The visible credit for static HTML (article page, RSS `content:encoded`): a
 * `<footer>` placed at the end of the article. A `<footer>`, not a `<p>` or a
 * `<section>`: the speakable selector reads `article p`, the SPA recovers only
 * unclassed `<section>`s as body, the dist text audit strips `<footer>`, and
 * the contextual-link injector never writes inside it.
 *
 * Links open the Commons file page, the author profile and the licence with
 * `rel="noopener"` only — never `rel="license"` (it would put the PAGE under
 * the photo's licence) or `rel="author"` (the byline owns it). Names sit in
 * `<bdi>`, every value is escaped. Semantic colour tokens only.
 * Returns `''` when the record cannot produce a line or has none to show
 * (public domain, CC0).
 *
 * @param {ImageCreditRecord} record
 * @param {string} locale
 * @returns {string}
 */
export function renderImageCreditHtml(record, locale) {
  const parts = imageCreditParts(record, locale);
  if (!parts) return '';
  const inner = parts.segments.map((part) => {
    if (part.kind === 'text') return escapeMarkup(part.text);
    const label = part.isolate ? `<bdi>${escapeMarkup(part.text)}</bdi>` : escapeMarkup(part.text);
    const body = `${escapeMarkup(part.open)}${label}${escapeMarkup(part.close)}`;
    return part.href ? `<a href="${escapeMarkup(part.href)}" ${LINK_ATTRIBUTES}>${body}</a>` : body;
  }).join('');
  return `<footer class="ft-image-credit mt-8 text-sm text-subtle" data-image-credit="${escapeMarkup(record.source)}"><small>${inner}</small></footer>`;
}

/**
 * Media RSS children of an item's `<media:content>`: who to credit and under
 * which licence, because a feed reader shows the image away from the page that
 * carries the visible credit. `<media:credit>` is omitted for an unknown
 * author. Both elements are valid inside `<media:content>`
 * (https://www.rssboard.org/media-rss).
 *
 * @param {ImageCreditRecord} record
 * @param {string} locale
 * @returns {string}
 */
export function mediaRssCreditXml(record, locale) {
  if (isInferredRecord(record)) return '';
  const loc = resolveLocale(locale);
  const credited = creditedName(record);
  const credit = credited
    ? `<media:credit role="author" scheme="urn:ebu">${escapeMarkup(credited)}</media:credit>`
    : '';
  return `${credit}<media:license type="text/html" href="${escapeMarkup(licenceHref(record))}">${escapeMarkup(licenceLabel(record, loc))}</media:license>`;
}
