#!/usr/bin/env node
/**
 * ADUS Klinik Dielsdorf — Teamtailor ATS via public RSS feed.
 *
 * Source:
 *   - Career site: https://karriere.adus-klinik.ch/jobs
 *   - RSS feed:    https://karriere.adus-klinik.ch/jobs.rss
 *   - Detail:      https://karriere.adus-klinik.ch/jobs/{id}-{slug}
 *
 * The ADUS Klinik is a privately held Belegarztspital (consultant-physician
 * hospital) in Dielsdorf (ZH, 8157), part of the Epiona Gruppe since 2025.
 * Specialisation: elective orthopedic surgery (~2'000 ops/year). The
 * Teamtailor career site serves a clean RSS feed with full JobPosting
 * descriptions (HTML) plus `<tt:locations>` blocks carrying zip / city /
 * canton — no JS rendering needed.
 *
 * Re-discovery note (2026-05-20): batch-21 originally probed
 * `adus-medica.ch` (NXDOMAIN). The clinic actually lives at
 * `adus-klinik.ch` (legal entity Adus-Medica AG); career site at
 * `karriere.adus-klinik.ch`.
 */
import { createHash } from 'node:crypto';
import { sourceRssPostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

export const ADUS_KLINIK_KEY = 'adus-klinik';
export const ADUS_KLINIK_COMPANY_NAME = 'ADUS Klinik';
export const ADUS_KLINIK_COMPANY_DOMAIN = 'adus-klinik.ch';

const RSS_URL = 'https://karriere.adus-klinik.ch/jobs.rss';
const CAREER_URL = 'https://karriere.adus-klinik.ch/jobs';
const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

const DEFAULT_CITY = 'Dielsdorf';
const DEFAULT_CANTON = 'ZH';
const DEFAULT_POSTAL = '8157';

function normalize(s = '') {
  return String(s || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function decodeEntities(s = '') {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 10)));
}

/* ── Company matchers ─────────────────────────────────────── */

export function isAdusKlinikJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === ADUS_KLINIK_KEY ||
    /^adus(-|$)/.test(key) ||
    /adus-medica/.test(key) ||
    company.includes('adus') ||
    url.includes('adus-klinik.ch') ||
    url.includes('karriere.adus-klinik.ch')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'adus-klinik.ch' || host.endsWith('.adus-klinik.ch')) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Category / employment helpers ────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(pflege|fage|fa-?gesundheit|gesundheits|pfleger|krankenschwester|krankenpfleger|fachfrau|fachmann|efz|efa|anaesth|anästh)/.test(t)) return 'Sanità';
  if (/\b(arzt|aerztin|ärztin|medizin|physiotherap|ergotherap|psychotherap|facharzt)/.test(t)) return 'Sanità';
  if (/\b(therapeut|therapie|logoped)/.test(t)) return 'Sanità';
  if (/\b(verwalt|admin|sekretär|empfang|bookkeep|buchhalt|hr|personal)/.test(t)) return 'Amministrazione';
  if (/\b(it|edv|netzwerk|system|software)/.test(t)) return 'IT';
  if (/\b(techni|haustech|handwerk)/.test(t)) return 'Tecnica';
  if (/\b(lehrling|lernend|apprenti|praktik|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'Formazione';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(lehrling|lernend|apprenti|praktik|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|trainee|aushilfe)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|chef|leiter|leitend|head|director|responsab|expert)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  const pctMatch = t.match(/(\d{2,3})\s*[-–]\s*\d{2,3}\s*%/) || t.match(/(\d{2,3})\s*%/);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    if (pct >= 90) return 'FULL_TIME';
    if (pct > 0) return 'PART_TIME';
  }
  if (/\b(part.?time|teilzeit)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit)/.test(t)) return 'FULL_TIME';
  if (/\b(praktik|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|lehrling|lernend)/.test(t)) return 'INTERN';
  if (/\b(stundenlohn|aushilfe|befristet)/.test(t)) return 'CONTRACTOR';
  return 'OTHER';
}

/* ── RSS parsing ──────────────────────────────────────────── */

