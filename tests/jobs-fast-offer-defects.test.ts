import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOfferDefects,
  MAX_DEFECT_RENDERS,
  MAX_DEFECTIVE_EMPLOYERS_PER_RUN,
  MAX_OFFER_ATTEMPTS,
  nextOfferHold,
  splitHeldOffers,
} from "../scripts/lib/jobs-fast-offer-defects.mjs";
import {
  filterAssetDeferredOffers,
  findUnpublishedRouteChanges,
  prepareFastJobAssets,
  renderFastBatchWithinCap,
  selectFastLaneWritableBatch,
} from "../scripts/publish-jobs-fast.mjs";

const HOUR = 3_600_000;
const offers = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `offer-number-${i}` }));

describe("jobs fast lane: one defective offer does not stop the batch", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("defers only the offers whose brand logo is a 404", async () => {
    const root = mkdtempSync(join(tmpdir(), "jobs-fast-logo-"));
    const receipt = {
      pages: [
        { id: "no-logo", path: "/offerta/" },
        { id: "healthy", path: "/altra-offerta/" },
      ],
      sitemapEntries: [{ id: "no-logo" }, { id: "healthy" }],
      hubUpdates: [],
    };
    try {
      symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
      const dist = join(root, "dist");
      for (const { id, path } of receipt.pages) {
        const file = join(dist, path, "index.html");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `<html><head></head><body><img src="/images/brands/${id}.jpg"></body></html>`);
      }
      const fetchAsset = async (url: URL) =>
        new Response(null, { status: url.pathname === "/images/brands/no-logo.jpg" ? 404 : 200 });
      const { deferredIds, deferredReasons } = await prepareFastJobAssets(root, receipt, [], dist, join(root, "scratch"), true, fetchAsset);
      expect([...deferredIds]).toEqual(["no-logo"]);
      expect(deferredReasons.get("no-logo")).toMatch(/\/images\/brands\/no-logo\.jpg HTTP 404$/u);
      expect(filterAssetDeferredOffers(receipt, deferredIds).pages).toEqual([receipt.pages[1]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("defers only the offers whose new route the full deploy has not published", async () => {
    const receipt = {
      pages: [
        { id: "moved-missing", path: "/ticino/moved-missing/" },
        { id: "moved-stale", path: "/ticino/moved-stale/" },
        { id: "moved-live", path: "/ticino/moved-live/" },
        { id: "unmoved", path: "/ticino/unmoved/" },
      ],
      sitemapEntries: [],
      hubUpdates: [
        { path: "/ticino/", grid: '<a href="/ticino/unmoved/">ok</a>' },
        { path: "/zurigo/", grid: '<a href="/ticino/moved-missing/">moved</a>' },
      ],
    };
    const candidates = receipt.pages.map(({ id, path }) => ({
      id, previousPaths: [id === "unmoved" ? path : `/zurigo/${id}/`],
    }));
    const live: Record<string, string> = {
      "/ticino/moved-stale/": "old page",
      "/ticino/moved-live/": "page /ticino/moved-live/",
    };
    const fetchLive = vi.fn(async (url: string) => live[new URL(url).pathname] ?? null);
    const moved = await findUnpublishedRouteChanges(receipt, candidates, {
      fetchLive, readRendered: (route: string) => `page ${route}`,
    });
    expect([...moved]).toEqual([
      ["moved-missing", "canonical route changed and full deploy has not published /ticino/moved-missing/"],
      ["moved-stale", "canonical route changed and full deploy has not published /ticino/moved-stale/"],
    ]);
    expect(fetchLive).not.toHaveBeenCalledWith(expect.stringContaining("/unmoved/"));
    const rest = selectFastLaneWritableBatch(receipt, new Set(), () => ({ section: "ticino", locale: "it" }), moved.keys());
    expect(rest.receipt.pages.map(({ id }) => id)).toEqual(["moved-live", "unmoved"]);
    expect(rest.receipt.hubUpdates).toEqual([receipt.hubUpdates[0]]);
  });

  it("stops on a live site error that is not a missing page", async () => {
    await expect(findUnpublishedRouteChanges(
      { pages: [{ id: "moved", path: "/ticino/moved/" }] },
      [{ id: "moved", previousPaths: ["/zurigo/moved/"] }],
      { fetchLive: async () => { throw new Error("HTTP 503"); }, readRendered: () => "" },
    )).rejects.toThrow("HTTP 503");
  });

  describe("render", () => {
    const renderFailingOn = (bad: string[], error: (id: string) => Error) =>
      vi.fn(async (batch: { id: string }[]) => {
        const culprit = batch.find(({ id }) => bad.includes(id));
        if (culprit) throw error(culprit.id);
        return { pages: batch.map(({ id }) => ({ id })), hubUpdates: [] };
      });
    const ids = (batch: { id: string }[]) => batch.map(({ id }) => id);

    it.each([
      ["the page contract", (id: string) => Object.assign(new Error("JobPosting is missing"), { offerId: id })],
      ["its route", (id: string) => new Error(`body drift: https://frontaliereticino.ch/ticino/${id}/`)],
    ])("drops the offer named by %s with one more render", async (_, error) => {
      const render = renderFailingOn(["offer-number-7"], error);
      const onDefect = vi.fn();
      const { batch } = await renderFastBatchWithinCap(offers(40), render, undefined, {
        routesForId: (id: string) => [`/ticino/${id}/`], onDefect,
      });
      expect(ids(batch)).toEqual(ids(offers(40)).filter((id) => id !== "offer-number-7"));
      expect(render).toHaveBeenCalledTimes(2);
      expect([...onDefect.mock.calls[0][0].keys()]).toEqual(["offer-number-7"]);
    });

    it.each([0, 23, 49])("finds an unnamed culprit at position %i of a full batch", async (at) => {
      const render = renderFailingOn([`offer-number-${at}`], () => new Error("cannot read properties of undefined"));
      const { batch } = await renderFastBatchWithinCap(offers(50), render);
      expect(ids(batch)).toEqual(ids(offers(50)).filter((id) => id !== `offer-number-${at}`));
      expect(render.mock.calls.length).toBeLessThanOrEqual(1 + MAX_DEFECT_RENDERS);
    });

    it("rethrows a failure that is not about one offer", async () => {
      const always = vi.fn(async () => { throw new Error("template is broken"); });
      await expect(renderFastBatchWithinCap(offers(50), always)).rejects.toThrow("template is broken");
      expect(always.mock.calls.length).toBeLessThanOrEqual(1 + MAX_DEFECT_RENDERS);

      const closed = vi.fn(async () => {
        throw Object.assign(new Error("sitemap allowlist mismatch /ticino/offer-number-1/"), { failClosed: true });
      });
      await expect(renderFastBatchWithinCap(offers(50), closed)).rejects.toThrow("sitemap allowlist");
      expect(closed).toHaveBeenCalledOnce();
    });
  });

  it("stops the run, saving nothing, only above the declared number of employers", async () => {
    const save = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id.split(":")[0], save });
    // One logo can be missing on every offer of the same employer.
    defects.defer(new Map(Array.from({ length: 24 }, (_, i) => [`acme:${i}`, "logo 404"])), "asset-unavailable");
    for (let i = 2; i <= MAX_DEFECTIVE_EMPLOYERS_PER_RUN; i++)
      defects.defer(new Map([[`employer-${i}:1`, "logo 404"]]), "asset-unavailable");
    expect(() => defects.defer(new Map([["one-more:1", "moved"]]), "route-not-published", { code: "x" }))
      .toThrow(`systemic failure: ${24 + MAX_DEFECTIVE_EMPLOYERS_PER_RUN} defective offers from ${MAX_DEFECTIVE_EMPLOYERS_PER_RUN + 1} employers`);
    expect(save).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      "[jobs-fast] deferred defective offer id=one-more:1 reason=route-not-published detail=moved",
    );
  });

  it("saves each deferral once, with its reason", async () => {
    const save = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id, save });
    defects.defer(new Map([["a", "logo 404"]]), "asset-unavailable");
    await defects.flush();
    defects.defer(new Map([["a", "moved"]]), "route-not-published");
    await defects.flush();
    expect(save.mock.calls).toEqual([[[{ id: "a", reason: "asset-unavailable: logo 404" }]]]);
  });

  it("backs off, stops after the last attempt and retries at once when the content changes", () => {
    const offer = { id: "a", hash: "h1", reason: "logo 404" };
    let now = 0;
    let hold: ReturnType<typeof nextOfferHold> | undefined;
    const delays: (number | null)[] = [];
    for (let i = 0; i < MAX_OFFER_ATTEMPTS; i++) {
      hold = nextOfferHold(hold, offer, now);
      delays.push(hold.nextAttemptAtMs === null ? null : (hold.nextAttemptAtMs - now) / HOUR);
      const state = splitHeldOffers([offer], [hold], now);
      expect(state.ready).toEqual([]);
      if (hold.nextAttemptAtMs === null) {
        expect(state.exhausted).toEqual([hold]);
        expect(splitHeldOffers([offer], [hold], now + 1000 * HOUR).ready).toEqual([]);
      } else {
        now = hold.nextAttemptAtMs;
        expect(splitHeldOffers([offer], [hold], now).ready).toEqual([offer]);
      }
    }
    expect(delays).toEqual([1, 2, 4, 8, 16, null]);
    const changed = { ...offer, hash: "h2" };
    expect(splitHeldOffers([changed], [hold], now).ready).toEqual([changed]);
    expect(nextOfferHold(hold, changed, now).attempts).toBe(1);
  });
});
