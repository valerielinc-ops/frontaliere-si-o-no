/**
 * FRO-332: Job Alert Form — allows users to subscribe to email notifications
 * when new jobs matching their criteria are published.
 *
 * Integrates with jobAlertService.ts for Firestore CRUD.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from '@/services/i18n';
import type { Locale } from '@/services/i18n';
import { Bell, BellRing, Trash2, ChevronDown, ChevronUp, Loader2, Pencil } from 'lucide-react';
import type { JobAlert, JobAlertConfig } from '@/services/jobAlertService';
import { listCantonOptions, getCantonLabel, frenchCantonNoun, CANTON_CODES, type CantonLocale } from '@/services/cantonList';
import { ABOVE_MOBILE_NAV_BOTTOM } from '@/components/shared/mobileNavClearance';
import { consumeJobAlertOpen } from '@/services/jobAlertOpenSignal';
import {
  acknowledgePendingJobAlert,
  peekPendingJobAlert,
  savePendingJobAlert,
  type PendingJobAlertOrigin,
} from '@/services/pendingJobAlert';
import { useImpressionTracker } from '@/hooks/useImpressionTracker';
import { useJobAlertEligibility } from '@/hooks/useJobAlertEligibility';
import { Analytics } from '@/services/analytics';
import ProfileEnrichmentPrompt from './ProfileEnrichmentPrompt';
import { SECTORS } from './jobAlertConstants';
import { loadEnrichmentProfileFields } from '@/services/profileFirestore';
import { JOB_ALERT_SUBSCRIBED_KEY } from '@/services/jobAlertCtaState';
import { getAuthEmail } from '@/services/authService';
import {
 getJobAlertLocationLabel,
 JOB_ALERT_LOCATIONS,
 normalizeJobAlertLocationValue,
 normalizeJobAlertLocationValues,
} from '@/services/jobAlertLocations';
import { invalidateUserAlertsCache } from '@/services/userAlertsCache';
import {
  loadGatingState,
  saveGatingState,
  pickNextQuestion,
  recordAnswer,
  recordSkip,
  type EnrichmentFieldKey,
} from '@/services/profileEnrichmentGating';

// ── Types ────────────────────────────────────────────────────

interface JobAlertFormProps {
 /** Currently authenticated user (null if not logged in) */
 authUser: {
  uid: string;
  email?: string | null;
  providerData?: Array<{ email?: string | null }>;
 } | null;
 /** Auth must be settled before a known user's quota can gate the impression. */
 authResolved?: boolean;
 /** Callback to trigger auth flow when user isn't logged in */
 onRequireAuth?: () => void;
 /** Pre-fill the keyword from current search query */
 initialKeyword?: string;
 /**
  * Pre-fill the canton scope from the job board's current canton route (e.g.
  * a /lavoro/vallese/ visit passes 'VS'). Issue #4298: the board already
  * knows the visitor's canton context — asking them to re-pick it in the
  * (opt-in, collapsed-by-default) "Filtri avanzati" canton picker is the same
  * re-entry friction the 2026-05-19 keyword-only simplification targeted.
  * Only seeds `selectedCantons` once (mirrors initialKeyword) so an explicit
  * user edit afterwards is never clobbered by a later prop change.
  */
 initialCantonCode?: string | null;
 /** City locations inherited from an explicit JobBoard city landing. */
 initialLocations?: string[];
}

interface JobAlertTriggerCardProps {
 alertCount: number;
 description: string;
 expanded: boolean;
 inlineCtaEligible: boolean;
 hasExplicitSearchIntent: boolean;
 initialKeyword: string;
 loadingAlerts: boolean;
 onToggle: () => void;
 title: string;
 triggerLabel: string;
}

/**
 * The board mounts this utility card even when a visitor has not searched.
 * Keep that useful card visible, but keep its passive visibility out of the
 * actionable alert funnel. A keyed caller remounts this small surface when
 * the board moves between passive and explicit-search contexts, so each
 * context gets its own first-visibility measurement.
 */
