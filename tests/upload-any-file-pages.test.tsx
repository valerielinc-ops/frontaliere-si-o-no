// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import itCore from '@/services/locales/it-core';
import itVita from '@/services/locales/it-vita';
import type { ApplicationConciergeService } from '@/services/applicationConciergeService';

// Owner rule of 2027-01-01: wherever a person gives us a file, it is taken and kept; at most a notice.
const mocks = vi.hoisted(() => ({ uploadBytes: vi.fn(), addDoc: vi.fn(), callable: vi.fn() }));
vi.mock('@/services/i18n', async () => {
  const strings: Record<string, string> = { ...(await import('@/services/locales/it-core')).default, ...(await import('@/services/locales/it-vita')).default };
  const t = (key: string, values?: Record<string, string | number>) => Object.entries(values || {})
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), strings[key] ?? key);
  return { getLocale: () => 'it', useLocale: () => ['it', () => {}], useTranslation: () => ({ locale: 'it', t }) };
});
vi.mock('@/services/firebase', () => ({ getApp: async () => ({}), getPublicConfigValue: async () => '' }));
vi.mock('firebase/storage', () => ({ getStorage: () => ({}), ref: (_: unknown, fullPath: string) => ({ fullPath }), uploadBytes: mocks.uploadBytes }));
vi.mock('firebase/firestore', () => ({
  getFirestore: () => ({}), collection: () => ({}), doc: () => ({}), addDoc: mocks.addDoc, setDoc: mocks.addDoc, serverTimestamp: () => 'now',
}));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { uid: 'candidate-test' }, authStateReady: async () => {} }) }));
vi.mock('firebase/functions', () => ({ getFunctions: () => ({}), httpsCallable: (_: unknown, name: string) => (data: unknown) => mocks.callable(name, data) }));
vi.mock('@/services/authService', () => ({
  useAuth: () => ({ user: null }), getAuthEmail: () => '', getUserDisplayName: () => '', signInWithCustomAuthToken: vi.fn(),
}));
vi.mock('@/services/publisherAnalyticsService', () => ({ trackPublisherApplyClick: vi.fn() }));
vi.mock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));
vi.mock('@/services/profileFirestore', () => ({ loadEnrichmentProfileFields: vi.fn(async () => null), loadUserCvProfile: vi.fn(async () => null) }));
vi.mock('@/services/assistedApplicationCheckout', () => ({ ensureAssistedApplicationAuth: vi.fn(async () => ({ uid: 'candidate-test', getIdToken: async () => 'token' })) }));
vi.mock('@/services/applicationConciergeCheckout', () => ({ createApplicationConciergeCheckout: vi.fn() }));
vi.mock('@/services/analyticsProxy', () => ({ Analytics: { trackApplicationConciergeView: vi.fn() } }));
vi.mock('@/components/community/SumUpPaymentWidget', () => ({ default: () => null }));
vi.mock('@/components/community/ResidenceLocationInput', () => ({ default: () => null }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));

const { default: PublisherApplyForm } = await import('@/components/community/PublisherApplyForm');
const { JobCvFitMatcher } = await import('@/components/community/JobCvFitMatcher');
const { default: ApplicationConciergePortal } = await import('@/components/community/ApplicationConciergePortal');

const strings: Record<string, string> = { ...itCore, ...itVita };
const say = (key: string, name: string) => strings[key].replace('{name}', name);
const service: ApplicationConciergeService = {
  serviceId: 'service-test', serviceStatus: 'active', paymentStatus: 'paid', renewal: false, acceptedPositionsCount: 0, remainingPositions: 10, maxPositions: 10,
  hasCv: false, hasConsent: true, proposals: [],
};

