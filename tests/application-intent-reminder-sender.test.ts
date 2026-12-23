/**
 * The one-shot "Candidati" reminder, end to end inside main(): a record built
 * by the real producer, an in-memory Firestore, a stubbed provider cascade.
 *
 * Why at this level: the eligibility helper and the delivery ledger each had
 * their own unit tests, all green, while every production run ended
 * "sent 0" (2026-09-29..10-01). The pieces were tested with fixtures the
 * producer can never write, and nothing ran them together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cascade = vi.hoisted(() => ({ calls: [] as Array<Array<Record<string, any>>> }));

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async (uid: string) => ({
      uid,
      email: `${uid}@example.invalid`,
      emailVerified: uid !== 'uid-unverified',
    }),
    verifyIdToken: async () => null,
  }),
}));

vi.mock('../scripts/lib/email-cascade.mjs', () => ({
  sendEmailCascade: async (items: Array<Record<string, any>>, opts: Record<string, any> = {}) => {
    cascade.calls.push(items);
    const sent = items.map((item) => ({ ...item, messageId: `msg-${cascade.calls.length}`, provider: 'stub' }));
    for (const item of sent) await opts.onSent?.(item, item);
    return { sent, failed: [] };
  },
}));

import {
  APPLICATION_INTENT_CONSENT_VERSION,
  buildApplicationIntentRecord,
  normalizeApplicationIntentRequest,
} from '../functions/src/applicationIntentCore.js';
import { buildApplicationIntentJobKey } from '../services/applicationIntentRanking.mjs';
import { hasSubscriptionBasis, isSavedJobsDigestAnchorOnly } from '../services/subscriberConsent.mjs';
import {
  __setFirestoreAdminForTest,
  __setLiveLinkCheckerForTest,
  __setJobsForTest,
  main,
  jobPageUrl,
  loadJobsById,
} from '../scripts/send-application-intent-reminders.mjs';
import { finishChoicesForJob, finishEmailArm, finishEmailOffers } from '../scripts/lib/applicationIntentFinishEmail.mjs';
import { finishEmailSubject } from '../scripts/lib/applicationIntentReminderEmail.mjs';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '../functions/src/assistedApplicationConstants.js';
import { paymentRecoveryStateRefFor } from '../functions/src/assistedApplicationPaymentRecovery.js';

const DAY = 86400000;
const LEDGER = 'application_intent_reminder_deliveries';

function job(n: number) {
  return {
    id: `job-${n}`,
    companyKey: `company-${n}`,
    slug: `software-engineer-${n}`,
    slugByLocale: { it: `software-engineer-${n}` },
    title: `Software Engineer ${n}`,
    titleByLocale: { it: `Software Engineer ${n}` },
    company: `Company ${n} SA`,
    canton: 'TI',
    location: 'Lugano',
    category: 'IT',
  };
}

/** What Firestore holds after the producer's transaction commits. */
function producerRecord(uid: string, listing: ReturnType<typeof job>, clickedDaysAgo: number) {
  const normalized = normalizeApplicationIntentRequest({
    jobKey: buildApplicationIntentJobKey(listing),
    jobSlug: listing.slug,
    companyKey: listing.companyKey,
    jobTitle: listing.title,
    origin: '/cerca-lavoro-ticino/',
    surface: 'job_board_apply',
    consentVersion: APPLICATION_INTENT_CONSENT_VERSION,
    consentText: 'Ho cliccato su Candidati.',
  });
  if (!normalized.ok) throw new Error(normalized.error);
  const builtAt = Date.now() - clickedDaysAgo * DAY;
  const record = buildApplicationIntentRecord({
    req: { headers: {} },
    token: { uid },
    input: normalized.input,
    now: builtAt,
  });
  if (!record) throw new Error('producer refused the fixture');
  const { intentId, ...stored } = record;
  // serverTimestamp() resolves at commit, after the transaction's reads.
  const committedAt = new Date(builtAt + 150);
  return { intentId, data: { ...stored, timestamp: committedAt, createdAt: committedAt, updatedAt: committedAt } };
}

