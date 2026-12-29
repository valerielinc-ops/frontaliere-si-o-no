// @vitest-environment node
/**
 * The full deploy publishes offers without recording them in the fast lane state,
 * so the lane keeps them queued. An offer is taken out of the queue only when its
 * pages are read live and found identical to what the lane renders.
 */
import { describe, expect, it, vi } from "vitest";
import {
  ADOPTION_RECHECK_MS,
  ADOPTION_REQUEST_INTERVAL_MS,
  compareLiveOffers,
  liveAdoptionMode,
  MAX_CONSECUTIVE_ADOPTION_ERRORS,
  runLiveAdoption,
  selectAdoptionCandidates,
} from "../scripts/lib/jobs-fast-adopt.mjs";
import {
  discoverFastPublishJobs,
  markFastPublishJobsPublished,
  recordFastPublishAdoptionMisses,
} from "../scripts/lib/jobs-fast-publish-state.mjs";
import {
  dryRunParityStrategy,
  hasCompleteDryRunAdoptionProof,
  isSameFastJobPage,
  selectProvenDryRunParitySample,
} from "../scripts/publish-jobs-fast.mjs";
import {
  AGENT_SEARCH_HEAD_HTML,
  articlesApiBaseScriptTag,
  isAgentSearchMetaActive,
  isArticlesApiBaseInjectionActive,
} from "../infra/cloudflare-worker/locale-router.js";

class FakeSnapshot {
  exists: boolean;
  constructor(private value: unknown) { this.exists = value !== undefined; }
  data() { return structuredClone(this.value) as any; }
}

class FakeFirestore {
  documents = new Map<string, unknown>();
  writes = 0;
  reads = 0;
  collection() {
    return {
      doc: (id: string) => ({
        id,
        get: async () => { this.reads += 1; return new FakeSnapshot(this.documents.get(id)); },
      }),
    };
  }
  async runTransaction<T>(callback: (transaction: any) => Promise<T>) {
    return callback({
      get: async (ref: { id: string }) => { this.reads += 1; return new FakeSnapshot(this.documents.get(ref.id)); },
      set: (ref: { id: string }, value: unknown) => { this.writes += 1; this.documents.set(ref.id, structuredClone(value)); },
    });
  }
}

const now = Date.UTC(2026, 10, 11, 12);
const job = (id: string, extra: Record<string, unknown> = {}) => ({
  stableId: id,
  slug: id,
  title: `Titolo ${id}`,
  company: "Esempio SA",
  firstSeenAt: new Date(now - 2 * 86_400_000).toISOString(),
  salarySource: "estimated",
  salaryMin: 60_000,
  salaryMax: 70_000,
  ...extra,
});
const pathsForId = (id: string) => [`/cerca-lavoro-ticino/${id}/`, `/en/find-jobs-ticino/${id}/`];
const pagesForId = (id: string) => pathsForId(id).map((path) => ({ path }));

const discover = (db: FakeFirestore, jobs: Array<Record<string, unknown>>, at = now) =>
  discoverFastPublishJobs(jobs, {
    write: true, db: db as any, now: at, bootstrapDays: 7,
    pathsForJob: (item: any) => pathsForId(item.stableId),
  });

/** One pass over the real state functions, with the live site described by `statusOf`. */
async function adopt(
  db: FakeFirestore,
  queued: Array<any>,
  { statusOf, write = true, enabled = true, at = now }: {
    statusOf: (path: string) => number | "different" | Error;
    write?: boolean;
    enabled?: boolean;
    at?: number;
  },
) {
  const readPage = vi.fn(async (path: string) => {
    const status = statusOf(path);
    if (status instanceof Error) throw status;
    if (status === "different") return { status: 200, html: "old page" };
    return { status, html: status === 200 ? `page ${path}` : undefined };
  });
  const render = vi.fn(async () => ({
    pagesForId,
    readPage,
    samePage: (live: string, page: { path: string }) => live === `page ${page.path}`,
    isListed: () => true,
  }));
  const counts = await runLiveAdoption({
    enabled,
    write,
    candidates: selectAdoptionCandidates(queued, { pathsForId, now: at }),
    render,
    markAdopted: (records) => markFastPublishJobsPublished(records, { db: db as any, adoptedAtMs: at }),
    recordMisses: (records) => recordFastPublishAdoptionMisses(records, { db: db as any, now: at }),
    log: () => {},
    wait: async () => {},
  });
  return { counts, render, readPage };
}

