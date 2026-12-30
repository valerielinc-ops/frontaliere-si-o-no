import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(process.cwd(), 'components/community/JobBoard.tsx'), 'utf8');

function between(start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  const to = source.indexOf(end, from);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('JobBoard, two ways to pay', () => {
  it('routes every JobBoard SumUp submit through the controlled panel and records the exact checkout first', () => {
    expect(source).not.toMatch(/<SumUpPaymentWidget\b/);
    const panel = between('const assistedApplicationCardPanelJsx =', 'const checkoutContinueJob');
    expect(panel).toContain('<AssistedApplicationCardPanel');
    expect(panel).toContain('onSubmitStart={async (widgetContext) =>');
    expect(panel).toContain('markAssistedApplicationPaymentAttempt(');
    expect(panel).toContain('payment.orderId, widgetContext.checkoutId, panelPaymentOption, locale, payment.user');
    expect(panel).toContain('updateSumUpPaymentRecoveryStatus(\'pending\')');
  });

  it('keeps the uncertain server-marked checkout locked across option changes and close', () => {
    expect(source).toContain('markAssistedApplicationPaymentAttempt(');
    expect(source).toContain('payment.orderId, widgetContext.checkoutId, panelPaymentOption, locale, payment.user');
    expect(source).toContain('clearLocalAssistedApplicationPaymentAttempt(payment.orderId, \'now\')');
    expect(source).toContain('disabled: sumUpPaymentBusy || sumUpPaymentRecoveryStatus !== \'idle\' || sumUpPaymentSubmissionLockRef.current');
    expect(source).toContain('if (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current !== \'idle\')');
  });

  it('reads the public switch for both the unified checkout and the rewarded SumUp sheet', () => {
    expect(source).toMatch(/const sumUpSheetCheckout = assistedApplicationVariant === 'rewarded_ad'\s*&& assistedApplicationPaymentProviderReady\s*&& assistedApplicationPaymentProvider === 'sumup';/);
    expect(source).toContain('useAssistedApplicationPayOnSubmission(unifiedAssistedCheckout || sumUpSheetCheckout)');
    expect(source).toMatch(/const payOnSubmissionOffered = \(unifiedAssistedCheckout \|\| sumUpSheetCheckout\)\s*&& payOnSubmissionFlag.enabled && payLaterBlock !== 'unavailable';/);
    expect(source).toContain('const unifiedPaymentOptions = payOnSubmissionOffered ? {');
    expect(source).toContain('paymentOptions={boardFallbackSingleScreen ? boardCheckoutPaymentProps.paymentOptions : unifiedAssistedCheckout ? unifiedPaymentOptions : undefined}');
    expect(source).toMatch(/\) : unifiedAssistedCheckout && activeSumUpPayment \? \(\s*assistedApplicationCardPanelJsx/);
  });

  it('opens the separate sheet from the paid choice and keeps the original widget when the second option is off or unavailable', () => {
    expect(source).toContain("onChoosePaid: () => startAssistedCheckout(rewardedApplicationJob, { trigger: 'offerwall_first' })");
    const sheet = between('const assistedApplicationOfferJsx = activeSumUpPayment', ') : assistedApplicationJob && assistedOfferAvailable');
    expect(sheet).toMatch(/<SumUpPaymentSheet[^]*?<AssistedApplicationPaymentChoice[^]*?\{assistedApplicationCardPanelJsx\}[^]*?<\/SumUpPaymentSheet>/);
    expect(sheet).toContain('onSelect={selectSheetPayOption}');
    expect(sheet).toContain('onPrepare={prepareCardSetup}');
    expect(sheet).toContain('prices={sheetPaymentPrices}');
  });

  it('starts the board checkout once per open choice and keeps it inside the offer', () => {
    expect(source).toContain('boardSingleScreenEnabled === true && sumUpSheetCheckout && offerwallPaidFallbackEnabled');
    const checkout = between('const startBoardCheckout = ', 'if (!assistedApplicationJob) {');
    expect(checkout).toContain('startAssistedCheckout(job, { trigger: OFFERWALL_FIRST_UNIFIED_TRIGGER }, initiation)');
    expect(checkout).toMatch(/const key = [^\n]+authUser\?\.uid[^\n]+;\s*if \(boardCheckoutAutoStartRef\.current === key\) return;\s*boardCheckoutAutoStartRef\.current = key;/);
    expect(checkout).toContain("void startBoardCheckout(job, 'auto')");
    expect(source).toContain('...(isBoardCheckout ? { trigger: OFFERWALL_FIRST_UNIFIED_TRIGGER } : {})');
    expect(source).toContain('activeSumUpPayment && !sumUpPaymentDismissed && !unifiedAssistedCheckout && !boardFallbackSingleScreen && !(boardSingleScreen && rewardedApplicationJob)');
    const offer = between('const rewardedApplicationOfferJsx', 'const authGateModalJsx');
    expect(offer).toContain('(!activeSumUpPayment || boardSingleScreen)');
    expect(offer).toMatch(/\.\.\.\(boardSingleScreen \? \{[^]*?onChoiceVisible: \(\) => autoStartBoardCheckout\(rewardedApplicationJob\),\s*onChooseFree: \(\) => invalidateAssistedCheckout\(\),[^]*?\.\.\.boardCheckoutPaymentProps/);
  });

  it('wires the spontaneous cards to a paid offer on both human surfaces', () => {
    const availability = between('const spontaneousOfferAvailable', 'const [rewardedApplicationJob');
    expect(availability).toMatch(/spontaneousOfferAvailable = assistedApplicationVariant === 'assisted_application'\s*\|\| assistedApplicationVariant === 'rewarded_ad';/);
    expect(availability).toContain("assistedOfferSource === 'spontaneous' && spontaneousOfferAvailable");
    expect(availability).toMatch(/assistedOfferAvailable = [^;]+\|\| spontaneousOfferOpen;/);
    const sections = source.match(/<SpontaneousChannelsSection\s[\s\S]*?\/>/g) ?? [];
    expect(sections).toHaveLength(2);
    for (const mode of ['company', 'search']) {
      const modeProp = new RegExp(String.raw`\smode="${mode}"`);
      const sectionsForMode = sections.filter(section => modeProp.test(section));
      expect(sectionsForMode, mode).toHaveLength(1);
      expect(sectionsForMode[0], mode).toMatch(/\sofferAvailable=\{spontaneousOfferAvailable\}/);
      expect(sectionsForMode[0], mode).toMatch(/\sonApply=\{handleSpontaneousApply\}/);
    }

    const click = between('const handleSpontaneousApply', 'const handleAssistedPaid');
    expect(click).toMatch(/if \(!spontaneousOfferAvailable\) return;[^]*setAssistedOfferSource\('spontaneous'\);[^]*setAssistedApplicationJob\(job/);
    const pay = between('const handleAssistedPaid', 'const startAssistedCheckout');
    expect(pay).toMatch(/if \(!job \|\| !assistedOfferAvailable\) return;\s*return startAssistedCheckout\(job\);/);
    const checkout = between('const startAssistedCheckout', 'const startBoardCheckout');
    expect(checkout).toMatch(/const checkoutInput: AssistedApplicationCheckoutInput = \{[^]*?\.\.\.spontaneousCheckoutFields\(job\)[^]*?createAssistedApplicationCheckout\(\s*\{ \.\.\.checkoutInput, checkoutInitiation: startedBy \}/);
    expect(checkout).toContain("isSpontaneousJob(job) ? { source: 'spontaneous' }");
    expect(source).toContain("trigger={spontaneousOfferOpen ? 'spontaneous' : boardFallbackSingleScreen ? OFFERWALL_FIRST_UNIFIED_TRIGGER : undefined}");
  });

  it('keeps spontaneous offers on the list and waits for the final auth-keyed board', () => {
    const routeEffect = between('// A treatment click', '// Rewarded treatment clicks');
    expect(routeEffect).toMatch(/if \([^)]*isSpontaneousJob\(assistedApplicationJob\)[^]*?\) return;\s*openDetail/);
    const openDetail = between('const openDetail = useCallback', 'const renderJobCard');
    expect(openDetail).toContain('if (!authResolved || isSpontaneousJob(job)) return;');
    expect(source).toContain('{spontaneousOfferJsx}');
    expect(source).toContain('offerReady={authResolved && !newsletterAutologinInFlight && assistedApplicationVariantReady}');
  });

  it('keeps the unavailable Offerwall fallback inline only with the board flag on', () => {
    expect(source).toMatch(/boardFallbackSingleScreen = boardSingleScreen && \(rewardedFallbackOffer \|\| spontaneousOfferOpen\)\s*&& Boolean\(assistedApplicationJob\)/);
    const checkout = between('const autoStartBoardCheckout', 'if (!assistedApplicationJob) {');
    expect(checkout).toMatch(/if \(boardFallbackSingleScreen && assistedApplicationJob\) \{\s*autoStartBoardCheckout\(assistedApplicationJob\);/);

    const payment = between('const boardCheckoutPaymentProps', 'const assistedApplicationOfferJsx');
    expect(payment).toContain('...unifiedPaymentOptions');
    expect(payment).toContain('<div className="min-h-[496px] min-w-0">{assistedApplicationCardPanelJsx}</div>');

    const fallback = between('const assistedApplicationOfferJsx', 'const spontaneousOfferJsx');
    expect(fallback).toMatch(/activeSumUpPayment && !sumUpPaymentDismissed && !unifiedAssistedCheckout && !boardFallbackSingleScreen[^]*?<SumUpPaymentSheet/);
    expect(fallback).toContain('unifiedCheckout={unifiedAssistedCheckout || boardFallbackSingleScreen}');
    expect(fallback).toContain('paymentWidget={boardFallbackSingleScreen ? boardCheckoutPaymentProps.paymentWidget :');
    expect(fallback).toContain('onChoosePaid={boardFallbackSingleScreen ? retryUnifiedCheckout : handleAssistedPaid}');
    expect(fallback).toContain('onChooseExternal={handleAssistedExternal}');
    const external = between('const handleAssistedExternal', 'const handleRewardedApplicationContinue');
    expect(external).toMatch(/if \(!invalidateAssistedCheckout\(\)\) return;\s*setAssistedApplicationJob\(null\);/);
  });

  it('reports the shown and selected events with the bacheca trigger and passes the selection to card setup', () => {
    const options = between('const sheetPaymentOptionsContext', '// A treatment click');
    expect(options).toMatch(/'assisted_application_payment_options_shown'[^]*?trigger: 'offerwall_first'/);
    expect(options).toMatch(/'assisted_application_payment_option_selected'[^]*?trigger: 'offerwall_first'[^]*?selectAssistedPayOption\(option\)/);
    const select = between('const selectAssistedPayOption = useCallback(', 'The order may be created');
    expect(select).toContain("if (option === 'on_submission') void prepareCardSetup();");
  });

  it('prepares the card registration on the order that already exists and never creates a second order', () => {
    const prepare = between('const prepareCardSetup = useCallback(', 'const selectAssistedPayOption');
    expect(prepare).toContain('createAssistedApplicationCardSetup({ orderId, locale }, authUser)');
    expect(prepare).not.toContain('createAssistedApplicationCheckout');
    expect(prepare).not.toContain('startAssistedCheckout');
    // One call per order at a time (the look-ahead holds the request in flight), and none once the form for
    // that order is there.
    expect(prepare).toContain('cardSetupLookaheadRef.current.prepare({');
    expect(prepare).toContain('hasForm: cardSetup?.orderId === payment.orderId,');
    expect(prepare).toContain('create: async (orderId) => {');
    expect(prepare).toContain('createAssistedApplicationCardSetup({ orderId, locale }, authUser)');
    // A late answer for a closed or replaced offer is dropped.
    expect(prepare).toContain('isStale: (version) => assistedCheckoutRequestVersionRef.current !== version,');
  });

  it('falls back to paying now when the server says the limit is reached or the way is unavailable', () => {
    const prepare = between('const prepareCardSetup = useCallback(', 'const selectAssistedPayOption');
    expect(prepare).toContain('payOnSubmissionBlockFor(code)');
    // The fall-back updates the ref too, so a registration still on its way sees the option as «Subito».
    expect(prepare).toMatch(/if \(block\) \{\s*setPayLaterBlock\(block\);\s*assistedPayOptionRef\.current = 'now';\s*setAssistedPayOption\('now'\);/);
    expect(prepare).toContain("reason: 'card_setup_failed'");
  });

  it('returns after the widget callback and leaves confirmation measurement to the backend-verified order page', () => {
    const complete = between('const completeSumUpOrder = useCallback(', 'const handleSumUpResponse = useCallback(');
    expect(complete).not.toContain("trackAssistedApplicationEvent('assisted_application_order_confirmed'");
    expect(complete).toContain("returnUrl.searchParams.set('assisted_application_order_id', payment.orderId);");
    const response = between('const handleSumUpResponse = useCallback(', 'const handleSumUpReady = useCallback(');
    expect(response).toContain('completeSumUpOrder(activeSumUpPayment);');
    expect(response).not.toContain("trackAssistedApplicationEvent('assisted_application_order_confirmed'");
    const upload = readFileSync(resolve(process.cwd(), 'components/community/AssistedApplicationUpload.tsx'), 'utf8');
    expect(upload).toContain('getDocFromServer(orderRef)');
    expect(upload).toContain('trackAssistedApplicationOrderConfirmedOnce(orderId, data, orderEventContext(data));');
  });

  it('does not count the pasted-link widget callback before the backend-confirmed order page', () => {
    const pasteLink = readFileSync(resolve(process.cwd(), 'components/community/PasteLinkApplicationPage.tsx'), 'utf8');
    const start = pasteLink.indexOf('const handlePaymentResponse = useCallback(');
    const end = pasteLink.indexOf('// The order is paid:', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const response = pasteLink.slice(start, end);
    expect(response).toContain("if (type === 'success') {");
    expect(response).toContain('window.location.assign(returnUrl.toString());');
    expect(response).not.toContain("trackAssistedApplicationEvent('assisted_application_order_confirmed'");
  });

  it('opens the order as the 2.99 € one and says so in the checkout events', () => {
    expect(source).toContain("payment_option: 'now' as const,");
  });

  it('hands the panel only the selected checkout while keeping the other checkout prepared for a later choice', () => {
    const panel = between('<AssistedApplicationCardPanel', '</Suspense>');
    expect(panel).toContain("checkoutId={panelPaymentOption === 'on_submission' ? registerCheckoutId : payCheckoutId}");
    expect(panel).not.toContain('standbyCheckoutId');
    expect(source).toMatch(/const registerCheckoutId = !activeSumUpPayment \|\| sheetCheckoutNeedsRefresh\s*\? null : cardSetup\?\.orderId === activeSumUpPayment\.orderId \? cardSetup\.checkoutId : null;/);
    expect(source).toMatch(/const payCheckoutId = !activeSumUpPayment \|\| cardCheckoutFailed \|\| sheetCheckoutNeedsRefresh\s*\|\| sumUpPaymentExpiredCheckoutId === activeSumUpPayment\?\.checkoutId\s*\? null : activeSumUpPayment\.checkoutId;/);
  });

  it('receives SumUp response details and records invalid input reasons plus a missing-response timeout', () => {
    const response = between('const handleSumUpResponse = useCallback(', 'const handleSumUpReady = useCallback(');
    expect(response).toContain('(type: string, body: unknown, widgetContext?');
    expect(response).toContain("trackAssistedApplicationEvent('checkout_invalid'");
    expect(response).toContain('getAssistedApplicationSumUpResponseReason(body)');
    expect(response).toContain("reason: 'no_response'");
  });

  it('checks the same order before reopening SumUp after an ambiguous response', () => {
    const check = between('const checkSumUpPaymentStatus = useCallback(', 'const handleSumUpReady = useCallback(');
    expect(check).toContain('verifyPaymentStatus: true');
    expect(check).toContain('expectedCheckoutId: payment.checkoutId');
    expect(check).toContain('verifyAssistedApplicationCardSetup');
    expect(check).toContain('checkoutId: setup.checkoutId');
    expect(check).toContain("assistedPayOption === 'on_submission'");
    expect(check).toContain("result.status === 'paid'");
    expect(check).toContain("result.status === 'pending'");
    expect(check).toContain("result.recoveryState === 'retryable'");
    expect(check).toMatch(/if \(result\.recoveryState === 'pending'\) \{\s*updateSumUpPaymentRecoveryStatus\('pending'\);\s*return;\s*\}/);
    expect(check).toContain('setSumUpPaymentBusy(false)');
    const response = between('const handleSumUpResponse = useCallback(', 'const checkSumUpPaymentStatus = useCallback(');
    expect(response).toMatch(/if \(type === 'fail' \|\| type === 'error'\) \{[^]*?updateSumUpPaymentRecoveryStatus\('pending'\);/);
    expect(response).toMatch(/if \(type === 'invalid'\) \{[^]*?sumUpPaymentSubmissionLockRef\.current = true;[^]*?updateSumUpPaymentRecoveryStatus\('pending'\);/);
  });

  it('reuses the pay-now order quote and keeps pay-later recovery on card setup verification', () => {
    const check = between('const checkSumUpPaymentStatus = useCallback(', 'const handleSumUpReady = useCallback(');
    const retry = between('const retryExpiredPaymentCheckout = useCallback(', 'const handleSumUpReady');
    expect(check).toContain('quotedPriceEurCents: getAssistedApplicationPaymentRecoveryQuotedPriceEurCents(payment.amountCents)');
    expect(retry).toContain('quotedPriceEurCents: getAssistedApplicationPaymentRecoveryQuotedPriceEurCents(payment.amountCents)');
    expect(check).toContain("if (assistedPayOption === 'on_submission') {");
    expect(check).toContain('verifyAssistedApplicationCardSetup({');
    expect(check).toMatch(/if \(assistedPayOption === 'on_submission'\) \{[^]*?return;\s*\}\s*const result = await resumeAssistedApplicationPayment/);
  });

  it('allows replacement only after an explicit EXPIRED status, using the same order and old checkout identity', () => {
    const paymentRetry = between('const retryExpiredPaymentCheckout = useCallback(', 'const handleSumUpReady');
    expect(paymentRetry).toContain('retryTerminalCheckout: true');
    expect(paymentRetry).toContain('expectedCheckoutId: expiredCheckoutId');
    expect(paymentRetry).toContain('result.checkoutId !== expiredCheckoutId');
    const setupRetry = between('const retryCardSetup = useCallback(', 'The offer is counted once');
    expect(setupRetry).toContain('retryTerminalCheckout: true');
    expect(setupRetry).toContain('expectedCheckoutId: expiredCheckoutId');
    expect(setupRetry).toContain("result.terminalStatus === 'FAILED'");
    const status = between('const checkSumUpPaymentStatus = useCallback(', 'const handleSumUpReady = useCallback(');
    expect(status).toContain("result.terminalStatus === 'EXPIRED'");
    expect(status).toContain("result.terminalStatus === 'FAILED'");
  });


  it('does not create the registration ahead of need: it is prepared only at the second option (pointer, focus) or when chosen', () => {
    // The owner\'s rule (card setup created the first time it is needed): no effect prepares it on the order alone.
    expect(source).not.toMatch(/if \(!payOnSubmissionOffered \|\| !activeSumUpPayment\?\.orderId\) return;\s*void prepareCardSetup\(\);/);
    expect(source).toContain('onPrepare: () => { void prepareCardSetup(); }');
    expect(source).toContain('onPrepare={prepareCardSetup}');
    const select = between('const selectAssistedPayOption = useCallback(', 'The order may be created');
    expect(select).toContain("if (option === 'on_submission') void prepareCardSetup();");
  });

  it('reports the selected form ready once per checkout', () => {
    const ready = between('const handleSumUpReady = useCallback(', 'const handleSumUpWidgetError');
    expect(ready).toContain('(readyOption: AssistedApplicationPaymentOption = assistedPayOption)');
    expect(ready).toContain("const registering = readyOption === 'on_submission';");
    expect(ready).toContain('assistedReadyReportedRef.current.has(reportedCheckoutId)');
    expect(ready).toContain('payment_option: readyOption,');
  });

  it('resets the choice with the rest of the checkout when the offer closes', () => {
    const invalidate = between('const invalidateAssistedCheckout = useCallback(', 'const [jobDetailPromptCategory');
    expect(invalidate).toContain('if (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current !== \'idle\')');
    expect(invalidate).toContain("setAssistedPayOption('now');");
    expect(invalidate).toContain('setCardSetup(null);');
    expect(invalidate).toContain('setPayLaterBlock(null);');
  });

  it('prepares the registration ahead without acting on the screen: the look-ahead keeps its answer aside until the option is chosen', () => {
    const prepare = between('const prepareCardSetup = useCallback(', 'const selectAssistedPayOption');
    expect(prepare).toContain('cardSetupLookaheadRef.current.prepare({');
    expect(prepare).toContain("chosen: () => assistedPayOptionRef.current === 'on_submission'");
    // The confirmation goes through the look-ahead, never straight from the hover handler.
    expect(prepare).toContain('onRegistered: (_orderId) => {');
    expect(prepare).toContain('completeSumUpOrder(payment);');
    const select = between('const selectAssistedPayOption = useCallback(', 'The order may be created');
    expect(select).toContain('assistedPayOptionRef.current = option;');
    expect(source).toContain('onPrepare: () => { void prepareCardSetup(); }');
    const invalidate = between('const invalidateAssistedCheckout = useCallback(', 'const [jobDetailPromptCategory');
    expect(invalidate).toContain('cardSetupLookaheadRef.current.reset();');
  });
});
