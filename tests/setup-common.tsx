import { resetStaticHeadAuthorityForTests } from '../services/seo/staticHeadAuthority';

// Tests that opt-in to `// @vitest-environment node` (e.g. build-plugin
// utilities that need to call `esbuild` directly — esbuild requires a real
// `TextEncoder`/`Uint8Array` invariant that JSDOM breaks) skip this entire
// file's window/document setup. The vi.mock(...) calls are side-effect-free
// at the module-mock registry level and remain registered even in node env.
const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';

// A component test that leaves `fetch` unstubbed must never reach production:
// on 2026-12-23 one of them wrote 657 fake «Candidati» clicks through the real
// recordApplicationIntent function. Firestore is guarded too: the public view
// counters write to it over REST, and its rules accept anonymous writes, so a
// mounted job page would count a view for a fixture. Tests that stub `fetch`
// are not affected.
const PRODUCTION_BACKEND = /^https:\/\/(?:firestore\.googleapis\.com|[^/]+\.(?:cloudfunctions\.net|run\.app))(?:[/:?]|$)/i;
const guarded = Symbol.for('frontaliere.test-fetch-guard');
type GuardedFetch = typeof fetch & { [guarded]?: true };
if (typeof globalThis.fetch === 'function' && !(globalThis.fetch as GuardedFetch)[guarded]) {
  const realFetch = globalThis.fetch;
  const guardedFetch: GuardedFetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (PRODUCTION_BACKEND.test(url)) throw new TypeError(`blocked in tests: ${url}`);
    return realFetch(input, init);
  };
  guardedFetch[guarded] = true;
  globalThis.fetch = guardedFetch;
}

// The crawler pipeline reads the pages of ads gone from a listing before it
// retires them (scripts/lib/unlisted-closure-check.mjs): a test that wants it
// sets the variable back and stubs `fetch`.
process.env.CRAWLER_CLOSURE_CHECK ??= '0';

// JSDOM does not implement ResizeObserver; mock it to prevent error-boundary crashes.
if (HAS_DOM) {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Mock window.matchMedia (not available in jsdom)
if (HAS_DOM) Object.defineProperty(window, 'matchMedia', {
 writable: true,
 value: vi.fn().mockImplementation((query: string) => ({
 matches: false,
 media: query,
 onchange: null,
 addListener: vi.fn(),
 removeListener: vi.fn(),
 addEventListener: vi.fn(),
 removeEventListener: vi.fn(),
 dispatchEvent: vi.fn(),
 })),
});

// JSDOM does not implement scrollTo; avoid noisy "Not implemented" warnings.
if (HAS_DOM) Object.defineProperty(window, 'scrollTo', {
 writable: true,
 value: vi.fn(),
});

// JSDOM does not implement Element.scrollIntoView. Components that call it
// inside requestAnimationFrame after mount (TrafficAlerts initial-crossing
// scroll, etc.) throw an unhandled TypeError that with `isolate: false` can
// leak into the worker context and trip later tests in the same thread.
if (HAS_DOM && typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
 Element.prototype.scrollIntoView = function () { /* noop in JSDOM */ };
}

// Mock localStorage
const store: Record<string, string> = {};
if (HAS_DOM) Object.defineProperty(globalThis, 'localStorage', {
 value: {
 getItem: (key: string) => store[key] ?? null,
 setItem: (key: string, val: string) => { store[key] = val; },
 removeItem: (key: string) => { delete store[key]; },
 clear: () => { Object.keys(store).forEach(k => delete store[k]); },
 key: (index: number) => Object.keys(store)[index] ?? null,
 get length() { return Object.keys(store).length; },
 },
});

// Mock Firebase
vi.mock('@/services/firebase', () => ({
 app: {},
 analytics: null,
 db: {},
 getApp: vi.fn(async () => ({})),
 getConfigValue: vi.fn(async () => ''),
 getPublicConfigValue: vi.fn(async () => ''),
 fetchAndActivate: vi.fn(async () => false),
 createTrace: vi.fn(async () => null),
 measureTrace: vi.fn(async (_name: string, fn: () => Promise<any>) => fn()),
}));

// Mock the real Firebase SDK packages so they never initialise in tests
vi.mock('firebase/analytics', () => ({
 getAnalytics: vi.fn(() => ({})),
 logEvent: vi.fn(),
 setUserId: vi.fn(),
 setUserProperties: vi.fn(),
 isSupported: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('firebase/performance', () => ({
 getPerformance: vi.fn(() => ({})),
 trace: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), putAttribute: vi.fn(), putMetric: vi.fn() })),
}));

