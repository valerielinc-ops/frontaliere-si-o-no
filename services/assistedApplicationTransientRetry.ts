/**
 * Bounded retry for the two calls that open a payment form (the immediate-payment checkout and the 0 € card
 * registration). Both are idempotent on the server — the checkout by its persisted request key, the card
 * registration by the order — so repeating the same call can never create a second order or a second charge.
 *
 * Only a failure that says nothing about the request is repeated: no answer at all (network, timeout) or a
 * 5xx from the function or from SumUp behind it. A 4xx is an answer and is never repeated. The wait grows
 * between attempts so a cold function or a provider hiccup has time to recover instead of being hit again.
 */

/** Waits before the 2nd and the 3rd attempt: at most three attempts, ~2 s of backoff in the worst case. */
export const PAYMENT_RETRY_DELAYS_MS: readonly number[] = [500, 1500];

/** Time a single attempt may take before it counts as «no answer» (a cold start plus SumUp takes ~5 s at most). */
export const PAYMENT_ATTEMPT_TIMEOUT_MS = 20_000;

const TRANSIENT_CODES = new Set(['network_error', 'request_timeout']);
const TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);

export interface TransientRetryOptions {
  /** Waits between attempts; the number of attempts is `delays.length + 1`. */
  delays?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /** Extra codes worth one more attempt only after an earlier attempt failed transiently (e.g. an in-flight conflict). */
  retryAfterTransient?: ReadonlySet<string>;
  onRetry?: (attempt: number, error: unknown) => void;
}

export function isTransientPaymentFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && TRANSIENT_CODES.has(code)) return true;
  const status = Number((error as { status?: unknown } | null)?.status);
  return TRANSIENT_STATUSES.has(status);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Small jitter so a burst of candidates does not retry in lockstep. */
function withJitter(ms: number): number {
  return ms + Math.round(Math.random() * Math.min(250, ms / 2));
}

export async function retryTransientPaymentCall<T>(
  run: (attempt: number) => Promise<T>,
  options: TransientRetryOptions = {},
): Promise<T> {
  const delays = options.delays ?? PAYMENT_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  let transientSeen = false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run(attempt);
    } catch (error) {
      const transient = isTransientPaymentFailure(error);
      const code = (error as { code?: unknown } | null)?.code;
      const afterTransient = transientSeen && typeof code === 'string' && Boolean(options.retryAfterTransient?.has(code));
      if (attempt >= delays.length || (!transient && !afterTransient)) throw error;
      if (transient) transientSeen = true;
      options.onRetry?.(attempt + 1, error);
      await sleep(withJitter(delays[attempt]));
    }
  }
}

/** `fetch` that gives up after `timeoutMs` with a `request_timeout` error code instead of waiting forever. */
export async function fetchWithAttemptTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = PAYMENT_ATTEMPT_TIMEOUT_MS,
  fetchImpl: typeof fetch = (input, requestInit) => fetch(input, requestInit),
): Promise<Response> {
  if (!(timeoutMs > 0) || typeof AbortController === 'undefined') return fetchImpl(url, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeout = new Error('request_timeout') as Error & { code: string };
      timeout.code = 'request_timeout';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
