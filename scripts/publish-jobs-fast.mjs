#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { XMLValidator } from "fast-xml-parser";
import {
  fetchFastPageGeneration,
  propagateFastShards,
  stampFastShardPages,
  stripFastPageGeneration,
} from "./lib/jobs-fast-pages-propagation.mjs";
import { sectionTreePhysicalPath } from "./lib/ticino-tree-fanout.mjs";
import { purgeCdnAssets } from "./lib/cdn-shell-assets.mjs";
import { readJsonFile } from "./lib/read-large-json.mjs";
import { readMedimeoWorkplaceContinuity } from "./lib/medimeo-workplace-hold.mjs";
import { describeRejectedHistoricalRoutes, planHistoricalJobRoutes, planJobCantonRelocations } from "./lib/job-canton-relocation-plan.mjs";
import { loadHistoricalJobRouteSeeds } from "./lib/job-historical-route-seeds.mjs";
import { hasExactCanonicalHref } from "../build-plugins/shared/headLinkPatterns.ts";
import { sourcePostingUrlHref } from "./lib/job-identity.mjs";
import { positiveIntFromEnv } from "./lib/int-from-env.mjs";
import { isFixtureJob } from "./lib/fixture-data-filter.mjs";
import { activeJobLivenessExclusionReason } from "./lib/active-job-liveness.mjs";
import { dedupeListingInventoryById } from "./lib/listing-inventory-identity.mjs";
import {
  discoverFastPublishJobs,
  markFastPublishJobsPublished,
  offerHoldFingerprint,
  readFastPublishOfferHolds,
  readFastPublishPendingHubs,
  recordFastPublishAdoptionMisses,
  settleRefreshedDeadlines,
  updateFastPublishOfferHolds,
  updateFastPublishPendingHubs,
} from "./lib/jobs-fast-publish-state.mjs";
import {
  liveAdoptionMode,
  runLiveAdoption,
  selectAdoptionCandidates,
} from "./lib/jobs-fast-adopt.mjs";
import { countHoldsMakingRoom, countQueuedOffers, decideFastLaneRelaunch } from "./lib/jobs-fast-relaunch.mjs";
import {
  createOfferDefects,
  MAX_DAILY_RETRIES_PER_RUN,
  MAX_DEFECT_RENDER_MS,
  renderWithoutDefects,
  splitHeldOffers,
} from "./lib/jobs-fast-offer-defects.mjs";
import {
  mergeFastJobVariantShard,
  fitSitemapEntries,
  mergeFastJobsSitemap,
  listActiveJobSitemapFilenames,
  listJobVariantShardFilenames,
  routeActiveJobSitemapRemovals,
  selectJobVariantShardFilename,
  stalePublishedActiveJobDetailLocs,
} from "./lib/jobs-fast-sitemap.mjs";
import { SITEMAP_SHARD_CAP } from "./lib/sitemap-limits.mjs";
import {
  NEW_JOBS_SITEMAP_EMPTY,
  NEW_JOBS_SITEMAP_PATH,
  pruneNewJobsSitemapForServing,
  mergeNewJobsSitemap,
} from "./lib/new-jobs-sitemap.mjs";
import { notifyFastNewJobs } from "./lib/new-jobs-search-notify.mjs";
import { restoreCloudflareEmails, stripEdgeAdditions } from "./lib/strip-edge-additions.mjs";
import { fastPublishPriority } from "./lib/indexing-priority-file.mjs";
import {
  acquireShardWriterLeases,
  readHeldShardWriterScopes,
  releaseShardWriterLeases,
  renewShardWriterLeases,
  SHARD_WRITER_LOCK_DEFAULTS,
} from "./lib/shard-writer-lease.mjs";
import { isAuthoritativeJobSitemapShardFilename } from "./lib/sitemap-shard.mjs";
import { stableJobId } from "../build-plugins/shared/stableJobId.mjs";
import { JOB_OG_DEFERRED_FALLBACKS } from "../build-plugins/shared/jobOgRenderBudget.mjs";
import { CDN_ASSET_ORIGIN } from "../build-plugins/shared/cdnAssetOffloadRx.mjs";
import {
  ACTIVE_JOB_PAGE_LOCALES,
  activeJobPathOwnerKey,
  buildActiveJobPathOwners,
  localizedActiveJobSlug,
} from "../build-plugins/shared/activeJobPageSelection.ts";
import {
  getEmittedJobCategoryHubLocs,
  getJobSitemapAllowlist,
} from "../build-plugins/shared/buildSignals.ts";
import { resolveEditorialJobLandingDescriptor } from "../build-plugins/jobEditorialLanding.ts";
import {
  isListingInventoryJob,
  normalizeListingIdentity,
} from "../services/jobBoardInventory.ts";
import { SPA_ENTRY_JS_FILENAME } from "../build-plugins/shared/spaEntryFilenames.ts";
import { takesPublicAdminSlug } from "../build-plugins/shared/publicAdminPaths.ts";
import { validateMandatoryJobPostingFields } from "./lib/jobposting-mandatory-fields.mjs";
import { APEX_HOST } from "./lib/cf-worker-routes.mjs";
import { MAX_TARGETED_FILES } from "./lib/cf-purge-limits.mjs";
import {
  AGENT_SEARCH_HEAD_HTML,
  articlesApiBaseScriptTag,
  isAgentSearchMetaActive,
  isArticlesApiBaseInjectionActive,
  resolveEdgePushedFileEntry,
  SECTION_ORIGIN,
} from "../infra/cloudflare-worker/locale-router.js";
import { readAttr, scanMarkupStartTags } from "./lib/html-attr.mjs";

const BASE_URL = "https://frontaliereticino.ch";
const LOCALES = ACTIVE_JOB_PAGE_LOCALES;
// These two limits decide which shards a batch opens: every shard costs a lease,
// a push and a Pages build. Offers on the shards already open cost only their
// pages, so they fill the batch up to MAX_FILLED_PAGES_PER_RUN.
const MAX_PAGES_PER_RUN = 200;
const MAX_OFFERS_PER_RUN = 50;
// About 190 offers. A crawl wave adds 100-150 in the time of one run; at 50 per
// run, 71% of the evening wave of 2026-12-23 was in no sitemap 8 hours later.
export const MAX_FILLED_PAGES_PER_RUN = 800;
// One offer out of every five in a batch comes from the backlog (at least 20%).
const BACKLOG_SHARE_DIVISOR = 5;
const REQUEST_TIMEOUT_MS = 15_000;
const RENDER_RECEIPT_SCHEMA = "jobs-fast-render/v1";
// The full publish runs the same shard script on one runner with this many slots.
export const SHARD_PUSH_CONCURRENCY = 4;
// Commits a shard may hold before this lane stops writing to it. The full
// publish flattens at 50 (push-section-shard.sh): with the same number here, a
// shard that reached it took no fast offer until the next full publish, hours
// later. Never below 50, or a stopped shard would never be flattened.
export const FAST_LANE_HISTORY_CAP = 100;
const FAST_LANE_USER_AGENT =
  "FrontaliereJobsFastPublisher/1.0 (+https://frontaliereticino.ch)";

export function buildFastLaneRequestHeaders(accept = "*/*") {
  return { accept, "user-agent": FAST_LANE_USER_AGENT };
}

function parseArgs(argv) {
  const args = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--publish") args.dryRun = false;
    else throw new Error(`[jobs-fast] unexpected argument ${arg}`);
  }
  return args;
}

function rootFromEnv() {
  return path.resolve(process.env.GITHUB_WORKSPACE || process.cwd());
}

export function canonicalPathsForFastLaneJob(
  job,
  { buildCanonicalJobDetailPath, resolveJobCanton, pathOwners },
) {
  const canton = resolveJobCanton(job);
  return LOCALES.filter((locale) => {
    const slug = localizedActiveJobSlug(job, locale);
    return (
      pathOwners.get(activeJobPathOwnerKey(canton, locale, slug)) === job
    );
  }).map((locale) =>
    buildCanonicalJobDetailPath(
      locale,
      job,
      localizedActiveJobSlug(job, locale),
      canton,
    ),
  );
}

export function buildFastLaneExpectedPagePlan(
  jobs,
  selectedIds,
  { buildCanonicalJobDetailPath, resolveJobCanton },
  pathOwners = buildActiveJobPathOwners(
    jobs,
    LOCALES,
    resolveJobCanton,
    localizedActiveJobSlug,
  ),
) {
  const requestedIds = [...selectedIds].map((id) => String(id).trim());
  const selected = new Set(requestedIds);
  if (selected.size !== requestedIds.length || requestedIds.some((id) => !id)) {
    throw new Error("[jobs-fast] active page plan requires unique stable IDs");
  }

  const pagesById = new Map(
    requestedIds.map((id) => [id, []]),
  );
  const suppressedById = new Map(
    requestedIds.map((id) => [id, []]),
  );
  for (const job of jobs) {
    const id = stableJobId(job);
    if (!selected.has(id)) continue;
    const canton = resolveJobCanton(job);
    for (const locale of LOCALES) {
      const slug = localizedActiveJobSlug(job, locale);
      const owner = pathOwners.get(activeJobPathOwnerKey(canton, locale, slug));
      if (owner === job) {
        pagesById.get(id).push({
          id,
          locale,
          path: buildCanonicalJobDetailPath(locale, job, slug, canton),
        });
      } else {
        suppressedById.get(id).push({
          locale,
          ownerId: owner ? stableJobId(owner) : null,
        });
      }
    }
  }
  return { pagesById, suppressedById };
}

async function getLiveBuildId() {
  const response = await fetch(`${BASE_URL}/build-id.txt`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: buildFastLaneRequestHeaders("text/plain"),
  });
  if (!response.ok)
    throw new Error(
      `[jobs-fast] live build-id.txt returned HTTP ${response.status}`,
    );
  const buildId = (await response.text()).trim();
  if (!/^\d{10,16}$/u.test(buildId))
    throw new Error("[jobs-fast] live build id is missing or malformed");
  return buildId;
}

async function fetchLiveText(url, { allowMissing = false, redirect = "follow" } = {}) {
  const response = await fetch(url, {
    redirect,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: buildFastLaneRequestHeaders(
      "text/html,application/xml,text/plain;q=0.9,*/*;q=0.5",
    ),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok)
    throw new Error(
      `[jobs-fast] GET ${new URL(url).pathname} returned HTTP ${response.status}`,
    );
  return response.text();
}

async function fetchLiveStatus(url) {
  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: buildFastLaneRequestHeaders("text/html"),
  });
  return response.status;
}

