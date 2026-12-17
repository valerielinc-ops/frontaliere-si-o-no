#!/usr/bin/env node
import { CULINARY_ROLE_TITLE } from './lib/culinary-role.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { isStealthBrowser, launchStealthOrChromium } from './lib/stealth-browser.mjs';
import {
  printPublishedJobUrls,
  writeJobsSummary,
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  detectLang,
  mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import {
  parseGracePublicationLabel,
  parseGraceHoteljobEntries,
  selectGraceDescription,
  parseDeclaredJobTotal,
  reconcileGraceListings,
  classifyGraceProbe,
  resolveGraceJobBody,
  clearGraceInventedSlots,
} from './lib/grace-job-parser.mjs';
import { htmlToTextLines } from './lib/html-to-text-lines.mjs';
import { meetsSourceBodyFloor } from './lib/source-body-floor.mjs';
import { getCompanyDefaults } from './lib/crawler-location-config.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { archiveRemovedJobsToSlice } from './lib/expired-jobs-archive.mjs';
import { markAuthoritativeEmptySnapshot } from './lib/authoritative-empty-snapshot.mjs';
import { hotelcareerEmptyEmployerPageEvidence } from './lib/hotelcareer-employer-page.mjs';
import { withResidentialStore } from './lib/residential-store-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'grace-la-margna.json');

const COMPANY_KEY = 'grace-la-margna';
// Per-crawler-scoped scratch path — this crawler does its own fetch+merge
// (no runDedicatedBaseCrawler call), but still runs as one of ~25 sibling
// background steps sharing a filesystem checkout in CI, so writing straight
// to the shared, gitignored, CI-absent data/jobs.json is the same
// cross-process-racy write pattern behind #3769/#3770. Scope it per-company.
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const COMPANY_NAME = 'Grace La Margna St. Moritz';
const COMPANY_DOMAIN = 'gracehotels.com';
const COMPANY_HOST = 'www.gracehotels.com';
const HQ = getCompanyDefaults(COMPANY_KEY);
const CAREERS_URL = 'https://www.hotelcareer.com/jobs/grace-la-margna-st-moritz-120155';
const CAREERS_PATH = '/jobs/grace-la-margna-st-moritz-120155';
const LOCALES = ['it', 'en', 'de', 'fr'];

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

function readJson(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch { return fallback; }
}

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeKey(value = '') {
  return String(value || '')
    .trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function compact(text = '') {
  return String(text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripHtml(html = '') {
  return html.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

export function jobMatchKey(job) {
  // hotelcareer.com URLs have shape
  //   /jobs/{companySlug}-{companyId}/{titleSlug}-{jobId}
  // where companyId is a 6-digit number (120155 for Grace La Margna) and
  // jobId is the 7-digit identifier we want to key on. Previously the shared
  // extractStableJobId latched onto the FIRST 6+ digit run (the companyId),
  // collapsing every Grace job onto one key, so this used to extract the
  // trailing-digit token of the last path segment locally. That special case
  // is now subsumed by the leaf-scoped extraction in mergeUrlKey (Rule B picks
  // the leaf's own token, i.e. the trailing jobId), so the shared helper is
  // correct for hotelcareer URLs too — output is byte-identical for every Grace
  // URL (pinned by tests/grace-crawler-merge-key.test.ts).
  return extractStableJobId(job?.url) || String(job?.slug || '').trim().toLowerCase();
}

function isTargetJob(job) {
  if (!job) return false;
  if (job.companyKey === COMPANY_KEY) return true;
  const cn = normalize(job.company || '');
  return cn.includes('grace') && cn.includes('margna');
}

// ──────────────────────────────────────────────────────────────
// Category inference
// ──────────────────────────────────────────────────────────────

function inferCategory(title = '', description = '') {
  const hay = `${title} ${description}`.toLowerCase();
  if (CULINARY_ROLE_TITLE.test(title) || /(cuisine|kitchen|pizza|pâtissier|patissier)/i.test(hay)) return 'cucina';
  if (/(waiter|waitress|rang|sommelier|barkeeper|mixologist|bartend|f&b|outlet)/i.test(hay)) return 'servizio';
  if (/(housekeep|room attendant|cleaning|laundry|linen)/i.test(hay)) return 'housekeeping';
  if (/(front office|reception|concierge|page|bellman|guest relation)/i.test(hay)) return 'reception';
  if (/(spa|wellness|massage|therapist)/i.test(hay)) return 'spa';
  if (/(manager|director|supervisor|lead|executive)/i.test(hay)) return 'management';
  if (/\b(trainee|apprentice|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/i.test(hay)) return 'formazione';
  if (/(maintenance|engineer|technic)/i.test(hay)) return 'tecnico';
  return 'hospitality';
}

function inferSector() {
  return 'Turismo & Ospitalità';
}

function inferEmploymentType(text = '') {
  const t = text.toLowerCase();
  if (t.includes('part time') || t.includes('part-time') || t.includes('teilzeit')) return 'part_time';
  if (t.includes('temporary') || t.includes('seasonal') || t.includes('befristet')) return 'temporary';
  if (t.includes('trainee') || /\bintern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])/.test(t) || t.includes('apprentice') || /\bstages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])/.test(t)) return 'internship';
  return 'full_time';
}

// ──────────────────────────────────────────────────────────────
// Browser helpers
// ──────────────────────────────────────────────────────────────

async function waitForContent(page, maxWaitMs = 25000) {
  // Prefer waiting for visible, job-specific selectors first to handle content
  // that is populated via JS (hotelcareer uses #jobDesignerContainer / .job_container)
  try {
    await page.waitForSelector('h1, .job_container, #jobDesignerContainer, .ContentWrapperYcg', { timeout: maxWaitMs });
    const title = await page.title();
    if (title && (title.toLowerCase().includes('challenge') || title.toLowerCase().includes('just a moment'))) {
      return false;
    }
    return true;
  } catch (err) {
    // Fallback: some blocking pages cause selector wait to fail. Try a tolerant loop
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      try {
        const title = await page.title();
        if (!title.toLowerCase().includes('challenge') && !title.toLowerCase().includes('just a moment')) {
          return true;
        }
      } catch (e) {
        // Execution context might be transiently destroyed; swallow and retry
      }
      await page.waitForTimeout(1000);
    }
    return false;
  }
}

async function isChallengePage(page) {
  try {
    const title = await page.title();
    if (/challenge validation|just a moment|attention required/i.test(title)) return true;
    const body = await page.locator('body').textContent().catch(() => '');
    return /processing your request|akamai|verify you are human|checking your browser/i.test(body || '');
  } catch {
    return false;
  }
}

async function gotoGracePage(page, url, { attempts = 3, timeoutMs = 45000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await page.waitForTimeout(attempt === 1 ? 2500 : 4500);
      if (await isChallengePage(page)) {
        lastError = new Error(`challenge attempt ${attempt}/${attempts}`);
        if (attempt < attempts) {
          await page.waitForTimeout(2500 * attempt);
          continue;
        }
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await page.waitForTimeout(2000 * attempt);
        continue;
      }
    }
  }
  throw lastError || new Error(`Failed to load ${url}`);
}

