import { AGENT_SEARCH_HEAD_HTML, articlesApiBaseScriptTag, setAgentSearchMetaForTests } from "../infra/cloudflare-worker/locale-router.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { minifyHtml } from "../build-plugins/shared/htmlMinify";
import { buildFlatBridgeFromSibling } from "../packages/articles/engine/flatHtmlRedirect";
import {
  acquireFastLaneWritableBatch,
  deferFastShardHistoryCap,
  assertFastJobSitemapTargets,
  buildFastLaneExpectedPagePlan,
  buildFastLaneRequestHeaders,
  buildFastLaneHubVisibleJobIdsByLocale,
  loadLiveListedJobsXml,
  cacheFastShardHistory,
  canonicalPathsForFastLaneJob,
  cantonHandoffIsLive,
  extractFirstPartyAssetUrls,
  fastLaneOfferRoutes,
  filterAssetDeferredOffers,
  hasGoogleAnalyticsRuntime,
  normalizeJobHtmlForParity,
  newlyListedJobUrls,
  patchLiveHubPage,
  prepareFastLaneHubUpdates,
  readShardHubPage,
  prepareFastJobAssets,
  prepareOffloadedPages,
  MAX_SITEMAP_REMOVALS_PER_RUN,
  prepareSitemapUpdates,
  formatSitemapRemovals,
  holdUnpublishedRouteChanges,
  publishPreparedFastBatch,
  previousJobSitemapEntriesToRemove,
  pruneAssetDeferredRelatedLinks,
  selectBatch,
  selectFastLaneRetryHubs,
  renderFastBatchWithinCap,
  runShardPushes,
  FAST_LANE_HISTORY_CAP,
  MAX_FILLED_PAGES_PER_RUN,
  SHARD_PUSH_CONCURRENCY,
  startLeaseHeartbeat,
  validateFirstPartyAssets,
  validateFullBuildActiveJobAlternates,
  verifyPublishedSitemaps,
  writeDryRunParityDiff,
} from "../scripts/publish-jobs-fast.mjs";
import {
  NEW_JOBS_SITEMAP_PATH,
  NEW_JOBS_WINDOW_MS,
  pruneNewJobsSitemapForServing,
  renderNewJobsSitemap,
  renderNewJobsSitemapEntry,
} from "../scripts/lib/new-jobs-sitemap.mjs";
import { discoverFastPublishJobs } from "../scripts/lib/jobs-fast-publish-state.mjs";
import { createOfferDefects } from "../scripts/lib/jobs-fast-offer-defects.mjs";
import { stripEdgeAdditions } from "../scripts/lib/strip-edge-additions.mjs";
import { dedupeListingInventoryById } from "../scripts/lib/listing-inventory-identity.mjs";
import { selectNormalizedActiveJobDetailRows } from "../build-plugins/shared/activeJobDetailInventory.mjs";
import { filterFastLaneHubInventory } from "../build-plugins/shared/fastLaneHubInventory";
import {
  ACTIVE_JOB_PAGE_LOCALES,
  buildActiveJobPathOwners,
  localizedActiveJobSlug,
} from "../build-plugins/shared/activeJobPageSelection";
import { buildCanonicalJobDetailPath } from "../build-plugins/shared/jobDetailPath";
import { buildActiveJobBridgePathPlan } from "../build-plugins/shared/jobCanonBridgePaths";
import { planFastLaneHubUpdates } from "../build-plugins/jobsSeoPagesPlugin";
import { CANTON_LISTING_GRID_END, CANTON_LISTING_GRID_START } from "../build-plugins/shared/cantonJobListingGrid";
import { TI_HUB_LATEST_JOBS_MARKER } from "../build-plugins/shared/tiHubLatestJobs";
import { ALL_CANTON_CODES } from "../build-plugins/shared/cantonSection";
import { SITEMAP_SHARD_CAP } from "../scripts/lib/sitemap-limits.mjs";

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

function resolveFixtureJobCanton<
  Job extends Parameters<typeof localizedActiveJobSlug>[0] & { canton: string },
>(job: Job): string {
  return job.canton;
}
// Reduced from run 50658782289. Keep the emitted tag shapes, trim the
// job cards and Cloudflare script to the literals relevant to this check.
const liveJobParityFixture = `<!doctype html>
<html lang=it><head><script>window.__ARTICLES_API_BASE__=window.__ARTICLES_API_BASE__||"https://cdn.frontaliereticino.ch/edge/articles-api"</script><meta charset=utf-8></head><body>
<p class=cbl><a href="/aziende/endress-hauser/">Endress+Hauser: offerte di lavoro &rarr;</a></p>
<section class=related><h2>Annunci correlati</h2><ul class=rul><li class=rj><a href="/cerca-lavoro-basilea/esempio/" class=rja>Titolo precedente</a></li></ul></section>
<script>(function(){void "window.__CF$cv$params={}; /cdn-cgi/challenge-platform/scripts/jsd/main.js";})();</script></body>
</html>`;
const renderedJobParityFixture = `<!doctype html>
<html lang=it><head><meta charset=utf-8></head><body>
<section class=related><h2>Annunci correlati</h2><ul class=rul><li class=rj><a href="/cerca-lavoro-basilea/esempio/" class=rja>Titolo aggiornato</a></li><li class=rj><a href="/cerca-lavoro-basilea/altra-offerta/" class=rja>Altra offerta</a></li></ul></section>
</body>
</html>`;
const employerLink = '<p class=cbl><a href="/aziende/endress-hauser/">Endress+Hauser: offerte di lavoro &rarr;</a></p>';

