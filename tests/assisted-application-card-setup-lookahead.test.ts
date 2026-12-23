import { describe, expect, it, vi } from 'vitest';
import {
  createCardSetupLookahead,
  type CardSetupLookaheadCall,
} from '@/services/assistedApplicationCardSetupLookahead';
import type { AssistedApplicationCardSetupResult } from '@/services/assistedApplicationPaymentOptions';

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const authorized: AssistedApplicationCardSetupResult = { ok: true, orderId: 'order-1', checkoutId: null, status: 'authorized' } as AssistedApplicationCardSetupResult;
const pending: AssistedApplicationCardSetupResult = { ok: true, orderId: 'order-1', checkoutId: 'setup-1', status: 'pending' } as AssistedApplicationCardSetupResult;

function setup(initiallyChosen = false) {
  // `form` is the page's state: the order whose registration form is on screen (set by `onForm`, as in the page).
  const state = { chosen: initiallyChosen, version: 1, form: null as string | null };
  const lookahead = createCardSetupLookahead();
  const create = vi.fn();
  const onFormSpy = vi.fn();
  const onForm = (...args: [orderId: string, checkoutId: string, amountCents?: number]) => { state.form = args[0]; onFormSpy(...args); };
  const onRegistered = vi.fn();
  const onFailure = vi.fn();
  const onStart = vi.fn();
  const call = (): Promise<void> => lookahead.prepare({
    orderId: 'order-1',
    requestVersion: 1,
    hasForm: state.form === 'order-1',
    create,
    isStale: (version) => state.version !== version,
    chosen: () => state.chosen,
    onForm,
    onRegistered,
    onFailure,
    onStart,
  } satisfies CardSetupLookaheadCall);
  return { state, lookahead, create, onForm: onFormSpy, onRegistered, onFailure, onStart, call };
}

describe('card registration look-ahead', () => {
  it('a registered card found ahead of the choice changes nothing; choosing the option then confirms, once', async () => {
    const t = setup(false);
    t.create.mockResolvedValue(authorized);

    await t.call(); // pointer over the second option
    expect(t.onRegistered).not.toHaveBeenCalled();
    expect(t.onFailure).not.toHaveBeenCalled();
    expect(t.onForm).not.toHaveBeenCalled();

    t.state.chosen = true; // the candidate picks «Solo a candidatura inviata»
    await t.call();
    await t.call(); // the choice and the effect both ask
    expect(t.onRegistered).toHaveBeenCalledTimes(1);
    expect(t.onRegistered).toHaveBeenCalledWith('order-1');
    // The answer was kept aside: no second request.
    expect(t.create).toHaveBeenCalledTimes(1);
  });

  it('hands the amount of the registration to the page, on the form and on a card already registered', async () => {
    const form = setup(true);
    form.create.mockResolvedValue({ ...pending, amountCents: 599 });
    await form.call();
    expect(form.onForm).toHaveBeenCalledWith('order-1', 'setup-1', 599);

    const card = setup(false);
    card.create.mockResolvedValue({ ...authorized, amountCents: 599 });
    await card.call(); // look-ahead
    card.state.chosen = true;
    await card.call();
    expect(card.onRegistered).toHaveBeenCalledWith('order-1', 599);
  });

  it('changing mind while the answer is on its way does nothing', async () => {
    const t = setup(false);
    const answer = deferred<AssistedApplicationCardSetupResult>();
    t.create.mockReturnValue(answer.promise);

    const pendingCall = t.call(); // look-ahead
    t.state.chosen = true; // picks the second option...
    t.state.chosen = false; // ...and goes back to «Subito» before the answer arrives
    answer.resolve(authorized);
    await pendingCall;

    expect(t.onRegistered).not.toHaveBeenCalled();
    expect(t.onFailure).not.toHaveBeenCalled();
  });

  it('choosing while the look-ahead is still waiting acts on its answer, without a second request', async () => {
    const t = setup(false);
    const answer = deferred<AssistedApplicationCardSetupResult>();
    t.create.mockReturnValue(answer.promise);

    const ahead = t.call();
    t.state.chosen = true;
    const chosen = t.call(); // the choice finds the request in flight
    answer.resolve(authorized);
    await Promise.all([ahead, chosen]);

    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.onRegistered).toHaveBeenCalledTimes(1);
  });

  it('pointer and focus together send one request; the form is handed over without any other effect', async () => {
    const t = setup(false);
    const answer = deferred<AssistedApplicationCardSetupResult>();
    t.create.mockReturnValue(answer.promise);

    const hover = t.call();
    const focus = t.call();
    answer.resolve(pending);
    await Promise.all([hover, focus]);
    await t.call(); // the choice afterwards: the form is on screen, nothing is asked again

    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.onForm).toHaveBeenCalledTimes(1);
    expect(t.onForm).toHaveBeenCalledWith('order-1', 'setup-1');
    expect(t.onRegistered).not.toHaveBeenCalled();
  });

  it('when the form is taken down (registration failed or expired), a new choice asks again', async () => {
    const t = setup(false);
    t.create.mockResolvedValue(pending);

    await t.call();
    expect(t.create).toHaveBeenCalledTimes(1);

    t.state.form = null; // the page drops the form
    t.state.chosen = true;
    await t.call();

    expect(t.create).toHaveBeenCalledTimes(2);
    expect(t.onForm).toHaveBeenCalledTimes(2);
  });

  it('a failure ahead of the choice is silent and the choice asks again; a failure after it is reported', async () => {
    const t = setup(false);
    t.create.mockRejectedValueOnce(new Error('card_setup_unavailable'));
    await t.call();
    expect(t.onFailure).not.toHaveBeenCalled();

    t.state.chosen = true;
    t.create.mockRejectedValueOnce(new Error('pay_on_submission_limit'));
    await t.call();
    expect(t.create).toHaveBeenCalledTimes(2);
    expect(t.onStart).toHaveBeenCalledTimes(1);
    expect(t.onFailure).toHaveBeenCalledTimes(1);
  });

  it('ignores an answer that belongs to a closed offer', async () => {
    const t = setup(true);
    const answer = deferred<AssistedApplicationCardSetupResult>();
    t.create.mockReturnValue(answer.promise);

    const call = t.call();
    t.state.version = 2; // the offer was closed or restarted
    answer.resolve(authorized);
    await call;

    expect(t.onRegistered).not.toHaveBeenCalled();
    expect(t.onForm).not.toHaveBeenCalled();
  });

  it('a new offer starts clean after reset', async () => {
    const t = setup(true);
    t.create.mockResolvedValue(authorized);
    await t.call();
    t.lookahead.reset();
    await t.call();

    expect(t.create).toHaveBeenCalledTimes(2);
    expect(t.onRegistered).toHaveBeenCalledTimes(2);
  });

  it('an answer with neither a registered card nor a form is an error: reported once chosen, silent before', async () => {
    const t = setup(false);
    t.create.mockResolvedValue({ ok: true, orderId: 'order-1', checkoutId: null, status: 'pending' } as AssistedApplicationCardSetupResult);

    await t.call();
    expect(t.onRegistered).not.toHaveBeenCalled();
    expect(t.onFailure).not.toHaveBeenCalled();

    t.state.chosen = true;
    await t.call();
    expect(t.onRegistered).not.toHaveBeenCalled();
    expect(t.onForm).not.toHaveBeenCalled();
    expect(t.onFailure).toHaveBeenCalledTimes(1);
  });
});
