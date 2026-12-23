import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { buildCandidateProposalEmail, sendCandidateProposalEmail, setCandidateProposalEmail, unsubscribeCandidateProposalEmail } from '../functions/src/candidateProposalEmail.js';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';

it.each([
  ['it', '/cerca-lavoro-vaud/developer/', 'Apri la proposta'],
  ['en', '/en/find-jobs-vaud/developer/', 'Open the proposal'],
  ['de', '/de/jobs-in-der-waadt/entwickler/', 'Vorschlag öffnen'],
  ['fr', '/fr/chercher-emploi-vaud/developpeur/', 'Ouvrir la proposition'],
])('renders the branded card and the localized job-detail link in %s', (locale, path, action) => {
  const proposalId = 'ae68b6c7-51db-44cf-8467-b83ba63e0d25';
  const jobUrl = 'https://example.test/employer/';
  const unsubscribeUrl = 'https://example.test/candidate-unsubscribe/?token=test';
  const email = buildCandidateProposalEmail({
    locale, listingPath: path, unsubscribeUrl,
    proposal: {
      proposalId, jobUrl, title: 'Developer <Senior>', company: 'R&D', location: 'Lugano',
      reasonDetails: [{ key: 'cvSkills', terms: ['TypeScript <advanced>'] }],
    },
  })!;
  const href = `https://frontaliereticino.ch${path}?candidate_proposal=${proposalId}#candidate-application-proposal`;

  expect(email.html).toContain(`<!DOCTYPE html><html lang="${locale}">`);
  expect(email.html).toContain('Frontaliere Ticino');
  expect(email.html).toContain('Developer &lt;Senior&gt;');
  expect(email.html).toContain('TypeScript &lt;advanced&gt;');
  expect(email.html.split(`href="${href}"`).length - 1).toBe(2);
  expect(email.html).not.toContain(jobUrl);
  expect(email.text).toContain(`${action}: ${href}`);
  expect(email.text).not.toContain(jobUrl);
  expect(email.headers['List-Unsubscribe']).toBe(`<${unsubscribeUrl}>`);
});

const autologin = { email: 'candidate@example.test', autologinCode: 'code-1' };

it('signs every job link for the recipient and leaves the unsubscribe link alone', () => {
  const unsubscribeUrl = 'https://example.test/candidate-unsubscribe/?token=test';
  const email = buildCandidateProposalEmail({
    locale: 'it', listingPath: '/cerca-lavoro-vaud/developer/', unsubscribeUrl, autologin,
    proposal: { proposalId: 'ae68b6c7-51db-44cf-8467-b83ba63e0d25', title: 'Developer' },
  })!;
  const links = [...email.html.matchAll(/href="(https:\/\/frontaliereticino\.ch\/cerca-lavoro-vaud[^"]+)"/g)]
    .map((match) => new URL(match[1].replace(/&amp;/g, '&')));
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link.searchParams.get('ac')).toBe('code-1');
    expect(link.searchParams.get('candidate_proposal')).toBeTruthy();
    expect(link.hash).toBe('#candidate-application-proposal');
  }
  expect(email.text).toContain('ac=code-1');
  expect(email.html).toContain(`href="${unsubscribeUrl}"`);
});

it.each([null, 'https://example.test/job/', '//example.test/job/', '/en/find-jobs-vaud/developer/', '/cerca-lavoro-vaud/developer/?x=1'])(
  'suppresses email when the Italian listing path is unavailable or unsafe (%s)',
  listingPath => {
    expect(buildCandidateProposalEmail({
      locale: 'it', listingPath,
      proposal: { proposalId: 'ae68b6c7-51db-44cf-8467-b83ba63e0d25' },
      unsubscribeUrl: 'https://example.test/candidate-unsubscribe/',
    })).toBeNull();
  },
);

