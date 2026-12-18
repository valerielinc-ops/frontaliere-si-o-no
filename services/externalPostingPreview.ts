import { PREVIEW_EXTERNAL_POSTING_URL } from './functionsBase';

/** Why the server did not accept a pasted link; the page says each one in its own words. */
export const EXTERNAL_POSTING_REJECTION_REASONS = [
  'invalid_link', 'not_https', 'not_public', 'too_long', 'login_required', 'unreadable', 'blocked', 'closed',
  'list_page', 'not_a_posting', 'not_switzerland', 'country_unknown', 'already_applied',
] as const;
export type ExternalPostingRejectionReason = (typeof EXTERNAL_POSTING_REJECTION_REASONS)[number];

export interface ExternalPostingPreview {
  /** `catalog`: the posting is already in our catalogue and keeps its id; `external`: read from the pasted address. */
  source: 'catalog' | 'external';
  jobId: string;
  jobUrl: string;
  title: string;
  company: string;
  location: string;
  /** `open`: the page shows it open; `not_closed`: nothing says it is closed. */
  state: 'open' | 'not_closed';
  host?: string;
}

export type ExternalPostingPreviewResult =
  | { status: 'accepted'; posting: ExternalPostingPreview }
  | { status: 'rejected'; reason: ExternalPostingRejectionReason }
  /** The call itself failed: not signed in, too many tries, product closed, network. */
  | { status: 'error'; code: 'sign_in_required' | 'too_many_requests' | 'unavailable' | 'network_error' };

const isReason = (value: unknown): value is ExternalPostingRejectionReason =>
  (EXTERNAL_POSTING_REJECTION_REASONS as readonly string[]).includes(String(value));

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Ask the server what the page behind a pasted link says. Never throws. */
export async function previewExternalPosting(
  url: string,
  user: { getIdToken: () => Promise<string> },
): Promise<ExternalPostingPreviewResult> {
  let token = '';
  try { token = await user.getIdToken(); } catch { token = ''; }
  if (!token) return { status: 'error', code: 'sign_in_required' };
  let response: Response;
  try {
    response = await fetch(PREVIEW_EXTERNAL_POSTING_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url }),
    });
  } catch {
    return { status: 'error', code: 'network_error' };
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 || data?.error === 'sign_in_required') return { status: 'error', code: 'sign_in_required' };
  if (response.status === 429) return { status: 'error', code: 'too_many_requests' };
  if (!response.ok || !data?.ok) return { status: 'error', code: 'unavailable' };
  if (data.status === 'rejected') {
    return isReason(data.reason) ? { status: 'rejected', reason: data.reason } : { status: 'rejected', reason: 'unreadable' };
  }
  const posting = data.posting;
  const jobId = text(posting?.jobId, 200);
  const title = text(posting?.title, 300);
  const company = text(posting?.company, 200);
  const jobUrl = text(posting?.jobUrl, 500);
  if (data.status !== 'accepted' || !jobId || !title || !company || !jobUrl) return { status: 'error', code: 'unavailable' };
  return {
    status: 'accepted',
    posting: {
      source: posting.source === 'catalog' ? 'catalog' : 'external',
      jobId, jobUrl, title, company,
      location: text(posting.location, 200),
      state: posting.state === 'open' ? 'open' : 'not_closed',
      ...(text(posting.host, 100) ? { host: text(posting.host, 100) } : {}),
    },
  };
}
