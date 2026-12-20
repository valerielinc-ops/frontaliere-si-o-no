/**
 * The optional links of a candidate (lib/candidateLinks.js), server side: the pages they point to, read once
 * for the cover letter, and the copy kept in their profile for the next order.
 *
 * A page is untrusted text. It is read only through a connection pinned to an address already checked as
 * public, never follows more than two redirects, and reaches the prompt as data (documentsUserText).
 * LinkedIn needs a login: its link only goes into the forms, it is never read.
 */
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { FieldValue } from 'firebase-admin/firestore';
import { htmlToText, isFetchablePublicUrl, isPrivateAddress } from './assistedApplicationAiJob.js';
import { APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION } from './applicationIntentPrivacy.js';
import { sanitizeCandidateLinks } from './lib/candidateLinks.js';

export const LINK_PAGE_MAX_REDIRECTS = 2;
export const LINK_PAGE_TIMEOUT_MS = 10_000;
export const LINK_PAGE_MAX_BYTES = 500_000;
export const LINK_PAGE_MAX_CHARS = 4_000;
const READABLE_CONTENT_TYPE = /^(?:text\/html|text\/plain|application\/xhtml\+xml)\b/i;

/** A change of the links (order or profile) is told by this value alone. */
export function candidateLinksHash(links) {
  const list = sanitizeCandidateLinks(links);
  return list.length ? createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 16) : '';
}

const fail = (code, status = 0) => Object.assign(new Error(code), { code, ...(status ? { status } : {}) });

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'it-CH,it;q=0.9,en;q=0.8',
};
const CHALLENGE_MARKER = /\/cdn-cgi\/challenge-platform\/|\b_cf_chl_opt\b|<title>\s*Just a moment\.\.\.\s*<\/title>/i;