async function dismissConsent(page) {
  try {
    // Try clicking Accept in the consent iframe
    const frames = page.frames();
    for (const frame of frames) {
      const acceptBtn = frame.locator('button[title="Accept"], button:has-text("Accept"), button:has-text("Agree")');
      if (await acceptBtn.count() > 0) {
        await acceptBtn.first().click({ timeout: 3000 });
        await page.waitForTimeout(1000);
        return;
      }
    }
    // Fallback: remove consent overlay via JS
    await page.evaluate(() => {
      const containers = document.querySelectorAll('[id*="sp_message_container"], [class*="consent"], [class*="cookie"]');
      containers.forEach(el => el.remove());
    });
  } catch {
    // Consent handling is best-effort
  }
}

async function withBrowser(fn) {
  const headless = process.env.JOBS_GRACE_HEADLESS === '1';
  const args = ['--disable-blink-features=AutomationControlled'];
  const browser = await launchStealthOrChromium({
    purpose: 'crawler',
    headless,
    args,
    fallbackOptions: { headless, args },
  });
  const context = await browser.newContext(isStealthBrowser(browser)
    ? { viewport: null }
    : {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        viewport: { width: 1280, height: 720 },
      });
  try {
    return await fn(context);
  } finally {
    await browser.close();
  }
}

// ──────────────────────────────────────────────────────────────
// Listing discovery
// ──────────────────────────────────────────────────────────────

