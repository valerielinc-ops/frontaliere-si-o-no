import fs from 'node:fs';
import nodePath from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildAlertProfile,
  jobCompanyIdentityQuarantineReason,
  scoreJobForAlert,
} from '../services/jobAlertMatching.mjs';
import {
  buildRecipientSections,
  claimRecipientSections,
  classifyProviderOutcomes,
  classifyRecipientConsent,
  companyAlertJobQuarantines,
  coalesceDeliveryWrites,
  deliveryOutcomeForEmail,
  finalizeRecipientDelivery,
  hasDeferredCompanyAlertWork,
  hasPendingCompanyAlertWork,
  hasRecoverableConsentDeferral,
  loadImmediateAlertDocs,
  NEWSLETTER_CONSENT_STATUS_UNKNOWN,
  hasExplicitProviderAcceptance,
  isOpenCompanyAlertJob,
  markRecipientDeliveryAttempted,
  PER_RUN_CAP,
  planDeferredDeliveryWrites,
  planDeliveryWriteback,
  persistDeferredDeliveryWrites,
  isNoOpDeferredWrite,
  resolveSendableRecipients,
  companyAlertMetrics,
  selectNewlyPublishedJobs,
  sortCompanyAlertRecipients,
} from '../scripts/send-company-alerts.mjs';
import {
  DEDUP_WINDOW_MS,
  DEFERRED_MAX_ATTEMPTS,
  DELIVERY_STATES,
  filterUnsentJobs,
  jobIdentityQuarantineReason,
} from '../scripts/lib/alert-sent-jobs.mjs';
import { companyAlertQuarantineReason } from '../scripts/lib/company-alert-routing.mjs';
import { allocateCompanyAlertCards } from '../services/companyAlertEmail.mjs';
import { canonicalCompanyProfileSlug } from '../build-plugins/shared/companyProfileSlug.mjs';

const NOW = Date.UTC(2026, 8, 9, 12, 0, 0);

describe('CompanyAlert deferred candidate index', () => {
  it('uses the indexed backlog query when there are no fresh jobs and the index is ready', async () => {
    const filters: Array<[string, string, unknown]> = [];
    const snapshot = { docs: [], size: 0, empty: true };
    const query = {
      where(field: string, operator: string, value: unknown) {
        filters.push([field, operator, value]);
        return this;
      },
      get: vi.fn(async () => snapshot),
    };
    const db = {
      collectionGroup: vi.fn(() => query),
      collection: vi.fn(() => ({
        doc: () => ({ get: async () => ({
          exists: true,
          data: () => ({ ready: true, version: 1 }),
        }) }),
      })),
    } as any;

    await expect(loadImmediateAlertDocs(db, { deferredOnly: true })).resolves.toBe(snapshot);

    expect(filters).toEqual([
      ['active', '==', true],
      ['frequency', '==', 'immediate'],
      ['hasDeferredCompanyAlertWork', '==', true],
    ]);
    expect(query.get).toHaveBeenCalledTimes(1);
  });

  it('backfills deferred work and recoverable claims before marking the index ready', async () => {
    const updates: Array<{ ref: object; fields: Record<string, unknown> }> = [];
    const commits: number[] = [];
    const configSets: Array<Record<string, unknown>> = [];
    const docs = [
      {
        ref: jobAlertRef('deferred'),
        data: () => ({ deliveryLedger: { 'job-a': { state: DELIVERY_STATES.DEFERRED } } }),
      },
      {
        ref: jobAlertRef('claimed'),
        data: () => ({ deliveryLedger: { 'job-b': { state: DELIVERY_STATES.CLAIMED } } }),
      },
      { ref: jobAlertRef('clear'), data: () => ({ deliveryLedger: {} }) },
    ];
    const query = {
      where() { return this; },
      get: async () => ({ docs, size: docs.length, empty: false }),
    };
    const db = {
      collectionGroup: () => query,
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: false, data: () => undefined }),
          set: async (value: Record<string, unknown>) => { configSets.push(value); },
        }),
      }),
      batch: () => ({
        update: (documentRef: object, fields: Record<string, unknown>) => updates.push({ ref: documentRef, fields }),
        commit: async () => { commits.push(updates.length); },
      }),
    } as any;

    await loadImmediateAlertDocs(db, { deferredOnly: true, updateIndex: true });

    expect(updates.map(({ fields }) => fields.hasDeferredCompanyAlertWork)).toEqual([true, true, false]);
    expect(commits).toHaveLength(1);
    expect(configSets).toHaveLength(1);
    expect(configSets[0]).toMatchObject({ ready: true, version: 1 });
    expect(hasPendingCompanyAlertWork([{ deliveryLedger: { 'job-c': { state: DELIVERY_STATES.CLAIMED } } }])).toBe(true);
  });
});

function ref(path: string) {
  return { path, id: path.split('/').at(-1) };
}

function jobAlertRef(id: string) {
  return {
    ...ref(`job_alert_subscribers/fixture/alerts/${id}`),
    parent: { id: 'alerts', parent: { id: 'fixture', parent: { id: 'job_alert_subscribers' } } },
  };
}

function alert(
  id: string,
  companyKey: string,
  extra: Record<string, unknown> = {},
): any {
  return {
    id,
    ref: ref(`job_alert_subscribers/fixture/alerts/${id}`),
    email: `${id}@example.invalid`,
    locale: 'it',
    frequency: 'immediate',
    specificCompanyKey: companyKey,
    active: true,
    paused: false,
    ...extra,
  };
}

function job(
  id: string,
  company: string,
  companyKey = canonicalCompanyProfileSlug(company, company),
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    title: `Fixture opening ${id}`,
    company,
    companyKey,
    location: 'Lugano',
    canton: 'TI',
    description: 'Controlled fixture for the sender remediation suite.',
    firstSeenAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
    url: `https://jobs.fixture.invalid/${id}`,
    ...extra,
  };
}

