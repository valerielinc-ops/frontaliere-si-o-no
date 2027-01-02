import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import itCore from '@/services/locales/it-core';
import AssistedApplicationUpload from '@/components/community/AssistedApplicationUpload';

const mocks = vi.hoisted(() => ({
  getApp: vi.fn(),
  getAuth: vi.fn(),
  getFirestore: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocFromServer: vi.fn(),
  updateDoc: vi.fn(),
  serverTimestamp: vi.fn(),
  getStorage: vi.fn(),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  trackEvent: vi.fn(),
  fetch: vi.fn(),
  openWindow: vi.fn(),
  widgetSubmit: vi.fn(),
  nextWidgetResponse: 'fail' as string,
  /** One per mounted form: what an answer still addressed to that form would call. */
  widgetAnswers: [] as Array<(type: string) => void>,
}));

vi.mock('@/components/community/SumUpPaymentWidget', () => ({
  SumUpPaymentSheet: ({ children, onClose }: { children: React.ReactNode; onClose: () => void }) => (
    <div role="dialog" aria-label="SumUp">
      {children}
      <button onClick={onClose}>Chiudi SumUp</button>
    </div>
  ),
  default: ({ checkoutId, amountCents, onClose, onReady, onResponse, submitRef, footer }: {
    checkoutId: string;
    amountCents?: number;
    onClose: () => void;
    onReady?: () => void;
    onResponse: (type: string, body: unknown) => void;
    submitRef: React.RefObject<(() => void) | null>;
    footer?: React.ReactNode;
  }) => {
    React.useEffect(() => {
      mocks.widgetAnswers.push((type) => onResponse(type, {}));
      submitRef.current = () => {
        mocks.widgetSubmit();
        const type = mocks.nextWidgetResponse;
        mocks.nextWidgetResponse = 'fail';
        onResponse(type, type === 'invalid' ? {} : { error_code: 'CANCELLED' });
      };
      // The real widget reports readiness after the panel's own reset effect.
      // Keep that ordering here so the parent reset does not erase the mock load.
      const readyTimer = window.setTimeout(() => onReady?.(), 0);
      return () => {
        window.clearTimeout(readyTimer);
        submitRef.current = null;
      };
    }, [checkoutId]);
    return (
      <div data-testid="sumup-widget">
        <span>{checkoutId}</span>
        <span data-testid="sumup-amount-cents">{amountCents}</span>
        <button onClick={onClose}>Chiudi form</button>
        <button data-testid="simulate-sumup-timeout" onClick={() => onResponse('timeout', { reason: 'no_response' })}>
          Simula callback perso
        </button>
        {/* The wallet buttons live inside SumUp's form: only their answers reach the page. */}
        {['invalid', 'sent', 'auth-screen', 'success'].map((type) => (
          <button key={type} data-testid={`wallet-${type}`} onClick={() => onResponse(type, {})}>{type}</button>
        ))}
        {footer}
      </div>
    );
  },
}));

vi.mock('@/services/firebase', () => ({ getApp: mocks.getApp }));
vi.mock('firebase/auth', () => ({ getAuth: mocks.getAuth }));
vi.mock('firebase/firestore', () => ({
  getFirestore: mocks.getFirestore,
  doc: mocks.doc,
  getDoc: mocks.getDoc,
  getDocFromServer: mocks.getDocFromServer,
  updateDoc: mocks.updateDoc,
  serverTimestamp: mocks.serverTimestamp,
}));
vi.mock('firebase/storage', () => ({
  getStorage: mocks.getStorage,
  ref: mocks.ref,
  uploadBytes: mocks.uploadBytes,
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_CONSENT_VERSION: 'assisted-application-v2',
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  getAssistedApplicationSumUpResponseReason: () => 'unknown',
  normalizeAssistedApplicationCopyVariant: () => 'control',
  normalizeAssistedApplicationLayoutVariant: (value: unknown) => (
    ['control', 'variant_7', 'proposal_5', 'proposal_b'].includes(String(value))
      ? String(value)
      : null
  ),
  normalizeAssistedApplicationPriceVariant: (value: unknown) => (
    ['control', 'discount_reference', 'discount_percent', 'discount_savings'].includes(String(value))
      ? String(value)
      : null
  ),
  trackAssistedApplicationEvent: mocks.trackEvent,
  shouldSuppressAssistedApplicationEvent: () => false,
}));
vi.mock('@/services/i18n', async () => {
  const { default: strings } = await import('@/services/locales/it-core');
  const translate = (key: string, values?: Record<string, string>) => Object.entries(values || {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, value),
    strings[key] ?? key,
  );

  return {
    getLocale: () => 'it',
    useLocale: () => ['it', vi.fn()],
    useTranslation: () => ({ locale: 'it', t: translate }),
  };
});

const ORDER_ID = 'order_test_123';
const paidOrder = (overrides: Record<string, unknown> = {}) => ({
  orderId: ORDER_ID,
  userId: 'candidate-test-user',
  paymentStatus: 'paid',
  submissionStatus: 'awaiting_upload',
  jobTitle: 'Ruolo di prova',
  companyName: 'Azienda di prova',
  consentVersion: null,
  consentedAt: null,
  applicantName: 'Nome di prova',
  applicantEmail: 'candidato@example.test',
  // Asked with the CV (owner decisions 2026-11-09 and 2026-11-10): an order whose candidate already gave them.
  candidateFacts: { workPermit: 'permit_g', passport: 'eu_efta', nationality: 'Italiana', criminalRecord: 'no', debtRecord: 'no' },
  cvStorageKey: null,
  cvFileName: null,
  ...overrides,
});

let orderData = paidOrder();

