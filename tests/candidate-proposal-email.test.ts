import { expect, it, vi } from 'vitest';
import { buildCandidateProposalEmail, sendCandidateProposalEmail, setCandidateProposalEmail, unsubscribeCandidateProposalEmail } from '../functions/src/candidateProposalEmail.js';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';

it.each([
  ['it', '/profilo/', 'Apri la proposta'],
  ['en', '/en/profile/', 'Open the proposal'],
  ['de', '/de/profil/', 'Vorschlag öffnen'],
  ['fr', '/fr/profil/', 'Ouvrir la proposition'],
])('renders the branded card and the private profile link in %s', (locale, path, action) => {
  const proposalId = 'ae68b6c7-51db-44cf-8467-b83ba63e0d25';
  const jobUrl = 'https://example.test/employer/';
  const unsubscribeUrl = 'https://example.test/candidate-unsubscribe/?token=test';
  const email = buildCandidateProposalEmail({
    locale, unsubscribeUrl,
    proposal: {
      proposalId, jobUrl, title: 'Developer <Senior>', company: 'R&D', location: 'Lugano',
      reasonDetails: [{ key: 'cvSkills', terms: ['TypeScript <advanced>'] }],
    },
  });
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

it('reserves one send per local day, honors global suppression and supports one-click opt-out', async () => {
  const userId = 'test-user';
  const email = 'candidate@example.test';
  const scheduledAt = Date.parse('2026-07-08T16:00:00+02:00');
  const proposal = { proposalId: 'test-proposal', title: 'Developer', company: 'Test employer', reasons: ['TypeScript'], verifiedAt: scheduledAt };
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
  const send = vi.fn(async (_items, options) => {
    expect(await options.beforeProviderAttempt()).toBe(true);
    return { sent: [{}] };
  });
  const input = {
    db, userId, proposal, scheduledAt, getUser, send, now: () => scheduledAt,
    configure: async () => {}, unsubscribeBase: 'https://example.test/unsubscribe/',
  };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  await expect(setCandidateProposalEmail({ db, userId, enabled: true, locale: 'en', getUser })).resolves.toEqual({ enabled: true });
  records['newsletter_subscribers/' + email] = { status: 'bounced' };
  expect(await sendCandidateProposalEmail(input)).toBe(false);
  delete records['newsletter_subscribers/' + email];

  send.mockImplementationOnce(async () => ({ sent: [], failed: [{}] }));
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