// Mock Auth Service
vi.mock('@/services/authService', () => ({
 useAuth: () => ({
 user: null,
 loading: false,
 signIn: vi.fn(),
 signOut: vi.fn(),
 signInFacebook: vi.fn(),
 logout: vi.fn(),
 }),
 signInWithGoogle: vi.fn(),
 signInWithFacebook: vi.fn(),
 signOut: vi.fn(),
 getUserDisplayName: () => '',
 getUserPhotoURL: (_user?: any, _uid?: string) => null,
 getAuthEmail: (user: any) => user?.email || user?.providerData?.find((provider: any) => provider?.email)?.email || null,
 getLinkedProviders: vi.fn(() => []),
 isEmailLinkSignIn: vi.fn(async () => false),
 signInWithNewsletterEmailLink: vi.fn(async () => null),
 promptOneTap: vi.fn(() => Promise.resolve()),
 eagerAuth: vi.fn(() => Promise.resolve(null)),
 cancelOneTap: vi.fn(),
 renderGoogleButton: vi.fn(),
 deleteCurrentUser: vi.fn(),
 consumeFacebookProfilePrefill: vi.fn(() => null),
 renderGoogleButtonWithReadiness: vi.fn(() => Promise.resolve(false)),
 isLinkedInSignInAvailable: vi.fn(() => Promise.resolve(false)),
 signInWithLinkedIn: vi.fn(() => Promise.resolve(null)),
}));

// Mock Analytics — use a caching Proxy so every Analytics.anyMethod() call gets
// the SAME stable vi.fn() instance (needed for toHaveBeenCalledWith assertions)
// while automatically covering methods added after this file was written.
// Named entries override the proxy for methods that tests explicitly assert on.
const _analyticsMockCache = new Map<string, ReturnType<typeof vi.fn>>();
const _analyticsStableMock = {
 init: vi.fn(),
 isInitialized: false,
 trackPageView: vi.fn(),
 trackCalculation: vi.fn(),
 trackTabNavigation: vi.fn(),
 trackSettingsChange: vi.fn(),
 trackFocusMode: vi.fn(),
 trackComparatorView: vi.fn(),
 trackUIInteraction: vi.fn(),
 trackApiDiagnostics: vi.fn(),
 trackError: vi.fn(),
 trackAppError: vi.fn(),
 trackErrorPageView: vi.fn(),
 initGlobalErrorTracking: vi.fn(),
 trackInputChange: vi.fn(),
 trackSelectContent: vi.fn(),
 trackShare: vi.fn(),
 trackSearch: vi.fn(),
 trackGenerateLead: vi.fn(),
 trackBorderFilter: vi.fn(),
 trackMunicipalityView: vi.fn(),
 trackExpense: vi.fn(),
 trackPensionPlanner: vi.fn(),
 trackExternalLink: vi.fn(),
 trackChartInteraction: vi.fn(),
 trackBorderTimeSelection: vi.fn(),
 trackMapInteraction: vi.fn(),
 trackNewsletter: vi.fn(),
 setWorkerType: vi.fn(),
 setUserPreferences: vi.fn(),
 trackFunnelStep: vi.fn(),
 trackConsentChange: vi.fn(),
} as Record<string, unknown>;
const _analyticsProxy = new Proxy(_analyticsStableMock, {
 get(target, prop: string) {
  if (prop in target) return (target as Record<string, unknown>)[prop];
  if (!_analyticsMockCache.has(prop)) _analyticsMockCache.set(prop, vi.fn());
  return _analyticsMockCache.get(prop);
 },
});
vi.mock('@/services/analytics', () => ({
 Analytics: _analyticsProxy,
 extractAppFrames: vi.fn((stack: string) => stack ? 'mock-file.ts:1:1' : ''),
 parseBrowserInfo: vi.fn(() => 'Chrome/125'),
 decodeReactError: vi.fn((msg: string) => msg),
}));

// Mock Consent Service
vi.mock('@/services/consentService', () => ({
 setDefaultConsent: vi.fn(),
 hasConsent: vi.fn(() => true),
 getConsent: vi.fn(() => ({ analytics: true, advertising: false, timestamp: Date.now() })),
 isAnalyticsGranted: vi.fn(() => false),
 isAdvertisingGranted: vi.fn(() => false),
 acceptAll: vi.fn(),
 rejectAll: vi.fn(),
 updateConsent: vi.fn(),
 revokeConsent: vi.fn(),
 onConsentChange: vi.fn(() => () => {}),
}));

// Mock PostHog
vi.mock('@/services/posthog', () => ({
 initPostHog: vi.fn(),
 captureEvent: vi.fn(),
 capturePageView: vi.fn(),
 identifyUser: vi.fn(),
}));

// Mock Web Vitals
vi.mock('@/services/webVitals', () => ({
 initWebVitals: vi.fn(),
}));

// Mock Prefetch
vi.mock('@/services/prefetch', () => ({
 prefetchTab: vi.fn(),
 prefetchOnIdle: vi.fn(),
}));

// Mock SEO Service
vi.mock('@/services/seoService', () => ({
 updateMetaTags: vi.fn(),
 trackSectionView: vi.fn(),
 applyNotFoundSeo: vi.fn(),
}));