function extractAttr(tag, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return (
    tag
      .match(
        new RegExp(
          `(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
          "iu",
        ),
      )
      ?.slice(1)
      .find((value) => value != null) || ""
  );
}

/** A static page has analytics through gtag.js or the hydrating SPA entry. */
export function hasGoogleAnalyticsRuntime(html) {
  const scriptTags = [...String(html || "").matchAll(/<script\b[^>]*>/giu)].map(
    (match) => match[0],
  );
  return scriptTags.some((tag) => {
    const src = extractAttr(tag, "src");
    if (!src) return false;
    try {
      const asset = new URL(src, BASE_URL);
      if (
        asset.protocol === "https:" &&
        asset.hostname === "www.googletagmanager.com" &&
        asset.pathname === "/gtag/js"
      ) {
        return true;
      }
      return (
        [BASE_URL, CDN_ASSET_ORIGIN].includes(asset.origin) &&
        asset.pathname === `/assets/${SPA_ENTRY_JS_FILENAME}`
      );
    } catch {
      return false;
    }
  });
}

function extractJobPosting(html) {
  const scripts = [
    ...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu),
  ];
  for (const match of scripts) {
    if (!/application\/ld\+json/iu.test(match[1])) continue;
    let parsed;
    try {
      parsed = JSON.parse(match[2].trim());
    } catch {
      continue;
    }
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const row of rows) {
      const graph = Array.isArray(row?.["@graph"]) ? row["@graph"] : [];
      const candidate = [row, ...graph].find((item) => {
        const type = Array.isArray(item?.["@type"])
          ? item["@type"]
          : [item?.["@type"]];
        return type.includes("JobPosting");
      });
      if (candidate) return candidate;
    }
  }
  return null;
}

export async function cantonHandoffIsLive(routes, readExactPage) {
  const bridges = await Promise.all(routes.map(async ({ source, target }) => {
    const destination = BASE_URL + target;
    const page = await readExactPage(source);
    return Boolean(page && hasExactCanonicalHref(page, destination)
      && page.includes(`location.replace(${JSON.stringify(destination)} + window.location.search + window.location.hash)`));
  }));
  if (!bridges.length || bridges.some((confirmed) => !confirmed)) return false;
  const targets = new Map(routes.map(({ target, ownerId }) => [target, ownerId]));
  const destinations = await Promise.all([...targets].map(async ([target, ownerId]) => {
    const page = await readExactPage(target);
    return Boolean(page && hasExactCanonicalHref(page, BASE_URL + target)
      && extractJobPosting(page)?.identifier?.value === ownerId);
  }));
  return destinations.every(Boolean);
}

export async function historicalRouteHandoffIsLive(routes, buildId, readResponse) {
  const sources = await Promise.all(routes.map(async ({ source, target }) => {
    const response = await readResponse(source);
    const location = response?.headers.get("Location");
    return response?.status === 301 && (location === target || location === BASE_URL + target);
  }));
  if (sources.some(confirmed => !confirmed)) return false;
  const targets = new Map(routes.map(({ target, ownerId }) => [target, ownerId]));
  const confirms = await Promise.all([...targets].map(async ([target, ownerId]) => {
    const response = await readResponse(target);
    if (response?.status !== 200) return false;
    const html = await response.text();
    const generation = scanMarkupStartTags(html, "meta").map(({ raw }) => raw)
      .filter(tag => extractAttr(tag, "name") === "ft-build-id");
    return generation.length === 1 && extractAttr(generation[0], "content") === buildId
      && hasExactCanonicalHref(html, BASE_URL + target)
      && extractJobPosting(html)?.identifier?.value === ownerId;
  }));
  return confirms.every(Boolean);
}

function extractLink(html, rel) {
  const tags = [...html.matchAll(/<link\b[^>]*>/giu)].map((match) => match[0]);
  const hrefs = tags
    .filter((tag) =>
      extractAttr(tag, "rel").toLowerCase().split(/\s+/u).includes(rel),
    )
    .map((tag) => extractAttr(tag, "href"));
  return hrefs.length === 1 ? hrefs[0] : "";
}

function extractAlternates(html) {
  const alternates = new Map();
  for (const match of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = match[0];
    if (
      !extractAttr(tag, "rel").toLowerCase().split(/\s+/u).includes("alternate")
    )
      continue;
    const locale = extractAttr(tag, "hreflang").toLowerCase();
    const href = extractAttr(tag, "href");
    if (locale)
      alternates.set(locale, [...(alternates.get(locale) || []), href]);
  }
  return alternates;
}

function extractRobots(html) {
  const values = [];
  for (const { raw: tag } of scanMarkupStartTags(html, "meta")) {
    const name = readAttr(tag, "name").toLowerCase();
    if (name === "robots" || name === "googlebot")
      values.push(readAttr(tag, "content").toLowerCase());
  }
  return values;
}

/** Collect fetchable same-origin resources without treating SEO links as assets. */
export function extractFirstPartyAssetUrls(html) {
  const assets = new Set();
  for (const match of html.matchAll(/<(?:script|img|source)\b[^>]*>/giu)) {
    const value = extractAttr(match[0], "src");
    if (value) assets.add(value);
  }
  for (const { raw: tag } of scanMarkupStartTags(html, "meta")) {
    if (readAttr(tag, "property").toLowerCase() === "og:image") {
      const value = readAttr(tag, "content");
      if (value) assets.add(value);
    }
  }
  const fetchableLinkRels = new Set([
    "stylesheet",
    "modulepreload",
    "icon",
    "apple-touch-icon",
    "mask-icon",
  ]);
  for (const match of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = match[0];
    const rels = extractAttr(tag, "rel").toLowerCase().split(/\s+/u);
    if (!rels.some((rel) => fetchableLinkRels.has(rel))) continue;
    const value = extractAttr(tag, "href");
    if (value) assets.add(value);
  }
  return [...assets]
    .filter((asset) => {
      try {
        const url = new URL(asset, BASE_URL);
        return (
          url.protocol === "https:" &&
          [BASE_URL, CDN_ASSET_ORIGIN].includes(url.origin)
        );
      } catch {
        return false;
      }
    })
    .sort();
}

export function validateFullBuildActiveJobAlternates(
  alternates,
  expectedPages,
  locale,
) {
  const expectedByLocale = new Map(
    expectedPages.map((page) => [page.locale, `${BASE_URL}${page.path}`]),
  );
  const completeCluster = LOCALES.every((candidateLocale) =>
    expectedByLocale.has(candidateLocale),
  );

  if (completeCluster) {
    for (const candidateLocale of LOCALES) {
      const hrefs = alternates.get(candidateLocale) || [];
      if (
        hrefs.length !== 1 ||
        hrefs[0] !== expectedByLocale.get(candidateLocale)
      ) {
        throw new Error(
          `[jobs-fast] incomplete or duplicate hreflang set for ${locale} offer page`,
        );
      }
    }
    const xDefaults = alternates.get("x-default") || [];
    if (
      xDefaults.length !== 1 ||
      xDefaults[0] !== expectedByLocale.get("it")
    ) {
      throw new Error(
        `[jobs-fast] x-default is missing, duplicated, or does not point to the Italian page for ${locale} offer page`,
      );
    }
  } else if ([...alternates.values()].some((hrefs) => hrefs.length > 0)) {
    throw new Error(
      `[jobs-fast] full build suppresses hreflang for partial locale ownership, but ${locale} page advertises alternates`,
    );
  }
}

function hasAdSenseRuntime(html, ADSENSE_LOADER_FILENAME) {
  return [...html.matchAll(/<script\b[^>]*>/giu)].some((match) => {
    const src = extractAttr(match[0], "src");
    try {
      const asset = new URL(src, BASE_URL);
      return [BASE_URL, CDN_ASSET_ORIGIN].includes(asset.origin) && asset.pathname === `/assets/${ADSENSE_LOADER_FILENAME}`;
    } catch {
      return false;
    }
  });
}

// Names the offer so the batch can go on without it. Every other contract error
// (receipt, page plan, ads and analytics runtime, sitemap) stops the run.
function offerPageError(offerId, message) {
  return Object.assign(new Error(message), { offerId });
}

export async function checkJobPageContracts(receipt, expectedPagePlan, fullBuildSitemapLocs) {
  const { ADSENSE_LOADER_FILENAME } = await import("../build-plugins/constants.ts");
  if (
    receipt?.schema !== RENDER_RECEIPT_SCHEMA ||
    !Array.isArray(receipt.pages) ||
    !Array.isArray(receipt.sitemapEntries) ||
    !Array.isArray(receipt.requestedIds)
  ) {
    throw new Error(
      "[jobs-fast] renderer receipt is missing or has an unknown schema",
    );
  }
  if (!fullBuildSitemapLocs) {
    throw new Error(
      "[jobs-fast] jobs SEO renderer did not publish the full-build sitemap allowlist",
    );
  }
  const expectedIds = [...expectedPagePlan.pagesById.keys()].sort();
  const requestedIds = receipt.requestedIds.map((id) => String(id)).sort();
  if (JSON.stringify(requestedIds) !== JSON.stringify(expectedIds)) {
    throw new Error(
      "[jobs-fast] renderer request differs from the selected full-build page plan",
    );
  }
  const expected = new Map();
  for (const [id, pages] of expectedPagePlan.pagesById) {
    const locales = new Set();
    for (const page of pages) {
      if (locales.has(page.locale)) {
        throw new Error(
          `[jobs-fast] full-build page plan contains duplicate locale ownership for ${id}:${page.locale}`,
        );
      }
      locales.add(page.locale);
      expected.set(`${id}:${page.locale}`, page.path);
    }
  }
  const pagesById = new Map();
  const actualPageKeys = new Set();
  const pathOwners = new Map();
  for (const page of receipt.pages) {
    const id = String(page?.id || "").trim();
    const locale = String(page?.locale || "");
    const route = String(page?.path || "");
    const key = `${id}:${locale}`;
    if (
      !expected.has(key) ||
      expected.get(key) !== route ||
      !LOCALES.includes(locale) ||
      !route.endsWith("/")
    ) {
      throw new Error(
        `[jobs-fast] renderer returned a page outside the full-build active page plan (${id}:${locale})`,
      );
    }
    if (actualPageKeys.has(key)) {
      throw new Error(
        `[jobs-fast] renderer returned duplicate locale page ${id}:${locale}`,
      );
    }
    actualPageKeys.add(key);
    const pathOwner = pathOwners.get(route);
    if (pathOwner && pathOwner !== id) {
      throw new Error(
        `[jobs-fast] renderer assigned one active path to multiple offers (${route})`,
      );
    }
    pathOwners.set(route, id);
    if (!pagesById.has(id)) pagesById.set(id, []);
    pagesById.get(id).push(page);
  }
  for (const [key, route] of expected) {
    if (!actualPageKeys.has(key)) {
      throw new Error(
        `[jobs-fast] renderer omitted full-build-owned active page ${key} (${route})`,
      );
    }
  }

  for (const page of receipt.pages) {
    const file = path.resolve(
      process.env.JOBS_FAST_DIST_DIR,
      page.path.replace(/^\/+|\/+$/gu, ""),
      "index.html",
    );
    const relative = path.relative(process.env.JOBS_FAST_DIST_DIR, file);
    if (
      !relative ||
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      !fs.existsSync(file)
    ) {
      throw new Error(
        "[jobs-fast] rendered offer page is missing or escaped dist",
      );
    }
    const html = fs.readFileSync(file, "utf8");
    const posting = extractJobPosting(html);
    if (!posting)
      throw offerPageError(
        page.id,
        `[jobs-fast] JobPosting JSON-LD is missing for ${page.locale} offer page`,
      );
    const errors = validateMandatoryJobPostingFields(posting);
    if (errors.length > 0) {
      throw offerPageError(
        page.id,
        `[jobs-fast] JobPosting mandatory field validation failed for ${page.locale}: ${errors.map((item) => item.field).join(", ")}`,
      );
    }
    const canonical = extractLink(html, "canonical");
    if (canonical !== `${BASE_URL}${page.path}`)
      throw offerPageError(
        page.id,
        `[jobs-fast] canonical URL mismatch for ${page.locale} offer page`,
      );
    const robots = extractRobots(html);
    const noindex = robots.some((value) => /\bnoindex\b/u.test(value));
    if (!noindex && !robots.some((value) => /\bindex\b/u.test(value))) {
      throw offerPageError(
        page.id,
        `[jobs-fast] robots directives are missing for ${page.locale} offer page`,
      );
    }
    if (!hasAdSenseRuntime(html, ADSENSE_LOADER_FILENAME) || !hasGoogleAnalyticsRuntime(html)) {
      throw new Error(
        `[jobs-fast] AdSense or Google Analytics runtime is missing for ${page.locale} offer page`,
      );
    }
    page._html = html;
    page._noindex = noindex;
    page._alternates = extractAlternates(html);
  }

  const sitemapLocs = new Set();
  for (const entry of receipt.sitemapEntries) {
    if (!entry || typeof entry !== "object") {
      throw new Error("[jobs-fast] sitemap receipt contains an invalid entry");
    }
    if (
      typeof entry.loc !== "string" ||
      entry.loc.trim() === "" ||
      entry.loc !== entry.loc.trim()
    ) {
      throw new Error("[jobs-fast] sitemap receipt contains an invalid canonical URL");
    }
    sitemapLocs.add(entry.loc);
    const variants = entry.variants ?? [];
    if (!Array.isArray(variants))
      throw new Error("[jobs-fast] sitemap receipt contains invalid locale variants");
    for (const variant of variants) {
      if (typeof variant?.loc !== "string")
        throw new Error("[jobs-fast] sitemap receipt contains an invalid locale URL");
      sitemapLocs.add(variant.loc);
    }
  }
  const renderedPageLocs = new Set(
    receipt.pages.map((page) => `${BASE_URL}${String(page?.path || "")}`),
  );
  for (const loc of sitemapLocs) {
    if (!fullBuildSitemapLocs.has(loc)) {
      throw new Error(
        `[jobs-fast] sitemap receipt route is outside the full-build locale allowlist: ${loc}`,
      );
    }
    if (!renderedPageLocs.has(loc)) {
      throw new Error(
        `[jobs-fast] sitemap receipt route has no rendered active page: ${loc}`,
      );
    }
  }
  for (const [id, pages] of pagesById) {
    const expectedPages = expectedPagePlan.pagesById.get(id) || [];
    for (const page of pages) {
      validateFullBuildActiveJobAlternates(
        page._alternates,
        expectedPages,
        page.locale,
      );
      const pageUrl = `${BASE_URL}${page.path}`;
      // The full-build allowlist comes from isActiveJobLocaleSitemapEligible,
      // including its source-content, locale and canonical checks.
      if (!page._noindex && fullBuildSitemapLocs.has(pageUrl) && !sitemapLocs.has(pageUrl)) {
        throw new Error(
          `[jobs-fast] sitemap-eligible offer page is missing from the jobs sitemap receipt: ${page.path}`,
        );
      }
      if (page._noindex && sitemapLocs.has(pageUrl)) {
        throw new Error(
          "[jobs-fast] noindex offer page is present in the jobs sitemap receipt",
        );
      }
      delete page._html;
      delete page._noindex;
      delete page._alternates;
    }
  }
}

function routeToDistFile(distDir, route) {
  if (
    typeof route !== "string" ||
    !route.startsWith("/") ||
    !route.endsWith("/")
  ) {
    throw new Error(
      `[jobs-fast] route must be an absolute trailing-slash path: ${route}`,
    );
  }
  const segments = route.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === ".."))
    throw new Error("[jobs-fast] route escaped dist");
  return path.join(distDir, ...segments, "index.html");
}

function sectionForRoute(route, slugToSection) {
  const segments = route.split("/").filter(Boolean);
  if (["en", "de", "fr"].includes(segments[0])) segments.shift();
  const section = slugToSection.get(segments[0]);
  if (!section)
    throw new Error(`[jobs-fast] cannot resolve section shard for ${route}`);
  return section;
}

function localeForRoute(route) {
  const first = route.split("/").filter(Boolean)[0];
  return ["en", "de", "fr"].includes(first) ? first : "it";
}

export function previousJobSitemapEntriesToRemove(
  previousPaths,
  currentReceiptLocs,
  fullBuildSitemapLocs,
) {
  if (
    !currentReceiptLocs ||
    typeof currentReceiptLocs.has !== "function" ||
    !fullBuildSitemapLocs ||
    typeof fullBuildSitemapLocs.has !== "function"
  ) {
    throw new Error(
      "[jobs-fast] full-build sitemap eligibility is required before removing previous routes",
    );
  }
  const oldPaths = [...new Set(Array.isArray(previousPaths) ? previousPaths : [])]
    .filter(
      (route) =>
        typeof route === "string" &&
        route.startsWith("/") &&
        route.endsWith("/"),
    );
  return oldPaths
    .map((route) => ({
      route,
      loc: `${BASE_URL}${route}`,
      locale: localeForRoute(route),
    }))
    .filter(
      ({ loc }) =>
        !currentReceiptLocs.has(loc) && !fullBuildSitemapLocs.has(loc),
    );
}

function copyRenderedRoute(sourceDist, targetDist, route) {
  const source = routeToDistFile(sourceDist, route);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile())
    throw new Error(`[jobs-fast] rendered output is missing for ${route}`);
  const target = routeToDistFile(targetDist, route);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return target;
}

function buildScopePlan(receipt, slugToSection, sourceDist, rootTemp) {
  const sections = new Map();
  const register = (route, copySource = true) => {
    const section = sectionForRoute(route, slugToSection);
    const locale = localeForRoute(route);
    const key = `${section}:${locale}`;
    if (!sections.has(key)) {
      const distDir = path.join(
        rootTemp,
        "section-payloads",
        section,
        locale,
        "dist",
      );
      sections.set(key, { section, locale, distDir, routes: new Set() });
    }
    const target = sections.get(key);
    const targetFile = routeToDistFile(target.distDir, route);
    if (!target.routes.has(route)) {
      if (copySource) copyRenderedRoute(sourceDist, target.distDir, route);
      else fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      target.routes.add(route);
    }
    return targetFile;
  };
  for (const page of receipt.pages) register(page.path);
  return { sections, register };
}

const ASSET_FAILURE_CODE = "first-party-asset-unavailable";
const JOB_OG_CARD_PATH = /^\/og\/(jobs|jobs-landscape)\/([a-z0-9][a-z0-9._-]*)\.webp$/iu;

function assetFailure(message) {
  return Object.assign(new Error(message), { code: ASSET_FAILURE_CODE });
}

export async function validateFirstPartyAssets(receipt, distDir, fetchAsset = fetch) {
  const ownersByUrl = new Map();
  for (const page of receipt.pages) {
    const file = routeToDistFile(distDir, page.path);
    const html = fs.readFileSync(file, "utf8");
    for (const asset of extractFirstPartyAssetUrls(html)) {
      const url = new URL(asset, BASE_URL).href;
      if (!ownersByUrl.has(url)) ownersByUrl.set(url, new Set());
      ownersByUrl.get(url).add(page.id);
    }
  }

  const urls = [...ownersByUrl.keys()];
  let next = 0;
  const sharedFailures = [];
  const imageFailures = [];
  // A brand logo or an OG card belongs to the offers that show it. Everything
  // else (scripts, styles, icons) is shared by every page and stops the run.
  const isOfferImage = ({ origin, pathname }) =>
    /^\/images\/brands\/./u.test(pathname) ||
    (origin === CDN_ASSET_ORIGIN && JOB_OG_CARD_PATH.test(pathname));
  const request = (url, method) => fetchAsset(url, {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: buildFastLaneRequestHeaders(),
  });
  const workers = Array.from({ length: Math.min(12, urls.length) }, async () => {
    while (next < urls.length) {
      const url = new URL(urls[next++]);
      let status = null;
      let reason;
      try {
        let response = await request(url, "HEAD");
        if (response.status === 405 || response.status === 501) {
          response = await request(url, "GET");
          await response.body?.cancel();
        }
        if (response.ok) continue;
        status = response.status;
        reason = `HTTP ${status}`;
      } catch (error) {
        reason = error?.name || "request failed";
      }
      const detail = `${url.origin}${url.pathname} ${reason}`;
      if (isOfferImage(url)) {
        imageFailures.push({ url, status, detail, ids: ownersByUrl.get(url.href) });
      } else {
        sharedFailures.push(detail);
      }
    }
  });
  await Promise.all(workers);
  if (sharedFailures.length > 0)
    throw assetFailure(
      `[jobs-fast] first-party page assets are unavailable (${sharedFailures.slice(0, 8).join("; ")})`,
    );
  console.log(`[jobs-fast] first-party assets verified=${urls.length - imageFailures.length}`);
  return imageFailures;
}

function jobOgFallbackFile(rootDir) {
  return path.resolve(
    rootDir,
    process.env.JOB_OG_DEFERRED_FALLBACKS_FILE ||
      path.join(".cache", "og-jobs", JOB_OG_DEFERRED_FALLBACKS),
  );
}

function missingJobOgCards(failures) {
  return failures.flatMap(({ url, status, ids }) => {
    const match = JOB_OG_CARD_PATH.exec(url.pathname);
    if (url.origin !== CDN_ASSET_ORIGIN || (status !== 404 && status !== 410) || !match ||
      match[2] === "archive-landing-card") return [];
    return [{ format: match[1] === "jobs-landscape" ? "landscape" : "portrait", slug: match[2], key: url.pathname.slice(1), ids }];
  });
}

async function renderAndUploadJobOgCards(rootDir, cards, candidates, tempDir) {
  const outDir = path.join(tempDir, "job-og-dist");
  try {
    const { renderJobOgImages } = await import("../build-plugins/jobOgImagesPlugin.ts");
    const deadline = Date.now() + 45_000;
    for (const format of ["portrait", "landscape"]) {
      const wantedIds = new Set(cards.filter((card) => card.format === format).flatMap(({ ids }) => [...ids]));
      if (wantedIds.size === 0 || Date.now() >= deadline) continue;
      const jobs = candidates.filter(({ id }) => wantedIds.has(id)).map(({ job }) => job);
      await renderJobOgImages(rootDir, jobs, {
        format,
        includeArchive: false,
        outDir,
        cacheRoot: path.join(tempDir, "job-og-cache"),
        budgetMs: Math.max(0, deadline - Date.now()),
      });
    }
  } catch (error) {
    console.warn(`[jobs-fast] job OG render unavailable; trying the build fallback: ${error.message}`);
  }
  const uploadKeys = [...new Set(cards.map(({ key }) => key))].filter(
    (key) => fs.existsSync(path.join(outDir, key)),
  );
  for (let index = 0; index < uploadKeys.length; index += 4) {
    await Promise.all(uploadKeys.slice(index, index + 4).map((key) => runChild("bash", [
      path.join(rootDir, "scripts/lib/upload-cdn-file.sh"),
      "--create-if-absent",
      path.join(outDir, key),
      key,
      "public,max-age=86400",
    ])));
  }
  if (uploadKeys.length > 0 && !purgeCdnAssets(uploadKeys)) {
    console.warn("[jobs-fast] job OG CDN purge was not confirmed; validating served URLs");
  }
  return uploadKeys.length;
}

export function filterAssetDeferredOffers(receipt, deferredIds) {
  if (deferredIds.size === 0) return receipt;
  return {
    ...receipt,
    pages: receipt.pages.filter(({ id }) => !deferredIds.has(id)),
    sitemapEntries: (receipt.sitemapEntries || []).filter(({ id }) => !deferredIds.has(id)),
    // The hub grids were rendered before asset validation and can link to any
    // selected offer. Defer those grids while publishing the healthy details.
    hubUpdates: [],
  };
}

// The shard push rewrites its own staged copy. Use the same offloader on a
// separate copy here to check the URLs and bytes that will actually be served.
export function prepareOffloadedPages(rootDir, pages, sourceDist, stagingRoot, fallbackFile = jobOgFallbackFile(rootDir)) {
  const stage = path.join(stagingRoot, "offload");
  const distDir = path.join(stage, "dist");
  if (pages.length === 0) return distDir;

  const files = pages.map((page) => {
    const input = routeToDistFile(sourceDist, page.path);
    const output = routeToDistFile(distDir, page.path);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(input, output);
    return path.relative(distDir, output).split(path.sep).join("/");
  });
  const fileList = path.join(stage, "files.txt");
  fs.writeFileSync(fileList, files.join("\0"));
  const result = spawnSync(
    process.execPath,
    [path.join(rootDir, "scripts/offload-generated-images-cdn.mjs"), "--files-from", fileList],
    {
      cwd: stage,
      env: {
        ...process.env,
        CDN_BASE: CDN_ASSET_ORIGIN,
        JOB_OG_DEFERRED_FALLBACKS_FILE: fallbackFile,
      },
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.status !== 0)
    throw new Error(
      `[jobs-fast] CDN rewrite failed: ${(result.stderr || result.stdout || result.error?.message || "").trim()}`,
    );
  return distDir;
}

export async function prepareFastJobAssets(rootDir, receipt, candidates, distDir, tempDir, dryRun, fetchAsset = fetch) {
  let fallbackFile = jobOgFallbackFile(rootDir);
  let offloadedDist = prepareOffloadedPages(rootDir, receipt.pages, distDir, tempDir, fallbackFile);
  let failures = await validateFirstPartyAssets(receipt, offloadedDist, fetchAsset);
  const missingCards = missingJobOgCards(failures);
  if (!dryRun && missingCards.length > 0) {
    const attempted = await renderAndUploadJobOgCards(rootDir, missingCards, candidates, tempDir);
    if (attempted > 0) failures = await validateFirstPartyAssets(receipt, offloadedDist, fetchAsset);
  }
  const fallbackCards = missingJobOgCards(failures).filter(({ format }) => format === "portrait");
  if (fallbackCards.length > 0) {
    const existing = fs.existsSync(fallbackFile) ? readJsonFile(fallbackFile) : [];
    fallbackFile = path.join(tempDir, JOB_OG_DEFERRED_FALLBACKS);
    fs.writeFileSync(fallbackFile, JSON.stringify([
      ...new Set([...(Array.isArray(existing) ? existing : []), ...fallbackCards.map(({ slug }) => slug)]),
    ]));
    console.log(`[jobs-fast] job OG fallback cards=${new Set(fallbackCards.map(({ slug }) => slug)).size}`);
    offloadedDist = prepareOffloadedPages(rootDir, receipt.pages, distDir, tempDir, fallbackFile);
    failures = await validateFirstPartyAssets(receipt, offloadedDist, fetchAsset);
  }
  // Offer ID -> the image that is missing.
  const deferredReasons = new Map(
    failures.flatMap(({ ids, detail }) => [...ids].map((id) => [id, `unavailable image ${detail}`])),
  );
  return { offloadedDist, fallbackFile, deferredIds: new Set(deferredReasons.keys()), deferredReasons };
}

export function writeDryRunParityDiff(live, rendered, directory) {
  fs.mkdirSync(directory, { recursive: true });
  const livePath = path.join(directory, "live.html");
  const renderedPath = path.join(directory, "rendered.html");
  fs.writeFileSync(livePath, live);
  fs.writeFileSync(renderedPath, rendered);

  const liveBytes = Buffer.from(live);
  const renderedBytes = Buffer.from(rendered);
  let byteOffset = 0;
  while (byteOffset < Math.min(liveBytes.length, renderedBytes.length) &&
    liveBytes[byteOffset] === renderedBytes[byteOffset]) byteOffset++;
  let charOffset = 0;
  while (charOffset < Math.min(live.length, rendered.length) &&
    live[charOffset] === rendered[charOffset]) charOffset++;
  const context = (html) => html.slice(Math.max(0, charOffset - 400), charOffset + 400);

  // Count contiguous changed line blocks, without dumping the full diff.
  const diff = spawnSync("git", [
    "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv",
    "--text", "--unified=0", "--", livePath, renderedPath,
  ], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });

  return {
    byteOffset,
    liveBytes: liveBytes.length,
    renderedBytes: renderedBytes.length,
    changedBlocks: diff.status === 1 ? (diff.stdout.match(/^@@ /gmu) || []).length : "unavailable",
    liveContext: context(live),
    renderedContext: context(rendered),
  };
}

const RELATED_JOB_SECTION = /<section class=(?:"related"|related)><h2>[^<]*<\/h2><ul class=(?:"rul"|rul)>[\s\S]*?<\/ul><\/section>/u;
// Match the job renderer's marked article list, including HTML-minified attributes.
const RELATED_ARTICLE_SECTION = /<section class="related s-Duf2at" data-relevant-articles=(?:"1"|1)><h2 class=(?:"s-F8Mkz3"|s-F8Mkz3)>[^<]*<\/h2><ul class=(?:"s-QkRjp8"|s-QkRjp8)>(?:(?!<\/?section\b)[\s\S])*?<\/ul><\/section>/u;


export function pruneAssetDeferredRelatedLinks(html, deferredLocs) {
  return html.replace(RELATED_JOB_SECTION, (section) => {
    const card = /<li class=(?:"rj"|rj)><a(?=[\s>])[^>]*>[\s\S]*?<\/li>/gu;
    let retained = 0;
    const updated = section.replace(card, (item) => {
      const anchor = scanMarkupStartTags(item, "a")[0];
      if (anchor && readAttr(anchor.raw, "class") === "rja" &&
        deferredLocs.has(readAttr(anchor.raw, "href"))) return "";
      retained += 1;
      return item;
    });
    return retained === 0 && updated !== section ? "" : updated;
  });
}

function renderJobHtmlWithEdgeHead(rendered) {
  const head = scanMarkupStartTags(rendered, "head")[0];
  const withArticlesApi = head && isArticlesApiBaseInjectionActive()
    ? rendered.slice(0, head.end) + articlesApiBaseScriptTag() + rendered.slice(head.end)
    : rendered;
  return head && isAgentSearchMetaActive()
    ? withArticlesApi.replace(/<\/head\s*>/iu, (closingHead) => AGENT_SEARCH_HEAD_HTML + closingHead)
    : withArticlesApi;
}

// The minifier leaves a mailto href unquoted and Cloudflare rewrites it quoted.
const UNQUOTED_MAILTO_HREF = /(<a\s(?:[^<>]*\s)?)href=(mailto:[^\s"'<>`=]+)(?=[\s>])/gu;
const quoteMailtoHrefs = (html) => html.replace(UNQUOTED_MAILTO_HREF, '$1href="$2"');

export function normalizeJobHtmlForParity(live, rendered, expectedRelatedHrefs) {
  // Retain every byte outside the renderer-owned related lists and edge additions.
  const liveWithoutChallenge = live.replace(/<script>([\s\S]*?)<\/script>/giu, (script, body, offset) => {
    const rest = live.slice(offset + script.length);
    return /^\s*<\/body>/iu.test(rest) &&
      body.startsWith("(function(){") &&
      body.includes("window.__CF$cv$params=") &&
      body.includes("/cdn-cgi/challenge-platform/scripts/jsd/main.js")
      ? ""
      : script;
  });
  const edgeRendered = renderJobHtmlWithEdgeHead(rendered);
  const renderedRelated = edgeRendered.match(RELATED_JOB_SECTION)?.[0] || "";
  const renderedRelatedHrefs = scanMarkupStartTags(renderedRelated, "a")
    .filter(({ raw }) => readAttr(raw, "class") === "rja")
    .map(({ raw }) => readAttr(raw, "href"));
  // Ignore snapshot drift only after the current rendered selection matches its plan.
  // Missing, replaced, or reordered rendered links retain their comparison block.
  const relatedMatchesPlan = Array.isArray(expectedRelatedHrefs) &&
    JSON.stringify(renderedRelatedHrefs) === JSON.stringify(expectedRelatedHrefs);
  return {
    live: quoteMailtoHrefs(restoreCloudflareEmails(stripFastPageGeneration(liveWithoutChallenge)))
      .replace(RELATED_JOB_SECTION, "").replace(RELATED_ARTICLE_SECTION, ""),
    rendered: quoteMailtoHrefs(relatedMatchesPlan ? edgeRendered.replace(RELATED_JOB_SECTION, "") : edgeRendered)
      .replace(RELATED_ARTICLE_SECTION, ""),
    relatedMatchesPlan,
  };
}

/** The page served is the page this lane renders: same criterion as the dry-run parity check. */
export function isSameFastJobPage(live, rendered, expectedRelatedHrefs) {
  const comparison = normalizeJobHtmlForParity(live, rendered, expectedRelatedHrefs);
  return comparison.relatedMatchesPlan && comparison.live === comparison.rendered;
}

export function dryRunParityStrategy(dryRun, adoptionEnabled) {
  if (!dryRun) return "off";
  return adoptionEnabled ? "adoption-proof" : "live-sample";
}

const dryRunParityPageKey = ({ locale, path }) => JSON.stringify([locale, path]);

export function hasCompleteDryRunAdoptionProof(expectedPages, renderedPages, identicalPages) {
  if (!expectedPages.length || expectedPages.length !== renderedPages.length) return false;
  const expectedKeys = new Set(expectedPages.map(dryRunParityPageKey));
  const renderedKeys = new Set(renderedPages.map(dryRunParityPageKey));
  const identicalKeys = new Set(identicalPages.map(dryRunParityPageKey));
  return expectedKeys.size === expectedPages.length &&
    renderedKeys.size === renderedPages.length &&
    identicalKeys.size === identicalPages.length &&
    expectedKeys.size === renderedKeys.size &&
    [...expectedKeys].every((key) => renderedKeys.has(key)) &&
    renderedKeys.size === identicalKeys.size &&
    [...renderedKeys].every((key) => identicalKeys.has(key)) &&
    LOCALES.every((locale) =>
      expectedPages.some((page) => page.locale === locale) &&
      renderedPages.some((page) => page.locale === locale));
}

/** Select only an offer whose every locale page was already proved identical by adoption. */
export function selectProvenDryRunParitySample(receipt, provenIds) {
  for (const id of provenIds) {
    if (LOCALES.every((locale) =>
      receipt.pages.some((page) => page.id === id && page.locale === locale))) {
      return { id };
    }
  }
  throw new Error(
    "[jobs-fast] dry-run adoption found no identical live offer for byte-parity sampling",
  );
}

function describeFastJobPageDifference(live, rendered, expectedRelatedHrefs) {
  const comparison = normalizeJobHtmlForParity(live, rendered, expectedRelatedHrefs);
  let at = 0;
  while (at < comparison.live.length && comparison.live[at] === comparison.rendered[at]) at += 1;
  const around = (html) => JSON.stringify(html.slice(Math.max(0, at - 80), at + 80));
  return `related_matches_plan=${comparison.relatedMatchesPlan} live=${around(comparison.live)} rendered=${around(comparison.rendered)}`;
}

async function verifyDryRunParity(receipt, batchIds, liveEligibleSample, offloadedDist, tempDir) {
  let compared = 0;
  for (const locale of LOCALES) {
    const sample = receipt.pages.find(
      (page) => page.id === liveEligibleSample.id && page.locale === locale,
    );
    if (!sample)
      throw new Error(
        `[jobs-fast] parity sample was not rendered in ${locale}`,
      );
    const live = await fetchLiveText(`${BASE_URL}${sample.path}`);
    const expected = fs.readFileSync(routeToDistFile(offloadedDist, sample.path), "utf8");
    const comparison = normalizeJobHtmlForParity(live, expected, sample.relatedHrefs);
    if (!comparison.relatedMatchesPlan || comparison.live !== comparison.rendered) {
      const directory = process.env.JOBS_FAST_PARITY_ARTIFACT_DIR || path.join(tempDir, "parity-diff");
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "live.html"), live);
      fs.writeFileSync(path.join(directory, "rendered.html"), expected);
      const { byteOffset, liveBytes, renderedBytes, changedBlocks, liveContext, renderedContext } =
        writeDryRunParityDiff(comparison.live, comparison.rendered, path.join(directory, "comparison"));
      console.error(`[jobs-fast] parity diff (normalized) locale=${locale} path=${sample.path} related_matches_plan=${comparison.relatedMatchesPlan} first_byte_offset=${byteOffset} live_bytes=${liveBytes} rendered_bytes=${renderedBytes} changed_blocks=${changedBlocks}`);
      console.error(`[jobs-fast] parity live context=${JSON.stringify(liveContext)}`);
      console.error(`[jobs-fast] parity rendered context=${JSON.stringify(renderedContext)}`);
      throw new Error(
        `[jobs-fast] dry-run byte parity failed for ${locale} sample (${sample.path}); no pages were published`,
      );
    }
    compared += 1;
  }
  console.log(
    `[jobs-fast] dry-run byte parity=identical normalized=true sample_pages=${compared} offers=${batchIds.length}`,
  );
}

