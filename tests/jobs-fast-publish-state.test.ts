import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  backfillPublishedContent,
  discoverFastPublishJobs,
  fastPublishContentFingerprint,
  fastPublishJobFingerprint,
  markFastPublishJobsPublished,
  offerHoldFingerprint,
  readFastPublishOfferHolds,
  readFastPublishPendingHubs,
  settleRefreshedDeadlines,
  updateFastPublishOfferHolds,
  updateFastPublishPendingHubs,
} from "../scripts/lib/jobs-fast-publish-state.mjs";

class FakeSnapshot {
  constructor(id, value) {
    this.id = id;
    this.exists = value !== undefined;
    this.value = value;
  }

  data() {
    return structuredClone(this.value);
  }
}

class FakeTransaction {
  constructor(db) {
    this.db = db;
  }

  async get(ref) {
    return new FakeSnapshot(ref.id, this.db.documents.get(ref.id));
  }

  set(ref, value) {
    this.db.documents.set(ref.id, structuredClone(value));
  }

  update(ref, value) {
    this.db.documents.set(ref.id, {
      ...(this.db.documents.get(ref.id) || {}),
      ...structuredClone(value),
    });
  }

  delete(ref) {
    this.db.documents.delete(ref.id);
  }
}

class FakeFirestore {
  documents = new Map();

  collection() {
    return {
      doc: (id) => ({
        id,
        get: async () => new FakeSnapshot(id, this.documents.get(id)),
      }),
    };
  }

  async runTransaction(callback) {
    return callback(new FakeTransaction(this));
  }
}

const now = Date.UTC(2026, 10, 11, 12);

function job(id, daysAgo, overrides = {}) {
  return {
    stableId: id,
    slug: id,
    title: `Titolo ${id}`,
    company: "Esempio SA",
    firstSeenAt: new Date(now - daysAgo * 86_400_000).toISOString(),
    ...overrides,
  };
}

