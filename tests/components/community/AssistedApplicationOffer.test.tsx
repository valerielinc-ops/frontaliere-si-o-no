import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';

const mocks = vi.hoisted(() => ({
  trackAssistedApplicationEvent: vi.fn(),
}));

vi.mock('@/services/i18n', () => ({
  // The Terms and Privacy links are built with buildPath, which reads the locale.
  getLocale: () => 'it',
  useLocale: () => ['it'],
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      const translation = ({
        'common.close': 'Chiudi',
        'jobBoard.assisted.title': 'Vuoi delegare questa candidatura?',
        'jobBoard.assisted.body': 'Invia il CV e i dati necessari.',
        'jobBoard.assisted.copy.time_saved.title': 'Risparmia tempo sulla candidatura',
        'jobBoard.assisted.copy.time_saved.body': 'Inviaci il CV e risparmia tempo.',
        'jobBoard.assisted.copy.portal_relief.title': 'Preferisci non gestire il portale?',
        'jobBoard.assisted.copy.portal_relief.body': 'Ci occupiamo del portale quando possibile.',
        'jobBoard.assisted.copy.handled_for_you.title': 'Vuoi che ce ne occupiamo noi?',
        'jobBoard.assisted.copy.handled_for_you.body': 'Affidaci questa candidatura.',
        'jobBoard.assisted.benefit.hiringText': 'maggiori possibilità di essere assunto',
        'jobBoard.assisted.benefit.zeroSpam': 'Zero spam sulla tua email personale',
        'jobBoard.assisted.benefit.tailoredCv': 'CV su misura',
        'jobBoard.assisted.dossierTitle': 'Il tuo dossier, su misura',
        'jobBoard.assisted.dossierReady': 'Da approvare prima dell’invio',
        'jobBoard.assisted.jobDetails': 'Dettagli dell’annuncio',
        'jobBoard.assisted.jobLocation': 'Luogo',
        'jobBoard.assisted.jobSalary': 'Retribuzione',
        'jobBoard.assisted.jobContract': 'Contratto',
        'jobBoard.assisted.jobNotListed': 'Non indicato',
        'jobBoard.assisted.stepsLabel': 'Come funziona',
        'jobBoard.assisted.step1': 'Ci invii il CV',
        'jobBoard.assisted.step2': 'Prepariamo la candidatura',
        'jobBoard.assisted.step3': 'La inviamo quando possibile',
        'jobBoard.assisted.transparency': 'Nessuna garanzia di assunzione.',
        'jobBoard.assisted.externalCta': 'Candidati da solo, gratis',
        'jobBoard.assisted.paidCta': 'Delega l’invio',
        'jobBoard.assisted.paidCtaWithPrice': 'Delega l’invio · {price}',
        'jobBoard.assisted.paidLoading': 'Apro il pagamento…',
        'jobBoard.assisted.priceNote': 'Pagamento unico · nessun abbonamento',
        'jobBoard.assisted.disclaimer': 'Privacy prima dell’upload.',
        'jobBoard.concierge.offerLink': 'Cerchi più posizioni? Automatizza la tua ricerca di lavoro',
        'jobBoard.concierge.offerLinkHint': 'Cerchiamo le posizioni adatte, prepariamo candidature su misura e le inviamo dopo il tuo via libera.',
      }[key] || key);
      return Object.entries(values || {}).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, value),
        translation,
      );
    },
  }),
}));

vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  getAssistedApplicationCountdownDisclosure: vi.fn().mockResolvedValue(''),
  trackAssistedApplicationEvent: mocks.trackAssistedApplicationEvent,
}));

import AssistedApplicationOffer from '@/components/community/AssistedApplicationOffer';

