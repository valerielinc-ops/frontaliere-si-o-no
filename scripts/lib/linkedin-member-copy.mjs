/**
 * Pure builders for the personal-profile LinkedIn daily post.
 *
 * Rank/GA4/ledger I/O stays in scripts/post-to-linkedin-member.mjs. This module
 * owns what the member actually publishes: rotating Italian commentary, company
 * mention syntax, and the article-card payload (title / description / optional
 * thumbnail URN). Tests import these functions with fixtures — no LinkedIn
 * network, no GA4.
 *
 * LinkedIn Posts API does not scrape OG. A text-only `content.article` is why
 * a live post showed a card without an image; the thumbnail URN is assembled
 * here when the caller already uploaded one.
 */

import {
  CANTON_NAME_BY_CODE,
  stripDiacritics,
  stripHtml,
  stripLeadingSectionLabel,
  truncateBody,
} from './social-post-utils.mjs';
import { resolveCantonGroup } from './canton-url-slugs.mjs';
import { isGeneratedSocialCopyMode } from './social-copy-pack.mjs';
import {
  normalizeSwissCantonCode,
  normalizeSwissTargetLocationText,
  rescueSwissCityFromText,
  sameSwissLocalityLabel,
} from './target-swiss-locations.mjs';

/** LinkedIn hard-rejects commentary over 3000 chars; stay under it. */
export const COMMENTARY_MAX = 2900;

/** Article-card description is a preview, not the post body. */
export const ARTICLE_DESCRIPTION_MAX = 256;

const ORG_URN_PREFIX = 'urn:li:organization:';
const ORG_URN_RE = /^urn:li:organization:\d+$/;
const IMAGE_URN_RE = /^urn:li:image:\S+$/;

// «Social proof» e' un CONTEGGIO di visualizzazioni, non la parola.
//
// L'alternativa nuda `\bvisualizzazion[ie]?\b` toglieva la parola ovunque
// comparisse: un excerpt legittimo — «una feature di visualizzazione dati»,
// «la visualizzazione mobile della pagina» — usciva mutilato in silenzio, e
// il fail-soft del poster non aveva modo di accorgersene (follow-up #6450
// item 2). Le alternative qui sotto chiedono tutte un contesto di conteggio:
// una cifra prima, una cifra dopo, o il marcatore 📊 che questo sito emette
// solo davanti alle proprie metriche.
const VIEWS_SOCIAL_PROOF_RE = new RegExp(
  [
    // «30 visualizzazioni», «1.234 visualizzazioni il 3/4/2026»
    "\\d[\\d.'\\u00a0\\s]*\\s*visualizzazion[ie]?(?:\\s+il\\s+\\d{1,2}/\\d{1,2}/\\d{2,4})?\\.?",
    // «Visualizzazioni: 1.234», «visualizzazioni 30»
    "visualizzazion[ie]?\\s*[:=]?\\s*\\d[\\d.'\\u00a0]*",
    // Il marcatore, con o senza la parola attaccata.
    '📊\\s*(?:visualizzazion[ie]?)?',
  ].join('|'),
  'gi',
);

const ARTICLE_ANGLES = 7;
const JOB_ANGLES = 7;

/**
 * Calendar-day → template index. Consecutive YYYY-MM-DD values map to
 * consecutive indices, so two mornings never share a hook. The slug is not
 * part of the key: the same article/job posted on two days still rotates.
 *
 * @param {string} day YYYY-MM-DD
 * @param {number} modulus
 * @returns {number}
 */