describe("jobs fast-publish parity diagnostics", () => {
  beforeEach(() => setAgentSearchMetaForTests(false));
  afterEach(() => setAgentSearchMetaForTests());

  it.each([true, false])("matches live agent search metadata only when enabled (%s)", (enabled) => {
    setAgentSearchMetaForTests(enabled);
    const rendered = "<html><head><meta charset=utf-8></head><body></body></html>";
    const live = rendered
      .replace("<head>", "<head>" + articlesApiBaseScriptTag())
      .replace("</head>", AGENT_SEARCH_HEAD_HTML + "</head>");
    const comparison = normalizeJobHtmlForParity(live, rendered, []);
    expect(comparison.live === comparison.rendered).toBe(enabled);
  });

  it("compares the real page shape after the edge bootstrap and ignores only related jobs and the edge challenge", () => {
    const expectedRelatedHrefs = ["/cerca-lavoro-basilea/esempio/", "/cerca-lavoro-basilea/altra-offerta/"];
    const fixedRender = renderedJobParityFixture.replace("<section", `${employerLink}\n<section`);
    const match = normalizeJobHtmlForParity(liveJobParityFixture, fixedRender, expectedRelatedHrefs);
    expect(match.relatedMatchesPlan).toBe(true);
    expect(match.live).toBe(match.rendered);
    expect(match.rendered).toContain("window.__ARTICLES_API_BASE__");
    expect(match.live).toContain(employerLink);
    expect(match.live).not.toContain("class=rj");
    expect(match.live).not.toContain("window.__CF$cv$params");

    const missingEmployer = normalizeJobHtmlForParity(liveJobParityFixture, renderedJobParityFixture, expectedRelatedHrefs);
    expect(missingEmployer.live).not.toBe(missingEmployer.rendered);

    const unrelatedScript = liveJobParityFixture.replace(
      "/cdn-cgi/challenge-platform/scripts/jsd/main.js",
      "/assets/site-support.js",
    );
    const changed = normalizeJobHtmlForParity(unrelatedScript, fixedRender, expectedRelatedHrefs);
    expect(changed.live).not.toBe(changed.rendered);

    for (const broken of [
      fixedRender.replace(' href="/cerca-lavoro-basilea/esempio/"', ""),
      fixedRender.replace('/cerca-lavoro-basilea/esempio/', '/cerca-lavoro-basilea/sbagliato/'),
      fixedRender.replace(/<li class=rj>.*?<\/li>/, ""),
    ]) {
      const badLink = normalizeJobHtmlForParity(liveJobParityFixture, broken, expectedRelatedHrefs);
      expect(badLink.relatedMatchesPlan).toBe(false);
      expect(badLink.live).not.toBe(badLink.rendered);
    }
  });

  it("ignores refreshes of the marked article list while comparing adjacent content", () => {
    const article = '<section class="related s-Duf2at" data-relevant-articles=1><h2 class=s-F8Mkz3>Articoli per frontalieri</h2><ul class=s-QkRjp8><li><a href="/articoli/primo/">Primo</a></li></ul></section>';
    const adjacent = '<section><h2>Condizioni del lavoro</h2></section>';
    const live = liveJobParityFixture.replace('<section', article + adjacent + '<section');
    const rendered = renderedJobParityFixture.replace('<section', employerLink + '\n' + article.replace('primo', 'secondo').replace('Primo', 'Secondo') + adjacent + '<section');
    const expected = ["/cerca-lavoro-basilea/esempio/", "/cerca-lavoro-basilea/altra-offerta/"];
    const comparison = normalizeJobHtmlForParity(live, rendered, expected);
    expect(comparison.live).toBe(comparison.rendered);
    expect(comparison.live).toContain(adjacent);
    const changed = normalizeJobHtmlForParity(live, rendered.replace('Condizioni', 'Dettagli'), expected);
    expect(changed.live).not.toBe(changed.rendered);
    const unmarked = normalizeJobHtmlForParity(live, rendered.replace(' data-relevant-articles=1', ''), expected);
    expect(unmarked.live).not.toBe(unmarked.rendered);
  });

  describe("Cloudflare email obfuscation on the served page", () => {
    // Cloudflare's encoding: one key byte, then every character XORed with it.
    const cf = (text: string, key = 0x5a) =>
      [key, ...Array.from(text, (ch) => ch.charCodeAt(0) ^ key)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const hidden = "[email&#160;protected]";
    const plain = (address: string) =>
      `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${cf(address)}">${hidden}</a>`;
    const span = (address: string) => `<span class="__cf_email__" data-cfemail="${cf(address)}">${hidden}</span>`;
    const decoder = '<script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script>';
    const page = (body: string, tail = "") =>
      `<html><head><meta charset=utf-8></head><body>${body}${tail}<script type="module" src="/assets/index.js"></script></body></html>`;
    // The served page also carries the edge bootstrap, which the comparison adds to the rendered one.
    const compare = (served: string, rendered: string) =>
      normalizeJobHtmlForParity(served.replace("<head>", "<head>" + articlesApiBaseScriptTag()), rendered, []);
    const same = (served: string, rendered: string) => {
      const comparison = compare(served, rendered);
      return comparison.live === comparison.rendered;
    };
    const address = "Selezione.Personale@esempio.ch";
    const rendered = page(`<p>Scrivi a ${address} entro venerdì.</p>`);
    const served = page(`<p>Scrivi a ${plain(address)} entro venerdì.</p>`, decoder);

    it("matches the served page when the address is the same, keeping its case", () => {
      expect(same(served, rendered)).toBe(true);
      expect(compare(served, rendered).live).toContain(address);
    });

    it("matches a mailto link, quoted or left unquoted by the minifier", () => {
      const link = `<a href="/cdn-cgi/l/email-protection#${cf(address, 0x21)}">${span(address)}</a>`;
      const servedLink = page(`<p>${link}</p>`, decoder);
      expect(same(servedLink, page(`<p><a href=mailto:${address}>${address}</a></p>`))).toBe(true);
      expect(same(servedLink, page(`<p><a href="mailto:${address}">${address}</a></p>`))).toBe(true);
      expect(same(servedLink, page(`<p><a href=mailto:altro@esempio.ch>${address}</a></p>`))).toBe(false);
    });

    it("matches a mailto link with a query", () => {
      const target = `${address}?subject=Posto%2012&body=Salve`;
      const link = `<a href="/cdn-cgi/l/email-protection#${cf(target)}">Candidati</a>`;
      expect(same(page(link, decoder), page(`<a href="mailto:${target.replace("&", "&amp;")}">Candidati</a>`))).toBe(true);
    });

    it("still fails when the served address differs from the rendered one", () => {
      for (const other of ["altro@esempio.ch", address.toLowerCase()]) {
        expect(same(page(`<p>Scrivi a ${plain(other)} entro venerdì.</p>`, decoder), rendered)).toBe(false);
      }
    });

    it("leaves any other shape in place, so parity fails", () => {
      for (const altered of [
        plain(address).replace('class="__cf_email__"', 'class="__cf_email__ x"'),
        plain(address).replace(hidden, "[email protected]"),
        plain("non un indirizzo"),
        `${plain(address)}<script src="/cdn-cgi/scripts/altro.js"></script>`,
      ]) {
        const comparison = compare(page(`<p>Scrivi a ${altered} entro venerdì.</p>`, decoder), rendered);
        expect(comparison.live).toContain("/cdn-cgi/");
        expect(comparison.live).not.toBe(comparison.rendered);
      }
    });
  });

  it("reports the first UTF-8 byte, contextual snippets and changed blocks, and saves both versions", () => {
    const directory = mkdtempSync(join(tmpdir(), "jobs-fast-diff-"));
    const prefix = "à".repeat(450);
    const live = `${prefix}old\nunchanged\nlast\n`;
    const rendered = `${prefix}new\nunchanged\nfinal\n`;
    try {
      expect(writeDryRunParityDiff(live, rendered, directory)).toEqual({
        byteOffset: 900,
        liveBytes: Buffer.byteLength(live),
        renderedBytes: Buffer.byteLength(rendered),
        changedBlocks: 2,
        liveContext: live.slice(50),
        renderedContext: rendered.slice(50),
      });
      expect(readFileSync(join(directory, "live.html"), "utf8")).toBe(live);
      expect(readFileSync(join(directory, "rendered.html"), "utf8")).toBe(rendered);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses the workspace deferred OG fallback list when offloading the parity copy", () => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-offload-"));
    vi.stubEnv("JOB_OG_DEFERRED_FALLBACKS_FILE", undefined);
    try {
      const sourceDist = join(root, "raw");
      const route = "/cerca-lavoro-ticino/example/";
      const pageFile = join(sourceDist, route, "index.html");
      const fallbackList = join(root, ".cache", "og-jobs", ".deferred-fallbacks.json");
      mkdirSync(dirname(pageFile), { recursive: true });
      mkdirSync(dirname(fallbackList), { recursive: true });
      symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
      const html = '<html><head><meta property="og:image" content="https://frontaliereticino.ch/og/jobs/example.webp"></head></html>';
      writeFileSync(pageFile, html);
      writeFileSync(fallbackList, '["example"]');

      const offloadedDist = prepareOffloadedPages(root, [{ path: route }], sourceDist, join(root, "scratch"));
      const actual = readFileSync(join(offloadedDist, route, "index.html"), "utf8");
      expect(actual).toContain("https://cdn.frontaliereticino.ch/og/jobs/archive-landing-card.webp");
      expect(readFileSync(pageFile, "utf8")).toBe(html);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("jobs fast-publish hubs start from the served page", () => {
  // Shapes read on /cerca-lavoro-svizzera/ on 2026-12-26 (12 copies of the head
  // tags, 11 of the challenge). Ray and timestamp are made up.
  const challenge = (ray: string) =>
    `<script>(function(){function c(){var b=a.contentDocument||(a.contentWindow&&a.contentWindow.document);if(b){var d=b.createElement('script');d.innerHTML="window.__CF$cv$params={r:'${ray}',t:'MTIzNDU2Nzg5MA=='};var l=window.parent.location,o;try{o=new URL(l.origin).origin}catch(e){try{o=new URL(new URL(l.href).origin).origin}catch(e){o=''}}var u='/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=${ray}',a=document.createElement('script');a.src=o?new URL(u,o).href:u;document.getElementsByTagName('head')[0].appendChild(a);";b.getElementsByTagName('head')[0].appendChild(d)}}if(document.body){var a=document.createElement('iframe');a.height=1;a.width=1;a.style.visibility='hidden';document.body.appendChild(a);if('loading'!==document.readyState)c();else if(window.addEventListener)document.addEventListener('DOMContentLoaded',c);else{var e=document.onreadystatechange||function(){};document.onreadystatechange=function(b){e(b);'loading'!==document.readyState&&(document.onreadystatechange=e,c())}}}})();</script>`;
  const decoder = '<script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script>';
  // Everything a hub ships itself, next to the places where the edge writes.
  const hub = (list: string) => `<!doctype html>
<html lang=it><head><meta charset=utf-8><link rel="preconnect" href="https://cdn.frontaliereticino.ch" crossorigin><script>window.__CDN_DATA_BASE__="https://cdn.frontaliereticino.ch"</script>
<script defer src="https://cdn.frontaliereticino.ch/assets/gpt-loader.js"></script>
<script defer src="https://cdn.frontaliereticino.ch/assets/job-board-fc-loader.js"></script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","potentialAction":{"@type":"SearchAction","target":"https://frontaliereticino.ch/?q={query}"}}</script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('consent','default',{ad_storage:'denied'});</script>
<script async crossorigin="anonymous" src="https://www.googletagmanager.com/gtag/js?id=G-TEST&amp;l=dataLayer"></script>
<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "t", "version": "2024.6.1"}'></script>
<script defer data-cfasync="false" src="https://cdn.frontaliereticino.ch/assets/site-support.js"></script>
<script defer src="https://cdn.frontaliereticino.ch/assets/adsense-loader.js"></script>
</head><body><main><h1>Offerte di lavoro</h1>${list}<p>Scrivi a Redazione@esempio.ch</p></main>
<script type="module" crossorigin src="https://cdn.frontaliereticino.ch/assets/index-entry.js"></script>
</body>
</html>`;
  const asServed = (html: string, copies: number) => html
    .replace("<head>", `<head>${articlesApiBaseScriptTag().repeat(copies)}`)
    .replace("</head>", `${AGENT_SEARCH_HEAD_HTML.repeat(copies)}</head>`)
    .replace("Redazione@esempio.ch", '<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="5a083f3e3b203335343f1a3f293f372a3335743932">[email&#160;protected]</a>')
    .replace("</body>", `${decoder}${Array.from({ length: copies }, (_, index) => challenge(`a6ff${index}`)).join("")}</body>`);
  const card = (slug: string) => `<a class="jc-link" href="/cerca-lavoro-zurigo/${slug}/">${slug}</a>`;
  const grid = (slug: string) => `${CANTON_LISTING_GRID_START}<section data-listing-grid>${card(slug)}</section>${CANTON_LISTING_GRID_END}`;
  const block = (slug: string) => `<section ${TI_HUB_LATEST_JOBS_MARKER}>${card(slug)}</section>`;

  it.each([1, 3, 12])("cleans a page that stored %i copies in one pass, and once clean leaves it alone", (copies) => {
    const page = hub(grid("cuoco"));
    expect(asServed(page, copies)).not.toBe(page);
    expect(stripEdgeAdditions(asServed(page, copies))).toBe(page);
    expect(stripEdgeAdditions(page)).toBe(page);
  });

  it("recognises what the Worker writes, whatever corpus host it names", () => {
    expect(stripEdgeAdditions(articlesApiBaseScriptTag())).toBe("");
    expect(stripEdgeAdditions(articlesApiBaseScriptTag("https://previous-host.example/frontaliere-articles"))).toBe("");
    expect(stripEdgeAdditions(AGENT_SEARCH_HEAD_HTML)).toBe("");
  });

  it("publishes the new list on a clean page", async () => {
    await expect(patchLiveHubPage({ kind: "canton-list", path: "/cerca-lavoro-svizzera/", grid: grid("saldatore") }, asServed(hub(grid("cuoco")), 3)))
      .resolves.toBe(hub(grid("saldatore")));
    await expect(patchLiveHubPage({ kind: "ticino", path: "/cerca-lavoro-ticino/", block: block("saldatore") }, asServed(hub(block("cuoco")), 3)))
      .resolves.toBe(hub(block("saldatore")));
  });

  it("still cleans a hub whose list did not change", async () => {
    await expect(patchLiveHubPage({ kind: "canton-list", path: "/cerca-lavoro-svizzera/", grid: grid("cuoco") }, asServed(hub(grid("cuoco")), 3)))
      .resolves.toBe(hub(grid("cuoco")));
    await expect(patchLiveHubPage({ kind: "ticino", path: "/cerca-lavoro-ticino/", block: block("cuoco") }, asServed(hub(block("cuoco")), 3)))
      .resolves.toBe(hub(block("cuoco")));
  });
});

describe("jobs fast-publish missing assets", () => {
  const receipt = {
    pages: [
      { id: "missing", path: "/offerta/" },
      { id: "missing", path: "/en/offer/" },
      { id: "healthy", path: "/altra-offerta/" },
    ],
    sitemapEntries: [{ id: "missing" }, { id: "healthy" }],
    hubUpdates: [{ path: "/cerca-lavoro/" }],
  };
  function withAssets(root: string) {
    const dist = join(root, "dist");
    for (const page of receipt.pages) {
      const file = join(dist, page.path, "index.html");
      const slug = page.path === "/offerta/" ? "missing-card" : "known-card";
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `<html><head><meta property="og:image" content="https://frontaliereticino.ch/og/jobs/${slug}.webp"></head></html>`);
    }
    return dist;
  }

  it.each([true, false])("validates the full-build OG fallback before admitting an offer (fallback available: %s)", async (available) => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-assets-"));
    const request = vi.fn(async (url: URL) => new Response(null, {
      status: url.pathname.endsWith("/missing-card.webp") ||
        (!available && url.pathname.endsWith("/archive-landing-card.webp")) ? 404 : 200,
    }));
    try {
      symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
      const result = await prepareFastJobAssets(root, receipt, [], withAssets(root), join(root, "scratch"), true, request);
      expect(request.mock.calls.some(([url]) => url.pathname === "/og/jobs/archive-landing-card.webp")).toBe(true);
      expect(readFileSync(join(result.offloadedDist, "offerta/index.html"), "utf8"))
        .toContain("https://cdn.frontaliereticino.ch/og/jobs/archive-landing-card.webp");
      const eligible = filterAssetDeferredOffers(receipt, result.deferredIds);
      expect([...result.deferredIds]).toEqual(available ? [] : ["missing"]);
      expect(eligible.pages).toEqual(available ? receipt.pages : [receipt.pages[2]]);
      expect(eligible.sitemapEntries).toEqual(available ? receipt.sitemapEntries : [receipt.sitemapEntries[1]]);
      expect(eligible.hubUpdates).toEqual(available ? receipt.hubUpdates : []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds a gone CDN job OG card to the fallback inventory", async () => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-assets-"));
    const request = vi.fn(async (url: URL) => new Response(null, {
      status: url.pathname.endsWith("/missing-card.webp") ? 410 : 200,
    }));
    try {
      symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
      const result = await prepareFastJobAssets(root, receipt, [], withAssets(root), join(root, "scratch"), true, request);
      expect(request.mock.calls.some(([url]) => url.pathname === "/og/jobs/archive-landing-card.webp")).toBe(true);
      expect(readFileSync(join(result.offloadedDist, "offerta/index.html"), "utf8"))
        .toContain("https://cdn.frontaliereticino.ch/og/jobs/archive-landing-card.webp");
      expect([...result.deferredIds]).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("defers only the offer whose landscape image is unavailable", async () => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-assets-"));
    try {
      symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
      const dist = withAssets(root);
      const card = "/og/jobs-landscape/missing-card.webp";
      writeFileSync(join(dist, "offerta/index.html"), `<meta property="og:image" content="https://frontaliereticino.ch${card}">`);
      const request = vi.fn(async (url: URL) => new Response(null, {
        status: url.pathname === card ? 404 : 200,
      }));
      const result = await prepareFastJobAssets(root, receipt, [], dist, join(root, "scratch"), true, request);
      expect([...result.deferredIds]).toEqual(["missing"]);
      expect(filterAssetDeferredOffers(receipt, result.deferredIds).pages).toEqual([receipt.pages[2]]);
      expect(request.mock.calls.map(([url]) => url.pathname)).not.toContain("/og/jobs/archive-landing-card.webp");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes a deferred destination from related cards while retaining healthy links", () => {
    const deferred = "https://frontaliereticino.ch/offerta/";
    const healthy = "https://frontaliereticino.ch/altra-offerta/";
    const card = (href: string) => `<li class=rj><a href="${href}" class=rja>Offerta</a></li>`;
    const unrelated = `<a href="${deferred}">Other section</a>`;
    const section = `<section class=related><h2>Annunci correlati</h2><ul class=rul>${card(deferred)}${card(healthy)}</ul></section>`;
    expect(pruneAssetDeferredRelatedLinks(unrelated + section, new Set([deferred])))
      .toBe(unrelated + section.replace(card(deferred), ""));
    expect(pruneAssetDeferredRelatedLinks(unrelated + section, new Set([deferred, healthy])))
      .toBe(unrelated);
  });

  it.each(["index.css", "index-entry.js"])("blocks the batch when the shared %s is unavailable", async (asset) => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-assets-"));
    try {
      const dist = withAssets(root);
      writeFileSync(join(dist, "offerta/index.html"), asset.endsWith(".css")
        ? `<link rel="stylesheet" href="/assets/${asset}">`
        : `<script src="/assets/${asset}"></script>`);
      await expect(validateFirstPartyAssets(receipt, dist, async (url: URL) =>
        new Response(null, { status: url.pathname.startsWith("/assets/") ? 404 : 200 })))
        .rejects.toThrow(`/assets/${asset} HTTP 404`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("jobs fast-publish writer admission", () => {
  const receipt = {
    pages: [
      { id: "busy", path: "/zurigo/offer/" },
      { id: "busy", path: "/fr/zurigo/offer/" },
      { id: "free", path: "/ticino/offer/" },
      { id: "free", path: "/fr/ticino/offer/" },
    ],
    sitemapEntries: [{ id: "busy" }, { id: "free" }],
    hubUpdates: [
      { path: "/fr/zurigo/", grid: "" },
      { path: "/zurigo/", grid: '<a href="/zurigo/offer/">Busy</a>' },
      { path: "/ticino/", grid: '<a href="/ticino/offer/">Free</a>' },
    ],
  };
  const scopeForRoute = (route: string) => {
    const [, first, second] = route.split("/");
    return first === "fr" ? { section: second, locale: "fr" } : { section: first, locale: "it" };
  };

  it("retries atomically with healthy offers and only independent, unlocked hubs", async () => {
    const acquire = vi.fn()
      .mockResolvedValueOnce({ acquired: false, busy: ["zurigo:fr"] })
      .mockResolvedValueOnce({ acquired: true });
    const batch = await acquireFastLaneWritableBatch(receipt, scopeForRoute, { acquire });
    expect([...batch.deferredIds]).toEqual(["busy"]);
    expect(batch.receipt.pages).toEqual(receipt.pages.slice(2));
    expect(batch.receipt.sitemapEntries).toEqual([receipt.sitemapEntries[1]]);
    expect(batch.receipt.hubUpdates).toEqual([receipt.hubUpdates[2]]);
    expect(acquire.mock.calls[1][0]).toEqual([
      { section: "ticino", locale: "it" },
      { section: "ticino", locale: "fr" },
      { section: "__sitemaps__", locale: "it" },
    ]);
  });

  it.each([50, 51])("publishes only the eligible offer when one shard has %i commits", async (count) => {
    const batch = await deferFastShardHistoryCap(receipt, scopeForRoute, {
      cap: 50,
      readHistory: async ({ section, locale }) => section === "zurigo" && locale === "fr" ? count : 10,
    });
    expect([...batch.deferredIds]).toEqual(["busy"]);
    expect(batch.receipt.pages).toEqual(receipt.pages.slice(2));
    expect(batch.receipt.sitemapEntries).toEqual([receipt.sitemapEntries[1]]);
    expect(batch.receipt.hubUpdates).toEqual([receipt.hubUpdates[2]]);

    const push = vi.fn(async (route: string) => {
      if (route.includes("/zurigo/")) throw new Error("simulated shard history rejection");
      return route;
    });
    const saveJobs = vi.fn();
    await publishPreparedFastBatch({
      assertWriterHealthy: vi.fn(),
      queueHubs: vi.fn(),
      writeShards: () => Promise.all(batch.receipt.pages.map(({ path }) => push(path))),
      purgeShards: async (routes: string[]) => routes,
      verifyDetails: async () => ({ hubUpdates: batch.receipt.hubUpdates }),
      writeSitemaps: vi.fn(),
      saveJobs,
      verifyHub: vi.fn(),
      acknowledgeHubs: vi.fn(),
    });
    expect(push.mock.calls).toEqual([["/ticino/offer/"], ["/fr/ticino/offer/"]]);
    expect(saveJobs).toHaveBeenCalledOnce();
  });

  it("lets the fast lane use the last slot, so every deferred shard is one a full push flattens", async () => {
    const batch = await deferFastShardHistoryCap(receipt, scopeForRoute, {
      cap: 50,
      readHistory: async () => 49,
    });
    expect([...batch.deferredIds]).toEqual([]);
    expect(batch.receipt.pages).toEqual(receipt.pages);
  });

  it.each([[["zurigo:fr", "ticino:fr"]], [["__sitemaps__:it"]]])("retains writer-busy when the batch cannot make progress (%s)", async (busy) => {
    const acquire = vi.fn().mockResolvedValue({ acquired: false, busy });
    const batch = await acquireFastLaneWritableBatch(receipt, scopeForRoute, { acquire });
    expect(batch.leaseSet).toBeNull();
    expect([...batch.deferredIds]).toEqual(["busy", "free"]);
    expect(acquire).toHaveBeenCalledTimes(1);
  });
});

describe("jobs fast-publish offers whose address moved", () => {
  it("requires the exact historic bridge and the same live posting on the new route", async () => {
    const source = "/cerca-lavoro-giura/historic-offer/";
    const target = "/cerca-lavoro-argovia/offer/";
    const ownerId = "offer";
    const canonical = "https://frontaliereticino.ch" + target;
    const routes = [{ ownerId, source, target }];
    const pages = new Map([
      [source, minifyHtml(buildFlatBridgeFromSibling("", canonical))],
      [target, minifyHtml(`<link rel="canonical" href="${canonical}"><script type="application/ld+json">{"@type":"JobPosting","identifier":{"value":"offer"}}</script>`)],
    ]);
    const readPage = async (route: string) => pages.get(route) ?? null;
    await expect(cantonHandoffIsLive(routes, readPage)).resolves.toBe(true);

    pages.set(target, pages.get(target)!.replace('"value":"offer"', '"value":"other"'));
    await expect(cantonHandoffIsLive(routes, readPage)).resolves.toBe(false);
    pages.delete(source);
    await expect(cantonHandoffIsLive(routes, readPage)).resolves.toBe(false);
  });

  const MOVED = 57;
  // The batch of 2026-12-25: 188 offers, 57 with a new address, from 15 employers.
  const candidates = Array.from({ length: 188 }, (_, i) => ({
    id: `offer-${i}`,
    previousPaths: [i < MOVED ? `/zurigo/offer-${i}/` : `/ticino/offer-${i}/`],
  }));
  const receipt = {
    pages: candidates.map(({ id }) => ({ id, path: `/ticino/${id}/`, relatedHrefs: [] })),
    sitemapEntries: candidates.map(({ id }) => ({ id })),
    hubUpdates: [
      { path: "/ticino/", grid: '<a href="/ticino/offer-187/">unmoved</a>' },
      { path: "/zurigo/", grid: '<a href="/ticino/offer-0/">moved</a>' },
    ],
  };
  const save = vi.fn(async (_entries: { id: string; reason: string }[]) => {});
  const ledger = () => createOfferDefects({
    batchSize: candidates.length,
    employerForId: (id: string) => `employer-${Number(id.split("-")[1]) % 15}`,
    save,
    undo: vi.fn(),
  });
  const hold = (defects: ReturnType<typeof ledger>) => holdUnpublishedRouteChanges(receipt, candidates, {
    defects,
    scopeForRoute: (route: string) => ({ section: route.split("/")[1], locale: "it" }),
    readRendered: () => "<body>new</body>",
  });
  // Through the real live read: only a 404 or another page means "not published".
  const liveAnswers = (answer: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(answer));

  beforeEach(() => {
    save.mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["is missing", () => new Response("", { status: 404 })],
    ["is another page", () => new Response("<body>old</body>")],
  ])("publishes the 131 others and holds the 57 whose new address %s", async (_, answer) => {
    liveAnswers(async () => answer());
    const defects = ledger();
    const rest = await hold(defects);
    expect(rest.receipt.pages).toEqual(receipt.pages.slice(MOVED));
    expect(rest.receipt.sitemapEntries).toEqual(receipt.sitemapEntries.slice(MOVED));
    expect(rest.receipt.hubUpdates).toEqual([receipt.hubUpdates[0]]);
    expect(rest.deferredIds.size).toBe(MOVED);
    expect(defects.heldIds.size).toBe(MOVED);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0][0]).toEqual({
      id: "offer-0",
      reason: "route-not-published: canonical route changed and full deploy has not published /ticino/offer-0/",
    });
  });

  it.each([
    ["HTTP 503", async () => new Response("", { status: 503 }), "returned HTTP 503"],
    ["HTTP 403", async () => new Response("", { status: 403 }), "returned HTTP 403"],
    ["no answer", async () => { throw new TypeError("fetch failed"); }, "fetch failed"],
  ])("stops the run and holds nothing when the check cannot read the site: %s", async (_, answer, message) => {
    liveAnswers(answer);
    const defects = ledger();
    await expect(hold(defects)).rejects.toThrow(message);
    expect(save).not.toHaveBeenCalled();
    expect(defects.heldIds.size).toBe(0);
  });

  it("recognises a published page behind what the edge adds to it", async () => {
    // Every served page carries this per-request script: a byte comparison never passes.
    const challenge = '<script>(function(){window.__CF$cv$params={r:"1"};var a="/cdn-cgi/challenge-platform/scripts/jsd/main.js";})();</script>';
    liveAnswers(async () => new Response(`<body>new${challenge}</body>`));
    const rest = await hold(ledger());
    expect(rest.receipt.pages).toEqual(receipt.pages);
    expect(rest.deferredIds.size).toBe(0);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("jobs fast-publish sitemap ownership", () => {
  const apex = "https://frontaliereticino.ch";
  it("rejects a Pages path before the edge uploader can receive it", () => {
    expect(() => assertFastJobSitemapTargets([
      "/sitemap-jobs.xml", "/sitemap-jobs-zurigo-fr.xml", "/sitemap-jobs-zurigo-fr-001.xml",
    ])).not.toThrow();
    for (const pathname of ["/sitemap-jobs-legacy-001.xml", "/sitemap-index.xml"]) {
      expect(() => assertFastJobSitemapTargets([pathname])).toThrow(pathname);
    }
  });

  describe("addresses taken out of the sitemaps", () => {
    const urlset = (...locs: string[]) => `<?xml version="1.0"?><urlset>${locs.map((loc) => `<url><loc>${loc}</loc></url>`).join("")}</urlset>`;
    const itOld = `${apex}/cerca-lavoro-lucerna/muratore-esempio-lucerna/`;
    const itNew = `${apex}/cerca-lavoro-zurigo/muratore-esempio-zurigo/`;
    const deOld = `${apex}/de/jobs-in-luzern/maurer-esempio-luzern/`;
    const deNew = `${apex}/de/jobs-in-zurich/maurer-beispiel-zurich/`;
    const goneIt = `${apex}/cerca-lavoro-lucerna/annuncio-sparito/`;
    const goneDe = `${apex}/de/jobs-in-luzern/ausgeschriebene-stelle/`;
    const oldPaths = [itOld, deOld].map((loc) => loc.slice(apex.length));
    const offer = { id: "job-1", previousPaths: oldPaths };
    const german = { loc: deNew, cantonSlug: "zurigo", locale: "de" };
    const entry = (over = {}) => ({ id: "job-1", loc: itNew, urlEntry: ` <url><loc>${itNew}</loc></url>`, variants: [german], ...over });
    const plan = async ({ offers = [offer] as any[], sitemapEntries = [] as any[], allowed = [itNew, deNew], active = [itNew, deNew],
      root = [itOld, goneIt], zurich = [] as string[], lucerna = [deOld, goneDe], legacy = [] as string[], shard = "sitemap-jobs-zurigo-de.xml" } = {}) => {
      const temp = mkdtempSync(join(tmpdir(), "jobs-fast-sitemaps-"));
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const files: Record<string, string> = {
        "sitemap-jobs-lucerna-de.xml": urlset(...lucerna),
        [shard]: urlset(...zurich),
        "sitemap-jobs-legacy-001.xml": urlset(...legacy),
      };
      files["sitemap-index.xml"] = `<?xml version="1.0"?><sitemapindex>${Object.keys(files).map((name) => `<sitemap><loc>${apex}/${name}</loc></sitemap>`).join("")}</sitemapindex>`;
      try {
        const result = await prepareSitemapUpdates(
          { pages: [], sitemapEntries }, temp, offers, new Set(allowed), new Set(active), urlset(...root),
          async (url: string) => files[url.slice(apex.length + 1)],
        );
        return {
          removed: [...result.removalsByPath.values()].flatMap((locs) => [...locs]).sort(),
          updates: result.updates,
          log: log.mock.calls.flat().join("\n"),
        };
      } finally {
        log.mockRestore();
        rmSync(temp, { recursive: true, force: true });
      }
    };

    it("keeps the URL of a job that left the dataset, in the root and in the language shards", async () => {
      const result = await plan({ offers: [] });
      expect(result.removed).toEqual([]);
      expect([...result.updates.keys()]).toEqual([]);
      // Also when the same run writes to the files that list it.
      const busy = await plan({ offers: [], sitemapEntries: [entry({ variants: [{ loc: `${apex}/de/jobs-in-luzern/neue-stelle/`, cantonSlug: "lucerna", locale: "de" }] })] });
      expect(busy.removed).toEqual([]);
      expect(busy.updates.get("/sitemap-jobs.xml")).toContain(goneIt);
      expect(busy.updates.get("/sitemap-jobs-lucerna-de.xml")).toContain(goneDe);
    });

    it("counts in the log what the next full deploy will drop", async () => {
      expect((await plan({ offers: [] })).log).toContain("replaced by this run=0 da togliere al prossimo deploy=4");
      expect((await plan({ sitemapEntries: [entry()] })).log).toContain("replaced by this run=2 da togliere al prossimo deploy=2");
    });

    it("swaps the old address for the new one of the same offer, one language at a time", async () => {
      const swapped = await plan({ sitemapEntries: [entry()] });
      expect(swapped.removed).toEqual([itOld, deOld].sort());
      expect(swapped.updates.get("/sitemap-jobs.xml")).toContain(itNew);
      expect(swapped.updates.get("/sitemap-jobs-zurigo-de.xml")).toContain(deNew);
      expect(swapped.updates.get("/sitemap-jobs-lucerna-de.xml")).not.toContain(deOld);
      expect((await plan({ sitemapEntries: [entry({ variants: [] })] })).removed).toEqual([itOld]);
    });

    it("keeps the old address when this run does not list the new one", async () => {
      // Not published now, even if the new address is already live.
      expect((await plan({ root: [itOld, itNew], zurich: [deNew] })).removed).toEqual([]);
      // The shard of the new address is not in the index, or is full.
      expect((await plan({ sitemapEntries: [entry()], shard: "sitemap-jobs-berna-de.xml" })).removed).toEqual([itOld]);
      const full = Array.from({ length: SITEMAP_SHARD_CAP }, (_, i) => `${apex}/de/jobs-in-zurich/stelle-${i}/`);
      expect((await plan({ sitemapEntries: [entry()], zurich: full })).removed).toEqual([itOld]);
    });

    it("publishes the batch when the root has less room than the new addresses", async () => {
      // Run 51487526456: 38997 live URLs and 24 new Italian addresses.
      const live = Array.from({ length: SITEMAP_SHARD_CAP - 4 }, (_, i) => `${apex}/cerca-lavoro-zurigo/annuncio-${i}/`);
      const rows = Array.from({ length: 24 }, (_, i) => {
        const loc = `${apex}/cerca-lavoro-zurigo/nuovo-${i}/`;
        return entry({ id: `job-${i}`, loc, urlEntry: ` <url><loc>${loc}</loc></url>`, variants: i === 0 ? [german] : [] });
      });
      const result = await plan({ offers: [], sitemapEntries: rows, root: [itOld, ...live] });
      const xml = result.updates.get("/sitemap-jobs.xml");
      expect(xml.split("<url>").length - 1).toBe(SITEMAP_SHARD_CAP);
      expect(xml.split("/nuovo-").length - 1).toBe(3);
      expect(xml).toContain(itOld);
      expect(result.updates.get("/sitemap-jobs-zurigo-de.xml")).toContain(deNew);
      expect(result.log).toContain("sitemap-jobs.xml has 38997 of 39000 URLs: added=3 waiting for the full deploy=21");
    });

    it("keeps the old Italian address when the full root cannot take the new one, and updates the listed ones", async () => {
      const live = Array.from({ length: SITEMAP_SHARD_CAP - 2 }, (_, i) => `${apex}/cerca-lavoro-zurigo/annuncio-${i}/`);
      const listedEntry = entry({ id: "job-9", loc: live[0], urlEntry: ` <url><loc>${live[0]}</loc><lastmod>2026-12-24</lastmod></url>`, variants: [] });
      const result = await plan({ sitemapEntries: [entry({ variants: [] }), listedEntry], root: [itOld, goneIt, ...live] });
      expect(result.removed).toEqual([]);
      expect(result.updates.get("/sitemap-jobs.xml")).not.toContain(itNew);
      expect(result.updates.get("/sitemap-jobs.xml")).toContain("<lastmod>2026-12-24</lastmod>");
      // Over the cap already: still no failure.
      const over = await plan({ offers: [], sitemapEntries: [listedEntry], root: [itOld, goneIt, itNew, ...live] });
      expect(over.updates.get("/sitemap-jobs.xml")).toContain("<lastmod>2026-12-24</lastmod>");
    });

    it("adds to a language shard the addresses that fit", async () => {
      const live = Array.from({ length: SITEMAP_SHARD_CAP - 1 }, (_, i) => `${apex}/de/jobs-in-zurich/stelle-${i}/`);
      const second = { ...german, loc: `${apex}/de/jobs-in-zurich/zweite-stelle/` };
      const result = await plan({ sitemapEntries: [entry(), entry({ id: "job-2", loc: `${apex}/cerca-lavoro-zurigo/seconda/`, urlEntry: ` <url><loc>${apex}/cerca-lavoro-zurigo/seconda/</loc></url>`, variants: [second] })], zurich: live });
      expect(result.updates.get("/sitemap-jobs-zurigo-de.xml")).toContain(deNew);
      expect(result.updates.get("/sitemap-jobs-zurigo-de.xml")).not.toContain(second.loc);
    });

    it("counts as live the jobs of the continuations and the new jobs the root had no room for", async () => {
      const files: Record<string, string> = {
        "sitemap-index.xml": `<sitemapindex>${["sitemap-jobs.xml", "sitemap-jobs-legacy-001.xml", "sitemap-jobs-zurigo-de.xml"].map((name) => `<sitemap><loc>${apex}/${name}</loc></sitemap>`).join("")}</sitemapindex>`,
        "sitemap-jobs-legacy-001.xml": urlset(itOld),
        "sitemap-new-jobs.xml": urlset(itNew),
      };
      const xml = await loadLiveListedJobsXml(urlset(goneIt), async (url: string) => files[url.slice(apex.length + 1)]);
      for (const loc of [goneIt, itOld, itNew]) expect(xml).toContain(loc);
    });

    it("leaves an old address in a sitemap file of the full deploy", async () => {
      const result = await plan({ sitemapEntries: [entry()], root: [], legacy: [itOld] });
      expect(result.removed).toEqual([deOld]);
      expect(result.updates.has("/sitemap-jobs-legacy-001.xml")).toBe(false);
    });

    it("does not take an address because another offer, such as its duplicate, is published", async () => {
      expect((await plan({ sitemapEntries: [entry({ id: "job-2" })] })).removed).toEqual([]);
      expect((await plan({ offers: [offer, { id: "job-2", previousPaths: [] }], sitemapEntries: [entry({ id: "job-2" })] })).removed).toEqual([]);
    });

    it("keeps an old address that is now the page of another active offer, listed or not", async () => {
      expect((await plan({ sitemapEntries: [entry()], allowed: [itNew, deNew, itOld] })).removed).toEqual([deOld]);
      expect((await plan({ sitemapEntries: [entry()], active: [itNew, deNew, itOld] })).removed).toEqual([deOld]);
    });

    it("keeps an active address the full build refuses", async () => {
      expect((await plan({ offers: [], active: [itOld, deOld], allowed: [] })).removed).toEqual([]);
    });

    it("swaps nothing over the cap, and still adds the new address", async () => {
      const run = async (count: number) => {
        const temp = mkdtempSync(join(tmpdir(), "jobs-fast-sitemaps-"));
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const previousPaths = Array.from({ length: count }, (_, i) => `/cerca-lavoro-zurigo/vecchio-indirizzo-${i}/`);
        try {
          const result = await prepareSitemapUpdates(
            { pages: [], sitemapEntries: [entry({ variants: [] })] }, temp, [{ id: "job-1", previousPaths }],
            new Set([itNew]), new Set([itNew]), urlset(...previousPaths.map((route) => apex + route)),
            async () => '<?xml version="1.0"?><sitemapindex></sitemapindex>',
          );
          const xml = result.updates.get("/sitemap-jobs.xml");
          expect(xml).toContain(itNew);
          return {
            left: xml.split("vecchio-indirizzo-").length - 1, blocked: result.blockedRemovals, recorded: result.removalsByPath.size,
            listed: formatSitemapRemovals(result.blockedRemovals > 0 ? result.refusedRemovals : result.removalsByPath).split("\n").length - 1,
            alarm: log.mock.calls.flat().join("\n").includes("::error title=Job sitemap removals blocked::"),
          };
        } finally {
          log.mockRestore();
          rmSync(temp, { recursive: true, force: true });
        }
      };
      const cap = MAX_SITEMAP_REMOVALS_PER_RUN;
      expect(await run(cap)).toEqual({ left: 0, blocked: 0, recorded: 1, listed: cap, alarm: false });
      expect(await run(cap + 1)).toEqual({ left: cap + 1, blocked: cap + 1, recorded: 0, listed: cap + 1, alarm: true });
    });
  });
  it("does not copy a Pages continuation loc into the edge root", async () => {
    const temp = mkdtempSync(join(tmpdir(), "jobs-fast-sitemaps-"));
    const loc = apex + "/cerca-lavoro-zurigo/esempio/";
    const urlEntry = ` <url><loc>${loc}</loc></url>`;
    const emptyRoot = '<?xml version="1.0"?><urlset></urlset>';
    const legacy = '/sitemap-jobs-legacy-001.xml';
    const fetchSitemap = vi.fn(async (url: string) => url.endsWith(legacy)
      ? `<?xml version="1.0"?><urlset>${urlEntry}</urlset>`
      : `<?xml version="1.0"?><sitemapindex><sitemap><loc>${apex}${legacy}</loc></sitemap></sitemapindex>`);
    try {
      const plan = await prepareSitemapUpdates(
        { pages: [], sitemapEntries: [{ loc, urlEntry }] }, temp, [],
        new Set([loc]), new Set([loc]), emptyRoot, fetchSitemap,
      );
      expect([...plan.updates.keys()]).toEqual([]);
      expect(fetchSitemap).toHaveBeenCalledWith(apex + legacy);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("jobs fast-publish HTML asset contract", () => {
  it("deduplicates an eligible repeated stable ID before the fast-publish state guard", async () => {
    const rows = [
      { id: "fast-duplicate", slug: "first-route", title: "Role", company: "Company" },
      { id: "fast-duplicate", slug: "second-route", title: "Role", company: "Company" },
    ];
    await expect(discoverFastPublishJobs(rows, { now: Date.now() }))
      .rejects.toThrow(/duplicate stable job ID in active corpus/);
    expect(dedupeListingInventoryById(rows)).toEqual([rows[0]]);
  });

  it("keeps the newest durable duplicate as the full-build and fast-publish route owner", () => {
    const older = {
      id: "ordered-fast-job",
      slug: "older-fast-route",
      title: "Older role",
      company: "Company",
      canton: "ZH",
      datePosted: daysAgo(12),
    };
    const newer = {
      ...older,
      slug: "newest-fast-route",
      title: "Current role",
      datePosted: daysAgo(1),
    };
    const selected = selectNormalizedActiveJobDetailRows([older, newer]).jobs;

    expect(selected).toEqual([newer]);
    const owners = buildActiveJobPathOwners(
      selected,
      ACTIVE_JOB_PAGE_LOCALES,
      resolveFixtureJobCanton,
      localizedActiveJobSlug,
    );
    const paths = canonicalPathsForFastLaneJob(selected[0], {
      buildCanonicalJobDetailPath,
      resolveJobCanton: resolveFixtureJobCanton,
      pathOwners: owners,
    });
    expect(paths).toContain(
      buildCanonicalJobDetailPath("it", newer, newer.slug, "ZH"),
    );

    const fullRenderer = readFileSync(
      new URL("../build-plugins/jobsSeoPagesPlugin.ts", import.meta.url),
      "utf8",
    );
    const fastPublisher = readFileSync(
      new URL("../scripts/publish-jobs-fast.mjs", import.meta.url),
      "utf8",
    );
    expect(fullRenderer).toMatch(/selectNormalizedActiveJobDetailRows\(iterateJsonArrayFile\(jobsPath\)\)/);
    expect(fastPublisher).toMatch(/dedupeListingInventoryById\(\s*eligibleJobs\.sort\(compareActiveJobsByStableOrder\)/);
  });

  it("matches full-build canonical routes and emits no previous-slug or cross-locale bridges", () => {
    const jobs = [{
      id: "fast-parity-active",
      slug: "current-it-route",
      slugByLocale: {
        it: "current-it-route",
        en: "current-en-route",
        de: "current-de-route",
        fr: "current-fr-route",
      },
      previousSlugs: ["previous-it-route"],
      previousSlugsByLocale: { en: ["previous-en-route"] },
      canton: "ZH",
    }];
    const helpers = {
      buildCanonicalJobDetailPath,
      resolveJobCanton: resolveFixtureJobCanton,
    };
    const owners = buildActiveJobPathOwners(
      jobs,
      ACTIVE_JOB_PAGE_LOCALES,
      helpers.resolveJobCanton,
      localizedActiveJobSlug,
    );
    const fastPaths = canonicalPathsForFastLaneJob(jobs[0], {
      ...helpers,
      pathOwners: owners,
    });
    const fullPaths = ACTIVE_JOB_PAGE_LOCALES.map((locale) =>
      buildCanonicalJobDetailPath(locale, jobs[0], localizedActiveJobSlug(jobs[0], locale), "ZH"),
    );
    const bridgePaths = buildActiveJobBridgePathPlan(jobs, {
      winners: {},
      reservedHubSlugs: new Set(),
    }).bridgePaths.map((bridge) => bridge.path);

    expect(fastPaths).toEqual(fullPaths);
    expect(fastPaths.some((route) => bridgePaths.includes(route))).toBe(false);

    const fullRenderer = readFileSync(
      new URL("../build-plugins/jobsSeoPagesPlugin.ts", import.meta.url),
      "utf8",
    );
    const fastPublisher = readFileSync(
      new URL("../scripts/publish-jobs-fast.mjs", import.meta.url),
      "utf8",
    );
    const fastLaneExit = fullRenderer.indexOf("if (options.fastLane) {");
    const previousBridgePhase = fullRenderer.indexOf(
      "/* ── Retained full-content pages for previousSlugs",
    );
    expect(fastLaneExit).toBeGreaterThan(-1);
    expect(previousBridgePhase).toBeGreaterThan(fastLaneExit);
    expect(fastPublisher).not.toContain("__BRIDGE_TARGET_SLUG__");
    expect(fastPublisher).not.toContain("previousSlugsByLocale");
    expect(fastPublisher).toContain("canonicalPathsForFastLaneJob");
    const livenessFilter = fastPublisher.indexOf(".filter((job) => activeJobLivenessExclusionReason(job) === null)");
    const stableOrder = fastPublisher.indexOf(
      "dedupeListingInventoryById(\n    eligibleJobs.sort(compareActiveJobsByStableOrder)",
    );
    const pathOwnership = fastPublisher.indexOf("const fullBuildPathOwners");
    expect(livenessFilter).toBeGreaterThan(-1);
    expect(livenessFilter).toBeLessThan(pathOwnership);
    expect(stableOrder).toBeGreaterThan(livenessFilter);
    expect(stableOrder).toBeLessThan(pathOwnership);
  });

  it("matches the full build's all-or-nothing active hreflang contract", () => {
    const partialPages = [
      { locale: "it", path: "/it/jobs/partial-it/" },
      { locale: "de", path: "/de/jobs/partial-de/" },
      { locale: "fr", path: "/fr/jobs/partial-fr/" },
    ];
    expect(() =>
      validateFullBuildActiveJobAlternates(new Map(), partialPages, "it"),
    ).not.toThrow();
    expect(() =>
      validateFullBuildActiveJobAlternates(
        new Map([["en", ["https://frontaliereticino.ch/en/jobs/partial-en/"]]]),
        partialPages,
        "it",
      ),
    ).toThrow(/partial locale ownership/);

    const completePages = ["it", "en", "de", "fr"].map((locale) => ({
      locale,
      path: `/${locale}/jobs/full-${locale}/`,
    }));
    const completeAlternates = new Map(
      completePages.map((page) => [
        page.locale,
        [`https://frontaliereticino.ch${page.path}`],
      ]),
    );
    completeAlternates.set("x-default", [
      "https://frontaliereticino.ch/it/jobs/full-it/",
    ]);
    expect(() =>
      validateFullBuildActiveJobAlternates(
        completeAlternates,
        completePages,
        "it",
      ),
    ).not.toThrow();
  });

  it("uses the full renderer's locale ownership for partially translated offers", () => {
    const jobs = [
      { id: "full-build-winner", slug: "shared-route", canton: "TI" },
      {
        id: "partial-translation",
        slug: "partial-role",
        slugByLocale: {
          it: "partial-role-it",
          de: "partial-role-de",
          fr: "partial-role-fr",
          en: "shared-route",
        },
        canton: "TI",
        needsRetranslation: true,
        sourceLang: "de",
      },
      {
        id: "fully-shadowed",
        slug: "shared-route",
        slugByLocale: {
          it: "shared-route",
          en: "shared-route",
          de: "shared-route",
          fr: "shared-route",
        },
        canton: "TI",
      },
    ];
    const helpers = {
      buildCanonicalJobDetailPath,
      resolveJobCanton: resolveFixtureJobCanton,
    };
    const plan = buildFastLaneExpectedPagePlan(
      jobs,
      ["partial-translation", "fully-shadowed"],
      helpers,
    );

    expect(
      plan.pagesById
        .get("partial-translation")
        ?.map((page: { locale: string }) => page.locale),
    ).toEqual(["it", "de", "fr"]);
    expect(plan.suppressedById.get("partial-translation")).toEqual([
      { locale: "en", ownerId: "full-build-winner" },
    ]);
    expect(plan.pagesById.get("fully-shadowed")).toEqual([]);
    expect(plan.suppressedById.get("fully-shadowed")).toEqual([
      { locale: "it", ownerId: "full-build-winner" },
      { locale: "en", ownerId: "full-build-winner" },
      { locale: "de", ownerId: "full-build-winner" },
      { locale: "fr", ownerId: "full-build-winner" },
    ]);

    const pathOwners = buildActiveJobPathOwners(
      jobs,
      ACTIVE_JOB_PAGE_LOCALES,
      helpers.resolveJobCanton,
      localizedActiveJobSlug,
    );
    expect(
      canonicalPathsForFastLaneJob(jobs[1], {
        ...helpers,
        pathOwners,
      }),
    ).toEqual([
      "/cerca-lavoro-ticino/partial-role-it/",
      "/de/jobs-im-tessin/partial-role-de/",
      "/fr/trouver-emploi-tessin/partial-role-fr/",
    ]);
    expect(
      canonicalPathsForFastLaneJob(jobs[2], {
        ...helpers,
        pathOwners,
      }),
    ).toEqual([]);

    const renderer = readFileSync(
      new URL("../build-plugins/jobsSeoPagesPlugin.ts", import.meta.url),
      "utf8",
    );
    expect(renderer).toContain("buildActiveJobPathOwners(");
    expect(renderer).toContain("activeJobPathOwnerKey(");
    expect(renderer).toContain("localizedActiveJobSlug");
  });

  it("preserves previous routes admitted by the full-build sitemap", () => {
    const winner = { id: "full-build-winner", slug: "shared-route", canton: "TI" };
    const noindexWinner = {
      id: "active-noindex-winner",
      slug: "noindex-route",
      canton: "TI",
    };
    const partialTranslation = {
      id: "partial-translation",
      slug: "partial-role",
      slugByLocale: {
        it: "partial-role-it",
        en: "shared-route",
        de: "partial-role-de",
        fr: "partial-role-fr",
      },
      canton: "TI",
      needsRetranslation: true,
      sourceLang: "de",
    };
    const previousWinnerPath = buildCanonicalJobDetailPath(
      "en",
      winner,
      "shared-route",
      "TI",
    );
    const previousNoindexPath = buildCanonicalJobDetailPath(
      "de",
      noindexWinner,
      "noindex-route",
      "TI",
    );
    const previousRemovedPath = buildCanonicalJobDetailPath(
      "fr",
      partialTranslation,
      "previous-role-fr",
      "TI",
    );
    const selectedPages = buildFastLaneExpectedPagePlan(
      [winner, noindexWinner, partialTranslation],
      [partialTranslation.id],
      {
        buildCanonicalJobDetailPath,
        resolveJobCanton: resolveFixtureJobCanton,
      },
    ).pagesById.get(partialTranslation.id);
    const currentReceiptLocs = new Set(
      selectedPages.map((page: { path: string }) =>
        `https://frontaliereticino.ch${page.path}`,
      ),
    );
    const fullBuildSitemapLocs = new Set([
      `https://frontaliereticino.ch${previousWinnerPath}`,
    ]);

    const removals = previousJobSitemapEntriesToRemove(
      [previousWinnerPath, previousNoindexPath, previousRemovedPath],
      currentReceiptLocs,
      fullBuildSitemapLocs,
    );

    expect(removals.map(({ route }: { route: string }) => route)).toEqual([
      previousNoindexPath,
      previousRemovedPath,
    ]);
  });

  it("skips old offers on shards at the history cap and fills the page budget", async () => {
    const blocked = Array.from({ length: 30 }, (_, i) => ({
      id: `blocked-${i}`, job: { section: "vallese" },
    }));
    const free = Array.from({ length: 300 }, (_, i) => ({
      id: `free-${i}`, job: { section: "ticino" },
    }));
    const readHistory = vi.fn(async ({ section }: { section: string }) => section === "vallese" ? 50 : 49);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const pagesPerOffer = 4;
      const hubPages = Array.from({ length: 88 }, (_, i) => `hub-${i}`);
      const selected = await selectBatch(
        [...blocked, ...free],
        () => pagesPerOffer,
        () => hubPages,
        {
          cap: 50,
          readHistory: cacheFastShardHistory(readHistory),
          routesForCandidate: ({ job }: (typeof free)[number]) => [job.section],
          scopeForRoute: (section: string) => ({ section, locale: "de" }),
        },
      );
      expect(selected).toEqual(free.slice(0, 178));
      expect(selected.length * pagesPerOffer + hubPages.length).toBe(MAX_FILLED_PAGES_PER_RUN);
      expect(readHistory.mock.calls).toEqual([
        [{ section: "vallese", locale: "de" }],
        [{ section: "ticino", locale: "de" }],
      ]);
      expect(log).toHaveBeenCalledWith(
        "[jobs-fast] skipped-at-selection offers=30 reason=shard-history-cap shards=vallese-de",
      );
    } finally {
      log.mockRestore();
    }
  });

  // Run 51455123942 rendered 47 offers and dropped 37 of them: the full publish
  // was writing Zurich and the national section.
  it("gives the places of offers on shards another writer holds to the next ones", async () => {
    const offer = (section: string) => (_: unknown, i: number) => ({ id: `${section}-${i}`, job: { section } });
    const free = Array.from({ length: 60 }, offer("vallese"));
    const readHistory = vi.fn(async () => 1);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const selected = await selectBatch(
        [...Array.from({ length: 37 }, offer("zurigo")), ...free], () => 4, () => [], {
          cap: 50,
          readHistory,
          heldScopes: new Set(["zurigo:en", "ticino:it"]),
          routesForCandidate: ({ job }: (typeof free)[number]) => [`${job.section}:it`, `${job.section}:en`],
          scopeForRoute: (route: string) => {
            const [section, locale] = route.split(":");
            return { section, locale };
          },
        },
      );
      expect(selected).toEqual(free);
      expect(log).toHaveBeenCalledWith(
        "[jobs-fast] skipped-at-selection offers=37 reason=shard-writer-busy shards=zurigo-en",
      );
    } finally {
      log.mockRestore();
    }
  });

  // Run 51511532144 published 46 offers with 1654 new ones queued. More offers on
  // the same shards need no other lease, push or Pages build.
  it("fills the batch with offers on the shards it already opens, and opens no other", async () => {
    // Newest first: one new Bern offer every two, then one from a different canton.
    const bern = Array.from({ length: 400 }, (_, i) => ({ id: `be-${i}`, job: { section: "berna" }, recentNew: true }));
    const others = Array.from({ length: 400 }, (_, i) => ({
      id: `other-${i}`, job: { section: `shard-${i}` }, recentNew: true,
    }));
    const queue = bern.flatMap((offer, i) => [offer, others[i]]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const selected = await selectBatch(queue, () => 4, () => [], {
        cap: 50,
        readHistory: async () => 1,
        routesForCandidate: ({ job }: (typeof queue)[number]) => ACTIVE_JOB_PAGE_LOCALES.map((locale) => `${job.section}:${locale}`),
        scopeForRoute: (route: string) => {
          const [section, locale] = route.split(":");
          return { section, locale };
        },
      });
      // The first 50 offers are the ones the lane has always taken.
      expect(selected.slice(0, 50)).toEqual(queue.slice(0, 50));
      expect(selected.slice(50)).toEqual(bern.slice(25, 175));
      expect(selected.length * 4).toBe(MAX_FILLED_PAGES_PER_RUN);
      expect(log).toHaveBeenCalledWith(expect.stringContaining(
        "batch-split offers=200 recent_new=200 backlog=0 backlog_share_pct=0 filled_on_open_shards=150 ",
      ));
    } finally {
      log.mockRestore();
    }
  });

  it("stops on a shard only well after the full publish would flatten it", async () => {
    const flattenAt = Number(
      /SHARD_HISTORY_CAP="\$\{SHARD_HISTORY_CAP:-(\d+)\}"/u.exec(
        readFileSync(resolve("scripts/lib/push-section-shard.sh"), "utf8"),
      )?.[1],
    );
    expect(flattenAt).toBeGreaterThan(0);
    // The lane adds about 10 commits a day to a busy shard, the full publish 5.
    expect(FAST_LANE_HISTORY_CAP).toBeGreaterThanOrEqual(flattenAt + 30);
    const receipt = { pages: [{ id: "gr", path: "/fr/grigioni/offer/" }], sitemapEntries: [], hubUpdates: [] };
    const plan = await deferFastShardHistoryCap(receipt, () => ({ section: "grigioni", locale: "fr" }), {
      readHistory: async () => flattenAt,
    });
    expect([...plan.deferredIds]).toEqual([]);
  });

  it("keeps publishing when only the national hub shard is at the history cap", async () => {
    const offers = [
      { id: "sg", job: { canton: "SG" }, path: "/fr/sangallo/offer/" },
      { id: "ti", job: { canton: "TI" }, path: "/fr/ticino/offer/" },
      { id: "national", job: { canton: "" }, path: "/fr/svizzera/offer/" },
    ];
    const pagesById = new Map(offers.map(({ id, path }) => [id, [{ id, path }]]));
    const hubs = ["/fr/svizzera/", "/svizzera/", "/fr/sangallo/", "/fr/ticino/"];
    const scopeForRoute = (route: string) => {
      const [, first, second] = route.split("/");
      return first === "fr" ? { section: second, locale: "fr" } : { section: first, locale: "it" };
    };
    const readHistory = async ({ section, locale }: { section: string; locale: string }) =>
      section === "svizzera" && locale === "fr" ? 50 : 10;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const selected = await selectBatch(offers, () => 1, () => hubs, {
        cap: 50,
        readHistory,
        scopeForRoute,
        routesForCandidate: fastLaneOfferRoutes({ pagesById }),
      });
      // Only the offer whose own detail page lives on the full shard waits.
      expect(selected.map(({ id }) => id)).toEqual(["sg", "ti"]);

      const batch = await deferFastShardHistoryCap({
        pages: selected.map(({ id, path }) => ({ id, path })),
        sitemapEntries: selected.map(({ id }) => ({ id })),
        hubUpdates: hubs.map((path) => ({ path, grid: "" })),
      }, scopeForRoute, { cap: 50, readHistory });
      expect([...batch.deferredIds]).toEqual([]);
      expect(batch.receipt.pages.map(({ id }) => id)).toEqual(["sg", "ti"]);
      expect(batch.receipt.hubUpdates.map(({ path }) => path)).toEqual([
        "/svizzera/", "/fr/sangallo/", "/fr/ticino/",
      ]);
    } finally {
      log.mockRestore();
    }
  });

  describe("backlog reserve", () => {
    // Queue order as discoverFastPublishJobs returns it: recent first, then the rest.
    const queue = (recent: number, backlog: number) => [
      ...Array.from({ length: recent }, (_, i) => ({ id: `new-${i}`, job: {}, recentNew: true })),
      ...Array.from({ length: backlog }, (_, i) => ({ id: `old-${i}`, job: {}, recentNew: false })),
    ];
    const select = async (candidates: ReturnType<typeof queue>, history: unknown = null) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const selected = await selectBatch(candidates, () => 4, () => [], history);
        const ids: string[] = selected.map(({ id }: { id: string }) => id);
        return {
          ids,
          recent: ids.filter((id) => id.startsWith("new-")),
          backlog: ids.filter((id) => id.startsWith("old-")),
          logs: log.mock.calls.map(([line]) => String(line)),
        };
      } finally {
        log.mockRestore();
      }
    };

    it("gives at least 20% of a full batch, and of every prefix, to the oldest offers", async () => {
      const { ids, recent, backlog, logs } = await select(queue(500, 500));
      expect(recent).toEqual(Array.from({ length: 40 }, (_, i) => `new-${i}`));
      expect(backlog).toEqual(Array.from({ length: 10 }, (_, i) => `old-${i}`));
      // renderFastBatchWithinCap publishes a prefix when the pages overflow.
      for (let size = 1; size <= ids.length; size++) {
        const old = ids.slice(0, size).filter((id) => id.startsWith("old-")).length;
        expect(old / size).toBeGreaterThanOrEqual(0.2);
      }
      expect(logs).toContain(
        "[jobs-fast] batch-split offers=50 recent_new=40 backlog=10 backlog_share_pct=20 filled_on_open_shards=0 queued_recent_new=500 queued_backlog=500",
      );
    });

    it("hands the share one group cannot use to the other", async () => {
      const fewOld = await select(queue(500, 3));
      expect([fewOld.recent.length, fewOld.backlog.length]).toEqual([47, 3]);
      const fewNew = await select(queue(5, 500));
      expect([fewNew.recent.length, fewNew.backlog.length]).toEqual([5, 45]);
    });

    it("does not charge the reserve for old offers skipped on a full shard", async () => {
      const { recent, backlog } = await select(queue(500, 500), {
        cap: 50,
        readHistory: async ({ section }: { section: string }) => (section === "full" ? 50 : 1),
        routesForCandidate: ({ id }: { id: string }) =>
          [/^old-1?\d$/u.test(id) ? "full" : "free"],
        scopeForRoute: (section: string) => ({ section, locale: "it" }),
      });
      // The offers that fill the batch keep the same share.
      expect(recent).toHaveLength(160);
      expect(backlog).toEqual(Array.from({ length: 40 }, (_, i) => `old-${i + 20}`));
    });
  });

  it("schedules zero-page ownership losses for their hubs only", async () => {
    const stalePath = "/cerca-lavoro-ticino/previous-owner/";
    const selected = await selectBatch(
      [
        {
          id: "owner-loss",
          job: { canton: "TI" },
          ownershipChangePending: true,
          previousPaths: [stalePath],
        },
        {
          id: "no-prior-route",
          job: { canton: "TI" },
          ownershipChangePending: true,
          previousPaths: [],
        },
      ],
      () => 0,
      () => [],
    );

    expect(selected.map((candidate: { id: string }) => candidate.id)).toEqual([
      "owner-loss",
    ]);
    expect(
      previousJobSitemapEntriesToRemove([stalePath], new Set(), new Set()).map(
        ({ route }: { route: string }) => route,
      ),
    ).toEqual([stalePath]);
  });

  it("admits pending hub retries inside the same 200-page budget as active jobs", async () => {
    const retryCantons = ALL_CANTON_CODES.filter((canton) => canton !== "TI").slice(0, 12);
    const retryHubs = retryCantons
      .flatMap((canton) =>
        planFastLaneHubUpdates([{ canton }]).filter((hub) => hub.canton === canton),
      )
      .slice(0, 47);
    const candidates = Array.from({ length: 50 }, (_, index) => ({
      id: `job-${index}`,
      job: { canton: "TI" },
      previousPaths: [],
    }));

    const selected = await selectBatch(
      candidates,
      () => 4,
      (jobs) => planFastLaneHubUpdates(jobs, retryHubs),
    );

    expect(selected).toHaveLength(36);
    expect(selected.length * 4 + 8 + retryHubs.length).toBe(199);
  });

  it("drains a pending-hub backlog in bounded runs without dropping queued routes", () => {
    const pending = Array.from({ length: 205 }, (_, index) => ({
      path: `/retry-${index}/`,
      canton: "ZH",
      locale: "it",
    }));

    const batch = selectFastLaneRetryHubs(pending);

    expect(batch).toHaveLength(200);
    expect(pending).toHaveLength(205);
    expect(batch[0]).toBe(pending[0]);
    expect(batch.at(-1)).toBe(pending[199]);
  });

  it("does not charge retry paths twice when their canton is already in the batch", async () => {
    const sameCantonRetries = planFastLaneHubUpdates([{ canton: "TI" }])
      .filter((hub) => hub.canton === "TI");
    const selected = await selectBatch(
      Array.from({ length: 50 }, (_, index) => ({
        id: `job-${index}`,
        job: { canton: "TI" },
        previousPaths: [],
      })),
      () => 4,
      (jobs) => planFastLaneHubUpdates(jobs, sameCantonRetries),
    );

    expect(selected).toHaveLength(48);
  });

  it("does not admit the first active job when fixed hub retries exceed the page cap", async () => {
    const selected = await selectBatch(
      [{ id: "active", job: { canton: "TI" }, previousPaths: [] }],
      () => 4,
      () => Array.from({ length: 197 }, (_, index) => ({ path: `/retry-${index}/` })),
    );

    expect(selected).toEqual([]);
  });

  it("identifies public requests so Cloudflare accepts the Node publisher", () => {
    expect(buildFastLaneRequestHeaders("text/plain")).toEqual({
      accept: "text/plain",
      "user-agent":
        "FrontaliereJobsFastPublisher/1.0 (+https://frontaliereticino.ch)",
    });
  });

  it("checks fetchable first-party resources without probing canonical or hreflang page URLs", () => {
    const html = `
      <div data-template='<meta property="og:image" content="https://frontaliereticino.ch/fake.jpg">'></div>
      <script>const fake = '<meta property="og:image" content="https://frontaliereticino.ch/fake-script.jpg">';</script>
      <meta property="og:image" content="https://cdn.frontaliereticino.ch/jobs/offer.jpg">
      <script src="/assets/site.js"></script>
      <img src="/images/employer.svg">
      <link rel="stylesheet" href="/assets/site.css">
      <link rel="modulepreload" href="/assets/chunk.js">
      <link rel="canonical" href="https://frontaliereticino.ch/cerca-lavoro-ticino/new-offer/">
      <link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/jobs-in-tessin/new-offer/">
      <link rel="stylesheet" href="https://fonts.example.test/font.css">
    `;
    const assets = extractFirstPartyAssetUrls(html);
    expect(assets).toEqual([
      "/assets/chunk.js",
      "/assets/site.css",
      "/assets/site.js",
      "/images/employer.svg",
      "https://cdn.frontaliereticino.ch/jobs/offer.jpg",
    ]);
    expect(assets).not.toContain(
      "https://frontaliereticino.ch/cerca-lavoro-ticino/new-offer/",
    );
    expect(assets).not.toContain(
      "https://frontaliereticino.ch/en/jobs-in-tessin/new-offer/",
    );
  });

  it("recognizes analytics from either the static gtag loader or the SPA entry", () => {
    expect(
      hasGoogleAnalyticsRuntime(
        '<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>',
      ),
    ).toBe(true);
    expect(
      hasGoogleAnalyticsRuntime(
        '<script data-src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>',
      ),
    ).toBe(false);
    expect(
      hasGoogleAnalyticsRuntime(
        '<script type="module" src="/assets/index-entry.js"></script>',
      ),
    ).toBe(true);
    expect(
      hasGoogleAnalyticsRuntime(
        '<script type="module" src="https://cdn.frontaliereticino.ch/assets/index-entry.js"></script>',
      ),
    ).toBe(true);
    expect(
      hasGoogleAnalyticsRuntime('<script src="/assets/unrelated.js"></script>'),
    ).toBe(false);
    expect(
      hasGoogleAnalyticsRuntime(
        '<script src="https://cdn.example.test/assets/index-entry.js"></script>',
      ),
    ).toBe(false);
    expect(
      hasGoogleAnalyticsRuntime(
        '<script src="https://analytics.example.test/?next=googletagmanager.com/gtag/js"></script>',
      ),
    ).toBe(false);
  });

  it("keeps fast-lane hub cards to selected jobs and locale URLs in the live sitemap", () => {
    const jobs = [
      { id: "A", slug: "alpha", canton: "TI" },
      { id: "B", slug: "beta", canton: "TI" },
    ];
    const sitemap = `
      <urlset>
        <url>
          <loc>https://frontaliereticino.ch/cerca-lavoro-ticino/beta/</loc>
          <xhtml:link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/find-jobs-ticino/beta/" />
        </url>
      </urlset>
    `;
    const visible = buildFastLaneHubVisibleJobIdsByLocale(
      jobs,
      ["A"],
      sitemap,
      {
        buildCanonicalJobDetailPath,
        resolveJobCanton: resolveFixtureJobCanton,
      },
    );

    expect(visible.it).toEqual(["A", "B"]);
    expect(visible.en).toEqual(["A", "B"]);
    expect(visible.de).toEqual(["A"]);
    expect(visible.fr).toEqual(["A"]);
    expect(
      filterFastLaneHubInventory(jobs, new Set(visible.de)).map(
        (job) => job.id,
      ),
    ).toEqual(["A"]);

    const renderer = readFileSync(
      new URL("../build-plugins/jobsSeoPagesPlugin.ts", import.meta.url),
      "utf8",
    );
    expect(renderer).toContain(
      "filterFastLaneHubInventory(tiRecent, visibleIds)",
    );
    expect(renderer).toContain(
      "filterFastLaneHubInventory(cantonInventory, visibleIds)",
    );
  });

  it("renders into the fast publisher's isolated staging directory", () => {
    const renderer = readFileSync(
      new URL("../build-plugins/jobsSeoPagesPlugin.ts", import.meta.url),
      "utf8",
    );
    const fastPublisher = readFileSync(
      new URL("../scripts/publish-jobs-fast.mjs", import.meta.url),
      "utf8",
    );

    expect(renderer).toContain("fastLaneDistDir?: string;");
    expect(renderer).toContain("!options.fastLaneDistDir");
    expect(renderer).toContain("np.resolve(rootDir, options.fastLaneDistDir)");
    expect(renderer).toContain("const bundleDistDir = options.fastLane");
    expect(renderer).toContain("? np.resolve(rootDir, 'dist')");
    expect(renderer).toContain("const spaBundle = resolveSpaBundle(bundleDistDir);");
    expect(renderer).toContain("asyncCssHeadBlock(hasSpaBundle ? entryCss : undefined)");
    expect(renderer).toContain('src="/assets/${entryJs}"');
    expect(fastPublisher).toContain("fastLaneDistDir: distDir,");
    expect(renderer).toContain("fastLaneSitemapOnly?: boolean;");
    expect(renderer).toContain("setJobSitemapAllowlist(new Set(jobSitemapLocOwner.keys()));");
    expect(fastPublisher).toContain("const sitemapOnly = candidates.length === 0;");
    expect(fastPublisher).toContain("fastLaneSitemapOnly: sitemapOnly && retryHubs.length === 0,");
  });

  it('matches the full build active path and exits before full-build-only bridge work', () => {
    const job = { id: 'active-zurich-fast-parity', slug: 'active-zurich-fast-parity', canton: 'ZH' };
    const pathOwners = buildActiveJobPathOwners(
      [job],
      ACTIVE_JOB_PAGE_LOCALES,
      resolveFixtureJobCanton,
      localizedActiveJobSlug,
    );
    const fastPaths = canonicalPathsForFastLaneJob(job, {
      buildCanonicalJobDetailPath,
      resolveJobCanton: resolveFixtureJobCanton,
      pathOwners,
    });
    const fullBuildDePath = buildCanonicalJobDetailPath('de', job, job.slug, 'ZH');
    expect(fullBuildDePath).toBe('/de/jobs-in-zurich/active-zurich-fast-parity/');
    expect(fastPaths).toContain(fullBuildDePath);

    const renderer = readFileSync(
      new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url),
      'utf8',
    );
    const fastLaneExit = renderer.indexOf('if (options.fastLane) {');
    const expiredPhase = renderer.indexOf('/* ── Expired-job soft-landing pages');
    const workerSlugMapGate = renderer.indexOf(
      "const workerSlugMapPath = np.resolve(distDir, 'data', 'jobs-slug-map.json');",
      fastLaneExit,
    );
    const fastReceiptWrite = renderer.indexOf(
      'fs.writeFileSync(options.fastLaneResultFile, JSON.stringify({',
    );
    expect(fastLaneExit).toBeGreaterThanOrEqual(0);
    expect(fastReceiptWrite).toBeGreaterThanOrEqual(0);
    expect(fastLaneExit).toBeGreaterThan(fastReceiptWrite);
    expect(workerSlugMapGate).toBeGreaterThan(fastLaneExit);
    expect(expiredPhase).toBeGreaterThan(fastLaneExit);
    expect(renderer.slice(fastLaneExit, expiredPhase)).toMatch(/resolveJobsSeoPagesFlushed\(\);\s*return;/);
    expect(renderer).toContain('activeJobEmittedRouteSlugsForLocale(job, locale)');
    expect(renderer).toContain('if (!options.fastLane && legacySlugBridge)');
    expect(renderer).toContain(
      "if (!options.fastLane && jobCanton !== 'TI' && !isCompanyHubNamespaceSlug(job.slug, locale))",
    );
  });
});

describe("fast publisher output cap", () => {
  it("passes only the oldest fitting render to publication", async () => {
    const candidates = ["oldest", "middle", "newest"].map((id) => ({ id }));
    const render = vi.fn(async (batch: typeof candidates) => ({
      pages: batch.flatMap(({ id }) => Array.from({ length: 300 }, () => ({ id }))),
      hubUpdates: [{}],
    }));
    const publish = vi.fn();
    const { batch, receipt, pageCount } = await renderFastBatchWithinCap(candidates, render);
    await publish(receipt, batch);

    expect(render.mock.calls.map(([attempt]) => attempt.map(({ id }) => id))).toEqual([
      ["oldest", "middle", "newest"], ["oldest"],
    ]);
    expect(pageCount).toBe(301);
    expect(publish).toHaveBeenCalledExactlyOnceWith(receipt, [candidates[0]]);
    expect(candidates.map(({ id }) => id)).toEqual(["oldest", "middle", "newest"]);
  });

  it("fails when the actual singleton still exceeds the cap", async () => {
    const render = vi.fn(async () => ({ pages: Array(MAX_FILLED_PAGES_PER_RUN), hubUpdates: [{}] }));
    await expect(renderFastBatchWithinCap([{ id: "oldest" }], render))
      .rejects.toThrow("output page cap exceeded (801 > 800)");
    expect(render).toHaveBeenCalledOnce();
  });
});

describe("shard pushes of one batch", () => {
  // One at a time they took 22-27 minutes of a 34-39 minute publish (2026-12-23).
  it("keeps several pushes in flight, never more than the slots, and returns them in input order", async () => {
    const shards = Array.from({ length: 11 }, (_, index) => `shard-${index}`);
    let running = 0;
    let peak = 0;
    const results = await runShardPushes(shards, async (shard: string) => {
      running += 1;
      peak = Math.max(peak, running);
      // Later shards finish first.
      await new Promise((resolve) => setTimeout(resolve, 24 - 2 * Number(shard.slice(6))));
      running -= 1;
      return `pushed ${shard}`;
    });
    expect(SHARD_PUSH_CONCURRENCY).toBeGreaterThan(1);
    expect(peak).toBe(SHARD_PUSH_CONCURRENCY);
    expect(results).toEqual(shards.map((shard) => `pushed ${shard}`));
  });

  it("starts nothing after a failure, but waits for the pushes still running before it throws", async () => {
    const started: number[] = [];
    const settled: number[] = [];
    await expect(runShardPushes([0, 1, 2, 3, 4, 5], async (shard: number) => {
      started.push(shard);
      if (shard === 1) throw new Error("push rejected");
      await new Promise((resolve) => setTimeout(resolve, 20));
      settled.push(shard);
      return shard;
    }, 3)).rejects.toThrow("push rejected");
    expect(started).toEqual([0, 1, 2]);
    // The writer leases are released right after: no push may outlive them.
    expect(settled).toEqual([0, 2]);
  });

  it("stops every running push when the writer lease is lost", async () => {
    const child = () => Object.assign(new EventEmitter(), { exitCode: null as number | null, kill: vi.fn() });
    const [first, second, finished, late] = [child(), child(), child(), child()];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const heartbeat = startLeaseHeartbeat({}, {
      intervalMs: 5,
      renew: async () => { throw new Error("lease lost"); },
    });
    try {
      for (const push of [first, second, finished]) heartbeat.addShardPush(push);
      finished.exitCode = 0;
      finished.emit("exit", 0);
      await vi.waitFor(() => expect(first.kill).toHaveBeenCalledWith("SIGTERM"));
      expect(second.kill).toHaveBeenCalledWith("SIGTERM");
      expect(finished.kill).not.toHaveBeenCalled();
      heartbeat.addShardPush(late);
      expect(late.kill).toHaveBeenCalledWith("SIGTERM");
      expect(() => heartbeat.assertHealthy()).toThrow("lease lost");
    } finally {
      await heartbeat.close().catch(() => {});
      log.mockRestore();
    }
  });
});


it("leaves only the hub with an exact held card pending without blocking an unrelated offer", async () => {
  const protectedPath = "/en/find-jobs-basel/medimeo-held/";
  const protectedHub = { path: "/en/find-jobs-basel/", kind: "canton-list" };
  const unrelatedHub = { path: "/en/find-jobs-berne/", kind: "canton-list" };
  const updates = [protectedHub, unrelatedHub];
  const readHub = vi.fn(async (route: string) => route === protectedHub.path
    ? `<a class="jc-link" href="${protectedPath}?ref=feed">Held</a>`
    : `<a class="jc-link" href="https://other.example${protectedPath}">Unrelated URL</a>`);
  const write = vi.fn();
  const { written, deferred } = await prepareFastLaneHubUpdates(updates, {
    workplaceHeldPaths: new Set([protectedPath]),
    readHub,
    write,
  });
  expect(written).toEqual([unrelatedHub]);
  expect(deferred).toEqual([protectedHub]);
  expect(write).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledWith(unrelatedHub, expect.any(String));

  const queueHubs = vi.fn();
  const saveJobs = vi.fn();
  const acknowledgeHubs = vi.fn();
  await publishPreparedFastBatch({
    assertWriterHealthy: vi.fn(),
    queueHubs: () => queueHubs(updates),
    writeShards: vi.fn(),
    purgeShards: vi.fn(),
    verifyDetails: async () => ({ hubUpdates: written }),
    writeSitemaps: vi.fn(),
    saveJobs: () => saveJobs(["unrelated-offer"]),
    verifyHub: async () => true,
    acknowledgeHubs,
  });
  expect(queueHubs).toHaveBeenCalledWith(updates);
  expect(saveJobs).toHaveBeenCalledWith(["unrelated-offer"]);
  expect(acknowledgeHubs).toHaveBeenCalledWith([unrelatedHub.path]);
});

describe("the hub a fast batch rewrites", () => {
  const grid = (job: string) =>
    `${CANTON_LISTING_GRID_START}<a class="jc-link" href="/en/find-jobs-switzerland/${job}/">${job}</a>${CANTON_LISTING_GRID_END}`;
  const hub = (offers: string, body: string) => `<html><body><h1>${offers} open vacancies</h1>${grid("cook")}${body}</body></html>`;
  const scope = { section: "svizzera", locale: "en" };
  const route = "/en/find-jobs-switzerland/";

  it("comes from the head of its shard, so a full publish the edge has not picked up yet survives", async () => {
    const pushed = hub("36,987", "<details>Explore cantons in detail</details>");
    const served = hub("35,581", "");
    const request = vi.fn(async (url: string) => new Response(url.startsWith("https://api.github.com/") ? pushed : served));
    const written: string[] = [];
    await prepareFastLaneHubUpdates([{ path: route, kind: "canton-list", grid: grid("welder") }], {
      workplaceHeldPaths: new Set(),
      readHub: (path: string) => readShardHubPage(path, scope, request),
      write: async (update: { path: string; kind: string; grid: string }, page: string) => { written.push(await patchLiveHubPage(update, page)); },
    });
    expect(written).toEqual([pushed.replace(grid("cook"), grid("welder"))]);
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      "https://api.github.com/repos/valerielinc-ops/frontaliere-svizzera-en/contents/en/find-jobs-switzerland/index.html?ref=main",
      expect.objectContaining({ headers: expect.objectContaining({ Accept: "application/vnd.github.raw+json" }) }),
    );
  });

  it("stops the batch before any write when the shard cannot be read", async () => {
    const write = vi.fn();
    await expect(prepareFastLaneHubUpdates([{ path: route, kind: "canton-list", grid: grid("welder") }], {
      workplaceHeldPaths: new Set(),
      readHub: (path: string) => readShardHubPage(path, scope, async () => new Response("", { status: 502 })),
      write,
    })).rejects.toThrow(`hub ${route} unavailable for svizzera-en: HTTP 502`);
    expect(write).not.toHaveBeenCalled();
  });

  it("is never read from the public site by the production run", () => {
    const source = readFileSync("scripts/publish-jobs-fast.mjs", "utf8");
    const wiring = source.slice(source.indexOf("const prepareHubUpdates = async"), source.indexOf("const stampScopePages = "));
    expect(wiring).toContain("readShardHubPage(route, scopeForRoute(route))");
    expect(wiring).not.toContain("fetchLiveText");
  });
});

describe("fast sitemap readback", () => {
  const base = "https://frontaliereticino.ch";
  const root = "/sitemap-jobs.xml";
  const current = `${base}/board/current/`;
  const removed = `${base}/board/removed/`;
  const xml = (...locs: string[]) => `<urlset>${locs.map((loc) => `<url><loc>${loc}</loc></url>`).join("")}</urlset>`;
  const payload = {
    updates: new Map([[root, xml(current)]]),
    removalsByPath: new Map([[root, new Set([removed])]]),
  };
  const options = (attempts = 3) => ({
    wait: vi.fn(async () => {}), attempts, log: { log: vi.fn(), warn: vi.fn() },
    assertWriterHealthy: vi.fn(),
  });

  it("retries a successful HTTP response with stale membership for the same file", async () => {
    const read = vi.fn().mockResolvedValueOnce(xml(removed)).mockResolvedValueOnce(xml(current));
    const policy = options();
    await verifyPublishedSitemaps(payload, read, policy);
    expect(read.mock.calls).toEqual([[`${base}${root}`], [`${base}${root}`]]);
    expect(policy.wait).toHaveBeenCalledOnce();
    expect(policy.log.warn).toHaveBeenCalledWith(expect.stringContaining('"missing":1'));
    expect(policy.log.warn).toHaveBeenCalledWith(expect.stringContaining('"retained":1'));
    expect(policy.log.log).toHaveBeenCalledWith(expect.stringMatching(/"payloadDigest":"[0-9a-f]{64}","servedDigest":"[0-9a-f]{64}"/u));
    expect(policy.assertWriterHealthy).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["missing published location", xml()],
    ["still serves attempted removal", xml(current, removed)],
  ])("never acknowledges offers or hubs when readback %s", async (_, served) => {
    const read = vi.fn().mockResolvedValue(served);
    const policy = options();
    const saveJobs = vi.fn();
    const acknowledgeHubs = vi.fn();
    const verifyHub = vi.fn();
    await expect(publishPreparedFastBatch({
      queueHubs: vi.fn(),
      writeShards: vi.fn(),
      purgeShards: vi.fn(),
      verifyDetails: async () => ({ hubUpdates: [{ path: "/board/" }] }),
      writeSitemaps: () => verifyPublishedSitemaps(payload, read, policy),
      assertWriterHealthy: policy.assertWriterHealthy,
      saveJobs, verifyHub, acknowledgeHubs,
    })).rejects.toThrow(/live sitemap \/sitemap-jobs\.xml readback failed.*"attempt":3/u);
    expect(read).toHaveBeenCalledTimes(3);
    expect(policy.wait).toHaveBeenCalledTimes(2);
    expect(saveJobs).not.toHaveBeenCalled();
    expect(verifyHub).not.toHaveBeenCalled();
    expect(acknowledgeHubs).not.toHaveBeenCalled();
  });

  it("does not accept a non-sitemap response for an expected empty sitemap", async () => {
    const read = vi.fn().mockResolvedValue("<html>Maintenance</html>");
    await expect(verifyPublishedSitemaps({
      updates: new Map([[root, xml()]]), removalsByPath: new Map(),
    }, read, options(1))).rejects.toThrow("incomplete sitemap response");
  });

  it("rejects malformed XML even when every location appears in the response", async () => {
    const read = vi.fn().mockResolvedValue(`<urlset><url><loc>${current}</loc></urlset>`);
    await expect(verifyPublishedSitemaps(payload, read, options(1)))
      .rejects.toThrow(/"missing":0.*incomplete sitemap response/u);
    expect(read).toHaveBeenCalledOnce();
  });

  it("notifies only verified new-job locations after the Worker prunes a just-expired entry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const uploadedAt = Date.now();
      const blocks = [
        renderNewJobsSitemapEntry({ loc: current, lastmod: new Date(uploadedAt - 60_000).toISOString() }),
        renderNewJobsSitemapEntry({ loc: removed, lastmod: new Date(uploadedAt - NEW_JOBS_WINDOW_MS + 1000).toISOString() }),
      ];
      const uploaded = renderNewJobsSitemap(blocks);
      const read = vi.fn(async () => {
        vi.setSystemTime(uploadedAt + 2_000);
        return pruneNewJobsSitemapForServing(uploaded);
      });
      const policy = options();
      const { verifiedNewJobLocs } = await verifyPublishedSitemaps({
        updates: new Map([[NEW_JOBS_SITEMAP_PATH, uploaded]]), removalsByPath: new Map(),
      }, read, policy);
      expect(read).toHaveBeenCalledOnce();
      expect(policy.log.log).toHaveBeenCalledWith(expect.stringContaining('"payloadLocs":2,"expectedLocs":1,"servedLocs":1'));
      const announced = newlyListedJobUrls(blocks, xml(), verifiedNewJobLocs);
      expect(announced).toEqual([current]);
    } finally {
      vi.useRealTimers();
    }
  });
});