const PAGES: Array<{ name: string; open: () => HTMLElement; folder: RegExp }> = [
  { name: 'the form of an employer’s own ad', open: () => render(<PublisherApplyForm jobId="job-test" publisherUid="publisher-test" jobTitle="Posizione di prova" />).container, folder: /^cv-uploads\/job-test\// },
  { name: 'the match with an ad', open: () => render(<JobCvFitMatcher userId="candidate-test" />).container, folder: /^candidate-cv-profiles\/candidate-test\// },
];
const fileInput = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[type="file"]')!;
const choose = (container: HTMLElement, file: File) => fireEvent.change(fileInput(container), { target: { files: [file] } });

beforeEach(() => {
  mocks.uploadBytes.mockReset().mockImplementation(async (target: { fullPath: string }) => ({ ref: target, metadata: { fullPath: target.fullPath } }));
  mocks.callable.mockReset().mockResolvedValue({ data: { status: 'needs_review', deleted: true } });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe.each(PAGES)('a CV given on $name', ({ open, folder }) => {
  it.each([['IMG_0001.HEIC', '', 'image/heic'], ['cv.odt', '', 'application/vnd.oasis.opendocument.text'], ['cv.pages', '', 'application/octet-stream']])('is taken in any format: %s', async (name, type, contentType) => {
    const container = open();
    await waitFor(() => expect(fileInput(container)).toBeEnabled());
    choose(container, new File(['contenuto'], name, { type }));
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.uploadBytes.mock.calls[0][0].fullPath).toMatch(folder);
    expect(mocks.uploadBytes.mock.calls[0][2]).toEqual({ contentType });
    await waitFor(() => expect(fileInput(container)?.disabled ?? false).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['cv.exe', 'MZ', 'upload.problem.program'], ['cv.pdf', '', 'upload.problem.empty']])('is refused only when it is a program or empty, by name: %s', async (name, content, key) => {
    const container = open();
    await waitFor(() => expect(fileInput(container)).toBeEnabled());
    choose(container, new File([content], name));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(say(key, name));
    expect(alert.querySelector('button')).toBeNull();
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
  });

  it('is sent again with one tap when the connection drops', async () => {
    const container = open();
    await waitFor(() => expect(fileInput(container)).toBeEnabled());
    mocks.uploadBytes.mockRejectedValueOnce(new Error('storage/retry-limit-exceeded'));
    const file = new File(['%PDF-1.7'], 'cv.pdf', { type: 'application/pdf' });
    choose(container, file);
    expect((await screen.findByRole('alert')).textContent).toContain(say('upload.problem.failed', 'cv.pdf'));
    fireEvent.click(screen.getByRole('button', { name: say('upload.retryFile', 'cv.pdf') }));
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledTimes(2));
    expect(mocks.uploadBytes.mock.calls[1][1]).toBe(file);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

it('keeps the CV chosen in the concierge service while the candidate still has details to fill in', async () => {
  const { container } = render(<ApplicationConciergePortal serviceId={service.serviceId} previewService={service} locationSearch="" />);
  expect(fileInput(container).hasAttribute('accept')).toBe(false);
  choose(container, new File(['contenuto'], 'cv.odt'));
  await waitFor(() => expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes(say('upload.problem.notReady', 'cv.odt')))).toBe(true));
  expect(screen.getByRole('button', { name: say('upload.retryFile', 'cv.odt') })).toBeEnabled();
  expect(mocks.uploadBytes).not.toHaveBeenCalled();
});

describe('every place a file is given', () => {
  const root = path.resolve(__dirname, '..');
  const sources = (readdirSync(path.join(root, 'components'), { recursive: true }) as string[]).filter((name) => name.endsWith('.tsx'))
    .map((name) => ({ name: name.split(path.sep).join('/'), text: readFileSync(path.join(root, 'components', name), 'utf8') }));
  const inputs = sources.flatMap(({ name, text }) => [...text.matchAll(/<input\b(?:[^>]|=>)*?type="file"(?:[^>]|=>)*?\/>/g)].map((match) => ({ name, tag: match[0] })));

  // A file the picker greys out is refused without a word: no list of formats, except «any picture» for a picture.
  it('has no filter on the format', () => {
    expect([...new Set(inputs.map((input) => input.name))].sort()).toEqual([
      'community/ApplicationConciergePortal.tsx', 'community/AssistedApplicationDocuments.tsx', 'community/AssistedApplicationReview.tsx',
      'community/AssistedApplicationUpload.tsx', 'community/JobCvFitMatcher.tsx', 'community/PublisherApplyForm.tsx',
      'pages/AssistedApplicationAutomationPanel.tsx', 'pages/JournalistDashboardPage.tsx', 'pages/UserProfile.tsx', 'pages/UserProfileCvSection.tsx',
    ]);
    const filtered = inputs.filter((input) => / accept=/.test(input.tag) && !/ accept="image\//.test(input.tag));
    expect(filtered.map((input) => input.name)).toEqual([]);
  });

  it('sends the file through the shared module, never with a limit of its own', () => {
    for (const { name } of inputs.filter((input) => !input.name.endsWith('AssistedApplicationReview.tsx'))) {
      const { text } = sources.find((source) => source.name === name)!;
      expect(text, name).toMatch(/@\/services\/(?:uploadedFile|assistedApplicationAdminService|assistedApplicationReviewService)'/);
      expect(text, name).not.toMatch(/\b5 \* 1024 \* 1024\b/);
    }
  });

  it('has its words in the four languages', async () => {
    const keys = Object.keys(itCore).filter((key) => key.startsWith('upload.'));
    expect(keys).toContain('upload.problem.notReady');
    for (const locale of ['en', 'de', 'fr']) {
      const { default: words } = await import(`@/services/locales/${locale}-core.ts`);
      for (const key of keys) {
        expect(words[key], `${locale} ${key}`).toBeTruthy();
        expect((words[key].match(/\{\w+\}/g) || []).sort(), `${locale} ${key}`).toEqual((itCore[key].match(/\{\w+\}/g) || []).sort());
        expect(words[key]).not.toContain('—');
      }
    }
  });
});