function serializedDb(initial: Record<string, Record<string, unknown>>) {
  const docs = new Map(Object.entries(initial));
  let tail: Promise<unknown> = Promise.resolve();
  const db = {
    docs,
    runTransaction(fn: (tx: any) => Promise<unknown>) {
      const run = tail.then(async () => {
        const updates: Array<{ ref: { path: string }; data: Record<string, unknown> }> = [];
        const tx = {
          get: async (documentRef: { path: string }) => {
            const data = docs.get(documentRef.path);
            return { exists: Boolean(data), data: () => data };
          },
          update: (documentRef: { path: string }, data: Record<string, unknown>) => {
            updates.push({ ref: documentRef, data });
          },
        };
        const result = await fn(tx);
        for (const update of updates) {
          docs.set(update.ref.path, { ...(docs.get(update.ref.path) || {}), ...update.data });
        }
        return result;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
  return db;
}

describe('B1 — exact canonical company identity', () => {
  it('rejects prefix/suffix employers while retaining casing and declared aliases', () => {
    const acmeProfile = buildAlertProfile({ specificCompanyKey: 'Acme' }, null, {});
    const exact = job('acme-exact', 'Acme', 'acme');
    const casing = job('acme-casing', 'ACME', 'ACME');
    const prefix = job('acme-prefix', 'Acme Holdings', 'acme-holdings');
    const suffix = job('acme-suffix', 'Super Acme', 'super-acme');

    expect(scoreJobForAlert(exact, acmeProfile)).toBeGreaterThan(0);
    expect(scoreJobForAlert(casing, acmeProfile)).toBeGreaterThan(0);
    expect(scoreJobForAlert(prefix, acmeProfile)).toBe(0);
    expect(scoreJobForAlert(suffix, acmeProfile)).toBe(0);

    const sections = buildRecipientSections(
      [alert('b1', 'Acme')],
      [exact, casing, prefix, suffix],
      NOW,
    );
    expect(sections).toHaveLength(1);
    expect(sections[0].jobs.map((item) => item.id).sort()).toEqual(['acme-casing', 'acme-exact']);

    const aliasProfile = buildAlertProfile({ specificCompanyKey: 'Guess Ticino' }, null, {});
    const alias = job('guess-alias', 'Guess Europe Switzerland', 'guess-europe-switzerland');
    expect(scoreJobForAlert(alias, aliasProfile)).toBeGreaterThan(0);
  });

  it('quarantines unresolved alert and job identities with explicit reasons', () => {
    const unresolvedAlert = alert('b1-unresolved', '??');
    expect(companyAlertQuarantineReason(unresolvedAlert)).toBe('unresolved-canonical-company-key');
    expect(buildRecipientSections([unresolvedAlert], [job('x', 'Acme', 'acme')], NOW)).toEqual([]);

    const profile = buildAlertProfile({ specificCompanyKey: 'Acme' }, null, {});
    const unresolvedJob = job('b1-job-unresolved', '??', '??');
    expect(jobCompanyIdentityQuarantineReason(unresolvedJob, profile)).toBe('unresolved-job-company-key');
    expect(companyAlertJobQuarantines(alert('b1-job-alert', 'Acme'), [unresolvedJob])).toEqual([
      { job: unresolvedJob, reason: 'unresolved-job-company-key' },
    ]);
  });
});

describe('B2 — expired offers never reach selection or rendering', () => {
  it('excludes a fresh-but-expired fixture at both sender boundaries', () => {
    const expired = job('expired-fresh-marker', 'Acme', 'acme', {
      status: 'expired',
      active: false,
      validThrough: new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString(),
      expiredAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(isOpenCompanyAlertJob(expired, NOW)).toBe(false);
    expect(selectNewlyPublishedJobs([expired], NOW, 6 * 60 * 60 * 1000)).toEqual([]);
    expect(buildRecipientSections([alert('b2', 'Acme')], [expired], NOW)).toEqual([]);
  });
});

describe('B3 — consent and suppression are fail-closed', () => {
  const knownNewsletter = {
    exists: true,
    data: {
      status: 'confirmed',
      isActive: true,
      confirmed_at: '2026-09-01T00:00:00.000Z',
      consent_act: 'typed_email_submit',
    },
  };
  const knownJobAlert = { exists: true, data: { status: 'active', active: true } };

  it('distinguishes known-ok, known-suppressed and unknown states', () => {
    expect(classifyRecipientConsent(knownNewsletter, knownJobAlert)).toEqual({
      action: 'send',
      reason: 'subscription-known-ok',
    });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: 'unsubscribed', all_email_opted_out: true } },
      knownJobAlert,
    )).toEqual({ action: 'suppress', reason: 'newsletter-cross-channel-stop' });
    expect(classifyRecipientConsent(
      {
        exists: true,
        data: {
          status: 'unsubscribed',
          active: false,
          confirmed_at: '2026-09-01T00:00:00.000Z',
          consent_act: 'typed_email_submit',
        },
      },
      knownJobAlert,
    )).toEqual({ action: 'suppress', reason: 'newsletter-cross-channel-stop' });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: 'pending' } },
      knownJobAlert,
    )).toEqual({ action: 'send', reason: 'subscription-known-ok' });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: 'subscribed', isActive: true } },
      knownJobAlert,
    )).toEqual({ action: 'send', reason: 'subscription-known-ok' });
    expect(classifyRecipientConsent(undefined, knownJobAlert)).toEqual({
      action: 'defer',
      reason: 'consent-document-missing',
    });
  });

  it('lets an explicit company follow through an absent/blank newsletter row, but stops win', () => {
    const explicit = alert('b3-explicit-follow', 'Acme');
    expect(classifyRecipientConsent(undefined, knownJobAlert, explicit)).toEqual({
      action: 'send',
      reason: 'explicit-company-follow',
    });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: '', consent_basis: 'companyFollow' } },
      knownJobAlert,
      explicit,
    )).toEqual({ action: 'send', reason: 'explicit-company-follow' });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: 'bounced', consent_basis: 'companyFollow' } },
      knownJobAlert,
      explicit,
    )).toEqual({ action: 'suppress', reason: 'newsletter-cross-channel-stop' });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: 'unsubscribed' } },
      undefined,
      explicit,
    )).toEqual({ action: 'suppress', reason: 'newsletter-cross-channel-stop' });
    expect(classifyRecipientConsent(
      { exists: true, data: { consent_basis: 'companyFollow' } },
      { exists: true, data: { status: 'complained', active: true } },
      explicit,
    )).toEqual({ action: 'suppress', reason: 'job-alert-status-excluded' });
    expect(classifyRecipientConsent(
      undefined,
      { exists: true, data: { status: 'complained', active: true } },
      explicit,
    )).toEqual({ action: 'suppress', reason: 'job-alert-status-excluded' });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: '' } },
      knownJobAlert,
    )).toEqual({ action: 'defer', reason: NEWSLETTER_CONSENT_STATUS_UNKNOWN });
    expect(classifyRecipientConsent(
      { exists: true, data: { status: '', consent_basis: 'newsletterSignup' } },
      knownJobAlert,
    )).toEqual({ action: 'send', reason: 'subscription-known-ok' });
  });

  it('makes an unknown lookup recoverable with a durable reason', () => {
    const sourceAlert = alert('b3-recovery', 'Acme');
    const sourceJob = job('b3-job', 'Acme', 'acme');
    const sections = buildRecipientSections([sourceAlert], [sourceJob], NOW);
    const writes = planDeferredDeliveryWrites(sections, NOW, 'suppression-lookup-failed');
    const deferredAlert = { ...sourceAlert, deliveryLedger: writes[0].deliveryLedger };

    expect(writes[0].deliveryLedger['b3-job']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      reason: 'suppression-lookup-failed',
    });
    expect(hasDeferredCompanyAlertWork([deferredAlert])).toBe(true);
    expect(buildRecipientSections(
      [deferredAlert],
      [],
      NOW,
      DEDUP_WINDOW_MS,
      [sourceJob],
    )[0].jobs.map((item) => item.id)).toEqual(['b3-job']);
  });

  it('reopens only legacy consent terminals for an explicit follow', () => {
    const sourceAlert = alert('b3-terminal-recovery', 'Acme');
    const sourceJob = job('b3-terminal-job', 'Acme', 'acme');
    const terminal = {
      ...sourceAlert,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      deliveryDeferredAttempts: DEFERRED_MAX_ATTEMPTS,
      deliveryLastDeferredReason: NEWSLETTER_CONSENT_STATUS_UNKNOWN,
      deliveryLedger: {
        [sourceJob.id]: {
          state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
          attempts: DEFERRED_MAX_ATTEMPTS,
          reason: NEWSLETTER_CONSENT_STATUS_UNKNOWN,
        },
      },
    };

    expect(hasRecoverableConsentDeferral(terminal)).toBe(true);
    expect(hasDeferredCompanyAlertWork([terminal])).toBe(true);
    expect(buildRecipientSections([terminal], [], NOW, DEDUP_WINDOW_MS, [sourceJob])).toEqual([]);
    const recovered = buildRecipientSections(
      [terminal],
      [],
      NOW,
      DEDUP_WINDOW_MS,
      [sourceJob],
      { recoverConsentDeferrals: true },
    );
    expect(recovered[0].jobs.map((item) => item.id)).toEqual([sourceJob.id]);

    const capDb = serializedDb({ [sourceAlert.ref.path]: { ...terminal, ref: undefined } });
    const [capWrite] = planDeferredDeliveryWrites(recovered, NOW, 'per-run-cap');
    return persistDeferredDeliveryWrites(capDb, [capWrite], false).then(() => {
      expect(capDb.docs.get(sourceAlert.ref.path)?.deliveryLastDeferredReason)
        .toBe(NEWSLETTER_CONSENT_STATUS_UNKNOWN);
    }).then(() => {
      const db = serializedDb({ [sourceAlert.ref.path]: { ...terminal, ref: undefined } });
      return claimRecipientSections(
        db,
        recovered,
        NOW,
        'claim-consent-recovery',
        { recoverConsentDeferrals: true },
      ).then((claimed) => {
        expect(claimed[0].jobs.map((item) => item.id)).toEqual([sourceJob.id]);
      });
    });
  });
});

