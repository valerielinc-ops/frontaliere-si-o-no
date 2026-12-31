/**
 * The employer's spontaneous-application channel on the page of an ad that is no longer open. The URLs
 * are invented. The ad stays closed, the channel is no vacancy, and nothing of it shows above the auth gate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ flag: 'on' as string }));

vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  signInWithLinkedIn: vi.fn().mockResolvedValue(undefined),
  saveAuthJobContext: vi.fn(),
}));
vi.mock(import('@/services/firebase'), async (importOriginal) => ({
  ...(await importOriginal()),
  getPublicConfigValue: vi.fn(async () => mocks.flag),
}));

import JobExpiredView from '@/components/community/JobExpiredView';
import JobOrphanView from '@/components/community/JobOrphanView';
import type { ExpiredJob } from '@/hooks/useExpiredJob';
import { resetSpontaneousChannelsRequest } from '@/services/spontaneousApplications';
import { spontaneousJobId } from '../../../functions/src/lib/spontaneousChannelId.js';
import { muteLateActWarnings } from '../../helpers/muteLateActWarnings';

muteLateActWarnings();

const recent = () => new Date(Date.now() - 3 * 86_400_000).toISOString();
const channel = {
  id: spontaneousJobId('clinica-demo'), company: 'Clinica Demo', companyKey: 'clinica-demo',
  url: 'https://clinica-demo.example/candidature-spontanee/', canton: 'TI', location: 'Bellinzona', titleLang: 'it',
  evidence: 'feed', lastSeenAt: recent(), lastVerifiedAt: recent(),
};
// The view recognises this employer in an address; the URL of its channel is invented.
const hospital = {
  ...channel, id: spontaneousJobId('ospedale-demo'), company: 'EOC – Ente Ospedaliero Cantonale',
  companyKey: 'eoc-ente-ospedaliero-cantonale', url: 'https://ospedale-demo.example/candidature-spontanee/', listing: true,
};
const closedAd: ExpiredJob = {
  slug: 'aiuto-cucina-clinica-demo-bellinzona', title: 'Aiuto cucina', titleByLocale: { it: 'Aiuto cucina' },
  company: 'Clinica Demo', companyKey: 'clinica-demo', location: 'Bellinzona', canton: 'TI',
  descriptionByLocale: { it: '<p>Preparazione dei pasti.</p>' }, expiredAt: recent(),
};
const card = () => screen.findByTestId('spontaneous-application-card', undefined, { timeout: 20_000 });
const officialLink = (element: HTMLElement) => element.querySelector(`a[href="${channel.url}"]`);
/** Long enough for the lazy section to load and find no channel. */
const settle = () => act(async () => {
  await import('@/components/community/SpontaneousChannelsSection');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

beforeEach(() => {
  mocks.flag = 'on';
  resetSpontaneousChannelsRequest();
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).includes('spontaneous-channels.json')
    ? { ok: true, json: async () => ({ version: 1, count: 2, channels: [channel, hospital] }) }
    : { ok: false, status: 404, json: async () => null, text: async () => '' })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('closed ad: the employer\'s spontaneous application', () => {
  it('signed in: the official link is there, and the ad is still declared closed', async () => {
    const { container } = render(<JobExpiredView job={closedAd} hasAccess />);
    const shown = await card();
    expect(officialLink(shown)).not.toBeNull();
    expect(shown.querySelector('button')).not.toBeNull();
    expect(screen.getByText(/non è più attiva/i)).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('JobPosting');
    expect(container.querySelector('[itemtype]')).toBeNull();
  });

  it('logged out: it comes after the gate, which still does not say the ad is closed', async () => {
    const { container } = render(<JobExpiredView job={closedAd} hasAccess={false} />);
    const shown = await card();
    expect(officialLink(shown)).not.toBeNull();
    const gate = container.querySelector('#job-auth-gate')!;
    expect(gate.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.textContent).not.toMatch(/non è più attiva/i);
    expect(container.innerHTML).not.toContain('JobPosting');
  });

  it('never shows the channel of another employer that shares the crawler key', async () => {
    render(<JobExpiredView job={{ ...closedAd, company: 'Residenza Prova' }} hasAccess />);
    await settle();
    expect(screen.queryByTestId('spontaneous-application-card')).toBeNull();
  });

  it('shows nothing with the switch off', async () => {
    mocks.flag = 'off';
    render(<JobExpiredView job={closedAd} hasAccess />);
    await settle();
    expect(screen.queryByTestId('spontaneous-application-card')).toBeNull();
  });

  it('ad with no record: only for the employer an open vacancy names', async () => {
    const slug = 'collaboratore-ristorazione-eoc-ente-ospedaliero-cantonale-bellinzona';
    const named = {
      slug: 'infermiere-eoc', title: 'Infermiere', company: hospital.company, companyKey: hospital.companyKey,
      location: 'Bellinzona', canton: 'TI',
    };
    const { container, unmount } = render(<JobOrphanView slug={slug} canton="TI" hasAccess={false} activeJobs={[named]} />);
    const shown = await card();
    expect(shown.getAttribute('data-channel-id')).toBe(hospital.id);
    // Its channel opens a list of roles: the official link, and no paid application.
    expect(shown.querySelector(`a[href="${hospital.url}"]`)).not.toBeNull();
    expect(shown.querySelector('button')).toBeNull();
    const gate = container.querySelector('#job-auth-gate')!;
    expect(gate.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    render(<JobOrphanView slug={slug} canton="TI" hasAccess={false} activeJobs={[]} />);
    await settle();
    expect(screen.queryByTestId('spontaneous-application-card')).toBeNull();
  });
});