// A run swaps at most the old addresses of its own batch, a few hundred URLs.
// Above the cap nothing is removed: the next full deploy rewrites the sitemaps.
export const MAX_SITEMAP_REMOVALS_PER_RUN = 1000;

export function assertFastJobSitemapTargets(paths) {
  for (const pathname of paths) {
    if (resolveEdgePushedFileEntry(pathname)?.producer !== "jobs-fast") {
      throw new Error(`[jobs-fast] sitemap ${pathname} belongs to the full Pages deploy or has no jobs-fast Worker route`);
    }
  }
}

/**
 * Sitemap changes of one batch. The only URL this lane takes out is the previous
 * address of an offer whose new address, in the same language, enters a sitemap
 * in this very run. Everything else that looks stale is counted and left to the
 * full deploy, which rewrites every job sitemap from its own data.
 *
 * @param {Array<{ id: string, previousPaths?: string[] }>} offers the batch
 */
export async function prepareSitemapUpdates(
  receipt,
  tempDir,
  offers,
  fullBuildSitemapLocs,
  fullBuildActiveJobDetailLocs,
  liveJobsSitemapXml,
  fetchText = fetchLiveText,
) {
  const sitemapDir = path.join(tempDir, "sitemap-payload");
  fs.mkdirSync(sitemapDir, { recursive: true });
  const updates = new Map();
  const entries = Array.isArray(receipt.sitemapEntries)
    ? receipt.sitemapEntries
    : [];
  const currentLocs = new Set(
    entries.flatMap((entry) => [
      entry.loc,
      ...(entry.variants || []).map((variant) => variant.loc),
    ]),
  );
  const variants = new Map();
  for (const entry of entries) {
    for (const variant of entry.variants || []) {
      const key = `${variant.cantonSlug}:${variant.locale}`;
      if (!variants.has(key)) variants.set(key, []);
      variants.get(key).push({ id: entry.id, variant });
    }
  }

  const indexXml = await fetchText(`${BASE_URL}/sitemap-index.xml`);
  const liveFiles = new Map();
  const jobsXml =
    liveJobsSitemapXml ??
    (await fetchText(`${BASE_URL}/sitemap-jobs.xml`));
  liveFiles.set("sitemap-jobs.xml", jobsXml);
  const loadFile = async (filename) => {
    if (liveFiles.has(filename)) return liveFiles.get(filename);
    const published = indexXml.includes(
      `https://frontaliereticino.ch/${filename}`,
    );
    const xml = published ? await fetchText(`${BASE_URL}/${filename}`) : "";
    liveFiles.set(filename, xml);
    return xml;
  };

  const activeSitemapSources = new Map([["/sitemap-jobs.xml", jobsXml]]);
  const legacyPagesFiles = [];
  for (const filename of listActiveJobSitemapFilenames(indexXml)) {
    if (filename === "sitemap-jobs.xml") continue;
    if (isAuthoritativeJobSitemapShardFilename(filename)) {
      legacyPagesFiles.push(filename);
      continue;
    }
    assertFastJobSitemapTargets([`/${filename}`]);
    activeSitemapSources.set(`/${filename}`, await loadFile(filename));
  }
  if (legacyPagesFiles.length > 0) {
    console.log(`[jobs-fast] full Pages deploy owns sitemap files=${legacyPagesFiles.join(",")}`);
  }

  // Offer ID + language whose new address is in a sitemap once this run ends.
  const listed = new Set();
  const italianCandidates = entries.filter(
    (entry) =>
      typeof entry?.loc === "string" &&
      entry.loc.startsWith(`${BASE_URL}/`) &&
      localeForRoute(entry.loc.slice(BASE_URL.length)) === "it",
  );
  const legacyLocs = new Set();
  if (italianCandidates.length > 0) {
    for (const filename of legacyPagesFiles) {
      for (const loc of extractXmlLocs(await loadFile(filename))) legacyLocs.add(loc);
    }
  }
  // A full file never stops the batch: its pages go live, the addresses over the
  // cap wait for the full deploy, and sitemap-new-jobs.xml lists the new jobs.
  const fitInFile = (filename, xml, rows) => {
    const { fitting, waiting, liveCount } = fitSitemapEntries(xml, rows);
    if (waiting.length > 0) {
      console.log(
        `::warning title=Job sitemap full::[jobs-fast] ${filename} has ${liveCount} of ${SITEMAP_SHARD_CAP} URLs: added=${fitting.length} waiting for the full deploy=${waiting.length}`,
      );
    }
    return fitting;
  };
  const italianEntries = fitInFile(
    "sitemap-jobs.xml",
    jobsXml,
    italianCandidates.filter((entry) => !legacyLocs.has(entry.loc)),
  );
  for (const { id, loc } of italianCandidates)
    if (legacyLocs.has(loc)) listed.add(`${id}:it`);
  for (const { id } of italianEntries) listed.add(`${id}:it`);

  const additions = new Map();
  for (const [key, rows] of variants) {
    const [cantonSlug, locale] = key.split(":");
    const filename = selectJobVariantShardFilename(indexXml, cantonSlug, locale);
    if (!listJobVariantShardFilenames(indexXml, cantonSlug, locale).includes(filename)) {
      console.log(`[jobs-fast] full Pages deploy must index sitemap shard=${filename}`);
      continue;
    }
    assertFastJobSitemapTargets([`/${filename}`]);
    const added = new Set(
      fitInFile(filename, await loadFile(filename), rows.map(({ variant }) => variant)),
    );
    if (added.size === 0) continue;
    additions.set(filename, [...added]);
    for (const { id, variant } of rows)
      if (added.has(variant)) listed.add(`${id}:${locale}`);
  }

  const replacedLocs = (offers || []).flatMap(({ id, previousPaths }) =>
    previousJobSitemapEntriesToRemove(previousPaths, currentLocs, fullBuildSitemapLocs)
      // An address another active offer has now is that offer's page.
      .filter(({ loc, locale }) => listed.has(`${id}:${locale}`) && !fullBuildActiveJobDetailLocs.has(loc))
      .map(({ loc }) => loc),
  );
  let removalsByPath = routeActiveJobSitemapRemovals(replacedLocs, activeSitemapSources);
  const removalCount = [...removalsByPath.values()].reduce((count, locs) => count + locs.size, 0);
  let refusedRemovals = new Map();
  if (removalCount > MAX_SITEMAP_REMOVALS_PER_RUN) {
    refusedRemovals = removalsByPath;
    removalsByPath = new Map();
    const sample = [...refusedRemovals.values()].flatMap((locs) => [...locs]).slice(0, 5);
    console.log(
      `::error title=Job sitemap removals blocked::[jobs-fast] ${removalCount} removals are over the cap of ${MAX_SITEMAP_REMOVALS_PER_RUN}: none was made. Compare the lane addresses with the full deploy. Examples: ${sample.join(" ")}`,
    );
  }

  const leftForDeploy = [...stalePublishedActiveJobDetailLocs(
    activeSitemapSources,
    fullBuildSitemapLocs,
    getEmittedJobCategoryHubLocs(),
    { isEditorialLandingSlug: (slug) => resolveEditorialJobLandingDescriptor(slug) !== null },
  )].reduce(
    (count, [pathname, locs]) =>
      count + [...locs].filter((loc) => !removalsByPath.get(pathname)?.has(loc)).length,
    0,
  );
  console.log(
    `[jobs-fast] sitemap addresses replaced by this run=${removalCount} da togliere al prossimo deploy=${leftForDeploy}`,
  );

  const rootRemovals = removalsByPath.get("/sitemap-jobs.xml") || new Set();
  if (italianEntries.length > 0 || rootRemovals.size > 0) {
    updates.set(
      "/sitemap-jobs.xml",
      mergeFastJobsSitemap(jobsXml, italianEntries, { removeLocs: [...rootRemovals] }),
    );
  }
  const shardFilenames = new Set([
    ...additions.keys(),
    ...[...removalsByPath.keys()].map((pathname) => pathname.slice(1)),
  ]);
  shardFilenames.delete("sitemap-jobs.xml");
  for (const filename of shardFilenames) {
    updates.set(
      `/${filename}`,
      mergeFastJobVariantShard(await loadFile(filename), additions.get(filename) || [], {
        removeLocs: [...(removalsByPath.get(`/${filename}`) || [])],
      }),
    );
  }
  assertFastJobSitemapTargets(updates.keys());
  return {
    ...writeSitemapPayloads(updates, sitemapDir),
    removalsByPath,
    blockedRemovals: refusedRemovals.size > 0 ? removalCount : 0,
    refusedRemovals,
  };
}