function pinnedGet(url, pinned, { requestImpl, signal, maxBytes, browser, inspectChallenge }) {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const req = requestImpl(url, {
      method: 'GET', agent: false, signal, servername: url.hostname,
      // The connection goes to the address just checked: no second DNS lookup an attacker could answer differently.
      lookup: (_host, options, callback) => options?.all
        ? callback(null, [{ address: pinned.address, family: pinned.family }])
        : callback(null, pinned.address, pinned.family),
      headers: {
        'User-Agent': 'FrontaliereTicino-AssistedApplication/1.0', 'Accept-Encoding': 'identity',
        Accept: 'text/html,text/plain;q=0.9',
        ...(browser ? BROWSER_HEADERS : {}),
      },
    }, (response) => {
      const status = response.statusCode;
      const headers = response.headers || {};
      if (status >= 300 && status < 400) {
        response.resume?.();
        accept({ status, headers, body: Buffer.alloc(0) });
        return;
      }
      if ((status !== 200 && !(inspectChallenge && status === 429)) || !READABLE_CONTENT_TYPE.test(String(headers['content-type'] || ''))
        || (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
        || Number(headers['content-length']) > maxBytes) {
        response.destroy?.();
        reject(fail(browser && [403, 429].includes(status) ? 'link_page_blocked' : 'link_page_unreadable', status));
        return;
      }
      const chunks = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) { req.destroy(fail('link_page_too_large')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => accept({ status, headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * One public page as it came, or throws a coded error (`link_page_unreadable` with the HTTP `status` when the
 * server answered one, `link_page_too_large`, `link_page_not_public`, `link_page_redirects`). The one protection
 * against internal addresses of every external page we read for a candidate: every hop is checked again (https, a
 * public name, every address the name resolves to public) and the connection goes to the address checked.
 * @returns {Promise<{html:string, finalUrl:string}>}
 */
export async function readPublicPage(startUrl, {
  resolve = lookup, requestImpl = request, signal = AbortSignal.timeout(LINK_PAGE_TIMEOUT_MS),
  maxRedirects = LINK_PAGE_MAX_REDIRECTS, maxBytes = LINK_PAGE_MAX_BYTES, retryBlocked = false, beforeRequest = null,
} = {}) {
  let current = String(startUrl || '');
  let browser = false;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    signal.throwIfAborted();
    if (!isFetchablePublicUrl(current)) throw fail('link_page_not_public');
    const url = new URL(current);
    if (url.port) throw fail('link_page_not_public');
    if (beforeRequest && !await beforeRequest(url)) throw fail('link_page_not_allowed');
    const addresses = await resolve(url.hostname, { all: true });
    if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) throw fail('link_page_not_public');
    const options = { requestImpl, signal, maxBytes };
    let result;
    try {
      result = await pinnedGet(url, addresses[0], { ...options, browser, inspectChallenge: retryBlocked && !browser });
      if (result.status === 429 && !CHALLENGE_MARKER.test(result.body.toString('utf8'))) {
        throw fail('link_page_unreadable', 429);
      }
    } catch (error) {
      if (!retryBlocked || browser || error?.status !== 403) throw error;
    }
    if (!result || result.status === 429) {
      browser = true;
      result = await pinnedGet(url, addresses[0], { ...options, browser });
    }
    if (result.status >= 300 && result.status < 400) {
      if (!result.headers.location) throw fail('link_page_unreadable', result.status);
      current = new URL(result.headers.location, url).href;
      continue;
    }
    return { html: result.body.toString('utf8'), finalUrl: url.href };
  }
  throw fail('link_page_redirects');
}

/** The text of one public page, or null: nothing read is nothing said. */
export async function readCandidateLinkPage(startUrl, { maxChars = LINK_PAGE_MAX_CHARS, ...options } = {}) {
  try {
    const { html } = await readPublicPage(startUrl, options);
    return htmlToText(html).replace(/\s+/g, ' ').trim().slice(0, maxChars) || null;
  } catch {
    // Nothing read is nothing said: the letter is written without the page.
    return null;
  }
}

/**
 * The pages of the links worth reading, once: a draft that already read these same links keeps what it read.
 * @returns {Promise<{hash:string, pages:Array<{url:string,type:string,text:string}>}>}
 */
export async function readCandidateLinkPages(links, { previous = null, ...options } = {}) {
  const list = sanitizeCandidateLinks(links);
  const hash = candidateLinksHash(list);
  if (!hash) return { hash: '', pages: [] };
  if (previous?.hash === hash && Array.isArray(previous.pages)) return previous;
  const read = await Promise.all(list.filter((link) => link.type !== 'linkedin')
    .map(async (link) => ({ ...link, text: await readCandidateLinkPage(link.url, options) })));
  return { hash, pages: read.filter((page) => page.text) };
}

/** The pages as the fact gate's source: only what they say. */
export const candidateLinkPagesText = (pages) => (Array.isArray(pages) ? pages : [])
  .map((page) => String(page?.text || '')).filter(Boolean).join('\n');

/**
 * Keep the links of this order in the candidate's profile, so the next order starts with them filled in; an
 * order whose candidate took every link away empties them there too. Never over a profile the candidate
 * deleted: that stays empty until they come back.
 */
export async function saveCandidateLinksToProfile({ db, userId, links }) {
  const uid = String(userId || '');
  if (!uid || uid.includes('/')) return { saved: false };
  const list = sanitizeCandidateLinks(links);
  const profileRef = db.collection('user_cv_profiles').doc(uid);
  const deletedRef = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(uid);
  return db.runTransaction(async (tx) => {
    const [profile, deleted] = await Promise.all([tx.get(profileRef), tx.get(deletedRef)]);
    const current = profile.data();
    if (deleted.exists || current?.profileDeletedAt != null || current?.profileDeletionPending === true
      || (current?.userId && current.userId !== uid)) return { saved: false };
    if (!list.length) {
      if (current?.candidateLinks === undefined) return { saved: false };
      tx.update(profileRef, { candidateLinks: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
      return { saved: true };
    }
    tx.set(profileRef, { userId: uid, candidateLinks: list, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { saved: true };
  });
}