function JobAlertTriggerCard({
 alertCount,
 description,
 expanded,
 inlineCtaEligible,
 hasExplicitSearchIntent,
 initialKeyword,
 loadingAlerts,
 onToggle,
 title,
 triggerLabel,
}: JobAlertTriggerCardProps) {
 const impressionRef = useImpressionTracker(() => {
   if (hasExplicitSearchIntent) {
     track((a) => a.trackJobAlertCtaShown('inline_card', initialKeyword.trim()));
   } else {
     track((a) => a.trackJobAlertPassiveView('inline_card'));
   }
 }, {
   enabled: !loadingAlerts && (!hasExplicitSearchIntent || inlineCtaEligible),
 });

 return (
  <button
   ref={impressionRef}
   type="button"
   onClick={onToggle}
   aria-expanded={expanded}
   aria-controls="job-alert-form"
   className="w-full flex items-center gap-3 p-4 rounded-xl border border-accent-border bg-accent-subtle hover:bg-accent-subtle hover:border-accent transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
  >
   <span className="flex-shrink-0 inline-flex items-center justify-center w-10 h-10 rounded-full bg-accent-strong text-on-accent shadow-sm">
    <BellRing className="w-5 h-5" aria-hidden="true" />
   </span>
   <span className="flex-1 min-w-0">
    <span className="flex items-center gap-2">
     <span className="block text-sm font-semibold text-strong">
      {title}
     </span>
     {alertCount > 0 && (
      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-accent-strong text-on-accent text-[10px] font-semibold">
       {alertCount}
      </span>
     )}
    </span>
    <span className="block mt-0.5 text-xs text-subtle">
     {description}
    </span>
   </span>
   <span className="flex-shrink-0 inline-flex items-center gap-1 text-xs font-medium text-accent">
    {triggerLabel && <span className="hidden sm:inline">{triggerLabel}</span>}
    {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
   </span>
  </button>
 );
}

// ── Constants ────────────────────────────────────────────────

const LOCATIONS = JOB_ALERT_LOCATIONS;

const CONTRACT_TYPES = [
 { value: 'full-time', labelKey: 'jobBoard.contract.fullTime' },
 { value: 'part-time', labelKey: 'jobBoard.contract.partTime' },
 { value: 'temporary', labelKey: 'jobBoard.contract.temporary' },
 { value: 'internship', labelKey: 'jobBoard.contract.internship' },
];

/**
 * Analytics is best-effort: a tracking failure must never break the alert flow.
 * Static import on purpose (issue 9577): the funnel events are the observable
 * contract of this form, and the previous `import('@/services/analytics')`
 * per call never settled under the shared test stub, so no test could pin the
 * shown→action→created chain. The module is already in the entry bundle
 * (App and JobBoard import it statically), and this component is lazy-loaded.
 */
function track(emit: (analytics: typeof Analytics) => void): void {
 try {
 emit(Analytics);
 } catch {
 /* best-effort */
 }
}

/**
 * One in-flight import of the Firestore-backed service for every caller. At
 * mount a signed-in form needs it twice at once — the alert list and the
 * post-auth replay of a guest submit (issue 9576) — and sharing the promise
 * keeps both on the same module instance (two concurrent first imports of a
 * mocked module race under vitest and one of them gets the real service,
 * which is what kept the create path untested). A failed chunk load is not
 * cached, so a later attempt retries.
 */
let jobAlertServicePromise: Promise<typeof import('@/services/jobAlertService')> | null = null;
function loadJobAlertService(): Promise<typeof import('@/services/jobAlertService')> {
 if (!jobAlertServicePromise) {
 jobAlertServicePromise = import('@/services/jobAlertService').catch((err) => {
 jobAlertServicePromise = null;
 throw err;
 });
 }
 return jobAlertServicePromise;
}

// ── Component ────────────────────────────────────────────────

export default function JobAlertForm({
 authUser,
 authResolved = true,
 onRequireAuth,
 initialKeyword = '',
 initialCantonCode = null,
 initialLocations = [],
}: JobAlertFormProps) {
 const { t, locale, revision: translationRevision } = useTranslation();
 const [expanded, setExpanded] = useState(false);
 // 2026-05-19 simplification: open→accept funnel was 0/29 across all surfaces
 // because the form asked for 6 filters before submission. Default to
 // "keyword-only" with everything else behind an opt-in "Filtri avanzati"
 // toggle. Power users can still customize via the toggle or the
 // preferences controller; the average user just types and submits.
 const [showAdvanced, setShowAdvanced] = useState(false);
 const [keyword, setKeyword] = useState(initialKeyword);
 const [selectedLocations, setSelectedLocations] = useState<string[]>(() => normalizeJobAlertLocationValues(initialLocations));
 const initialLocationsSeedRef = useRef<string[]>(normalizeJobAlertLocationValues(initialLocations));
 const selectedLocationsEditedRef = useRef(false);
 const [selectedContracts, setSelectedContracts] = useState<string[]>([]);
 const [selectedSectors, setSelectedSectors] = useState<string[]>([]);
 const [selectedCantons, setSelectedCantons] = useState<string[]>([]);
 const [cantonPickerOpen, setCantonPickerOpen] = useState(false);
 const [frequency, setFrequency] = useState<'daily' | 'weekly'>('daily');
 const [saving, setSaving] = useState(false);
 const [alerts, setAlerts] = useState<JobAlert[]>([]);
 // Starts true for a signed-in user so the inline CTA impression below is not
 // armed before their alerts have been read (see `inlineImpressionRef`).
 const [loadingAlerts, setLoadingAlerts] = useState(Boolean(authUser));
 const [editingAlertId, setEditingAlertId] = useState<string | null>(null);
 const [toast, setToast] = useState<string | null>(null);
 // Issue 9575: set when a guest submit could not stash the pending intent.
 // The auth round-trip would come back to nothing, so the form stays here and
 // says so instead of navigating to sign-in on a promise it cannot keep.
 const [pendingStorageFailed, setPendingStorageFailed] = useState(false);
 const [ctaOrigin, setCtaOrigin] = useState<PendingJobAlertOrigin>('inline_card');
 const authEmail = getAuthEmail(authUser);

 const oneTapKeyword = initialKeyword.trim();
 const [oneTapEligible, setOneTapEligible] = useState(false);

 // The trigger card also contains the existing-alert manager, so quota
 // eligibility gates only its convertible impression — never the card or the
 // management panel. An empty keyword deliberately checks the category budget
 // without treating an already-covered search as a reason to hide management.
 const inlineCardEligibility = useJobAlertEligibility({
   enabled: true,
   authResolved,
   userId: authUser?.uid ?? null,
   keyword: null,
   surface: 'inline_card',
 });

 // A known user with an active search already supplied the alert criterion.
 // Reuse the shared resolver (and its session cache) so the one-tap CTA is
 // never shown for an existing matching alert or a full alert budget.
 useEffect(() => {
   if (!authUser?.uid || !authEmail || !oneTapKeyword) {
     setOneTapEligible(false);
     return;
   }
   let cancelled = false;
   setOneTapEligible(false);
   import('@/services/jobAlertEligibility')
     .then(({ getJobAlertEligibility }) => getJobAlertEligibility(authUser.uid, oneTapKeyword))
     .then((result) => {
       if (!cancelled) setOneTapEligible(result.eligible);
     })
     .catch(() => {
       // A failed eligibility read must not expose a create action that could
       // duplicate an existing alert or fail predictably at the quota guard.
       if (!cancelled) setOneTapEligible(false);
     });
   return () => {
     cancelled = true;
   };
 }, [authEmail, authUser?.uid, oneTapKeyword]);

 // Update keyword when search changes
 useEffect(() => {
 if (initialKeyword) setKeyword(initialKeyword);
 }, [initialKeyword]);

 // A city landing can resolve its canonical label after the first list load.
 // Refresh that seed while the visitor hasn't edited the location chips.
 useEffect(() => {
  const next = normalizeJobAlertLocationValues(initialLocations);
  const previous = initialLocationsSeedRef.current;
  const locationsStillSeeded = selectedLocations.length === previous.length
   && previous.every((location) => selectedLocations.includes(location));
  initialLocationsSeedRef.current = next;
  if (selectedLocationsEditedRef.current || !locationsStillSeeded) return;
  const unchanged = next.length === selectedLocations.length
   && next.every((location) => selectedLocations.includes(location));
  if (!unchanged) setSelectedLocations(next);
 }, [initialLocations, selectedLocations]);

 // Seed the canton scope from the board's current canton route, once —
 // guarded so a later prop change (e.g. searchQuery-driven re-render) never
 // overwrites a canton the user picked or cleared by hand in "Filtri avanzati".
 const cantonSeededRef = useRef(false);
 useEffect(() => {
 if (cantonSeededRef.current) return;
 if (!initialCantonCode || !CANTON_CODES.includes(initialCantonCode)) return;
 cantonSeededRef.current = true;
 setSelectedCantons([initialCantonCode]);
 }, [initialCantonCode]);

 // Auto-expand after the user has completed ≥2 distinct non-empty searches
 // (debounced 800ms to avoid counting every keystroke). Once expanded via
 // this path, we don't auto-collapse — user stays in control afterwards.
 const distinctSearchesRef = useRef<Set<string>>(new Set());
 const autoExpandedRef = useRef(false);
 useEffect(() => {
 if (autoExpandedRef.current || expanded) return;
 const k = (initialKeyword || '').trim();
 if (k.length < 2) return;
 const timer = window.setTimeout(() => {
 distinctSearchesRef.current.add(k.toLowerCase());
 if (distinctSearchesRef.current.size >= 2) {
 autoExpandedRef.current = true;
 setExpanded(true);
 // No impression here (issue 9577): expanding is neither intent (kept
 // out of `cta_click`, auto_expand was 380 vs 33 real opens in 14 days)
 // nor the moment the CTA became visible — the trigger card below owns
 // the single `inline_card` impression, fired on real visibility.
 }
 }, 800);
 return () => window.clearTimeout(timer);
 }, [initialKeyword, expanded]);

 // Listen for external requests to open the form (sticky banner, end-of-list
 // card, post-auth prompt). Scrolls into view and expands. The optional
 // `detail.keyword` lets the caller seed the keyword field — used by the
 // post-auth prompt on a job-detail view, where the prompt's resolved
 // keyword differs from the (empty) site-wide searchQuery prop.
 useEffect(() => {
 const handler = (event: Event) => {
 const detail = (event as CustomEvent<{ keyword?: string; origin?: PendingJobAlertOrigin }>).detail;
 const queued = consumeJobAlertOpen();
 const keyword = detail?.keyword ?? queued?.keyword;
 const origin = detail?.origin ?? queued?.origin;
 if (keyword) setKeyword(keyword);
 setCtaOrigin(origin ?? 'inline_card');
 setExpanded(true);
 window.setTimeout(() => {
 document.getElementById('job-alert-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
 }, 60);
 };
 window.addEventListener('openJobAlert', handler);
 return () => window.removeEventListener('openJobAlert', handler);
 }, []);

 // Cross-view open request (job-detail "Gestisci alert" → backToList → here).
 // The DOM event above can fire before this lazily-mounted form attaches its
 // listener, so the request is queued in a module signal and consumed once on
 // mount instead — guarantees the manager opens after navigating from detail.
 useEffect(() => {
 const req = consumeJobAlertOpen();
 if (!req) return;
 if (req.keyword) setKeyword(req.keyword);
 setCtaOrigin(req.origin ?? 'inline_card');
 setExpanded(true);
 const id = window.setTimeout(() => {
 document.getElementById('job-alert-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
 }, 60);
 return () => window.clearTimeout(id);
 }, []);

 // Load user's existing alerts
 useEffect(() => {
 if (!authUser) {
 setAlerts([]);
 return;
 }
 setLoadingAlerts(true);
 loadJobAlertService()
 .then((m) => m.getUserAlerts(authUser.uid))
 .then(setAlerts)
 .catch(() => {})
 .finally(() => setLoadingAlerts(false));
 }, [authUser]);

 const typedLocale = (locale as CantonLocale) || 'it';
 const cantonOptions = useMemo(() => listCantonOptions(typedLocale), [typedLocale]);
 const locationOptions = useMemo(() => {
  const byKey = new Map<string, { value: string; label: string }>(
   LOCATIONS.map((location) => [location.value, location]),
  );
  for (const location of [...initialLocations, ...selectedLocations]) {
   const value = normalizeJobAlertLocationValue(location);
   const label = location.trim();
   if (value && !byKey.has(value)) byKey.set(value, { value, label });
  }
  return Array.from(byKey.values());
 }, [initialLocations, selectedLocations]);

 // «mestiere città» in the keyword: the button names both and says what the
 // sender does with them. The town list is heavy, so it loads with the open form.
 const [placeOfferModule, setPlaceOfferModule] = useState<typeof import('@/services/jobAlertPlaceOffer') | null>(null);
 const wantsPlaceOffer = expanded && keyword.trim().length > 0;
 useEffect(() => {
  if (!wantsPlaceOffer || placeOfferModule) return;
  let cancelled = false;
  import('@/services/jobAlertPlaceOffer')
   .then((module) => { if (!cancelled) setPlaceOfferModule(module); })
   .catch(() => { /* the generic button stays */ });
  return () => { cancelled = true; };
 }, [wantsPlaceOffer, placeOfferModule]);
 const placeCopy = useMemo(() => {
  // A town picked under «Zona» is a hard filter: no «town first» promise then.
  if (!wantsPlaceOffer || !placeOfferModule || selectedLocations.length > 0) return null;
  const offer = placeOfferModule.readAlertPlaceOffer(keyword, selectedCantons, typedLocale);
  if (!offer) return null;
  const { role, town } = offer;
  const canton = getCantonLabel(offer.canton, typedLocale);
  const fit = (text: string) => placeOfferModule.fitPlacePrepositions(typedLocale, text, town);
  return {
   cta: fit(t('jobAlert.createForPlace', { role, town })),
   hint: fit(offer.canton === 'TI'
    ? t('jobAlert.placeHintTicino', { town })
    : t('jobAlert.placeHintCanton', { town, canton: typedLocale === 'fr' ? frenchCantonNoun(canton) : canton })),
  };
 }, [wantsPlaceOffer, placeOfferModule, selectedLocations, keyword, selectedCantons, typedLocale, t, translationRevision]);

 // Issue 10529 — the board's always-available utility card has two view
 // classes. An explicit search keyword is actionable funnel context; the
 // unfiltered card is useful UI but only a passive view. The trigger component
 // emits the latter as `job_alert_card_passive_view`, outside the campaign
 // goal's `job_alert_cta_shown` allowlist. Issue 9577's visibility impression
 // is gated below by the shared inline-card eligibility result.
 const inlineCardHasExplicitIntent = initialKeyword.trim().length > 0;

 const trackCtaAction = useCallback((surface: PendingJobAlertOrigin, action: 'accept' | 'success' | 'error', ctaKeyword: string) => {
 track((a) => a.trackJobAlertCtaClick(surface, action, ctaKeyword));
 }, []);
 const trackCurrentCtaAction = useCallback((action: 'accept' | 'success' | 'error', ctaKeyword: string) => {
 trackCtaAction(ctaOrigin, action, ctaKeyword);
 }, [ctaOrigin, trackCtaAction]);

 const showToast = useCallback((msg: string) => {
 setToast(msg);
 setTimeout(() => setToast(null), 3000);
 }, []);
  const buildConfig = useCallback((): JobAlertConfig => ({
    keywords: keyword.trim() ? keyword.trim().split(/[,;]+/).map((k) => k.trim()).filter(Boolean) : [],
    locations: selectedLocations,
    contractTypes: selectedContracts,
    sectors: selectedSectors,
    // Cathedral CH-wide geo scoping: empty selection = "all cantons", explicit codes scope it.
    cantonFilter: selectedCantons.length > 0 ? selectedCantons : null,
    frequency,
    // Explicit choice from this form's selector — pin it. Alerts created by
    // preset flows (One-Tap widget, job-specific alert) skip this and stay
    // engine-managed instead (see jobAlertService.ts subscribeJobAlert*).
    frequencyOverride: true,
    locale: locale as "it" | "en" | "de" | "fr",
  }), [keyword, selectedLocations, selectedContracts, selectedSectors, selectedCantons, frequency, locale]);

  const buildOneTapConfig = useCallback((): JobAlertConfig => ({
    keywords: oneTapKeyword ? [oneTapKeyword] : [],
    locations: selectedLocations,
    contractTypes: [],
    sectors: [],
    cantonFilter: initialCantonCode && CANTON_CODES.includes(initialCantonCode)
      ? [initialCantonCode]
      : null,
    // Preset/one-tap alerts stay engine-managed; the manual picker above is
    // the only path that pins a cadence explicitly.
    frequency: 'weekly',
    locale: locale as "it" | "en" | "de" | "fr",
  }), [initialCantonCode, locale, oneTapKeyword, selectedLocations]);

  const configIsEmpty = (c: JobAlertConfig): boolean => (
    c.keywords.length === 0
    && c.locations.length === 0
    && c.contractTypes.length === 0
    && c.sectors.length === 0
    && !(c.cantonFilter?.length)
  );

  const persistAlert = useCallback(
    async (
      uid: string,
      email: string,
      config: JobAlertConfig,
      surface: PendingJobAlertOrigin | 'post_auth_auto',
      authPath: 'direct' | 'post_auth_replay',
    ): Promise<JobAlert> => {
      const { createAlert } = await loadJobAlertService();
      const alert = await createAlert(uid, email, config);
      // The eligibility CTAs share a session cache with this form. Invalidate
      // only after the write succeeds so a failed create cannot discard a
      // still-valid snapshot.
      invalidateUserAlertsCache();
      setAlerts((prev) => [alert, ...prev]);
      track((a) =>
        a.trackJobAlertCreated({
          keywords: config.keywords.join(", "),
          location: config.locations.join(", "),
          frequency: config.frequency,
          surface,
          authPath,
        }),
      );
      return alert;
    },
    [],
  );

  // ── Progressive profile/jobalert enrichment (post-create prompt) ──────
  const [enrichmentField, setEnrichmentField] = useState<EnrichmentFieldKey | null>(null);
  const [enrichmentAlertId, setEnrichmentAlertId] = useState<string | null>(null);
  const [enrichmentMunicipality, setEnrichmentMunicipality] = useState<string | null>(null);

  const maybeShowEnrichmentPrompt = useCallback(async (userEmail: string, createdAlert: JobAlert) => {
    try {
      const profileFields = await loadEnrichmentProfileFields(userEmail);
      const nextField = pickNextQuestion(
        profileFields,
        { cantonFilter: createdAlert.cantonFilter ?? null, sectors: createdAlert.sectors },
        loadGatingState(),
        new Date(),
      );
      if (!nextField) return;
      setEnrichmentMunicipality(profileFields.municipality || null);
      setEnrichmentAlertId(createdAlert.id);
      setEnrichmentField(nextField);
    } catch {
      // Best-effort — never blocks the alert-creation flow.
    }
  }, []);

  const closeEnrichmentPrompt = useCallback(() => {
    setEnrichmentField(null);
    setEnrichmentAlertId(null);
    setEnrichmentMunicipality(null);
  }, []);

  const resetForm = useCallback(() => {
    setKeyword('');
    selectedLocationsEditedRef.current = true;
    setSelectedLocations([]);
    setSelectedContracts([]);
    setSelectedSectors([]);
    setSelectedCantons([]);
    setCantonPickerOpen(false);
    setCtaOrigin('inline_card');
    setExpanded(false);
  }, []);

  // After the auth round-trip, replay a stashed alert intent so a logged-out
  // "create" completes itself instead of forcing a re-entry + re-submit
  // (the 536 click -> 39 create / 93% drop at exactly this step).
 const pendingReplayInFlightRef = useRef(false);
 useEffect(() => {
    // Firebase may expose a signed-in user before the provider email has been
    // copied to the top-level user object (notably Facebook). Do not read the
    // intent until the shared resolver has a usable address, or the replay
    // would start before `createAlert` can validate it.
    if (!authUser || !authEmail || pendingReplayInFlightRef.current) return;
    const pending = peekPendingJobAlert();
    if (!pending) return;
    pendingReplayInFlightRef.current = true;
    setSaving(true);
    // Issue 9576: the replay is attributed to the CTA the guest submitted from
    // (the surface that emitted the impression), with the auth hop recorded
    // apart in `authPath`. Only an intent stored before the origin was carried
    // falls back to the diagnostic `post_auth_auto`, outside the funnel.
    const replaySurface = pending.origin ?? "post_auth_auto";
    const replayKeyword = pending.config.keywords.join(", ");
    if (pending.origin) {
      track((a) => a.trackJobAlertAuthHandoff(pending.origin, "replay_started", replayKeyword));
    }
    (async () => {
      try {
        const created = await persistAlert(authUser.uid, authEmail, pending.config, replaySurface, "post_auth_replay");
        acknowledgePendingJobAlert(pending);
        if (pending.origin) {
          trackCtaAction(pending.origin, "success", replayKeyword);
          track((a) => a.trackJobAlertAuthHandoff(pending.origin, "replay_succeeded", replayKeyword));
        }
        showToast(t("jobAlert.created") || "Alert creata! Riceverai una email con le nuove offerte.");
        // Reset like the manual path so the now-authenticated user can't re-submit
        // the still-populated form and create a duplicate alert.
        resetForm();
        maybeShowEnrichmentPrompt(authEmail, created);
        try { localStorage.setItem(JOB_ALERT_SUBSCRIBED_KEY, 'true'); } catch { /* no-op */ }
      } catch (err: any) {
        // Surface the failure instead of swallowing it, but leave the exact
        // intent parked. A later auth recovery/remount retries the same
        // idempotent create; the in-flight guard prevents duplicate attempts
        // during this render while the request is unresolved.
        pendingReplayInFlightRef.current = false;
        if (pending.origin) {
          trackCtaAction(pending.origin, "error", replayKeyword);
          track((a) => a.trackJobAlertAuthHandoff(pending.origin, "replay_failed", replayKeyword));
        }
        showToast(err?.message || (t("jobAlert.error.generic") as string) || "Errore durante la creazione dell'alert.");
      } finally {
        setSaving(false);
      }
    })();
  }, [authEmail, authUser, persistAlert, showToast, resetForm, t, maybeShowEnrichmentPrompt, trackCtaAction]);


 const handleCreate = async () => {
 const config = buildConfig();
 // Same validation for guests and signed-in users: an empty config has
 // nothing to replay, so sending a guest through sign-in for it would be a
 // round-trip that promises an alert it cannot create.
 if (configIsEmpty(config)) {
 showToast(t('jobAlert.error.emptyFields') || 'Inserisci almeno una keyword o una zona.');
 return;
 }
 const ctaKeyword = config.keywords.join(', ');
 trackCurrentCtaAction('accept', ctaKeyword);

 if (!authUser) {
 // Issue 9575: the stash outcome decides the next step. Only a stored
 // intent can be replayed after sign-in; otherwise stay on the form, keep
 // what the user typed and make the extra step explicit.
 const saved = savePendingJobAlert(config, ctaOrigin);
 if (!saved.ok) {
 setPendingStorageFailed(true);
 // The inline card can submit without opening the form first. Keep the
 // storage failure visible so the guest can still choose an explicit sign-in
 // retry instead of losing the only actionable feedback below the card.
 setExpanded(true);
 trackCurrentCtaAction('error', ctaKeyword);
 return;
 }
 setPendingStorageFailed(false);
 onRequireAuth?.();
 return;
 }

 if (!authEmail) {
  trackCurrentCtaAction('error', ctaKeyword);
  showToast(t('jobAlert.error.emailRequired') || 'Serve un indirizzo email per creare l\'alert.');
  return;
 }

 setSaving(true);
 try {
      const created = await persistAlert(authUser.uid, authEmail, config, ctaOrigin, 'direct');
      // A replay can fail while the authenticated form remains available for
      // a manual retry. Once that exact config succeeds, consume the parked
      // intent so a later auth remount cannot create the same alert again.
      acknowledgePendingJobAlert({ config, origin: ctaOrigin });
      trackCurrentCtaAction('success', ctaKeyword);
 showToast(t('jobAlert.created') || 'Alert creata! Riceverai una email con le nuove offerte.');
 resetForm();
      maybeShowEnrichmentPrompt(authEmail, created);
      try { localStorage.setItem(JOB_ALERT_SUBSCRIBED_KEY, 'true'); } catch { /* no-op */ }
 } catch (err: any) {
 trackCurrentCtaAction('error', ctaKeyword);
 showToast(err?.message || 'Errore durante la creazione dell\'alert.');
 } finally {
 setSaving(false);
 }
 };

 const handleOneTapCreate = async () => {
   if (!authUser?.uid || !authEmail || !oneTapEligible || !oneTapKeyword) return;
   trackCtaAction('inline_card', 'accept', oneTapKeyword);
   setSaving(true);
   try {
     const config = buildOneTapConfig();
     const created = await persistAlert(authUser.uid, authEmail, config, 'inline_card', 'direct');
     trackCtaAction('inline_card', 'success', oneTapKeyword);
     showToast(t('jobAlert.created') || 'Alert creata! Riceverai una email con le nuove offerte.');
     setOneTapEligible(false);
     resetForm();
     maybeShowEnrichmentPrompt(authEmail, created);
     try { localStorage.setItem(JOB_ALERT_SUBSCRIBED_KEY, 'true'); } catch { /* no-op */ }
   } catch (err: any) {
     trackCtaAction('inline_card', 'error', oneTapKeyword);
     showToast(err?.message || (t('jobAlert.error.generic') as string) || 'Errore durante la creazione dell\'alert.');
   } finally {
     setSaving(false);
   }
 };

 const handleInlineCardClick = () => {
   if (!expanded && inlineCardHasExplicitIntent) {
     // Anonymous visitors use the same pending-intent/auth replay as the
     // expanded form. Authenticated eligible visitors use the existing
     // one-tap writer, preserving the keyword, canton and direct auth path.
     if (!authUser && authResolved) {
       void handleCreate();
       return;
     }
     if (authUser && oneTapEligible) {
       if (saving) return;
       void handleOneTapCreate();
       return;
     }
   }
   if (!expanded) {
     track((a) => a.trackJobAlertCtaClick('inline_card', 'open', initialKeyword));
   }
   setExpanded(!expanded);
 };

 const handleDelete = async (alertId: string) => {
 const target = alerts.find((a) => a.id === alertId);
 const email = target?.email || authEmail;
 if (!email) {
 showToast('Errore durante l\'eliminazione.');
 return;
 }
 try {
 const { deleteAlert } = await loadJobAlertService();
 await deleteAlert(email, alertId);
 invalidateUserAlertsCache();
 // FRO-334: Track alert deletion
 track((a) => a.trackJobAlertDeleted());
 setAlerts((prev) => prev.filter((a) => a.id !== alertId));
 showToast(t('jobAlert.deleted') || 'Alert eliminata.');
 } catch {
 showToast('Errore durante l\'eliminazione.');
 }
 };

 // 'immediate' (#5012 phase 2) is a real stored cadence: a CompanyAlert routed
 // to scripts/send-company-alerts.mjs. It is not OFFERED as a new choice here —
 // an immediate cadence without an employer pin means one email per job across
 // the whole board — but it must round-trip, so the type accepts it and the
 // option below is rendered only for an alert that already carries it.
 const handleUpdateFrequency = async (alertId: string, newFrequency: 'daily' | 'weekly' | 'immediate') => {
 const target = alerts.find((a) => a.id === alertId);
 const email = target?.email || authEmail;
 if (!email) {
 showToast('Errore durante l\'aggiornamento.');
 return;
 }
 try {
 const { updateAlert } = await loadJobAlertService();
 // A manual pick from this select is always a sticky pin — see
 // frequencyOverride on services/jobAlertService.ts JobAlertConfig.
 await updateAlert(email, alertId, { frequency: newFrequency, frequencyOverride: true });
 setAlerts((prev) =>
 prev.map((a) => (a.id === alertId ? { ...a, frequency: newFrequency, frequencyOverride: true } : a)),
 );
 setEditingAlertId(null);
 showToast(t('jobAlert.updated') || 'Alert aggiornata.');
 } catch {
 showToast('Errore durante l\'aggiornamento.');
 }
 };

 const handleResetToAuto = async (alertId: string) => {
 const target = alerts.find((a) => a.id === alertId);
 const email = target?.email || authEmail;
 if (!email) {
 showToast('Errore durante l\'aggiornamento.');
 return;
 }
 try {
 const { updateAlert } = await loadJobAlertService();
 await updateAlert(email, alertId, { frequencyOverride: false });
 setAlerts((prev) =>
 prev.map((a) => (a.id === alertId ? { ...a, frequencyOverride: false } : a)),
 );
 setEditingAlertId(null);
 showToast(t('jobAlert.updated') || 'Alert aggiornata.');
 } catch {
 showToast('Errore durante l\'aggiornamento.');
 }
 };

 const toggleLocation = (loc: string) => {
 selectedLocationsEditedRef.current = true;
 setSelectedLocations((prev) =>
 prev.includes(loc) ? prev.filter((l) => l !== loc) : [...prev, loc],
 );
 };

 const toggleContract = (ct: string) => {
 setSelectedContracts((prev) =>
 prev.includes(ct) ? prev.filter((c) => c !== ct) : [...prev, ct],
 );
 };

 const toggleSector = (s: string) => {
 setSelectedSectors((prev) =>
 prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s],
 );
 };

 const toggleCanton = (code: string) => {
 setSelectedCantons((prev) =>
 prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
 );
 };

 const clearCantons = () => {
 setSelectedCantons([]);
 };

 return (
 <div className="mt-4 mb-6">
 {oneTapEligible && !expanded && (
 <div className="mb-2">
        <button
          type="button"
          onClick={handleOneTapCreate}
          disabled={saving}
          aria-busy={saving}
          data-testid="job-alert-one-tap"
          aria-label={`${t('jobAlert.create') || 'Crea alert'}: ${oneTapKeyword}`}
 className="w-full flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-accent-strong text-on-accent text-sm font-semibold hover:bg-accent-strong-hover disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
 >
 {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bell className="w-4 h-4" />}
 {t('jobAlert.create') || 'Crea alert'}
 </button>
 </div>
 )}
 {/* Trigger card — passive and explicit-search views use separate events (issue #10529). */}
 <JobAlertTriggerCard
 key={inlineCardHasExplicitIntent ? 'intent' : 'passive'}
 alertCount={alerts.length}
 description={alerts.length > 0
 ? (t('jobAlert.cardDescriptionActive') || 'Gestisci o aggiungi nuove alert personalizzate.')
 : (t('jobAlert.cardDescription') || 'Attiva un\'alert gratuita: ti scriviamo quando escono offerte nei tuoi criteri.')}
 expanded={expanded}
 inlineCtaEligible={inlineCardEligibility === true}
 hasExplicitSearchIntent={inlineCardHasExplicitIntent}
 initialKeyword={initialKeyword}
 loadingAlerts={loadingAlerts}
 onToggle={handleInlineCardClick}
 title={alerts.length > 0
 ? (t('jobAlert.cardTitleActive') || 'Le tue alert lavoro')
 : (t('jobAlert.cardTitle') || 'Ricevi nuovi lavori via email')}
 triggerLabel={!expanded && alerts.length === 0 ? (t('jobAlert.cardCta') || 'Crea alert') : ''}
 />

 {/* Expanded form */}
 {expanded && (
 <div id="job-alert-form" className="mt-3 p-4 bg-accent-subtle rounded-xl border border-accent-border space-y-3">
 {/* Keyword */}
 <div>
 <label htmlFor="job-alert-keyword" className="block text-sm font-medium text-subtle mb-1">
 {t('jobAlert.keyword') || 'Parole chiave'}
 </label>
 <input
 id="job-alert-keyword"
 type="text"
 value={keyword}
 onChange={(e) => setKeyword(e.target.value)}
 placeholder={t('jobAlert.keywordPlaceholder') || 'es. developer, ingegnere, contabile'}
 className="w-full px-3 py-2 text-sm rounded-lg border border-edge bg-surface focus-visible:ring-2 focus-visible:ring-accent outline-none"
 />
 </div>

 {/* Primary submit: 1 click away from creating the alert. Advanced
 filters live behind the toggle below so the form stays at "type a
 word, hit submit" on mobile. */}
 <button
 onClick={handleCreate}
 disabled={saving}
 className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-accent-strong text-on-accent text-sm font-medium hover:bg-accent-strong-hover disabled:opacity-50 transition-colors"
 >
 {saving ? (
 <Loader2 className="w-4 h-4 animate-spin" />
 ) : (
 <Bell className="w-4 h-4" />
 )}
 {placeCopy
 ? placeCopy.cta
 : authUser
 ? (t('jobAlert.create') || 'Crea alert')
 : (t('jobAlert.loginRequired') || 'Accedi per creare un alert')}
 </button>
 {placeCopy && (
 <p data-testid="job-alert-place-hint" className="text-xs text-subtle">
 {placeCopy.hint}
 </p>
 )}

 {/* Issue 9575: the pending intent could not be stored, so no automatic
 replay will happen after sign-in. Say it, keep the typed criteria,
 and leave the (now honest) sign-in step to the user. */}
 {pendingStorageFailed && !authUser && (
 <div
 role="alert"
 data-testid="job-alert-pending-storage-failed"
 className="p-3 rounded-lg border border-edge bg-surface text-xs text-subtle space-y-2"
 >
 <p>
 {t('jobAlert.pendingStorageUnavailable') || 'Questo browser non ci permette di conservare l\'alert durante l\'accesso (navigazione privata o memoria piena). Dopo l\'accesso torna qui e premi di nuovo «Crea alert».'}
 </p>
 <button
 type="button"
 onClick={() => onRequireAuth?.()}
 className="text-xs text-accent underline underline-offset-2 hover:no-underline"
 >
 {t('jobAlert.loginAnyway') || 'Accedi comunque'}
 </button>
 </div>
 )}

 {/* Advanced filters toggle */}
 <button
 type="button"
 onClick={() => setShowAdvanced((v) => !v)}
 aria-expanded={showAdvanced}
 aria-controls="job-alert-advanced"
 className="w-full flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium text-subtle hover:text-strong transition-colors"
 >
 {showAdvanced
 ? (t('jobAlert.advancedHide') || 'Nascondi filtri avanzati')
 : (t('jobAlert.advancedShow') || 'Filtri avanzati (opzionali)')}
 {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
 </button>

 {showAdvanced && (
 <div id="job-alert-advanced" className="space-y-3 pt-1 border-t border-accent-border">

 {/* Locations */}
 <fieldset>
 <legend className="block text-sm font-medium text-subtle mb-1">
 {t('jobAlert.zone') || 'Zona'}
 </legend>
 <div className="flex flex-wrap gap-2" role="group" aria-label={t('jobAlert.zone') || 'Zona'}>
 {locationOptions.map((loc) => (
 <button
 key={loc.value}
 onClick={() => toggleLocation(loc.value)}
 aria-pressed={selectedLocations.includes(loc.value)}
 className={`px-3 py-1 min-h-[44px] text-xs rounded-full border transition-colors ${
 selectedLocations.includes(loc.value)
 ? 'bg-accent-strong text-on-accent border-accent'
 : 'bg-surface text-subtle border-edge hover:border-accent-border'
 }`}
 >
 {loc.label}
 </button>
 ))}
 </div>
 </fieldset>

 {/* Contract types */}
 <fieldset>
 <legend className="block text-sm font-medium text-subtle mb-1">
 {t('jobAlert.contractType') || 'Tipo contratto'}
 </legend>
 <div className="flex flex-wrap gap-2" role="group" aria-label={t('jobAlert.contractType') || 'Tipo contratto'}>
 {CONTRACT_TYPES.map((ct) => (
 <button
 key={ct.value}
 onClick={() => toggleContract(ct.value)}
 aria-pressed={selectedContracts.includes(ct.value)}
 className={`px-3 py-1 text-xs rounded-full border transition-colors ${
 selectedContracts.includes(ct.value)
 ? 'bg-accent-strong text-on-accent border-accent'
 : 'bg-surface text-subtle border-edge hover:border-accent-border'
 }`}
 >
 {t(ct.labelKey) || ct.value}
 </button>
 ))}
 </div>
 </fieldset>

 {/* Sectors */}
 <fieldset>
 <legend className="block text-sm font-medium text-subtle mb-1">
 {t('jobAlert.sector') || 'Settore'}
 </legend>
 <div className="flex flex-wrap gap-2" role="group" aria-label={t('jobAlert.sector') || 'Settore'}>
 {SECTORS.map((s) => (
 <button
 key={s.value}
 onClick={() => toggleSector(s.value)}
 aria-pressed={selectedSectors.includes(s.value)}
 className={`px-3 py-1 text-xs rounded-full border transition-colors ${
 selectedSectors.includes(s.value)
 ? 'bg-accent-strong text-on-accent border-accent'
 : 'bg-surface text-subtle border-edge hover:border-accent-border'
 }`}
 >
 {s.label}
 </button>
 ))}
 </div>
 </fieldset>

 {/* Canton geo filter (CATHEDRAL-STATUS #12: Cathedral CH-wide expansion) */}
 <fieldset>
 <div className="flex items-baseline justify-between mb-1 gap-2 flex-wrap">
 <legend className="block text-sm font-medium text-subtle">
 {t('jobAlert.canton') || 'Cantoni di interesse'}
 </legend>
 <span className="text-xs text-muted">
 {selectedCantons.length === 0
 ? (t('jobAlert.cantonAll') || 'Tutti i cantoni')
 : (t('jobAlert.cantonSelectedCount') || 'Selezionati') + `: ${selectedCantons.length}`}
 </span>
 </div>
 {/* Mobile-first: collapse the 26-canton picker by default and surface a
 compact "open"/"clear" row + chip summary so the dense data area
 stays above the fold on ≤414px (CLAUDE.md #15 / #16). */}
 <div className="flex flex-wrap items-center gap-2">
 <button
 type="button"
 onClick={() => setCantonPickerOpen((v) => !v)}
 aria-expanded={cantonPickerOpen}
 aria-controls="job-alert-canton-list"
 className="inline-flex items-center gap-1 px-3 py-1 text-xs rounded-full border border-edge bg-surface text-subtle hover:border-accent-border transition-colors"
 >
 {cantonPickerOpen
 ? (t('jobAlert.cantonHide') || 'Nascondi cantoni')
 : (t('jobAlert.cantonChoose') || 'Scegli cantoni')}
 {cantonPickerOpen ? (
 <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
 ) : (
 <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
 )}
 </button>
 {selectedCantons.length > 0 && (
 <button
 type="button"
 onClick={clearCantons}
 className="inline-flex items-center px-3 py-1 text-xs rounded-full border border-edge bg-surface text-subtle hover:border-accent-border transition-colors"
 >
 {t('jobAlert.cantonClear') || 'Reimposta'}
 </button>
 )}
 </div>
 {/* Compact summary of selected canton chips when picker is collapsed. */}
 {!cantonPickerOpen && selectedCantons.length > 0 && (
 <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t('jobAlert.cantonSelectedAria') || 'Cantoni selezionati'}>
 {selectedCantons.map((code) => (
 <span
 key={code}
 className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full bg-accent-strong text-on-accent"
 >
 {getCantonLabel(code, typedLocale)}
 <button
 type="button"
 onClick={() => toggleCanton(code)}
 aria-label={`${t('jobAlert.cantonRemove') || 'Rimuovi'} ${getCantonLabel(code, typedLocale)}`}
 className="ml-0.5 leading-none text-on-accent hover:opacity-80"
 >
 ×
 </button>
 </span>
 ))}
 </div>
 )}
 {cantonPickerOpen && (
 <div
 id="job-alert-canton-list"
 className="mt-2 flex flex-wrap gap-2 max-h-44 overflow-y-auto pr-1"
 role="group"
 aria-label={t('jobAlert.canton') || 'Cantoni di interesse'}
 >
 {cantonOptions.map((opt) => (
 <button
 type="button"
 key={opt.code}
 onClick={() => toggleCanton(opt.code)}
 aria-pressed={selectedCantons.includes(opt.code)}
 className={`px-3 py-1 text-xs rounded-full border transition-colors ${
 selectedCantons.includes(opt.code)
 ? 'bg-accent-strong text-on-accent border-accent'
 : 'bg-surface text-subtle border-edge hover:border-accent-border'
 }`}
 >
 <span className="font-semibold mr-1">{opt.code}</span>
 <span>{opt.label}</span>
 </button>
 ))}
 </div>
 )}
 <p className="text-[11px] text-muted mt-1">
 {t('jobAlert.cantonHint') || 'Lascia vuoto per ricevere alert da tutti i cantoni svizzeri.'}
 </p>
 </fieldset>

 {/* Frequency */}
 <div>
 <div className="flex items-center gap-3">
 <label htmlFor="job-alert-frequency" className="text-xs font-medium text-subtle">
 {t('jobAlert.frequency') || 'Frequenza'}:
 </label>
 <select
 id="job-alert-frequency"
 value={frequency}
 onChange={(e) => setFrequency(e.target.value as 'daily' | 'weekly')}
 className="px-2 py-1 text-xs rounded-lg border border-edge bg-surface"
 >
 <option value="daily">{t('jobAlert.daily') || 'Giornaliera'}</option>
 <option value="weekly">{t('jobAlert.weekly') || 'Settimanale'}</option>
 </select>
 </div>
 <p className="text-[11px] text-muted mt-1">
 {t('jobAlert.frequencyCreateHint') || 'Potrai passare ad automatico (la cadenza si adatta a quanto apri o clicchi) dopo la creazione.'}
 </p>
 </div>

 </div>
 )}

 {/* Existing alerts */}
 {alerts.length > 0 && (
 <div className="border-t border-accent-border pt-3 mt-3">
 <h4 className="text-xs font-semibold text-subtle mb-2">
 {t('jobAlert.yourAlerts') || 'Le tue alert'} ({alerts.length}/3)
 </h4>
 <div className="space-y-2">
 {alerts.map((alert) => (
 <div
 key={alert.id}
 className="p-2 bg-surface rounded-lg border border-edge"
 >
 <div className="flex items-center justify-between">
 <div className="text-xs text-subtle min-w-0">
 <span className="font-medium text-strong">
 {alert.keywords.join(', ') || 'Tutte le offerte'}
 </span>
 {alert.locations.length > 0 && (
 <span> — {alert.locations.map(getJobAlertLocationLabel).join(', ')}</span>
 )}
 {alert.sectors.length > 0 && (
 <span> · {alert.sectors.map(s => SECTORS.find(x => x.value === s)?.label || s).join(', ')}</span>
 )}
 {alert.cantonFilter && alert.cantonFilter.length > 0 && (
 <span> · {alert.cantonFilter.map((c) => getCantonLabel(c, typedLocale)).join(', ')}</span>
 )}
 </div>
 <div className="flex items-center gap-1 flex-shrink-0 ml-2">
 <button
 onClick={() => setEditingAlertId(editingAlertId === alert.id ? null : alert.id)}
 className="p-1 text-muted hover:text-accent transition-colors"
 title={t('jobAlert.edit') || 'Modifica'}
 >
 <Pencil className="w-3.5 h-3.5" />
 </button>
 <button
 onClick={() => handleDelete(alert.id)}
 className="p-1 text-muted hover:text-danger transition-colors"
 title={t('jobAlert.delete') || 'Elimina'}
 >
 <Trash2 className="w-3.5 h-3.5" />
 </button>
 </div>
 </div>
 {editingAlertId === alert.id ? (
 <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-edge">
 <label htmlFor={`alert-freq-${alert.id}`} className="text-xs text-muted">{t('jobAlert.frequency') || 'Frequenza'}:</label>
 <select
 id={`alert-freq-${alert.id}`}
 value={alert.frequency}
 onChange={(e) => handleUpdateFrequency(alert.id, e.target.value as 'daily' | 'weekly' | 'immediate')}
 className="px-2 py-0.5 text-xs rounded border border-edge bg-surface"
 >
 {/* Rendered only for an alert that ALREADY is immediate (#5012 phase 2).
     Without a matching <option> the select shows no selection at all and
     the first interaction silently rewrites a followed employer onto the
     digest — a cadence downgrade the user never asked for. */}
 {alert.frequency === 'immediate' && (
 <option value="immediate">{t('jobAlert.immediate') || 'Immediata'}</option>
 )}
 <option value="daily">{t('jobAlert.daily') || 'Giornaliera'}</option>
 <option value="weekly">{t('jobAlert.weekly') || 'Settimanale'}</option>
 </select>
 {alert.frequencyOverride && (
 <button
 type="button"
 onClick={() => handleResetToAuto(alert.id)}
 className="text-xs text-accent underline underline-offset-2 hover:no-underline"
 >
 {t('jobAlert.resetToAuto') || 'Torna ad automatico'}
 </button>
 )}
 </div>
 ) : (
 <div className="text-xs text-muted mt-0.5 flex items-center gap-1.5 flex-wrap">
 {alert.frequencyOverride ? (
 <>
 {/* Three-way, not a daily/else binary (#5012 phase 2): the binary
     rendered every immediate CompanyAlert as "Settimanale" — the one
     cadence it is not. Same defect fixed in formatFrequency
     (components/preferences/SubscriptionPreferencesController.tsx). */}
 <span>
 {alert.frequency === 'immediate'
 ? (t('jobAlert.immediate') || 'Immediata')
 : alert.frequency === 'daily'
 ? (t('jobAlert.daily') || 'Giornaliera')
 : (t('jobAlert.weekly') || 'Settimanale')}
 </span>
 <span className="text-[10px] sm:text-xs px-1.5 py-0.5 rounded-full bg-surface-alt border border-edge">{t('jobAlert.pinned') || 'fissata manualmente'}</span>
 </>
 ) : (
 <>
 <span className="text-[10px] sm:text-xs px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent border border-accent-border">{t('jobAlert.auto') || 'Automatico'}</span>
 <span>{t('jobAlert.autoHint') || 'la cadenza si adatta a quanto apri/clicchi'}</span>
 </>
 )}
 </div>
 )}
 </div>
 ))}
 </div>
 </div>
 )}

 {loadingAlerts && (
 <div className="flex items-center gap-2 text-xs text-muted">
 <Loader2 className="w-3 h-3 animate-spin" />
 {t('jobAlert.loading') || 'Caricamento alert...'}
 </div>
 )}
 </div>
 )}

 {/* Toast. `text-surface`, not `text-heading`: both tokens resolve to
     `var(--_heading)`, so `bg-heading text-heading` painted the confirmation in
     its own background colour — an invisible toast, in both themes, on the one
     surface that tells somebody their alert was created. The sibling that got
     it right is the feedback CTA, which pairs the same background with a
     foreground token that is not the same one.
     Left OUT of the popupQueue on purpose (unlike the four prompts that now
     share BottomPromptShell): this is a 2s status message confirming an action
     the visitor just took, not an offer competing for their attention, and a
     confirmation that waits in a queue is a confirmation that never arrives.
     Its z-50 keeps it above any prompt still on screen. */}
 {toast && (
 <div data-bottom-overlay="job-alert-confirmation" className={`fixed ${ABOVE_MOBILE_NAV_BOTTOM} inset-x-0 mx-auto w-fit z-50 px-4 py-2 rounded-lg bg-heading text-surface text-sm shadow-lg animate-fade-in`}>
 {toast}
 </div>
 )}

 {/* Progressive profile/jobalert enrichment prompt — one question, shown
 right after a successful alert creation. */}
 {enrichmentField && authEmail && (
 <ProfileEnrichmentPrompt
 field={enrichmentField}
 email={authEmail}
 locale={locale as Locale}
 alertId={enrichmentAlertId}
 municipality={enrichmentMunicipality}
 onAnswered={() => saveGatingState(recordAnswer(loadGatingState(), new Date()))}
 onSkipped={() => saveGatingState(recordSkip(loadGatingState(), new Date()))}
 onClose={closeEnrichmentPrompt}
 />
 )}
 </div>
 );
}