function writeSitemapPayloads(updates, sitemapDir) {
  for (const [pathname, xml] of updates) {
    if (
      typeof xml !== "string" ||
      !xml.startsWith("<?xml") ||
      !xml.includes("</")
    ) {
      throw new Error(`[jobs-fast] merged sitemap is malformed: ${pathname}`);
    }
    fs.writeFileSync(path.join(sitemapDir, pathname.slice(1)), xml);
  }
  return { updates, sitemapDir };
}

function shardPurgeBatches(originUrls) {
  const urls = new Set();
  for (const [route, originUrl] of originUrls) {
    urls.add(`https://${APEX_HOST}${route}`);
    urls.add(originUrl);
    urls.add(new URL(route, originUrl).href);
  }
  const values = [...urls];
  const batches = [];
  for (let index = 0; index < values.length; index += MAX_TARGETED_FILES) {
    batches.push(values.slice(index, index + MAX_TARGETED_FILES));
  }
  return batches;
}

async function purgePublishedShardPages(
  rootDir,
  originUrls,
  heartbeat,
) {
  if (!process.env.CF_API_TOKEN)
    throw new Error(
      "[jobs-fast] CF_API_TOKEN is required to purge updated shard pages",
    );
  const batches = shardPurgeBatches(originUrls);
  for (const urls of batches) {
    heartbeat.assertHealthy();
    const result = await runChild(
      process.execPath,
      [
        path.join(rootDir, "scripts/cf-purge-cache.mjs"),
        `--files=${urls.join(",")}`,
      ],
      (running) => heartbeat.setChild(running),
    );
    heartbeat.setChild(null);
    heartbeat.assertHealthy();
    if (result.error) throw result.error;
    if (result.code !== 0)
      throw new Error(
        `[jobs-fast] section-page cache purge failed (exit ${result.code})`,
      );
  }
  console.log(
    `[jobs-fast] shard page cache purges=${batches.length} urls=${batches.reduce((count, batch) => count + batch.length, 0)}`,
  );
}

function extractXmlLocs(xml) {
  return new Set(
    [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gu)].map((match) =>
      match[1].trim(),
    ),
  );
}

