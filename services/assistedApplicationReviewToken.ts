// ar1 = review of the application, af1 = a follow-up to approve.
const TOKEN_RE = /^a[rf]1\.[A-Za-z0-9_-]{6,128}\.\d{1,2}\.[0-9a-z]{1,12}\.[0-9a-f]{32}$/;

/** The review token from the current URL, or null. Kept apart from the review service: that one carries pdf-lib. */
export function readReviewToken(search: string = typeof window === 'undefined' ? '' : window.location.search): string | null {
  const value = new URLSearchParams(search).get('assisted_application_review');
  return value && TOKEN_RE.test(value) ? value : null;
}