describe("jobs-fast durable state", () => {
  it("counts the attempts of a defective offer across runs and forgets settled ones", async () => {
    const db = new FakeFirestore();
    const failed = [{ id: "bad", hash: "h1", reason: "asset-unavailable: logo 404" }];
    expect(await readFastPublishOfferHolds({ db })).toEqual([]);
    await updateFastPublishOfferHolds({ failed }, { db, now });
    await updateFastPublishOfferHolds({ failed }, { db, now: now + 3_600_000 });
    expect(await readFastPublishOfferHolds({ db })).toEqual([
      { ...failed[0], attempts: 2, nextAttemptAtMs: now + 3 * 3_600_000 },
    ]);
    // A systemic run goes back to the holds it read at the start.
    const before = await readFastPublishOfferHolds({ db });
    await updateFastPublishOfferHolds(
      { failed: [...failed, { id: "healthy", hash: "h2", reason: "asset-unavailable: logo 404" }] }, { db, now },
    );
    await updateFastPublishOfferHolds({ remove: ["bad", "healthy"], restore: before }, { db, now });
    expect(await readFastPublishOfferHolds({ db })).toEqual(before);
    await updateFastPublishOfferHolds({ remove: ["bad"] }, { db, now });
    expect(await readFastPublishOfferHolds({ db })).toEqual([]);
  });

  it("persists hub retries separately and acknowledges only verified routes", async () => {
    const db = new FakeFirestore();
    const hubs = [
      { path: "/cerca-lavoro-vallese/", canton: "VS", locale: "it" },
      { path: "/en/find-jobs-valais/", canton: "VS", locale: "en" },
    ];
    expect(await readFastPublishPendingHubs({ db })).toEqual([]);
    await updateFastPublishPendingHubs({ add: hubs }, { db });
    await updateFastPublishPendingHubs({ add: [hubs[0]] }, { db });
    await updateFastPublishPendingHubs({ remove: [hubs[1].path] }, { db });
    expect(await readFastPublishPendingHubs({ db })).toEqual([hubs[0]]);
  });

  it("reads without writes and bootstraps only recent unseen offers", async () => {
    const db = new FakeFirestore();
    const crawledAt = "2026-11-11T11:30:00.000Z";
    const offers = [job("recent", 1, { crawledAt }), job("old-backlog", 10)];
    const pathsForJob = (offer) => [
      `/cerca-lavoro-ticino/${offer.slug}/`,
      `/en/find-jobs-ticino/${offer.slug}/`,
      `/de/jobs-im-tessin/${offer.slug}/`,
      `/fr/trouver-emploi-tessin/${offer.slug}/`,
    ];

    const preview = await discoverFastPublishJobs(offers, {
      db,
      now,
      write: false,
      pathsForJob,
    });
    expect(preview.map((row) => row.id)).toEqual(["recent"]);
    expect(db.documents.size).toBe(0);

    const queued = await discoverFastPublishJobs(offers, {
      db,
      now,
      write: true,
      pathsForJob,
    });
    expect(queued.map((row) => row.id)).toEqual(["recent"]);
    expect(queued[0].previousPaths).toEqual([]);
    expect(queued[0].crawlAtMs).toBe(Date.parse(crawledAt));
    expect(db.documents.size).toBeGreaterThan(0);
  });

  it("stores pre-cutoff canonical paths so a later slug change can remove the old sitemap URLs", async () => {
    const db = new FakeFirestore();
    const original = job("offer-old", 10, { slug: "old-route" });
    const oldPaths = [
      "/cerca-lavoro-ticino/old-route/",
      "/en/find-jobs-ticino/old-route/",
      "/de/jobs-im-tessin/old-route/",
      "/fr/trouver-emploi-tessin/old-route/",
    ];

    const bootstrapped = await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => oldPaths,
    });
    expect(bootstrapped).toEqual([]);

    const changed = { ...original, slug: "new-route" };
    const pending = await discoverFastPublishJobs([changed], {
      db,
      now,
      write: true,
      pathsForJob: () => [
        "/cerca-lavoro-ticino/new-route/",
        "/en/find-jobs-ticino/new-route/",
        "/de/jobs-im-tessin/new-route/",
        "/fr/trouver-emploi-tessin/new-route/",
      ],
    });

    expect(pending).toHaveLength(1);
    expect(pending[0].previousPaths).toEqual([...oldPaths].sort());
  });

  it("fails closed when a live bootstrap cannot record canonical paths", async () => {
    await expect(
      discoverFastPublishJobs([job("old-backlog", 10)], {
        db: new FakeFirestore(),
        now,
        write: true,
      }),
    ).rejects.toThrow("pathsForJob is required");
  });

  it("bootstraps a fully shadowed offer with no previous routes to remove", async () => {
    const db = new FakeFirestore();
    const original = job("shadowed-old-offer", 10);

    await expect(
      discoverFastPublishJobs([original], {
        db,
        now,
        write: true,
        pathsForJob: () => [],
      }),
    ).resolves.toEqual([]);

    const changed = { ...original, title: "Titolo aggiornato" };
    const pending = await discoverFastPublishJobs([changed], {
      db,
      now,
      write: true,
      pathsForJob: () => [],
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].previousPaths).toEqual([]);
  });

  it("queues newly owned routes when the fingerprint is unchanged", async () => {
    const db = new FakeFirestore();
    const original = job("owner-gain", 10);
    const ownedPaths = ["/cerca-lavoro-ticino/owner-gain/"];

    await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => [],
    });

    const pending = await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => ownedPaths,
    });

    expect(pending).toHaveLength(1);
    expect(pending[0].hash).toBe(fastPublishJobFingerprint(original));
    expect(pending[0].previousPaths).toEqual([]);

    await markFastPublishJobsPublished(
      [{ id: pending[0].id, hash: pending[0].hash, paths: ownedPaths }],
      { db },
    );
    expect(
      await discoverFastPublishJobs([original], {
        db,
        now,
        write: true,
        pathsForJob: () => ownedPaths,
      }),
    ).toEqual([]);
  });

  it("returns zero-page ownership loss for sitemap cleanup and queues a later route gain", async () => {
    const db = new FakeFirestore();
    const original = job("owner-loss-and-regain", 10);
    const ownedPaths = ["/cerca-lavoro-ticino/owner-loss-and-regain/"];

    await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => ownedPaths,
    });

    const lostOwnership = await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => [],
    });
    expect(lostOwnership).toHaveLength(1);
    expect(lostOwnership[0]).toMatchObject({
      ownershipChangePending: true,
      previousPaths: ownedPaths,
    });
    const pendingOwnership = [...db.documents.values()]
      .flatMap((bucket) => Object.values(bucket.pending || {}))
      .find((row) => row.id === original.stableId);
    expect(pendingOwnership).toMatchObject({
      ownershipChangePending: true,
      paths: [],
    });

    await markFastPublishJobsPublished(
      [{ id: lostOwnership[0].id, hash: lostOwnership[0].hash, paths: [] }],
      { db },
    );

    const regained = await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
      pathsForJob: () => ownedPaths,
    });

    expect(regained).toHaveLength(1);
    expect(regained[0].previousPaths).toEqual([]);
    expect(regained[0].hash).toBe(fastPublishJobFingerprint(original));

    await markFastPublishJobsPublished(
      [{ id: regained[0].id, hash: regained[0].hash, paths: ownedPaths }],
      { db },
    );
    expect(
      await discoverFastPublishJobs([original], {
        db,
        now,
        write: true,
        pathsForJob: () => ownedPaths,
      }),
    ).toEqual([]);
  });

  it("deduplicates published fingerprints and carries prior canonical paths for changed offers", async () => {
    const db = new FakeFirestore();
    const original = job("offer-1", 1);
    const first = await discoverFastPublishJobs([original], {
      db,
      now,
      write: true,
    });
    await markFastPublishJobsPublished(
      [
        {
          id: first[0].id,
          hash: first[0].hash,
          paths: [
            "/cerca-lavoro-ticino/offer-1/",
            "/en/jobs-in-tessin/offer-1/",
          ],
        },
      ],
      { db },
    );

    expect(
      await discoverFastPublishJobs([original], { db, now, write: true }),
    ).toEqual([]);

    const changed = { ...original, title: "Titolo aggiornato" };
    const pending = await discoverFastPublishJobs([changed], {
      db,
      now,
      write: true,
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].previousPaths).toEqual([
      "/cerca-lavoro-ticino/offer-1/",
      "/en/jobs-in-tessin/offer-1/",
    ]);
    await markFastPublishJobsPublished(
      [
        {
          id: pending[0].id,
          hash: pending[0].hash,
          paths: pending[0].previousPaths,
        },
      ],
      { db },
    );
    expect(
      await discoverFastPublishJobs([changed], { db, now, write: false }),
    ).toEqual([]);
  });

  it("queues never-published offers of the new-jobs window newest first, then the rest oldest first", async () => {
    const db = new FakeFirestore();
    const changed = job("published-then-changed", 0.5);
    const [seeded] = await discoverFastPublishJobs([changed], { db, now, write: true });
    await markFastPublishJobsPublished(
      [{ id: seeded.id, hash: seeded.hash, paths: [] }],
      { db },
    );
    const offers = [
      job("new-outside-window", 5),
      job("new-in-window-older", 2),
      // Declared yesterday by the employer, first seen four days ago: not new
      // for sitemap-new-jobs, so it does not jump the queue either.
      job("new-reported-date-only", 4, {
        postingDateSource: "reported",
        datePosted: new Date(now - 0.25 * 86_400_000).toISOString(),
      }),
      job("new-in-window-newest", 0.05),
      { ...changed, title: "Titolo aggiornato" },
    ];
    const expected = [
      "new-in-window-newest",
      "new-in-window-older",
      "new-outside-window",
      "published-then-changed",
      "new-reported-date-only",
    ];

    for (const write of [false, true]) {
      const queued = await discoverFastPublishJobs(offers, { db, now, write });
      expect(queued.map((row) => row.id)).toEqual(expected);
      expect(queued.filter((row) => row.recentNew).map((row) => row.id)).toEqual(expected.slice(0, 2));
    }
  });

  it("keeps the hold of a defective offer when a crawl only rewrites its bookkeeping", () => {
    const base = job("same", 1, { validThrough: "2027-01-20T10:08:45.844Z" });
    const recrawled = {
      ...base,
      validThrough: "2027-01-21T10:53:47.562Z",
      crawlerMissStreak: 1,
      needsRetranslation: false,
      retranslationAttempts: 5,
    };
    expect(offerHoldFingerprint(recrawled)).toBe(offerHoldFingerprint(base));
    expect(offerHoldFingerprint({ ...base, title: "Altro titolo" })).not.toBe(offerHoldFingerprint(base));
    // The publish fingerprint must not move, or every published offer is queued again.
    expect(fastPublishJobFingerprint(recrawled)).not.toBe(fastPublishJobFingerprint(base));
  });

  describe("deadline-only changes", () => {
    const day = 86_400_000;
    const at = (days) => new Date(now + days * day).toISOString();
    const paths = ["/cerca-lavoro-ticino/offerta/"];
    const run = (db, offers, { time = now, write = true } = {}) =>
      discoverFastPublishJobs(offers, { db, now: time, write, pathsForJob: () => paths });
    const publishedEntries = (db) =>
      [...db.documents.values()].flatMap((bucket) => Object.values(bucket.published || {}));

    async function publish(db, offer) {
      const [row] = await run(db, [offer]);
      await markFastPublishJobsPublished([{ id: row.id, hash: row.hash, paths }], { db });
    }

    /** Rewrite the state as the previous version stored it. */
    function toLegacy(db) {
      for (const bucket of db.documents.values())
        for (const entry of Object.values(bucket.published || {})) {
          delete entry.contentHash;
          delete entry.validThrough;
        }
    }

    it("does not queue a published offer when a crawl only moves its deadline", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30) });
      await publish(db, offer);
      for (const write of [false, true]) {
        expect(await run(db, [{ ...offer, validThrough: at(31) }], { write })).toEqual([]);
        // The derived window may step back by a few hours between two crawls.
        expect(await run(db, [{ ...offer, validThrough: at(29.5) }], { write })).toEqual([]);
      }
      expect(
        await run(db, [{ ...offer, validThrough: at(31), title: "Altro titolo" }]),
      ).toHaveLength(1);
    });

    it("migrates published entries of the previous version without queueing them", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30) });
      await publish(db, offer);
      toLegacy(db);
      expect(await run(db, [offer])).toEqual([]);
      expect(publishedEntries(db)).toEqual([
        expect.objectContaining({
          hash: fastPublishJobFingerprint(offer),
          contentHash: fastPublishContentFingerprint(offer),
          validThrough: at(30),
          paths,
        }),
      ]);
      expect(await run(db, [{ ...offer, validThrough: at(31) }])).toEqual([]);
    });

    it("queues a deadline about to pass behind every other offer", async () => {
      const db = new FakeFirestore();
      const closing = job("offerta", 6, { validThrough: at(30) });
      await publish(db, closing);
      const time = now + 24 * day;
      // Without a later deadline there is nothing to refresh.
      expect(await run(db, [closing], { time })).toEqual([]);
      const refreshed = { ...closing, validThrough: at(54) };
      const newer = job("altra", 5);
      let queued = [];
      for (const write of [false, true]) {
        queued = await run(db, [refreshed, newer], { time, write });
        // `closing` is the older offer: only its low priority puts it last.
        expect(queued.map((row) => [row.id, row.deadlineRefresh])).toEqual([
          ["altra", false],
          ["offerta", true],
        ]);
      }
      await markFastPublishJobsPublished([{ id: "offerta", hash: queued[1].hash, paths }], { db });
      expect(await run(db, [refreshed], { time })).toEqual([]);
      expect(publishedEntries(db)[0].validThrough).toBe(at(54));
    });

    it("queues an offer that now closes well before the published deadline", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30) });
      await publish(db, offer);
      const queued = await run(db, [{ ...offer, validThrough: at(10).slice(0, 10) }]);
      expect(queued.map((row) => row.deadlineRefresh)).toEqual([true]);
    });

    it("settles a refresh without publishing only when every live page has a good deadline", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30) });
      await publish(db, offer);
      const time = now + 24 * day;
      const refreshed = { ...offer, validThrough: at(54) };
      const settle = async (readLiveDeadline, write = true) => [
        ...(await settleRefreshedDeadlines(await run(db, [refreshed], { time }), {
          db,
          now: time,
          write,
          readLiveDeadline,
        })),
      ];
      expect(await settle(async () => at(30))).toEqual([]);
      expect(await settle(async () => null)).toEqual([]);
      expect(await settle(async () => { throw new Error("HTTP 503"); })).toEqual([]);
      expect(await settle(async () => at(53), false)).toEqual(["offerta"]);
      expect(await run(db, [refreshed], { time })).toHaveLength(1);
      expect(await settle(async () => at(53))).toEqual(["offerta"]);
      expect(await run(db, [refreshed], { time })).toEqual([]);
      expect(publishedEntries(db)[0].validThrough).toBe(at(53));
    });

    /** Slug history as the crawl after #22746 rewrote it; the current slugs do not move. */
    const history = {
      previousSlugs: ["offerta-prima"],
      previousSlugsByLocale: { en: ["offerta-prima"], de: ["offerta-prima"] },
      previousSlugCantonByLocale: { en: { "offerta-prima": "TI" } },
    };
    const slugs = { it: "offerta", en: "offer", de: "stelle", fr: "offre" };

    it("does not queue a published offer when only its slug history changes", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30), slugByLocale: slugs });
      await publish(db, offer);
      for (const write of [false, true])
        expect(await run(db, [{ ...offer, ...history, validThrough: at(31) }], { write })).toEqual([]);
      const renamed = { ...offer, ...history, slugByLocale: { ...slugs, en: "new-offer" } };
      expect(await run(db, [renamed])).toHaveLength(1);
    });

    it("keeps the hold of a defective offer when only its slug history changes", () => {
      const offer = job("offerta", 1, { slugByLocale: slugs });
      expect(offerHoldFingerprint({ ...offer, ...history })).toBe(offerHoldFingerprint(offer));
      expect(offerHoldFingerprint({ ...offer, slugByLocale: { ...slugs, en: "new-offer" } }))
        .not.toBe(offerHoldFingerprint(offer));
    });

    /**
     * `contentHash` as #23055 wrote it: it still covered the slug history. On an
     * offer without one it is also the `contentHash` of #23065.
     */
    function pastContentHash({ validThrough, ...content }) {
      const sorted = (value) =>
        Array.isArray(value) ? value.map(sorted)
          : value && typeof value === "object"
            ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
            : value;
      return createHash("sha256").update(JSON.stringify(sorted(content))).digest("hex");
    }

    function toFirstContentHash(db, offer) {
      const contentHash = pastContentHash(offer);
      for (const entry of publishedEntries(db)) entry.contentHash = contentHash;
      return contentHash;
    }

    it("accepts the first contentHash definition and rewrites it without queueing", async () => {
      const db = new FakeFirestore();
      const offer = job("offerta", 1, { validThrough: at(30), slugByLocale: slugs, ...history });
      await publish(db, offer);
      expect(toFirstContentHash(db, offer)).not.toBe(fastPublishContentFingerprint(offer));
      expect(await run(db, [{ ...offer, validThrough: at(31) }])).toEqual([]);
      // The published deadline stays the published one.
      expect(publishedEntries(db)).toEqual([
        expect.objectContaining({
          contentHash: fastPublishContentFingerprint(offer),
          validThrough: at(30),
        }),
      ]);
      expect(await run(db, [{ ...offer, previousSlugs: [], validThrough: at(31) }])).toEqual([]);
    });

    describe("a new version of the pay estimator", () => {
      const pay = (min, max, salarySource = "estimated") => ({
        salaryMin: min,
        salaryMax: max,
        salarySource,
        currency: "CHF",
        baseSalary: { currency: "CHF", value: { minValue: min, maxValue: max, unitText: "YEAR" } },
      });
      const offer = job("offerta", 1, { validThrough: at(30), category: "insurance", ...pay(60_000, 99_500) });
      const estimatedAgain = { ...offer, ...pay(81_000, 116_500) };

      it("does not queue a published offer when only its estimated pay changes", async () => {
        const db = new FakeFirestore();
        await publish(db, offer);
        for (const write of [false, true])
          expect(await run(db, [estimatedAgain], { write })).toEqual([]);
        expect(await run(db, [{ ...estimatedAgain, title: "Altro titolo" }], { write: false })).toHaveLength(1);
      });

      it("queues a published offer when the figure of the employer changes", async () => {
        const db = new FakeFirestore();
        await publish(db, { ...offer, ...pay(80_000, 90_000, "reported") });
        expect(await run(db, [{ ...offer, ...pay(85_000, 95_000, "reported") }], { write: false })).toHaveLength(1);
        // The employer's figure is gone and an estimate takes its place.
        expect(await run(db, [{ ...offer, ...pay(80_000, 90_000) }], { write: false })).toHaveLength(1);
      });

      /** The state as the code before `contentHashNoPay` (#23065) left it. */
      const withoutNoPay = (db) => {
        for (const bucket of db.documents.values())
          for (const entry of [...Object.values(bucket.published || {}), ...Object.values(bucket.pending || {})])
            delete entry.contentHashNoPay;
      };
      /** That code knows only `contentHash`, with the pay: any other value is queued. */
      const expectReadByPreviousCode = (db, offerNow) =>
        expect(publishedEntries(db).map((entry) => entry.contentHash)).toEqual([pastContentHash(offerNow)]);

      it("writes a state that the previous code reads without queueing", async () => {
        const db = new FakeFirestore();
        await publish(db, offer);
        expectReadByPreviousCode(db, offer);
        await run(db, [offer]);
        expectReadByPreviousCode(db, offer);
        // Recognised without the pay, the entry takes the band the previous code computes too.
        await run(db, [estimatedAgain]);
        expectReadByPreviousCode(db, estimatedAgain);
        // Pre-cutoff offers enter the state without being published.
        const old = { ...offer, stableId: "vecchia", firstSeenAt: at(-10) };
        const bootstrap = new FakeFirestore();
        expect(await run(bootstrap, [old])).toEqual([]);
        expectReadByPreviousCode(bootstrap, old);
        expect(await run(bootstrap, [{ ...old, ...pay(81_000, 116_500) }])).toEqual([]);
      });

      it("adds the new fingerprint to the entries of the previous code", async () => {
        const db = new FakeFirestore();
        await publish(db, offer);
        withoutNoPay(db);
        expect(await run(db, [estimatedAgain], { write: false })).toHaveLength(1);
        expect(await run(db, [offer])).toEqual([]);
        expect(await run(db, [estimatedAgain])).toEqual([]);
      });

      it("migrates entries of the previous code, from the same offer with the old band", async () => {
        const db = new FakeFirestore();
        await publish(db, offer);
        withoutNoPay(db);
        expect(await run(db, [estimatedAgain], { write: false })).toHaveLength(1);
        const version = { id: "offerta", published: { job: offer }, prepared: { job: estimatedAgain, paths } };
        expect(await backfillPublishedContent([version], { db, deployedBeforeMs: Date.now() + day, write: true }))
          .toMatchObject({ proven: 1, migrated: 1 });
        expectReadByPreviousCode(db, estimatedAgain);
        expect(await run(db, [estimatedAgain], { write: false })).toEqual([]);
        // The next estimator does not queue it either.
        expect(await run(db, [{ ...offer, ...pay(82_000, 117_000) }])).toEqual([]);
      });
    });

    describe("migration to the offers the housekeeping step rewrites", () => {
      const offer = job("offerta", 1, {
        validThrough: at(30),
        slugByLocale: slugs,
        previousSlugs: ["offerta-ancora-prima"],
      });
      const cleaned = { ...offer, title: "Titolo ripulito" };
      const newPaths = ["/cerca-lavoro-ticino/offerta-a1b2c/"];
      const version = {
        id: "offerta",
        published: { job: offer },
        prepared: { job: cleaned, paths },
      };
      const deployedBeforeMs = Date.now() + day;
      /** What the lane sees from now on: today's crawl, after the housekeeping. */
      const current = { ...cleaned, ...history, validThrough: at(31) };
      const discover = (db, offerNow, currentPaths = paths) =>
        discoverFastPublishJobs([offerNow], { db, now, write: false, pathsForJob: () => currentPaths });

      it.each([
        ["without contentHash", (db) => toLegacy(db)],
        ["with the first contentHash", (db) => toFirstContentHash(db, offer)],
        ["with the current contentHash", () => {}],
      ])("moves an entry %s to the cleaned content", async (_name, downgrade) => {
        const db = new FakeFirestore();
        await publish(db, offer);
        downgrade(db);
        const never = { ...version, published: { job: { ...offer, title: "Mai pubblicato" } } };
        const done = { published: 1, proven: 1, pathsChanged: 0, withoutPublishTime: 0, afterDeploy: 0, migrated: 1 };

        expect(await backfillPublishedContent([never], { db, deployedBeforeMs, write: true }))
          .toMatchObject({ proven: 0, migrated: 0 });
        expect(await backfillPublishedContent([never, version], { db, deployedBeforeMs })).toEqual(done);
        expect(await discover(db, current)).toHaveLength(1);
        expect(await backfillPublishedContent([never, version], { db, deployedBeforeMs, write: true })).toEqual(done);
        expect(publishedEntries(db)[0]).toMatchObject({ paths, validThrough: at(30) });

        expect(await discover(db, current)).toEqual([]);
        expect(await discover(db, { ...current, title: "Altro titolo" })).toHaveLength(1);
        expect(await discover(db, current, newPaths)).toHaveLength(1);
        expect(await backfillPublishedContent([version], { db, deployedBeforeMs, write: true }))
          .toMatchObject({ migrated: 0 });
      });

      it.each([
        ["the cleanup changes its paths", "pathsChanged", { prepared: { job: cleaned, paths: newPaths } }, () => {}],
        ["its publish time is unknown", "withoutPublishTime", {}, (entry) => { delete entry.publishedAtMs; }],
        ["it was published after the last full deploy", "afterDeploy", {}, (entry) => { entry.publishedAtMs = deployedBeforeMs; }],
      ])("leaves an entry untouched and queued when %s", async (_name, count, change, prepare) => {
        const db = new FakeFirestore();
        await publish(db, offer);
        prepare(publishedEntries(db)[0]);
        const before = structuredClone(publishedEntries(db));
        expect(await backfillPublishedContent([{ ...version, ...change }], { db, deployedBeforeMs, write: true }))
          .toMatchObject({ proven: 1, [count]: 1, migrated: 0 });
        expect(publishedEntries(db)).toEqual(before);
        expect(await discover(db, current, change.prepared?.paths)).toHaveLength(1);
      });
    });
  });

  it("ignores volatile crawler timestamps without hiding content changes", () => {
    const base = job("same", 1, {
      crawledAt: "2026-11-10T08:00:00.000Z",
      nested: { lastCheckedAt: "a", value: 2 },
    });
    const heartbeat = {
      ...base,
      crawledAt: "2026-11-11T08:00:00.000Z",
      nested: { lastCheckedAt: "b", value: 2 },
    };
    expect(fastPublishJobFingerprint(base)).toBe(
      fastPublishJobFingerprint(heartbeat),
    );
    expect(fastPublishJobFingerprint(base)).not.toBe(
      fastPublishJobFingerprint({
        ...base,
        nested: { ...base.nested, value: 3 },
      }),
    );
  });
});