function extractSitemapUrls(xml) {
  const urls = extractXmlLocs(xml);
  for (const match of String(xml).matchAll(/\bhref\s*=\s*["']([^"']+)['"]/gu))
    urls.add(match[1].trim());
  return urls;
}

/**
 * Live sitemaps that list job pages with their languages. sitemap-jobs.xml alone
 * misses the jobs in its continuations and the new ones it had no room for: the
 * hub cards would drop them.
 */
export async function loadLiveListedJobsXml(jobsXml, fetchText = fetchLiveText) {
  const indexXml = await fetchText(`${BASE_URL}/sitemap-index.xml`);
  const parts = [jobsXml];
  for (const filename of listActiveJobSitemapFilenames(indexXml))
    if (isAuthoritativeJobSitemapShardFilename(filename))
      parts.push(await fetchText(`${BASE_URL}/${filename}`));
  parts.push((await fetchText(`${BASE_URL}${NEW_JOBS_SITEMAP_PATH}`, { allowMissing: true })) ?? "");
  return parts.join("\n");
}

export function buildFastLaneHubVisibleJobIdsByLocale(
  jobs,
  selectedIds,
  liveJobsSitemapXml,
  { buildCanonicalJobDetailPath, resolveJobCanton },
) {
  if (!Array.isArray(jobs) || !Array.isArray(selectedIds))
    throw new Error("[jobs-fast] hub visibility inputs must be arrays");
  const liveUrls = extractSitemapUrls(liveJobsSitemapXml);
  const selected = new Set(
    selectedIds.map((id) => String(id).trim()).filter(Boolean),
  );
  const visibleByLocale = {};
  for (const locale of LOCALES) {
    const visible = new Set(selected);
    for (const job of jobs) {
      const id = stableJobId(job);
      if (!id || visible.has(id)) continue;
      const slug = localizedActiveJobSlug(job, locale);
      if (!slug) continue;
      const path = buildCanonicalJobDetailPath(
        locale,
        job,
        slug,
        resolveJobCanton(job),
      );
      if (liveUrls.has(`${BASE_URL}${path}`)) visible.add(id);
    }
    visibleByLocale[locale] = [...visible].sort();
  }
  return visibleByLocale;
}

function hubCardHrefs(block) {
  return scanMarkupStartTags(block, "a")
    .filter(({ raw }) => readAttr(raw, "class").split(/\s+/u).includes("jc-link"))
    .map(({ raw }) => readAttr(raw, "href"));
}

/** A fast hub may not remove a held card before the full release does. */
function hasHeldWorkplaceHubCard(html, workplaceHeldPaths) {
  return hubCardHrefs(html).some((href) => {
    let url;
    try { url = new URL(href, BASE_URL); } catch { return false; }
    return url.origin === BASE_URL && workplaceHeldPaths.has(url.pathname.replace(/\/+$/, "") + "/");
  });
}

export async function prepareFastLaneHubUpdates(updates, { workplaceHeldPaths, readHub, write }) {
  const written = [];
  const deferred = [];
  for (const update of updates) {
    const live = await readHub(update.path);
    if (workplaceHeldPaths.size && hasHeldWorkplaceHubCard(live, workplaceHeldPaths)) {
      console.log(`[jobs-fast] Held job card stays in the live hub until full publish: ${update.path}`);
      deferred.push(update);
      continue;
    }
    await write(update, live);
    written.push(update);
  }
  return { written, deferred };
}

/**
 * The published hub with the list of this run. The clean-up does not depend on the
 * list: a hub that stored edge additions is rewritten even if its list is the same.
 */
export async function patchLiveHubPage(update, live) {
  const html = stripEdgeAdditions(live);
  if (update.kind === "ticino") {
    const { applyTiHubLatestJobsSlot } = await import("../build-plugins/shared/tiHubLatestJobs.ts");
    const result = applyTiHubLatestJobsSlot(html, String(update.block || ""));
    if (result.outcome === "no-slot")
      throw new Error(`[jobs-fast] Ticino hub latest-jobs slot is missing: ${update.path}`);
    return result.html;
  }
  if (update.kind === "canton-list") {
    const { replaceCantonJobListingGrid } = await import("../build-plugins/shared/cantonJobListingGrid.ts");
    return replaceCantonJobListingGrid(html, String(update.grid || ""));
  }
  throw new Error(`[jobs-fast] unknown hub update kind ${update.kind}`);
}

export async function assertHubUpdateSelection(update, html) {
  let startMarker;
  let endMarker;
  if (update.kind === "ticino") {
    const { TI_HUB_LATEST_JOBS_MARKER } = await import("../build-plugins/shared/tiHubLatestJobs.ts");
    startMarker = `<section ${TI_HUB_LATEST_JOBS_MARKER}>`;
    endMarker = "</section>";
  } else if (update.kind === "canton-list") {
    const { CANTON_LISTING_GRID_START, CANTON_LISTING_GRID_END } =
      await import("../build-plugins/shared/cantonJobListingGrid.ts");
    startMarker = CANTON_LISTING_GRID_START;
    endMarker = CANTON_LISTING_GRID_END;
  } else {
    throw new Error(`[jobs-fast] unknown hub update kind ${update.kind}`);
  }
  const expected = update.kind === "ticino" ? update.block : update.grid;
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  if (!expected || start < 0 || html.indexOf(startMarker, start + 1) >= 0 || end < 0 ||
    JSON.stringify(hubCardHrefs(html.slice(start, end))) !== JSON.stringify(hubCardHrefs(expected))) {
    throw new Error(`[jobs-fast] hub/list selection differs for ${update.path}`);
  }
}

export async function publishPreparedFastBatch({
  queueHubs, writeShards, purgeShards, writeSitemaps, verifyDetails, saveJobs,
  verifyHub, acknowledgeHubs, assertWriterHealthy,
}) {
  assertWriterHealthy();
  await queueHubs();
  const pushes = await writeShards();
  const readyScopes = await purgeShards(pushes);
  const result = await verifyDetails(readyScopes);
  await writeSitemaps();
  assertWriterHealthy();
  await saveJobs();
  const verifiedHubs = [];
  for (const update of result.hubUpdates) {
    assertWriterHealthy();
    try {
      await verifyHub(update);
      verifiedHubs.push(update.path);
    } catch (error) {
      console.warn(`[jobs-fast] hub pending retry path=${update.path}: ${error.message}`);
    }
  }
  assertWriterHealthy();
  if (verifiedHubs.length > 0) await acknowledgeHubs(verifiedHubs);
  return { ...result, verifiedHubs };
}

export async function verifyPublishedDetails(
  receipt,
  sourceDist,
  fetchText,
) {
  const { ADSENSE_LOADER_FILENAME } = await import("../build-plugins/constants.ts");
  const pagesById = new Map();
  for (const page of receipt.pages || []) {
    if (!pagesById.has(page.id)) pagesById.set(page.id, []);
    pagesById.get(page.id).push(page);
  }
  // Paths whose live page was fetched (HTTP 200) and is not noindex: the only
  // URLs sitemap-new-jobs.xml may list from this run.
  const liveIndexablePaths = new Set();
  for (const page of receipt.pages || []) {
    const html = await fetchText(`${BASE_URL}${page.path}`);
    const posting = extractJobPosting(html);
    const sourceHtml = fs.readFileSync(
      routeToDistFile(sourceDist, page.path),
      "utf8",
    );
    const sourcePosting = extractJobPosting(sourceHtml);
    if (!posting || validateMandatoryJobPostingFields(posting).length > 0) {
      throw new Error(
        `[jobs-fast] live JobPosting contract failed for ${page.locale} ${page.path}`,
      );
    }
    if (
      !sourcePosting ||
      JSON.stringify(posting) !== JSON.stringify(sourcePosting)
    ) {
      throw new Error(
        `[jobs-fast] live JobPosting differs from the rendered offer for ${page.locale} ${page.path}`,
      );
    }
    if (extractLink(html, "canonical") !== `${BASE_URL}${page.path}`) {
      throw new Error(
        `[jobs-fast] live canonical mismatch for ${page.locale} ${page.path}`,
      );
    }
    if (
      !hasAdSenseRuntime(html, ADSENSE_LOADER_FILENAME) ||
      !hasGoogleAnalyticsRuntime(html)
    ) {
      throw new Error(
        `[jobs-fast] live AdSense or analytics runtime is missing for ${page.locale} ${page.path}`,
      );
    }
    const robots = extractRobots(html);
    const sourceRobots = extractRobots(sourceHtml);
    if (
      robots.some((value) => /\bnoindex\b/u.test(value)) !==
      sourceRobots.some((value) => /\bnoindex\b/u.test(value))
    ) {
      throw new Error(
        `[jobs-fast] live robots directive differs from the rendered offer for ${page.locale} ${page.path}`,
      );
    }
    const alternates = extractAlternates(html);
    const expectedPages = pagesById.get(page.id) || [];
    validateFullBuildActiveJobAlternates(
      alternates,
      expectedPages,
      `live ${page.path}`,
    );
    if (!robots.some((value) => /\bnoindex\b/u.test(value)))
      liveIndexablePaths.add(page.path);
  }

  console.log(`[jobs-fast] live detail verification=passed pages=${receipt.pages.length}`);
  return { liveIndexablePaths };
}

export async function verifyPublishedSitemaps(
  { updates, removalsByPath },
  fetchText = fetchLiveText,
  {
    attempts = 6,
    initialDelayMs = 1_500,
    wait = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
    assertWriterHealthy = () => {},
    log = console,
  } = {},
) {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("[jobs-fast] invalid sitemap readback attempts");
  const digest = (xml) => createHash("sha256").update(xml, "utf8").digest("hex");
  let verifiedNewJobLocs = null;
  for (const [pathname, expectedXml] of updates) {
    const payloadDigest = digest(expectedXml);
    const payloadLocs = extractXmlLocs(expectedXml);
    const removedLocs = removalsByPath.get(pathname) || [];
    for (let attempt = 1; attempt <= attempts; attempt++) {
      assertWriterHealthy();
      let liveXml;
      let readError;
      try {
        liveXml = await fetchText(`${BASE_URL}${pathname}`);
      } catch (error) {
        readError = error;
      }
      assertWriterHealthy();
      // The Worker legitimately drops URLs from the rolling 72-hour sitemap
      // between upload and readback. Compare with that same cutoff at read time.
      const expectedLocs = pathname === NEW_JOBS_SITEMAP_PATH
        ? extractXmlLocs(pruneNewJobsSitemapForServing(expectedXml))
        : payloadLocs;
      const servedLocs = extractXmlLocs(liveXml ?? "");
      const servedDigest = typeof liveXml === "string" ? digest(liveXml) : null;
      const complete = typeof liveXml === "string"
        && /^\s*(?:<\?xml[^>]*\?>\s*)?<urlset(?:\s|>)/u.test(liveXml)
        && !/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(liveXml)
        && XMLValidator.validate(liveXml) === true;
      const missing = [...expectedLocs].filter((loc) => !servedLocs.has(loc));
      const retained = [...removedLocs].filter((loc) => servedLocs.has(loc));
      const evidence = JSON.stringify({
        path: pathname, attempt, attempts, payloadDigest, servedDigest,
        payloadLocs: payloadLocs.size, expectedLocs: expectedLocs.size, servedLocs: servedLocs.size,
        missing: missing.length, missingSample: missing.slice(0, 3),
        retained: retained.length, retainedSample: retained.slice(0, 3),
        error: readError?.message ?? (!complete ? "incomplete sitemap response" : undefined),
      });
      if (complete && missing.length === 0 && retained.length === 0) {
        log.log(`[jobs-fast] sitemap readback verified ${evidence}`);
        if (pathname === NEW_JOBS_SITEMAP_PATH) verifiedNewJobLocs = servedLocs;
        break;
      }
      if (attempt === attempts) {
        throw new Error(`[jobs-fast] live sitemap ${pathname} readback failed: ${evidence}`);
      }
      log.warn(`[jobs-fast] sitemap readback pending ${evidence}`);
      await wait(initialDelayMs * 2 ** (attempt - 1));
    }
  }
  log.log(`[jobs-fast] live sitemap verification=passed files=${updates.size}`);
  return { verifiedNewJobLocs };
}

/**
 * sitemap-new-jobs.xml rows of this run: only locs whose page this run published
 * and verified live (HTTP 200, not noindex), so a listed URL is always a live,
 * indexable page. Pure: unit-tested.
 */
export function newJobsSitemapBlocksForRun(receipt, liveIndexablePaths, baseUrl = BASE_URL) {
  const blocks = [];
  for (const entry of receipt?.sitemapEntries || []) {
    for (const item of entry.newJobBlocks || []) {
      if (typeof item?.loc !== "string" || typeof item?.block !== "string")
        continue;
      if (!item.loc.startsWith(baseUrl)) continue;
      if (liveIndexablePaths.has(item.loc.slice(baseUrl.length)))
        blocks.push(item.block);
    }
  }
  return blocks;
}

/** URLs contributed by this batch, present after publish and absent before it. */
export function newlyListedJobUrls(blocks, previousXml, liveLocs) {
  const previousLocs = extractXmlLocs(previousXml);
  return [...extractXmlLocs(blocks.join("\n"))].filter((url) =>
    liveLocs.has(url) && !previousLocs.has(url),
  );
}

/**
 * Second, independent publication of sitemap-new-jobs.xml. It runs AFTER the
 * detail pages, section shards and job sitemaps of the batch are verified live
 * and the state is recorded, and it is best-effort: a failure here is logged
 * loudly and never fails the batch or marks it unpublished (a sitemap of new
 * jobs must not be able to hold back the jobs themselves). The next full
 * publish rewrites the file from the whole dataset, so a miss self-heals.
 */
async function publishNewJobsSitemap({
  receipt,
  liveIndexablePaths,
  removalsByPath,
  tempDir,
  rootDir,
  heartbeat,
}) {
  const blocks = newJobsSitemapBlocksForRun(receipt, liveIndexablePaths);
  // Regular sitemap removals do not disqualify the pending-translation URLs
  // that the full build still admits to the separate 72-hour sitemap.
  const pendingLocs = new Set(receipt.pendingNewJobLocs || []);
  const removeLocs = new Set();
  for (const locs of removalsByPath.values())
    for (const loc of locs)
      if (!pendingLocs.has(loc)) removeLocs.add(loc);
  try {
    const liveXml =
      (await fetchLiveText(`${BASE_URL}${NEW_JOBS_SITEMAP_PATH}`, {
        allowMissing: true,
      })) ?? "";
    const merged = mergeNewJobsSitemap(liveXml, blocks, {
      removeLocs: [...removeLocs],
    }) || NEW_JOBS_SITEMAP_EMPTY;
    if (merged === (liveXml || NEW_JOBS_SITEMAP_EMPTY)) {
      console.log(`[jobs-fast] new-jobs sitemap unchanged live_eligible_rows=${blocks.length}`);
      return;
    }
    heartbeat.assertHealthy();
    const dir = path.join(tempDir, "new-jobs-sitemap-payload");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, NEW_JOBS_SITEMAP_PATH.slice(1)), merged);
    const result = await runChild(
      process.execPath,
      [
        path.join(rootDir, "scripts/publish-edge-files.mjs"),
        `--only=${NEW_JOBS_SITEMAP_PATH}`,
        `--from-dir=${dir}`,
        "--strict",
      ],
      (running) => heartbeat.setChild(running),
    );
    heartbeat.setChild(null);
    heartbeat.assertHealthy();
    if (result.error) throw result.error;
    if (result.code !== 0)
      throw new Error(`edge publish failed (exit ${result.code})`);
    const { verifiedNewJobLocs } = await verifyPublishedSitemaps({
      updates: new Map([[NEW_JOBS_SITEMAP_PATH, merged]]),
      removalsByPath: new Map([[NEW_JOBS_SITEMAP_PATH, removeLocs]]),
    }, undefined, { assertWriterHealthy: () => heartbeat.assertHealthy() });
    const added = newlyListedJobUrls(blocks, liveXml, verifiedNewJobLocs);
    console.log(`[jobs-fast] new-jobs sitemap published urls=${verifiedNewJobLocs.size} added=${added.length}`);
    await notifyFastNewJobs(added);
  } catch (error) {
    heartbeat.setChild(null);
    console.error(
      `[jobs-fast] new-jobs sitemap NOT updated (batch unaffected, next full publish rewrites it): ${error?.message || error}`,
    );
  }
}

async function selectLiveParitySample(
  validJobs,
  pendingIds,
  helpers,
  pathOwners,
) {
  const { buildCanonicalJobDetailPath, resolveJobCanton } = helpers;
  let tried = 0;
  for (const job of validJobs) {
    const id = stableJobId(job);
    if (!id || pendingIds.has(id)) continue;
    const canton = resolveJobCanton(job);
    const ownedLocales = LOCALES.filter(
      (locale) =>
        pathOwners.get(
          activeJobPathOwnerKey(
            canton,
            locale,
            localizedActiveJobSlug(job, locale),
          ),
        ) === job,
    );
    if (ownedLocales.length !== LOCALES.length) continue;
    try {
      let allLive = true;
      for (const locale of LOCALES) {
        const route = buildCanonicalJobDetailPath(
          locale,
          job,
          localizedActiveJobSlug(job, locale),
          canton,
        );
        if ((await fetchLiveStatus(BASE_URL + route)) !== 200) {
          allLive = false;
          break;
        }
      }
      if (allLive) return { id };
    } catch {
      // The bounded scan moves to the next candidate; no partial publish follows a failed parity check.
    }
    tried += 1;
    if (tried >= 30) break;
  }
  throw new Error(
    "[jobs-fast] no already-live active offer is available for byte-parity sampling",
  );
}

export function estimateFastBatchPages(candidates, pageCountForId, planHubUpdates) {
  return candidates.reduce((count, { id }) => count + pageCountForId(id), 0) +
    planHubUpdates(candidates.map(({ job }) => job)).length;
}

// Only detail pages may hold an offer back. Its hub list includes the national
// aggregate in every locale, so counting hubs here let a single full shard stop
// the whole queue. Hubs on a full shard are dropped from the batch by
// deferFastShardHistoryCap; the full deploy rebuilds them.
export function fastLaneOfferRoutes(pagePlan) {
  return ({ id }) => (pagePlan.pagesById.get(id) || []).map(({ path }) => path);
}

// Merges the two queue groups while the batch is being filled: `recentNew`
// offers (newest first) and the backlog (everything else, oldest first). The
// backlog goes next whenever its share would drop below 20%, so every prefix of
// the batch keeps the reserve (renderFastBatchWithinCap may halve it). The share
// counts selected offers, not scanned ones: an offer skipped for a full shard
// does not use up the reserve. When one group runs out, the other takes over.
function* fastBatchQueue(candidates, selected) {
  const recent = candidates.filter(({ recentNew }) => recentNew === true);
  const backlog = candidates.filter(({ recentNew }) => recentNew !== true);
  let nextRecent = 0;
  let nextBacklog = 0;
  while (nextRecent < recent.length || nextBacklog < backlog.length) {
    const { backlog: selectedBacklog } = fastBatchSplit(selected);
    const backlogDue = selectedBacklog * BACKLOG_SHARE_DIVISOR < selected.length + 1;
    yield nextBacklog < backlog.length && (backlogDue || nextRecent >= recent.length)
      ? backlog[nextBacklog++]
      : recent[nextRecent++];
  }
}

export function fastBatchSplit(offers) {
  const recentNew = offers.filter((offer) => offer.recentNew === true).length;
  return { recentNew, backlog: offers.length - recentNew };
}

export async function selectBatch(candidates, pageCountForId, planHubUpdates, history = null) {
  const selected = [];
  const skippedShards = new Set();
  const heldShards = new Set();
  // Shards of the detail pages selected so far, and whether others may still join.
  const openShards = new Set();
  let filling = false;
  let filledOffers = 0;
  let skippedOffers = 0;
  let heldOffers = 0;
  let dailyRetries = 0;
  for (const candidate of fastBatchQueue(candidates, selected)) {
    if (selected.length >= MAX_OFFERS_PER_RUN) filling = true;
    if (filling && openShards.size === 0) break;
    if (candidate.dailyRetry && dailyRetries >= MAX_DAILY_RETRIES_PER_RUN) continue;
    const candidatePageCount = pageCountForId(candidate.id);
    const sitemapOnlyOwnershipChange =
      candidatePageCount === 0 &&
      candidate.ownershipChangePending === true &&
      Array.isArray(candidate.previousPaths) &&
      candidate.previousPaths.length > 0;
    // A zero-page ownership loss still needs a batch slot: the renderer updates
    // its affected hubs. Its old sitemap entries wait for the full deploy.
    if (candidatePageCount < 1 && !sitemapOnlyOwnershipChange) continue;
    let shards = [];
    const onOpenShards = () => shards.length > 0 && shards.every((key) => openShards.has(key));
    if (history) {
      const routes = history.routesForCandidate(candidate);
      shards = routes.map((route) => scopeKey(history.scopeForRoute(route)));
      if (filling && !onOpenShards()) continue;
      const held = shards.filter((key) => history.heldScopes?.has(key));
      if (held.length > 0) {
        heldOffers++;
        for (const shard of held) heldShards.add(shard);
        continue;
      }
      const blocked = await findFastShardsAtHistoryCap(routes, history.scopeForRoute, history);
      if (blocked.size > 0) {
        skippedOffers++;
        for (const shard of blocked) skippedShards.add(shard);
        continue;
      }
    }
    const expectedPageCount = estimateFastBatchPages(
      [...selected, candidate], pageCountForId, planHubUpdates,
    );
    // The estimate includes the fixed retry hubs. Never admit an oversized
    // first candidate: the renderer can shrink active jobs, but cannot shrink
    // that retry set without dropping durable work from this publish.
    if (expectedPageCount > MAX_PAGES_PER_RUN) filling = true;
    if (filling) {
      if (!onOpenShards()) continue;
      if (expectedPageCount > MAX_FILLED_PAGES_PER_RUN) break;
      filledOffers++;
    }
    selected.push(candidate);
    for (const key of shards) openShards.add(key);
    if (candidate.dailyRetry) {
      dailyRetries++;
      console.log(`[jobs-fast] daily retry of defective offer id=${candidate.id}`);
    }
  }
  if (history) {
    const shards = [...skippedShards].sort().map((key) => key.replace(":", "-"));
    console.log(`[jobs-fast] skipped-at-selection offers=${skippedOffers} reason=shard-history-cap shards=${shards.join(",")}`);
    if (heldOffers > 0) {
      const writers = [...heldShards].sort().map((key) => key.replace(":", "-"));
      console.log(`[jobs-fast] skipped-at-selection offers=${heldOffers} reason=shard-writer-busy shards=${writers.join(",")}`);
    }
  }
  const queued = fastBatchSplit(candidates);
  const split = fastBatchSplit(selected);
  const share = selected.length ? Math.round((split.backlog / selected.length) * 100) : 0;
  console.log(`[jobs-fast] batch-split offers=${selected.length} recent_new=${split.recentNew} backlog=${split.backlog} backlog_share_pct=${share} filled_on_open_shards=${filledOffers} queued_recent_new=${queued.recentNew} queued_backlog=${queued.backlog}`);
  return selected;
}

export function selectFastLaneRetryHubs(
  pendingHubs,
  maxCount = MAX_PAGES_PER_RUN,
) {
  if (!Array.isArray(pendingHubs))
    throw new Error("[jobs-fast] pending hub retries must be an array");
  if (!Number.isSafeInteger(maxCount) || maxCount < 0 || maxCount > MAX_PAGES_PER_RUN)
    throw new Error("[jobs-fast] pending hub retry budget is invalid");
  return pendingHubs.slice(0, maxCount);
}

export async function renderFastBatchWithinCap(candidates, render, paritySampleId, { routesForId, onDefect, onUnproven } = {}) {
  // Halving the queue-priority prefix bounds the number of renders by the
  // logarithm of the original batch size, including a final singleton attempt.
  let batch = candidates;
  const deadline = Date.now() + MAX_DEFECT_RENDER_MS;
  for (;;) {
    const rendered = await renderWithoutDefects(batch, render, {
      routesForId, onDefect, onUnproven, deadline, protectedId: paritySampleId,
    });
    batch = rendered.batch;
    const { receipt } = rendered;
    const pageCount = receipt.pages.length + (receipt.hubUpdates || []).length;
    if (pageCount <= MAX_FILLED_PAGES_PER_RUN) return { batch, receipt, pageCount };
    if (batch.length <= 1) {
      throw new Error(
        `[jobs-fast] output page cap exceeded (${pageCount} > ${MAX_FILLED_PAGES_PER_RUN})`,
      );
    }
    const nextSize = Math.floor(batch.length / 2);
    const prefix = batch.slice(0, nextSize);
    if (paritySampleId && !prefix.some(({ id }) => id === paritySampleId)) {
      prefix[nextSize - 1] = batch.find(({ id }) => id === paritySampleId);
    }
    console.log(`[jobs-fast] rendered pages=${pageCount}; retrying offers=${nextSize} deferred=${batch.length - nextSize}`);
    batch = prefix;
  }
}

function logFullBuildPageSelection(pagePlan) {
  const partial = [];
  for (const [id, pages] of pagePlan.pagesById) {
    if (pages.length === 0 || pages.length === LOCALES.length) continue;
    const owned = new Set(pages.map((page) => page.locale));
    const suppressed = (pagePlan.suppressedById.get(id) || [])
      .map(({ locale, ownerId }) => locale + "->" + (ownerId || "unknown"))
      .join(",");
    partial.push(
      id +
        "[missing=" +
        LOCALES.filter((locale) => !owned.has(locale)).join(",") +
        ";owner=" +
        suppressed +
        "]",
    );
  }
  if (partial.length > 0) {
    console.log(
      "[jobs-fast] full-build locale ownership partial offers=" +
        partial.length +
        ": " +
        partial.join(" "),
    );
  }
}

const SITEMAP_WRITER_SCOPE = { section: "__sitemaps__", locale: "it" };
const scopeKey = ({ section, locale }) => `${section}:${locale}`;

export function selectFastLaneWritableBatch(receipt, busy, scopeForRoute, additionalDeferredIds = []) {
  const deferredIds = new Set(receipt.pages
    .filter(({ path: route }) => busy.has(scopeKey(scopeForRoute(route))))
    .map(({ id }) => id));
  for (const id of additionalDeferredIds) deferredIds.add(id);
  const deferredPaths = new Set(receipt.pages
    .filter(({ id }) => deferredIds.has(id))
    .map(({ path: route }) => route));
  const writable = filterAssetDeferredOffers(receipt, deferredIds);
  return {
    deferredIds,
    receipt: {
      ...writable,
      hubUpdates: (receipt.hubUpdates || []).filter((update) => {
        if (busy.has(scopeKey(scopeForRoute(update.path)))) return false;
        const html = update.kind === "ticino" ? update.block : update.grid;
        return !scanMarkupStartTags(html || "", "a").some(({ raw }) => {
          const href = readAttr(raw, "href");
          const route = href.startsWith(BASE_URL + "/") ? href.slice(BASE_URL.length) : href;
          return deferredPaths.has(route);
        });
      }),
    },
  };
}

export function buildFastPublishStateRecords(candidates, discoveredIds, receipt, deferredIds) {
  const pathsById = new Map();
  for (const { id, path: route } of receipt.pages) {
    if (!pathsById.has(id)) pathsById.set(id, new Set());
    pathsById.get(id).add(route);
  }
  return candidates
    .filter(({ id }) => discoveredIds.has(id) && !deferredIds.has(id))
    .map(({ id, hash }) => ({ id, hash, paths: [...(pathsById.get(id) || [])] }));
}

export async function readPropagatedFastBatch(receipt, timedOut, scopeForRoute, fetchGeneration) {
  const ready = selectFastLaneWritableBatch(receipt, timedOut, scopeForRoute);
  const staleIds = new Set();
  const liveHtml = new Map();
  for (let offset = 0; offset < ready.receipt.pages.length; offset += 12) {
    await Promise.all(ready.receipt.pages.slice(offset, offset + 12).map(async (page) => {
      const url = `${BASE_URL}${page.path}`;
      const html = await fetchGeneration(url);
      if (html === null) staleIds.add(page.id);
      else liveHtml.set(url, html);
    }));
  }
  return {
    ...selectFastLaneWritableBatch(receipt, timedOut, scopeForRoute, staleIds),
    staleIds,
    liveHtml,
  };
}

/**
 * Offers whose canonical routes changed while the live site does not serve the
 * new page yet. The full deploy publishes the move; until then the offer waits
 * alone. Returns offer ID -> reason.
 *
 * Only a certain answer means "not published": a 404 (`fetchLive` returns null)
 * or another page, by the parity criterion. Any other status, a timeout or a
 * network error makes `fetchLive` throw, so a broken check stops the run.
 */
export async function findUnpublishedRouteChanges(receipt, candidates, { fetchLive, readRendered }) {
  const unpublished = new Map();
  for (const { id, previousPaths } of candidates) {
    if (previousPaths.length === 0) continue;
    const pages = receipt.pages.filter((page) => page.id === id);
    const currentPaths = pages.map((page) => page.path).sort();
    if (JSON.stringify([...previousPaths].sort()) === JSON.stringify(currentPaths)) continue;
    if (pages.length === 0) {
      console.log(
        `[jobs-fast] ownership change without pages id=${id} previous_paths=${previousPaths.length}; its sitemap entries wait for the full deploy`,
      );
      continue;
    }
    for (const page of pages) {
      const live = await fetchLive(`${BASE_URL}${page.path}`);
      // Not a byte comparison: the edge adds a per-request script to every page.
      if (live !== null && isSameFastJobPage(live, readRendered(page.path), page.relatedHrefs)) continue;
      unpublished.set(id, `canonical route changed and full deploy has not published ${page.path}`);
      break;
    }
    if (!unpublished.has(id))
      console.log(
        `[jobs-fast] canonical route already converged by full deploy id=${id}; reconciling sitemap and durable state`,
      );
  }
  return unpublished;
}

/**
 * Offers whose new address is not live leave the batch and wait, one by one. A
 * wait is no defect (a retranslated title moves an address until the next full
 * deploy), so it never counts towards the systemic limit. A read error throws
 * before anything is held.
 */
export async function holdUnpublishedRouteChanges(receipt, candidates, {
  defects, scopeForRoute, readRendered,
  fetchLive = (url) => fetchLiveText(url, { allowMissing: true }),
}) {
  const waiting = await findUnpublishedRouteChanges(receipt, candidates, { fetchLive, readRendered });
  await defects.postpone(waiting, "route-not-published");
  return selectFastLaneWritableBatch(receipt, new Set(), scopeForRoute, waiting.keys());
}

function shardRepoReader({ section, locale }, what, request, accept = "application/vnd.github+json") {
  // Job sections all use the owner verified by assertPublishPrerequisites.
  const base = `https://api.github.com/repos/valerielinc-ops/frontaliere-${section}-${locale}`;
  const headers = { Accept: accept };
  if (process.env.GITHUB_PAT) headers.Authorization = `Bearer ${process.env.GITHUB_PAT}`;
  return async (endpoint) => {
    const response = await request(base + endpoint, {
      headers, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`[jobs-fast] ${what} unavailable for ${section}-${locale}: HTTP ${response.status}`);
    return response;
  };
}

/**
 * A hub as its shard holds it, not as the edge serves it. After a full publish
 * the edge keeps the previous copy until its purge: patching that copy would
 * put the old page back over the one just pushed. The caller owns the shard
 * writer lease, so nobody moves `main` between this read and our push.
 */
export async function readShardHubPage(route, scope, request = fetch) {
  const read = shardRepoReader(scope, `hub ${route}`, request, "application/vnd.github.raw+json");
  // A hub is the index of its section: the hash layout never moves it.
  const response = await read(`/contents${route}index.html?ref=main`);
  return response.text();
}

async function readFastShardHistory({ section, locale }, request = fetch) {
  const read = shardRepoReader({ section, locale }, "shard history", request);
  const commits = await read("/commits?sha=main&per_page=1");
  const links = commits.headers.get("link") || "";
  const last = links.match(/<([^>]+)>; rel="last"/u);
  const count = last ? Number(new URL(last[1]).searchParams.get("page")) : 1;
  const [head] = await commits.json();
  if (!Number.isSafeInteger(count) || count < 1 || (!last && links) ||
      !/^[a-f0-9]{40}$/u.test(head?.sha || ""))
    throw new Error(`[jobs-fast] invalid shard history for ${section}-${locale}`);
  // The push guard also checks the persisted deployment counter. Pin the
  // marker to the same revision as the history count.
  const marker = await read(`/contents/.shard-deploys?ref=${head.sha}`);
  const value = (await marker.json()).content;
  const counter = typeof value === "string" ? Buffer.from(value, "base64").toString().trim() : "";
  if (!/^\d+$/u.test(counter) || !Number.isSafeInteger(Number(counter)))
    throw new Error(`[jobs-fast] invalid shard deploy counter for ${section}-${locale}`);
  return Math.max(count, Number(counter));
}

export function cacheFastShardHistory(readHistory = readFastShardHistory) {
  const reads = new Map();
  return (scope) => {
    const key = scopeKey(scope);
    if (!reads.has(key)) reads.set(key, readHistory(scope));
    return reads.get(key);
  };
}

async function findFastShardsAtHistoryCap(routes, scopeForRoute, { readHistory, cap }) {
  if (!Number.isSafeInteger(cap) || cap < 1)
    throw new Error("[jobs-fast] invalid SHARD_HISTORY_CAP");
  const scopes = new Map();
  for (const route of routes) {
    const scope = scopeForRoute(route);
    scopes.set(scopeKey(scope), scope);
  }
  const blocked = new Set();
  for (const [key, scope] of scopes) {
    // Never below the full deploy's flatten threshold: a shard deferred earlier
    // would take one more full push before it is flattened.
    if (await readHistory(scope) >= cap) blocked.add(key);
  }
  return blocked;
}

export async function deferFastShardHistoryCap(receipt, scopeForRoute, {
  readHistory = readFastShardHistory,
  cap = positiveIntFromEnv("SHARD_HISTORY_CAP", FAST_LANE_HISTORY_CAP),
} = {}) {
  const routes = [...receipt.pages, ...(receipt.hubUpdates || [])].map(({ path }) => path);
  const blocked = await findFastShardsAtHistoryCap(routes, scopeForRoute, { readHistory, cap });
  const plan = selectFastLaneWritableBatch(receipt, blocked, scopeForRoute);
  if (blocked.size > 0) {
    const shards = [...blocked].sort().map((key) => key.replace(":", "-"));
    const skippedHubs = (receipt.hubUpdates || []).length - plan.receipt.hubUpdates.length;
    console.log(`[jobs-fast] deferred offers=${plan.deferredIds.size} skipped_hubs=${skippedHubs} reason=shard-history-cap shards=${shards.join(",")}`);
  }
  return plan;
}

export async function acquireFastLaneWritableBatch(receipt, scopeForRoute, {
  acquire = acquireShardWriterLeases,
  allowSitemapOnly = false,
} = {}) {
  const busy = new Set();
  while (true) {
    const plan = selectFastLaneWritableBatch(receipt, busy, scopeForRoute);
    if (busy.has(scopeKey(SITEMAP_WRITER_SCOPE)) ||
      (!allowSitemapOnly && receipt.pages.length > 0 && plan.receipt.pages.length === 0)) {
      return {
        ...plan,
        leaseSet: null,
        busy,
        deferredIds: new Set(receipt.pages.map(({ id }) => id)),
      };
    }
    const scopes = [
      ...new Map([...plan.receipt.pages, ...plan.receipt.hubUpdates].map(({ path: route }) => {
        const scope = scopeForRoute(route);
        return [scopeKey(scope), scope];
      })).values(),
      SITEMAP_WRITER_SCOPE,
    ];
    const leaseSet = await acquire(scopes, {
      policy: "skip",
      owner: `jobs-fast:${process.env.GITHUB_RUN_ID || "local"}:${process.env.GITHUB_RUN_ATTEMPT || "1"}`,
    });
    if (leaseSet.acquired) return { ...plan, leaseSet, busy };
    const previousCount = busy.size;
    for (const key of leaseSet.busy) busy.add(key);
    if (busy.size === previousCount) throw new Error("[jobs-fast] writer lease retry made no progress");
  }
}

function assertPublishPrerequisites(rootDir, scopes) {
  const required = [
    "CF_API_TOKEN",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_S3_ENDPOINT",
    "R2_BUCKET",
  ];
  const missing = required.filter((name) => !process.env[name]);
  // Every job section shard is owned by valerielinc-ops (section-shard-owners.json,
  // decision D3), so the HTTPS fallback is always GITHUB_PAT.
  for (const { section, locale } of scopes) {
    if (section === "__sitemaps__") continue;
    const tokenName = "GITHUB_PAT";
    const deployKeyName = `SHARD_${section.toUpperCase()}_${locale.toUpperCase()}_DEPLOY_KEY`;
    if (!process.env[tokenName] && !process.env[deployKeyName])
      missing.push(tokenName);
  }
  if (missing.length > 0)
    throw new Error(
      `[jobs-fast] publish credentials are missing: ${[...new Set(missing)].join(", ")}`,
    );
}

function runChild(command, args, onSpawn = () => {}, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    onSpawn(child);
    let signal = null;
    let settled = false;
    const onSignal = (received) => {
      signal = received;
      if (child.exitCode === null) child.kill(received);
    };
    const onTerm = () => onSignal("SIGTERM");
    const onInt = () => onSignal("SIGINT");
    process.once("SIGTERM", onTerm);
    process.once("SIGINT", onInt);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      process.off("SIGTERM", onTerm);
      process.off("SIGINT", onInt);
      resolve({ code: 1, error });
    });
    child.once("exit", (code, childSignal) => {
      if (settled) return;
      settled = true;
      process.off("SIGTERM", onTerm);
      process.off("SIGINT", onInt);
      resolve({
        code: signal ? 128 + (signal === "SIGINT" ? 2 : 15) : (code ?? 1),
        signal: childSignal,
      });
    });
  });
}