async function discoverListings() {
  return withBrowser(async (context) => {
    const page = await context.newPage();
    console.log(`🔍 Navigating to ${CAREERS_URL} ...`);
    const response = await gotoGracePage(page, CAREERS_URL);

    console.log('⏳ Waiting for Cloudflare challenge to resolve...');
    const ok = await waitForContent(page, 30000);
    if (!ok) throw new Error('Hotelcareer.com challenge did not resolve — page still blocked');

    console.log('✅ Page loaded, dismissing consent...');
    await dismissConsent(page);
    await page.waitForTimeout(2000);

    // Extract job listings from the main_link anchors, plus the count the
    // source itself declares in the company-profile tab bar ("Job offers (N)")
    // so the extraction can be checked for completeness instead of merely
    // being non-empty (#5200).
    if (await isChallengePage(page)) throw new Error('Hotelcareer.com challenge did not resolve');
    if (!response?.ok()) throw new Error(`Grace Hotelcareer profile returned HTTP ${response?.status() ?? 'unknown'}`);

    const snapshot = await page.evaluate(({ profileUrl, companyName }) => {
      const expectedUrl = new URL(profileUrl);
      const normalizeHeading = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const matchesProfileUrl = (url) => url.origin === expectedUrl.origin
        && url.pathname.replace(/\/$/, '') === expectedUrl.pathname;
      const profileUrlMatches = matchesProfileUrl(new URL(location.href));
      const canonicalLinks = document.querySelectorAll('link[rel~="canonical"]');
      const canonicalMatches = canonicalLinks.length === 1 && Array.from(canonicalLinks).every((link) => {
        try {
          return link.hasAttribute('href') && matchesProfileUrl(new URL(link.href));
        } catch {
          return false;
        }
      });
      const isVisible = (node) => {
        if (!node || node.getClientRects().length === 0) return false;
        for (let current = node; current instanceof Element; current = current.parentElement) {
          const style = getComputedStyle(current);
          const opacity = Number.parseFloat(style.opacity);
          if (style.display === 'none'
            || style.visibility === 'hidden'
            || style.visibility === 'collapse'
            || style.contentVisibility === 'hidden'
            || !Number.isFinite(opacity)
            || opacity <= 0) {
            return false;
          }
        }
        return true;
      };
      const expectedName = normalizeHeading(companyName);
      const headings = document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]');
      const normalizedTitle = normalizeHeading(document.title);
      const titleMatchesEmployer = normalizedTitle === expectedName
        || normalizedTitle.startsWith(`${expectedName} `);
      const headingMatchesEmployer = Array.from(headings).some((heading) =>
        isVisible(heading) && normalizeHeading(heading.innerText) === expectedName);
      const hasEmployerName = titleMatchesEmployer && headingMatchesEmployer;
      const emptyStateText = 'There are no current openings at this company. Feel free to come back later.';
      const visibleProfileContents = Array.from(document.querySelectorAll('.companyProfileContent'))
        .filter(isVisible);
      const emptyStateMatches = visibleProfileContents.filter((content) =>
        content.innerText.replace(/\s+/g, ' ').trim() === emptyStateText);
      const emptyProfile = emptyStateMatches.length === 1;
      const seen = new Set();
      const results = [];
      const detailPathRe = /^\/jobs\/grace-la-margna-st-moritz-120155\/[^/?#]+-\d+\/?$/i;

      // Only links below Grace's own company path can represent her vacancies.
      // Generic `/jobs/` links in the global navigation lead to search or other
      // employers and must not turn an explicit company zero into an ambiguity.
      const companyPathPrefix = `${expectedUrl.pathname.replace(/\/+$/, '').toLowerCase()}/`;
      const candidateAnchors = Array.from(document.querySelectorAll('a[href]')).filter((anchor) => {
        try {
          const url = new URL(anchor.href, location.href);
          const path = url.pathname.replace(/\/+$/, '').toLowerCase();
          return path.startsWith(companyPathPrefix);
        } catch {
          return false;
        }
      });
      for (const a of candidateAnchors) {
        const href = a.getAttribute('href') || '';
        if (!href) continue;
        const url = new URL(href, location.href);
        const full = url.href;
        if (seen.has(full)) continue;
        if (!detailPathRe.test(url.pathname)) continue;
        if (url.origin !== expectedUrl.origin) continue;
        // Heuristic: link text should be non-empty and not a pagination/control link
        const title = (a.textContent || '').trim();
        if (!title) continue;
        // Skip links that look like company/profile links
        if (/company|profile|jobs:\s*\d+|job search|our clients/i.test(title)) continue;
        // Find nearby meta info
        const parent = a.closest('.listing-item, .resultlist li, .job-item, tr, li, .ContentWrapperYcgInner') || a.parentElement;
        const locEl = parent?.querySelector('.location, [class*=\"location\"], .meta_info_container .location');
        const location = locEl?.textContent?.trim() || '';
        const typeEl = parent?.querySelector('.employment, [class*=\"time\"], [class*=\"type\"]');
        const empType = typeEl?.textContent?.trim() || '';
        seen.add(full);
        results.push({ title, href: full, relHref: href, location, empType });
      }
      const jobsTab = document.querySelector('#companyProfileTabBar li[data-js-tab="jobs"]')
        || document.querySelector('[data-js-tab="jobs"]');
      const visibleVacancyMarkers = Array.from(
        document.querySelectorAll('.job-item, .listing-item, [itemtype$="/JobPosting"]'),
      ).some(isVisible);
      const hasVacancySignals = candidateAnchors.length > 0 || visibleVacancyMarkers;
      return {
        listings: results,
        declaredTotalRaw: (jobsTab?.textContent || '').trim(),
        hasJobsTab: Boolean(jobsTab),
        emptyProfile,
        profileUrlMatches,
        canonicalMatches,
        hasEmployerName,
        hasVacancySignals,
      };
    }, { profileUrl: CAREERS_URL, companyName: COMPANY_NAME });

    const {
      listings, declaredTotalRaw, hasJobsTab, emptyProfile, profileUrlMatches,
      canonicalMatches, hasEmployerName, hasVacancySignals,
    } = snapshot;
    console.log(`📋 Total Grace La Margna jobs discovered: ${listings.length}`);
    for (const l of listings) console.log(`  📄 ${l.title} (${l.location || 'St. Moritz'})`);

    // Completeness gate (#5200). A non-zero count is NOT evidence the parse
    // worked: the previous code only rejected a literally empty result, so an
    // extraction of 1-out-of-14 exited 0 and looked exactly like a legitimate
    // shrink. Reconciling against the source-declared total makes a partial
    // extraction fail here, loudly, instead of downstream at the shrink guard.
    const declaredTotal = parseDeclaredJobTotal(declaredTotalRaw);
    if (!profileUrlMatches) throw new Error('Unexpected Grace Hotelcareer profile URL');
    if (emptyProfile) {
      if (response.status() !== 200 || !canonicalMatches || !hasEmployerName) {
        throw new Error('Grace Hotelcareer empty state has no verified employer profile');
      }
      if (hasVacancySignals || (hasJobsTab && declaredTotal !== 0)) {
        throw new Error('Grace Hotelcareer profile has conflicting empty-state and vacancy signals');
      }
      console.log('✅ Verified no current openings on the official Grace Hotelcareer profile.');
      return { state: 'authoritative-empty' };
    }
    if (listings.length === 0) throw new Error('Grace Hotelcareer profile has no verifiable listing snapshot');

    const reconciliation = reconcileGraceListings({
      extracted: listings,
      declaredTotal,
      declaredTotalRaw,
      skipCountCheck: process.env.JOBS_GRACE_SKIP_COUNT_CHECK === '1',
    });
    console.log(
      reconciliation.verified
        ? `🔒 Completeness verified: extracted ${reconciliation.extractedCount} === declared ${reconciliation.declaredTotal}`
        : `⚠️ Completeness check SKIPPED (JOBS_GRACE_SKIP_COUNT_CHECK=1) — extracted ${reconciliation.extractedCount}, declared ${reconciliation.declaredTotal ?? 'unknown'}`,
    );

    return { state: 'complete', listings };
  });
}

