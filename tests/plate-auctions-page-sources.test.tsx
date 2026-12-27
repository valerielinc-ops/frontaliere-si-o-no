/** The hydrated plate page reads one source state: the registry and the feed together. */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlateAuctionsPage } from '@/components/pages/PlateAuctionsPage';
import { fetchPlateAuctionSnapshot, parsePlateAuctionApiSnapshot, PLATE_AUCTION_DETAIL_SEED_ID } from '@/services/plateAuctions/api';
import { buildPlateAuctionPath } from '@/services/plateAuctions/paths';
import { plateCantonHeading, plateDetailHeading, plateDirectoryHeading, plateRankingsHeading, ticinoNextAuction } from '@/services/plateAuctions/cantonPage';

const row = (sourceKey: string, plate: string, price: number) => ({
  id: plate.toLowerCase(), sourceKey, canton: sourceKey, platePrefix: sourceKey, normalizedPlate: plate, currentBidChf: price,
  bidCount: 3, auctionStatus: 'active', dataConfidence: 'partial', officialAuctionUrl: 'https://example.ch/',
  sourceFetchedAt: '2026-12-20T10:00:00.000Z', endsAt: '2099-01-05T10:00:00.000Z',
});
const final = (sourceKey: string, plate: string, price: number) => ({
  ...row(sourceKey, plate, price), auctionStatus: 'sold', dataConfidence: 'verified', finalPriceChf: price,
  finalPriceVerifiedAt: '2026-12-19T10:00:00.000Z', endsAt: '2026-12-19T09:00:00.000Z',
});
const source = (plateCode: string, status: string) => ({ canton: plateCode, plateCode, officialUrl: 'https://example.ch/', status, rowCount: 1 });

// The registry calls Ticino active; the feed says its last reading failed.
vi.mock('@/data/plate-auction-sources-registry.json', () => ({ default: { sources: {
  ge: { plateCode: 'GE', status: 'blocked' }, gr: { plateCode: 'GR', status: 'active' }, ti: { plateCode: 'TI', status: 'active' },
} } }));

const i18n = vi.hoisted(() => ({ locale: 'it' as 'it' | 'de' }));
vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, locale: i18n.locale }) }));

vi.mock('@/services/runtimeArticleResolution', () => ({ articlesApiBase: () => '' }));

vi.mock('@/services/plateAuctions/api', async (importActual) => ({
  ...(await importActual<typeof import('@/services/plateAuctions/api')>()),
  fetchPlateAuctionSnapshot: vi.fn(async () => ({
    schema: 1,
    complete: true,
    generatedAt: '2026-12-20T10:00:00.000Z',
    sources: {
      ge: source('GE', 'blocked'),
      gr: source('GR', 'active'),
      ti: { ...source('TI', 'fetch_failed'), lastSuccessAt: '2026-12-16T17:13:58.284Z' },
    },
    auctions: [row('GE', 'GE100', 4321), row('GR', 'GR100', 800), row('TI', 'TI100', 950)],
    // Verified finals live in the history only; the blocked one must not be counted.
    history: [row('GE', 'GE200', 8765), final('GR', 'GR700', 7000), final('GR', 'GR700', 7000), final('GE', 'GE700', 9900)],
    counts: { active: 3, upcoming: 0, closed: 0, finalsVerified: 0, cantonsWithData: 3 },
  })),
  fetchPlateAuctionEditorialSnapshot: vi.fn(async () => null),
}));

