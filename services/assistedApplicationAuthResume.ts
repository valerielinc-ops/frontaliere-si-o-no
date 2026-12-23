/**
 * «Accedi e paga»: what carries the chosen paid application across the Google sign-in. The board remounts
 * with the new account (desktop popup) or the page leaves and comes back (mobile redirect), so the choice
 * is kept in sessionStorage, expires, and is used once.
 */

const STORAGE_KEY = 'frontaliere_assisted_checkout_auth_resume';
export const ASSISTED_CHECKOUT_AUTH_RESUME_TTL_MS = 30 * 60 * 1000;

/** Which offer the candidate was on: it is the one reopened after the sign-in. */
export type AssistedCheckoutResumeSource = 'rewarded' | 'offerwall_fallback' | 'experiment' | 'spontaneous';

export interface AssistedCheckoutResumeDetails {
  source?: AssistedCheckoutResumeSource;
  /** Only when the second way to pay was the chosen one. */
  paymentOption?: 'on_submission';
  /** A spontaneous application is not a job of the board: its synthetic job travels with the marker. */
  job?: unknown;
}

export interface AssistedCheckoutResumeMarker extends AssistedCheckoutResumeDetails {
  jobId: string;
  savedAt: number;
}

export function saveAssistedCheckoutAuthResume(jobId: string, details: AssistedCheckoutResumeDetails = {}): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...details, jobId, savedAt: Date.now() }));
  } catch {
    // Auth can still complete when sessionStorage is unavailable.
  }
}

export function clearAssistedCheckoutAuthResume(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: there is no marker to drop.
  }
}

/** The pending marker, left in place; an expired or unreadable one is dropped. */
export function readAssistedCheckoutAuthResume(): AssistedCheckoutResumeMarker | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const marker = JSON.parse(raw) as AssistedCheckoutResumeMarker;
    const age = Date.now() - Number(marker?.savedAt);
    if (typeof marker?.jobId !== 'string' || !(age >= 0 && age <= ASSISTED_CHECKOUT_AUTH_RESUME_TTL_MS)) {
      clearAssistedCheckoutAuthResume();
      return null;
    }
    return marker;
  } catch {
    clearAssistedCheckoutAuthResume();
    return null;
  }
}

/** Use the marker of this job, once. */
export function consumeAssistedCheckoutAuthResume(jobId: string): boolean {
  if (readAssistedCheckoutAuthResume()?.jobId !== jobId) return false;
  clearAssistedCheckoutAuthResume();
  return true;
}

export type GoogleSignIn = (attribution?: null, onError?: () => void) => Promise<unknown>;

/**
 * `failed`: Google could not sign in or refused to, so the caller may offer the email way in.
 * `cancelled`: the candidate closed it and stays where they are.
 * `redirecting`: the page is leaving for Google (mobile) and comes back.
 */
export type GoogleSignInOutcome = 'signed_in' | 'failed' | 'cancelled' | 'redirecting';

/** Calls `signIn` before any await, so a popup still belongs to the candidate's tap. */
export async function signInWithGoogleInPlace(signIn: GoogleSignIn | undefined): Promise<GoogleSignInOutcome> {
  if (!signIn) return 'failed';
  let failed = false;
  try {
    // Left by a redirect that never came back: it would pass for this sign-in leaving the page.
    sessionStorage.removeItem('auth_redirect_provider');
  } catch {
    // Without storage no redirect marker can have been written.
  }
  try {
    if (await signIn(undefined, () => { failed = true; })) return 'signed_in';
  } catch {
    return 'failed';
  }
  if (failed) return 'failed';
  try {
    if (sessionStorage.getItem('auth_redirect_provider') === 'google') return 'redirecting';
  } catch {
    // Without storage no redirect marker can have been written.
  }
  return 'cancelled';
}
