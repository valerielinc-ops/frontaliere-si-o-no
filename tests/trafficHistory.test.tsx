/**
 * Tests for TrafficHistory component — verifies public read-model loading and
 * that a missing reading stays missing: no minutes or hours are made up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import TrafficHistory from '@/components/guide/TrafficHistory';

vi.mock('@/services/errorReporter', () => ({
  reportCaughtError: vi.fn(),
}));

const mockFetch = vi.fn();

// ─── Helpers ────────────────────────────────────────────────────

function mockHistoryResponse(history: Record<string, unknown>, sampleCounts: Record<string, unknown> = {}) {
  return { ok: true, json: async () => ({ history, sampleCounts }) };
}

// ─── Tests ──────────────────────────────────────────────────────

describe('TrafficHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
  });

  it('says that readings are missing when the public read model has no data', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse({}));

    render(<TrafficHistory />);

    await waitFor(() => {
      expect(screen.getByText(/misure insufficienti/i)).toBeInTheDocument();
    }, { timeout: 5000 });

    expect(screen.getByText(/mappa dei tempi/i)).toBeInTheDocument();
  });

  it('says that readings are missing when the public read model throws', async () => {
    mockFetch.mockRejectedValue(new Error('Network error'));

    render(<TrafficHistory />);

    await waitFor(() => {
      expect(screen.getByText(/misure insufficienti/i)).toBeInTheDocument();
    }, { timeout: 5000 });
  });

  it('shows real data badge when the public read model has an aggregate', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse({
      'Chiasso - Strada': { 1: { 7: 12, 8: 18 } },
    }));

    render(<TrafficHistory />);

    await waitFor(() => {
      expect(screen.getByText(/dati reali/i)).toBeInTheDocument();
    }, { timeout: 5000 });
  });

  it('shows loading state initially', () => {
    mockFetch.mockImplementation(() => new Promise(() => {})); // never resolves

    render(<TrafficHistory />);

    expect(screen.getByText(/caricamento/i)).toBeInTheDocument();
  });

  it('shows no minutes and no hour for a below-threshold sample', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse({}));

    render(<TrafficHistory />);

    await waitFor(() => {
      expect(screen.getByText(/misure insufficienti/i)).toBeInTheDocument();
    }, { timeout: 5000 });
    expect(screen.queryByText(/\d+ min/)).not.toBeInTheDocument();
    expect(screen.queryByText(/(Lun|Mar|Mer|Gio|Ven) \d+:00/)).not.toBeInTheDocument();
  });

  it('names the best and worst hour from measured cells with enough readings', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse(
      { 'Chiasso - Strada': { 1: { 7: 12, 8: 0 }, 2: { 17: 18 }, 3: { 18: 40 } } },
      { 'Chiasso - Strada': { 1: { 7: 9, 8: 5 }, 2: { 17: 4 }, 3: { 18: 1 } } },
    ));

    render(<TrafficHistory />);

    // Zero minutes is a measure; the single 40-minute reading is not a pattern.
    expect(await screen.findByText('Lun 8:00')).toBeInTheDocument();
    expect(screen.getByText('0 min')).toBeInTheDocument();
    expect(screen.getByText('Mar 17:00')).toBeInTheDocument();
    expect(screen.getByText('18 min')).toBeInTheDocument();
  });

  it('names no hour when every measured cell is the same', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse(
      { 'Chiasso - Strada': { 1: { 7: 3, 8: 3 } } },
      { 'Chiasso - Strada': { 1: { 7: 9, 8: 9 } } },
    ));

    render(<TrafficHistory />);

    expect(await screen.findByText(/dati reali/i)).toBeInTheDocument();
    expect(screen.queryByText(/Lun \d+:00/)).not.toBeInTheDocument();
  });

  it('does not turn an aggregate without a wait reading into zero-minute history', async () => {
    mockFetch.mockResolvedValue(mockHistoryResponse({
      'Chiasso - Strada': { 1: {} },
    }));

    render(<TrafficHistory />);

    await waitFor(() => {
      expect(screen.getByText(/misure insufficienti/i)).toBeInTheDocument();
    }, { timeout: 5000 });
    expect(screen.queryByText(/^0 min$/)).not.toBeInTheDocument();
  });
});
