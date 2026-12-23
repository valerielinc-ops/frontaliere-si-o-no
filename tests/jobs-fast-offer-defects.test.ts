import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOfferDefects,
  MAX_DAILY_RETRIES_PER_RUN,
  MAX_DEFECT_RENDER_MS,
  MAX_DEFECTIVE_EMPLOYERS_PER_RUN,
  nextOfferHold,
  renderWithoutDefects,
  splitHeldOffers,
} from "../scripts/lib/jobs-fast-offer-defects.mjs";
import {
  filterAssetDeferredOffers,
  findUnpublishedRouteChanges,
  prepareFastJobAssets,
  renderFastBatchWithinCap,
  selectBatch,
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
      // First render, at most six bisection steps for 50 offers, final render.
      expect(render.mock.calls.length).toBeLessThanOrEqual(8);
    });

    const unnamed = () => new Error("cannot read properties of undefined");
    const ledger = () => {
      const saved: string[] = [];
      const defects = createOfferDefects({
        employerForId: (id: string) => id,
        save: async (entries: { id: string }[]) => { saved.push(...entries.map(({ id }) => id)); },
      });
      return { saved, onDefect: (found: Map<string, string>) => defects.defer(found, "render-failed") };
    };

    it("finds two unnamed culprits in the same run", async () => {
      const bad = ["offer-number-30", "offer-number-49"];
      const render = renderFailingOn(bad, unnamed);
      const { saved, onDefect } = ledger();
      const { batch } = await renderFastBatchWithinCap(offers(50), render, undefined, { onDefect });
      expect(ids(batch)).toEqual(ids(offers(50)).filter((id) => !bad.includes(id)));
      expect(saved).toEqual(bad);
      // More renders than one culprit can cost: the budget grows with the culprits.
      expect(render.mock.calls.length).toBeGreaterThan(9);
    });

    it("holds the culprits already found when the time runs out, so the next batch differs", async () => {
      const bad = ["offer-number-30", "offer-number-49"];
      const render = renderFailingOn(bad, unnamed);
      const { saved, onDefect } = ledger();
      const now = () => render.mock.calls.length * (MAX_DEFECT_RENDER_MS / 9);
      await expect(renderWithoutDefects(offers(50), render, { onDefect, now }))
        .rejects.toThrow("cannot read properties of undefined");
      expect(saved).toEqual([bad[0]]);
      expect(render.mock.calls.length).toBeLessThanOrEqual(9);
    });

    it("stops a failure that is not about single offers", async () => {
      const always = vi.fn(async () => { throw new Error("template is broken"); });
      const { saved, onDefect } = ledger();
      await expect(renderFastBatchWithinCap(offers(50), always, undefined, { onDefect }))
        .rejects.toThrow(/systemic failure: 4 defective offers from 4 employers.*template is broken/u);
      expect(saved).toHaveLength(MAX_DEFECTIVE_EMPLOYERS_PER_RUN + 1);

      const closed = vi.fn(async () => {
        throw Object.assign(new Error("sitemap allowlist mismatch /ticino/offer-number-1/"), { failClosed: true });
      });
      await expect(renderFastBatchWithinCap(offers(50), closed)).rejects.toThrow("sitemap allowlist");
      expect(closed).toHaveBeenCalledOnce();
    });
  });

  it("stops the run only above the declared number of employers, and still holds the offers", async () => {
    const save = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id.split(":")[0], save });
    // One logo can be missing on every offer of the same employer.
    await defects.defer(new Map(Array.from({ length: 24 }, (_, i) => [`acme:${i}`, "logo 404"])), "asset-unavailable");
    for (let i = 2; i <= MAX_DEFECTIVE_EMPLOYERS_PER_RUN; i++)
      await defects.defer(new Map([[`employer-${i}:1`, "logo 404"]]), "asset-unavailable");
    await expect(defects.defer(new Map([["one-more:1", "moved"]]), "route-not-published", { code: "x" }))
      .rejects.toMatchObject({
        code: "x",
        message: expect.stringContaining(`systemic failure: ${24 + MAX_DEFECTIVE_EMPLOYERS_PER_RUN} defective offers from ${MAX_DEFECTIVE_EMPLOYERS_PER_RUN + 1} employers`),
      });
    expect(save).toHaveBeenLastCalledWith([{ id: "one-more:1", reason: "route-not-published: moved" }]);
    expect(console.warn).toHaveBeenCalledWith(
      "[jobs-fast] deferred defective offer id=one-more:1 reason=route-not-published detail=moved",
    );
  });

  it("saves each deferral once and does not fail the batch when saving fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const save = vi.fn().mockRejectedValue(new Error("firestore unavailable"));
    const defects = createOfferDefects({ employerForId: (id: string) => id, save });
    await defects.defer(new Map([["a", "logo 404"]]), "asset-unavailable");
    await defects.defer(new Map([["a", "moved"]]), "route-not-published");
    expect(save.mock.calls).toEqual([[[{ id: "a", reason: "asset-unavailable: logo 404" }]]]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("firestore unavailable"));
  });

  it("backs off, then retries once a day for ever, and at once when the content changes", () => {
    const offer = { id: "a", hash: "h1", reason: "logo 404" };
    const hashFor = ({ hash }: { hash: string }) => hash;
    let now = 0;
    let hold: ReturnType<typeof nextOfferHold> | undefined;
    const delays: number[] = [];
    const daily: boolean[] = [];
    for (let i = 0; i < 8; i++) {
      hold = nextOfferHold(hold, offer, now);
      delays.push((hold.nextAttemptAtMs - now) / HOUR);
      expect(splitHeldOffers([offer], [hold], hold.nextAttemptAtMs - 1, hashFor)).toEqual({ ready: [], waiting: [hold] });
      now = hold.nextAttemptAtMs;
      const { ready } = splitHeldOffers([offer], [hold], now, hashFor);
      expect(ready.map(({ id }) => id)).toEqual(["a"]);
      daily.push(ready[0].dailyRetry === true);
    }
    expect(delays).toEqual([1, 2, 4, 8, 16, 24, 24, 24]);
    expect(daily).toEqual([false, false, false, false, false, true, true, true]);
    const changed = { ...offer, hash: "h2" };
    expect(splitHeldOffers([changed], [hold!], 0, hashFor).ready).toEqual([changed]);
    expect(nextOfferHold(hold, changed, now).attempts).toBe(1);
  });

  it("admits a bounded number of daily retries per batch and logs them", async () => {
    const queue = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `stuck-${i}`, job: {}, dailyRetry: true })),
      ...Array.from({ length: 60 }, (_, i) => ({ id: `fine-${i}`, job: {} })),
    ];
    const selected: { id: string }[] = await selectBatch(queue, () => 4, () => []);
    expect(selected.filter(({ id }) => id.startsWith("stuck-")).map(({ id }) => id))
      .toEqual(Array.from({ length: MAX_DAILY_RETRIES_PER_RUN }, (_, i) => `stuck-${i}`));
    expect(selected).toHaveLength(50);
    expect(console.log).toHaveBeenCalledWith("[jobs-fast] daily retry of defective offer id=stuck-0");
  });
});