function memoryDb() {
  const docs = new Map<string, Record<string, any>>();
  let transactionTail = Promise.resolve();
  const snapshot = (path: string) => ({
    id: path.split('/').pop(),
    exists: docs.has(path),
    data: () => docs.get(path),
  });
  const ref = (path: string) => ({
    id: path.split('/').pop(),
    path,
    get: async () => snapshot(path),
    set: async (data: Record<string, any>, options?: { merge?: boolean }) => {
      docs.set(path, options?.merge ? { ...(docs.get(path) || {}), ...data } : data);
    },
  });
  const fieldValue = (data: Record<string, any>, field: string) => field.split('.').reduce((value, part) => value?.[part], data);
  const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value;
  class CollectionGroupQuery {
    constructor(
      private name: string,
      private filters: Array<{ field: string; operator: string; value: unknown }> = [],
      private pageSize = Number.POSITIVE_INFINITY,
      private afterPath: string | null = null,
    ) {}

    where(field: string, operator: string, value: unknown) {
      return new CollectionGroupQuery(this.name, [...this.filters, { field, operator, value }], this.pageSize, this.afterPath);
    }

    orderBy() {
      return this;
    }

    limit(pageSize: number) {
      return new CollectionGroupQuery(this.name, this.filters, pageSize, this.afterPath);
    }

    startAfter(document: { ref: { path: string } }) {
      return new CollectionGroupQuery(this.name, this.filters, this.pageSize, document.ref.path);
    }

    async get() {
      let rows = [...docs.keys()]
        .filter((path) => path.startsWith(`${this.name}/`))
        .map((path) => ({ path, data: docs.get(path) || {} }))
        .filter(({ data }) => this.filters.every(({ field, operator, value }) => {
          const actual = fieldValue(data, field);
          if ((actual instanceof Date) !== (value instanceof Date) || typeof actual !== typeof value) return false;
          const left = comparable(actual) as number | string;
          const right = comparable(value) as number | string;
          if (operator === '>=') return left >= right;
          if (operator === '<=') return left <= right;
          throw new Error(`unexpected collection-group query operator ${operator}`);
        }));
      if (this.afterPath) rows = rows.filter(({ path }) => path > this.afterPath!);
      const page = rows.slice(0, this.pageSize).map(({ path }) => ({
        ...snapshot(path),
        ref: { ...ref(path), parent: { id: this.name, parent: null } },
      }));
      return { docs: page, size: page.length };
    }
  }
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ref(`${name}/${id}`),
      where: (field: string, _operator: string, value: unknown) => ({
        get: async () => ({
          docs: [...docs.keys()]
            .filter((path) => path.split('/').length === 2 && path.startsWith(`${name}/`))
            .filter((path) => docs.get(path)?.[field] === value)
            .map((path) => snapshot(path)),
        }),
      }),
    }),
    collectionGroup: (name: string) => new CollectionGroupQuery(name),
    // Firestore serializes conflicting transactions; so does this fake.
    async runTransaction(callback: (transaction: any) => Promise<unknown>) {
      const previous = transactionTail;
      let release!: () => void;
      transactionTail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        return await callback({
        get: async (target: { path: string }) => snapshot(target.path),
        create: (target: { path: string }, data: Record<string, any>) => {
          if (docs.has(target.path)) throw new Error('already_exists');
          docs.set(target.path, data);
        },
        set: (target: { path: string }, data: Record<string, any>, options?: { merge?: boolean }) => {
          docs.set(target.path, options?.merge ? { ...(docs.get(target.path) || {}), ...data } : data);
        },
        delete: (target: { path: string }) => docs.delete(target.path),
        });
      } finally {
        release();
      }
    },
  };
  return { db, docs };
}

async function runSender(db: unknown) {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  try {
    __setFirestoreAdminForTest(db);
    await main();
  } finally {
    spy.mockRestore();
  }
  const output = lines.join('\n');
  // The Actions logs of this repository are public.
  expect(output).not.toMatch(/\S+@\S+\.\S+/);
  return output;
}

