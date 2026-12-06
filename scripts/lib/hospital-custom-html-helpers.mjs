#!/usr/bin/env node
/**
 * Tiny shared helpers used by the custom-HTML hospital parsers
 * (CSVP Poschiavo, CS Bregaglia, CSVM Val Müstair, OSCAM Castelrotto, …).
 *
 * Each of these hospitals has a unique career-page layout with no shared
 * platform — but the boilerplate (HTML entity decoding, polite fetch with
 * timeout, category/employmentType heuristics for healthcare titles) is the
 * same. Keep this module DRY and importable from any hospital-specific parser.
 */

import { fetchWithRetry, RETRYABLE_STATUS, WAF_IP_BLOCK_STATUS, isConnectionLevelFetchError } from './transient-fetch.mjs';
import { fetchHtmlViaJinaWithRetry, rescueHtmlIfChallenged } from './jina-proxy.mjs';

export const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  uuml: 'ü', ouml: 'ö', auml: 'ä', Uuml: 'Ü', Ouml: 'Ö', Auml: 'Ä',
  szlig: 'ß',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë',
  Eacute: 'É', Egrave: 'È', Ecirc: 'Ê',
  agrave: 'à', acirc: 'â', aacute: 'á', aring: 'å', atilde: 'ã',
  iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï',
  oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û',
  ccedil: 'ç', Ccedil: 'Ç', oelig: 'œ', OElig: 'Œ', aelig: 'æ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  hellip: '…', ndash: '–', mdash: '—', middot: '·', laquo: '«', raquo: '»',
  copy: '©', reg: '®', deg: '°',
};

export function decodeEntities(s = '') {
  return String(s || '')
    .replace(/&([a-zA-Z]+);/g, (m, n) => Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, n) ? NAMED_ENTITIES[n] : m)
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

/**
 * Extract PDF links from a server-rendered HTML listing and resolve them
 * against the page URL. WordPress/Weebly sources vary in harmless ways here:
 * single vs double quotes, relative vs absolute paths, and download query
 * parameters. Keeping this shape in one helper prevents each PDF crawler from
 * silently drifting to a narrower selector.
 *
 * The path (not the complete URL) must end in .pdf; a query-only value such
 * as /download?file=role.pdf is not a PDF resource and must not reach the
 * downloader. Non-HTTP schemes are excluded before any caller fetches them.
 *
 * @param {string} html
 * @param {string|URL} baseUrl
 * @returns {Array<{href: string, filename: string}>}
 */
export function extractPdfLinks(html = '', baseUrl = '') {
  if (!html || typeof html !== 'string' || !baseUrl) return [];

  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const links = [];
  // Limit extraction to real anchor start tags and consume full attributes,
  // so data-href, aria-href, and text inside another attribute cannot
  // impersonate the actual href.
  const anchorRe = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const attributeRe = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let anchorMatch;
  while ((anchorMatch = anchorRe.exec(html)) !== null) {
    let hrefMatch = null;
    let attributeMatch;
    attributeRe.lastIndex = 0;
    while ((attributeMatch = attributeRe.exec(anchorMatch[0])) !== null) {
      if (attributeMatch[1].toLowerCase() !== 'href') continue;
      hrefMatch = attributeMatch;
      break;
    }
    if (!hrefMatch) continue;
    const quotedHref = hrefMatch[2] ?? hrefMatch[3];
    if (quotedHref === undefined) continue;

    let rawHref;
    try {
      rawHref = decodeEntities(quotedHref).trim();
    } catch {
      // A malformed entity invalidates this candidate, not the whole listing.
      continue;
    }
    if (!rawHref) continue;

    let url;
    try {
      url = new URL(rawHref, base);
    } catch {
      continue;
    }
    if (!/^https?:$/i.test(url.protocol) || /\.pdf$/i.test(url.pathname) === false) continue;

    const pathFilename = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
    let filename;
    try {
      filename = decodeURIComponent(pathFilename);
    } catch {
      // Keep a malformed escape visible to the caller instead of turning a
      // single bad link into a crawler-wide URIError.
      filename = pathFilename;
    }
    if (!filename) continue;

    links.push({ href: url.href, filename });
  }
  return links;
}

/**
 * Parse a "DD.MM.YYYY" (or single-digit "D.M.YYYY") Swiss short date into
 * ISO "YYYY-MM-DD". Returns '' if the input doesn't match. Shared home for
 * a construct several hospital/institutional parsers need independently
 * (RHNE, Croix-Rouge fribourgeoise, …) — kept here instead of copy-pasted
 * per-parser so the format drifts in exactly one place.
 */