export function startLeaseHeartbeat(leaseSet, {
  renew = renewShardWriterLeases, intervalMs = SHARD_WRITER_LOCK_DEFAULTS.heartbeatMs,
} = {}) {
  let renewalError = null;
  let renewing = false;
  let activeChild = null;
  const shardPushes = new Set();
  const interval = setInterval(async () => {
    if (renewing || renewalError) return;
    renewing = true;
    try {
      await renew(leaseSet);
    } catch (error) {
      renewalError = error;
      console.error(
        `[jobs-fast] writer lease renewal failed: ${error?.message || error}`,
      );
      for (const child of [activeChild, ...shardPushes]) {
        if (child?.exitCode === null) child.kill("SIGTERM");
      }
    } finally {
      renewing = false;
    }
  }, intervalMs);
  interval.unref?.();
  return {
    assertHealthy() {
      if (renewalError) throw renewalError;
    },
    setChild(child) {
      activeChild = child;
      if (renewalError && child?.exitCode === null) child.kill("SIGTERM");
    },
    // Shard pushes run together: a lost lease must stop every one of them.
    addShardPush(child) {
      shardPushes.add(child);
      child.once("exit", () => shardPushes.delete(child));
      if (renewalError && child.exitCode === null) child.kill("SIGTERM");
    },
    async close() {
      clearInterval(interval);
      if (renewing)
        while (renewing)
          await new Promise((resolve) => setTimeout(resolve, 25));
      if (renewalError) throw renewalError;
    },
  };
}

export function fastShardOriginUrl(section, locale, route, layout) {
  const sectionRoute = /^\/(?:en\/|de\/|fr\/)?[^/]+\//u.exec(route)[0];
  const relativeFile = route.slice(sectionRoute.length) + "index.html";
  const physical = layout === "canonical"
    ? relativeFile
    : sectionTreePhysicalPath(section, relativeFile, new Set([section]));
  return `https://${SECTION_ORIGIN[section][locale]}${sectionRoute}${physical.slice(0, -"index.html".length)}`;
}

/**
 * Push the shards a few at a time and return the results in input order. The
 * first failure starts no other push, but the ones already running are awaited:
 * the caller releases the writer leases as soon as this returns or throws.
 */
export async function runShardPushes(shards, push, concurrency = SHARD_PUSH_CONCURRENCY) {
  const queue = [...shards].entries();
  const results = [];
  const errors = [];
  const slot = async () => {
    for (const [index, shard] of queue) {
      try {
        results[index] = await push(shard);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) return;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, slot));
  if (errors.length > 0) throw errors[0];
  return results;
}

async function publishSectionPayloads(sections, markers, heartbeat, runnerTemp, fallbackFile, historyCap) {
  return runShardPushes(sections, async ([key, { section, locale, distDir, routes }]) => {
    heartbeat.assertHealthy();
    const env = {
      ...process.env,
      SHARD_PUSH_MODE: "fast-overlay",
      SHARD_FAST_OVERLAY_ONLY: "1",
      SHARD_HISTORY_CAP: String(historyCap),
      RUNNER_TEMP: runnerTemp,
      JOB_OG_DEFERRED_FALLBACKS_FILE: fallbackFile,
    };
    const result = await runChild(
      "bash",
      ["scripts/lib/push-section-shard.sh", section, locale, distDir],
      (running) => heartbeat.addShardPush(running),
      env,
    );
    heartbeat.assertHealthy();
    if (result.error) throw result.error;
    if (result.code !== 0)
      throw new Error(
        `[jobs-fast] section push failed for ${section}-${locale} (exit ${result.code})`,
      );
    const pushedAt = Date.now();
    const layout = fs.readFileSync(path.join(runnerTemp, `shard-tree-layout-${section}-${locale}`), "utf8");
    if (layout !== "canonical" && layout !== `${section}-hash-v1`)
      throw new Error(`[jobs-fast] unknown pushed layout for ${key}: ${layout}`);
    const originUrls = new Map([...routes].map((route) => [
      route, fastShardOriginUrl(section, locale, route, layout),
    ]));
    const [first, second] = [...routes].sort((a, b) => a.length - b.length);
    const sentinels = (second ? [first, second] : [first]).map((route) => ({
      url: originUrls.get(route),
      marker: markers.get(route),
    }));
    return { key, pushedAt, originUrls, sentinels };
  });
}

function parseJobInput(data) {
  return Array.isArray(data) ? data : [];
}

/** One "sitemap<TAB>URL" line per removal, made or refused by the cap. */
export function formatSitemapRemovals(removalsByPath) {
  return [...removalsByPath]
    .flatMap(([pathname, locs]) => [...locs].map((loc) => `${pathname}\t${loc}\n`))
    .sort()
    .join("");
}