const published = (db: FakeFirestore) =>
  [...db.documents.entries()]
    .filter(([id]) => id.startsWith("bucket-"))
    .flatMap(([, value]: [string, any]) => Object.values<any>(value.published || {}));

describe("adoption of the offers the full deploy already serves", () => {
  it("an identical page leaves the delta and is recorded with its fingerprints", async () => {
    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);
    expect(queued.map(({ id }) => id)).toEqual(["a"]);

    const { counts } = await adopt(db, queued, { statusOf: () => 200 });

    expect(counts).toMatchObject({ checked: 1, identical: 1, requests: 2, recorded: 1 });
    expect(published(db)).toEqual([{
      hash: queued[0].hash,
      contentHash: queued[0].contentHash,
      contentHashNoPay: queued[0].contentHashNoPay,
      validThrough: "",
      paths: [...pathsForId("a")].sort(),
      publishedAtMs: expect.any(Number),
      adoptedAtMs: now,
    }]);
    expect(await discover(db, [job("a")])).toEqual([]);
  });

  it.each([
    ["a different page", "different" as const, "different"],
    ["a 404", 404, "missing"],
    ["a 429", 429, "errors"],
    ["a 503", 503, "errors"],
    ["a network error", new Error("socket hang up"), "errors"],
  ])("%s on one locale leaves the offer queued and records nothing as published", async (_name, status, counter) => {
    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);

    const { counts } = await adopt(db, queued, {
      statusOf: (path) => (path.startsWith("/en/") ? status : 200),
    });

    expect(counts).toMatchObject({ identical: 0, recorded: 0, [counter]: 1 });
    expect(published(db)).toEqual([]);
    expect((await discover(db, [job("a")])).map(({ id }) => id)).toEqual(["a"]);
  });

  it("with the flag off nothing is rendered, read or written", async () => {
    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);
    const { reads, writes } = db;

    const mode = liveAdoptionMode({}, { dryRun: false });
    const { counts, render, readPage } = await adopt(db, queued, { statusOf: () => 200, ...mode });

    expect(mode).toEqual({ enabled: false, write: false });
    expect(counts).toBeNull();
    expect(render).not.toHaveBeenCalled();
    expect(readPage).not.toHaveBeenCalled();
    expect([db.reads, db.writes]).toEqual([reads, writes]);
  });

  it("a dry run measures only when asked, and never writes", async () => {
    expect(liveAdoptionMode({ JOBS_FAST_ADOPT_LIVE_ENABLED: "true" }, { dryRun: false })).toEqual({ enabled: true, write: true });
    expect(liveAdoptionMode({ JOBS_FAST_ADOPT_DRY_RUN: "true" }, { dryRun: false })).toEqual({ enabled: false, write: false });
    expect(liveAdoptionMode({ JOBS_FAST_ADOPT_DRY_RUN: "true" }, { dryRun: true })).toEqual({ enabled: true, write: false });
    expect(liveAdoptionMode({}, { dryRun: true })).toEqual({ enabled: false, write: false });

    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);
    const { writes } = db;
    const { counts } = await adopt(db, queued, { statusOf: () => 200, write: false });
    expect(counts).toMatchObject({ identical: 1, recorded: 0 });
    expect(db.writes).toBe(writes);
  });

  it("a page that differed is not read again for a day, unless the offer changes", async () => {
    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);
    await adopt(db, queued, { statusOf: () => "different" });

    const later = now + 3_600_000;
    const again = await discover(db, [job("a")], later);
    expect(again.map(({ id }) => id)).toEqual(["a"]);
    expect(selectAdoptionCandidates(again, { pathsForId, now: later })).toEqual([]);
    expect(selectAdoptionCandidates(again, { pathsForId, now: now + ADOPTION_RECHECK_MS })).toHaveLength(1);

    const changed = await discover(db, [job("a", { title: "Altro titolo" })], later);
    expect(selectAdoptionCandidates(changed, { pathsForId, now: later })).toHaveLength(1);
  });

  it("an error marks nothing: the offer is read again on the next run", async () => {
    const db = new FakeFirestore();
    const queued = await discover(db, [job("a")]);
    await adopt(db, queued, { statusOf: () => 503 });
    const again = await discover(db, [job("a")]);
    expect(selectAdoptionCandidates(again, { pathsForId, now })).toHaveLength(1);
  });
});