// Mock Leaflet
vi.mock('leaflet', () => ({
 default: {
 divIcon: vi.fn(() => ({})),
 icon: vi.fn(() => ({})),
 marker: vi.fn(() => ({ addTo: vi.fn(), bindPopup: vi.fn() })),
 map: vi.fn(() => ({ setView: vi.fn(), addLayer: vi.fn() })),
 tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
 Icon: {
 Default: {
 prototype: {},
 mergeOptions: vi.fn(),
 },
 },
 },
 divIcon: vi.fn(() => ({})),
 icon: vi.fn(() => ({})),
 Icon: {
 Default: {
 prototype: {},
 mergeOptions: vi.fn(),
 },
 },
}));

vi.mock('react-leaflet', () => ({
 MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
 TileLayer: () => <div data-testid="tile-layer" />,
 Marker: ({ children }: any) => <div data-testid="marker">{children}</div>,
 // CircleMarker used by BorderMunicipalitiesMap.tsx / TrafficAlerts.tsx border-crossing
 // markers (issue #4892) — was missing here, so any test rendering those components
 // would get `undefined` as the element type. Popup children rendered directly (no
 // portal), same as Marker above, so popup content is queryable without simulating a click.
 CircleMarker: ({ children }: any) => <div data-testid="circle-marker">{children}</div>,
 Popup: ({ children }: any) => <div data-testid="popup">{children}</div>,
 // Tooltip used by LivabilityMap.tsx and destructured by the shared MapCanvas
 // shell, which reads the whole react-leaflet surface once on load.
 Tooltip: ({ children }: any) => <div data-testid="tooltip">{children}</div>,
 useMap: () => ({ setView: vi.fn(), fitBounds: vi.fn(), flyTo: vi.fn() }),
}));

// ─── Global isolation guards (isolate: false — all files share one module registry per worker)
// These run around EVERY test in EVERY file in the worker.

beforeEach(() => {
  if (HAS_DOM) {
    const runtime = window as Window & { __ftAdLoaders?: Record<string, { dispose?: () => void }>; __ftAdRequests?: unknown; __ftAdsConsentDecision?: unknown };
    for (const loader of Object.values(runtime.__ftAdLoaders || {})) loader.dispose?.();
    delete runtime.__ftAdLoaders;
    delete runtime.__ftAdRequests;
    delete runtime.__ftAdsConsentDecision;
  }

  if (!HAS_DOM) return;
  // Reset URL to root so router/navigation tests don't bleed URL state into each other.
  // If window.location was replaced by Object.defineProperty (as in router.test.ts),
  // this replaceState call only reaches the real history; files that do their own
  // cleanup via afterAll will handle the custom location object.
  try { window.history.replaceState(null, '', '/'); } catch { /* ignore */ }
  // Remove theme class that toggle-theme tests may have added.
  document.documentElement.classList.remove('dark');
  // Clear localStorage so badge/seen-state tests start clean.
  localStorage.clear();
  // The static-head snapshot is module state and the registry is shared
  // across files: each test's first SPA head write captures its own fixture.
  resetStaticHeadAuthorityForTests();
});

afterEach(() => {
  // Restore real timers after any test that called vi.useFakeTimers().
  vi.useRealTimers();
  // `isolate: false` in vitest.config.ts means thread workers share a single
  // VM context — vi.fn() spies, vi.spyOn(...) patches, and vi.stubGlobal(...)
  // shims registered by file A all leak into file B and poison its
  // expectations. The three cleanups below cover all the leak surfaces
  // without touching vi.mock(module) registrations (must persist for the
  // worker's lifetime).
  //   - clearAllMocks    → reset call history on every vi.fn()
  //   - restoreAllMocks  → undo vi.spyOn(obj, method) patches
  //   - unstubAllGlobals → undo vi.stubGlobal(name, value) shims
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Recharts can emit noisy width/height warnings in JSDOM (no layout engine).
const RechartsMock = ({ children }: any) => <div>{children}</div>;
vi.mock('recharts', () => ({
 ResponsiveContainer: RechartsMock,
 LineChart: RechartsMock,
 Line: RechartsMock,
 AreaChart: RechartsMock,
 Area: RechartsMock,
 BarChart: RechartsMock,
 Bar: RechartsMock,
 PieChart: RechartsMock,
 Pie: RechartsMock,
 Cell: RechartsMock,
 XAxis: RechartsMock,
 YAxis: RechartsMock,
 CartesianGrid: RechartsMock,
 Tooltip: RechartsMock,
 Legend: RechartsMock,
 ReferenceLine: RechartsMock,
 ComposedChart: RechartsMock,
 ScatterChart: RechartsMock,
 Scatter: RechartsMock,
 RadarChart: RechartsMock,
 Radar: RechartsMock,
 PolarGrid: RechartsMock,
 PolarAngleAxis: RechartsMock,
 PolarRadiusAxis: RechartsMock,
 Treemap: RechartsMock,
 FunnelChart: RechartsMock,
 Funnel: RechartsMock,
 LabelList: RechartsMock,
}));