describe('assisted application consent and CV upload flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.spyOn(window, 'open').mockImplementation(mocks.openWindow as unknown as typeof window.open);
    mocks.openWindow.mockReturnValue(null);
    vi.stubGlobal('fetch', mocks.fetch);
    orderData = paidOrder();
    mocks.getApp.mockResolvedValue({});
    mocks.getAuth.mockReturnValue({
      authStateReady: async () => {},
      currentUser: { uid: 'candidate-test-user', getIdToken: async () => 'candidate-token' },
    });
    mocks.getFirestore.mockReturnValue({});
    mocks.doc.mockReturnValue({ id: ORDER_ID });
    const orderSnapshot = async () => ({ exists: () => true, data: () => orderData });
    mocks.getDoc.mockImplementation(orderSnapshot);
    mocks.getDocFromServer.mockImplementation(orderSnapshot);
    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.serverTimestamp.mockReturnValue({ serverTimestamp: true });
    mocks.getStorage.mockReturnValue({});
    mocks.ref.mockImplementation((_storage, path) => ({ path }));
    mocks.uploadBytes.mockResolvedValue({ metadata: { fullPath: `assisted-application-uploads/${ORDER_ID}/cv.pdf` } });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    mocks.nextWidgetResponse = 'fail';
    mocks.widgetAnswers.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    window.localStorage.clear();
  });

  it.each(['ready_for_manual_submission', 'submitted', 'blocked', 'withdrawn', 'unknown_state'])(
    'opens %s as status rather than a new intake', async (submissionStatus) => {
      orderData = paidOrder({ submissionStatus, consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: 'private/cv.pdf' });
      render(<AssistedApplicationUpload orderId={ORDER_ID} />);
      await screen.findByRole('heading', { name: itCore['jobBoard.assisted.trackingTitle'] });
      expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.submit'] })).toBeNull();
      expect(screen.queryByLabelText(itCore['jobBoard.assisted.name'])).toBeNull();
      expect(screen.queryByText(itCore['jobBoard.assisted.paidConfirmed'])).toBeNull();
      expect(mocks.updateDoc).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: itCore['jobBoard.assisted.openCv'] })).toBeTruthy();
      if (submissionStatus === 'submitted') expect(screen.getByText(itCore['jobBoard.assisted.review.submitted'])).toBeTruthy();
      if (submissionStatus === 'withdrawn') expect(screen.getByText(itCore['jobBoard.assisted.review.withdrawn'])).toBeTruthy();
    },
  );

  it.each(['drafting', 'candidate_review', 'owner_takeover', 'needs_candidate_action', 'candidate_handoff', 'submitted', 'failed', 'withdrawn', 'future_state'])(
    'does not reopen intake when automation is already %s', async (automationState) => {
      orderData = paidOrder({ automationState });
      render(<AssistedApplicationUpload orderId={ORDER_ID} />);
      await screen.findByRole('heading', { name: itCore['jobBoard.assisted.trackingTitle'] });
      expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.submit'] })).toBeNull();
      expect(mocks.updateDoc).not.toHaveBeenCalled();
    },
  );

  it.each(['javascript:alert(1)', 'https://user:password@careers.example.test/', 'not-a-url'])(
    'does not expose an unsafe listing URL: %s', async (jobUrl) => {
      orderData = paidOrder({ submissionStatus: 'submitted', jobUrl });
      render(<AssistedApplicationUpload orderId={ORDER_ID} />);
      await screen.findByText(itCore['jobBoard.assisted.review.submitted']);
      expect(screen.queryByRole('link', { name: itCore['jobBoard.concierge.openJob'] })).toBeNull();
    },
  );

  it('shows an employer document request and the native listing without requeueing the application', async () => {
    const jobUrl = 'https://careers.example.test/job/123/';
    orderData = paidOrder({
      submissionStatus: 'submitted', automationState: 'submitted', jobUrl,
      employerResponse: { category: 'documents_request', receivedAt: Date.now(), needsReply: false },
    });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.employerResponse.documents_request']);
    expect(screen.getByText(itCore['jobBoard.assisted.employerResponse.emailHint'])).toBeTruthy();
    expect(screen.getByRole('link', { name: itCore['jobBoard.concierge.openJob'] }).getAttribute('href')).toBe(jobUrl);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it('shows the employer’s automatic receipt without pointing to an e-mail it never received', async () => {
    orderData = paidOrder({
      submissionStatus: 'submitted', automationState: 'submitted',
      employerResponse: { category: 'auto_acknowledgement', receivedAt: Date.now(), needsReply: false },
    });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.employerResponse.auto_acknowledgement']);
    expect(screen.queryByText(itCore['jobBoard.assisted.employerResponse.emailHint'])).toBeNull();
  });

  it.each([false, true])('refreshes an advanced order on a stale page (transition during write: %s)', async (duringWrite) => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: 'private/cv.pdf' });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    const submit = await screen.findByRole('button', { name: itCore['jobBoard.assisted.submit'] });
    const advance = () => { orderData = { ...orderData, submissionStatus: 'submitted' }; };
    if (duringWrite) mocks.updateDoc.mockImplementationOnce(async () => { advance(); throw { code: 'permission-denied' }; });
    else advance();
    await user.click(submit);
    await screen.findByText(itCore['jobBoard.assisted.review.submitted']);
    expect(mocks.updateDoc).toHaveBeenCalledTimes(duringWrite ? 1 : 0);
    expect(screen.queryByText(itCore['jobBoard.assisted.submitError'])).toBeNull();
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('manual_submission_queued', expect.anything());
  });

  it('still queues a new intake exactly once', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: 'private/cv.pdf' });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await user.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.submit'] }));
    await screen.findByText(itCore['jobBoard.assisted.submittedTitle']);
    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ submissionStatus: 'ready_for_manual_submission' }));
    expect(mocks.trackEvent).toHaveBeenCalledWith('manual_submission_queued', expect.anything());
  });

  it('keeps a genuine intake save failure actionable without retrying the write', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: 'private/cv.pdf' });
    mocks.updateDoc.mockRejectedValueOnce(new Error('unavailable'));
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await user.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.submit'] }));
    await screen.findByText(itCore['jobBoard.assisted.submitError']);
    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: itCore['jobBoard.assisted.submit'] })).toBeEnabled();
  });

  it('records the mandate once, then reveals an enabled CV picker and uploads the selected file', async () => {
    const user = userEvent.setup();
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    const privacyDisclosure = screen.getByText(itCore['jobBoard.assisted.privacyNoticeSummary']).closest('details');
    expect(privacyDisclosure).not.toBeNull();
    expect((privacyDisclosure as HTMLDetailsElement).open).toBe(false);
    expect(privacyDisclosure?.textContent).toContain(itCore['jobBoard.assisted.privacyNotice']);
    await user.click(screen.getByText(itCore['jobBoard.assisted.privacyNoticeSummary']));
    expect((privacyDisclosure as HTMLDetailsElement).open).toBe(true);
    expect(screen.queryByLabelText(itCore['jobBoard.assisted.name'])).toBeNull();
    expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.fileCta'] })).toBeNull();

    await user.click(screen.getByRole('checkbox'));
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(itCore['jobBoard.assisted.name'])).toBeNull();

    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] })).toBeNull();
    expect(screen.getByText(itCore['jobBoard.assisted.uploadStepTitle'])).toBeTruthy();
    expect(screen.getByLabelText(itCore['jobBoard.assisted.name'])).toBeTruthy();

    const uploadButton = screen.getByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    expect(uploadButton).toBeEnabled();
    const fileInput = container.querySelector<HTMLInputElement>('#assisted-application-cv-input');
    expect(fileInput).not.toBeNull();
    expect(fileInput).toBeEnabled();
    const openPicker = vi.spyOn(fileInput as HTMLInputElement, 'click').mockImplementation(() => {});
    await user.click(uploadButton);
    expect(openPicker).toHaveBeenCalledOnce();
    openPicker.mockRestore();

    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.updateDoc).toHaveBeenCalledTimes(2);
    expect(screen.getByText('cv.pdf').closest('[role="status"]')).not.toBeNull();
    expect(fileInput).toBeDisabled();
  });

  // Owner rule of 2027-01-01: every file is taken and kept, and the page says which one is not with us and why.
  const readyForCv = async (overrides: Record<string, unknown> = {}) => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, ...overrides });
    const view = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    const input = view.container.querySelector<HTMLInputElement>('#assisted-application-cv-input')!;
    return { input, choose: (file: File) => fireEvent.change(input, { target: { files: [file] } }) };
  };

  it.each([
    ['IMG_0001.HEIC', '', 'image/heic'],
    ['cv.odt', 'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.text'],
    ['cv.pages', '', 'application/octet-stream'],
    ['curriculum', '', 'application/octet-stream'],
  ])('takes a CV in any format: %s', async (name, type, contentType) => {
    const { input, choose } = await readyForCv();
    // No filter in the picker: a file greyed out is a file refused without a word.
    expect(input.hasAttribute('accept')).toBe(false);
    choose(new File(['contenuto'], name, { type }));
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.uploadBytes.mock.calls[0][2]).toEqual({ contentType });
    expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ cvFileName: name }));
    expect(await screen.findByText(name)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes a CV of 12 MB, and says what to do with one over the limit', async () => {
    const { choose } = await readyForCv();
    const sized = (name: string, mb: number) => {
      const file = new File(['%PDF-1.7'], name, { type: 'application/pdf' });
      Object.defineProperty(file, 'size', { value: mb * 1024 * 1024 });
      return file;
    };
    choose(sized('enorme.pdf', 21));
    expect((await screen.findByRole('alert')).textContent).toContain(itCore['upload.problem.tooLarge'].replace('{name}', 'enorme.pdf').replace('{mb}', '20'));
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
    choose(sized('cv.pdf', 12));
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['cv.exe', 'MZ\u0090', 'upload.problem.program'],
    ['cv.pdf', '', 'upload.problem.empty'],
  ])('refuses only a program and an empty file, by name: %s', async (name, content, key) => {
    const { choose } = await readyForCv();
    choose(new File([content], name, { type: 'application/pdf' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(itCore[key].replace('{name}', name));
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: itCore['jobBoard.assisted.fileCta'] })).toBeEnabled();
  });

  it('keeps the chosen file when the connection drops: one tap tries again', async () => {
    const { choose } = await readyForCv();
    mocks.uploadBytes.mockRejectedValueOnce(new Error('storage/retry-limit-exceeded'));
    const file = new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' });
    choose(file);
    expect((await screen.findByRole('alert')).textContent).toContain(itCore['upload.problem.failed'].replace('{name}', 'cv.pdf'));
    await userEvent.setup().click(screen.getByRole('button', { name: itCore['upload.retryFile'].replace('{name}', 'cv.pdf') }));
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledTimes(2));
    expect(mocks.uploadBytes.mock.calls[1][1]).toBe(file);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says the unreadable CV is saved, takes another version and touches nothing else of the order', async () => {
    orderData = paidOrder({
      submissionStatus: 'in_progress', automationState: 'owner_takeover', automationNeedsCv: true, candidateFacts: null,
      consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: `assisted-application-uploads/${ORDER_ID}/1-foto.jpg`, cvFileName: 'foto.jpg',
    });
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    const notice = within(await screen.findByTestId('assisted-application-cv-unreadable'));
    const title = notice.getByText(itCore['jobBoard.assisted.cvUnreadable.title']);
    expect(title.textContent).toMatch(/salvato/);
    expect(title.closest('[role="status"]')).not.toBeNull();
    expect(notice.getByRole('button', { name: itCore['jobBoard.assisted.cvUnreadable.cta'] })).toBeEnabled();
    fireEvent.change(container.querySelector('#assisted-application-cv-input')!, { target: { files: [new File(['pdf data'], 'cv-nuovo.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledOnce());
    expect(Object.keys(mocks.updateDoc.mock.calls[0][1]).sort()).toEqual(['cvFileName', 'cvStorageKey', 'cvUploadedAt', 'updatedAt']);
    expect(await screen.findByText(itCore['jobBoard.assisted.cvUnreadable.replaced'])).toBeTruthy();
    expect(screen.queryByTestId('assisted-application-cv-unreadable')).toBeNull();
  });

  it('asks permit, passport and nationality before the CV and stores them with it', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, candidateFacts: null });
    const user = userEvent.setup();
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    const fileInput = container.querySelector<HTMLInputElement>('#assisted-application-cv-input') as HTMLInputElement;
    const cv = () => new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' });

    fireEvent.change(fileInput, { target: { files: [cv()] } });
    expect(await screen.findByText(itCore['jobBoard.assisted.candidateFactsRequired'])).toBeTruthy();
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
    // The chosen file waits on the page: it is not lost while the facts are filled in.
    expect(screen.getByText(itCore['upload.problem.notReady'].replace('{name}', 'cv.pdf'))).toBeTruthy();
    expect(screen.getByRole('button', { name: itCore['upload.retryFile'].replace('{name}', 'cv.pdf') })).toBeEnabled();

    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.workPermit']), 'permit_g');
    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.passport']), 'eu_efta');
    await user.type(screen.getByLabelText(itCore['jobBoard.assisted.nationality']), 'Italiana');
    // The two legal facts are required too (owner decision 2026-11-10): without them the CV is not taken.
    fireEvent.change(fileInput, { target: { files: [cv()] } });
    expect(await screen.findByText(itCore['jobBoard.assisted.candidateFactsRequired'])).toBeTruthy();
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.criminalRecord']), 'no');
    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.debtRecord']), 'yes');
    fireEvent.change(fileInput, { target: { files: [cv()] } });
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      cvStorageKey: `assisted-application-uploads/${ORDER_ID}/cv.pdf`,
      candidateFacts: { workPermit: 'permit_g', passport: 'eu_efta', nationality: 'Italiana', criminalRecord: 'no', debtRecord: 'yes' },
    }));
  });

  it('says that a text is too long, not that it is missing, and never calls saved what is not', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 } });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    const salary = await screen.findByLabelText(new RegExp(`^${itCore['jobBoard.assisted.salaryExpectation'].replace(/[()]/g, '\\$&')}`));
    const long = 'tra 70 e 80 mila franchi, da discutere con la tredicesima';
    fireEvent.change(salary, { target: { value: long } });
    fireEvent.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.saveData'] }));
    expect(await screen.findByText(itCore['jobBoard.assisted.candidateFactsTooLong'])).toBeTruthy();
    expect(screen.queryByText(itCore['jobBoard.assisted.dataSaved'])).toBeNull();
    expect(mocks.updateDoc.mock.calls.at(-1)![1]).not.toHaveProperty('candidateFacts');

    const file = new File(['contenuto'], 'cv.pdf', { type: 'application/pdf' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await screen.findByRole('button', { name: itCore['upload.retryFile'].replace('{name}', 'cv.pdf') });
    expect(screen.getByText(itCore['jobBoard.assisted.candidateFactsTooLong'])).toBeTruthy();
    expect(screen.queryByText(itCore['jobBoard.assisted.candidateFactsRequired'])).toBeNull();
    expect(mocks.uploadBytes).not.toHaveBeenCalled();

    fireEvent.change(salary, { target: { value: "80'000 CHF" } });
    fireEvent.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.saveData'] }));
    expect(await screen.findByText(itCore['jobBoard.assisted.dataSaved'])).toBeTruthy();
    expect(mocks.updateDoc.mock.calls.at(-1)![1]).toMatchObject({ candidateFacts: { salaryExpectation: "80'000 CHF" } });
  });

  it('sends with the application what was changed after the CV was given', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 }, cvStorageKey: 'private/cv.pdf' });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    const nationality = await screen.findByLabelText(new RegExp(`^${itCore['jobBoard.assisted.nationality']}`));
    fireEvent.change(nationality, { target: { value: 'x'.repeat(81) } });
    fireEvent.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.submit'] }));
    expect(await screen.findByText(itCore['jobBoard.assisted.candidateFactsTooLong'])).toBeTruthy();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    fireEvent.change(nationality, { target: { value: 'Italiana e svizzera' } });
    fireEvent.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.submit'] }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledOnce());
    expect(mocks.updateDoc.mock.calls[0][1]).toMatchObject({
      submissionStatus: 'ready_for_manual_submission', candidateFacts: { workPermit: 'permit_g', nationality: 'Italiana e svizzera' },
    });
  });

  it('keeps the optional links closed, flags a wrong one on its row and stores only the good ones with the CV', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 } });
    const user = userEvent.setup();
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    const title = screen.getByText(itCore['jobBoard.assisted.links.title'], { selector: 'summary' });
    expect((title.closest('details') as HTMLDetailsElement).open).toBe(false);
    await user.click(title);
    for (let row = 0; row < 6; row += 1) {
      const add = screen.queryByRole('button', { name: itCore['jobBoard.assisted.links.add'] });
      if (add) await user.click(add);
    }
    const inputs = screen.getAllByPlaceholderText(itCore['jobBoard.assisted.links.placeholder']);
    expect(inputs).toHaveLength(5);
    expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.links.add'] })).toBeNull();
    await user.type(inputs[0], 'linkedin.com/in/maria-rossi');
    await user.type(inputs[1], 'http://127.0.0.1/admin');
    await user.type(inputs[2], 'github.com/maria-rossi');
    expect(await screen.findByText(itCore['jobBoard.assisted.links.error.not_public'])).toBeTruthy();
    expect((screen.getAllByRole('combobox').find((select) => (select as HTMLSelectElement).value === 'github') as HTMLSelectElement).value).toBe('github');

    fireEvent.change(container.querySelector('#assisted-application-cv-input') as HTMLInputElement, {
      target: { files: [new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      candidateLinks: [
        { url: 'https://linkedin.com/in/maria-rossi', type: 'linkedin' },
        { url: 'https://github.com/maria-rossi', type: 'github' },
      ],
    }));
  });

  it('writes no links at all for a candidate who gave none', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 } });
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    fireEvent.change(container.querySelector('#assisted-application-cv-input') as HTMLInputElement, {
      target: { files: [new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.updateDoc.mock.calls.every(([, data]) => !('candidateLinks' in data))).toBe(true);
  });

  it('takes the links back: saved once, removed and saved again writes an empty list', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 } });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    await user.click(screen.getByText(itCore['jobBoard.assisted.links.title'], { selector: 'summary' }));
    const addLink = screen.queryByRole('button', { name: itCore['jobBoard.assisted.links.add'] });
    if (addLink) await user.click(addLink);
    await user.type(screen.getAllByPlaceholderText(itCore['jobBoard.assisted.links.placeholder'])[0], 'github.com/maria-rossi');
    const name = screen.getByLabelText(itCore['jobBoard.assisted.name']) as HTMLInputElement;
    if (!name.value) await user.type(name, 'Maria Rossi');
    const email = screen.getByLabelText(itCore['jobBoard.assisted.email']) as HTMLInputElement;
    if (!email.value) await user.type(email, 'maria.rossi@example.test');
    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.saveData'] }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      candidateLinks: [{ url: 'https://github.com/maria-rossi', type: 'github' }],
    })));

    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.links.remove'].replace('{n}', '1') }));
    const writes = mocks.updateDoc.mock.calls.length;
    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.saveData'] }));
    await waitFor(() => expect(mocks.updateDoc.mock.calls.length).toBe(writes + 1));
    expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ candidateLinks: [] }));
  });

  it('asks the two legal facts of an order whose permit, passport and nationality predate them', async () => {
    orderData = paidOrder({
      consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 },
      candidateFacts: { workPermit: 'permit_g', passport: 'eu_efta', nationality: 'Italiana' },
    });
    const user = userEvent.setup();
    const { container } = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    const fileInput = container.querySelector<HTMLInputElement>('#assisted-application-cv-input') as HTMLInputElement;
    const cv = () => new File(['pdf data'], 'cv.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [cv()] } });
    expect(await screen.findByText(itCore['jobBoard.assisted.candidateFactsRequired'])).toBeTruthy();
    expect((screen.getByLabelText(itCore['jobBoard.assisted.workPermit']) as HTMLSelectElement).value).toBe('permit_g');
    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.criminalRecord']), 'no');
    await user.selectOptions(screen.getByLabelText(itCore['jobBoard.assisted.debtRecord']), 'no');
    fireEvent.change(fileInput, { target: { files: [cv()] } });
    await waitFor(() => expect(mocks.uploadBytes).toHaveBeenCalledOnce());
    expect(mocks.updateDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      candidateFacts: { workPermit: 'permit_g', passport: 'eu_efta', nationality: 'Italiana', criminalRecord: 'no', debtRecord: 'no' },
    }));
  });

  it('does not count reopening the same paid order as another checkout completion', async () => {
    const completionCount = () => mocks.trackEvent.mock.calls.filter(([event]) => event === 'checkout_completed').length;
    const firstVisit = render(<AssistedApplicationUpload orderId="order-completion-reopen" />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    expect(completionCount()).toBe(1);
    firstVisit.unmount();

    render(<AssistedApplicationUpload orderId="order-completion-reopen" />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    expect(completionCount()).toBe(1);
  });

  it('tracks confirmed-order analytics only from the server read and omits payment details', async () => {
    const orderId = 'server-confirmed-order';
    render(<AssistedApplicationUpload orderId={orderId} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });

    expect(mocks.getDocFromServer).toHaveBeenCalledOnce();
    const confirmation = mocks.trackEvent.mock.calls.find(([event]) => event === 'assisted_application_order_confirmed');
    expect(confirmation).toBeTruthy();
    expect(confirmation?.[1]).not.toHaveProperty('payment_provider');
    expect(confirmation?.[1]).not.toHaveProperty('payment_option');
    expect(confirmation?.[1]).not.toHaveProperty('price_eur_cents');
    expect(confirmation?.[1]).not.toHaveProperty('orderId');
    expect(window.localStorage.getItem(`frontaliere_assisted_order_confirmed_v1:${orderId}`)).toBeTruthy();
  });

  it('keeps the order UI available from cache but does not treat cached payment as confirmation', async () => {
    const orderId = 'cached-order-no-measure';
    mocks.getDocFromServer.mockRejectedValueOnce(new Error('offline'));
    render(<AssistedApplicationUpload orderId={orderId} />);

    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    expect(mocks.getDoc).toHaveBeenCalledOnce();
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('assisted_application_order_confirmed', expect.anything());
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('checkout_completed', expect.anything());
  });

  it('treats a registered card as "nothing to pay today", and does not count it as revenue', async () => {
    // Registered before the price change: the order says what will be charged.
    orderData = paidOrder({ paymentStatus: 'authorized', paymentOption: 'on_submission', paymentAuthorization: { amountCents: 599 } });
    render(<AssistedApplicationUpload orderId="order-card-registered" />);

    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    expect(screen.getByText(/Carta registrata: oggi non devi pagare nulla/)).toHaveTextContent('5,99');
    expect(screen.queryByText(itCore['jobBoard.assisted.paidConfirmed'])).toBeNull();
    expect(screen.queryByTestId('assisted-application-charge-failed')).toBeNull();
    expect(mocks.trackEvent.mock.calls.some(([event]) => event === 'checkout_completed')).toBe(false);
  });

  it('offers a 5,99 € payment on an order whose charge after sending failed', async () => {
    orderData = paidOrder({
      paymentStatus: 'charge_failed',
      paymentOption: 'on_submission',
      submissionStatus: 'submitted',
      paymentProvider: 'sumup',
      sumupCheckoutId: 'sumup-fee',
      paymentAuthorization: { amountCents: 599 },
    });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-fee', orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    const notice = await screen.findByTestId('assisted-application-charge-failed');
    expect(notice).toHaveTextContent('5,99');
    await user.click(within(notice).getByRole('button', { name: /Paga/ }));

    expect(await screen.findByRole('dialog', { name: 'SumUp' })).toHaveTextContent('sumup-fee');
    expect(screen.getByTestId('sumup-amount-cents')).toHaveTextContent('599');
    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/resumeAssistedApplicationPayment'),
      expect.objectContaining({ method: 'POST', body: expect.stringContaining('"verifyPaymentStatus":true') }),
    );
  });

  it('does not open the 2,99 € form while the server is still confirming a card just registered', async () => {
    window.history.replaceState({}, '', `/?assisted_application_order_id=${ORDER_ID}`);
    orderData = paidOrder({
      paymentStatus: 'pending',
      submissionStatus: 'awaiting_payment',
      paymentProvider: 'sumup',
      cardSetup: { status: 'pending' },
    });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    await screen.findByText(itCore['jobBoard.assisted.pending']);
    await waitFor(() => expect(mocks.getDocFromServer).toHaveBeenCalled());
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    window.history.replaceState({}, '', '/');
  });

  it('does not ask again when the order already contains a valid mandate', async () => {
    orderData = paidOrder({ consentVersion: 'assisted-application-v1', consentedAt: { seconds: 1 } });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    const uploadButton = await screen.findByRole('button', { name: itCore['jobBoard.assisted.fileCta'] });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] })).toBeNull();
    expect(uploadButton).toBeEnabled();
  });

  it('keeps the CV and details hidden when the mandate cannot be recorded', async () => {
    mocks.updateDoc.mockRejectedValueOnce(new Error('permission-denied'));
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    const confirmButton = await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
    await user.click(screen.getByRole('checkbox'));
    await user.click(confirmButton);
    await screen.findByRole('alert');

    expect(screen.queryByLabelText(itCore['jobBoard.assisted.name'])).toBeNull();
    expect(screen.queryByRole('button', { name: itCore['jobBoard.assisted.fileCta'] })).toBeNull();
  });

  it('keeps a provider-confirmable failed SumUp checkout recoverable', async () => {
    orderData = paidOrder({ paymentProvider: 'sumup', sumupCheckoutId: 'retryable', paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed', submissionStatus: 'awaiting_payment' });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, status: 'paid', orderId: ORDER_ID }) });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] });
    expect(screen.queryByText(itCore['jobBoard.assisted.paymentFailed'])).toBeNull();
  });

  it('offers a server-verified payment resume action while the order is pending', async () => {
    orderData = paidOrder({
      paymentStatus: 'pending',
      submissionStatus: 'awaiting_payment',
      paymentProvider: 'stripe',
      stripeCheckoutSessionId: 'cs_pending',
    });
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, status: 'paid', orderId: ORDER_ID }),
    });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    const resumeButton = await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] });
    await user.click(resumeButton);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/resumeAssistedApplicationPayment'),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ orderId: ORDER_ID, quotedPriceEurCents: 399 }) }),
    ));
    expect(screen.getByText(itCore['jobBoard.assisted.pending'])).toBeTruthy();
  });

  it('automatically embeds SumUp once and keeps it closed after dismissal', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-pending' });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-pending', orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    expect(await screen.findByRole('dialog', { name: 'SumUp' })).toHaveTextContent('sumup-pending');
    expect(mocks.openWindow).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Chiudi SumUp' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(mocks.getDocFromServer.mock.calls.length).toBeGreaterThan(1), { timeout: 4000 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.trackEvent.mock.calls.filter(([event]) => event === 'checkout_resumed')).toHaveLength(1);
    expect(mocks.trackEvent.mock.calls.some(([event]) => event === 'checkout_completed')).toBe(false);
    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    await screen.findByRole('dialog', { name: 'SumUp' });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.openWindow).not.toHaveBeenCalled();
  });

  it('keeps a lost SumUp callback uncertain across reload and never opens a second submit', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-original' });
    const open = (checkoutId: string) => ({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId, orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    mocks.fetch
      .mockResolvedValueOnce(open('sumup-original'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, orderId: ORDER_ID, checkoutId: 'sumup-original', attemptRecorded: true,
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'pending', paymentProvider: 'sumup', orderId: ORDER_ID, recoveryState: 'pending',
      }) });
    const user = userEvent.setup();
    const first = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');
    await user.click(submit);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    await user.click(screen.getByTestId('simulate-sumup-timeout'));
    await user.click(await screen.findByTestId('assisted-application-card-check-payment'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();

    first.unmount();
    mocks.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'pending', paymentProvider: 'sumup', orderId: ORDER_ID, recoveryState: 'pending',
    }) });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.paymentProcessing']);
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();

    await user.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(5));
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(5);
    expect(mocks.openWindow).not.toHaveBeenCalled();
  });

  it('corrects native invalid data and retries in the same panel with one acknowledged marker', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-invalid' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-invalid', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, orderId: ORDER_ID, checkoutId: 'sumup-invalid', attemptRecorded: true,
      }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');

    mocks.nextWidgetResponse = 'invalid';
    await user.click(submit);
    await waitFor(() => expect(mocks.widgetSubmit).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('assisted-application-card-error')).toHaveTextContent(itCore['jobBoard.assisted.card.errorInvalidPay']);
    expect(submit).toBeEnabled();

    mocks.nextWidgetResponse = 'invalid';
    await user.click(submit);
    await waitFor(() => expect(mocks.widgetSubmit).toHaveBeenCalledTimes(2));
    expect(submit).toBeEnabled();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mocks.fetch.mock.calls[1][1]?.body as string)).toMatchObject({
      markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-invalid',
    });
  });

  it('lets the candidate pay by card at once after closing a wallet sheet', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-wallet-closed' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-wallet-closed', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, orderId: ORDER_ID, checkoutId: 'sumup-wallet-closed', attemptRecorded: true,
      }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    await user.click(screen.getByTestId('wallet-invalid'));
    expect(submit).toBeEnabled();
    expect(screen.queryByText(itCore['jobBoard.assisted.paymentProcessing'])).toBeNull();
    expect(screen.queryByTestId('assisted-application-card-check-payment')).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    await user.click(submit);
    await waitFor(() => expect(mocks.widgetSubmit).toHaveBeenCalledTimes(1));
    expect(JSON.parse(mocks.fetch.mock.calls[1][1]?.body as string)).toMatchObject({
      markPaymentAttemptStarted: true, expectedCheckoutId: 'sumup-wallet-closed',
    });
  });

  it.each(['sent', 'auth-screen'])('locks the order on a wallet %s until it is confirmed, then shows it paid', async (type) => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-wallet' });
    mocks.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-wallet', orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');
    await waitFor(() => expect(submit).toBeEnabled());

    await user.click(screen.getByTestId(`wallet-${type}`));
    expect(submit).toBeDisabled();
    if (type === 'auth-screen') expect(screen.getByTestId('assisted-application-card-check-payment')).toBeEnabled();
    await user.click(screen.getByTestId('wallet-invalid'));
    expect(submit).toBeDisabled();
    expect(screen.getByTestId('assisted-application-card-check-payment')).toBeEnabled();
    // Nothing went out through our own button.
    expect(mocks.widgetSubmit).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    orderData = paidOrder();
    await user.click(screen.getByTestId('wallet-success'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull());
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
  });

  it.each([[true, 1], [undefined, 0]])('reopens the form of an order, and says whether the last payment was refused (%s)', async (attemptEnded, shown) => {
    orderData = paidOrder({
      paymentStatus: 'failed', paymentFailureReason: 'payment_not_confirmed', submissionStatus: 'awaiting_payment',
      paymentProvider: 'sumup', sumupCheckoutId: 'sumup-refused',
    });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-refused', orderId: ORDER_ID, recoveryState: 'retryable', attemptEnded,
    }) });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    await waitFor(() => expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled());
    expect(screen.queryAllByText(itCore['jobBoard.assisted.card.errorRefused'])).toHaveLength(shown);
  });

  it('hears the retry allowed by a status check like the first attempt, and no longer the previous one', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-retry' });
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-retry', orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    const user = userEvent.setup();
    const payButton = () => screen.getByTestId('assisted-application-card-submit');
    const checkPayment = async () => {
      await user.click(await screen.findByTestId('assisted-application-card-check-payment'));
      // The new form is mounted first, then it reports that it is ready: only that counts as an enabled button.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      await waitFor(() => expect(payButton()).toBeEnabled());
    };
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    await waitFor(() => expect(payButton()).toBeEnabled());

    await user.click(screen.getByTestId('simulate-sumup-timeout'));
    expect(payButton()).toBeDisabled();
    await checkPayment();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.widgetAnswers).toHaveLength(2);

    act(() => mocks.widgetAnswers[0]('success'));
    expect(screen.getByRole('dialog', { name: 'SumUp' })).toBeTruthy();
    expect(payButton()).toBeEnabled();

    // The second attempt is uncertain too: its own check reaches the server.
    await user.click(screen.getByTestId('simulate-sumup-timeout'));
    expect(payButton()).toBeDisabled();
    await checkPayment();
    expect(mocks.fetch).toHaveBeenCalledTimes(3);

    orderData = paidOrder();
    await user.click(screen.getByTestId('wallet-success'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull());
    await screen.findByRole('button', { name: itCore['jobBoard.assisted.confirmConsent'] });
  });

  it('does not carry an invalid retry into a new order-page panel instance', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-invalid-new-instance' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-invalid-new-instance', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, orderId: ORDER_ID, checkoutId: 'sumup-invalid-new-instance', attemptRecorded: true,
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'pending', paymentProvider: 'sumup', orderId: ORDER_ID, recoveryState: 'pending',
      }) });
    const first = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');
    mocks.nextWidgetResponse = 'invalid';
    await userEvent.setup().click(submit);
    await waitFor(() => expect(mocks.widgetSubmit).toHaveBeenCalledTimes(1));
    expect(submit).toBeEnabled();

    first.unmount();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.paymentProcessing']);
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.widgetSubmit).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it('keeps a lost marker acknowledgement locked and does not claim client recovery', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-ack-lost' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-ack-lost', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockRejectedValueOnce(new Error('acknowledgement lost'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'pending', paymentProvider: 'sumup', orderId: ORDER_ID, recoveryState: 'pending',
      }) });
    const first = render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByRole('dialog', { name: 'SumUp' });
    const submit = await screen.findByTestId('assisted-application-card-submit');
    await userEvent.setup().click(submit);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    expect(mocks.widgetSubmit).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();

    first.unmount();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.paymentProcessing']);
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.widgetSubmit).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it('submits nothing and says why when the employer closed the ad while the form was open', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-closed-ad' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-closed-ad', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ ok: false, error: 'job_unavailable' }) });
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await userEvent.setup().click(await screen.findByTestId('assisted-application-card-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent(itCore['jobBoard.assisted.paymentJobUnavailable']);
    expect(screen.getByTestId('assisted-posting-closed-link')).toHaveAttribute('href', '/cerca-lavoro-ticino/');
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.widgetSubmit).not.toHaveBeenCalled();
    expect(mocks.trackEvent).toHaveBeenCalledWith('checkout_failed', expect.objectContaining({ reason: 'job_unavailable' }));
  });

  it('says that the ad closed when the check of an uncertain payment finds none under way', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-closed-ad' });
    mocks.fetch
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'sumup-closed-ad', orderId: ORDER_ID, recoveryState: 'retryable',
      }) })
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ ok: false, error: 'job_unavailable' }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await user.click(await screen.findByTestId('simulate-sumup-timeout'));
    await user.click(await screen.findByTestId('assisted-application-card-check-payment'));

    expect(await screen.findByTestId('assisted-posting-closed-link')).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent(itCore['jobBoard.assisted.paymentJobUnavailable']);
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.widgetSubmit).not.toHaveBeenCalled();
  });

  it('allows a manual retry after automatic SumUp recovery fails', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'legacy-checkout' });
    mocks.fetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: 'provider_unavailable' }) });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.paymentResumeError']);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', checkoutId: 'legacy-checkout', orderId: ORDER_ID, recoveryState: 'retryable',
    }) });
    await user.click(screen.getByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    await screen.findByRole('dialog', { name: 'SumUp' });
    expect(mocks.openWindow).not.toHaveBeenCalled();
  });

  it('retries the same order only after an explicit EXPIRED status, never after FAILED', async () => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'sumup', sumupCheckoutId: 'sumup-expired' });
    const terminalExpired = { ok: true, status: 200, json: async () => ({
      ok: true, status: 'terminal', paymentProvider: 'sumup', orderId: ORDER_ID,
      checkoutId: 'sumup-expired', recoveryState: 'terminal', terminalStatus: 'EXPIRED',
    }) };
    mocks.fetch.mockResolvedValueOnce(terminalExpired);
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);
    await screen.findByText(itCore['jobBoard.assisted.paymentProcessing']);
    expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledOnce();

    mocks.fetch.mockResolvedValueOnce(terminalExpired).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: ORDER_ID,
      checkoutId: 'sumup-replacement', recoveryState: 'retryable', amountCents: 399,
    }) });
    await user.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    expect(await screen.findByRole('dialog', { name: 'SumUp' })).toHaveTextContent('sumup-replacement');
    expect(JSON.parse(mocks.fetch.mock.calls[2][1]?.body as string)).toMatchObject({
      verifyPaymentStatus: true, retryTerminalCheckout: true, expectedCheckoutId: 'sumup-expired',
    });
  });

  it.each(['unmount', 'order-change', 'sdk-owner-change'])('does not transfer a delayed Stripe popup after %s', async (change) => {
    orderData = paidOrder({ paymentStatus: 'pending', submissionStatus: 'awaiting_payment', paymentProvider: 'stripe' });
    const popup = { closed: false, opener: null, location: { replace: vi.fn() }, close: vi.fn() };
    mocks.openWindow.mockReturnValue(popup);
    let resolveFetch!: (value: any) => void;
    const pending = new Promise((resolve) => { resolveFetch = resolve; });
    mocks.fetch.mockReturnValueOnce(pending);
    const view = render(<AssistedApplicationUpload key="first" orderId={ORDER_ID} />);
    fireEvent.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
    if (change === 'unmount') view.unmount();
    else if (change === 'order-change') view.rerender(<AssistedApplicationUpload key="second" orderId="another-order" />);
    else {
      const auth = mocks.getAuth.mock.results.at(-1)?.value;
      auth.currentUser = { uid: 'another-user', getIdToken: async () => 'another-token' };
    }
    await act(async () => {
      resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, status: 'open', paymentProvider: 'stripe',
        url: 'https://checkout.stripe.com/test/', orderId: ORDER_ID }) });
      await pending;
    });
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalled();
  });

  it('opens Stripe Checkout in a user-initiated popup and keeps the page as fallback', async () => {
    orderData = paidOrder({
      paymentStatus: 'pending',
      submissionStatus: 'awaiting_payment',
      paymentProvider: 'stripe',
      stripeCheckoutSessionId: 'cs_pending',
    });
    const replace = vi.fn();
    const popup = { closed: false, opener: null, location: { replace }, close: vi.fn() };
    mocks.openWindow.mockReturnValue(popup);
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, status: 'open', paymentProvider: 'stripe', url: 'https://checkout.stripe.com/cs_pending', orderId: ORDER_ID }),
    });
    const user = userEvent.setup();
    render(<AssistedApplicationUpload orderId={ORDER_ID} />);

    await user.click(await screen.findByRole('button', { name: itCore['jobBoard.assisted.pendingCta'] }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('https://checkout.stripe.com/cs_pending'));
    expect(mocks.openWindow).toHaveBeenCalledOnce();
    expect(mocks.openWindow.mock.calls[0][0]).toBe('about:blank');
    expect(mocks.openWindow.mock.calls[0][2]).toContain('popup');
  });
});