describe("which queued offers are read", () => {
  const row = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, hash: `h-${id}`, previousPaths: [] as string[], recentNew: false, ...extra });
  const ids = (rows: Array<{ id: string }>) => rows.map(({ id }) => id);

  it("takes the backlog first, the newest offers last, up to the cap", () => {
    const queued = [row("new-2", { recentNew: true }), row("new-1", { recentNew: true }), row("old-1"), row("old-2")];
    expect(ids(selectAdoptionCandidates(queued, { pathsForId }))).toEqual(["old-1", "old-2", "new-1", "new-2"]);
    expect(ids(selectAdoptionCandidates(queued, { pathsForId, max: 2 }))).toEqual(["old-1", "old-2"]);
  });

  it("leaves to a publish a changed address, a deadline refresh, an offer in the batch and one with no page", () => {
    const queued = [
      row("moved", { previousPaths: ["/cerca-lavoro-ticino/vecchio/"] }),
      row("same", { previousPaths: [...pathsForId("same")].reverse() }),
      row("deadline", { deadlineRefresh: true }),
      row("in-batch"),
      row("no-page"),
    ];
    const selected = selectAdoptionCandidates(queued, {
      excludeIds: new Set(["in-batch"]),
      pathsForId: (id) => (id === "no-page" ? [] : pathsForId(id)),
    });
    expect(ids(selected)).toEqual(["same"]);
  });
});

describe("reading the live pages", () => {
  const candidates = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, hash: `h${i}` }));
  const reader = (status: number) => ({
    pagesForId,
    readPage: vi.fn(async () => ({ status, html: "x" })),
    samePage: () => true,
    isListed: () => true,
  });

  it("stops at the first 429", async () => {
    const r = reader(429);
    const { counts, proven, missed } = await compareLiveOffers(candidates(5), { ...r, wait: async () => {} });
    expect(r.readPage).toHaveBeenCalledTimes(1);
    expect(counts).toMatchObject({ rateLimited: true, errors: 1 });
    expect([proven, missed]).toEqual([[], []]);
  });

  it("gives up after a run of failures", async () => {
    const r = reader(503);
    const { counts } = await compareLiveOffers(candidates(50), { ...r, wait: async () => {} });
    expect(counts).toMatchObject({ abandoned: true, checked: MAX_CONSECUTIVE_ADOPTION_ERRORS });
  });

  it("paces the reads", async () => {
    let time = 0;
    const waits: number[] = [];
    await compareLiveOffers(candidates(2), {
      ...reader(200),
      clock: () => time,
      wait: async (ms: number) => { waits.push(ms); time += ms; },
    });
    expect(waits).toEqual([ADOPTION_REQUEST_INTERVAL_MS, ADOPTION_REQUEST_INTERVAL_MS, ADOPTION_REQUEST_INTERVAL_MS]);
  });

  it("does not read an offer whose page is missing from its sitemap", async () => {
    const r = { ...reader(200), isListed: (path: string) => !path.startsWith("/en/") };
    const { counts, missed } = await compareLiveOffers(candidates(1), r);
    expect(counts).toMatchObject({ unlisted: 1, requests: 0 });
    expect(missed).toEqual([{ id: "c0", hash: "h0" }]);
  });

  it("a render that fails sets the offers aside instead of stopping every later pass", async () => {
    const recordMisses = vi.fn(async () => {});
    const markAdopted = vi.fn(async () => {});
    const result = await runLiveAdoption({
      enabled: true, write: true, candidates: candidates(2),
      render: async () => { throw new Error("bad record"); },
      markAdopted, recordMisses, log: () => {},
    });
    expect(result).toBeNull();
    expect(recordMisses).toHaveBeenCalledWith(candidates(2));
    expect(markAdopted).not.toHaveBeenCalled();
  });
});