describe('application-intent reminder sender — main()', () => {
  const previousSecret = process.env.NEWSLETTER_SECRET;

  beforeEach(() => {
    cascade.calls.length = 0;
    process.env.NEWSLETTER_SECRET = 'test-newsletter-secret';
    __setLiveLinkCheckerForTest({
      source: 'test',
      failOpen: false,
      check: async () => ({ known: true, live: true }),
    });
  });

  afterEach(() => {
    __setLiveLinkCheckerForTest(null);
    if (previousSecret === undefined) delete process.env.NEWSLETTER_SECRET;
    else process.env.NEWSLETTER_SECRET = previousSecret;
  });

  it('resolves a clicked stable ID to the newest open detail route before live-link planning', () => {
    const now = Date.now();
    const olderDuplicate = {
      ...job(1),
      slug: 'intent-older-route',
      slugByLocale: { it: 'intent-older-route' },
      firstSeenAt: new Date(now - 2 * DAY).toISOString(),
    };
    const newestDuplicate = {
      ...job(1),
      slug: 'intent-current-route',
      slugByLocale: { it: 'intent-current-route' },
      firstSeenAt: new Date(now - DAY).toISOString(),
    };
    const expiredDuplicate = {
      ...job(1),
      slug: 'intent-expired-route',
      slugByLocale: { it: 'intent-expired-route' },
      firstSeenAt: new Date(now).toISOString(),
      expiredAt: new Date(now - DAY).toISOString(),
    };
    const expiredOnly = {
      ...job(3),
      slug: 'intent-expired-only-route',
      expiredAt: new Date(now - DAY).toISOString(),
    };
    const retired = {
      ...job(2),
      sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
      slug: 'intent-retired-route',
    };
    __setJobsForTest([olderDuplicate, expiredDuplicate, newestDuplicate, retired, expiredOnly]);

    const jobs = loadJobsById(now);
    const selected = jobs.get('job-1');
    expect(selected?.slug).toBe('intent-current-route');
    expect(jobPageUrl(selected, 'it')).toContain('/intent-current-route/');
    expect(jobs.has('job-2')).toBe(false);
    expect(jobs.has('job-3')).toBe(false);
  });

  it.each(['en', 'de', 'fr'] as const)(
    '%s reminder link uses the master when the locale slug is blank and Italian differs',
    (locale) => {
      const url = jobPageUrl({
        ...job(1),
        slug: 'master-job-route',
        slugByLocale: { it: 'italian-canonical-route', [locale]: '  ' },
      }, locale);

      expect(url.endsWith('/master-job-route/')).toBe(true);
      expect(url).not.toContain('/italian-canonical-route/');
    },
  );

  it.each(['en', 'de', 'fr'] as const)(
    '%s reminder link uses the master when the locale slug is missing and Italian differs',
    (locale) => {
      const url = jobPageUrl({
        ...job(1),
        slug: 'master-job-route',
        slugByLocale: { it: 'italian-canonical-route' },
      }, locale);

      expect(url.endsWith('/master-job-route/')).toBe(true);
      expect(url).not.toContain('/italian-canonical-route/');
    },
  );

  it('reminds a producer-written click once, and only once, after 48 hours', async () => {
    const listing = job(1);
    __setJobsForTest([listing]);
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    const first = await runSender(db);
    expect(first).toContain('sent 1, skipped 0');
    expect(cascade.calls).toHaveLength(1);
    expect(cascade.calls[0][0].payload.to).toEqual(['uid-1@example.invalid']);
    expect(cascade.calls[0][0].payload.subject).toBe('Hai cliccato «Candidati» su un annuncio');
    expect(docs.get(`${LEDGER}/${intent.intentId}`)).toMatchObject({ state: 'sent', uid: 'uid-1' });

    const second = await runSender(db);
    expect(second).toContain('sent 0, skipped 1');
    expect(second).toContain('already_delivered=1');
    expect(cascade.calls).toHaveLength(1);
  });

  it.each([[true], [false]])('signs the card, «manage» and concierge links and attributes them: autologin_enabled %s', async (enabled) => {
    const listing = job(1);
    __setJobsForTest([listing]);
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);
    docs.set('newsletter_subscribers/uid-1@example.invalid', { status: 'confirmed', autologin_enabled: enabled });

    await runSender(db);

    const { html, text } = cascade.calls[0][0].payload;
    const urls = [...String(html).matchAll(/href="(https:[^"]+)"/g)].map((m) => new URL(m[1].replace(/&amp;/g, '&')));
    const ours = urls.filter((url) => url.hostname === 'frontaliereticino.ch');
    const card = ours.filter((url) => url.pathname.includes('software-engineer-1'));
    const manage = ours.filter((url) => url.pathname === '/profilo/');
    expect(card.length).toBeGreaterThan(0);
    expect(manage.length).toBeGreaterThan(0);
    for (const url of [...card, ...manage]) {
      expect(url.searchParams.has('ac'), url.pathname).toBe(enabled);
      expect(url.searchParams.get('utm_source')).toBe('application_intent_reminder');
    }
    const unsubscribe = ours.filter((url) => url.pathname === '/disiscrivi-promemoria-candidature/');
    expect(unsubscribe.length).toBeGreaterThan(0);
    for (const url of unsubscribe) expect(url.searchParams.has('ac')).toBe(false);
    expect(String(text).includes('ac=')).toBe(enabled);
  });

  // Without a central row a complaint about the reminder had nowhere to land
  // (UNKNOWN_RECIPIENT): the sender now creates the saved-jobs digest's
  // address record first, which is not a subscription.
  it('creates the address record for an account with no central row, and a complaint on it stops the next reminder', async () => {
    const first = job(1);
    const second = job(2);
    __setJobsForTest([first, second]);
    const { db, docs } = memoryDb();
    const ROW = 'newsletter_subscribers/uid-1@example.invalid';
    const intent = producerRecord('uid-1', first, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    expect(await runSender(db)).toContain('sent 1, skipped 0');
    const record = docs.get(ROW);
    expect(record).toMatchObject({
      email: 'uid-1@example.invalid',
      auth_uid: 'uid-1',
      saved_jobs_digest_anchor: { activation_source: 'application_intent' },
    });
    expect(isSavedJobsDigestAnchorOnly(record)).toBe(true);
    expect(hasSubscriptionBasis(record)).toBe(false);

    // What the provider webhook writes on a complaint about that reminder.
    docs.set(ROW, { ...record, status: 'complained', isActive: false, active: false });
    const next = producerRecord('uid-1', second, 3);
    docs.set(`application_intents/${next.intentId}`, next.data);
    const output = await runSender(db);
    expect(output).toContain('sent 0, skipped 1');
    expect(output).toContain('cross_channel_stop=1');
    expect(cascade.calls).toHaveLength(1);
  });

  it('does not remind a click younger than 48 hours', async () => {
    const listing = job(1);
    __setJobsForTest([listing]);
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 1);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    const output = await runSender(db);
    expect(output).toContain('Reminder candidates: 0 docs from 9 bounded queries');
    expect(output).toContain('sent 0, skipped 0');
    expect(cascade.calls).toHaveLength(0);
  });

  it('reminds a sixth click when the five older ones were already reminded', async () => {
    const listings = [1, 2, 3, 4, 5, 6].map(job);
    __setJobsForTest(listings);
    const { db, docs } = memoryDb();
    const intents = listings.map((listing, index) => producerRecord('uid-1', listing, 10 - index));
    for (const intent of intents) docs.set(`application_intents/${intent.intentId}`, intent.data);
    for (const intent of intents.slice(0, 5)) {
      docs.set(`${LEDGER}/${intent.intentId}`, { uid: 'uid-1', intent_id: intent.intentId, state: 'sent' });
    }

    const output = await runSender(db);
    expect(output).toContain('sent 1, skipped 0');
    expect(cascade.calls).toHaveLength(1);
    expect(cascade.calls[0][0].payload.tags).toContainEqual({ name: 'intent_count', value: '1' });
    expect(docs.get(`${LEDGER}/${intents[5].intentId}`)).toMatchObject({ state: 'sent' });
  });

  it('does not remind a click on a job that is no longer online', async () => {
    const listing = job(1);
    __setJobsForTest([job(2)]); // job-1 left data/jobs.json (expired archive)
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    const output = await runSender(db);
    expect(output).toContain('sent 0, skipped 1');
    expect(output).toContain('job_not_live=1');
    expect(cascade.calls).toHaveLength(0);
    expect(docs.has(`${LEDGER}/${intent.intentId}`)).toBe(false);
  });

  it('does not remind a job whose detail page is absent from the published-page manifest', async () => {
    const listing = job(1);
    __setJobsForTest([listing]);
    __setLiveLinkCheckerForTest({
      source: 'manifest',
      failOpen: false,
      check: async () => ({ known: true, live: false }),
    });
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    const output = await runSender(db);
    expect(output).toContain('sent 0, skipped 1');
    expect(output).toContain('job_not_live=1');
    expect(cascade.calls).toHaveLength(0);
    expect(docs.has(`${LEDGER}/${intent.intentId}`)).toBe(false);
  });

  it('filters recommendations whose detail page is absent from the published-page manifest', async () => {
    const source = job(1);
    const recommendation = job(2);
    __setJobsForTest([source, recommendation]);
    __setLiveLinkCheckerForTest({
      source: 'manifest',
      failOpen: false,
      check: async (url: string) => ({ known: true, live: !url.endsWith('/software-engineer-2/') }),
    });
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', source, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    await runSender(db);
    expect(cascade.calls).toHaveLength(1);
    expect(cascade.calls[0][0].payload.html).not.toContain('/software-engineer-2/');
  });

  it('sends the whole backlog with no age cap, each intent once even with two runs at the same time', async () => {
    // The first run after the eligibility fix: every pending click since the
    // channel started, up to the 90-day retention, for several accounts.
    const listings = [1, 2, 3, 4].map(job);
    __setJobsForTest(listings);
    const { db, docs } = memoryDb();
    const intents = [
      producerRecord('uid-1', listings[0], 60),
      producerRecord('uid-1', listings[1], 5),
      producerRecord('uid-2', listings[2], 30),
      producerRecord('uid-3', listings[3], 3),
    ];
    for (const intent of intents) docs.set(`application_intents/${intent.intentId}`, intent.data);

    await Promise.all([runSender(db), runSender(db)]);

    expect(cascade.calls.map((items) => items[0].payload.to[0]).sort()).toEqual([
      'uid-1@example.invalid', 'uid-2@example.invalid', 'uid-3@example.invalid',
    ]);
    for (const intent of intents) {
      expect(docs.get(`${LEDGER}/${intent.intentId}`)).toMatchObject({ state: 'sent' });
    }
    const uid1Email = cascade.calls.find((items) => items[0].payload.to[0] === 'uid-1@example.invalid')!;
    expect(uid1Email[0].payload.tags).toContainEqual({ name: 'intent_count', value: '2' });

    // A third run finds nothing left to send.
    const again = await runSender(db);
    expect(again).toContain('sent 0, skipped 3');
    expect(again).toContain('already_delivered=3');
    expect(cascade.calls).toHaveLength(3);
  });

  it('refuses to send without the secret that signs the unsubscribe link', async () => {
    delete process.env.NEWSLETTER_SECRET;
    const listing = job(1);
    __setJobsForTest([listing]);
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-1', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);
    await expect(runSender(db)).rejects.toThrow(/NEWSLETTER_SECRET/);
    expect(cascade.calls).toHaveLength(0);
    expect(docs.has(`${LEDGER}/${intent.intentId}`)).toBe(false);
  });

  it('says why an account was skipped', async () => {
    const listing = job(1);
    __setJobsForTest([listing]);
    const { db, docs } = memoryDb();
    const intent = producerRecord('uid-unverified', listing, 3);
    docs.set(`application_intents/${intent.intentId}`, intent.data);

    const output = await runSender(db);
    expect(output).toContain('sent 0, skipped 1');
    expect(output).toContain('Skip reasons: no_verified_email=1');
    expect(cascade.calls).toHaveLength(0);
  });
});