export function editorialIndex(day, modulus) {
  const n = Math.max(1, Number(modulus) || 1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return 0;
  const utcDays = Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  return ((utcDays % n) + n) % n;
}

/**
 * LinkedIn mention when an organization URN is already on the record.
 * Without a URN the company stays searchable plaintext — member tokens with
 * only w_member_social cannot look companies up. Never throws.
 *
 * @param {string} name
 * @param {string} [orgUrn]
 * @returns {string}
 */
export function formatCompanyMention(name, orgUrn) {
  const n = String(name || '').trim();
  if (!n) return '';
  const urn = normalizeOrganizationUrn(orgUrn);
  return urn ? `@[${sanitizeMentionLabel(n)}](${urn})` : n;
}

/**
 * Rende un nome azienda sicuro dentro l'etichetta di `@[…](urn)`.
 *
 * L'etichetta e' delimitata da parentesi QUADRE, quindi sono `[` e `]` — non
 * le tonde — a poterla chiudere in anticipo e a rompere la mention: un nome
 * come "ACME [CH] AG" produrrebbe `@[ACME [CH](urn)` e il resto finirebbe
 * come testo. Le tonde di "ABC (Schweiz) AG", frequentissime sulle filiali
 * svizzere, stanno DENTRO l'etichetta e non la terminano: restano intatte,
 * perche' mutilare il nome legale di un datore per una paura non misurata
 * sarebbe un danno peggiore del rischio (follow-up #6450 item 1).
 *
 * Anche un a capo rompe la sintassi — il parser di LinkedIn non attraversa la
 * riga — quindi ogni spazio bianco collassa in uno solo.
 *
 * Il fail-soft del poster assorbe il 400 e salta il post del giorno: senza
 * questa normalizzazione un datore col nome sbagliato costerebbe una
 * pubblicazione senza lasciare traccia.
 *
 * @param {string} label
 * @returns {string}
 */
export function sanitizeMentionLabel(label) {
  return String(label || '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} raw
 * @returns {string} canonical organization URN or ''
 */
export function normalizeOrganizationUrn(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (ORG_URN_RE.test(s)) return s;
  if (/^\d+$/.test(s)) return `${ORG_URN_PREFIX}${s}`;
  return '';
}

/**
 * Drop site-traffic social proof ("30 visualizzazioni", the word itself).
 * Used on commentary inputs and on the article-card description so a polluted
 * excerpt cannot put pageviews on LinkedIn.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripViewCounts(text) {
  return String(text || '')
    .replace(VIEWS_SOCIAL_PROOF_RE, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Pull og:image / og:description (and name=description fallback) from HTML.
 * Attribute order is not assumed: some emitters write content= before property=.
 *
 * @param {string} html
 * @returns {{ ogImage: string, ogDescription: string }}
 */
export function extractOgFromHtml(html) {
  const src = String(html || '');
  const ogDescription =
    metaContent(src, 'og:description') || metaContent(src, 'description');
  return {
    ogImage: decodeEntities(metaContent(src, 'og:image')),
    ogDescription: decodeEntities(ogDescription),
  };
}

/**
 * Resolve a possibly-relative og:image against the page URL.
 *
 * @param {string} maybe
 * @param {string} base
 * @returns {string}
 */
export function resolveMaybeAbsoluteUrl(maybe, base) {
  const raw = String(maybe || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw, base).href;
  } catch {
    return raw;
  }
}

export function resolveJobCompany(job) {
  if (!job || typeof job !== 'object') return '';
  return String(job.hiringOrganization?.name || job.company || '').trim();
}

export function resolveOrganizationUrn(job) {
  if (!job || typeof job !== 'object') return '';
  return normalizeOrganizationUrn(
    job.linkedinOrgUrn || job.organizationUrn || job.hiringOrganization?.linkedinUrn,
  );
}

export function resolveMemberJobGeography(job) {
  const address = job?.jobLocation?.address;
  const country = firstAddressValue(address?.addressCountry, job?.addressCountry, job?.country);
  // Match the site's known-canton resolver: an explicit job canton wins over address fallback.
  const addressRegion = firstAddressValue(address?.addressRegion, job?.addressRegion);
  const declaredRegion = firstAddressValue(job?.canton, addressRegion);
  const reportedCanton = normalizeMemberRegion(declaredRegion.replace(/^canton\s+/i, ''));
  const foreign = country && !isSwissCountry(country);
  const canton = foreign ? '' : reportedCanton;
  const sourceLocality = firstAddressValue(address?.addressLocality, job?.addressLocality, job?.location);
  // Assembled records can carry display suffixes in either locality field.
  const location = normalizeMemberJobLocation(sourceLocality, reportedCanton, country, addressRegion);
  return { location, canton, country };
}

export function resolveJobLocation(job) {
  const { location, canton } = resolveMemberJobGeography(job);
  const cantonName = CANTON_NAME_BY_CODE[canton];
  if (!cantonName || [...mentionedCantons(location)].some(region => regionSupports(region, canton))) return location;
  const regionLabel = canton === 'BASILEA' || canton === 'APPENZELLO'
    ? cantonName
    : `Canton ${cantonName}`;
  return [location, regionLabel].filter(Boolean).join(', ');
}

export function resolveJobDescription(job) {
  if (!job || typeof job !== 'object') return '';
  const raw = job.descriptionByLocale?.it || job.description || '';
  return truncateBody(stripLeadingSectionLabel(stripHtml(String(raw))), 420);
}

/**
 * Article geo: explicit location wins, else a canton named in title/path.
 *
 * @param {{ title?: string, path?: string, location?: string }} pick
 * @returns {string}
 */
export function inferArticleLocation(pick = {}) {
  const explicit = String(pick.location || '').trim();
  if (explicit) return explicit;
  const matches = mentionedCantons(`${pick.title || ''} ${pick.path || ''}`);
  return matches.size === 1 ? CANTON_NAME_BY_CODE[[...matches][0]] : '';
}

/**
 * Article-card `content.article` object. Thumbnail only when a real image URN
 * is supplied — omitting it is fail-soft (title+description still go out).
 *
 * @param {{ source: string, title?: string, description?: string, thumbnail?: string }} opts
 * @returns {{ source: string, title: string, description?: string, thumbnail?: string }}
 */
export function buildArticleContent({ source, title, description, thumbnail } = {}) {
  const article = {
    source: String(source || ''),
    title: truncateBody(stripViewCounts(String(title || '')), 180),
  };
  const desc = stripViewCounts(String(description || ''));
  if (desc) article.description = truncateBody(desc, ARTICLE_DESCRIPTION_MAX);
  const thumb = String(thumbnail || '').trim();
  if (IMAGE_URN_RE.test(thumb)) article.thumbnail = thumb;
  return article;
}

/**
 * Full Posts API payload for a member article share.
 *
 * @param {{ author: string, commentary: string, article: object }} opts
 */
export function buildMemberPostPayload({ author, commentary, article } = {}) {
  return {
    author,
    commentary,
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    content: { article },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
}

/**
 * Multi-paragraph Italian commentary. `views` is accepted and discarded so a
 * caller that still has the GA4 number cannot leak it into the post.
 *
 * @param {object} opts
 * @returns {string}
 */
export function buildMemberCommentary(opts = {}) {
  const kind = opts.kind === 'job' ? 'job' : 'article';
  const title = stripViewCounts(String(opts.title || '').trim());
  const url = String(opts.url || '').trim();
  const day = String(opts.day || '');
  const country = String(opts.country || '').trim();
  const foreign = kind === 'job' && country && !isSwissCountry(country);
  const rawLocation = String(opts.location || '').trim();
  const reportedCanton = normalizeMemberRegion(opts.canton);
  const location = kind === 'job' ? normalizeMemberJobLocation(rawLocation, reportedCanton, country) : rawLocation;
  const canton = foreign ? '' : reportedCanton;
  const company = String(opts.company || '').trim();
  const companyMention = formatCompanyMention(company, opts.organizationUrn);
  const cantonName = Object.hasOwn(CANTON_NAME_BY_CODE, canton) ? CANTON_NAME_BY_CODE[canton] : '';
  const sourceExcerpt = stripViewCounts(String(opts.excerpt || '').trim());
  const swiss = hasSwissLocation(canton, location, country) ||
    (kind === 'article' && /\bsvizzer[aoe]\b/i.test(`${title} ${sourceExcerpt}`));
  const excerpt = sourceExcerpt || fallbackExcerpt(kind, { location, title, swiss });
  const hashtags = buildMemberHashtags({ kind, title, location, canton, company, swiss });
  const chosenCopy = resolveMemberSocialCopy(opts.socialCopy, { country, canton, location, swiss, title, excerpt: sourceExcerpt, kind });
  const generatedCopy = isGeneratedSocialCopyMode(chosenCopy?.copyMode) ? chosenCopy : null;
  const context = { excerpt, location, url, companyMention, swiss };
  const [templateBlocks, templateCta] = kind === 'job'
    ? JOB_TEMPLATES[editorialIndex(day, JOB_ANGLES)](context)
    : ARTICLE_TEMPLATES[editorialIndex(day, ARTICLE_ANGLES)](context);
  const firstLine = kind === 'job'
    ? [cantonName ? `Offerte di lavoro in ${cantonName}` : 'Offerte di lavoro', title, location].filter(Boolean).join(' · ')
    : title;

  const blocks = [
    generatedCopy?.hook,
    kind === 'job' && swiss ? 'Lavoro in Svizzera: requisiti e candidatura nella scheda.' : '',
    kind === 'article' && swiss
      ? 'Lavoro in Svizzera: approfondimento per frontalieri.' : '',
    ...templateBlocks,
  ];
  const cta = generatedCopy ? [generatedCopy.cta, url].filter(Boolean).join('\n') : templateCta;
  const reserved = [cta, hashtags].filter(Boolean).join('\n\n');
  const blocksRoom = COMMENTARY_MAX - reserved.length - (reserved ? 2 : 0);
  if (blocksRoom < 0) throw new RangeError('LinkedIn CTA and URL exceed the commentary budget');

  const lead = blocksRoom > 0 ? truncateBody(firstLine, blocksRoom) : '';
  const bodyRoom = blocksRoom - lead.length - (lead ? 2 : 0);
  const body = [...new Set(blocks.filter(block => block && block !== firstLine && block !== cta && block !== generatedCopy?.cta))].join('\n\n');
  return [lead, bodyRoom > 0 ? truncateBody(body, bodyRoom) : '', reserved].filter(Boolean).join('\n\n');
}

/**
 * @param {{ kind: string, title?: string, location?: string, canton?: string, company?: string, swiss?: boolean }} opts
 * @returns {string}
 */
export function buildMemberHashtags({ kind, title, location, canton, company, swiss = hasSwissLocation(canton, location) } = {}) {
  const tags = [];
  const push = (t) => {
    if (t && !tags.includes(t) && tags.length < 8) tags.push(t);
  };

  if (swiss) {
    push('#frontalieri');
    push('#lavoroinSvizzera');
  }
  if (kind === 'job') push('#offertedilavoro');

  const cantonName = Object.hasOwn(CANTON_NAME_BY_CODE, canton) ? CANTON_NAME_BY_CODE[canton] : '';
  if (cantonName) push(hashtagToken(cantonName));
  const city = firstLocationWord(location);
  if (city && city.toLowerCase() !== String(cantonName).toLowerCase()) {
    push(hashtagToken(city));
  }

  if (swiss) {
    push('#Svizzera');
    push('#Italia');
  }

  const hay = `${title || ''} ${company || ''}`;
  if (/\bimposta\b|\bfonte\b/i.test(hay)) push('#impostaallasfonte');
  if (/\birpef\b/i.test(hay)) push('#IRPEF');
  if (/\binfermier/i.test(hay)) push('#infermiere');
  if (/\btass/i.test(hay)) push('#tasse');

  return tags.join(' ');
}

// ── templates ────────────────────────────────────────────────

const ARTICLE_TEMPLATES = [
  ({ excerpt, location, url, swiss }) => [
    [excerpt, `${swiss ? 'Il dubbio classico dei frontalieri: lavoro in Svizzera e dichiarazione in Italia.' : 'Il punto di partenza per orientarsi tra le regole e le eccezioni.'} ${articleLocationNote(location)}`],
    `👉 Leggi la guida: ${url}`.trim(),
  ],
  ({ excerpt, location, url, swiss }) => [
    [excerpt, `${swiss ? 'Guida pratica per chi vive in Italia e lavora in Svizzera.' : 'Una guida pratica per leggere requisiti e passaggi.'} ${articleLocationNote(location)}`],
    `👉 Approfondisci: ${url}`.trim(),
  ],
  ({ excerpt, location, url }) => [
    [excerpt, `Il quadro per chi fa il transfrontaliero ogni giorno. ${articleLocationNote(location)}`],
    `👉 La guida completa: ${url}`.trim(),
  ],
  ({ excerpt, location, url }) => [
    [excerpt, `Prima della prossima scadenza, controlla come si applicano le regole al tuo caso. ${articleLocationNote(location)}`],
    `👉 ${url}`.trim(),
  ],
  ({ excerpt, location, url }) => [
    [excerpt, `Scritto per i frontalieri: linguaggio chiaro e casi concreti. ${articleLocationNote(location)}`],
    `👉 Leggi ora: ${url}`.trim(),
  ],
  ({ excerpt, location, url, swiss }) => [
    [excerpt, `${swiss ? 'Un chiarimento per chi si muove tra Italia e Svizzera.' : 'Un chiarimento su un dubbio ricorrente.'} ${articleLocationNote(location)}`],
    `👉 Leggi: ${url}`.trim(),
  ],
  ({ excerpt, location, url, swiss }) => [
    [excerpt, `${swiss ? 'Lavoro in Svizzera e regole italiane in un unico approfondimento.' : 'I riferimenti utili riuniti in un unico approfondimento.'} ${articleLocationNote(location)}`],
    `👉 ${url}`.trim(),
  ],
];

const JOB_TEMPLATES = [
  ({ excerpt, location, url, companyMention, swiss }) => [
    [jobCompanyLine(companyMention), location ? `📍 ${location}` : '', excerpt,
      swiss ? 'Offerta pensata anche per i frontalieri che cercano lavoro in Svizzera.' : 'Nella scheda trovi requisiti e contratto.'],
    `Candidati dalla scheda: requisiti, sede, contratto.\n👉 ${url}`.trim(),
  ],
  ({ excerpt, location, url, companyMention }) => [
    [jobCompanyLine(companyMention), excerpt, location ? `Sede: ${location}.` : 'La scheda riporta i dettagli della posizione.'],
    `Guarda l’annuncio completo e candidati.\n👉 ${url}`.trim(),
  ],
  ({ excerpt, location, url, companyMention }) => [
    [[companyMention, location].filter(Boolean).join(' · '), excerpt, 'La scheda riporta dettagli e modalità di candidatura.'],
    `👉 ${url}`.trim(),
  ],
  ({ excerpt, location, url, companyMention, swiss }) => [
    [jobCompanyLine(companyMention), location ? `Sede: ${location}` : '', excerpt,
      "La scheda contiene il testo completo dell'annuncio, senza riassunti."],
    `${swiss ? 'Se sei un frontaliere, ' : ''}apri la scheda: è il testo dell’annuncio, non un riassunto.\n👉 ${url}`.trim(),
  ],
  ({ excerpt, url, companyMention, swiss }) => [
    [companyMention ? `${companyMention} cerca profili per questa sede.` : '', excerpt,
      swiss ? 'Per chi già lavora in Svizzera o sta valutando il passo.' : 'Per chi sta valutando il prossimo passo professionale.'],
    `👉 Invia la candidatura: ${url}`.trim(),
  ],
  ({ excerpt, location, url, companyMention }) => [
    [location ? `Sede: ${location}` : '', jobCompanyLine(companyMention), excerpt,
      'Requisiti e come candidarsi sono nella scheda.'],
    `👉 ${url}`.trim(),
  ],
  ({ excerpt, url, companyMention, swiss }) => [
    [jobCompanyLine(companyMention), excerpt],
    `${swiss ? 'Condividi con chi fa il frontaliere o valuta il lavoro in Svizzera.' : 'Condividi con chi cerca questo ruolo.'}\n👉 Annuncio: ${url}`.trim(),
  ],
];

// ── internals ────────────────────────────────────────────────

const SWISS_COUNTRY = /^(?:ch|che|756|svizzera|schweiz|suisse|switzerland|svizra)$/;
const COUNTRY_MENTIONS = {
  IT: /\b(?:italia|italie|italy|italien)\b/,
  FR: /\b(?:francia|france|frankreich)\b/,
  DE: /\b(?:germania|allemagne|germany|deutschland)\b/,
  AT: /\b(?:austria|autriche|osterreich)\b/,
  LI: /\bliechtenstein\b/,
};

function isSwissCountry(country) {
  return SWISS_COUNTRY.test(normalizeSwissTargetLocationText(country));
}

function hasSwissLocation(canton, location, country = '') {
  if (country) return isSwissCountry(country);
  const parts = String(location || '').split(',').map(part => part.trim().replace(/^canton\s+/i, ''));
  return Boolean(normalizeMemberRegion(canton)) ||
    parts.some(part => isSwissCountry(part) || (part.length > 2 && normalizeMemberRegion(part)));
}

const CANTON_GROUP_ALIASES = new Map([
  ['basilea', 'BASILEA'], ['basel', 'BASILEA'], ['bale', 'BASILEA'],
  ['appenzello', 'APPENZELLO'], ['appenzell', 'APPENZELLO'],
]);

function normalizeMemberRegion(value) {
  return CANTON_GROUP_ALIASES.get(normalizeSwissTargetLocationText(value)) ||
    normalizeSwissCantonCode(value);
}

function regionSupports(proven, claimed) {
  return proven === claimed || resolveCantonGroup(proven) === claimed;
}

function firstAddressValue(...values) {
  return values.map(value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')
    .find(Boolean) || '';
}

// A locality such as Uri can also be foreign. Only inspect terminal,
// delimited markers, and keep the undecorated name as the source locality.
function normalizeMemberJobLocation(location, reportedCanton, country, addressRegion = '') {
  const foreign = country && !isSwissCountry(country);
  const confirmedAddressRegion = normalizeMemberRegion(addressRegion.replace(/^canton\s+/i, ''));
  let display = location;
  for (;;) {
    const [, head, trailing = '', parenthetical = ''] = /^(.*?)(?:,\s*([^,()]+)|\s*\(([^()]+)\))$/.exec(display) || [];
    if (!head?.trim()) return display;
    const marker = (trailing || parenthetical).trim();
    const explicitCanton = /^canton\s+/i.test(marker);
    const region = normalizeMemberRegion(marker.replace(/^canton\s+/i, ''));
    const removeCountry = isSwissCountry(marker) && Boolean(country || reportedCanton);
    const confirmed = region && (region === confirmedAddressRegion || region === reportedCanton ||
      (!foreign && reportedCanton && (regionSupports(reportedCanton, region) || regionSupports(region, reportedCanton))));
    const explicitCode = !foreign && reportedCanton && /^[A-Z]{2}$/.test(marker);
    const removeCanton = region && (explicitCanton || confirmed || explicitCode) && (foreign || reportedCanton);
    if (!removeCountry && !removeCanton) return display;
    display = head.trim();
  }
}

function mentionedCantons(text) {
  const words = normalizeSwissTargetLocationText(text).split(' ');
  const cantons = new Set();
  for (let start = 0; start < words.length; start++) {
    for (let count = Math.min(4, words.length - start); count >= 1; count--) {
      const phrase = words.slice(start, start + count).join(' ');
      if (phrase.length <= 2) continue;
      const canton = normalizeMemberRegion(phrase);
      if (!canton) continue;
      cantons.add(canton);
      start += count - 1;
      break;
    }
  }
  return cantons;
}

/** Discard unsupported claims before creating tracking or storing an exposure. */
export function resolveMemberSocialCopy(copy, {
  location = '', canton = '', country = '', kind = 'job', title = '', excerpt = '',
  swiss = hasSwissLocation(canton, location, country),
} = {}) {
  if (!isGeneratedSocialCopyMode(copy?.copyMode)) return copy;
  const cantonCode = normalizeMemberRegion(canton);
  const place = kind === 'job' ? normalizeMemberJobLocation(location, cantonCode, country) : location;
  const evidence = kind === 'article' ? `${title} ${excerpt} ${place}` : place;
  const provenCantons = kind === 'job' && cantonCode
    ? new Set([cantonCode])
    : mentionedCantons(evidence);
  if (cantonCode && kind === 'article') provenCantons.add(cantonCode);
  const evidenceText = normalizeSwissTargetLocationText(evidence);

  for (const block of [copy.hook, copy.cta]) {
    const text = String(block || '').replace(/\bFrontaliere Ticino\b/g, '');
    const folded = normalizeSwissTargetLocationText(text);
    if (/\b(?:svizzer[aoe]|switzerland|schweiz|suisse|svizra)\b/.test(folded) &&
      !(swiss || (kind === 'article' && /\bsvizzer[aoe]\b/.test(evidenceText)))) return null;
    if (Object.entries(COUNTRY_MENTIONS).some(([code, pattern]) =>
      pattern.test(folded) && String(country).trim().toUpperCase() !== code && !pattern.test(evidenceText))) return null;
    if ([...mentionedCantons(text)].some(claimed =>
      (kind === 'job' && country && !isSwissCountry(country)) ||
      ![...provenCantons].some(proven => regionSupports(proven, claimed)))) return null;

    const locality = rescueSwissCityFromText(text, { foreignContext: true });
    const normalizedLocality = normalizeSwissTargetLocationText(locality);
    if (normalizedLocality && kind === 'job' && country && !isSwissCountry(country)) return null;
    if (normalizedLocality && !normalizeMemberRegion(locality) &&
      !(` ${evidenceText} `).includes(` ${normalizedLocality} `) &&
      !(place && sameSwissLocalityLabel(place, locality, cantonCode))) return null;
  }
  return copy;
}

function articleLocationNote(location) {
  return location ? `Il quadro per chi cerca informazioni su ${location}.` : '';
}

function jobCompanyLine(companyMention) {
  return companyMention ? `Azienda: ${companyMention}` : '';
}

function fallbackExcerpt(kind, { location, title, swiss }) {
  if (kind === 'job') {
    const market = swiss ? ' in Svizzera' : '';
    const place = location ? ` (${location})` : '';
    return `Annuncio di lavoro${market}${place}. Dettagli, sede e candidatura nella scheda.`;
  }
  return [title ? `Tema: ${title}.` : '', articleLocationNote(location), 'Leggi l’approfondimento.'].filter(Boolean).join(' ');
}

function hashtagToken(word) {
  const s = stripDiacritics(String(word || '')).replace(/[^a-zA-Z0-9]/g, '');
  return s ? `#${s}` : '';
}

function firstLocationWord(location) {
  const raw = String(location || '').trim();
  if (!raw) return '';
  return raw.split(/[\s,]+/).find((w) => w && !/^canton$/i.test(w)) || '';
}

function metaContent(html, name) {
  const re = /<meta\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = parseAttrs(m[0]);
    const key = String(attrs.property || attrs.name || '').toLowerCase();
    if (key === String(name).toLowerCase()) return String(attrs.content || '').trim();
  }
  return '';
}

function parseAttrs(tag) {
  const attrs = {};
  // Static page minification removes quotes from safe values (for example,
  // `property=og:image`). HTML permits unquoted attribute values, so accept
  // them alongside single- and double-quoted values.
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let a;
  while ((a = attrRe.exec(tag))) {
    attrs[String(a[1] || '').toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
  }
  return attrs;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}