describe('B4 — delivery ledger blocks unsafe retries', () => {
  it('quarantines a candidate with no stable identity', () => {
    const idless = {
      company: 'Acme',
      companyKey: 'acme',
      title: 'Id-less controlled fixture',
      firstSeenAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
    };
    expect(jobIdentityQuarantineReason(idless)).toBe('missing-stable-job-identity');
    expect(companyAlertJobQuarantines(alert('b4-idless', 'Acme'), [idless])).toEqual([
      { job: idless, reason: 'missing-stable-job-identity' },
    ]);
    expect(buildRecipientSections([alert('b4-idless', 'Acme')], [idless], NOW)).toEqual([]);
  });

  it('allows only one of two concurrent claims', async () => {
    const sourceAlert = alert('b4-concurrent', 'Acme');
    const sourceJob = job('b4-concurrent-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const db = serializedDb({ [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined } });

    const [first, second] = await Promise.all([
      claimRecipientSections(db, [section], NOW, 'claim-a'),
      claimRecipientSections(db, [section], NOW, 'claim-b'),
    ]);
    expect([first.length, second.length].sort()).toEqual([0, 1]);
    expect(db.docs.get(sourceAlert.ref.path)?.deliveryLedger?.['b4-concurrent-job']).toMatchObject({
      state: DELIVERY_STATES.CLAIMED,
    });
  });

  it('allocates from the fresh unsent set, including a section outside the stale cap', async () => {
    const source = Array.from({ length: 21 }, (_, index) => {
      const sourceAlert = alert(`b4-fresh-allocator-${index}`, 'Acme');
      const sourceJob = job(`b4-fresh-allocator-job-${index}`, 'Acme', 'acme');
      return { sourceAlert, sourceJob, section: buildRecipientSections([sourceAlert], [sourceJob], NOW)[0] };
    });
    const initial = Object.fromEntries(source.map(({ sourceAlert, sourceJob }, index) => [
      sourceAlert.ref.path,
      {
        ...sourceAlert,
        ref: undefined,
        ...(index === 0 ? { sentJobIds: { [sourceJob.id]: NOW } } : {}),
      },
    ]));
    const db = serializedDb(initial);

    const claimed = await claimRecipientSections(db, source.map((item) => item.section), NOW, 'claim-fresh-allocator');
    expect(claimed).toHaveLength(20);
    expect(claimed.some((section) => section.jobs[0].id === 'b4-fresh-allocator-job-0')).toBe(false);
    expect(claimed.some((section) => section.jobs[0].id === 'b4-fresh-allocator-job-20')).toBe(true);
  });

  it('keeps a claimed job blocked when accepted-provider writeback fails', async () => {
    const sourceAlert = alert('b4-writeback', 'Acme');
    const sourceJob = job('b4-writeback-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const db = serializedDb({ [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined } });
    const [claimed] = await claimRecipientSections(db, [section], NOW, 'claim-writeback');
    expect(await markRecipientDeliveryAttempted(
      db,
      [{ ref: sourceAlert.ref, sentJobs: claimed.jobs }],
      NOW,
      'claim-writeback',
    )).toBe(1);
    expect(db.docs.get(sourceAlert.ref.path)?.deliveryLedger?.['b4-writeback-job']).toMatchObject({
      state: DELIVERY_STATES.AMBIGUOUS,
      reason: 'provider-attempt-unknown',
    });
    const failedWritebackDb = {
      runTransaction: async (fn: (tx: any) => Promise<unknown>) => fn({
        get: async (documentRef: { path: string }) => {
          const data = db.docs.get(documentRef.path);
          return { exists: true, data: () => data };
        },
        update: () => { throw new Error('controlled writeback failure'); },
      }),
    };

    await expect(finalizeRecipientDelivery(
      failedWritebackDb,
      [{ ref: sourceAlert.ref, sentJobs: claimed.jobs }],
      'accepted',
      NOW,
    )).rejects.toThrow('controlled writeback failure');
    const current = db.docs.get(sourceAlert.ref.path)!;
    expect(current.deliveryLedger['b4-writeback-job']).toMatchObject({ state: DELIVERY_STATES.AMBIGUOUS });
    expect(filterUnsentJobs(
      [sourceJob],
      {},
      NOW,
      DEDUP_WINDOW_MS,
      current.deliveryLedger,
    )).toEqual([]);
  });

  it('does not claim jobs omitted by the email card budget', async () => {
    const sourceAlert = alert('b4-card-budget', 'Acme');
    const sourceJobs = Array.from({ length: 10 }, (_, index) => (
      job(`b4-card-job-${index}`, 'Acme', 'acme')
    ));
    const section = buildRecipientSections([sourceAlert], sourceJobs, NOW)[0];
    const db = serializedDb({ [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined } });

    const renderable = allocateCompanyAlertCards([section])[0];
    const renderableKeys = new Set(renderable.jobs.map((item) => item.id));
    const cardDeferred = planDeferredDeliveryWrites([{
      ...section,
      jobs: section.jobs.filter((item) => !renderableKeys.has(item.id)),
    }], NOW, 'card-cap')[0];
    const [claimed] = await claimRecipientSections(db, [section], NOW, 'claim-card-budget');
    expect(claimed.jobs).toHaveLength(6);
    expect(Object.keys(db.docs.get(sourceAlert.ref.path)?.deliveryLedger || {})).toHaveLength(6);

    const claimedLedger = (db.docs.get(sourceAlert.ref.path)?.deliveryLedger || {}) as Record<string, unknown>;
    const alertAfterClaim = {
      ...sourceAlert,
      deliveryLedger: {
        ...claimedLedger,
        ...cardDeferred.deliveryLedger,
      },
    };
    expect(alertAfterClaim.deliveryLedger['b4-card-job-6']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      reason: 'card-cap',
    });
    expect(buildRecipientSections([alertAfterClaim], sourceJobs, NOW)[0].jobs).toHaveLength(4);
  });

  it('persists ambiguous separately and consults it on the next retry', () => {
    const sourceJob = job('b4-ambiguous-job', 'Acme', 'acme');
    const plan = planDeliveryWriteback(
      {},
      [sourceJob],
      'ambiguous',
      NOW,
      { provider: 'maileroo', messageId: 'fixture-accepted-ref' },
    );
    expect('sentJobIds' in plan).toBe(false);
    expect(plan.matchCountDelta).toBe(0);
    expect(plan.deliveryLedger['b4-ambiguous-job']).toMatchObject({
      state: DELIVERY_STATES.AMBIGUOUS,
      reason: 'provider-outcome-ambiguous',
    });
    expect(filterUnsentJobs(
      [sourceJob],
      {},
      NOW,
      DEDUP_WINDOW_MS,
      plan.deliveryLedger,
    )).toEqual([]);
  });
});

describe('B5 — provider acceptance requires an explicit acknowledgement', () => {
  const email = 'provider-fixture@example.invalid';

  it('does not treat HTTP 200 with an empty-body fallback id as accepted', () => {
    const explicit = { recipient: { email }, provider: 'maileroo', messageId: 'fixture-accepted-ref' };
    const emptyBodyFallback = { recipient: { email }, provider: 'maileroo', messageId: 'maileroo-123' };
    expect(hasExplicitProviderAcceptance(explicit)).toBe(true);
    expect(hasExplicitProviderAcceptance(emptyBodyFallback)).toBe(false);

    const accepted = classifyProviderOutcomes({ sent: [explicit], failed: [] });
    const ambiguous = classifyProviderOutcomes({ sent: [emptyBodyFallback], failed: [] });
    expect(accepted.sent).toHaveLength(1);
    expect(ambiguous.sent).toHaveLength(0);
    expect(ambiguous.failed[0]).toMatchObject({
      ambiguousDelivery: true,
      providerAcknowledgementMissing: true,
    });
    expect(deliveryOutcomeForEmail({ to: email }, accepted).outcome).toBe('accepted');
    expect(deliveryOutcomeForEmail({ to: email }, ambiguous).outcome).toBe('ambiguous');
  });
});

describe('B6 — the per-run cap leaves a durable, fair backlog', () => {
  it('defers the (PER_RUN_CAP + 1)th recipient and prioritises it on fresh work', () => {
    const alerts = Array.from({ length: PER_RUN_CAP + 1 }, (_, index) => {
      const suffix = String(index).padStart(3, '0');
      return alert(`b6-alert-${suffix}`, `fixture-company-${suffix}`, {
        email: `b6-recipient-${suffix}@example.invalid`,
      });
    });
    const jobs = alerts.map((item, index) => {
      const suffix = String(index).padStart(3, '0');
      return job(`b6-job-${suffix}`, `Fixture Company ${suffix}`, `fixture-company-${suffix}`);
    });
    const byRecipient = new Map(alerts.map((item) => [item.email, [item]]));
    const recipients = sortCompanyAlertRecipients(byRecipient);
    const selected = recipients.slice(0, PER_RUN_CAP);
    const deferredPlans = recipients.slice(PER_RUN_CAP).flatMap((recipient) => planDeferredDeliveryWrites(
      buildRecipientSections(byRecipient.get(recipient), jobs, NOW, DEDUP_WINDOW_MS, jobs),
      NOW,
      'per-run-cap',
    ));
    expect(selected).toHaveLength(PER_RUN_CAP);
    expect(deferredPlans).toHaveLength(1);
    expect(deferredPlans[0]).not.toHaveProperty('deliveryDeferredAttempts');

    const deferredAlert = alerts.at(-1)!;
    const deferred = { ...deferredAlert, deliveryLedger: deferredPlans[0].deliveryLedger };
    expect(hasDeferredCompanyAlertWork([deferred])).toBe(true);

    const freshJobs = jobs.slice(0, PER_RUN_CAP).map((item, index) => ({
      ...item,
      id: `b6-fresh-${String(index).padStart(3, '0')}`,
      firstSeenAt: new Date(NOW - 10 * 60 * 1000).toISOString(),
    }));
    const nextAlerts = [...alerts.slice(0, -1), deferred];
    const nextByRecipient = new Map(nextAlerts.map((item) => [item.email, [item]]));
    const nextRecipients = sortCompanyAlertRecipients(nextByRecipient);
    expect(nextRecipients[0]).toBe(deferred.email);
    expect(nextRecipients.slice(0, PER_RUN_CAP)).toContain(deferred.email);

    const recovered = buildRecipientSections(
      [deferred],
      freshJobs,
      NOW,
      DEDUP_WINDOW_MS,
      [...jobs, ...freshJobs],
    );
    expect(recovered).toHaveLength(1);
    expect(recovered[0].jobs.map((item) => item.id)).toContain('b6-job-300');
    expect(recovered[0].alert.deliveryLedger['b6-job-300']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      reason: 'per-run-cap',
    });
  });

  it('prioritises an alert-level defer even when its ledger has no job key', () => {
    const alertLevelDeferred = alert('b6-alert-level-sort', 'Acme', {
      deliveryDeferredAttempts: 1,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED,
      deliveryLedger: {},
      email: 'b6-deferred@example.invalid',
    });
    const fresh = alert('b6-fresh-sort', 'Acme', {
      email: 'b6-fresh@example.invalid',
    });
    const byRecipient = new Map([
      [fresh.email, [fresh]],
      [alertLevelDeferred.email, [alertLevelDeferred]],
    ]);

    expect(hasDeferredCompanyAlertWork([alertLevelDeferred])).toBe(true);
    expect(sortCompanyAlertRecipients(byRecipient)[0]).toBe(alertLevelDeferred.email);
  });

  it('keeps the alert-level reason and the highest per-job attempts when writes race', async () => {
    const sourceAlert = alert('b6-racing-writes', 'Acme');
    const sourceJob = job('b6-racing-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const [alertLevelWrite] = planDeferredDeliveryWrites(
      [{ alert: sourceAlert, jobs: [] }],
      NOW,
      'consent-lookup-failed',
    );
    const [throughputWrite] = planDeferredDeliveryWrites(
      [section],
      NOW + 1,
      'per-run-cap',
    );
    expect(throughputWrite.deliveryLedger['b6-racing-job']).not.toHaveProperty('attempts');

    const db = serializedDb({
      [sourceAlert.ref.path]: {
        ...sourceAlert,
        ref: undefined,
        deliveryLedger: {
          'b6-racing-job': {
            state: DELIVERY_STATES.DEFERRED,
            at: NOW,
            attempts: 2,
            reason: 'per-run-cap',
          },
        },
      },
    });
    await persistDeferredDeliveryWrites(db, [alertLevelWrite, throughputWrite], false);

    expect(db.docs.get(sourceAlert.ref.path)).toMatchObject({
      deliveryLastDeferredReason: 'consent-lookup-failed',
      deliveryLedger: {
        'b6-racing-job': {
          state: DELIVERY_STATES.DEFERRED,
          attempts: 2,
        },
      },
    });
  });

  it('keeps a terminal per-job defer when alert-level and throughput writes coalesce', async () => {
    const sourceAlert = alert('b6-terminal-coalescing', 'Acme', {
      deliveryDeferredAttempts: DEFERRED_MAX_ATTEMPTS - 1,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED,
    });
    const sourceJob = job('b6-terminal-coalescing-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const [alertLevelWrite] = planDeferredDeliveryWrites(
      [{ alert: sourceAlert, jobs: [sourceJob] }],
      NOW,
      'consent-lookup-failed',
    );
    const [throughputWrite] = planDeferredDeliveryWrites(
      [section],
      NOW + 1,
      'per-run-cap',
    );

    const db = serializedDb({
      [sourceAlert.ref.path]: {
        ...sourceAlert,
        ref: undefined,
        deliveryLedger: {},
      },
    });
    await persistDeferredDeliveryWrites(db, [alertLevelWrite, throughputWrite], false);

    expect(db.docs.get(sourceAlert.ref.path)).toMatchObject({
      deliveryLastDeferredReason: 'consent-lookup-failed',
      deliveryDeferredAttempts: DEFERRED_MAX_ATTEMPTS,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      deliveryLedger: {
        [sourceJob.id]: {
          state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
          attempts: DEFERRED_MAX_ATTEMPTS,
          reason: 'consent-lookup-failed',
        },
      },
    });
  });

  it('marks a per-job defer terminal when its attempts exceed the alert counter', () => {
    const sourceJob = job('b6-job-terminal-before-alert', 'Acme', 'acme');
    const sourceAlert = alert('b6-alert-job-terminal-before-alert', 'Acme', {
      deliveryDeferredAttempts: 1,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED,
      deliveryLedger: {
        [sourceJob.id]: {
          state: DELIVERY_STATES.FAILED,
          at: NOW,
          attempts: DEFERRED_MAX_ATTEMPTS - 1,
        },
      },
    });

    const [write] = planDeferredDeliveryWrites([{
      alert: sourceAlert,
      jobs: [sourceJob],
    }], NOW + 1, 'consent-lookup-failed');

    expect(write.deliveryDeferredAttempts).toBe(2);
    expect(write.deliveryDeferredState).toBe(DELIVERY_STATES.DEFERRED);
    expect(write.deliveryLedger[sourceJob.id]).toMatchObject({
      state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      attempts: DEFERRED_MAX_ATTEMPTS,
    });
  });

  it('keeps an already exhausted per-job defer terminal through a throughput cap', () => {
    const sourceJob = job('b6-throughput-after-terminal', 'Acme', 'acme');
    const sourceAlert = alert('b6-throughput-after-terminal', 'Acme', {
      deliveryLedger: {
        [sourceJob.id]: {
          state: DELIVERY_STATES.DEFERRED,
          at: NOW,
          attempts: DEFERRED_MAX_ATTEMPTS,
        },
      },
    });

    const [write] = planDeferredDeliveryWrites([{
      alert: sourceAlert,
      jobs: [sourceJob],
    }], NOW + 1, 'card-cap');

    expect(write.deliveryLedger[sourceJob.id]).toMatchObject({
      state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      attempts: DEFERRED_MAX_ATTEMPTS,
    });
  });

  it('does not consume the failure budget on repeated throughput deferrals', () => {
    const sourceAlert = alert('b6-throughput-budget', 'Acme');
    const sourceJob = job('b6-throughput-budget-job', 'Acme', 'acme');
    let persistedAlert = sourceAlert;

    for (let attempt = 1; attempt <= DEFERRED_MAX_ATTEMPTS + 1; attempt += 1) {
      const [write] = planDeferredDeliveryWrites([{
        alert: persistedAlert,
        jobs: [sourceJob],
      }], NOW + attempt, 'per-run-cap');
      expect(write.deliveryDeferredAttempts).toBeUndefined();
      expect(write.deliveryLedger[sourceJob.id]).toMatchObject({
        state: DELIVERY_STATES.DEFERRED,
      });
      persistedAlert = {
        ...persistedAlert,
        deliveryLedger: write.deliveryLedger,
      };
    }

    expect(hasDeferredCompanyAlertWork([persistedAlert])).toBe(true);
  });

  it('preserves failure attempts through a capacity defer before the next failure', () => {
    const sourceJob = job('b6-capacity-then-failure-job', 'Acme', 'acme');
    const sourceAlert = alert('b6-capacity-then-failure', 'Acme', {
      deliveryLedger: {
        [sourceJob.id]: {
          state: DELIVERY_STATES.FAILED,
          at: NOW,
          attempts: 1,
        },
      },
    });
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const [capacityWrite] = planDeferredDeliveryWrites([section], NOW + 1, 'per-run-cap');

    expect(capacityWrite).not.toHaveProperty('deliveryDeferredAttempts');
    expect(capacityWrite.deliveryLedger[sourceJob.id]).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      attempts: 1,
    });

    const [failureWrite] = planDeferredDeliveryWrites([{
      alert: { ...sourceAlert, deliveryLedger: capacityWrite.deliveryLedger },
      jobs: [sourceJob],
    }], NOW + 2, 'consent-lookup-failed');

    expect(failureWrite).toMatchObject({
      deliveryDeferredAttempts: 1,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED,
    });
    expect(failureWrite.deliveryLedger[sourceJob.id]).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      attempts: 2,
    });
  });

  it.each([DELIVERY_STATES.CLAIMED, DELIVERY_STATES.FAILED])(
    'increments a failure deferral from a prior %s entry',
    (priorState) => {
      const sourceJob = job(`b6-failure-after-${priorState}`, 'Acme', 'acme');
      const sourceAlert = alert(`b6-failure-after-${priorState}`, 'Acme', {
        deliveryLedger: {
          [sourceJob.id]: {
            state: priorState,
            at: NOW,
            attempts: 2,
          },
        },
      });

      const [write] = planDeferredDeliveryWrites([{
        alert: sourceAlert,
        jobs: [sourceJob],
      }], NOW + 1, 'consent-lookup-failed');

      expect(write.deliveryLedger[sourceJob.id]).toMatchObject({
        state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
        attempts: 3,
      });
    },
  );

  it('coalesces the maximum per-job attempt regardless of write order', () => {
    const sourceAlert = alert('b6-coalesce-order', 'Acme');
    const sourceJob = job('b6-coalesce-order-job', 'Acme', 'acme');
    const writes = [
      {
        ref: sourceAlert.ref,
        deliveryLedger: {
          [sourceJob.id]: {
            state: DELIVERY_STATES.DEFERRED,
            at: NOW,
            attempts: 2,
          },
        },
        reason: 'consent-lookup-failed',
        at: NOW,
      },
      {
        ref: sourceAlert.ref,
        deliveryLedger: {
          [sourceJob.id]: {
            state: DELIVERY_STATES.DEFERRED,
            at: NOW + 1,
            attempts: 3,
          },
        },
        reason: 'consent-lookup-failed',
        at: NOW + 1,
      },
    ];

    for (const order of [writes, [...writes].reverse()]) {
      expect(coalesceDeliveryWrites(order)[0].deliveryLedger[sourceJob.id].attempts).toBe(3);
    }
  });

  it('counts repeated deferrals per alert, not per job key', () => {
    const sourceAlert = alert('b6-alert-attempts', 'Acme');
    let persistedAlert = sourceAlert;

    for (let attempt = 1; attempt <= DEFERRED_MAX_ATTEMPTS; attempt += 1) {
      const sourceJob = job(`b6-alert-attempt-job-${attempt}`, 'Acme', 'acme');
      const [write] = planDeferredDeliveryWrites([{
        alert: persistedAlert,
        jobs: [sourceJob],
      }], NOW + attempt, 'consent-lookup-failed');
      persistedAlert = {
        ...persistedAlert,
        deliveryLedger: write.deliveryLedger,
        deliveryDeferredAttempts: write.deliveryDeferredAttempts,
        deliveryDeferredState: write.deliveryDeferredState,
      };
    }

    expect(persistedAlert.deliveryDeferredAttempts).toBe(DEFERRED_MAX_ATTEMPTS);
    expect(persistedAlert.deliveryDeferredState).toBe(DELIVERY_STATES.DEFERRED_EXHAUSTED);
  });

  it('persists repeated deferrals even when no job key is available', () => {
    const sourceAlert = alert('b6-alert-without-job', 'Acme');
    let persistedAlert = sourceAlert;

    for (let attempt = 1; attempt <= DEFERRED_MAX_ATTEMPTS; attempt += 1) {
      const [write] = planDeferredDeliveryWrites([{
        alert: persistedAlert,
        jobs: [],
      }], NOW + attempt, 'consent-lookup-failed');
      persistedAlert = {
        ...persistedAlert,
        deliveryLedger: write.deliveryLedger,
        deliveryDeferredAttempts: write.deliveryDeferredAttempts,
        deliveryDeferredState: write.deliveryDeferredState,
      };
    }

    expect(persistedAlert.deliveryDeferredAttempts).toBe(DEFERRED_MAX_ATTEMPTS);
    expect(persistedAlert.deliveryDeferredState).toBe(DELIVERY_STATES.DEFERRED_EXHAUSTED);
    expect(persistedAlert.deliveryLedger).toEqual({});
    expect(hasDeferredCompanyAlertWork([persistedAlert])).toBe(false);
    expect(buildRecipientSections(
      [persistedAlert],
      [],
      NOW,
      DEDUP_WINDOW_MS,
      [job('b6-alert-without-job-recovery', 'Acme', 'acme')],
    )).toEqual([]);
  });

  it('does not bulk-exhaust older ledger entries when the alert counter reaches its limit', () => {
    const sourceAlert = alert('b6-alert-terminal-scope', 'Acme', {
      deliveryDeferredAttempts: DEFERRED_MAX_ATTEMPTS - 1,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED,
      deliveryLedger: {
        'b6-old-job-1': { state: DELIVERY_STATES.DEFERRED, at: NOW, attempts: 1 },
        'b6-old-job-2': { state: DELIVERY_STATES.DEFERRED, at: NOW, attempts: 2 },
      },
    });
    const [write] = planDeferredDeliveryWrites([{
      alert: sourceAlert,
      jobs: [job('b6-new-job', 'Acme', 'acme')],
    }], NOW + 1, 'consent-lookup-failed');

    expect(write.deliveryDeferredState).toBe(DELIVERY_STATES.DEFERRED_EXHAUSTED);
    expect(write.deliveryLedger['b6-new-job']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      attempts: DEFERRED_MAX_ATTEMPTS,
    });
    expect(write.deliveryLedger['b6-old-job-1']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      attempts: 1,
    });
    expect(write.deliveryLedger['b6-old-job-2']).toMatchObject({
      state: DELIVERY_STATES.DEFERRED,
      attempts: 2,
    });
  });

  it('resets the alert-level defer state after an accepted delivery', async () => {
    const sourceAlert = alert('b6-reset-after-accepted', 'Acme', {
      deliveryDeferredAttempts: DEFERRED_MAX_ATTEMPTS,
      deliveryDeferredState: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      deliveryLastDeferredReason: NEWSLETTER_CONSENT_STATUS_UNKNOWN,
    });
    const sourceJob = job('b6-reset-after-accepted-job', 'Acme', 'acme');
    const db = serializedDb({
      [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined },
    });

    expect(await finalizeRecipientDelivery(
      db,
      [{ ref: sourceAlert.ref, sentJobs: [sourceJob] }],
      'accepted',
      NOW,
    )).toBe(1);
    expect(db.docs.get(sourceAlert.ref.path)).toMatchObject({
      deliveryDeferredAttempts: 0,
      deliveryDeferredState: null,
      deliveryLastDeferredReason: null,
      deliveryLastDeferredAt: null,
    });
  });

  it('terminates a deferred job after bounded attempts and never requeues it', () => {
    const sourceAlert = alert('b6-exhausted', 'Acme');
    const sourceJob = job('b6-exhausted-job', 'Acme', 'acme');
    let ledger = {};
    let persistedAlert = sourceAlert;

    for (let attempt = 1; attempt <= DEFERRED_MAX_ATTEMPTS; attempt += 1) {
      const [write] = planDeferredDeliveryWrites([{
        alert: persistedAlert,
        jobs: [sourceJob],
      }], NOW + attempt, 'consent-lookup-failed');
      ledger = write.deliveryLedger;
      persistedAlert = {
        ...persistedAlert,
        deliveryLedger: ledger,
        deliveryDeferredAttempts: write.deliveryDeferredAttempts,
        deliveryDeferredState: write.deliveryDeferredState,
      };
      expect(ledger[sourceJob.id].attempts).toBe(attempt);
    }

    expect(ledger[sourceJob.id]).toMatchObject({
      state: DELIVERY_STATES.DEFERRED_EXHAUSTED,
      attempts: DEFERRED_MAX_ATTEMPTS,
    });
    expect(ledger[sourceJob.id].state).not.toBe('accepted');
    expect(ledger[sourceJob.id].state).not.toBe(DELIVERY_STATES.FAILED);
    expect(hasDeferredCompanyAlertWork([{ ...sourceAlert, deliveryLedger: ledger }])).toBe(false);
    expect(filterUnsentJobs(
      [sourceJob],
      {},
      NOW,
      DEDUP_WINDOW_MS,
      ledger,
    )).toEqual([]);
    expect(buildRecipientSections(
      [{ ...sourceAlert, deliveryLedger: ledger }],
      [],
      NOW,
      DEDUP_WINDOW_MS,
      [sourceJob],
    )).toEqual([]);
  });
});