const HOUR = 3600000;
const SWITCHES = [
  'APPLICATION_INTENT_FINISH_EMAIL_ENABLED',
  'APPLICATION_INTENT_EXTRA_RUN',
  'ASSISTED_APPLICATION_OFFERWALL_FALLBACK',
  'KILL_ASSISTED_APPLICATION_REWARDED_AD',
];
const uidOfArm = (arm: string) => {
  for (let n = 0; ; n++) if (finishEmailArm(`person-${n}`) === arm) return `person-${n}`;
};
const TREATED = uidOfArm('treatment');
const HELD = uidOfArm('holdout');
const CONSENTED = { status: 'confirmed', consent_act: 'registration_terms_acceptance' };

/** One account that clicked «Candidati» `hoursAgo` hours ago; `subscriber: null` = no central row. */
function seed({ uid = TREATED, listing = job(1), hoursAgo = 4, subscriber = CONSENTED as Record<string, unknown> | null, locale = 'it' } = {}) {
  __setJobsForTest([listing]);
  const { db, docs } = memoryDb();
  const intent = producerRecord(uid, listing, hoursAgo / 24);
  docs.set(`application_intents/${intent.intentId}`, intent.data);
  docs.set(`users/${uid}`, { locale });
  if (subscriber) docs.set(`newsletter_subscribers/${uid}@example.invalid`, { ...subscriber });
  return { db, docs, intentId: intent.intentId, uid };
}

