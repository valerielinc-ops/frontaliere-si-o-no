/**
 * useSimulationState — Manages fiscal simulation state extracted from App.tsx
 *
 * Handles:
 * - Simulation inputs and result
 * - URL hydration of simulation parameters
 * - SEO landing preset application
 * - Deferred initial calculation with timeout/retry recovery
 * - Auto-recalculate when inputs change
 * - handleCalculate (lazy imports calculationService)
 */
import { useState, useEffect, useRef, useCallback, useMemo, type Dispatch, type SetStateAction, type MutableRefObject } from 'react';
import { DEFAULT_INPUTS } from '@/constants';
import { SimulationInputs, SimulationResult } from '@/types';
import { decodeSimulationParams, hasSimulationParams, cleanSimulationParams } from '@/services/urlStateService';
import { reportCaughtError } from '@/services/errorReporter';
import { resilientImport } from '@/services/resilientImport';
import { runAfterNextPaint } from '@/services/afterNextPaint';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import type { SeoLandingId, ActiveTab } from '@/services/router';
import { withDerivedHousehold, withOtherParentDefault } from '@/services/calculatorHousehold';
import { readSavedInputs, savedDelta, writeSavedInputs } from '@/components/calculator/savedInputs';

// Unlike every other lazily-loaded service module in this codebase
// (exchangeRateService/authService/authorProfileService/behaviorTracker/
// fuelPricesService/jobViewsService/clarity — all wrap via resilientImport),
// this was a bare `import()` with no retry/reload recovery (#4645, fixed by
// wrapping in resilientImport below). resilientImport still rethrows once its
// own retry/reload budget is exhausted, and the two fire-and-forget callers
// below (the idle initial calc and the auto-recalculate effect) called
// handleCalculate() with no `.catch()` — that rethrow surfaced as an
// unhandled TypeError straight to PostHog instead of self-healing (#5084).
const lazyCalculate = () =>
 resilientImport(() => import('@/services/calculationService'), (m) => typeof m.calculateSimulation === 'function');

const INITIAL_CALCULATION_TIMEOUT_MS = 2500;
const INITIAL_CALCULATION_RETRY_DELAY_MS = 1000;
const INITIAL_CALCULATION_MAX_ATTEMPTS = 3;

import { Analytics, unlockAchievement } from '@/services/analyticsProxy';

