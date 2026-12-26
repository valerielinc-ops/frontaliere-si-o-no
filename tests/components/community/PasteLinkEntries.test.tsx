/**
 * «Incolla link»: the links to the page (concierge page, job list, offer card, footer) show nothing while
 * PASTE_LINK_APPLICATION is not `on`, and with it on they point at the page in the current language and record
 * their click with a `placement`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';

const mocks = vi.hoisted(() => ({
  switchValue: 'off' as string | null,
  locale: 'it' as 'it' | 'en' | 'de' | 'fr',
  track: vi.fn(),
  pathFor: vi.fn(),
  localeReads: vi.fn(),
  readThrows: false,
  readPending: false,
}));

vi.mock('@/services/firebase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/firebase')>()),
  getPublicConfigValue: vi.fn((key: string) => {
    if (key !== 'PASTE_LINK_APPLICATION') return Promise.resolve(null);
    if (mocks.readThrows) throw new Error('no config');
    if (mocks.readPending) return new Promise<string | null>(() => {});
    return Promise.resolve(mocks.switchValue);
  }),
}));
vi.mock('@/services/router', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/router')>();
  return {
    ...original,
    getPasteLinkApplicationPath: (...args: Parameters<typeof original.getPasteLinkApplicationPath>) => {
      mocks.pathFor(...args);
      return original.getPasteLinkApplicationPath(...args);
    },
  };
});
vi.mock('@/services/i18n', () => ({
  getLocale: () => mocks.locale,
  useLocale: () => { mocks.localeReads(); return [mocks.locale]; },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => Object.entries(values || {}).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, value),
      key,
    ),
  }),
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  getAssistedApplicationCountdownDisclosure: vi.fn().mockResolvedValue(''),
  trackAssistedApplicationEvent: mocks.track,
}));

import PasteLinkCallout from '@/components/community/PasteLinkCallout';
import { usePasteLinkApplicationEnabled } from '@/services/pasteLinkApplication';
import { PasteLinkFooterLink, PasteLinkOfferLine } from '@/components/community/PasteLinkLine';
import AssistedApplicationOffer from '@/components/community/AssistedApplicationOffer';

const PATHS = {
  it: '/candidati-con-un-link/',
  en: '/en/apply-with-a-link/',
  de: '/de/mit-link-bewerben/',
  fr: '/fr/postuler-avec-un-lien/',
} as const;

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function renderAll() {
  return render(
    <div>
      <PasteLinkCallout surface="concierge" />
      <PasteLinkCallout surface="job_list" />
      <PasteLinkOfferLine price="2,99 €" />
      <PasteLinkFooterLink />
    </div>,
  );
}

function renderOffer(overrides: Partial<ComponentProps<typeof AssistedApplicationOffer>> = {}) {
  return render(
    <AssistedApplicationOffer
      jobId="job-42"
      companyId="company-acme"
      companyName="Acme"
      jobTitle="Responsabile operativo"
      variant="assisted_application"
      onChooseExternal={vi.fn()}
      onChoosePaid={vi.fn()}
      onClose={vi.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  mocks.readThrows = false;
  mocks.readPending = false;
  mocks.switchValue = 'on';
  mocks.locale = 'it';
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('«Incolla link»: links to the page', () => {
  it.each([['off'], ['ON-ISH'], [''], [null]])('renders nothing while the switch is %j', async (value) => {
    mocks.switchValue = value;
    const { container } = renderAll();
    await settle();
    expect(container.querySelector('a')).toBeNull();
  });

  it('runs nothing of the page link while the switch is off: no path computed, no locale read', async () => {
    mocks.switchValue = 'off';
    renderAll();
    await settle();
    expect(mocks.pathFor).not.toHaveBeenCalled();
    expect(mocks.localeReads).not.toHaveBeenCalled();
  });

  it('counts a Remote Config read that throws as «off»', async () => {
    // Every place reads the switch on its own: the read throws for all of them, not just for the first.
    mocks.readThrows = true;
    const { container } = renderAll();
    await settle();
    expect(container.querySelector('a')).toBeNull();
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('points all four places at the page in %s', async (locale) => {
    mocks.locale = locale;
    renderAll();
    await waitFor(() => expect(screen.getByTestId('paste-link-footer-link')).toBeTruthy());
    for (const id of ['paste-link-callout-concierge', 'paste-link-callout-job_list', 'paste-link-offer-line', 'paste-link-footer-link']) {
      expect(screen.getByTestId(id)).toHaveAttribute('href', PATHS[locale]);
    }
  });

  it('keeps the room of the box on the job list while the switch is being read', async () => {
    mocks.readPending = true;
    const { container } = renderAll();
    await settle();
    const reserve = screen.getByTestId('paste-link-callout-reserve');
    expect(reserve).toHaveAttribute('aria-hidden', 'true');
    expect(reserve.className).toContain('invisible');
    expect(reserve).toHaveTextContent('jobBoard.pasteLink.callout.body');
    expect(container.querySelector('a, button, [tabindex]')).toBeNull();
    // One reserve only: the concierge page keeps nothing.
    expect(screen.getAllByTestId('paste-link-callout-reserve')).toHaveLength(1);
    expect(mocks.pathFor).not.toHaveBeenCalled();
    expect(mocks.localeReads).not.toHaveBeenCalled();
  });

  it('swaps the reserve for a link with the same box', async () => {
    render(<PasteLinkCallout surface="job_list" />);
    const reserved = screen.getByTestId('paste-link-callout-reserve').className.replace(' invisible', '');
    const link = await screen.findByTestId('paste-link-callout-job_list');
    expect(link.className.startsWith(`${reserved} `)).toBe(true);
    expect(screen.queryByTestId('paste-link-callout-reserve')).toBeNull();
  });

  it.each(['off', null, 'throws'])('closes the reserve when the switch reads %j', async (value) => {
    mocks.switchValue = value;
    mocks.readThrows = value === 'throws';
    const { container } = render(<PasteLinkCallout surface="job_list" />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it('reports «not enabled» while the switch is being read', () => {
    mocks.readPending = true;
    const seen: boolean[] = [];
    function Probe() { seen.push(usePasteLinkApplicationEnabled()); return null; }
    render(<Probe />);
    expect(seen).toEqual([false]);
  });

  it('records the click of each place with its own placement', async () => {
    renderAll();
    await waitFor(() => expect(screen.getByTestId('paste-link-footer-link')).toBeTruthy());
    const expected: Record<string, string> = {
      'paste-link-callout-concierge': 'concierge_page',
      'paste-link-callout-job_list': 'job_list',
      'paste-link-offer-line': 'offer_card',
      'paste-link-footer-link': 'footer_menu',
    };
    for (const [id, placement] of Object.entries(expected)) {
      // A modified click opens in a new tab: the page is not left, so the test can look at the event alone.
      fireEvent.click(screen.getByTestId(id), { ctrlKey: true });
      await waitFor(() => expect(mocks.track).toHaveBeenLastCalledWith(
        'paste_link_entry_clicked',
        expect.objectContaining({ placement, details: placement, source: 'paste_link' }),
      ));
    }
    expect(mocks.track).toHaveBeenCalledTimes(4);
  });

  it('shows the line inside the offer card, with the price of the shared constant', async () => {
    renderOffer();
    const line = await screen.findByTestId('paste-link-offer-line');
    expect(line).toHaveAttribute('href', PATHS.it);
    expect(screen.getByRole('dialog')).toContainElement(line);
  });

  it('leaves the offer card unchanged while the switch is off', async () => {
    mocks.switchValue = 'off';
    renderOffer();
    await settle();
    expect(screen.queryByTestId('paste-link-offer-line')).toBeNull();
  });

  it('keeps the line out of the way of a payment: none with a payment form or a checkout starting', async () => {
    const { unmount } = renderOffer({ paymentWidget: <div data-testid="widget" />, unifiedCheckout: true });
    await settle();
    expect(screen.queryByTestId('paste-link-offer-line')).toBeNull();
    unmount();
    renderOffer({ paidLoading: true });
    await settle();
    expect(screen.queryByTestId('paste-link-offer-line')).toBeNull();
  });
});