const payload = () => cascade.calls[0][0].payload;
const links = (html: string) => [...String(html).matchAll(/href="(https:[^"]+)"/g)]
  .map((match) => new URL(match[1].replace(/&amp;/g, '&')));
const choiceLinks = () => links(payload().html).filter((url) => url.searchParams.get('utm_content')?.startsWith('finish_'));

describe('application-intent reminder — «half done» email (APPLICATION_INTENT_FINISH_EMAIL_ENABLED)', () => {
  const previous = new Map<string, string | undefined>();

  beforeEach(() => {
    cascade.calls.length = 0;
    for (const key of [...SWITCHES, 'NEWSLETTER_SECRET']) previous.set(key, process.env[key]);
    for (const key of SWITCHES) delete process.env[key];
    process.env.NEWSLETTER_SECRET = 'test-newsletter-secret';
    __setLiveLinkCheckerForTest({ source: 'test', failOpen: false, check: async () => ({ known: true, live: true }) });
  });

  afterEach(() => {
    __setLiveLinkCheckerForTest(null);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const on = () => {
    process.env.APPLICATION_INTENT_FINISH_EMAIL_ENABLED = 'true';
    process.env.ASSISTED_APPLICATION_OFFERWALL_FALLBACK = 'true';
  };

  describe('switch off', () => {
    it.each([[undefined], ['false'], ['1']])('keeps the 48-hour quiet period (%s)', async (value) => {
      if (value !== undefined) process.env.APPLICATION_INTENT_FINISH_EMAIL_ENABLED = value;
      const early = seed({ hoursAgo: 47 });
      expect(await runSender(early.db)).toContain('sent 0');
      expect(cascade.calls).toHaveLength(0);
    });

    it('sends the old email to the same people: no consent, paid order, held-out person', async () => {
      process.env.ASSISTED_APPLICATION_OFFERWALL_FALLBACK = 'true';
      const { db, docs, intentId, uid } = seed({ uid: HELD, hoursAgo: 49, subscriber: null });
      docs.set('assisted_applications/order-1', { userId: uid, jobId: 'job-1', paymentStatus: 'paid' });

      expect(await runSender(db)).toContain('sent 1, skipped 0');
      expect(payload().subject).toBe('Hai cliccato «Candidati» su un annuncio');
      expect(payload().html).toContain('Gli annunci su cui hai cliccato «Candidati»');
      expect(payload().html).toContain('Da verificare');
      expect(payload().html).not.toContain('finish_');
      expect(payload().html).not.toContain('rimasta a metà');
      const campaign = payload().tags.find((tag: { name: string }) => tag.name === 'campaign_id');
      expect(campaign.value).toMatch(/^application-intent-reminder-\d{4}-\d{2}-\d{2}$/);
      expect(docs.get(`${LEDGER}/${intentId}`)).toMatchObject({ state: 'sent' });
      expect(docs.get(`${LEDGER}/${intentId}`)).not.toHaveProperty('arm');
    });

    it('does nothing in the extra afternoon run', async () => {
      process.env.APPLICATION_INTENT_EXTRA_RUN = 'true';
      const { db } = seed({ hoursAgo: 49 });
      expect(await runSender(db)).toContain('is off');
      expect(cascade.calls).toHaveLength(0);
    });
  });

  describe('switch on', () => {
    beforeEach(on);

    it.each([[2, 0], [3.1, 1], [49, 1]])('a click of %s hours ago sends %s email', async (hoursAgo, sent) => {
      const { db } = seed({ hoursAgo });
      await runSender(db);
      expect(cascade.calls).toHaveLength(sent);
    });

    it('records the treatment arm, once per listing, also in the extra run', async () => {
      process.env.APPLICATION_INTENT_EXTRA_RUN = 'true';
      const { db, docs, intentId } = seed();
      await runSender(db);
      await runSender(db);
      expect(cascade.calls).toHaveLength(1);
      expect(docs.get(`${LEDGER}/${intentId}`)).toMatchObject({ state: 'sent', arm: 'treatment' });
    });

    it('withholds the email from the holdout and records it', async () => {
      const { db, docs, intentId } = seed({ uid: HELD });
      expect(await runSender(db)).toContain('holdout=1');
      expect(await runSender(db)).toContain('already_delivered=1');
      expect(cascade.calls).toHaveLength(0);
      expect(docs.get(`${LEDGER}/${intentId}`)).toMatchObject({ state: 'holdout', arm: 'holdout' });
    });

    it.each([
      ['it', 'La tua candidatura per Sviluppatore software è rimasta a metà', 'Inviala per me', 'La invio io, gratis dopo un breve video', 'Disiscriviti da questi promemoria'],
      ['en', 'Your application for Software developer is still unfinished', 'Send it for me', 'I’ll send it myself, free after a short video', 'Unsubscribe from these reminders'],
      ['de', 'Ihre Bewerbung als Softwareentwickler ist auf halbem Weg stehen geblieben', 'Für mich senden', 'Ich sende selbst, gratis nach einem kurzen Video', 'Von diesen Erinnerungen abmelden'],
      ['fr', 'Votre candidature pour Développeur logiciel est restée à mi-chemin', 'Envoyez-la pour moi', 'Je l’envoie moi-même, gratuitement après une courte vidéo', 'Se désabonner de ces rappels'],
    ])('%s: subject with the localized title, two signed choices, unsubscribe in both parts', async (locale, subject, paid, video, unsubscribe) => {
      const listing = {
        ...job(1),
        title: 'Sviluppatore software',
        titleByLocale: { it: 'Sviluppatore software', en: 'Software developer', de: 'Softwareentwickler', fr: 'Développeur logiciel' },
      };
      const { db } = seed({ listing, locale });
      await runSender(db);

      const { html, text, headers } = payload();
      expect(payload().subject).toBe(subject);
      const price = new Intl.NumberFormat({ it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' }[locale], {
        style: 'currency', currency: 'EUR',
      }).format(ASSISTED_APPLICATION_PRICE_EUR_CENTS / 100);
      const choices = choiceLinks();
      expect(choices.map((url) => url.searchParams.get('utm_content'))).toEqual(['finish_paid', 'finish_video']);
      for (const url of choices) {
        expect(url.pathname).toContain('software-engineer-1');
        expect(url.searchParams.has('ac')).toBe(true);
      }
      for (const label of [`${paid}, ${price}`, video]) {
        expect(html).toContain(label);
        expect(String(text).replace(/\s+/g, ' ')).toContain(label.replace(/\s+/g, ' '));
      }
      expect(html).toContain(unsubscribe);
      expect(text).toContain('/disiscrivi-promemoria-candidature/');
      expect(headers['List-Unsubscribe']).toContain('/disiscrivi-promemoria-candidature/');
      expect(`${html}${text}`).not.toMatch(/pagamento in sospeso|pending payment|7,99|7\.99/i);
    });

    it('offers only what the job page offers', async () => {
      delete process.env.ASSISTED_APPLICATION_OFFERWALL_FALLBACK;
      await runSender(seed().db);
      expect(choiceLinks().map((url) => url.searchParams.get('utm_content'))).toEqual(['finish_video']);
      expect(payload().html).not.toContain('Inviala per me');

      cascade.calls.length = 0;
      process.env.KILL_ASSISTED_APPLICATION_REWARDED_AD = 'true';
      process.env.ASSISTED_APPLICATION_OFFERWALL_FALLBACK = 'true';
      await runSender(seed().db);
      expect(choiceLinks().map((url) => url.searchParams.get('utm_content'))).toEqual(['finish_apply']);
      expect(payload().html).not.toContain('video');

      expect(finishChoicesForJob({ applyMode: 'in_house' }, finishEmailOffers({}))).toEqual(['apply']);
    });

    it.each([
      ['no central row', null, 'no_valid_consent'],
      ['sign-in only', { status: 'confirmed', consent_act: 'authentication' }, 'no_valid_consent'],
      ['typed address, notice not shown', { status: 'confirmed', consent_act: 'typed_email_submit' }, 'no_valid_consent'],
      ['advertising opt-out', { ...CONSENTED, advertising_opt_out: true }, 'advertising_opt_out'],
      ['unsubscribed', { ...CONSENTED, status: 'unsubscribed' }, 'cross_channel_stop'],
    ])('writes nothing to %s', async (_name, subscriber, reason) => {
      const { db } = seed({ subscriber });
      expect(await runSender(db)).toContain(`${reason}=1`);
      expect(cascade.calls).toHaveLength(0);
    });

    it.each([
      ['the communications banner', { consent_act: 'communications_banner_confirm_click' }],
      ['an address typed under the notice', { consent_act: 'typed_email_submit', consent_text_displayed: true }],
    ])('accepts the consent given from %s', async (_name, consent) => {
      await runSender(seed({ subscriber: { status: 'confirmed', ...consent } }).db);
      expect(cascade.calls).toHaveLength(1);
    });

    it('honours the reminder switch in the profile', async () => {
      const { db, docs, uid } = seed();
      docs.set(`users/${uid}`, { applicationIntentReminder: { optedOut: true } });
      await runSender(db);
      expect(cascade.calls).toHaveLength(0);
    });

    it.each([
      ['paid', { paymentStatus: 'paid', submissionStatus: 'awaiting_upload' }],
      ['card registered', { paymentStatus: 'authorized' }],
      ['already sent', { paymentStatus: 'pending', submissionStatus: 'submitted' }],
      ['payment chosen', { paymentStatus: 'pending', submissionStatus: 'awaiting_payment', checkoutInitiation: 'explicit' }],
      ['payment attempted', { paymentStatus: 'failed', paymentAttemptSeenAt: new Date() }],
      ['refunded', { paymentStatus: 'refunded' }],
    ])('writes nothing about a job with an order: %s', async (_name, order) => {
      const { db, docs, uid } = seed();
      docs.set('assisted_applications/order-1', { userId: uid, jobId: 'job-1', ...order });
      expect(await runSender(db)).toContain('order_or_payment_reminder=1');
      expect(cascade.calls).toHaveLength(0);
    });

    it('still writes when the offer only opened a checkout by itself, or the order is for another job', async () => {
      const { db, docs, uid } = seed();
      docs.set('assisted_applications/order-1', {
        userId: uid, jobId: 'job-1', paymentStatus: 'pending', submissionStatus: 'awaiting_payment', checkoutInitiation: 'auto',
      });
      docs.set('assisted_applications/order-2', { userId: uid, jobId: 'job-9', paymentStatus: 'paid' });
      await runSender(db);
      expect(cascade.calls).toHaveLength(1);
    });

    it('writes nothing about a job already in a payment reminder', async () => {
      const { db, docs, uid } = seed();
      docs.set('assisted_applications/order-1', {
        userId: uid, jobUrl: 'https://frontaliereticino.ch/cerca-lavoro-ticino/software-engineer-1/',
        paymentStatus: 'pending', submissionStatus: 'awaiting_payment',
      });
      // The document the payment recovery itself writes.
      const state = paymentRecoveryStateRefFor({ collection: (name: string) => ({ doc: (id: string) => `${name}/${id}` }) }, uid) as unknown as string;
      docs.set(state, { userId: uid, orders: { 'order-1': { reminderCount: 1 } } });
      expect(await runSender(db)).toContain('order_or_payment_reminder=1');
      expect(cascade.calls).toHaveLength(0);
    });

    it.each([[3, 0], [8, 1]])('after an email %s days ago sends %s', async (daysAgo, sent) => {
      const { db, docs, uid } = seed();
      docs.set(`${LEDGER}/earlier`, { uid, state: 'sent', sent_at: new Date(Date.now() - daysAgo * DAY) });
      await runSender(db);
      expect(cascade.calls).toHaveLength(sent);
    });

    it('writes nothing about a closed job', async () => {
      const { db } = seed();
      __setJobsForTest([{ ...job(1), expiredAt: new Date(Date.now() - HOUR).toISOString() }]);
      await runSender(db);
      expect(cascade.calls).toHaveLength(0);
    });

    it('never cuts the job title inside a word', () => {
      const role = 'Responsabile amministrativo e finanziario con esperienza pluriennale nella contabilità industriale internazionale';
      const shown = finishEmailSubject('it', role).replace('La tua candidatura per ', '').replace(' è rimasta a metà', '');
      expect(shown.length).toBeLessThanOrEqual(90);
      expect(role.startsWith(`${shown} `)).toBe(true);
      expect(finishEmailSubject('it', 'x'.repeat(120))).toContain('x'.repeat(120));
    });
  });
});
