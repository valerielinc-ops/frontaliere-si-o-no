import type { AssistedApplicationCardSetupResult } from '@/services/assistedApplicationPaymentOptions';

/**
 * The registration form of «Solo a candidatura inviata» is prepared ahead (pointer or focus on the option) and
 * asked again when the option is chosen. A look-ahead only downloads and prepares: what it finds acts on the
 * screen if, and only if, the second option is the chosen one when the answer arrives.
 *
 * - one request per order, however many hovers, focuses and choices ask (the server returns the same open
 *   checkout of the same order: no order is created and the open-orders limit is not touched, because the
 *   server counts an order only once its card is registered);
 * - a registered card (`authorized`) is kept aside and confirms the order once, only after the choice;
 * - a failure before the choice is silent: choosing the option asks again.
 */
export interface CardSetupLookaheadCall {
  orderId: string;
  requestVersion: number;
  /** The form of this order is on screen already. */
  hasForm: boolean;
  create: (orderId: string) => Promise<AssistedApplicationCardSetupResult>;
  isStale: (requestVersion: number) => boolean;
  /** The second option is the chosen one right now. */
  chosen: () => boolean;
  /** `amountCents`: what the card will be charged, when the server says it. */
  onForm: (orderId: string, checkoutId: string, amountCents?: number) => void;
  /** The card of the order is registered: confirm the order (called once per order). */
  onRegistered: (orderId: string, amountCents?: number) => void;
  /** Only when the option was chosen. */
  onFailure: (error: unknown) => void;
  /** The choice starts (or restarts) a preparation: clear an earlier failure. */
  onStart?: () => void;
}

export interface CardSetupLookahead {
  prepare: (call: CardSetupLookaheadCall) => Promise<void>;
  reset: () => void;
}

export function createCardSetupLookahead(): CardSetupLookahead {
  let inFlight: string | null = null;
  let registered: string | null = null;
  let confirmed: string | null = null;
  let registeredAmount: [] | [number] = [];
  const amountArg = (result: AssistedApplicationCardSetupResult): [] | [number] => (
    result.amountCents === undefined ? [] : [result.amountCents]
  );

  const confirm = (call: CardSetupLookaheadCall) => {
    if (confirmed === call.orderId) return;
    confirmed = call.orderId;
    call.onRegistered(call.orderId, ...registeredAmount);
  };

  return {
    async prepare(call) {
      const { orderId } = call;
      if (registered === orderId) {
        if (call.chosen()) confirm(call);
        return;
      }
      if (call.hasForm || inFlight === orderId) return;
      inFlight = orderId;
      if (call.chosen()) call.onStart?.();
      try {
        const result = await call.create(orderId);
        if (call.isStale(call.requestVersion)) return;
        if (result.status === 'authorized') {
          registered = orderId;
          registeredAmount = amountArg(result);
          if (call.chosen()) confirm(call);
          return;
        }
        // Neither a registered card nor a form to show: an error, not a confirmation.
        if (!result.checkoutId) throw new Error('card_setup_no_form');
        call.onForm(orderId, result.checkoutId, ...amountArg(result));
      } catch (error) {
        if (call.isStale(call.requestVersion)) return;
        if (!call.chosen()) return;
        call.onFailure(error);
      } finally {
        if (inFlight === orderId) inFlight = null;
      }
    },
    reset() {
      inFlight = null;
      registered = null;
      confirmed = null;
      registeredAmount = [];
    },
  };
}