// ──────────────────────────────────────────────────────────────
// Detail page scraping
// ──────────────────────────────────────────────────────────────

export async function fetchJobDetails(listings) {
  return withBrowser(async (context) => {
    const jobs = [];

    for (let i = 0; i < listings.length; i++) {
      const listing = listings[i];
      console.log(`\n📝 [${i + 1}/${listings.length}] Fetching: ${listing.title}`);

      const page = await context.newPage();
      try {
        await gotoGracePage(page, listing.href);
        const ok = await waitForContent(page, 30000);
        if (!ok) {
          console.warn(`  ⚠️ Challenge blocked detail page, using listing data only`);
          jobs.push(buildJobFromListing(listing));
          await page.close();
          continue;
        }

        await dismissConsent(page);

        // Wait for the main container that hotelcareer renders
        await page.waitForSelector('#jobDesignerContainer, .job_container, h1', { timeout: 15000 }).catch(() => {});

        const detail = await page.evaluate((expectedTitle) => {
          const compact = (t) => (t || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

          const title = compact(document.querySelector('h1, h2.job-title, .offer-title')?.textContent || '');

          // One line per paragraph, `- ` per list item: the lists are the
          // role (tasks, profile, benefits) and must survive as lists. A <p>
          // inside an <li> is the item's own text, not a second paragraph.
          const selectTextFrom = (el) => {
            if (!el) return '';
            const nodes = Array.from(el.querySelectorAll('p, li'))
              .filter((n) => !(n.tagName === 'P' && n.closest('li')));
            if (nodes.length) {
              return nodes
                .map((n) => {
                  const text = compact(n.textContent || '');
                  if (!text) return '';
                  return n.tagName === 'LI' ? `- ${text}` : text;
                })
                .filter(Boolean)
                .join('\n')
                .trim();
            }
            return (el.textContent || '').trim();
          };

          // Preferred extraction from structured sections used on hotelcareer
          const sectionIds = ['introduction', 'tasks', 'profile', 'benefits', 'contact_container'];
          const sectionTexts = [];

          // meta description first
          const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || document.querySelector('meta[property="og:description"]')?.getAttribute('content');

          for (const id of sectionIds) {
            const el = document.getElementById(id) || document.querySelector(`#${id}`);
            if (!el) continue;
            const h = el.querySelector('h2')?.textContent?.trim();
            const localPieces = [];
            if (h) localPieces.push(h);
            const text = selectTextFrom(el);
            if (text) localPieces.push(text);
            if (localPieces.length) sectionTexts.push(localPieces.join('\n'));
          }

          const containerText = selectTextFrom(document.querySelector('#jobDesignerContainer, .job_container'));
          const main = document.querySelector('main') || document.body;
          const mainText = selectTextFrom(main);

          // Final fallback: use body slicing heuristics
          let bodyText = document.body.textContent || '';
          const startMarkers = ['WHO WE NEED', 'WHAT WILL YOU DO', 'YOUR PROFILE', 'RESPONSIBILITIES', 'About the position'];
          const endMarkers = ['Start application', 'company profile', 'Jobs:'];
          for (const sm of startMarkers) {
            const idx = bodyText.indexOf(sm);
            if (idx >= 0) { bodyText = bodyText.substring(idx); break; }
          }
          for (const em of endMarkers) {
            const idx = bodyText.indexOf(em);
            if (idx >= 0) { bodyText = bodyText.substring(0, idx); break; }
          }

          // location and employment type extracted from visible meta info
          const loc = (document.querySelector('.location')?.textContent || '').trim();
          const emp = (document.querySelector('.employment')?.textContent || '').trim();
          // Publication must belong to this job container, never navigation or related jobs.
          const jobContainers = document.querySelectorAll('#jobDesignerContainer, .job_container');
          const jobContainer = jobContainers.length === 1 ? jobContainers[0] : null;
          const containerTitle = compact(jobContainer?.querySelector('h1, h2.job-title, .offer-title')?.textContent || '');
          const dates = jobContainer?.querySelectorAll('.date');
          const postedRaw = containerTitle && containerTitle === title
            && title === compact(expectedTitle) && dates?.length === 1
            ? (dates[0].textContent || '').trim() : '';

          return {
            title: compact(title || ''),
            location: loc || 'St. Moritz',
            empType: emp || '',
            postedRaw,
            descriptionParts: {
              metaDesc: metaDesc?.trim() || '',
              sectionTexts,
              containerText,
              mainText,
              bodyText: bodyText.trim(),
            },
          };
        }, listing.title);

        const parsedDescription = selectGraceDescription(detail.descriptionParts || {});

        const job = buildJobFromDetail(listing, { ...detail, description: parsedDescription });
        jobs.push(job);
        console.log(`  ✅ ${job.title} | ${job.location} | ${job.category}`);

        await page.waitForTimeout(800);
      } catch (err) {
        console.warn(`  ⚠️ Error fetching detail for ${listing.title}: ${err.message}`);
        jobs.push(buildJobFromListing(listing));
      } finally {
        await page.close();
      }
    }

    return jobs;
  });
}

// ──────────────────────────────────────────────────────────────
// Shrink-guard evidence probing
// ──────────────────────────────────────────────────────────────

/**
 * Browser-based validator for writeJobsCrawlerSliceVerified's anti-shrink
 * guard (#5016/#5017). The default `validateJobUrls` (scripts/lib/validate-job-url.mjs)
 * probes with a bare `fetch()`, which hotelcareer.com's Cloudflare protection
 * always answers with 403 — the SAME protection this crawler needs a full
 * Playwright browser to get past for the listing/detail pages in the first
 * place. A fail-open 403 can never be "definitive" evidence, so every
 * genuine shrink (e.g. seasonal postings expiring) was structurally
 * unprovable and permanently bricked the crawler (10 consecutive failed
 * runs, #5138). This validator reuses the same browser + challenge-retry
 * (`withBrowser`/`gotoGracePage`/`isChallengePage`) the crawler already uses
 * to resolve the challenge, so a disappeared job can actually be probed.
 *
 * Classification lives in `classifyGraceProbe` (pure, unit-tested). #5200
 * widened it because hotelcareer NEVER 404s an expired ad — it answers 200
 * with a tombstone on the ad's own URL, or bounces to a role search page that
 * is not the company listing URL. The old rules (404/410, or an exact redirect
 * to CAREERS_URL) matched neither, so every genuine expiry read back as
 * "still live", the shrink was never corroborated, and the guard rejected the
 * write on every single run — a permanent deadlock mistaken for a transient.
 */
async function verifyGraceJobUrlsBrowser(jobs, { timeoutMs } = {}) {
  return withBrowser(async (context) => {
    const results = [];
    for (const j of jobs) {
      const page = await context.newPage();
      try {
        let response;
        try {
          response = await gotoGracePage(page, j.url, { timeoutMs: timeoutMs || 45000 });
        } catch (err) {
          // Challenge never resolved / navigation failed — inconclusive.
          results.push({ id: j.id, valid: true, reason: 'network-error-or-challenge' });
          continue;
        }
        const status = response ? response.status() : 0;
        const finalUrl = page.url();
        const bodyText = compact((await page.locator('body').textContent().catch(() => '')) || '');
        const pageTitle = await page.title().catch(() => '');
        results.push({ id: j.id, ...classifyGraceProbe({ status, finalUrl, bodyText, pageTitle }) });
      } finally {
        await page.close();
      }
    }
    return results;
  });
}

// ──────────────────────────────────────────────────────────────
// Job building
// ──────────────────────────────────────────────────────────────

function buildJobFromListing(listing) {
  const slug = normalizeKey(listing.title);
  const category = inferCategory(listing.title, '');
  const empType = inferEmploymentType(listing.empType || listing.title);
  const srcLang = 'en';
  // Detail page not read: no description of our own. mergeJobs keeps the
  // stored source text of this job, or does not publish it this run.
  return {
    title: listing.title,
    slug,
    url: listing.href.replace(/\?rltr=.*$/, ''),
    applyUrl: listing.href.replace(/\?rltr=.*$/, ''),
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: 'St. Moritz',
    addressLocality: 'St. Moritz',
    addressRegion: 'Graubünden',
    addressCountry: 'CH',
    canton: HQ.canton,
    country: 'CH',
    category,
    sector: inferSector(),
    department: category,
    employmentType: empType,
    contractType: empType === 'internship' ? 'stage' : 'permanent',
    sourceLang: srcLang,
    description: '',
    ...sourcePostingDateFields(),
    validThrough: '',
    titleByLocale: { [srcLang]: listing.title },
    descriptionByLocale: {},
    slugByLocale: { [srcLang]: slug },
    source: 'dedicated-crawler',
    crawledAt: new Date().toISOString(),
  };
}

export function buildJobFromDetail(listing, detail) {
  const title = detail.title || listing.title;
  const slug = normalizeKey(title);
  const category = inferCategory(title, detail.description);
  const empType = inferEmploymentType(detail.empType || listing.empType || title);
  // Source text only, and only above the shared word floor.
  const rawDescription = meetsSourceBodyFloor(detail.description || '') ? detail.description : '';
  // hotelcareer's `.location` textContent truncates "St. Moritz" → "St"
  // (period-split node). This is a single-site employer, so HQ.city is the
  // authoritative locality — never trust the scraped token for addressLocality.
  const location = HQ.city || 'St. Moritz';
  const description = rawDescription;
  const srcLang = detectLang(description || title) || 'en';

  return {
    title,
    slug,
    url: listing.href.replace(/\?rltr=.*$/, ''),
    applyUrl: listing.href.replace(/\?rltr=.*$/, ''),
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location,
    addressLocality: location,
    addressRegion: 'Graubünden',
    addressCountry: 'CH',
    canton: HQ.canton,
    country: 'CH',
    category,
    sector: inferSector(),
    department: category,
    employmentType: empType,
    contractType: empType === 'internship' ? 'stage' : 'permanent',
    sourceLang: srcLang,
    description: description.substring(0, 5000),
    ...sourcePostingDateFields(parseGracePublicationLabel(detail.postedRaw)),
    validThrough: '',
    titleByLocale: { [srcLang]: title },
    descriptionByLocale: description ? { [srcLang]: description.substring(0, 5000) } : {},
    slugByLocale: { [srcLang]: slug },
    source: 'dedicated-crawler',
    crawledAt: new Date().toISOString(),
  };
}

// ──────────────────────────────────────────────────────────────
// Merge
// ──────────────────────────────────────────────────────────────

function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  const existingByKey = new Map(targetExisting.map((job) => [jobMatchKey(job), job]));

  let added = 0;
  let updated = 0;
  const unpublished = [];
  const mergedTarget = [];
  for (const candidate of discoveredJobs) {
    const prev = existingByKey.get(jobMatchKey(candidate));
    // Source text only: under the word floor this run, the stored source
    // text of the job, or the job is not published this run.
    const job = resolveGraceJobBody(candidate, prev);
    if (!job) {
      unpublished.push(candidate.url);
      continue;
    }
    if (!prev) {
      added += 1;
      clearGraceInventedSlots(job);
      mergedTarget.push(job);
      continue;
    }
    updated += 1;
    const merged = {
      ...prev,
      ...job,
      url: prev.url || job.url,
      ...mergeSourcePostingDates(prev, job),
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3),
    };
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    clearGraceInventedSlots(merged);
    mergedTarget.push(merged);
  }
  if (unpublished.length > 0) {
    console.warn(`⚠️ ${unpublished.length} ${COMPANY_NAME} job(s) not published this run: no source text above the word floor and none stored (${unpublished.join(', ')})`);
  }

  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  if (fs.existsSync(path.dirname(PUBLIC_JOBS))) {
    writeJson(PUBLIC_JOBS, allJobs);
  }

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, COMPANY_NAME);
  writeCrawlChangeSummaryToGH(diff, COMPANY_NAME);

  return { total: allJobs.length, added, updated, targetCount: mergedTarget.length, diff };
}

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

