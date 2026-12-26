import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const mockCalculateSimulation = vi.fn((..._args: any[]): any => ({
  netIncomeCH: 50000,
  netIncomeIT: 45000,
  delta: 5000,
  deltaPercent: 10,
}));

vi.mock('@/services/calculationService', () => ({
  calculateSimulation: (...args: any[]) => mockCalculateSimulation(...args),
}));

vi.mock('@/services/urlStateService', () => ({
  hasSimulationParams: vi.fn(() => false),
  decodeSimulationParams: vi.fn(() => null),
  cleanSimulationParams: vi.fn(),
}));

vi.mock('@/services/errorReporter', () => ({
  reportCaughtError: vi.fn(),
}));

vi.mock('@/services/analyticsProxy', () => ({
  Analytics: {
    trackCalculation: vi.fn(),
    trackFunnelStep: vi.fn(),
    trackDecisionMomentCompleted: vi.fn(),
    trackUIInteraction: vi.fn(),
  },
  unlockAchievement: vi.fn(),
}));

vi.mock('@/services/firestoreService', () => ({
  registerSimulationForSocialProof: vi.fn(() => Promise.resolve()),
}));

import { useSimulationState, SEO_LANDING_PRESETS } from '@/hooks/useSimulationState';
import { Analytics, unlockAchievement } from '@/services/analyticsProxy';
import { DEFAULT_INPUTS } from '@/constants';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import * as urlStateService from '@/services/urlStateService';
import * as firestoreService from '@/services/firestoreService';
import { flushAfterNextPaintForTests } from '@/services/afterNextPaint';
import type { ActiveTab } from '@/services/router';