function parseRssItems(xml = '') {
  const items = [];
  const itemRe = /<item[\s>]([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const get = (tag) => {
      const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
      const mm = block.match(re);
      if (!mm) return '';
      let v = mm[1].trim();
      // strip CDATA
      const cdata = v.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
      if (cdata) v = cdata[1];
      return v;
    };
    const item = {
      title: decodeEntities(get('title')),
      description: decodeEntities(get('description')),
      link: decodeEntities(get('link')),
      pubDate: get('pubDate'),
      guid: get('guid'),
    };
    // tt:location nested block
    const locBlock = block.match(/<tt:locations>([\s\S]*?)<\/tt:locations>/i);
    if (locBlock) {
      const inner = locBlock[1];
      item.locationName = decodeEntities((inner.match(/<tt:name>([\s\S]*?)<\/tt:name>/i) || [])[1] || '').trim();
      item.locationCity = decodeEntities((inner.match(/<tt:city>([\s\S]*?)<\/tt:city>/i) || [])[1] || '').trim();
      item.locationZip = decodeEntities((inner.match(/<tt:zip>([\s\S]*?)<\/tt:zip>/i) || [])[1] || '').trim();
      item.locationCountry = decodeEntities((inner.match(/<tt:country>([\s\S]*?)<\/tt:country>/i) || [])[1] || '').trim();
      item.locationAddress = decodeEntities((inner.match(/<tt:address>([\s\S]*?)<\/tt:address>/i) || [])[1] || '').trim();
    }
    items.push(item);
  }
  return items;
}

async function fetchText(url) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml,application/xml,text/xml,*/*' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strict read for the zero proof: no redirect, only a full 200, and the final
 * URL is the requested one. A page the tenant did not answer in full proves
 * nothing.
 */
async function fetchProofPage(url, accept) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: accept },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${url}`);
  if (res.url && res.url !== url) throw new Error(`Unexpected response URL ${res.url} for ${url}`);
  return res.text();
}

/**
 * The tenant's own statement of zero. A feed with no `<item>` is not enough
 * (an empty channel is also what a failed render looks like), so the zero is
 * admitted only when BOTH say it:
 *   - the RSS document is complete, is the channel of this career site and has
 *     no item;
 *   - the public career page is complete, is the ADUS Klinik site, shows the
 *     "Offene Stellen" listing with Teamtailor's empty-state heading and
 *     links no vacancy of the tenant.
 * Anything else (a partial page, another heading, a vacancy link next to the
 * message) is unproven: the caller keeps the stored slice.
 */
export function isProvenEmptyAdusBoard({ rssXml = '', careerHtml = '' } = {}) {
  const feed = String(rssXml);
  const careerUrlRe = CAREER_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?<rss\b[^>]*>\s*<channel>/i.test(feed)
    || !/<\/channel>\s*<\/rss>\s*$/i.test(feed)
    // Any item start tag, self-closing `<item/>` included, contradicts the zero.
    || /<item(?![\w:.-])/i.test(feed)
    || !new RegExp(`<channel>[\\s\\S]*?<link>${careerUrlRe}</link>`, 'i').test(feed)) {
    return false;
  }
  const page = String(careerHtml);
  if (!/<\/body>\s*<\/html>\s*$/i.test(page)) return false;
  const visible = page
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const title = normalizeSpace(decodeEntities((visible.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || ''));
  if (!/\bADUS Klinik\b/i.test(title)) return false;
  const headings = [...visible.matchAll(/<h([13])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => [m[1], normalizeSpace(decodeEntities(m[2].replace(/<[^>]+>/g, ' ')))]);
  if (!headings.some(([level, text]) => level === '1' && text === 'Offene Stellen')
    || headings.filter(([level, text]) => level === '3' && text === 'Gerade keine offenen Stellen').length !== 1) {
    return false;
  }
  // A vacancy of this tenant is linked as /jobs/<id>-<slug>, in any href form
  // (absolute, root-relative, relative). Resolve every link against the career
  // page URL before looking at its path: any such link contradicts the message.
  const base = new URL(CAREER_URL);
  for (const match of visible.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    let target;
    try {
      target = new URL(decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim(), base);
    } catch {
      continue;
    }
    if (target.hostname === base.hostname && /^\/jobs\/\d+/.test(target.pathname)) return false;
  }
  return true;
}

/* ── ParsedJob builder ────────────────────────────────────── */

function buildParsedJob(item) {
  const title = normalizeSpace(item.title || '');
  if (!title || title.length < 3) return null;

  const descText = stripHtml(item.description || '');
  const sourceLang = detectLang(descText || title, 'de');
  const city = item.locationCity || DEFAULT_CITY;
  const zip = (item.locationZip && /^\d{4}$/.test(item.locationZip)) ? item.locationZip : DEFAULT_POSTAL;
  const country = item.locationCountry && /switzerland|schweiz|suisse|svizzera/i.test(item.locationCountry) ? 'CH' : 'CH';

  // Country gate — skip non-CH listings
  if (item.locationCountry && country !== 'CH') return null;

  const publicUrl = item.link || '';
  if (!publicUrl) return null;
  const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
  const jobSlug = slugify(`${title} ${ADUS_KLINIK_KEY} ${city}`);

  // Only the posting's own text (issue 5253): no "<title> — Stelle bei der
  // ADUS Klinik …" line and clinic paragraph in place of a short feed body. A
  // body under the common 50-word floor gives no description (the shared
  // pipeline's thin-source path).
  const desc = meetsSourceBodyFloor(descText) ? descText : '';

  return {
    id: `adus-klinik-${urlHash}`,
    slug: jobSlug,
    slugByLocale: { [sourceLang]: jobSlug },
    company: ADUS_KLINIK_COMPANY_NAME,
    companyKey: ADUS_KLINIK_KEY,
    companyDomain: ADUS_KLINIK_COMPANY_DOMAIN,
    title,
    titleByLocale: { [sourceLang]: title },
    description: desc,
    descriptionByLocale: { [sourceLang]: desc },
    location: city,
    canton: DEFAULT_CANTON,
    url: publicUrl,
    source: 'ADUS Klinik Dedicated Parser (Teamtailor RSS)',
    sourceLang,
    crawledAt: new Date().toISOString(),
    addressLocality: city,
    addressRegion: DEFAULT_CANTON,
    addressCountry: 'CH',
    country: 'CH',
    postalCode: zip,
    category: detectCategory(title),
    contract: detectEmploymentType(title) === 'PART_TIME' ? 'part-time' : 'full-time',
    employmentType: detectEmploymentType(title),
    experienceLevel: detectExperienceLevel(title),
    sector: 'Sanità',
    currency: 'CHF',
    featured: false,
    ...sourceRssPostingDateFields(item.pubDate),
    applyUrl: publicUrl,
    requirements: [],
    requirementsByLocale: { [sourceLang]: [] },
    needsRetranslation: true,
  };
}

/* ── Main fetcher ─────────────────────────────────────────── */

export async function fetchAllAdusKlinikJobs({ proofDelayMs = 1000 } = {}) {
  console.log(`🔍 Fetching ADUS Klinik jobs (Teamtailor RSS)`);
  console.log(`   Source: ${CAREER_URL}`);
  console.log(`   Feed:   ${RSS_URL}\n`);

  let xml;
  try {
    xml = await fetchText(RSS_URL);
  } catch (err) {
    console.warn(`⚠️ ADUS Klinik RSS fetch failed: ${err?.message || err}`);
    // A fetch failure is not an empty listing: let the crawler pipeline
    // classify it (connection-level soft exit or HTTP error) instead of
    // publishing a cause-less no-jobs-parsed abort.
    throw err;
  }
  const items = parseRssItems(xml);
  console.log(`   Parsed ${items.length} RSS items`);

  if (items.length === 0) {
    // An empty channel alone is ambiguous: read the career page itself (one
    // request, a second after the feed) before calling the zero real. A
    // transport failure here is a failure, not a zero.
    await new Promise((resolve) => setTimeout(resolve, proofDelayMs));
    const careerHtml = await fetchProofPage(CAREER_URL, 'text/html');
    if (isProvenEmptyAdusBoard({ rssXml: xml, careerHtml })) {
      console.log('   ✅ Career page and feed both state zero open positions.');
      return markAuthoritativeEmptySnapshot(
        [],
        'ADUS Klinik Teamtailor feed has no item and the career page shows "Gerade keine offenen Stellen"',
      );
    }
    console.warn('   ⚠️ Empty feed without the career-page empty state: zero not proven, keeping the stored slice.');
    return [];
  }

  const jobs = [];
  for (const item of items) {
    try {
      const job = buildParsedJob(item);
      if (job) jobs.push(job);
    } catch (err) {
      console.warn(`⚠️ Skipping ${item.link || '<?>'}: ${err?.message || err}`);
    }
  }

  console.log(`\n📋 Total ADUS Klinik jobs discovered: ${jobs.length}`);
  return jobs;
}