export function buildGraceHoteljobSnapshot(html, existing) {
  const priorById = new Map(existing.filter(isTargetJob).map((job) => [
    String(job.url || '').match(/(?:-|\/)(\d+)(?:[?#].*)?$/)?.[1],
    job,
  ]));
  return parseGraceHoteljobEntries(html).map((entry) => {
    const prior = priorById.get(entry.id);
    const detailUrl = `https://hoteljob.ch/job/${entry.id}`;
    const description = [entry.tasksHeading, entry.tasks, entry.profileHeading, entry.profile]
      .map(htmlToTextLines)
      .filter(Boolean)
      .join('\n\n');
    if (!meetsSourceBodyFloor(description) && !prior) {
      throw new Error(`Grace Hoteljob entry ${entry.id} has no usable source text`);
    }
    const job = buildJobFromDetail({
      title: entry.positionTitle,
      href: prior?.url || detailUrl,
      empType: Array.isArray(entry.employment) ? entry.employment.join(' ') : '',
    }, { description });
    return {
      ...job,
      applyUrl: detailUrl,
      ...sourcePostingDateFields(typeof entry.date === 'string' ? entry.date.slice(0, 10) : ''),
    };
  });
}

/**
 * The `fetch` of the two plain-HTTP sources (Hoteljob profile, Hotelcareer employer page). GCP egress
 * receives a challenge from hotelcareer.com; a residential Mac does not and records these exact requests
 * (registry `scripts/residential/members.json`, family `http`), so the VM reads them from the page-store
 * first (`residential-store-gate.mjs`; a pass-through when no store applies). Resolved per call so a
 * replaced `globalThis.fetch` (recorder, tests) is seen.
 */
function graceHttpFetch() {
  return withResidentialStore(globalThis.fetch);
}

async function fetchGraceHoteljobSnapshot({ fetchImpl = graceHttpFetch(), existing } = {}) {
  const url = 'https://hoteljob.ch/company/grace-la-margna-st-moritz';
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new Error(`Grace Hoteljob profile returned HTTP ${response.status}`);
  return buildGraceHoteljobSnapshot(
    await response.text(),
    existing ?? readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS),
  );
}

/**
 * The Hotelcareer employer page, read with a plain GET, as the employer's own «no current openings»
 * statement. Hoteljob answers an employer without vacancy exactly as an unknown one (`404 No records
 * found`), so it cannot prove a zero; the employer page can, without a browser. Fail-closed: a challenge,
 * another employer, an unknown wording or any vacancy signal is NOT a zero (`null`), and the caller keeps
 * the browser listing as before.
 *
 * @returns {Promise<{ state: 'authoritative-empty', evidence: string } | null>}
 */
export async function fetchGraceEmployerPageZero({ fetchImpl = graceHttpFetch() } = {}) {
  const response = await fetchImpl(CAREERS_URL, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new Error(`Grace Hotelcareer profile returned HTTP ${response.status}`);
  const evidence = hotelcareerEmptyEmployerPageEvidence(await response.text(), CAREERS_PATH);
  return evidence ? { state: 'authoritative-empty', evidence } : null;
}

/**
 * Crawl of the residential recorder (`page-store.mjs`): the same plain-HTTP sequence `main()` runs before
 * any browser, without the merge and the writes. The recorder has no browser: when neither source gives a
 * usable answer the recording fails and the store stays `complete:false`.
 */
export async function crawlGraceForResidentialStore() {
  let hoteljobError;
  try {
    return await fetchGraceHoteljobSnapshot({ existing: [] });
  } catch (error) {
    hoteljobError = error;
  }
  const proof = await fetchGraceEmployerPageZero();
  if (!proof) {
    throw new Error(`Grace: Hoteljob profile unusable (${hoteljobError.message}) and the Hotelcareer profile does not prove a zero`);
  }
  return markAuthoritativeEmptySnapshot([], proof.evidence);
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'grace');
  console.log(`\n🏨 Grace La Margna St. Moritz — Dedicated Job Crawler`);
  console.log('   Source: Hoteljob.ch (Hotelcareer employer profile)');
  console.log(`   Company key: ${COMPANY_KEY}\n`);

  // Validate adapter
  const adapter = readJson(ADAPTER_PATH, null);
  if (!adapter || !adapter.enabled) {
    console.warn('⚠️ Adapter not found or disabled — exiting.');
    process.exit(0);
  }

  let jobs;
  let authoritativeEmptySnapshot = false;
  try {
    jobs = await fetchGraceHoteljobSnapshot();
  } catch (error) {
    console.warn(`Hoteljob profile unavailable: ${error.message}. Checking the Hotelcareer listing.`);
    // Plain GET first: the employer page states a zero by itself and needs no browser (a browser cannot
    // clear the Cloudflare challenge GCP egress receives). Not a proof, or unreachable: the browser listing.
    let proof = null;
    try {
      proof = await fetchGraceEmployerPageZero();
      if (proof) console.log(`🧩 Source-proven zero: ${proof.evidence}`);
    } catch (probeError) {
      console.warn(`Hotelcareer profile plain GET unavailable: ${probeError.message}. Using the browser listing.`);
    }
    const snapshot = proof || await discoverListings();
    authoritativeEmptySnapshot = snapshot.state === 'authoritative-empty';
    jobs = authoritativeEmptySnapshot ? [] : await fetchJobDetails(snapshot.listings);
  }

  console.log(`\n📊 Detail results: ${jobs.length} jobs built`);

  // Phase 3 — Merge
  console.log('\n═══════════════════════════════════════');
  console.log('Phase 3: Merge');
  console.log('═══════════════════════════════════════');
  const previousJobs = authoritativeEmptySnapshot
    ? readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob)
    : [];
  const stats = mergeJobs(jobs);
  const diff = stats.diff;
  console.log(`\n📈 Result: ${stats.targetCount} Grace La Margna jobs (${stats.added} new, ${stats.updated} updated)`);
  console.log(`   Total jobs in file: ${stats.total}`);

  // Phase 4 — Translate + validate
  console.log('\n═══════════════════════════════════════');
  console.log('Phase 4: Translate');
  console.log('═══════════════════════════════════════');
  // Backfill missing locale titles and slugs. Descriptions are NOT filled
  // here: the other locales come from translateMissingJobLocales below, never
  // from padding or from a copy of the source text.
  try {
    const all = readJsonFile(DATA_JOBS);
    let patched = 0;
    for (const job of all) {
      if (!isTargetJob(job)) continue;
      job.titleByLocale = job.titleByLocale || {};
      job.descriptionByLocale = job.descriptionByLocale || {};
      job.slugByLocale = job.slugByLocale || {};
      const baseTitle = String(job.title || '').trim();
      for (const loc of LOCALES) {
        if (!String(job.titleByLocale[loc] || '').trim()) {
          job.titleByLocale[loc] = baseTitle;
          patched += 1;
        }
        if (!String(job.slugByLocale[loc] || '').trim()) {
          job.slugByLocale[loc] = job.slug || normalizeKey(baseTitle);
          patched += 1;
        }
      }
    }
    if (patched > 0) {
      writeJson(DATA_JOBS, all);
      if (fs.existsSync(path.dirname(PUBLIC_JOBS))) {
        writeJson(PUBLIC_JOBS, all);
      }
      console.log(`🛠️ Backfilled ${patched} missing locale titles/slugs for ${COMPANY_NAME} jobs`);
    }
  } catch (e) {
    console.warn('⚠️ Failed to backfill missing locales:', e.message);
  }

  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_GRACE_STRICT',
    label: COMPANY_NAME,
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    failWhenNoJobs: !authoritativeEmptySnapshot,
    noJobsMessage: 'No Grace La Margna jobs found after dedicated crawl.',
  });

  // Phase 5 — Summary
  printPublishedJobUrls(jobs);
  writeJobsSummary(COMPANY_KEY, stats);

  console.log('\n✅ Grace La Margna crawler complete.\n');

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  // Evidence-gated write (#5016/#5017). This crawler has its own pipeline
  // (it does not go through runStandardCrawlerPipeline), so it opts into the
  // same acceptance path explicitly: if the anti-shrink guard trips, every
  // job the smaller slice drops is probed at its own hotelcareer.com detail
  // URL and the write only proceeds when all of them are provably gone.
  // Custom `validate` (#5138): the default fetch-based validator always gets
  // 403'd by hotelcareer.com's Cloudflare protection, so probing needs the
  // same Playwright browser this crawler already uses for the listing/detail
  // pages — see verifyGraceJobUrlsBrowser above.
  if (authoritativeEmptySnapshot && previousJobs.length > 0) {
    archiveRemovedJobsToSlice(previousJobs, COMPANY_KEY);
  }
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, _sliceJobs, {
    validate: verifyGraceJobUrlsBrowser,
    isTargetJob,
    skipShrinkGuard: authoritativeEmptySnapshot,
  });
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'grace',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    ...(authoritativeEmptySnapshot ? {
      authoritativeEmptySnapshot: true,
      authoritativeSnapshotVerified: true,
    } : {}),
    newCount: diff.newJobs.length,
    updatedCount: diff.updatedJobs.length,
    removedCount: diff.removedJobs.length,
    unchangedCount: diff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: diff.newJobs.slice(0, 30),
    updatedJobs: diff.updatedJobs.slice(0, 30),
    removedJobs: diff.removedJobs.slice(0, 30),
    unchangedJobs: (diff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

// Guard top-level execution so the module can be imported by tests without
// triggering a live Playwright crawl. Run only when invoked directly via
// `node scripts/update-grace-jobs.mjs` (npm script `jobs:update:grace`).
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('challenge did not resolve') || msg.includes('still blocked')) {
      console.warn(`⚠️ Hotelcareer.com anti-bot challenge blocked crawl: ${msg}`);
      console.warn('ℹ️ Existing job data in slice preserved. Will retry next run.');
      process.exit(0);
    }
    exitCrawlerOnError(err, 'Grace');
  });
}