describe('useSimulationState', () => {
  // The hook imports the service on demand: the first load takes real time,
  // which the fake timers below cannot advance.
  beforeAll(async () => {
    await import('@/services/calculationService');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // The hydration tests leave the URL mocks returning params.
    vi.mocked(urlStateService.hasSimulationParams).mockReturnValue(false);
    vi.mocked(urlStateService.decodeSimulationParams).mockReturnValue(null);
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // A user calculation waits for the next paint: finish it here, not in the
    // middle of the following test.
    await act(async () => {
      flushAfterNextPaintForTests();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it('initializes with DEFAULT_INPUTS and null result', () => {
    const { result } = renderHook(() => useSimulationState('calculator', null));

    expect(result.current.inputs.annualIncomeCHF).toBe(DEFAULT_INPUTS.annualIncomeCHF);
    expect(result.current.inputs.children).toBe(DEFAULT_INPUTS.children);
    expect(result.current.result).toBeNull();
    expect(result.current.urlHydrated.current).toBe(false);
  });

  it('exports correct interface shape', () => {
    const { result } = renderHook(() => useSimulationState('calculator', null));

    expect(typeof result.current.inputs).toBe('object');
    expect(typeof result.current.setInputs).toBe('function');
    expect(typeof result.current.handleCalculate).toBe('function');
    expect(typeof result.current.urlHydrated).toBe('object');
    expect(typeof result.current.setResult).toBe('function');
  });

  it('runs the initial calculation even when requestIdleCallback never fires', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 1));
    vi.stubGlobal('cancelIdleCallback', vi.fn());

    const { result } = renderHook(() => useSimulationState('calculator', null));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(result.current.result).toBeTruthy();
    expect(mockCalculateSimulation).toHaveBeenCalledTimes(1);
  });

  it('retries a failed initial calculation instead of leaving the result empty', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', vi.fn(() => 1));
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    mockCalculateSimulation.mockImplementationOnce(() => {
      throw new Error('transient calculation failure');
    });

    const { result } = renderHook(() => useSimulationState('calculator', null));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(result.current.result).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(result.current.result).toBeTruthy();
    expect(mockCalculateSimulation).toHaveBeenCalledTimes(2);
  });

  describe('handleCalculate', () => {
    it('calls calculateSimulation and sets result', async () => {
      const { result } = renderHook(() => useSimulationState('calculator', null));

      await act(async () => {
        await result.current.handleCalculate();
      });

      expect(mockCalculateSimulation).toHaveBeenCalledWith({ ...result.current.inputs, ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear() });
      expect(result.current.result).toBeTruthy();
      expect((result.current.result as any)?.netIncomeCH).toBe(50000);
      expect(unlockAchievement).toHaveBeenCalledWith('first_simulation');
      expect(unlockAchievement).toHaveBeenCalledWith('simulation_pro');
      expect(Analytics.trackFunnelStep).toHaveBeenCalledWith('calculate', expect.objectContaining({
        funnel: 'calculator',
      }));
    });

    it('does not record a conversion for an automatic recalculation', async () => {
      const { result } = renderHook(() => useSimulationState('forum', null));

      await act(async () => {
        await result.current.handleCalculate(false);
      });

      expect(result.current.result).toBeTruthy();
      expect(Analytics.trackCalculation).not.toHaveBeenCalled();
      expect(unlockAchievement).not.toHaveBeenCalled();
      expect(Analytics.trackFunnelStep).not.toHaveBeenCalled();
    });
  });

  describe('SEO landing presets', () => {
    it('applies preset when seoLanding is set and activeTab is calculator', () => {
      const { result } = renderHook(() =>
        useSimulationState('calculator', 'salary-60000'),
      );

      // The preset should have been applied
      expect(result.current.inputs.annualIncomeCHF).toBe(60000);
      expect(result.current.inputs.maritalStatus).toBe('SINGLE');
      expect(result.current.urlHydrated.current).toBe(true);
    });

    it('does not apply preset when activeTab is not calculator', () => {
      const { result } = renderHook(() =>
        useSimulationState('confronti', 'salary-60000'),
      );

      // Inputs should remain at defaults
      expect(result.current.inputs.annualIncomeCHF).toBe(DEFAULT_INPUTS.annualIncomeCHF);
    });

    it('SEO_LANDING_PRESETS has expected entries', () => {
      expect(SEO_LANDING_PRESETS['salary-60000']).toBeDefined();
      expect(SEO_LANDING_PRESETS['salary-80000']).toBeDefined();
      expect(SEO_LANDING_PRESETS['salary-100000']).toBeDefined();
      expect(SEO_LANDING_PRESETS['salary-60000-married-2kids'].children).toBe(2);
      expect(SEO_LANDING_PRESETS['salary-80000-over20km'].distanceZone).toBe('OVER_20KM');
    });
  });

  describe('URL hydration on activeTab change (issue #4307)', () => {
    it('re-runs hydration when activeTab flips to calculator in-session (not just on mount)', () => {
      // Simulates the job-board "netto stimato" deep-link: the SPA is
      // already mounted on a non-calculator tab, then the user navigates
      // to the calculator tab within the same session (no remount) with
      // ?reddito=&cantone= present in the URL.
      vi.mocked(urlStateService.hasSimulationParams).mockReturnValue(true);
      vi.mocked(urlStateService.decodeSimulationParams).mockReturnValue({ annualIncomeCHF: 75000 });

      const { result, rerender } = renderHook(
        ({ activeTab }: { activeTab: 'calculator' | 'forum' }) => useSimulationState(activeTab, null),
        { initialProps: { activeTab: 'forum' } },
      );

      // Not on the calculator tab yet: hydration must not fire.
      expect(result.current.inputs.annualIncomeCHF).toBe(DEFAULT_INPUTS.annualIncomeCHF);
      expect(result.current.urlHydrated.current).toBe(false);

      rerender({ activeTab: 'calculator' });

      expect(result.current.inputs.annualIncomeCHF).toBe(75000);
      expect(result.current.urlHydrated.current).toBe(true);
      expect(urlStateService.cleanSimulationParams).toHaveBeenCalled();
    });

    it('does not hydrate while activeTab stays off calculator', () => {
      vi.mocked(urlStateService.hasSimulationParams).mockReturnValue(true);
      vi.mocked(urlStateService.decodeSimulationParams).mockReturnValue({ annualIncomeCHF: 75000 });

      const { result, rerender } = renderHook(
        ({ activeTab }: { activeTab: 'forum' | 'confronti' }) => useSimulationState(activeTab, null),
        { initialProps: { activeTab: 'forum' } },
      );

      rerender({ activeTab: 'confronti' });

      expect(result.current.inputs.annualIncomeCHF).toBe(DEFAULT_INPUTS.annualIncomeCHF);
      expect(result.current.urlHydrated.current).toBe(false);
    });
  });

  describe('setInputs', () => {
    it('updates inputs and triggers auto-recalculate', async () => {
      const { result } = renderHook(() => useSimulationState('calculator', null));

      // First interaction triggers initial calc, then input change triggers recalc
      await act(async () => {
        result.current.setInputs(prev => ({ ...prev, annualIncomeCHF: 90000 }));
      });

      // Wait for the auto-recalculate effect
      // The first mount skips recalc, but the second setInputs should trigger it
      expect(result.current.inputs.annualIncomeCHF).toBe(90000);
    });
  });

  describe('screens that do not show the result', () => {
    const renderOn = (initialTab: ActiveTab) => renderHook(
      ({ activeTab }: { activeTab: ActiveTab }) => useSimulationState(activeTab, null),
      { initialProps: { activeTab: initialTab } },
    );

    it('does not run the initial calculation', async () => {
      vi.useFakeTimers();
      const { result } = renderOn('job-board');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(mockCalculateSimulation).not.toHaveBeenCalled();
      expect(result.current.result).toBeNull();
    });

    it('calculates at once, without events, on the way into the calculator', async () => {
      // Idle never fires: only an immediate run beats the 2.5 s fallback.
      vi.stubGlobal('requestIdleCallback', vi.fn(() => 1));
      vi.stubGlobal('cancelIdleCallback', vi.fn());
      const { result, rerender } = renderOn('job-board');

      rerender({ activeTab: 'calculator' });
      await waitFor(() => expect(result.current.result).toBeTruthy());

      expect(mockCalculateSimulation).toHaveBeenCalledTimes(1);
      expect(Analytics.trackFunnelStep).not.toHaveBeenCalled();
      expect(Analytics.trackCalculation).not.toHaveBeenCalled();
    });

    it('retries a calculation that fails after the visitor left and came back', async () => {
      vi.useFakeTimers();
      let idle = () => {};
      vi.stubGlobal('requestIdleCallback', vi.fn((callback: () => void) => { idle = callback; return 1; }));
      vi.stubGlobal('cancelIdleCallback', vi.fn());
      mockCalculateSimulation.mockImplementationOnce(() => {
        throw new Error('transient calculation failure');
      });
      const { result, rerender } = renderOn('calculator');

      // Away and back before the first calculation has settled.
      act(() => idle());
      rerender({ activeTab: 'job-board' });
      rerender({ activeTab: 'calculator' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(result.current.result).toBeTruthy();
      expect(mockCalculateSimulation).toHaveBeenCalledTimes(2);
    });

    it('keeps changed inputs for the calculator without calculating them', async () => {
      const { result, rerender } = renderOn('job-board');

      await act(async () => {
        result.current.setInputsAutomatic((prev) => ({ ...prev, annualIncomeCHF: 93_000 }));
      });
      expect(mockCalculateSimulation).not.toHaveBeenCalled();

      rerender({ activeTab: 'calculator' });
      await waitFor(() => expect(result.current.result).toBeTruthy());

      expect(mockCalculateSimulation).toHaveBeenCalledTimes(1);
      expect(mockCalculateSimulation).toHaveBeenCalledWith(expect.objectContaining({ annualIncomeCHF: 93_000 }));
    });

    it('still refreshes a result already calculated, so it never comes back stale', async () => {
      const { result, rerender } = renderOn('calculator');
      await act(async () => {
        await result.current.handleCalculate(false);
      });

      rerender({ activeTab: 'job-board' });
      await act(async () => {
        result.current.setInputsAutomatic((prev) => ({ ...prev, annualIncomeCHF: 93_000 }));
      });

      await waitFor(() => expect(mockCalculateSimulation)
        .toHaveBeenLastCalledWith(expect.objectContaining({ annualIncomeCHF: 93_000 })));
    });

    it('calculates when the caller says the screen shows the result', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useSimulationState('confronti', null, true));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });

      expect(result.current.result).toBeTruthy();
    });
  });

  describe('changes nobody asked for', () => {
    const expectNoConversionEvent = () => {
      expect(Analytics.trackCalculation).not.toHaveBeenCalled();
      expect(Analytics.trackFunnelStep).not.toHaveBeenCalled();
      expect(Analytics.trackDecisionMomentCompleted).not.toHaveBeenCalled();
      expect(unlockAchievement).not.toHaveBeenCalled();
      expect(firestoreService.registerSimulationForSocialProof).not.toHaveBeenCalled();
    };

    it.each(['setInputsAutomatic', 'applyProfileInputs'] as const)(
      '%s recalculates without any conversion event',
      async (setter) => {
        const { result } = renderHook(() => useSimulationState('calculator', null));

        await act(async () => {
          result.current[setter]((prev) => ({ ...prev, customExchangeRate: 1.0712 }));
        });
        await waitFor(() => expect(result.current.result).toBeTruthy());

        expect(mockCalculateSimulation).toHaveBeenCalledWith(expect.objectContaining({ customExchangeRate: 1.0712 }));
        expectNoConversionEvent();
      },
    );

    it('leaves nothing pending when the automatic value equals the current one', async () => {
      const { result } = renderHook(() => useSimulationState('calculator', null));

      // The refresh every five minutes usually returns the same rate.
      await act(async () => {
        result.current.setInputsAutomatic((prev) => prev);
      });
      expect(mockCalculateSimulation).not.toHaveBeenCalled();

      await act(async () => {
        result.current.setInputsAutomatic((prev) => ({ ...prev, customExchangeRate: 1.0712 }));
      });
      await waitFor(() => expect(result.current.result).toBeTruthy());
      expectNoConversionEvent();
    });

    it('a change made by the visitor still records the whole conversion', async () => {
      const { result } = renderHook(() => useSimulationState('calculator', null));

      await act(async () => {
        result.current.setInputs((prev) => ({ ...prev, annualIncomeCHF: 90_000 }));
      });
      act(() => flushAfterNextPaintForTests());

      await waitFor(() => expect(firestoreService.registerSimulationForSocialProof).toHaveBeenCalledTimes(1));
      expect(Analytics.trackCalculation).toHaveBeenCalledTimes(1);
      for (const step of ['simulation_start', 'calculate', 'simulation_complete']) {
        expect(Analytics.trackFunnelStep).toHaveBeenCalledWith(step, expect.anything());
      }
      expect(unlockAchievement).toHaveBeenCalledWith('first_simulation');
    });
  });
});