export function parseSwissShortDate(raw = '') {
  const m = String(raw || '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return '';
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

export function normalize(s = '') {
  return String(s || '').trim().toLowerCase();
}

export function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function htmlToText(html = '') {
  const stripped = decodeEntities(
    String(html || '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      // Convert each list item into a line-start bullet so the list structure
      // survives the tag strip. Without the `• ` marker, `<li>` items collapse
      // into newline-separated prose that the parser-quality audit's
      // `hasStructuredContent` check (looks for `<li>` OR `^[-•*]` OR `^\d.`)
      // can no longer detect as a list — the Spital-STS-class "10/10 flat"
      // regression. The bullet also survives a later `normalizeSpace()` collapse
      // as an inline `• `, which `normalizeDescriptionBullets` re-expands.
      .replace(/<li\b[^>]*>/gi, '\n• ')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/ {2,}/g, ' '),
  ).trim();
  return stripInlineJsCode(stripped);
}

/**
 * Some ATS pages (SAP SF, Stripe Freeform forms) inline JavaScript widget
 * code OR a trailing stylesheet right inside the description container, NOT
 * wrapped in `<script>`/`<style>` tags — typically a job-share/email widget
 * or a CSS theme dump (SuccessFactors CSB appends `.Job.benefits{display:flex}…`
 * as plain text, sometimes when `readPropertyBlock` truncates the opening
 * `<style>` tag so the `<style>…</style>` stripper above can't reach it).
 * Both always appear at the bottom, after real content — truncate at the
 * first such signature.
 */
export function stripInlineJsCode(text = '') {
  if (!text) return text;
  // Each probe matches the *start* of a leaked code/style block. Truncate at
  // the earliest match so a JS widget followed by a CSS dump (or vice-versa)
  // is removed in full.
  const probes = [
    // Inline JS: `function NAME(...)`, `$(`, `jQuery(`, CDATA. Anchored against
    // a newline to avoid mid-sentence false positives like "the function `x()`".
    /(?:\n|^)\s*(?:\/\/\s*<!\[CDATA\[|\$\(|jQuery\(|function\s+\w*\s*\(|\(function\s*\()/,
    // Orphan `var X = window.` / `var X = document.` declarations.
    /(?:\n|^)\s*var\s+\w+\s*=\s*(?:window|document|new\s+Object|\{)/,
    // Bare DOM/BOM-API calls leaked WITHOUT a `function(`/`$(`/`jQuery(`/`var X=`
    // wrapper — e.g. a SuccessFactors job-share widget that inlines
    // `document.getElementById(…)`, `window.location = …`, `.addEventListener('click', …)`
    // or `new Array(…)` as plain text. The deploy gate (validate-jobs-quality.mjs
    // CODE_PATTERNS) flags each of these independently of any wrapper, so the
    // stripper must too: a wrapper-less JS leak otherwise survives stripping yet
    // trips the gate → permanent CI fail / deploy blocked (#1765). Mirrors the
    // gate's DOM-API / window-API / addEventListener / JS-constructor patterns.
    /(?:\n|^|\s)(?:document\.(?:getElementById|querySelector|cookie|write)\b|window\.(?:location|addEventListener|onload)\b|\.addEventListener\s*\(\s*['"]|new\s+(?:Array|Object|Map|Set)\s*\()/,
    // Inline CSS: a class/id rule block carrying a real declaration, optionally
    // preceded by a `/* … */` build marker. Selector must start with `.`/`#`
    // so prose like "version 2.0 {note}" can't trip it.
    /(?:\n|^|\s)(?:\/\*[^*]{0,80}\*\/\s*)?[.#][\w-][\w.\-,#:>[\]='"\s]*?\{[^{}]{0,300}?(?:display|background(?:-image)?|margin|padding|grid(?:-\w+)?|flex(?:-\w+)?|width|height|font(?:-\w+)?|color|border|filter)\s*:[^{}]*\}/i,
  ];
  let cut = -1;
  for (const re of probes) {
    const m = text.match(re);
    if (m && m.index > 0 && (cut === -1 || m.index < cut)) cut = m.index;
  }
  return cut > 0 ? text.slice(0, cut).trimEnd() : text;
}

export async function fetchHtml(
  url,
  {
    timeoutMs,
    includeStatus = false,
    accept = 'text/html,application/xhtml+xml,application/xml,application/rss+xml,*/*',
  } = {},
) {
  const t = timeoutMs || Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  try {
    const response = await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), t);
      try {
        const res = await fetch(url, {
          headers: { Accept: accept, 'User-Agent': USER_AGENT },
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} from ${url}`);
          err.status = res.status;
          err.retryable = RETRYABLE_STATUS.has(res.status);
          throw err;
        }
        return { status: res.status, body: await res.text() };
      } finally {
        clearTimeout(timer);
      }
    }, { label: `hospital-custom-html ${url}` });
    // 200-but-challenge (IP-reputation WAF served a challenge on a 200) → Jina.
    const body = await rescueHtmlIfChallenged(response.body, url, { timeoutMs: t });
    return includeStatus
      ? { status: body === response.body ? response.status : 200, body }
      : body;
  } catch (err) {
    // The plain retries above all hit a connection-level `fetch failed`: the
    // GitHub runner's datacenter egress intermittently can't reach an otherwise
    // healthy site (~1-3% of fetches per wave; verified — the same sites return
    // 200 from a clean IP). Rather than give up (or keep retrying the same flaky
    // egress), fetch this once through the Jina Reader proxy: a reliable egress +
    // real browser that returns the page's raw HTML, so the parsers are
    // unchanged and the data IS collected. Two cases route to the proxy: (a)
    // connection-level failures (no HTTP response received), and (b) an
    // IP-reputation WAF hard status (403/406/415/451, WAF_IP_BLOCK_STATUS) — the
    // server DID respond but with an anti-bot fence keyed on the datacenter
    // egress IP, which Jina's clean IP clears (#2025). Genuine 4xx (404/410 gone,
    // 401 auth) are NOT in the set and still propagate; if Jina also fails it
    // returns null → the original error re-throws, so a real break is unchanged.
    // (Parse errors are real and still propagate.)
    if (isConnectionLevelFetchError(err) || WAF_IP_BLOCK_STATUS.has(err?.status)) {
      // Retry the proxy: Jina's egress IP can be transiently 429'd or WAF-blocked
      // (200 challenge/empty body) — a retry lands on a different Jina IP and
      // usually succeeds. Returns null on exhaustion → safe-fail by re-throwing
      // the original error (dataset preserved). Body validation + original-error
      // preservation live in the shared helper.
      const html = await fetchHtmlViaJinaWithRetry(url, { timeoutMs: t });
      if (html != null) return includeStatus ? { status: 200, body: html } : html;
    }
    throw err;
  }
}

// Void elements never have a matching close tag. A caller that pipes the
// match straight into `extractBalancedTagBlock` (which walks open/close
// pairs) will never see depth reach 0 against one of these — it falls back
// to raw-slicing up to `scanCap`, silently swallowing whatever markup
// follows (seen live: `<meta itemprop="description" content="...">` in
// `<head>` matched before the real `<div itemprop="description">`, so the
// walker slurped the next `<script>` block whole — #3721).
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/**
 * Locate an HTML element's opening tag by a literal attribute/value snippet
 * (e.g. `itemprop="description"` or `data-careersite-propertyid="description"`)
 * and return `{ tagName, attrs, rest }` — `rest` is everything immediately
 * after the opening tag's `>`. Returns `null` if not found. Caller decides
 * how to read the value; for long/nested fields use `extractBalancedTagBlock`
 * below instead of a naive `[\s\S]*?</tag>` scan.
 *
 * Pass `{ skipVoidTags: true }` when the result feeds `extractBalancedTagBlock`
 * — void elements (`<meta>` etc.) can match the attribute but have no body/
 * close tag, so the first candidate is skipped in favor of the next real
 * container match. Default stays `false` for callers (e.g. schema.org
 * microdata readers) that intentionally want `<meta content="...">` values.
 */
export function locateTagByAttribute(html, attrMatcher, { skipVoidTags = false } = {}) {
  const openRe = new RegExp(`<(\\w+)((?:(?!>)[\\s\\S])*?\\b${attrMatcher}(?:(?!>)[\\s\\S])*?)>`, skipVoidTags ? 'gi' : 'i');
  if (!skipVoidTags) {
    const m = openRe.exec(html);
    if (!m) return null;
    return { tagName: m[1], attrs: m[2], rest: html.slice(m.index + m[0].length) };
  }
  let m;
  while ((m = openRe.exec(html)) !== null) {
    if (VOID_TAGS.has(m[1].toLowerCase())) continue;
    return { tagName: m[1], attrs: m[2], rest: html.slice(m.index + m[0].length) };
  }
  return null;
}

/**
 * Given HTML immediately following an element's opening tag (as returned by
 * `locateTagByAttribute`'s `rest`), return the raw inner HTML up to that
 * SAME tag's true matching close tag — not just the first `</tag>`
 * encountered. Long fields (job description blocks in SuccessFactors CSB /
 * Jobs2Web templates, etc.) wrap many nested same-name tags
 * (`<span>`/`<p>` …), so a naive non-greedy regex stops at the first inner
 * close tag and silently truncates to a fraction of the real content — this
 * walks nesting depth instead. The scan window is capped defensively in
 * case the close tag is never found.
 */
export function extractBalancedTagBlockWithStatus(rest, tagName, scanCap = 20000) {
  const scoped = String(rest || '').slice(0, scanCap);
  const tagRe = new RegExp(`<(/?)${tagName}\\b[^>]*>`, 'gi');
  let depth = 1;
  let end = scoped.length;
  let complete = false;
  let tagMatch;
  while ((tagMatch = tagRe.exec(scoped)) !== null) {
    if (tagMatch[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        end = tagMatch.index;
        complete = true;
        break;
      }
    } else {
      depth += 1;
    }
  }
  return { html: scoped.slice(0, end), complete };
}

export function extractBalancedTagBlock(rest, tagName, scanCap = 20000) {
  return extractBalancedTagBlockWithStatus(rest, tagName, scanCap).html;
}

/**
 * Healthcare-tuned category detector. Default = "Sanità / Ospedali" because
 * most jobs at a hospital are clinical.
 *
 * @param {string} [text]
 * @param {string} [fallback] — catch-all category when no keyword matches.
 *   Defaults to 'Sanità / Ospedali' (correct for genuine hospital/clinic
 *   tenants). Non-healthcare employers reusing this detector via the shared
 *   SuccessFactors CSB factory can override the catch-all only — the 3
 *   clinical-keyword matches above stay hardcoded, since a job that genuinely
 *   reads as clinical should stay "Sanità / Ospedali" regardless of employer.
 */
export function detectHealthcareCategory(text = '', fallback = 'Sanità / Ospedali') {
  const t = normalize(text);
  if (/pfleg|infirm|cure|soin|aide.soignant|asa|asse|fage|spitex|nachtwache|geburts|hebamme|levatrice|ostetric/.test(t)) return 'Sanità / Ospedali';
  if (/arzt|ärztin|oberarzt|chefarzt|leitend|medizin|medic|chirurg|anästhes|onkolog|kardiolog|neurolog|pädiatr|gynäk|psichiatr|geriatr|m[ée]decin/.test(t)) return 'Sanità / Ospedali';
  if (/\blabor|biomedizin|analyse|radiolog|röntgen|mtra|mrt|physiother|ergo|logopäd|fisioterap|riabilit|rehabilit|apothek|farmac|farmacist/.test(t)) return 'Sanità / Ospedali';
  if (/techni|haustechni|facility|wartung|maintenan|manutenz|impianti/.test(t)) return 'Tecnica';
  if (/it\b|informatik|software|develop|programm|system|applikation/.test(t)) return 'IT';
  if (/admin|sekret|segret|buchhalt|sachbearbeit|finanz|controll|account|compta|amministra/.test(t)) return 'Amministrazione';
  if (/hr|human|personal|talent|recruit|rh\b|ressources humaines|risorse umane/.test(t)) return 'Risorse Umane';
  if (/küche|koch|gastro|hauswirt|reinig|hotellerie|cuisine|restauration|cucina|cuoco|ristoraz/.test(t)) return 'Ospitalità';
  if (/logist|magazz|lager|einkauf|transport|approvvig/.test(t)) return 'Logistica';
  if (/market|kommunik|communic|comunicaz/.test(t)) return 'Marketing';
  if (/\b(lernend|praktik|ausbildung|apprenti|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|tirocin|formaz)/.test(t)) return 'Formazione';
  return fallback;
}

export function detectHealthcareExperienceLevel(text = '') {
  const t = normalize(text);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|tirocin|werkstudent)/.test(t)) return 'intern';
  if (/junior|jr|assistent|assistant/.test(t)) return 'junior';
  if (/senior|sr|lead|head|director|dirett|chef|verantwort|leiter|leitend|stationsleitung|oberarzt|chefarzt|primario|responsable|cadre|responsabile/.test(t)) return 'senior';
  return 'mid';
}

/**
 * Heuristic employment-type detector.
 *   Recognises percentages ("80%", "60-100%"), German keywords (Vollzeit/Teilzeit),
 *   French (temps plein/partiel) and Italian (tempo pieno/parziale).
 */
export function detectHealthcareEmploymentType(text = '', workload = '') {
  const t = normalize(`${text || ''} ${workload || ''}`);
  if (!t) return 'OTHER';
  const pct = t.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || t.match(/(\d{2,3})\s*%/);
  if (pct) {
    const maxPct = pct[2] ? parseInt(pct[2], 10) : parseInt(pct[1], 10);
    if (maxPct < 90) return 'PART_TIME';
    if (maxPct >= 90) return 'FULL_TIME';
  }
  if (/vollzeit|temps plein|tempo pieno|full.time/.test(t)) return 'FULL_TIME';
  if (/teilzeit|temps partiel|tempo parziale|part.time/.test(t)) return 'PART_TIME';
  return 'OTHER';
}