/** Firestore double for the consent lookup: records every document asked for. */
function consentDb(docsByPath: Record<string, Record<string, unknown> | undefined>, { failLookup = false } = {}) {
  const requested: string[] = [];
  const db = {
    requested,
    collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}` }) }),
    getAll: vi.fn(async (...refs: Array<{ path: string }>) => {
      if (failLookup) throw new Error('UNAVAILABLE: simulated outage');
      return refs.map((r) => {
        requested.push(r.path);
        const data = docsByPath[r.path];
        return { exists: Boolean(data), data: () => data };
      });
    }),
  };
  return db as any;
}

describe('B3 — consent is read only after planning, for recipients with something to send (perf-plan email senders)', () => {
  const sendableConsent = (email: string) => ({
    [`job_alert_subscribers/${email}`]: { active: true },
    [`newsletter_subscribers/${email}`]: { status: 'active' },
  });

  it('a recipient with no section costs zero consent reads', async () => {
    const quiet = alert('b3-quiet', 'Acme');
    const db = consentDb({});
    // No job of the followed employer: nothing to plan for this recipient.
    const out = await resolveSendableRecipients(db, [quiet], {
      newJobs: [job('other', 'Zeta', 'zeta')], allJobs: [job('other', 'Zeta', 'zeta')], now: NOW,
    });
    expect(db.getAll).not.toHaveBeenCalled();
    expect(out.consentCandidates).toEqual([]);
    expect(out.recipients).toEqual([]);
    expect(out.deferredDeliveryWrites).toEqual([]);
  });

  it('looks up only the recipients that have a section (2 documents each)', async () => {
    const withJob = alert('b3-with-job', 'Acme');
    const quiet = alert('b3-quiet-2', 'Zeta');
    const acmeJob = job('b3-acme-job', 'Acme', 'acme');
    const db = consentDb(sendableConsent(withJob.email));
    const out = await resolveSendableRecipients(db, [withJob, quiet], { newJobs: [acmeJob], allJobs: [acmeJob], now: NOW });
    expect(db.requested.sort()).toEqual([
      `job_alert_subscribers/${withJob.email}`,
      `newsletter_subscribers/${withJob.email}`,
    ].sort());
    expect(out.recipients).toEqual([withJob.email]);
    expect(out.plannedByRecipient.get(withJob.email)?.[0].jobs.map((j: any) => j.id)).toEqual(['b3-acme-job']);
  });

  it('names the recipients who turned autologin off, so no code is minted for them', async () => {
    const off = alert('autologin-off', 'Acme');
    const acmeJob = job('autologin-off-job', 'Acme', 'acme');
    const docs = sendableConsent(off.email) as Record<string, Record<string, unknown>>;
    const key = `newsletter_subscribers/${off.email}`;
    docs[key] = { ...docs[key], autologin_enabled: false };
    const out = await resolveSendableRecipients(consentDb(docs), [off], { newJobs: [acmeJob], allJobs: [acmeJob], now: NOW });
    expect([...out.autologinDisabled]).toEqual([off.email]);
    const sender = fs.readFileSync(nodePath.join(__dirname, '..', 'scripts', 'send-company-alerts.mjs'), 'utf8');
    expect(sender).toContain('const autologinCode = autologinDisabled.has(recipient) ? null : generateAutologinCode(recipient);');
  });

  it('a denied consent never reaches the claim: the recipient is not sendable', async () => {
    const denied = alert('b3-denied', 'Acme');
    const acmeJob = job('b3-denied-job', 'Acme', 'acme');
    const db = consentDb({
      [`job_alert_subscribers/${denied.email}`]: { active: false },
      [`newsletter_subscribers/${denied.email}`]: { status: 'active' },
    });
    const out = await resolveSendableRecipients(db, [denied], { newJobs: [acmeJob], allJobs: [acmeJob], now: NOW });
    expect(out.recipients).toEqual([]);
    expect(out.alertsByRecipient.size).toBe(0);
    expect(out.suppressionCounts).toEqual({ suppress: 1, defer: 0 });
    expect(out.deferredDeliveryWrites).toEqual([]);
  });

  it('a failed consent lookup is fail-closed and persisted as a retryable deferral', async () => {
    const unknown = alert('b3-outage', 'Acme');
    const acmeJob = job('b3-outage-job', 'Acme', 'acme');
    const db = consentDb({}, { failLookup: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const out = await resolveSendableRecipients(db, [unknown], { newJobs: [acmeJob], allJobs: [acmeJob], now: NOW });
      expect(out.recipients).toEqual([]);
      expect(out.suppressionCounts).toEqual({ suppress: 0, defer: 1 });
      expect(out.deferredDeliveryWrites).toHaveLength(1);
      expect(out.deferredDeliveryWrites[0]).toMatchObject({ reason: 'suppression-lookup-failed', deliveryDeferredAttempts: 1 });
    } finally { warn.mockRestore(); }
  });

  it('a missing consent document defers (never sends) and a present one sends', async () => {
    const a = alert('b3-missing', 'Acme');
    const acmeJob = job('b3-missing-job', 'Acme', 'acme');
    const out = await resolveSendableRecipients(consentDb({}), [a], { newJobs: [acmeJob], allJobs: [acmeJob], now: NOW });
    expect(out.recipients).toEqual([]);
    expect(out.deferredDeliveryWrites[0]).toMatchObject({ reason: 'consent-document-missing' });
  });
});

describe('B3 — an unchanged deferral is not written again (perf-plan email senders)', () => {
  const capLedgerAlert = (extra: Record<string, unknown> = {}) => alert('b3-noop', 'Acme', {
    deliveryLastDeferredReason: 'per-run-cap',
    deliveryLastDeferredAt: NOW - 3_600_000,
    hasDeferredCompanyAlertWork: true,
    deliveryLedger: {
      'b3-noop-job': { state: DELIVERY_STATES.DEFERRED, at: NOW - 3_600_000, reason: 'per-run-cap' },
    },
    ...extra,
  });

  it('re-deferring the same job for the same reason writes nothing (0 transactions)', async () => {
    const sourceAlert = capLedgerAlert();
    const sourceJob = job('b3-noop-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const writes = planDeferredDeliveryWrites([section], NOW, 'per-run-cap');
    expect(isNoOpDeferredWrite(writes[0])).toBe(true);

    const db = serializedDb({ [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined } });
    const spy = vi.spyOn(db, 'runTransaction');
    const before = companyAlertMetrics.snapshot().counters.deferredWritesSkippedNoop || 0;
    const persisted = await persistDeferredDeliveryWrites(db, writes, false);
    expect(persisted).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    expect(companyAlertMetrics.snapshot().counters.deferredWritesSkippedNoop).toBe(before + 1);
  });

  it('the first deferral of a job persists exactly one alert write', async () => {
    const sourceAlert = alert('b3-first', 'Acme');
    const sourceJob = job('b3-first-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const writes = planDeferredDeliveryWrites([section], NOW, 'per-run-cap');
    expect(isNoOpDeferredWrite(writes[0])).toBe(false);

    const db = serializedDb({ [sourceAlert.ref.path]: { ...sourceAlert, ref: undefined } });
    const spy = vi.spyOn(db, 'runTransaction');
    expect(await persistDeferredDeliveryWrites(db, writes, false)).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(db.docs.get(sourceAlert.ref.path)).toMatchObject({
      deliveryLastDeferredReason: 'per-run-cap',
      hasDeferredCompanyAlertWork: true,
      deliveryLedger: { 'b3-first-job': { state: DELIVERY_STATES.DEFERRED, reason: 'per-run-cap' } },
    });
  });

  it('a new reason, a new job, or a consumed attempt still persists', async () => {
    const sourceAlert = capLedgerAlert();
    const sourceJob = job('b3-noop-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    // Another reason for the same job.
    expect(isNoOpDeferredWrite(planDeferredDeliveryWrites([section], NOW, 'card-cap')[0])).toBe(false);
    // An alert-level (consent) deferral consumes an attempt: a state change.
    expect(isNoOpDeferredWrite(planDeferredDeliveryWrites([section], NOW, 'consent-lookup-failed')[0])).toBe(false);
    // A job the ledger has not seen yet.
    const other = job('b3-other-job', 'Acme', 'acme');
    const wider = buildRecipientSections([sourceAlert], [sourceJob, other], NOW)[0];
    expect(isNoOpDeferredWrite(planDeferredDeliveryWrites([wider], NOW, 'per-run-cap')[0])).toBe(false);
    // A flag that was never stored must be written once so the backlog index sees it.
    const unflagged = capLedgerAlert({ hasDeferredCompanyAlertWork: undefined });
    const s2 = buildRecipientSections([unflagged], [sourceJob], NOW)[0];
    expect(isNoOpDeferredWrite(planDeferredDeliveryWrites([s2], NOW, 'per-run-cap')[0])).toBe(false);
  });

  it('a write without a baseline is never treated as a no-op', () => {
    expect(isNoOpDeferredWrite({ ref: ref('x/y'), deliveryLedger: {}, reason: 'per-run-cap', at: NOW })).toBe(false);
    expect(isNoOpDeferredWrite(null)).toBe(false);
  });

  it('the dry run reports only the writes that would change something', async () => {
    const sourceAlert = capLedgerAlert();
    const sourceJob = job('b3-noop-job', 'Acme', 'acme');
    const section = buildRecipientSections([sourceAlert], [sourceJob], NOW)[0];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const count = await persistDeferredDeliveryWrites(null, planDeferredDeliveryWrites([section], NOW, 'per-run-cap'), true);
      expect(count).toBe(0);
      expect(log.mock.calls.flat().join('\n')).not.toContain('would be persisted');
    } finally { log.mockRestore(); }
  });
});