vi.mock('@/components/shared/AdSenseBanner', async (importActual) => ({
  ...(await importActual<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

async function open(path: Parameters<typeof buildPlateAuctionPath>[0]) {
  window.history.pushState({}, '', buildPlateAuctionPath(path));
  const view = render(<PlateAuctionsPage />);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy());
  return view;
}

describe('plate auctions page and source states', () => {
  it('keeps the rows of a source whose last reading failed, and dates that reading', async () => {
    const { container, unmount } = await open({ locale: 'it', view: 'canton', canton: 'TI' });
    const summary = screen.getByTestId('plate-canton-summary').textContent;
    expect(summary).toMatch(/con un prezzo: 1/);
    expect(summary).toContain('16 dic 2026');
    expect(container.textContent).toContain('TI100');
    unmount();
  });

  it('lists the feed reading and the official next-auction status on the Ticino page', async () => {
    vi.mocked(fetchPlateAuctionSnapshot).mockImplementationOnce(async () => {
      const snapshot = await fetchPlateAuctionSnapshot();
      return { ...snapshot, auctions: [
        { ...final('TI', 'TI100', 950), closedAt: '2026-12-19T09:00:00Z' },
        { ...row('TI', 'TI200', 600), auctionStatus: 'closed', bidCount: 0, closedAt: '2026-12-19T09:00:00Z' },
      ] } as typeof snapshot;
    });
    await open({ locale: 'it', view: 'canton', canton: 'TI' });
    expect(screen.getByRole('link', { name: 'TI100' }).closest('li')?.textContent).toMatch(/Ultimo prezzo letto CHF\s950 · Chiusura/);
    expect(screen.getByRole('link', { name: 'TI200' }).closest('li')?.textContent).toBe('TI200 · Chiusura 19 dic 2026');
    expect(screen.getByRole('link', { name: 'non ancora annunciata' }).getAttribute('href')).toBe('https://www.carieauktion.ti.ch/ecari-auktion/');
  });

  it('expires a published date after midnight in Switzerland', () => {
    const date = new Date().getUTCFullYear() + '-12-27';
    const schedule = { date, verifiedOn: date, url: 'https://example.ch/' };
    expect(ticinoNextAuction('it', new Date(date + 'T22:59:00Z'), schedule).status).toContain('27 dic');
    expect(ticinoNextAuction('it', new Date(date + 'T23:00:00Z'), schedule).status).toBe('non ancora annunciata');
  });

  it('neither lists, summarises nor counts a blocked source that still has rows', async () => {
    const canton = await open({ locale: 'it', view: 'canton', canton: 'GE' });
    expect(screen.queryByTestId('plate-canton-summary')).toBeNull();
    expect(canton.container.textContent).not.toMatch(/GE100|GE200|4.?321|8.?765/);
    canton.unmount();
    const hub = await open({ locale: 'it' });
    // Active auctions: GR and TI, not GE; one final (the GR one, read twice in the history); two cantons with data.
    expect(screen.getByLabelText('Riepilogo aste').textContent).toMatch(/^2Aste attive1Finali certificate2 \/ 26/);
    hub.unmount();
  });

  it('keeps the page of a blocked plate as dated readings, never as a running auction', async () => {
    const { container, unmount } = await open({ locale: 'it', view: 'detail', canton: 'GE', plate: 'GE100' });
    const text = container.textContent || '';
    expect(text).toContain('GE100');
    expect(text).toContain('Non verificato');
    expect(text).not.toContain('Dati live');
    expect(text).not.toContain('2099');
    expect(screen.getByText('Andamento delle letture')).toBeTruthy();
    expect(text).toContain('20 dic 2026');
    unmount();
  });

  it('shows the H1 the static page serves on rankings, catalogue and single plate', async () => {
    const cases = [
      [{ locale: 'it', view: 'rankings' }, plateRankingsHeading('it')],
      [{ locale: 'it', view: 'directory', canton: 'GR' }, plateDirectoryHeading('it', 'Grigioni')],
      [{ locale: 'it', view: 'detail', canton: 'GR', plate: 'GR100' }, plateDetailHeading('it', 'GR100', 'Grigioni')],
    ] as const;
    for (const [path, heading] of cases) {
      const view = await open(path);
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(heading));
      view.unmount();
    }
  });

  it('reads a status outside the vocabulary as degraded instead of dropping the source', () => {
    const entry = {
      canton: 'Ticino', plateCode: 'TI', officialUrl: 'https://example.ch/', accessMethod: 'html-scrape', fetchFrequency: 'PT6H',
      timezone: 'Europe/Zurich', parserVersion: '1', rateLimit: 'x', termsOfUse: 'x', owner: 'x', status: 'fetch_failed', rowCount: 1,
    };
    const parsed = parsePlateAuctionApiSnapshot({ schema: 1, generatedAt: '2026-12-20T10:00:00.000Z', sources: { ti: entry }, auctions: [] });
    expect(parsed.sources.ti.status).toBe('degraded');
  });
});

describe('handoff from the served page to the live one', () => {
  const scrollTo = (y: number) => Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
  let served: HTMLElement;

  beforeEach(() => {
    served = document.createElement('main');
    served.className = 'plate-auction-static';
    document.body.appendChild(served);
    window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it' }));
  });
  afterEach(() => {
    cleanup();
    served.remove();
    scrollTo(0);
    i18n.locale = 'it';
    vi.restoreAllMocks();
  });

  // The feed has answered: give the page every chance to swap before looking.
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  const live = () => screen.queryByTestId('plate-auctions-page');

  it('swaps at once when the reader is at the top', async () => {
    scrollTo(150);
    render(<PlateAuctionsPage />);
    await waitFor(() => expect(live()).toBeTruthy());
    expect(served.style.display).toBe('none');
  });

  it('keeps the served page under a reader who scrolled down, until they come back up', async () => {
    scrollTo(1800);
    render(<PlateAuctionsPage />);
    await settle();
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(live()).toBeNull();
    expect(served.style.display).toBe('');
    expect(screen.getByRole('status')).toBeTruthy();

    scrollTo(0);
    act(() => { window.dispatchEvent(new Event('scroll')); });
    await waitFor(() => expect(live()).toBeTruthy());
    expect(served.style.display).toBe('none');
  });

  it('shows the page of the served link followed while waiting, not the one that was landed on', async () => {
    scrollTo(1800);
    render(<PlateAuctionsPage />);
    await settle();
    // What the global click interceptor does: pushState without popstate, served main removed, scroll to the top.
    window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it', view: 'canton', canton: 'GR' }));
    served.remove();
    scrollTo(0);
    act(() => { window.dispatchEvent(new Event('scroll')); });
    await waitFor(() => expect(live()).toBeTruthy());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(plateCantonHeading('it', 'Grigioni'));
  });

  it('keeps the rankings filters when the reader comes back up on the page they landed on', async () => {
    window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it', view: 'rankings' }));
    scrollTo(1800);
    render(<PlateAuctionsPage />);
    await settle();
    scrollTo(0);
    act(() => { window.dispatchEvent(new Event('scroll')); });
    await waitFor(() => expect(live()).toBeTruthy());
    expect(live()?.getAttribute('data-query-state')).toMatch(/^final:week:/);
  });

  // With no served page to swap away either: the reader reached the rankings from another view of the app.
  it.each([true, false])('keeps the rankings filters when the language changes on the live page (served page: %s)', async (servedPage) => {
    if (!servedPage) served.remove();
    window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it', view: 'rankings' }));
    const view = render(<PlateAuctionsPage />);
    await waitFor(() => expect(live()?.getAttribute('data-query-state')).toMatch(/^final:week:/));
    // What an in-place language switch does: the address is rewritten without popstate, then the copy changes.
    window.history.replaceState({}, '', buildPlateAuctionPath({ locale: 'de', view: 'rankings' }));
    i18n.locale = 'de';
    view.rerender(<PlateAuctionsPage />);
    await settle();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(plateRankingsHeading('de')));
    expect(live()?.getAttribute('data-query-state')).toMatch(/^final:week:/);
  });

  it('follows the served link also when the first reading failed and the retry brought the data', async () => {
    vi.mocked(fetchPlateAuctionSnapshot).mockRejectedValueOnce(new Error('offline'));
    scrollTo(1800);
    render(<PlateAuctionsPage />);
    const retry = await screen.findByRole('button');
    window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it', view: 'canton', canton: 'GR' }));
    served.remove();
    fireEvent.click(retry);
    await waitFor(() => expect(live()).toBeTruthy());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(plateCantonHeading('it', 'Grigioni'));
  });

  it('gives up the wait when the reader leaves the page', async () => {
    scrollTo(1800);
    const listen = vi.spyOn(window, 'addEventListener');
    const view = render(<PlateAuctionsPage />);
    await settle();
    const waits = listen.mock.calls.flatMap(([type, , options]) => (type === 'scroll' && typeof options === 'object' && options.signal ? [options.signal] : []));
    expect(waits).toHaveLength(1);
    view.unmount();
    // The listener leaves with the page, not only the answer it would have given.
    expect(waits[0].aborted).toBe(true);
    const seed = vi.spyOn(document, 'getElementById');
    scrollTo(0);
    window.dispatchEvent(new Event('scroll'));
    await settle();
    // Handing the data over starts by reading the served seed: nobody does it any more.
    expect(seed).not.toHaveBeenCalledWith(PLATE_AUCTION_DETAIL_SEED_ID);
  });

  it('hands nothing over to a page left before the feed answered', async () => {
    scrollTo(0);
    const view = render(<PlateAuctionsPage />);
    view.unmount();
    const seed = vi.spyOn(document, 'getElementById');
    await settle();
    expect(seed).not.toHaveBeenCalledWith(PLATE_AUCTION_DETAIL_SEED_ID);
  });
});