export async function runJobsFastPublish({
  dryRun = false,
  rootDir = rootFromEnv(),
} = {}) {
  const startedAt = Date.now();
  const flagEnabled =
    String(process.env.JOBS_FAST_PUBLISH_ENABLED || "")
      .trim()
      .toLowerCase() === "true";
  if (!dryRun && !flagEnabled) {
    console.log(
      "[jobs-fast] Remote Config flag is OFF; no render, lock, or publish was performed",
    );
    return { outcome: "flag-off", offers: 0, pages: 0 };
  }
  if (process.env.JOBS_SEO_SAMPLE)
    throw new Error(
      "[jobs-fast] JOBS_SEO_SAMPLE must be unset for production rendering",
    );

  const heldRoutes = readMedimeoWorkplaceContinuity(rootDir);
  const workplaceHeldPaths = new Set(heldRoutes.map(({ path }) => path));

  const persistedRetryHubs = await readFastPublishPendingHubs();
  // Pending hubs are durable and acknowledged only after verified publish.
  // Bound the render input so a legacy backlog larger than the page cap is
  // drained over successive runs instead of making every run fail the guard.
  const retryHubBudget = dryRun
    ? MAX_PAGES_PER_RUN - 3 * LOCALES.length
    : MAX_PAGES_PER_RUN;
  const retryHubs = selectFastLaneRetryHubs(
    persistedRetryHubs,
    retryHubBudget,
  );
  const buildId = await getLiveBuildId();
  process.env.ASSET_CDN = CDN_ASSET_ORIGIN;
  process.env.DEPLOY_BUILD_ID = buildId;
  delete process.env.BUILD_LOCALE;
  delete process.env.JOBS_SEO_SAMPLE;
  const dataPath = path.join(rootDir, "data/jobs.json");
  if (!fs.existsSync(dataPath))
    throw new Error("[jobs-fast] data/jobs.json is missing");

  const [jobRenderer, employerRenderer, jobDetailPath, canton, companyProfile] =
    await Promise.all([
      import("../build-plugins/jobsSeoPagesPlugin.ts"),
      import("../build-plugins/employerProfilePagesPlugin.ts"),
      import("../build-plugins/shared/jobDetailPath.ts"),
      import("../build-plugins/shared/cantonSection.ts"),
      import("../build-plugins/shared/companyProfileSlug.mjs"),
    ]);
  const { jobsSeoPagesPlugin, compareActiveJobsByStableOrder, planFastLaneHubUpdates } = jobRenderer;
  const { employerProfilePagesPlugin } = employerRenderer;
  const heldOwnerIds = new Set(heldRoutes.map(({ ownerId }) => ownerId));
  const rawJobs = parseJobInput(readJsonFile(dataPath));
  const eligibleJobs = rawJobs
    .filter((job) => !heldOwnerIds.has(job.id))
    .filter((job) => activeJobLivenessExclusionReason(job) === null)
    .filter((job) => !isFixtureJob(job))
    .filter((job) => isListingInventoryJob(job))
    .map((job) => normalizeListingIdentity(job))
    .filter((job) => Boolean(job.slug) && !takesPublicAdminSlug(job));
  const validJobs = dedupeListingInventoryById(
    eligibleJobs.sort(compareActiveJobsByStableOrder),
  );
  rawJobs.length = 0;

  const pagePlanHelpers = {
    buildCanonicalJobDetailPath: jobDetailPath.buildCanonicalJobDetailPath,
    resolveJobCanton: canton.resolveJobCanton,
  };
  const fullBuildPathOwners = buildActiveJobPathOwners(
    validJobs,
    LOCALES,
    canton.resolveJobCanton,
    localizedActiveJobSlug,
  );
  const pathsForJob = (job) =>
    canonicalPathsForFastLaneJob(job, {
      buildCanonicalJobDetailPath: jobDetailPath.buildCanonicalJobDetailPath,
      resolveJobCanton: canton.resolveJobCanton,
      pathOwners: fullBuildPathOwners,
    });
  const fullBuildActiveJobDetailLocs = new Set([...workplaceHeldPaths].map((route) => BASE_URL + route));
  for (const job of validJobs) {
    for (const route of pathsForJob(job)) {
      fullBuildActiveJobDetailLocs.add(`${BASE_URL}${route}`);
    }
  }
  const discovered = await discoverFastPublishJobs(validJobs, {
    write: !dryRun,
    pathsForJob,
  });
  const discoveredCount = discovered.length;
  const cantonRelocationFile = path.join(rootDir, "data/job-canton-relocations.json");
  const cantonMoves = fs.existsSync(cantonRelocationFile) ? readJsonFile(cantonRelocationFile) : [];
  if (!Array.isArray(cantonMoves)) throw new Error("[jobs-fast] Expected an array of canton relocations");
  const waitingForCantonHandoff = new Set();
  const historicalPlan = planHistoricalJobRoutes({ activeJobs: validJobs, seedsByOwner: loadHistoricalJobRouteSeeds(rootDir) });
  if (historicalPlan.rejected.length) {
    console.log(`::warning::[jobs-fast] ${describeRejectedHistoricalRoutes(historicalPlan.rejected)}`);
  }
  const exactHistory = historicalPlan.active;
  // Same rule as the full build: a source left out gets no older bridge to wait for.
  const exactSources = new Set([...exactHistory, ...historicalPlan.rejected].map(({ source }) => source));
  const exactByOwner = Map.groupBy(exactHistory, ({ ownerId }) => ownerId);
  if (cantonMoves.length > 0 || exactHistory.length > 0) {
    const plan = planJobCantonRelocations({ moves: cantonMoves, activeJobs: validJobs, followCurrentCanton: true });
    const plannedRoutes = Map.groupBy(plan.active.filter(({ source }) => !exactSources.has(source)), ({ ownerId }) => ownerId);
    const rejectedOwners = new Set(plan.rejected.map(({ ownerId }) => ownerId));
    const rejectedSources = new Set(cantonMoves
      .filter(({ ownerId }) => rejectedOwners.has(ownerId))
      .map(({ sourcePostingUrl }) => sourcePostingUrlHref(sourcePostingUrl)));
    for (const job of validJobs) {
      const id = stableJobId(job);
      if (rejectedOwners.has(id) || rejectedSources.has(sourcePostingUrlHref(job.url))) {
        waitingForCantonHandoff.add(id);
      }
    }
    const pending = new Set(discovered.map(({ id }) => id));
    for (const ownerId of new Set([...plannedRoutes.keys(), ...exactByOwner.keys()])) {
      const routes = plannedRoutes.get(ownerId) ?? [];
      const historical = exactByOwner.get(ownerId) ?? [];
      // Non-pending movers are excluded from the synthetic parity sample.
      if (!pending.has(ownerId)) {
        waitingForCantonHandoff.add(ownerId);
        continue;
      }
      const legacyLive = !routes.length || await cantonHandoffIsLive(routes, (route) =>
        fetchLiveText(BASE_URL + route, { allowMissing: true, redirect: "manual" }).catch(() => null)
      );
      const exactLive = !historical.length || await historicalRouteHandoffIsLive(historical, buildId, route =>
        fetch(BASE_URL + route, {
          redirect: "manual",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: buildFastLaneRequestHeaders("text/html"),
        }).catch(() => null)
      );
      if (!legacyLive || !exactLive) waitingForCantonHandoff.add(ownerId);
    }
    if (waitingForCantonHandoff.size) {
      console.log(`[jobs-fast] offers waiting for the full canton release: ${[...waitingForCantonHandoff].join(", ")}`);
    }
  }
  const discoveredIds = new Set(discovered.map((record) => record.id));
  const pendingIds = new Set(discoveredIds);
  const discoveredPagePlan = buildFastLaneExpectedPagePlan(
    validJobs,
    discoveredIds,
    pagePlanHelpers,
    fullBuildPathOwners,
  );
  const noPageCandidates = discovered.filter(
    (candidate) =>
      (discoveredPagePlan.pagesById.get(candidate.id) || []).length === 0,
  );
  if (noPageCandidates.length > 0) {
    const examples = noPageCandidates.slice(0, 20).map((candidate) => {
      const conflicts =
        discoveredPagePlan.suppressedById.get(candidate.id) || [];
      return (
        candidate.id +
        "[all locales owned by " +
        conflicts
          .map(({ locale, ownerId }) => locale + "->" + (ownerId || "unknown"))
          .join(",") +
        "]"
      );
    });
    const sitemapOnlyCount = noPageCandidates.filter(
      (candidate) =>
        candidate.ownershipChangePending === true &&
        candidate.previousPaths.length > 0,
    ).length;
    console.log(
      "[jobs-fast] offers with no full-build-owned pages=" +
        noPageCandidates.length +
        " ownership_changes=" +
        sitemapOnlyCount +
        ": " +
        examples.join(" ") +
        (noPageCandidates.length > examples.length
          ? " (+" + (noPageCandidates.length - examples.length) + " more)"
          : ""),
    );
  }
  const publishableDiscovered = discovered.filter((candidate) => {
    if (waitingForCantonHandoff.has(candidate.id)) return false;
    const pages = discoveredPagePlan.pagesById.get(candidate.id) || [];
    if (pages.some(({ path }) => workplaceHeldPaths.has(path))) return false;
    const pageCount = pages.length;
    return (
      pageCount > 0 ||
      (candidate.ownershipChangePending === true &&
        candidate.previousPaths.length > 0)
    );
  });
  const plannedHubs = (jobs) => planFastLaneHubUpdates(jobs, retryHubs);
  const detailPagesForId = (id) => discoveredPagePlan.pagesById.get(id)?.length || 0;
  const slugToSection = new Map();
  const sectionSlugs = JSON.parse(
    fs.readFileSync(
      path.join(rootDir, "scripts/lib/section-shard-slugs.json"),
      "utf8",
    ),
  );
  for (const [section, locales] of Object.entries(sectionSlugs)) {
    if (section.startsWith("articoli")) continue;
    for (const slug of Object.values(locales))
      slugToSection.set(slug, section);
  }
  const scopeForRoute = (route) => ({
    section: sectionForRoute(route, slugToSection),
    locale: localeForRoute(route),
  });
  const historyCap = positiveIntFromEnv("SHARD_HISTORY_CAP", FAST_LANE_HISTORY_CAP);
  const readHistory = cacheFastShardHistory();
  const offerHolds = await readFastPublishOfferHolds();
  const held = splitHeldOffers(
    publishableDiscovered, offerHolds, Date.now(), ({ job }) => offerHoldFingerprint(job),
  );
  const dailyDue = held.ready.filter(({ dailyRetry }) => dailyRetry).length;
  if (held.waiting.length + dailyDue > 0) {
    const examples = [...held.waiting].sort((a, b) => b.attempts - a.attempts).slice(0, 10)
      .map(({ id, attempts, reason }) => `${id}[attempts=${attempts};${reason}]`);
    console.log(`[jobs-fast] held defective offers waiting=${held.waiting.length} daily_retry_due=${dailyDue}: ${examples.join(" ")}`);
  }
  const settledDeadlines = await settleRefreshedDeadlines(held.ready, {
    write: !dryRun,
    readLiveDeadline: async (route) =>
      extractJobPosting(await fetchLiveText(`${BASE_URL}${route}`))?.validThrough,
  });
  const ready = held.ready.filter(({ id }) => !settledDeadlines.has(id));
  // An offer on a shard the full publish is writing would be rendered and then
  // dropped when the leases are taken, leaving its place in the batch empty.
  const heldScopes = dryRun ? new Set() : await readHeldShardWriterScopes().catch((error) => {
    console.warn(`[jobs-fast] writer leases unreadable at selection: ${error?.message || error}`);
    return new Set();
  });
  let candidates = await selectBatch(ready, detailPagesForId, plannedHubs, {
    heldScopes,
    cap: historyCap,
    readHistory,
    scopeForRoute,
    routesForCandidate: fastLaneOfferRoutes(discoveredPagePlan),
  });
  discovered.length = 0;
  const adoptionMode = liveAdoptionMode(process.env, { dryRun });
  const parityStrategy = dryRunParityStrategy(dryRun, adoptionMode.enabled);
  let paritySample = null;
  if (parityStrategy === "live-sample") {
    paritySample = await selectLiveParitySample(
      validJobs,
      new Set([...pendingIds, ...waitingForCantonHandoff]),
      pagePlanHelpers,
      fullBuildPathOwners,
    );
    if (!candidates.some((candidate) => candidate.id === paritySample.id)) {
      const sampleCandidate = validJobs.find(
        (job) => stableJobId(job) === paritySample.id,
      );
      if (!sampleCandidate)
        throw new Error(
          "[jobs-fast] parity sample disappeared from the active corpus",
        );
      const sample = { id: paritySample.id, hash: "", previousPaths: [], job: sampleCandidate };
      const samplePagePlan = buildFastLaneExpectedPagePlan(
        validJobs,
        [paritySample.id],
        pagePlanHelpers,
        fullBuildPathOwners,
      );
      const pageCountWithSample = (id) => id === sample.id
        ? samplePagePlan.pagesById.get(id).length
        : detailPagesForId(id);
      while (candidates.length > 0 && estimateFastBatchPages(
        [...candidates, sample], pageCountWithSample, plannedHubs,
      ) > MAX_FILLED_PAGES_PER_RUN) {
        candidates.pop();
      }
      candidates.push(sample);
    }
  }
  const adoptionCandidates = adoptionMode.enabled
    ? selectAdoptionCandidates(ready, {
        excludeIds: new Set(candidates.map((candidate) => candidate.id)),
        pathsForId: (id) => (discoveredPagePlan.pagesById.get(id) || []).map((page) => page.path),
      })
    : [];

  const sitemapOnly = candidates.length === 0;
  if (sitemapOnly && parityStrategy === "adoption-proof" && adoptionCandidates.length === 0) {
    console.log(
      `[jobs-fast] dry-run adoption has no candidate available to prove byte parity; candidates=${discoveredCount}`,
    );
    throw new Error(
      "[jobs-fast] dry-run adoption found no identical live offer for byte-parity sampling",
    );
  }
  if (sitemapOnly) {
    console.log(
      `[jobs-fast] no pending active offers; candidates=${discoveredCount} hub_retries=${retryHubs.length} — running maintenance`,
    );
  }

  const selectedById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const defects = createOfferDefects({
    batchSize: candidates.length,
    employerForId: (id) => {
      const job = selectedById.get(id)?.job;
      return String(job?.companyKey || job?.company || id).trim().toLowerCase();
    },
    save: async (entries) => {
      if (dryRun) return;
      await updateFastPublishOfferHolds({
        failed: entries.map((entry) => ({
          ...entry, hash: offerHoldFingerprint(selectedById.get(entry.id).job),
        })),
        remove: offerHolds.map(({ id }) => id).filter((id) => !discoveredIds.has(id)),
      });
    },
    // The workflow runs one publisher at a time, so the holds read at the start
    // are still the ones to go back to.
    undo: async (ids) => {
      if (dryRun) return;
      await updateFastPublishOfferHolds({
        remove: ids,
        restore: offerHolds.filter(({ id }) => ids.includes(id)),
      });
    },
  });
  let dryRunAdoptionParity = null;
  let finishDryRunAdoptionParityProof = null;
  const batchIds = candidates.map((candidate) => candidate.id);
  const heldResult = (outcome) => ({
    outcome, offers: 0, pages: 0,
    heldOffers: countHoldsMakingRoom(ready, defects.heldIds),
    queuedRemaining: countQueuedOffers(ready, new Set(), defects.heldIds),
  });
  const expectedPagePlan = buildFastLaneExpectedPagePlan(
    validJobs,
    batchIds,
    pagePlanHelpers,
    fullBuildPathOwners,
  );
  fullBuildPathOwners.clear();
  const liveJobsSitemapBeforeRender = await fetchLiveText(
    `${BASE_URL}/sitemap-jobs.xml`,
  );
  const listedJobsXml = await loadLiveListedJobsXml(liveJobsSitemapBeforeRender);
  const liveVisibleIds = buildFastLaneHubVisibleJobIdsByLocale(
    validJobs, [], listedJobsXml, pagePlanHelpers,
  );
  validJobs.length = 0;
  const employerSlugs = [
    ...new Set(
      [
        ...candidates.filter(
          (candidate) =>
            (expectedPagePlan.pagesById.get(candidate.id) || []).length > 0,
        ),
        // Their pages must render as a publish would, employer link included.
        ...adoptionCandidates,
      ]
        .map(({ job }) =>
          companyProfile.canonicalCompanyProfileSlug(
            job.company || "",
            job.companyKey || "",
          ),
        )
        .filter(Boolean),
    ),
  ];
  const distDir = path.resolve(
    process.env.JOBS_FAST_DIST_DIR || path.join(rootDir, "dist"),
  );
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "frontaliere-jobs-fast-"),
  );
  fs.mkdirSync(tempDir, { recursive: true });
  const receiptFile = path.join(tempDir, "render-receipt.json");
  process.env.JOBS_FAST_DIST_DIR = distDir;
  process.env.JOBS_FAST_RESULT_FILE = receiptFile;
  const renderStartedAt = Date.now();

  const pagePlanFor = (ids) => ({
    pagesById: new Map(ids.map((id) => [id, expectedPagePlan.pagesById.get(id)])),
    suppressedById: new Map(ids.map((id) => [id, expectedPagePlan.suppressedById.get(id)])),
  });

  try {
    await employerProfilePagesPlugin(rootDir, {
      metadataOnlySlugs: employerSlugs,
    }).closeBundle();
    const result = await renderFastBatchWithinCap(candidates, async (batch) => {
      const ids = batch.map(({ id }) => id);
      const visibleIds = Object.fromEntries(LOCALES.map((locale) => [
        locale, [...new Set([...liveVisibleIds[locale], ...ids])].sort(),
      ]));
      fs.rmSync(distDir, { recursive: true, force: true });
      fs.mkdirSync(distDir, { recursive: true });
      fs.rmSync(receiptFile, { force: true });
      await jobsSeoPagesPlugin(rootDir, {
        activeJobIds: ids,
        fastLaneVisibleJobIdsByLocale: visibleIds,
        fastLaneDistDir: distDir,
        fastLane: true,
        fastLaneSitemapOnly: sitemapOnly && retryHubs.length === 0,
        fastLaneRetryHubs: retryHubs,
        fastLaneResultFile: receiptFile,
      }).closeBundle();
      const rendered = JSON.parse(fs.readFileSync(receiptFile, "utf8"));
      try {
        await checkJobPageContracts(rendered, pagePlanFor(ids), getJobSitemapAllowlist());
      } catch (error) {
        throw Object.assign(error, { failClosed: !error.offerId });
      }
      return rendered;
    }, paritySample?.id, {
      routesForId: (id) => (expectedPagePlan.pagesById.get(id) || []).map((page) => page.path),
      onDefect: (failed) => defects.defer(failed, "render-failed"),
      onUnproven: () => defects.undoSaved("no-render-passed"),
    });
    candidates = result.batch;
    let receipt = result.receipt;
    const renderedPageCount = result.pageCount;
    const finalIds = candidates.map(({ id }) => id);
    const finalPagePlan = pagePlanFor(finalIds);
    logFullBuildPageSelection(finalPagePlan);
    const fullBuildSitemapLocs = getJobSitemapAllowlist();
    if (!fullBuildSitemapLocs) {
      throw new Error(
        "[jobs-fast] jobs SEO renderer did not publish the full-build sitemap allowlist; refusing previous-route removals",
      );
    }
    const actualBatchIds = candidates
      .filter(
        (candidate) =>
          !paritySample ||
          candidate.id !== paritySample.id ||
          discoveredIds.has(candidate.id),
      )
      .map((candidate) => candidate.id);
    const estimatedPageCount = estimateFastBatchPages(
      candidates, (id) => finalPagePlan.pagesById.get(id).length, plannedHubs,
    );
    console.log(
      `[jobs-fast] rendered offers=${new Set(receipt.pages.map((page) => page.id)).size} detail_pages=${receipt.pages.length} hub_pages=${(receipt.hubUpdates || []).length} estimated_pages=${estimatedPageCount} total_pages=${renderedPageCount} latency_ms=${Date.now() - renderStartedAt}`,
    );
    const { offloadedDist, fallbackFile, deferredIds, deferredReasons } =
      await prepareFastJobAssets(rootDir, receipt, candidates, distDir, tempDir, dryRun);
    await defects.defer(deferredReasons, "asset-unavailable", { code: ASSET_FAILURE_CODE });
    let sitemapLocsForPublish = fullBuildSitemapLocs;
    const retainSitemapPathsAndPruneLinks = (nextReceipt, skippedIds, { prune = true } = {}) => {
      if (skippedIds.size === 0) return;
      const deferredLocs = new Set(receipt.pages
        .filter(({ id }) => skippedIds.has(id))
        .map(({ path: route }) => `${BASE_URL}${route}`));
      const protectedLocs = new Set([...sitemapLocsForPublish, ...deferredLocs]);
      for (const candidate of candidates) {
        if (!skippedIds.has(candidate.id)) continue;
        for (const route of candidate.previousPaths || []) protectedLocs.add(`${BASE_URL}${route}`);
      }
      sitemapLocsForPublish = protectedLocs;
      for (const page of prune ? nextReceipt.pages : []) {
        if (!page.relatedHrefs?.some((href) => deferredLocs.has(href))) continue;
        page.relatedHrefs = page.relatedHrefs.filter((href) => !deferredLocs.has(href));
        for (const dir of [distDir, offloadedDist]) {
          const file = routeToDistFile(dir, page.path);
          const html = fs.readFileSync(file, "utf8");
          fs.writeFileSync(file, pruneAssetDeferredRelatedLinks(html, deferredLocs));
        }
      }
      candidates = candidates.filter(({ id }) => !skippedIds.has(id));
    };
    const assetReceipt = filterAssetDeferredOffers(receipt, deferredIds);
    retainSitemapPathsAndPruneLinks(assetReceipt, deferredIds);
    receipt = assetReceipt;
    let outputPageCount = receipt.pages.length + (receipt.hubUpdates || []).length;
    if (!dryRun && !sitemapOnly && candidates.length === 0)
      return heldResult("assets-deferred");

    // Offers the full deploy already serves leave the queue without a publish.
    // Never fails the run: the batch does not depend on it.
    const adoptLivePages = async () => {
      try {
        const adoption = await runLiveAdoption({
          ...adoptionMode,
          candidates: adoptionCandidates,
          markAdopted: (records) => markFastPublishJobsPublished(records, { adoptedAtMs: Date.now() }),
          recordMisses: recordFastPublishAdoptionMisses,
          render: async (offers) => {
            const ids = offers.map(({ id }) => id);
            const adoptDist = path.join(tempDir, "adopt-dist");
            const adoptReceiptFile = path.join(tempDir, "adopt-receipt.json");
            fs.mkdirSync(adoptDist, { recursive: true });
            process.env.JOBS_FAST_DIST_DIR = adoptDist;
            process.env.JOBS_FAST_RESULT_FILE = adoptReceiptFile;
            await jobsSeoPagesPlugin(rootDir, {
              activeJobIds: ids,
              fastLaneVisibleJobIdsByLocale: Object.fromEntries(LOCALES.map((locale) => [
                locale, [...new Set([...liveVisibleIds[locale], ...ids])].sort(),
              ])),
              fastLaneDistDir: adoptDist,
              fastLane: true,
              fastLaneSitemapOnly: false,
              fastLaneRetryHubs: [],
              fastLaneResultFile: adoptReceiptFile,
            }).closeBundle();
            const rendered = JSON.parse(fs.readFileSync(adoptReceiptFile, "utf8"));
            const eligible = getJobSitemapAllowlist();
            if (!eligible) throw new Error("the renderer published no sitemap allowlist");
            const offloaded = prepareOffloadedPages(rootDir, rendered.pages, adoptDist, path.join(tempDir, "adopt-stage"));
            const listed = extractSitemapUrls(listedJobsXml);
            const pagesById = Map.groupBy(rendered.pages, ({ id }) => id);
            const identicalPagesById = new Map();
            // A few examples per run: without them a low match rate cannot be explained.
            let examples = 0;
            const renderedForParity = { receipt: rendered, offloadedDist: offloaded };
            finishDryRunAdoptionParityProof = () => {
              const provenIds = adoptionCandidates
                .filter(({ id }) => {
                  const expectedPages = discoveredPagePlan.pagesById.get(id) || [];
                  const renderedPages = pagesById.get(id) || [];
                  const identicalPages = identicalPagesById.get(id) || [];
                  return hasCompleteDryRunAdoptionProof(
                    expectedPages,
                    renderedPages,
                    identicalPages,
                  );
                })
                .map(({ id }) => id);
              return { ...renderedForParity, provenIds };
            };
            return {
              // All the pages a publish would write, or none.
              pagesForId: (id) => {
                const pages = pagesById.get(id) || [];
                return pages.length === (discoveredPagePlan.pagesById.get(id) || []).length ? pages : [];
              },
              readPage: async (route) => {
                const response = await fetch(`${BASE_URL}${route}`, {
                  redirect: "manual",
                  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                  headers: buildFastLaneRequestHeaders("text/html"),
                });
                if (response.status === 200) return { status: 200, html: await response.text() };
                await response.body?.cancel();
                return { status: response.status };
              },
              samePage: (live, page) => {
                const expected = fs.readFileSync(routeToDistFile(offloaded, page.path), "utf8");
                const same = isSameFastJobPage(live, expected, page.relatedHrefs);
                if (same) {
                  const matchedPages = identicalPagesById.get(page.id) || [];
                  matchedPages.push({ locale: page.locale, path: page.path });
                  identicalPagesById.set(page.id, matchedPages);
                }
                if (!same && examples < 5) {
                  examples += 1;
                  console.log(`[jobs-fast] adoption differs path=${page.path} ${describeFastJobPageDifference(live, expected, page.relatedHrefs)}`);
                }
                return same;
              },
              isListed: (route) => !eligible.has(`${BASE_URL}${route}`) || listed.has(`${BASE_URL}${route}`),
            };
          },
        });
        if (parityStrategy === "adoption-proof" && finishDryRunAdoptionParityProof) {
          dryRunAdoptionParity = finishDryRunAdoptionParityProof();
        }
        return adoption?.recorded || 0;
      } catch (error) {
        console.warn(`[jobs-fast] adoption pass failed: ${error?.message || error}`);
        return 0;
      }
    };

    let scopePlan;
    const prepareSitemaps = async (liveXml) => {
      const payload = await prepareSitemapUpdates(
        receipt, tempDir, candidates, sitemapLocsForPublish, fullBuildActiveJobDetailLocs, liveXml,
      );
      if (process.env.JOBS_FAST_REMOVALS_FILE) {
        fs.writeFileSync(
          process.env.JOBS_FAST_REMOVALS_FILE,
          formatSitemapRemovals(payload.blockedRemovals > 0 ? payload.refusedRemovals : payload.removalsByPath),
        );
      }
      return payload;
    };
    const prepareHubUpdates = async (heartbeat = null) => {
      const { written, deferred } = await prepareFastLaneHubUpdates(receipt.hubUpdates || [], {
        workplaceHeldPaths,
        readHub: (route) => {
          heartbeat?.assertHealthy();
          return readShardHubPage(route, scopeForRoute(route));
        },
        write: async (update, live) => {
          heartbeat?.assertHealthy();
          const patched = await patchLiveHubPage(update, live);
          const target = scopePlan.register(update.path, false);
          fs.writeFileSync(target, patched, "utf8");
          await assertHubUpdateSelection(update, fs.readFileSync(target, "utf8"));
        },
      });
      receipt = { ...receipt, hubUpdates: written };
      outputPageCount = receipt.pages.length + written.length;
      return deferred;
    };

    const stampScopePages = () => {
      const markers = new Map();
      const detailPaths = new Set(receipt.pages.map(({ path: route }) => route));
      for (const { distDir: scopeDist, routes } of scopePlan.sections.values()) {
        const pages = [...routes].sort().map((route) => {
          const target = routeToDistFile(scopeDist, route);
          const html = fs.readFileSync(target, "utf8");
          const servedHtml = detailPaths.has(route)
            ? fs.readFileSync(routeToDistFile(offloadedDist, route), "utf8")
            : html;
          return { route, target, html, servedHtml };
        });
        const stampedPages = stampFastShardPages(pages);
        for (const [index, { route, target }] of pages.entries()) {
          const { html, marker } = stampedPages[index];
          fs.writeFileSync(target, html, "utf8");
          markers.set(route, marker);
        }
      }
      return markers;
    };

    if (dryRun) {
      const { blockedRemovals } = await prepareSitemaps(liveJobsSitemapBeforeRender);
      scopePlan = buildScopePlan(receipt, slugToSection, distDir, tempDir);
      await prepareHubUpdates();
      stampScopePages();
      await adoptLivePages();
      if (parityStrategy === "adoption-proof") {
        if (!dryRunAdoptionParity) {
          throw new Error(
            "[jobs-fast] dry-run adoption produced no parity evidence; refusing byte-parity verification",
          );
        }
        paritySample = selectProvenDryRunParitySample(
          dryRunAdoptionParity.receipt,
          dryRunAdoptionParity.provenIds,
        );
        await verifyDryRunParity(
          dryRunAdoptionParity.receipt,
          [paritySample.id],
          paritySample,
          dryRunAdoptionParity.offloadedDist,
          tempDir,
        );
      } else {
        await verifyDryRunParity(receipt, actualBatchIds, paritySample, offloadedDist, tempDir);
      }
      console.log(
        `[jobs-fast] dry_run=true delta_candidates=${discoveredCount} selected_offers=${actualBatchIds.filter((id) => !deferredIds.has(id)).length} parity_sample=${paritySample ? 1 : 0} pages=${outputPageCount} published=0 state_written=0 flag=${flagEnabled ? "on" : "off"}`,
      );
      return {
        outcome: "dry-run-clean",
        blockedRemovals,
        offers: candidates.length,
        pages: outputPageCount,
      };
    }

    if (!flagEnabled)
      throw new Error(
        "[jobs-fast] flag changed after command admission; refusing to publish",
      );
    const admission = await acquireFastLaneWritableBatch(receipt, scopeForRoute, {
      allowSitemapOnly: candidates.some(({ id, ownershipChangePending }) =>
        ownershipChangePending && !receipt.pages.some((page) => page.id === id)),
    });
    if (admission.busy.size > 0) {
      console.log(`[jobs-fast] deferred busy-scope offers=${admission.deferredIds.size} scopes=${[...admission.busy].sort().join(",")}`);
    }
    if (!admission.leaseSet) return { outcome: "writer-busy", offers: 0, pages: 0 };
    const leaseSet = admission.leaseSet;
    let published;
    const heartbeat = startLeaseHeartbeat(leaseSet);
    try {
      retainSitemapPathsAndPruneLinks(admission.receipt, admission.deferredIds);
      receipt = admission.receipt;
      outputPageCount = receipt.pages.length + receipt.hubUpdates.length;
      assertPublishPrerequisites(rootDir, leaseSet.locks);
      // Check actual output too. The shard writer rechecks live history before pushing.
      const history = await deferFastShardHistoryCap(receipt, scopeForRoute, { cap: historyCap, readHistory });
      heartbeat.assertHealthy();
      retainSitemapPathsAndPruneLinks(history.receipt, history.deferredIds);
      receipt = history.receipt;
      outputPageCount = receipt.pages.length + receipt.hubUpdates.length;
      if (!sitemapOnly && candidates.length === 0 && outputPageCount === 0)
        return { outcome: "shard-history-deferred", offers: 0, pages: 0 };
      const moved = await holdUnpublishedRouteChanges(receipt, candidates, {
        defects, scopeForRoute,
        readRendered: (route) => fs.readFileSync(routeToDistFile(offloadedDist, route), "utf8"),
      });
      if (moved.deferredIds.size > 0) {
        retainSitemapPathsAndPruneLinks(moved.receipt, moved.deferredIds);
        receipt = moved.receipt;
        outputPageCount = receipt.pages.length + receipt.hubUpdates.length;
        if (candidates.length === 0 && outputPageCount === 0)
          return heldResult("offers-deferred");
      }
      scopePlan = buildScopePlan(receipt, slugToSection, distDir, tempDir);

      const liveJobsSitemap = await fetchLiveText(
        `${BASE_URL}/sitemap-jobs.xml`,
      );
      if (liveJobsSitemap !== liveJobsSitemapBeforeRender) {
        console.log(
          "[jobs-fast] live job sitemap changed during render; deferring the batch before publish",
        );
        return { outcome: "stale-sitemap-snapshot", offers: 0, pages: 0 };
      }
      const allHubUpdates = receipt.hubUpdates;
      const heldHubUpdates = await prepareHubUpdates(heartbeat);
      heartbeat.assertHealthy();
      if (heldHubUpdates.length && candidates.length === 0 && outputPageCount === 0) {
        await updateFastPublishPendingHubs({ add: heldHubUpdates });
        return heldResult("workplace-hubs-deferred");
      }
      const markers = stampScopePages();
      const runnerTemp = path.join(tempDir, "runner-temp");
      fs.mkdirSync(runnerTemp, { recursive: true });
      let stateRecords;
      let sitemapPayload = await prepareSitemaps(liveJobsSitemap);
      const fetchGeneration = (url) => fetchFastPageGeneration(url, markers.get(new URL(url).pathname), {
        assertHealthy: () => heartbeat.assertHealthy(),
        fetchText: (target) => fetchLiveText(target, { allowMissing: true }),
      });
      const { liveIndexablePaths, verifiedHubs } = await publishPreparedFastBatch({
        assertWriterHealthy: () => heartbeat.assertHealthy(),
        queueHubs: () => updateFastPublishPendingHubs({ add: allHubUpdates }),
        writeShards: () => publishSectionPayloads(scopePlan.sections, markers, heartbeat, runnerTemp, fallbackFile, historyCap),
        purgeShards: (pushes) => propagateFastShards(pushes, {
          assertHealthy: () => heartbeat.assertHealthy(),
          purge: ({ originUrls }) => purgePublishedShardPages(rootDir, originUrls, heartbeat),
        }),
        verifyDetails: async (readyScopes) => {
          const timedOut = new Set([...scopePlan.sections.keys()].filter((key) => !readyScopes.has(key)));
          const verified = await readPropagatedFastBatch(receipt, timedOut, scopeForRoute, fetchGeneration);
          if (timedOut.size > 0 || verified.staleIds.size > 0)
            console.log(`[jobs-fast] deferred pages-propagation offers=${verified.deferredIds.size} scopes=${[...timedOut].join(",")} stale_live_offers=${verified.staleIds.size}`);
          if (verified.deferredIds.size > 0) sitemapPayload = null;
          stateRecords = buildFastPublishStateRecords(
            candidates, discoveredIds, verified.receipt, verified.deferredIds,
          );
          retainSitemapPathsAndPruneLinks(verified.receipt, verified.deferredIds, { prune: false });
          receipt = verified.receipt;
          outputPageCount = receipt.pages.length + receipt.hubUpdates.length;
          return {
            ...await verifyPublishedDetails(receipt, offloadedDist, (url) => verified.liveHtml.get(url)),
            hubUpdates: receipt.hubUpdates,
          };
        },
        writeSitemaps: async () => {
          sitemapPayload ??= await prepareSitemaps(liveJobsSitemap);
          fullBuildActiveJobDetailLocs.clear();
          heartbeat.assertHealthy();
          if (sitemapPayload.updates.size > 0) {
            const only = [...sitemapPayload.updates.keys()].join(",");
            const result = await runChild(
              process.execPath,
              [
                path.join(rootDir, "scripts/publish-edge-files.mjs"),
                `--only=${only}`,
                `--from-dir=${sitemapPayload.sitemapDir}`,
                "--strict",
              ],
              (running) => heartbeat.setChild(running),
            );
            heartbeat.setChild(null);
            heartbeat.assertHealthy();
            if (result.error) throw result.error;
            if (result.code !== 0)
              throw new Error(
                `[jobs-fast] edge sitemap publish failed (exit ${result.code})`,
              );
          }
          await verifyPublishedSitemaps(sitemapPayload, undefined, {
            assertWriterHealthy: () => heartbeat.assertHealthy(),
          });
        },
        saveJobs: async () => {
          await markFastPublishJobsPublished(stateRecords);
          const heldIds = new Set(offerHolds.map(({ id }) => id));
          await updateFastPublishOfferHolds({
            remove: stateRecords.map(({ id }) => id).filter((id) => heldIds.has(id)),
          });
        },
        verifyHub: async (update) => {
          const html = await fetchGeneration(`${BASE_URL}${update.path}`);
          if (html === null) throw new Error("live hub generation has not propagated");
          await assertHubUpdateSelection(update, html);
        },
        acknowledgeHubs: (paths) => updateFastPublishPendingHubs({ remove: paths }),
      });
      const verifiedAtMs = Date.now();
      if (process.env.JOBS_FAST_PRIORITY_FILE) {
        fs.mkdirSync(path.dirname(process.env.JOBS_FAST_PRIORITY_FILE), {
          recursive: true,
        });
        fs.writeFileSync(
          process.env.JOBS_FAST_PRIORITY_FILE,
          `${JSON.stringify(fastPublishPriority(receipt.sitemapEntries || [], candidates))}\n`,
        );
      }
      await publishNewJobsSitemap({
        receipt,
        liveIndexablePaths,
        removalsByPath: sitemapPayload.removalsByPath,
        tempDir,
        rootDir,
        heartbeat,
      });
      const crawlToLiveSamples = candidates
        .filter((candidate) => discoveredIds.has(candidate.id))
        .map((candidate) => candidate.crawlAtMs)
        .filter(
          (crawlAtMs) =>
            Number.isFinite(crawlAtMs) && crawlAtMs <= verifiedAtMs,
        )
        .map((crawlAtMs) => verifiedAtMs - crawlAtMs);
      const averageCrawlToLiveMs = crawlToLiveSamples.length
        ? Math.round(
            crawlToLiveSamples.reduce((sum, value) => sum + value, 0) /
              crawlToLiveSamples.length,
          )
        : "unknown";
      const maxCrawlToLiveMs = crawlToLiveSamples.length
        ? Math.max(...crawlToLiveSamples)
        : "unknown";
      const publishedIds = new Set(stateRecords.map(({ id }) => id));
      const publishedSplit = fastBatchSplit(candidates.filter(({ id }) => publishedIds.has(id)));
      console.log(
        `[jobs-fast] published offers=${stateRecords.length} detail_pages=${receipt.pages.length} updated_hubs=${verifiedHubs.length} pending_hubs=${allHubUpdates.length - verifiedHubs.length} sitemap_files=${sitemapPayload.updates.size} total_pages=${outputPageCount} crawl_to_live_avg_ms=${averageCrawlToLiveMs} crawl_to_live_max_ms=${maxCrawlToLiveMs} crawl_timestamps=${crawlToLiveSamples.length}/${stateRecords.length} latency_ms=${Date.now() - startedAt} recent_new=${publishedSplit.recentNew} backlog=${publishedSplit.backlog}`,
      );
      published = {
        outcome: "published",
        blockedRemovals: sitemapPayload.blockedRemovals,
        liveVerifiedOffers: stateRecords.filter(({ paths }) => paths.length > 0).length,
        offers: stateRecords.length,
        pages: outputPageCount,
        heldOffers: countHoldsMakingRoom(ready, defects.heldIds),
        queuedRemaining: countQueuedOffers(ready, publishedIds, defects.heldIds),
      };
    } finally {
      try {
        await heartbeat.close();
      } finally {
        await releaseShardWriterLeases(leaseSet);
      }
    }
    // After the leases: reading live pages must not hold the shard writers.
    published.queuedRemaining -= await adoptLivePages();
    return published;
  } finally {
    delete process.env.JOBS_FAST_DIST_DIR;
    delete process.env.JOBS_FAST_RESULT_FILE;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  (() => {
    try {
      return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
      return false;
    }
  })()
) {
  runJobsFastPublish(parseArgs(process.argv.slice(2)))
    .then((result) => {
      const relaunch = decideFastLaneRelaunch(result, process.env);
      console.log(`[jobs-fast] relaunch=${relaunch.relaunch} reason=${relaunch.reason} depth=${relaunch.depth}`);
      if (process.env.GITHUB_OUTPUT)
        fs.appendFileSync(
          process.env.GITHUB_OUTPUT,
          `outcome=${result.outcome}\nlive_verified_offers=${result.liveVerifiedOffers || 0}\nblocked_sitemap_removals=${result.blockedRemovals ?? ''}\nrelaunch_depth=${relaunch.relaunch ? relaunch.depth : ''}\n`,
        );
      process.stdout.write(`[jobs-fast] result=${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      if (process.env.GITHUB_OUTPUT && error?.code === ASSET_FAILURE_CODE) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `failure_code=${ASSET_FAILURE_CODE}\n`);
      }
      console.error(`[jobs-fast] ${error?.stack || error}`);
      process.exitCode = 1;
    });
}
