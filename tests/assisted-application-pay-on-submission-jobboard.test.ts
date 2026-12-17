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
  it('offers the second way only with the unified SumUp checkout, the public switch on, and no "unavailable" answer', () => {
    expect(source).toContain('const payOnSubmissionFlag = useAssistedApplicationPayOnSubmission(unifiedAssistedCheckout);');
    expect(source).toContain(
      "const payOnSubmissionOffered = unifiedAssistedCheckout && payOnSubmissionFlag.enabled && payLaterBlock !== 'unavailable';",
    );
    // Without it the offer keeps today's single widget.
    expect(source).toMatch(/paymentOptions=\{payOnSubmissionOffered \? \{/);
    expect(source).toMatch(/\) : unifiedAssistedCheckout && activeSumUpPayment \? \(\s*<Suspense[^]*?<SumUpPaymentWidget/);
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
    expect(prepare).toContain('create: (orderId) => createAssistedApplicationCardSetup({ orderId, locale }, authUser),');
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

  it('sends the candidate to the order page after either payment, naming the option in the analytics', () => {
    const complete = between('const completeSumUpOrder = useCallback(', 'const handleSumUpResponse = useCallback(');
    expect(complete).toContain("trackAssistedApplicationEvent('assisted_application_order_confirmed'");
    expect(complete).toContain('payment_option: option');
    expect(complete).toContain("returnUrl.searchParams.set('assisted_application_order_id', payment.orderId);");
    const response = between('const handleSumUpResponse = useCallback(', 'const handleSumUpReady = useCallback(');
    expect(response).toContain('completeSumUpOrder(activeSumUpPayment, assistedPayOption);');
  });

  it('opens the order as the 2.99 € one and says so in the checkout events', () => {
    expect(source).toContain("payment_option: 'now' as const,");
  });

  it('shows one card form at a time: the chosen option\'s checkout, or a skeleton while the registration is prepared', () => {
    const panel = between('<AssistedApplicationCardPanel', '</Suspense>');
    expect(panel).toMatch(/assistedPayOption === 'on_submission'\s*\?\s*\(cardSetup\?\.orderId === activeSumUpPayment\.orderId \? cardSetup\.checkoutId : null\)\s*:\s*activeSumUpPayment\.checkoutId/);
  });

  it('resets the choice with the rest of the checkout when the offer closes', () => {
    const invalidate = between('const invalidateAssistedCheckout = useCallback(', 'const [jobDetailPromptCategory');
    expect(invalidate).toContain("setAssistedPayOption('now');");
    expect(invalidate).toContain('setCardSetup(null);');
    expect(invalidate).toContain('setPayLaterBlock(null);');
  });

  it('prepares the registration ahead without acting on the screen: the look-ahead keeps its answer aside until the option is chosen', () => {
    const prepare = between('const prepareCardSetup = useCallback(', 'const selectAssistedPayOption');
    expect(prepare).toContain('cardSetupLookaheadRef.current.prepare({');
    expect(prepare).toContain("chosen: () => assistedPayOptionRef.current === 'on_submission'");
    // The confirmation goes through the look-ahead, never straight from the hover handler.
    expect(prepare).toContain("onRegistered: () => completeSumUpOrder(payment, 'on_submission')");
    const select = between('const selectAssistedPayOption = useCallback(', 'The order may be created');
    expect(select).toContain('assistedPayOptionRef.current = option;');
    expect(source).toContain('onPrepare: () => { void prepareCardSetup(); }');
    const invalidate = between('const invalidateAssistedCheckout = useCallback(', 'const [jobDetailPromptCategory');
    expect(invalidate).toContain('cardSetupLookaheadRef.current.reset();');
  });
});
