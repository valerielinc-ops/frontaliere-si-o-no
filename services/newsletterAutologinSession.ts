/**
 * What to do with an email link credential when this browser already holds a
 * session. Only job pages and listings are affected: preferences, followed
 * companies, orders, concierge and `?action=` links exchange as before.
 */
import { isJobBoardSectionPathname } from '../scripts/lib/jobBoardSections.mjs';

export interface AutologinSessionUser {
  isAnonymous?: boolean;
  emailVerified?: boolean;
  email?: string | null;
  providerData?: Array<{ email?: string | null }> | null;
}

export type AutologinSessionDecision = 'exchange' | 'kept_session' | 'already_signed_in';

export function decideAutologinSession({ pathname, currentUser, linkEmail, code }: {
  pathname: string;
  currentUser: AutologinSessionUser | null;
  /** Normalized recipient address carried by the link. */
  linkEmail: string;
  code: string | null;
}): AutologinSessionDecision {
  if (!isJobBoardSectionPathname(pathname) || !currentUser || currentUser.isAnonymous) return 'exchange';
  const current = currentUser.email || currentUser.providerData?.find((provider) => provider.email)?.email || '';
  // Someone else's session (a forwarded email): the link must not replace it.
  if (current.trim().toLowerCase() !== linkEmail) return 'kept_session';
  // Same person: only a dated (`a1.`) code can still verify the address.
  return currentUser.emailVerified || !code?.startsWith('a1.') ? 'already_signed_in' : 'exchange';
}