function renderOffer(overrides: Partial<ComponentProps<typeof AssistedApplicationOffer>> = {}) {
  const props: ComponentProps<typeof AssistedApplicationOffer> = {
    jobId: 'job-42',
    companyId: 'company-acme',
    companyName: 'Acme',
    jobTitle: 'Responsabile operativo',
    variant: 'assisted_application',
    onChooseExternal: vi.fn(),
    onChoosePaid: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<AssistedApplicationOffer {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AssistedApplicationOffer', () => {
  it('shows one primary paid CTA, a clear free alternative, and records the price', () => {
    renderOffer();

    expect(screen.getByTestId('assisted-application-offer-paid')).toHaveTextContent(/Delega l’invio · 2,99/);
    expect(screen.getByTestId('assisted-application-offer-external')).toHaveTextContent('Candidati da solo, gratis');
    expect(screen.getByText('Pagamento unico · nessun abbonamento')).toBeTruthy();
    expect(mocks.trackAssistedApplicationEvent).toHaveBeenCalledWith(
      'assisted_application_offer_viewed',
      expect.objectContaining({ price_eur_cents: 299, jobId: 'job-42', companyId: 'company-acme' }),
    );
  });

  it('links the concierge offer to the canonical public landing', () => {
    renderOffer();

    expect(screen.getByRole('link', { name: 'Cerchi più posizioni? Automatizza la tua ricerca di lavoro' }))
      .toHaveAttribute('href', '/automatizza-ricerca-lavoro-svizzera/');
  });

  it.each([
    ['control', false],
    ['variant_7', true],
    ['proposal_5', true],
    ['proposal_b', true],
  ] as const)('renders the fixed Delega completa copy and %s layout', (layoutVariant, layoutExperimentActive) => {
    renderOffer({
      copyVariant: 'handled_for_you',
      layoutVariant,
      layoutExperimentActive,
      jobDetails: {
        location: 'Lugano',
        salary: 'CHF 6.000 / mese',
        contract: 'Tempo pieno',
        description: 'Una descrizione sintetica della posizione.',
      },
    });

    expect(screen.getByRole('heading', { name: 'Vuoi che ce ne occupiamo noi?' })).toBeTruthy();
    expect(screen.getByText('Affidaci questa candidatura.')).toBeTruthy();
    expect(screen.getByText(/3×/)).toBeTruthy();
    expect(screen.getByText('Zero spam sulla tua email personale')).toBeTruthy();
    expect(screen.getByTestId('assisted-application-job-details')).toHaveTextContent('Lugano');
    expect(screen.getByTestId('assisted-application-job-details')).toHaveTextContent('CHF 6.000 / mese');
    expect(screen.getByTestId('assisted-application-job-details')).toHaveTextContent('Tempo pieno');
    expect(screen.getByTestId('assisted-application-job-details')).toHaveTextContent('Una descrizione sintetica della posizione.');
    expect(screen.getByTestId('assisted-application-job-details').className).toMatch(/md:col-start-1/);
    expect(screen.getByText('Affidaci questa candidatura.').className).toMatch(/border-t/);
    expect(screen.queryByTestId('assisted-application-steps-timeline')).toBeNull();
    expect(screen.queryByText('Nessuna garanzia di assunzione.')).toBeNull();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-layout-variant', layoutVariant);
    expect(screen.getByTestId('assisted-application-offer-paid')).toHaveTextContent(/Delega l’invio · 2,99/);
    expect(mocks.trackAssistedApplicationEvent).toHaveBeenCalledWith(
      'assisted_application_offer_viewed',
      expect.objectContaining({
        copy_variant: 'handled_for_you',
        ...(layoutExperimentActive ? { layout_variant: layoutVariant } : {}),
      }),
    );
    if (layoutVariant === 'proposal_b') {
      expect(screen.getByTestId('assisted-application-job-details')).toHaveAttribute('data-job-panel-style', 'proposal_c');
    }
  });

  it('routes both choices and closes with Escape', () => {
    const props = renderOffer();

    fireEvent.click(screen.getByTestId('assisted-application-offer-paid'));
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(props.onChoosePaid).toHaveBeenCalledTimes(1);
    expect(props.onChooseExternal).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores the second click of a double click on the backdrop, but honours a later one', () => {
    let clock = 5_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const props = renderOffer();
    const backdrop = screen.getByTestId('assisted-application-offer');

    clock += 150;
    fireEvent.click(backdrop);
    expect(props.onClose).not.toHaveBeenCalled();

    clock += 1_000;
    fireEvent.click(backdrop);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    nowSpy.mockRestore();
  });

  it('keeps checkout errors visible to assist recovery', () => {
    renderOffer({ error: 'Non siamo riusciti ad avviare il pagamento.' });

    expect(screen.getByRole('alert')).toHaveTextContent('Non siamo riusciti ad avviare il pagamento.');
    // With the actions, which stay on screen while the card scrolls.
    expect(screen.getByTestId('assisted-application-offer-actions')).toContainElement(screen.getByRole('alert'));
  });

  it.each([true, false])('sends to the open ads when the employer closed this one (single screen: %s)', (unifiedCheckout) => {
    renderOffer({ unifiedCheckout, error: 'jobBoard.assisted.paymentJobUnavailable' });
    expect(screen.getByRole('alert')).toHaveTextContent('jobBoard.assisted.paymentJobUnavailable');
    expect(screen.getByRole('link', { name: 'jobBoard.backToList' })).toHaveAttribute('href', '/cerca-lavoro-ticino/');
    expect(screen.queryByRole('button', { name: 'jobBoard.assisted.checkoutRetry' })).toBeNull();
    cleanup();

    renderOffer({ unifiedCheckout, error: 'jobBoard.assisted.checkoutError' });
    expect(screen.queryByRole('link', { name: 'jobBoard.backToList' })).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'jobBoard.assisted.checkoutRetry' })).toHaveLength(unifiedCheckout ? 1 : 0);
  });

  it('pins both choices to the bottom of the card, so a short card never hides the free path', () => {
    // Live 2026-10-07: above Google's anchor ad the card was 550 px for 724 px of
    // content, and the free button sat below the fold.
    renderOffer();

    const actions = screen.getByTestId('assisted-application-offer-actions');
    expect(actions).toContainElement(screen.getByTestId('assisted-application-offer-paid'));
    expect(actions).toContainElement(screen.getByTestId('assisted-application-offer-external'));
    expect(actions.className).toMatch(/(^|\s)sticky(\s|$)/);
    expect(actions.className).toMatch(/(^|\s)bottom-0(\s|$)/);
    expect(actions.className).toMatch(/(^|\s)bg-surface(\s|$)/);
    // Inside the scrolling card, not outside it.
    const card = screen.getByRole('dialog');
    expect(card).toContainElement(actions);
  });

  it('leaves the body scroll and Escape to its host when embedded, and names who opened it', () => {
    document.body.style.overflow = 'auto';
    const props = renderOffer({
      embedded: true,
      variant: 'rewarded_ad',
      trigger: 'offerwall_first',
      externalLabel: 'Candidati da solo, gratis con un breve video',
    });

    // The host (RewardedApplicationOffer) holds the one scroll lock and Escape.
    expect(document.body.style.overflow).toBe('auto');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('assisted-application-offer-external'))
      .toHaveTextContent('Candidati da solo, gratis con un breve video');
    expect(mocks.trackAssistedApplicationEvent).toHaveBeenCalledWith('assisted_application_offer_viewed', {
      variant: 'rewarded_ad',
      copy_variant: 'handled_for_you',
      jobId: 'job-42',
      companyId: 'company-acme',
      price_eur_cents: 299,
      trigger: 'offerwall_first',
    });
    document.body.style.overflow = '';
  });
});