describe("the page comparison is the one of the dry-run parity check", () => {
  const head = "<html><head><title>Offerta</title></head>";
  const page = (body: string) => `${head}<body>${body}</body></html>`;

  /** The page as the Worker serves it: its head additions on top of the rendered file. */
  const served = (html: string) => {
    const withApi = isArticlesApiBaseInjectionActive()
      ? html.replace("<head>", `<head>${articlesApiBaseScriptTag()}`)
      : html;
    return isAgentSearchMetaActive() ? withApi.replace("</head>", `${AGENT_SEARCH_HEAD_HTML}</head>`) : withApi;
  };

  it("ignores the edge additions and the lane generation marker, and nothing else", () => {
    const rendered = page("<p>Stipendio 60'000 (stima)</p>");
    const live = served(rendered);
    expect(isSameFastJobPage(live, rendered, [])).toBe(true);
    const stamped = live.replace("</head>", `<meta name="jobs-fast-generation" content="${"a".repeat(64)}"></head>`);
    expect(isSameFastJobPage(stamped, rendered, [])).toBe(true);
    expect(isSameFastJobPage(served(page("<p>Stipendio 60'000</p>")), rendered, [])).toBe(false);
  });
});

describe("dry-run parity sampling follows adoption proof", () => {
  const receipt = {
    pages: [
      ...["it", "en", "de", "fr"].map((locale) => ({ id: "different", locale })),
      ...["it", "en", "de", "fr"].map((locale) => ({ id: "identical", locale })),
    ],
  };

  it("selects only an offer proved identical in all four locales", () => {
    expect(selectProvenDryRunParitySample(receipt, ["identical"])).toEqual({
      id: "identical",
    });
  });

  it("fails explicitly when adoption proved no complete four-locale sample", () => {
    const partialReceipt = {
      pages: [
        { id: "partial", locale: "it" },
        { id: "partial", locale: "en" },
        { id: "partial", locale: "de" },
      ],
    };
    expect(() => selectProvenDryRunParitySample(partialReceipt, ["partial"])).toThrow(
      "[jobs-fast] dry-run adoption found no identical live offer for byte-parity sampling",
    );
  });

  it("rejects a substituted route even when page count and locale coverage match", () => {
    const expectedPages = ["it", "en", "de", "fr"].map((locale) => ({
      locale,
      path: `/${locale}/expected/`,
    }));
    const renderedPages = expectedPages.map((page) =>
      page.locale === "fr" ? { ...page, path: "/fr/replacement/" } : page,
    );
    expect(
      hasCompleteDryRunAdoptionProof(expectedPages, renderedPages, renderedPages),
    ).toBe(false);
  });

  it("keeps ordinary dry runs on the live-sample parity path when adoption is disabled", () => {
    expect(dryRunParityStrategy(true, false)).toBe("live-sample");
    expect(dryRunParityStrategy(true, true)).toBe("adoption-proof");
    expect(dryRunParityStrategy(false, true)).toBe("off");
  });
});
