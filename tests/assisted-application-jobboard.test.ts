import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const jobBoardSource = readFileSync(
  resolve(process.cwd(), 'components/community/JobBoard.tsx'),
  'utf8',
);
const jobActionDestinationSource = readFileSync(
  resolve(process.cwd(), 'services/jobApplicationDestination.ts'),
  'utf8',
);

describe('assisted application JobBoard handoff', () => {
  it('ships with the GPT rewarded video switched off and its paid fallback reachable', () => {
    const gptSource = readFileSync(resolve(process.cwd(), 'components/shared/GptAdSlot.tsx'), 'utf8');
    const rewardedSource = readFileSync(resolve(process.cwd(), 'services/rewardedWebAd.ts'), 'utf8');
    const experimentSource = readFileSync(resolve(process.cwd(), 'services/assistedApplicationExperiment.ts'), 'utf8');

    // Owner decision 2026-10-03: no GPT rewarded request until the unit has demand.
    expect(gptSource).toContain('export const GPT_REWARDED_ENABLED = false;');
    expect(rewardedSource).toContain(
      "if (!GPT_REWARDED_ENABLED) return { reason: 'gpt_unavailable', detail: 'rewarded_disabled' };",
    );
    // The reason the switch reports must keep opening the paid offer instead
    // of a silent hand-off.
    const loadFailures = experimentSource.slice(
      experimentSource.indexOf('export const OFFERWALL_LOAD_FAILURE_REASONS'),
      experimentSource.indexOf('export function isOfferwallLoadFailure'),
    );
    expect(loadFailures).toContain("'gpt_unavailable'");
  });

  it('routes the paid and rewarded treatments through the detail render', () => {
    const start = jobBoardSource.indexOf('const handleApply =');
    const end = jobBoardSource.indexOf('const handleShare =', start);
    const handleApply = jobBoardSource.slice(start, end);
    const rewardedStart = handleApply.indexOf("if (isExternal && assistedApplicationVariant === 'rewarded_ad')");
    const paidStart = handleApply.indexOf("if (assistedApplicationVariant === 'assisted_application')");
    const rewardedArm = handleApply.slice(rewardedStart, paidStart);
    const paidArm = handleApply.slice(paidStart);

    expect(paidArm).toMatch(
      /setAssistedApplicationJob\(job\);[\s\S]*if \(!isJobDetailView\) openDetail\(job, true\);/,
    );
    expect(rewardedArm).toContain("'rewarded_application_offer_requested'");
    expect(rewardedArm).toContain("provider: 'google_gpt_rewarded_web'");
    // The click opens the offer; the offer owns the Google request for that
    // click and opens the video on rewardedSlotReady, so the click handler
    // never decides no-fill from a request that is still pending.
    expect(rewardedArm).not.toContain('showRewardedWebAd(');
    expect(rewardedArm).not.toContain("'not_ready_on_candidate_click'");
    expect(rewardedArm).toContain('setRewardedApplicationJob(job)');
    expect(rewardedArm).toContain('if (!isJobDetailView) openDetail(job, true)');
    expect(jobBoardSource).toContain('openDetail(rewardedApplicationJob, true)');
    expect(jobBoardSource).toContain('RewardedApplicationOffer');
    expect(jobBoardSource).toContain('preloadRewardedWebAd');
    expect(jobBoardSource).toContain("import { preloadRewardedWebAd } from '@/services/rewardedWebAd';");
    expect(jobBoardSource).toContain('shouldPreloadRewardedApplicationAd');
    expect(jobBoardSource).not.toContain('rewarded_application_native_offerwall');
    expect(jobBoardSource).not.toContain('RewardedApplicationPage');
    expect(jobBoardSource).not.toContain('rewardedApplicationHandoff');
    expect(jobBoardSource).toMatch(
      /if \(!assistedApplicationJob \|\| isSpontaneousJob\(assistedApplicationJob\) \|\| isJobDetailView \|\| !authResolved\) return;[\s\S]*openDetail\(assistedApplicationJob, true\);/,
    );
  });

  it('keeps the offer mounted in both supported detail render branches', () => {
    expect(jobBoardSource.match(/\{assistedApplicationOfferJsx\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(jobBoardSource.match(/\{rewardedApplicationOfferJsx\}/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the anonymous job-board login gate while allowing the detail request', () => {
    expect(jobBoardSource).toContain("assistedApplicationVariant === 'rewarded_ad' && !authUser?.uid && !isJobDetailView");
    expect(jobBoardSource).toContain('const hasAccess = isLoggedIn || emailAccessGranted || isCrawlerVisitor;');
    expect(jobBoardSource).toContain('isCrawlerVisitorAgent');
  });

  it('preloads the rewarded request only where the Candidati CTA is reachable past the login gate', () => {
    // The preload and the click-time page-load rule share this helper.
    const start = jobBoardSource.indexOf('const offersRewardedApplication =');
    const preload = jobBoardSource.indexOf('const shouldPreloadRewardedApplicationAd = Boolean(', start);
    const end = jobBoardSource.indexOf(');', preload);
    const condition = jobBoardSource.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(condition).toContain('offersRewardedApplication(selectedJob)');
    expect(condition).toContain('isJobDetailView');
    expect(condition).toContain('authResolved');
    expect(condition).toContain('hasAccess');
    expect(condition).toContain("assistedApplicationVariant === 'rewarded_ad'");
    expect(condition).toContain('getRewardedApplicationAccessExpiresAt() === null');
  });

  it('discloses the rewarded video on the labelled Candidati CTAs that open it', () => {
    const start = jobBoardSource.indexOf('const rewardedCtaDisclosure = selectedJob');
    const end = jobBoardSource.indexOf(': null;', start);
    const condition = jobBoardSource.slice(start, end);

    expect(condition).toContain('isExternalApplicationJob(selectedJob)');
    expect(condition).toContain("assistedApplicationVariant === 'rewarded_ad'");
    expect(condition).toContain('!killSwitches.rewardedApplicationAd');
    expect(condition).toContain('getRewardedApplicationAccessExpiresAt() === null');
    expect(condition).toContain("t('jobBoard.assisted.rewardedTitle')");
    expect(jobBoardSource.match(/data-testid="rewarded-cta-disclosure">\{rewardedCtaDisclosure\}/g)).toHaveLength(2);
  });

  it('treats a double click on Candidati as one application offer', () => {
    const start = jobBoardSource.indexOf('const handleApply =');
    const end = jobBoardSource.indexOf('const handleShare =', start);
    const handleApply = jobBoardSource.slice(start, end);
    const guard = 'if (applicationOfferOpenRef.current) return;';

    expect(handleApply.indexOf(guard)).toBeGreaterThan(-1);
    expect(handleApply.indexOf(guard)).toBeLessThan(handleApply.indexOf('trackPublisherApplySignals('));
    expect(handleApply).toMatch(/applicationOfferOpenRef\.current = true;\s*setRewardedApplicationJob\(job\);/);
    expect(handleApply).toMatch(/applicationOfferOpenRef\.current = true;\s*setAssistedApplicationJob\(job\);/);
    expect(jobBoardSource).toMatch(
      /useEffect\(\(\) => \{\s*if \(!rewardedApplicationJob && !assistedApplicationJob\) applicationOfferOpenRef\.current = false;\s*\}, \[assistedApplicationJob, rewardedApplicationJob\]\);/,
    );
  });

  it('hands off to the employer after the reward, and on a failure without the paid fallback', () => {
    expect(jobBoardSource).toMatch(
      /const handleRewardedApplicationUnavailable = \(\s*reason: string,\s*info\?: RewardedOfferUnavailableInfo,\s*\): Promise<RewardedDirectHandoffOutcome> \| undefined => \{[\s\S]*?rewardedDirectHandoffReasonRef\.current = reason;[\s\S]*?if \(!hasTransientUserActivation\(\)\) return Promise\.resolve\('needs_click'\);/,
    );
    expect(jobBoardSource).toMatch(
      /'external_apply_redirected',\s*\{ \.\.\.assistedApplicationJobContext\(job, assistedApplicationVariant\), surface, \.\.\.extraParams \},/,
    );
    // No hand-off of this board navigates the current tab (owner decision 2026-09-29).
    expect(jobBoardSource).toContain("window.open(applyDestination, '_blank', 'noopener,noreferrer');");
    expect(jobBoardSource).not.toContain('window.location.assign(applyDestination)');
    expect(jobBoardSource).not.toMatch(/rewarded-frontaliere-house|\.mp4\b/i);
  });

  it('keeps the offer until the direct hand-off new tab is confirmed, and retries it from the open card', () => {
    // PR #10366 review: a popup blocked with navigator.userActivation.isActive
    // must leave the offer on screen with its "open" card, not lose the employer.
    const start = jobBoardSource.indexOf('const handleRewardedApplicationUnavailable = (');
    const end = jobBoardSource.indexOf('const handleAssistedPaid = () => {', start);
    const handler = jobBoardSource.slice(start, end);
    const direct = handler.slice(handler.indexOf('rewardedDirectHandoffReasonRef.current = reason;'));
    expect(start).toBeGreaterThan(-1);
    expect(handler.indexOf('rewardedDirectHandoffReasonRef.current = reason;')).toBeGreaterThan(-1);
    // Watching starts before window.open; the offer unmounts only on a confirmed tab.
    expect(direct.indexOf('const opened = watchNewTabOpened();')).toBeGreaterThan(-1);
    expect(direct.indexOf('const opened = watchNewTabOpened();')).toBeLessThan(
      direct.indexOf("redirectExternalApplication(job, 'rewarded_application_inline_unavailable', true, {"),
    );
    expect(direct).toMatch(/return opened\.then\(\(ok\) => \{\s*if \(ok\) setRewardedApplicationJob\(null\);\s*return ok;\s*\}\);/);
    expect(direct).not.toContain('window.location.assign');
    // The card's click retries the same direct hand-off in a new tab.
    expect(jobBoardSource).toMatch(
      /\} else if \(directReason !== null\) \{[\s\S]*?redirectExternalApplication\(job, 'rewarded_application_inline_unavailable', false, \{\s*handoff: 'direct_external',\s*reason: directReason,\s*\}\);/,
    );
    expect(jobBoardSource).toMatch(/if \(!rewardedApplicationJob\) \{[\s\S]*?rewardedDirectHandoffReasonRef\.current = null;/);
  });

  it('opens the employer in a new tab after the reward and from the free button of the paid offer', () => {
    // Owner decision 2026-09-29: the visitor keeps the site. The offer calls
    // onContinue only inside a click's activation (see RewardedApplicationOffer).
    expect(jobBoardSource).toMatch(
      /const handleRewardedApplicationContinue = \(\): Promise<boolean> => \{[\s\S]*?redirectExternalApplication\(job, 'rewarded_application_inline_completed', true, \{\s*handoff: 'rewarded_granted',\s*\}\);/,
    );
    const start = jobBoardSource.indexOf('const handleAssistedExternal = () => {');
    const end = jobBoardSource.indexOf('const handleRewardedApplicationContinue = (): Promise<boolean> => {', start);
    const handler = jobBoardSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(handler).toMatch(
      /void redirectExternalApplication\(\s*job,\s*assistedApplicationVariant === 'rewarded_ad' \? 'rewarded_application_fallback' : 'assisted_application_offer',\s*true,\s*\);/,
    );
    // The new tab opens synchronously, inside the click: no await before it.
    const redirect = jobBoardSource.slice(
      jobBoardSource.indexOf('const redirectExternalApplication = async ('),
      jobBoardSource.indexOf('const handleAssistedExternal = () => {'),
    );
    expect(redirect).not.toContain('await ');
  });

  it('keeps the offer until the new tab takes the foreground, so a blocked popup brings the open card back', () => {
    const start = jobBoardSource.indexOf('const handleRewardedApplicationContinue = (): Promise<boolean> => {');
    const end = jobBoardSource.indexOf('// Only a fresh page load can hold the Offerwall', start);
    const handler = jobBoardSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    // Watching starts before window.open: the new tab can hide the page at once.
    expect(handler.indexOf('const opened = watchNewTabOpened();')).toBeGreaterThan(-1);
    expect(handler.indexOf('const opened = watchNewTabOpened();')).toBeLessThan(handler.indexOf('redirectExternalApplication('));
    // The offer unmounts only on a confirmed tab; otherwise it shows its card.
    expect(handler).toMatch(/return opened\.then\(\(ok\) => \{\s*if \(ok\) setRewardedApplicationJob\(null\);\s*return ok;\s*\}\);/);
    expect(handler).not.toMatch(/if \(!job\) return Promise\.resolve\(true\);\s*setRewardedApplicationJob\(null\);/);
  });

  it('sends the pending receipts of earlier rewarded grants from a visible job-board page', () => {
    // services/rewardedHandoffLedger.ts: the visitor who never came back to
    // the tab after the employer's page opened is counted on the next visit.
    expect(jobBoardSource).toContain("import { flushHandoffReceipts } from '@/services/rewardedHandoffLedger';");
    expect(jobBoardSource).toMatch(/useEffect\(\(\) => \{\s*flushHandoffReceipts\(\);\s*\}, \[\]\);/);
  });

  it('resumes a click whose access is already granted on the open card, never in this tab', () => {
    const start = jobBoardSource.indexOf('const offerwallResumeCheckedRef = useRef(false);');
    const end = jobBoardSource.indexOf('const handleShare = async', start);
    const effect = jobBoardSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(effect).not.toContain("redirectExternalApplication(selectedJob, 'rewarded_application_entitlement', false, true)");
    expect(effect).toMatch(
      /'rewarded_application_access_used'[\s\S]*?applicationOfferOpenRef\.current = true;\s*setRewardedApplicationOpenCardOnly\(true\);\s*setRewardedApplicationResumed\(true\);\s*setRewardedApplicationJob\(selectedJob\);\s*return;/,
    );
    expect(jobBoardSource).toContain('startInHandoff={rewardedApplicationOpenCardOnly}');
    // Its "open" click keeps the entitlement surface and opens a new tab.
    expect(jobBoardSource).toMatch(
      /if \(rewardedApplicationOpenCardOnly\) \{[\s\S]*?redirectExternalApplication\(job, openCardSurfaceRef\.current, false\);/,
    );
    expect(jobBoardSource).toContain("const openCardSurfaceRef = useRef('rewarded_application_entitlement');");
    expect(jobBoardSource).toMatch(
      /if \(!rewardedApplicationJob\) \{[^}]*openCardSurfaceRef\.current = 'rewarded_application_entitlement';/,
    );
  });

  it('opens the paid offer when the Offerwall chain failed to load or the ad was refused, with the flag on', () => {
    const start = jobBoardSource.indexOf('const handleRewardedApplicationUnavailable = (');
    const end = jobBoardSource.indexOf('const handleAssistedPaid = () => {', start);
    const handler = jobBoardSource.slice(start, end);
    // No second paid offer after the paid choice shown before the Offerwall.
    const fallback = handler.indexOf(
      'if (offerwallPaidFallbackEnabled && shouldOfferPaidFallback(reason) && !info?.paidOfferShown) {',
    );
    const redirect = handler.indexOf("redirectExternalApplication(job, 'rewarded_application_inline_unavailable'");

    expect(fallback).toBeGreaterThan(-1);
    expect(fallback).toBeLessThan(redirect);
    expect(handler.slice(fallback, redirect)).toMatch(
      /setRewardedApplicationJob\(null\);[\s\S]*setAssistedOfferSource\('offerwall_fallback'\);\s*setAssistedApplicationJob\(job\);[\s\S]*'offerwall_paid_fallback_offered'[\s\S]*return;/,
    );
    expect(handler.slice(fallback, redirect)).toMatch(
      /const resumedJobId = assistedResumeJobRef\.current;\s*if \(!invalidateAssistedCheckout\(\)\) return;[\s\S]*assistedResumeJobRef\.current = resumedJobId;/,
    );
    expect(jobBoardSource).toMatch(
      /useOfferwallPaidFallback\(\s*alwaysRewardedApplicationSurface && !shouldBypassAssistedApplicationExperiment,\s*\)/,
    );
    expect(jobBoardSource).toContain(
      "const rewardedFallbackOffer = assistedApplicationVariant === 'rewarded_ad' && assistedOfferSource === 'offerwall_fallback';",
    );
    expect(jobBoardSource).toContain('const assistedApplicationOfferJsx = activeSumUpPayment && !sumUpPaymentDismissed && !unifiedAssistedCheckout && !boardFallbackSingleScreen && !(boardSingleScreen && rewardedApplicationJob) ? (');
    expect(jobBoardSource).toContain(') : assistedApplicationJob && assistedOfferAvailable ? (');
    expect(jobBoardSource).toContain('if (!job || !assistedOfferAvailable) return;');
    expect(jobBoardSource).toMatch(
      /const startAssistedCheckout = async \(job: JobListing, extra: Record<string, unknown> = \{\}, initiation: AssistedCheckoutInitiation = 'explicit'\) => \{\s*if \(assistedCheckoutBusy \|\| assistedCheckoutInFlightRef\.current\s*\|\| \(sumUpPaymentSubmissionLockRef\.current && sumUpPaymentRecoveryStatusRef\.current !== 'idle'\)\) return;\s*setSumUpPaymentDismissed\(false\);/,
    );
    expect(jobBoardSource).toMatch(
      /assistedCheckoutInFlightRef\.current = true;\s*void preloadSumUpPaymentWidget\(\s*assistedApplicationPaymentProviderReady && assistedApplicationPaymentProvider === 'sumup' \? 'sumup' : undefined,\s*\);\s*setAssistedCheckoutBusy\(true\);/,
    );
    expect(jobBoardSource).toContain(
      "? 'assisted_application' : 'offerwall_fallback',",
    );
  });

  it('asks the fit while the offer opens and lets an incompatible verdict replace the payment only before it starts', () => {
    const start = jobBoardSource.indexOf('checkAssistedApplicationFit({');
    const end = jobBoardSource.indexOf('const retryUnifiedCheckout', start);
    const fitEffect = jobBoardSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    // Fit check and checkout start from the same open offer, in parallel.
    expect(jobBoardSource).toContain("void startAssistedCheckout(assistedApplicationJob, { trigger: 'unified_checkout_open' }, 'auto');");
    expect(fitEffect).toMatch(/shouldReplacePaymentWithFitVerdict\(verdict\.status, assistedPaymentStartedRef\.current\)\) return;/);
    expect(fitEffect).toMatch(/setSumUpPayment\(null\);[\s\S]*setAssistedCheckoutError\([\s\S]*jobBoard\.assisted\.fitBlocked/);
    // Any SumUp response that shows the payment was sent protects it from the late verdict.
    expect(jobBoardSource).toMatch(/if \(isAssistedPaymentStartedResponse\(type\)\) \{\s*if \(!sumUpPaymentSubmissionLockRef\.current\) \{[\s\S]*?\}\s*assistedPaymentStartedRef\.current = true;/);
    expect(jobBoardSource).toContain("trackAssistedApplicationEvent('assisted_application_checkout_ready'");
    // One panel is rendered once and reused by the classic, unified, and sheet branches.
    expect(jobBoardSource.match(/onReady=\{handleSumUpReady\}/g)).toHaveLength(1);
    expect(jobBoardSource.match(/assistedApplicationCardPanelJsx/g)).toHaveLength(5);
  });

  it('warms the checkout only where the paid offer is available, at idle and on the first press of Candidati', () => {
    const start = jobBoardSource.indexOf('const warmAssistedCheckout = useCallback(');
    const end = jobBoardSource.indexOf('const retryUnifiedCheckout', start);
    const warm = jobBoardSource.slice(start, end);
    expect(warm).toContain("assistedApplicationVariant === 'rewarded_ad' && authResolved && hasAccess");
    expect(warm).toContain('if (rewarded && !offerwallPaidFallbackEnabled) return;');
    expect(warm).toContain("import('@/components/community/AssistedApplicationOffer')");
    expect(warm).toContain('preloadAssistedApplicationAuth()');
    expect(warm).toContain("preloadSumUpPaymentWidget('sumup')");
    expect(warm).not.toContain('createAssistedApplicationCheckout(');
    expect(warm).toContain('requestIdleCallback');
    // An official notice has no paid checkout to warm (#23859): the main apply
    // buttons drop the handlers, and isExternalApplicationJob stops the warm-up.
    expect(warm).toContain('!isExternalApplicationJob(selectedJob)');
    const noticeGuard = /const selectedJobActionIsNotice = selectedJobAction\?\.kind === 'official-notice';/.test(jobBoardSource);
    const nonApplicationGuard = /const selectedJobActionIsNonApplication = Boolean\(\s*selectedJobAction && selectedJobAction\.kind !== 'application',?\s*\);/.test(jobBoardSource);
    expect(noticeGuard || nonApplicationGuard).toBe(true);
    const actionKinds = Array.from(jobActionDestinationSource.matchAll(/\|\s*\{\s*kind: '([^']+)'/g), ([, kind]) => kind);
    expect(actionKinds).toContain('application');
    expect(actionKinds).toContain('official-notice');
    if (nonApplicationGuard) {
      expect(actionKinds).toContain('official-portal');
    } else {
      expect(actionKinds.filter((kind) => kind !== 'application').every((kind) => kind === 'official-notice')).toBe(true);
    }
    const actionGuard = nonApplicationGuard ? 'selectedJobActionIsNonApplication' : 'selectedJobActionIsNotice';
    const unlessNotice = String.raw`\{${actionGuard} \? undefined : warmAssistedCheckout\}`;
    expect(jobBoardSource.match(new RegExp(`onPointerDown=${unlessNotice} onFocus=${unlessNotice}`, 'g'))?.length).toBeGreaterThanOrEqual(3);
  });

  it('offers the paid application before the Offerwall under the paid-fallback flag', () => {
    // Owner decision 2026-10-03: the paid choice first, the Offerwall prepared
    // hidden behind it; ASSISTED_APPLICATION_OFFERWALL_FALLBACK off restores
    // the Offerwall-only click.
    const start = jobBoardSource.indexOf('const rewardedApplicationOfferJsx = ');
    const end = jobBoardSource.indexOf('const authGateModalJsx = ', start);
    const offer = jobBoardSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(offer).toMatch(
      /paidChoice=\{offerwallPaidFallbackEnabled && !rewardedApplicationFreeChosen \? \{\s*onChoosePaid: \(\) => startAssistedCheckout\(rewardedApplicationJob, \{ trigger: 'offerwall_first' \}\),\s*paidLoading: assistedCheckoutBusy \|\| sumUpPaymentBusy\s*\|\| \(sumUpPaymentSubmissionLockRef\.current && sumUpPaymentRecoveryStatus !== 'idle'\),\s*error: assistedCheckoutError,\s*\.\.\.\(boardSingleScreen \? \{[^]*?\} : \{\}\),\s*\} : undefined\}/,
    );
    expect(offer).toContain('paidLoading: sumUpPaymentBusy || sumUpPaymentSubmissionLockRef.current');
    expect(offer).toContain("|| sumUpPaymentRecoveryStatus !== 'idle'");
    expect(offer).toContain('paidOfferSeen={rewardedApplicationFreeChosen}');
    // Closing the choice invalidates the pending checkout and clears its state.
    const dismiss = offer.slice(offer.indexOf('onDismiss='), offer.indexOf('dismissed='));
    expect(dismiss).toMatch(/if \(!invalidateAssistedCheckout\(\)\) return;\s*setRewardedApplicationJob\(null\);/);
  });

  it('resumes a free choice straight to the Offerwall, and loads the offers ahead of the click', () => {
    // A free choice that needed the recovery reload: the resumed click skips the choice.
    expect(jobBoardSource).toMatch(
      /'rewarded_application_offer_resumed', context\);\s*applicationOfferOpenRef\.current = true;\s*setRewardedApplicationFreeChosen\(resume\.choice === 'free'\);/,
    );
    // The offers' code is loaded while the job is read, and a click never looks dead meanwhile.
    expect(jobBoardSource).toMatch(
      /if \(rewarded\) void import\('@\/components\/community\/RewardedApplicationOffer'\)/,
    );
    expect(jobBoardSource).toContain('<Suspense fallback={applicationOfferCodeLoadingJsx}>\n   <RewardedApplicationOffer');
    expect(jobBoardSource).toContain('<Suspense fallback={applicationOfferCodeLoadingJsx}>\n   <AssistedApplicationOffer');
  });

  it('forces the rewarded treatment on every job-board section', () => {
    // Same shared matcher as the click-only Offerwall gate (owner decision
    // 2026-09-26: every canton, the Switzerland aggregator, every locale).
    expect(jobBoardSource).toContain(
      "import { isJobBoardSectionPathname } from '../../scripts/lib/jobBoardSections.mjs';",
    );
    expect(jobBoardSource).toMatch(
      /function isAlwaysRewardedApplicationSurface\(\): boolean \{[^}]*return isJobBoardSectionPathname\(window\.location\.pathname\);\s*\}/,
    );
    expect(jobBoardSource).not.toMatch(/cerca-lavoro-ticino\(\?:/);
    expect(jobBoardSource).toMatch(
      /const assistedApplicationVariant = shouldBypassAssistedApplicationExperiment[\s\S]*\? 'control'[\s\S]*: alwaysRewardedApplicationSurface[\s\S]*'rewarded_ad'/,
    );
    expect(jobBoardSource).toContain('killSwitches.rewardedApplicationAd');
  });

  it('bypasses the paid and rewarded experiment for crawlers and automated browsers', () => {
    expect(jobBoardSource).toContain(
      "const isCrawlerVisitor = useMemo(() => isCrawlerVisitorAgent(navigator.userAgent || ''), []);",
    );
    expect(jobBoardSource).toContain("import { isLikelyBot } from '@/services/botPatterns';");
    expect(jobBoardSource).toContain(
      'const shouldBypassAssistedApplicationExperiment = isCrawlerVisitor || isLikelyBotVisitor;',
    );
    expect(jobBoardSource).toContain(
      'const isLikelyBotVisitor = useMemo(() => isLikelyBot(), []);',
    );
    expect(jobBoardSource).toMatch(
      /useAssistedApplicationVariant\([\s\S]*!shouldBypassAssistedApplicationExperiment[\s\S]*\)/,
    );
    expect(jobBoardSource).toMatch(
      /const assistedApplicationVariant = shouldBypassAssistedApplicationExperiment[\s\S]*\? 'control'/,
    );
    expect(jobBoardSource).toMatch(
      /if \(shouldBypassAssistedApplicationExperiment \|\| !assistedApplicationVariantReady[\s\S]*trackAssistedApplicationEvent\(/,
    );
  });

  it('keeps Delega completa fixed and waits for the layout assignment before either paid offer', () => {
    expect(jobBoardSource).toContain('useAssistedApplicationLayoutVariant');
    expect(jobBoardSource).toContain('assistedApplicationLayoutVariantReady');
    expect(jobBoardSource).toContain("const assistedApplicationCopyVariant: AssistedApplicationCopyVariant = 'handled_for_you';");
    expect(jobBoardSource).toContain('active: assistedApplicationLayoutExperimentActive');
    expect(jobBoardSource).toContain('copyVariant: assistedApplicationCopyVariant');
    expect(jobBoardSource).toContain('copyVariant={assistedApplicationCopyVariant}');
    expect(jobBoardSource).toContain('layoutVariant={assistedApplicationLayoutVariant}');
    expect(jobBoardSource).toContain('layoutExperimentActive={assistedApplicationLayoutExperimentActive}');
  });

  it('restores only an existing session, signs in on a tap and records the auth resume', () => {
    const start = jobBoardSource.indexOf('const startAssistedCheckout = ');
    const end = jobBoardSource.indexOf('// A treatment click can happen', start);
    const checkout = jobBoardSource.slice(start, end);

    // Behaviour in tests/assisted-application-signin-to-pay.test.tsx.
    expect(checkout).toContain('restoreAssistedApplicationSession()');
    expect(checkout).not.toContain("reason: 'auth_failed'");
    expect(checkout).toContain("if (initiation === 'explicit') await signInForAssistedCheckout(job, extra);");
    expect(checkout).toContain("const failureReason = errorCode === 'assisted_application_auth_required'");
    expect(checkout).toContain("'session_creation_failed'");
    expect(checkout).toContain('error_code: getAssistedApplicationCheckoutErrorCode(error)');
    expect(checkout).toContain("'checkout_resumed'");
    // The sign-in page is pushed only after a tap, on the server's refusal too.
    expect(checkout).toMatch(/if \(failureReason === 'auth_required' && startedBy === 'explicit'\) \{\s*saveAssistedCheckoutAuthResume\(String\(job\.id\)/);
    expect(checkout.match(/onRequireAuth\?\.\(\)/g)).toHaveLength(1);
    expect(checkout).not.toContain('error.message');
  });
});