export const SEO_LANDING_PRESETS: Record<SeoLandingId, Partial<SimulationInputs>> = {
 'salary-40000': { annualIncomeCHF: 40000, maritalStatus: 'SINGLE', children: 0, familyMembers: 1, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', age: 30, spouseWorks: false },
 'salary-60000': { annualIncomeCHF: 60000, maritalStatus: 'SINGLE', children: 0, familyMembers: 1, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', age: 35, spouseWorks: false },
 'salary-80000': { annualIncomeCHF: 80000, maritalStatus: 'SINGLE', children: 0, familyMembers: 1, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', age: 35, spouseWorks: false },
 'salary-100000': { annualIncomeCHF: 100000, maritalStatus: 'SINGLE', children: 0, familyMembers: 1, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', age: 40, spouseWorks: false },
 'salary-120000': { annualIncomeCHF: 120000, maritalStatus: 'SINGLE', children: 0, familyMembers: 1, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', age: 42, spouseWorks: false },
 'salary-60000-old': { annualIncomeCHF: 60000, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' },
 'salary-60000-new': { annualIncomeCHF: 60000, frontierWorkerType: 'NEW' },
 'salary-80000-old': { annualIncomeCHF: 80000, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' },
 'salary-80000-new': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW' },
 'salary-100000-old': { annualIncomeCHF: 100000, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' },
 'salary-100000-new': { annualIncomeCHF: 100000, frontierWorkerType: 'NEW' },
 'salary-60000-married-2kids': { annualIncomeCHF: 60000, maritalStatus: 'MARRIED', children: 2, familyMembers: 4, spouseWorks: false, age: 38 },
 'salary-80000-married-2kids': { annualIncomeCHF: 80000, maritalStatus: 'MARRIED', children: 2, familyMembers: 4, spouseWorks: false, age: 40 },
 'salary-100000-married-2kids': { annualIncomeCHF: 100000, maritalStatus: 'MARRIED', children: 2, familyMembers: 4, spouseWorks: false, age: 42 },
 'salary-80000-over20km': { annualIncomeCHF: 80000, distanceZone: 'OVER_20KM' },
 'salary-80000-within20km': { annualIncomeCHF: 80000, distanceZone: 'WITHIN_20KM' },
 'salary-60000-over20km': { annualIncomeCHF: 60000, distanceZone: 'OVER_20KM' },
 'salary-60000-within20km': { annualIncomeCHF: 60000, distanceZone: 'WITHIN_20KM' },
 'salary-100000-over20km': { annualIncomeCHF: 100000, distanceZone: 'OVER_20KM' },
 'salary-100000-within20km': { annualIncomeCHF: 100000, distanceZone: 'WITHIN_20KM' },
 'new-frontier-over20km': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM', maritalStatus: 'SINGLE', children: 0, familyMembers: 1, age: 38, spouseWorks: false },
 'net-comparison-2025-2026-within20km': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', maritalStatus: 'SINGLE', children: 0, familyMembers: 1, age: 38, spouseWorks: false },
 'net-comparison-g-vs-b-within20km': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM', maritalStatus: 'SINGLE', children: 0, familyMembers: 1, age: 38, spouseWorks: false },
 'net-comparison-2025-2026-over20km': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM', maritalStatus: 'SINGLE', children: 0, familyMembers: 1, age: 38, spouseWorks: false },
 'net-comparison-g-vs-b-over20km': { annualIncomeCHF: 80000, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM', maritalStatus: 'SINGLE', children: 0, familyMembers: 1, age: 38, spouseWorks: false },
 // SeasonalNaspiSimulator owns its own local input state — no generic
 // calculator preset applies here.
 'seasonal-vs-annual-naspi': {},
};

export interface SimulationState {
 inputs: SimulationInputs;
 setInputs: Dispatch<SetStateAction<SimulationInputs>>;
 /** Come setInputs, per i cambi che la persona non ha chiesto (cambio, profilo): nessun evento di conversione e niente da salvare. */
 setInputsAutomatic: Dispatch<SetStateAction<SimulationInputs>>;
 /** Come setInputsAutomatic, per la precompilazione dal profilo: da lì, in questa visita, il browser non salva. */
 applyProfileInputs: Dispatch<SetStateAction<SimulationInputs>>;
 result: SimulationResult | null;
 setResult: Dispatch<SetStateAction<SimulationResult | null>>;
 handleCalculate: (userInitiated?: boolean) => Promise<void>;
 urlHydrated: MutableRefObject<boolean>;
}

export function useSimulationState(
 activeTab: ActiveTab,
 seoLanding: SeoLandingId | null,
 // Whether this screen shows the result. Where it does not, the calculation
 // service and its tariff tables stay unloaded.
 resultNeeded: boolean = activeTab === 'calculator',
): SimulationState {
 // Restore what this browser remembers, unless the page or the link brings its
 // own figures: an SEO landing preset or shared URL params always start from
 // the defaults.
 const [inputs, setInputs] = useState<SimulationInputs>(() => (
  seoLanding || (typeof window === 'undefined') || hasSimulationParams()
   ? DEFAULT_INPUTS
   : { ...DEFAULT_INPUTS, ...readSavedInputs() }
 ));
 // Set only by a change to what gets remembered, so visiting a landing or a
 // link (and the automatic exchange rate) never overwrites it.
 const persistRequested = useRef(false);
 // Il profilo è già la memoria di chi lo ha: se precompila il modulo, una
 // modifica a mano non deve portare nel browser anche stipendio e nucleo.
 const prefilledFromProfile = useRef(false);
 const [result, setResult] = useState<SimulationResult | null>(null);

 const urlHydrated = useRef(false);
 const hasHydrated = useRef(false);
 const initialCalcDone = useRef(false);
 const initialCalcInFlight = useRef(false);
 const calculationRequested = useRef(false);
 // Retry of the effect run now on screen: a calculation still in flight can fail
 // after the visitor has left the calculator and come back.
 const retryInitialCalcRef = useRef<() => void>(() => {});
 // True once a render had no use for the result: the initial calculation is
 // then run on the way into a screen that shows it, not at first load.
 const openedWithoutResult = useRef(false);
 const landingAppliedRef = useRef<SeoLandingId | null>(null);
 // True when the next inputs change should be attributed to a user action.
 // Stays false for URL hydration, SEO preset prefill, and the deferred initial
 // auto-calc — those produce a result but no `input_start`/`calculate` funnel
 // event, otherwise `calculate` over-fires vs `input_start` (see funnel report
 // 2026-05-25: 5 input_start / 219 calculate).
 const nextRecalcIsUser = useRef(false);

 // handleCalculate
 // `userInitiated` defaults to true so existing callers (InputCard
 // onCalculate button, tests, anything passing no args) keep firing the
 // funnel events. Internal call sites that auto-recalc on hydration /
 // preset / first-interaction pass false to avoid inflating `calculate`.
 const handleCalculate = useCallback(async (userInitiated = true) => {
 calculationRequested.current = true;
 if (userInitiated) {
 // INP: a user change (preset tap, keystroke, "Calcola") reaches this
 // effect in the same task as the tap, and the calculation, the analytics
 // and the `setResult` re-render all ran before the browser could paint
 // the tapped control (1.2 s of processing on the 75k preset, Pixel 5,
 // CPU 4x). The result does not need that frame: compute after it.
 // Automatic runs (idle initial calc, hydration) keep their timing.
 await new Promise<void>((resolve) => runAfterNextPaint(resolve));
 // Funnel step fired BEFORE the heavy calc so we measure the click-to-result
 // latency in PostHog and capture users who abort mid-calculation.
 Analytics.trackFunnelStep('simulation_start', {
 funnel: 'calculator',
 worker_type: inputs.frontierWorkerType.toLowerCase(),
 });
 }
 const { calculateSimulation } = await lazyCalculate();
 const res = calculateSimulation({ ...withOtherParentDefault(inputs), ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear() });
 setResult(res);
 initialCalcDone.current = true;
 if (userInitiated) {
 import('@/services/firestoreService')
 .then(m => m.registerSimulationForSocialProof())
 .catch((e) => reportCaughtError(e, 'simulation.socialProof'));
 unlockAchievement('first_simulation');
 unlockAchievement('simulation_pro');
 // Automatic hydration/idle recalculation still produces the result card,
 // but it is not evidence of an intentional conversion. Keep completion
 // events tied to an explicit calculation so `generate_lead` and
 // `simulation_complete` reflect a real user action.
 Analytics.trackCalculation(
 inputs.frontierWorkerType.toLowerCase() as 'old' | 'new',
 inputs.annualIncomeCHF,
 inputs.children > 0
 );
 Analytics.trackFunnelStep('calculate', {
 funnel: 'calculator',
 worker_type: inputs.frontierWorkerType.toLowerCase(),
 });
 Analytics.trackFunnelStep('simulation_complete', {
  funnel: 'calculator',
  worker_type: inputs.frontierWorkerType.toLowerCase(),
  has_children: inputs.children > 0,
 });
  Analytics.trackDecisionMomentCompleted('calculator', 'simulation');
 }
 }, [inputs]);

 const handleCalculateRef = useRef<SimulationState['handleCalculate']>(handleCalculate);
 useEffect(() => {
  handleCalculateRef.current = handleCalculate;
 }, [handleCalculate]);

 // Hydrate simulation inputs from URL query params. Re-runs on activeTab
 // change (not just mount) so an in-session SPA deep-link into the
 // calculator — e.g. the job-board "netto stimato" widget's
 // `?reddito=...&cantone=...` link (issue #4307) — actually hydrates
 // `inputs`, not just the URL bar. Idempotent: cleanSimulationParams()
 // strips recognized params after the first successful hydrate, so a
 // later activeTab flip with no simulation params left is a no-op.
 useEffect(() => {
 if (activeTab !== 'calculator') return;
 if (hasSimulationParams()) {
 const decoded = decodeSimulationParams(window.location.search);
 if (decoded && Object.keys(decoded).length > 0) {
 urlHydrated.current = true;
 setInputs(prev => withDerivedHousehold(prev, { ...prev, ...decoded }, decoded.familyMembers !== undefined));
 cleanSimulationParams();
 Analytics.trackUIInteraction('calcolatore', 'url-state', 'hydrate', 'auto', Object.keys(decoded).join(','));
 }
 }
 }, [activeTab]);

 // Apply SEO landing presets when seoLanding changes
 useEffect(() => {
 if (activeTab !== 'calculator') return;
 if (!seoLanding) return;
 if (landingAppliedRef.current === seoLanding) return;
 landingAppliedRef.current = seoLanding;
 urlHydrated.current = true;
 const preset = SEO_LANDING_PRESETS[seoLanding];
 if (preset) {
 setInputs(prev => withDerivedHousehold(prev, { ...prev, ...preset }, preset.familyMembers !== undefined));
 setResult(null);
 Analytics.trackUIInteraction('seo', 'landing', 'prefill', 'auto', seoLanding);
 }
 }, [activeTab, seoLanding]);

 // Deferred initial auto-calculation: fired at first IDLE after boot, NOT on
 // first user interaction.
 // CLS fix (#3529): the previous trigger was the first pointerdown/keydown/
 // scroll/touchstart. `scroll` never sets `hadRecentInput`, so mounting the
 // result card + newsletter CTA (~1.1k px on mobile, ResultsView column on
 // desktop) exactly while the user was scrolling counted fully as CLS — the
 // reason field p75 CLS was 0.26 (mobile) / 0.30 (desktop) while the lab,
 // which never scrolls, measured 0.012–0.18. Worse, the window listener used
 // capture:true, so the consent dialog's internal scroll event fired it at
 // ~2.5s anyway for every first-visit EEA session (boot-path deferral was
 // already moot for those). Firing at idle (~1–2.5s, still after LCP/boot
 // work) mounts the result area while the user is still at the top in the
 // vast majority of sessions, so the growth happens below the fold where
 // layout shifts don't count.
 // Only where the result is shown: it used to run on every page of the site and
 // downloaded the withholding tariffs with it.
 useEffect(() => {
 if (!resultNeeded) {
  openedWithoutResult.current = true;
  return;
 }
 if (initialCalcDone.current) return;
 let idleId: number | undefined;
 let fallbackTimer: number | undefined;
 let retryTimer: number | undefined;
 let attempts = 0;
 let cancelled = false;

 const clearFallbackTimer = () => {
  if (fallbackTimer !== undefined) {
   clearTimeout(fallbackTimer);
   fallbackTimer = undefined;
  }
 };

 const scheduleRetry = () => {
  if (cancelled || initialCalcDone.current || retryTimer !== undefined || attempts >= INITIAL_CALCULATION_MAX_ATTEMPTS) return;
  retryTimer = window.setTimeout(() => {
   retryTimer = undefined;
   runInitialCalc();
  }, INITIAL_CALCULATION_RETRY_DELAY_MS);
 };
 retryInitialCalcRef.current = scheduleRetry;

 const runInitialCalc = () => {
 if (cancelled || initialCalcDone.current || initialCalcInFlight.current) return;
 attempts += 1;
 initialCalcInFlight.current = true;
 clearFallbackTimer();
 // Not user-initiated — fires at idle on any page, even when the
 // visitor never touched a calculator input. Fire-and-forget: catch
 // so a stale-deploy chunk-load failure (resilientImport exhausts its
 // retry/reload and rethrows) reports via reportCaughtError instead of
 // surfacing as an unhandled rejection straight to PostHog (#5084, same
 // gap #4645 fixed for the bare `import()` this now wraps).
 // Keep the latest callback so a retry uses hydrated/prefilled inputs rather
 // than the first render's default snapshot.
 handleCalculateRef.current(false)
  .then(() => {
   initialCalcDone.current = true;
  })
  .catch((e) => {
   reportCaughtError(e, 'simulation.initialCalc');
   retryInitialCalcRef.current();
  })
  .finally(() => {
   initialCalcInFlight.current = false;
  });
 };
 if (openedWithoutResult.current) {
  // Coming from another section: the visitor is already waiting for the figures.
  runInitialCalc();
 } else {
  if (typeof requestIdleCallback === 'function') {
   idleId = requestIdleCallback(runInitialCalc, { timeout: INITIAL_CALCULATION_TIMEOUT_MS });
  }
  // requestIdleCallback is not guaranteed to run in every browser/runtime
  // (and can be throttled in background tabs), so keep an independent hard
  // deadline instead of making the initial result depend on it exclusively.
  fallbackTimer = window.setTimeout(runInitialCalc, INITIAL_CALCULATION_TIMEOUT_MS);
 }
 return () => {
 cancelled = true;
 if (idleId !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
 clearFallbackTimer();
 if (retryTimer !== undefined) clearTimeout(retryTimer);
 };
 }, [resultNeeded]);

 // Auto-recalculate when inputs change (skip first mount — handled above).
 // Only attribute to user when the prior setInputs was a real user input
 // change (nextRecalcIsUser flipped by setInputsUser below).
 useEffect(() => {
 if (!hasHydrated.current) {
 hasHydrated.current = true;
 return;
 }
 const userInitiated = nextRecalcIsUser.current;
 nextRecalcIsUser.current = false;
 // No result asked for yet and none on screen: the initial calculation will
 // start from these inputs when the calculator opens.
 if (!resultNeeded && !calculationRequested.current) return;
 // Fire-and-forget from an effect — same unhandled-rejection risk as
 // runInitialCalc above, so the same catch applies here.
 handleCalculate(userInitiated).catch((e) => reportCaughtError(e, 'simulation.autoRecalc'));
 }, [inputs]);

 useEffect(() => {
 if (!persistRequested.current || prefilledFromProfile.current) return;
 persistRequested.current = false;
 writeSavedInputs(inputs);
 }, [inputs]);

 // Wrapped setInputs that marks the next auto-recalculate as user-initiated.
 // SEO preset + URL hydration use the raw setInputs and stay attribution-free.
 const setInputsUser: SimulationState['setInputs'] = useCallback((next) => {
 nextRecalcIsUser.current = true;
 setInputs(prev => {
  const value = withDerivedHousehold(prev, typeof next === 'function' ? next(prev) : next);
  if (JSON.stringify(savedDelta(value)) !== JSON.stringify(savedDelta(prev))) persistRequested.current = true;
  return value;
 });
 }, []);

 // For what changes without a gesture (exchange rate, profile): the result
 // follows, but it is not a calculation the visitor asked for.
 const setInputsAutomatic: SimulationState['setInputs'] = useCallback((next) => {
  setInputs(prev => withDerivedHousehold(prev, typeof next === 'function' ? next(prev) : next));
 }, []);

 const applyProfileInputs: SimulationState['setInputs'] = useCallback((next) => {
  prefilledFromProfile.current = true;
  setInputsAutomatic(next);
 }, [setInputsAutomatic]);

 return { inputs, setInputs: setInputsUser, setInputsAutomatic, applyProfileInputs, result, setResult, handleCalculate, urlHydrated };
}
