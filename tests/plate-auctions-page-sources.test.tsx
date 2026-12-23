/** The hydrated plate page shows nothing of a source the listing does not publish. */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlateAuctionsPage } from '@/components/pages/PlateAuctionsPage';
import { buildPlateAuctionPath } from '@/services/plateAuctions/paths';

const row = (sourceKey: string, plate: string, price: number) => ({
  id: plate.toLowerCase(), sourceKey, canton: sourceKey, platePrefix: sourceKey, normalizedPlate: plate, currentBidChf: price,
  bidCount: 3, auctionStatus: 'active', dataConfidence: 'partial', officialAuctionUrl: 'https://example.ch/', sourceFetchedAt: '2026-12-20T10:00:00.000Z',
});
const source = (plateCode: string, status: string) => ({ canton: plateCode, plateCode, officialUrl: 'https://example.ch/', status, rowCount: 1 });

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, locale: 'it' as const }) }));

vi.mock('@/services/runtimeArticleResolution', () => ({ articlesApiBase: () => '' }));

vi.mock('@/services/plateAuctions/api', async (importActual) => ({
  ...(await importActual<typeof import('@/services/plateAuctions/api')>()),
  fetchPlateAuctionSnapshot: vi.fn(async () => ({
    schema: 1,
    complete: true,
    generatedAt: '2026-12-20T10:00:00.000Z',
    sources: { ge: source('GE', 'blocked'), gr: source('GR', 'active') },
    auctions: [row('GE', 'GE100', 4321), row('GR', 'GR100', 800)],
    history: [row('GE', 'GE200', 8765)],
    counts: { active: 1, upcoming: 0, closed: 0, finalsVerified: 0, cantonsWithData: 1 },
  })),
  fetchPlateAuctionEditorialSnapshot: vi.fn(async () => null),
}));

vi.mock('@/components/shared/AdSenseBanner', () => ({ default: () => null }));

async function open(canton: string) {
  window.history.pushState({}, '', buildPlateAuctionPath({ locale: 'it', view: 'canton', canton }));
  const view = render(<PlateAuctionsPage />);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy());
  return view;
}

describe('plate auctions page and unpublished sources', () => {
  it('lists and summarises the rows of a verified source', async () => {
    const { container, unmount } = await open('GR');
    expect(screen.getByTestId('plate-canton-summary').textContent).toMatch(/con un prezzo: 1/);
    expect(container.textContent).toContain('GR100');
    unmount();
  });

  it('neither lists nor summarises a blocked source that still has rows', async () => {
    const { container, unmount } = await open('GE');
    expect(screen.queryByTestId('plate-canton-summary')).toBeNull();
    expect(container.textContent).not.toMatch(/GE100|GE200|4.?321|8.?765/);
    unmount();
  });
});