it('reserves one send per local day, honors global suppression and supports one-click opt-out', async () => {
  const userId = 'test-user';
  const email = 'candidate@example.test';
  const scheduledAt = Date.parse('2026-07-08T16:00:00+02:00');
  const proposal = { proposalId: 'ae68b6c7-51db-44cf-8467-b83ba63e0d25', jobId: 'developer', title: 'Developer', company: 'Test employer', reasons: ['TypeScript'], verifiedAt: scheduledAt };
  const profile: Record<string, any> = {
    userId, currentApplicationProposal: proposal,
    applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: scheduledAt },
  };
  const records: Record<string, Record<string, any>> = { ['user_cv_profiles/' + userId]: profile };
  type Ref = { path: string };
  let lastTransaction = Promise.resolve();
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ path: name + '/' + id }),
      where: (_key: string, _operator: string, value: string) => ({
        limit: () => ({ get: async () => ({
          docs: profile.proposalEmail.unsubscribeHashes.includes(value) ? [{ ref: { path: 'user_cv_profiles/' + userId } }] : [],
        }) }),
      }),
    }),
    runTransaction: <T>(run: (tx: any) => Promise<T>) => {
      const next = lastTransaction.then(() => run({
        get: async (ref: Ref) => ({ data: () => records[ref.path] }),
        update: (ref: Ref, changes: Record<string, any>) => {
          for (const [key, value] of Object.entries(changes)) {
            const [field, child] = key.split('.');
            if (child) records[ref.path][field][child] = value;
            else records[ref.path][field] = value;
          }
        },
      }));
      lastTransaction = next.then(() => undefined, () => undefined);
      return next;
    },
  };
  const getUser = async () => ({ email, emailVerified: true });
  const resolveAutologin = vi.fn(async () => autologin);
  const send = vi.fn(async (_items, options) => {
    expect(await options.beforeProviderAttempt()).toBe(true);
    return { sent: [{}] };
  });
  const input = {
    db, userId, proposal, scheduledAt, getUser, send, now: () => scheduledAt,
    configure: async () => {}, unsubscribeBase: 'https://example.test/unsubscribe/',
    readJobPath: async () => '/en/find-jobs-vaud/developer/',
    resolveAutologin,
  };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  await expect(setCandidateProposalEmail({ db, userId, enabled: true, locale: 'en', getUser })).resolves.toEqual({ enabled: true });
  records['newsletter_subscribers/' + email] = { status: 'bounced' };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  delete records['newsletter_subscribers/' + email];

  const newsletterPath = 'newsletter_subscribers/' + email;
  const alertPath = 'job_alert_subscribers/' + email;
  records[newsletterPath] = { last_sent_at: new Date(scheduledAt - 35 * 3_600_000).toISOString() };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  records[newsletterPath] = { last_sent_at: new Date(scheduledAt - 36 * 3_600_000).toISOString() };
  records[alertPath] = { last_sent_at: { toMillis: () => scheduledAt - 3_600_000 } };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  expect(profile.proposalEmailLastClaim).toBeUndefined();
  delete records[alertPath];

  expect(await sendCandidateProposalEmail({ ...input, readJobPath: async () => null })).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(profile.emailedApplicationProposals[proposal.proposalId]).toBeUndefined();

  send.mockImplementationOnce(async (_items, options) => {
    records[alertPath] = { last_sent_at: scheduledAt };
    expect(await options.beforeProviderAttempt()).toBe(false);
    delete records[alertPath];
    return { sent: [], failed: [{}] };
  });
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  expect(profile.proposalEmailLastClaim.status).toBe('failed');
  expect(profile.emailedApplicationProposals[proposal.proposalId]).toBeUndefined();
  const retryAt = scheduledAt + 86_400_000;
  const retry = { ...input, scheduledAt: retryAt, now: () => retryAt };
  expect(await Promise.all([sendCandidateProposalEmail(retry), sendCandidateProposalEmail(retry)])).toEqual([true, false]);
  expect(send).toHaveBeenCalledTimes(2);
  const [items] = send.mock.calls[1];
  const headers = items[0].payload.headers;
  const link = new URL(headers['List-Unsubscribe'].slice(1, -1));
  expect(link.href).not.toContain(email);
  expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  const token = link.searchParams.get('token')!;
  await unsubscribeCandidateProposalEmail({ db, method: 'GET', token, locale: 'en' });
  expect(profile.proposalEmail.enabled).toBe(true);
  await unsubscribeCandidateProposalEmail({ db, method: 'POST', token, locale: 'en' });
  await unsubscribeCandidateProposalEmail({ db, method: 'POST', token, locale: 'en' });
  expect(profile.proposalEmail.enabled).toBe(false);
});

it.each([[true, 'code-1'], [false, null]])('mints for the sent proposal only when autologin is on (%s)', async (enabled, code) => {
  const userId = 'test-user';
  const email = 'candidate@example.test';
  const scheduledAt = Date.parse('2026-07-08T16:00:00+02:00');
  const proposal = { proposalId: 'ae68b6c7-51db-44cf-8467-b83ba63e0d25', jobId: 'developer', title: 'Developer', company: 'Test employer', reasons: ['TypeScript'], verifiedAt: scheduledAt };
  const records: Record<string, Record<string, any>> = {
    ['user_cv_profiles/' + userId]: {
      userId, currentApplicationProposal: proposal,
      applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: scheduledAt },
      proposalEmail: { enabled: true, locale: 'it', addressHash: createHash('sha256').update(email).digest('hex') },
    },
    ['newsletter_subscribers/' + email]: { autologin_enabled: enabled },
  };
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ({ path: name + '/' + id }) }),
    runTransaction: async (run: (tx: any) => Promise<unknown>) => run({
      get: async (ref: { path: string }) => ({ data: () => records[ref.path] }),
      update: () => {},
    }),
  };
  const resolveAutologin = vi.fn(async () => autologin);
  const send = vi.fn(async (_items: any[]) => ({ sent: [{}] }));

  await sendCandidateProposalEmail({
    db, userId, proposal, scheduledAt, send, resolveAutologin, now: () => scheduledAt,
    getUser: async () => ({ email, emailVerified: true }), configure: async () => {},
    unsubscribeBase: 'https://example.test/unsubscribe/', readJobPath: async () => '/cerca-lavoro-vaud/developer/',
  });

  const html = (send.mock.calls[0][0][0] as any).payload.html as string;
  expect(new URL(html.match(/href="(https:\/\/frontaliereticino\.ch\/cerca-lavoro-vaud[^"]+)"/)![1].replace(/&amp;/g, '&')).searchParams.get('ac')).toBe(code);
  expect(resolveAutologin).toHaveBeenCalledTimes(enabled ? 1 : 0);
});
