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
      pages: ["moved-missing", "moved-stale", "moved-live", "unmoved"]
        .map((id) => ({ id, path: `/ticino/${id}/`, relatedHrefs: [] })),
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
    const ledger = (employerForId = (id: string) => id) => {
      const held = new Set<string>();
      const save = vi.fn(async (entries: { id: string }[]) => { for (const { id } of entries) held.add(id); });
      const defects = createOfferDefects({
        employerForId,
        save,
        undo: async (ids: string[]) => { for (const id of ids) held.delete(id); },
      });
      return {
        held,
        save,
        onDefect: (found: Map<string, string>) => defects.defer(found, "render-failed"),
        onUnproven: () => defects.undoSaved("no-render-passed"),
      };
    };

    it("finds two unnamed culprits in the same run", async () => {
      const bad = ["offer-number-30", "offer-number-49"];
      const render = renderFailingOn(bad, unnamed);
      const { held, onDefect, onUnproven } = ledger();
      const { batch } = await renderFastBatchWithinCap(offers(50), render, undefined, { onDefect, onUnproven });
      expect(ids(batch)).toEqual(ids(offers(50)).filter((id) => !bad.includes(id)));
      expect([...held]).toEqual(bad);
      // More renders than one culprit can cost: the budget grows with the culprits.
      expect(render.mock.calls.length).toBeGreaterThan(9);
    });

    it("holds the culprits already found when the time runs out, so the next batch differs", async () => {
      const bad = ["offer-number-30", "offer-number-49"];
      const render = renderFailingOn(bad, unnamed);
      const { held, onDefect, onUnproven } = ledger();
      const now = () => render.mock.calls.length * (MAX_DEFECT_RENDER_MS / 9);
      await expect(renderWithoutDefects(offers(50), render, { onDefect, onUnproven, now }))
        .rejects.toThrow("cannot read properties of undefined");
      expect([...held]).toEqual([bad[0]]);
      expect(render.mock.calls.length).toBeLessThanOrEqual(9);
    });

    it.each([
      ["above the employer limit", Infinity, /systemic failure: 4 defective offers from 4 employers.*template is broken/u],
      ["at the time limit", 9, /^template is broken$/u],
    ])("holds nothing when no render ever passes, stopping %s", async (_, rendersInTime, message) => {
      const always = vi.fn(async () => { throw new Error("template is broken"); });
      const { held, save, onDefect, onUnproven } = ledger();
      const now = () => always.mock.calls.length * (MAX_DEFECT_RENDER_MS / rendersInTime);
      await expect(renderWithoutDefects(offers(50), always, { onDefect, onUnproven, now })).rejects.toThrow(message);
      expect(save).toHaveBeenCalled();
      expect([...held]).toEqual([]);
      expect(console.warn).toHaveBeenLastCalledWith(expect.stringMatching(
        /^\[jobs-fast\] undone holds=\d+ reason=(?:systemic-failure|no-render-passed)$/u,
      ));
    });

    it.each([
      ["the page contract", (id: string) => Object.assign(new Error("JobPosting is missing"), { offerId: id })],
      ["its route", (id: string) => new Error(`body drift: https://frontaliereticino.ch/ticino/${id}/`)],
    ])("keeps the holds of one employer's many offers named by %s, so later runs get through", async (_, error) => {
      // 25 bad offers out of 50, one render each: more than one run has time for.
      const bad = new Set(ids(offers(50)).filter((_id, i) => i % 2 === 0));
      const { held, onDefect, onUnproven } = ledger(() => "acme");
      const routesForId = (id: string) => [`/ticino/${id}/`];
      const run = async () => {
        const render = renderFailingOn([...bad], error);
        const now = () => render.mock.calls.length * (MAX_DEFECT_RENDER_MS / 20);
        const batch = offers(50).filter(({ id }) => !held.has(id));
        return renderWithoutDefects(batch, render, { onDefect, onUnproven, routesForId, now });
      };
      await expect(run()).rejects.toThrow();
      expect(held.size).toBe(20);
      expect([...held].every((id) => bad.has(id))).toBe(true);
      const { batch } = await run();
      expect(ids(batch)).toEqual(ids(offers(50)).filter((id) => !bad.has(id)));
    });

    it("does not search for a culprit when the failure is fail-closed", async () => {
      const closed = vi.fn(async () => {
        throw Object.assign(new Error("sitemap allowlist mismatch /ticino/offer-number-1/"), { failClosed: true });
      });
      await expect(renderFastBatchWithinCap(offers(50), closed)).rejects.toThrow("sitemap allowlist");
      expect(closed).toHaveBeenCalledOnce();
    });
  });

  it("holds no healthy offer when the whole logo folder is missing", async () => {
    const save = vi.fn();
    const undo = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id, save, undo });
    const all = new Map(offers(40).map(({ id }) => [id, "logo 404"]));
    await expect(defects.defer(all, "asset-unavailable", { code: "x" })).rejects.toMatchObject({
      code: "x", message: expect.stringContaining("systemic failure: 40 defective offers from 40 employers"),
    });
    expect(save).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
  });

  it("counts employers, not offers, and undoes the holds of the same run when it turns systemic", async () => {
    const save = vi.fn();
    const undo = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id.split(":")[0], save, undo });
    // One logo can be missing on every offer of the same employer.
    const acme = Array.from({ length: 24 }, (_, i) => `acme:${i}`);
    await defects.defer(new Map(acme.map((id) => [id, "logo 404"])), "asset-unavailable");
    const others = Array.from({ length: MAX_DEFECTIVE_EMPLOYERS_PER_RUN - 1 }, (_, i) => `employer-${i}:1`);
    for (const id of others) await defects.defer(new Map([[id, "logo 404"]]), "asset-unavailable");
    expect(save).toHaveBeenCalledTimes(MAX_DEFECTIVE_EMPLOYERS_PER_RUN);
    expect(undo).not.toHaveBeenCalled();

    await expect(defects.defer(new Map([["one-more:1", "moved"]]), "route-not-published"))
      .rejects.toThrow(`from ${MAX_DEFECTIVE_EMPLOYERS_PER_RUN + 1} employers`);
    expect(save).toHaveBeenCalledTimes(MAX_DEFECTIVE_EMPLOYERS_PER_RUN);
    expect(undo.mock.calls).toEqual([[[...acme, ...others]]]);
    expect(console.warn).toHaveBeenCalledWith(
      "[jobs-fast] defective offer id=one-more:1 reason=route-not-published detail=moved",
    );
  });

  // A systemic run undoes its holds, so the next one would pick the same batch.
  it("accepts in a larger batch the same proportion of defective employers", async () => {
    const run = (batchSize: number, employers: number) =>
      createOfferDefects({ employerForId: (id: string) => id, save: vi.fn(), undo: vi.fn(), batchSize })
        .defer(new Map(offers(employers).map(({ id }) => [id, "logo 404"])), "asset-unavailable");
    await expect(run(50, 3)).resolves.toBeUndefined();
    await expect(run(50, 4)).rejects.toThrow("(limit 3)");
    await expect(run(200, 12)).resolves.toBeUndefined();
    await expect(run(200, 13)).rejects.toThrow("(limit 12)");
  });

  it("does not count an offer that only waits towards the employer limit, and keeps its wait", async () => {
    const save = vi.fn();
    const undo = vi.fn();
    const defects = createOfferDefects({ employerForId: (id: string) => id, save, undo, batchSize: 188 });
    const logos = (from: number, to: number) =>
      new Map(Array.from({ length: to - from }, (_, i) => [`logo-${from + i}`, "logo 404"]));
    await defects.defer(logos(0, 12), "asset-unavailable");
    const waiting = new Map(offers(57).map(({ id }) => [id, "not published"]));
    await defects.postpone(waiting, "route-not-published");
    expect(defects.heldIds.size).toBe(69);
    expect(undo).not.toHaveBeenCalled();
    // Thirteen employers with a missing logo are still a systemic failure.
    await expect(defects.defer(logos(12, 13), "asset-unavailable"))
      .rejects.toThrow("systemic failure: 13 defective offers from 13 employers (limit 12)");
    expect(undo.mock.calls).toEqual([[[...logos(0, 12).keys()]]]);
    expect([...defects.heldIds]).toEqual([...waiting.keys()]);
  });

  it("counts as held only what was saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const save = vi.fn().mockRejectedValue(new Error("firestore unavailable"));
    const defects = createOfferDefects({ employerForId: (id: string) => id, save, undo: vi.fn() });
    await defects.postpone(new Map([["a", "not published"]]), "route-not-published");
    expect(save).toHaveBeenCalledOnce();
    expect(defects.heldIds.size).toBe(0);
  });

  it("saves each deferral once and does not fail the batch when saving fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const save = vi.fn().mockRejectedValue(new Error("firestore unavailable"));
    const defects = createOfferDefects({ employerForId: (id: string) => id, save, undo: vi.fn() });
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
