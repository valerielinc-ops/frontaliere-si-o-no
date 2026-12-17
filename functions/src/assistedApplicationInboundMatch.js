/**
 * Which order of a candidate an employer message belongs to, when the message
 * arrives on the candidate's own address (assistedApplicationAlias.js,
 * `scope: 'candidate'`) and not on an alias of one order. Pure: the caller
 * reads the orders and hands over the facts.
 *
 * Four roads, in this order; each one either decides, narrows the orders still
 * possible, or says nothing (owner decision 2026-12-17):
 *   a. thread: In-Reply-To / References cite a message we sent for that order;
 *   b. operation: a code, a verification or a reset, and the order has that
 *      operation waiting on that portal (sender's or link's host), the latest;
 *   c. domain: the sender's or a link's host is the employer's or portal's of
 *      exactly one order;
 *   d. text: the company name (and the posting title) in the message identify
 *      exactly one order.
 * Two or more orders left = no choice: the message goes to the queue «da
 * abbinare» (assistedApplicationUnmatchedInbox.js) and nothing changes by itself.
 */

import { sameSite } from './assistedApplicationPortalSites.js';

const OUR_DOMAIN = 'candidature.frontaliereticino.ch';
// Hosts that say nothing about which employer wrote: boards, freemail, shorteners.
const NEUTRAL_HOSTS = new Set([
  'job-room.ch', 'jobs.ch', 'jobup.ch', 'jobscout24.ch', 'indeed.com', 'indeed.ch', 'linkedin.com', 'xing.com',
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'yahoo.com',
  'bluewin.ch', 'gmx.ch', 'gmx.net', 'gmx.com', 'proton.me', 'protonmail.com', 'hispeed.ch', 'sunrise.ch',
  'google.com', 'bit.ly', 'goo.gl', 'frontaliereticino.ch', OUR_DOMAIN,
]);

const lower = (value) => String(value || '').trim().toLowerCase();

/** `<id@host>` in a canonical form, '' for anything else. */
export function normalizeMessageId(value) {
  const match = /^<?([^<>@\s]+@[^<>@\s]+)>?$/.exec(String(value || '').trim());
  return match ? `<${match[1].toLowerCase()}>` : '';
}

/** Every Message-ID cited by the In-Reply-To and References headers, once, at most 10. */
export function citedMessageIds({ inReplyTo = '', references = '' } = {}) {
  const found = `${inReplyTo} ${references}`.match(/<[^<>@\s]+@[^<>@\s]+>/g) || [];
  return [...new Set(found.map(normalizeMessageId).filter(Boolean))].slice(0, 10);
}

/** The Message-ID we put on a mail we send for the order (`aa-` application, `fu-` follow-up). */
export function orderOwnsMessageId(orderId, messageId) {
  const token = String(orderId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!token) return false;
  const escaped = token.replace(/[-_]/g, (character) => `\\${character}`);
  return new RegExp(`^<(?:aa|fu)-${escaped}-\\d+(?:-\\d+)?@${OUR_DOMAIN.replace(/\./g, '\\.')}>$`).test(messageId);
}

export function hostOfAddress(address) {
  const match = /^[^@\s]+@([^@\s]+)$/.exec(lower(address).replace(/^.*<([^>]+)>\s*$/, '$1'));
  return match ? match[1] : '';
}

/** Hosts of the https links in a text, once each, at most 30. */
export function linkHostsOf(text) {
  const hosts = new Set();
  for (const url of String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || []) {
    try {
      hosts.add(new URL(url).hostname.toLowerCase());
    } catch { /* not a link */ }
    if (hosts.size >= 30) break;
  }
  return [...hosts];
}

const meaningful = (host) => Boolean(host) && ![...NEUTRAL_HOSTS].some((neutral) => host === neutral || host.endsWith(`.${neutral}`));

const hostsAgree = (left, right) => left === right || sameSite(`https://${left}/`, right);

/** Letters and digits only, accents folded, single spaces: for finding a name in a text. */
export function foldText(value) {
  return ` ${String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

const MIN_NAME_LENGTH = 4;
const mentions = (haystack, name) => {
  const needle = foldText(name).trim();
  return needle.length >= MIN_NAME_LENGTH && haystack.includes(` ${needle} `);
};

/**
 * @param {object} input
 * @param {{from?:string, subject?:string, text?:string, inReplyTo?:string, references?:string, operation?:boolean,
 *   citedOutbound?:Array<{to?:string, subject?:string}>}} input.message
 *   `operation`: the message carries a code, a verification or a reset request.
 *   `citedOutbound`: what the provider's log says about the cited messages (recipient, subject).
 * @param {Array<{id:string, companyName?:string, jobTitle?:string, employerHosts?:string[], outboundIds?:string[],
 *   outbound?:Array<{to?:string, subject?:string}>, waiting?:Array<{host:string, since?:number}>}>} input.orders
 * @returns {{orderId:string|null, via:'sole'|'thread'|'operation'|'domain'|'text'|null, candidates:string[]}}
 */
export function resolveInboundOrder({ message = {}, orders = [] }) {
  let pool = orders.filter((order) => order?.id);
  const decided = (order, via) => ({ orderId: order.id, via, candidates: [order.id] });
  const settle = (found, via) => {
    if (found.length === 1) return decided(found[0], via);
    if (found.length > 1) pool = found;
    return null;
  };
  if (pool.length === 1) return decided(pool[0], 'sole');

  const senderHost = hostOfAddress(message.from);
  const linkHosts = linkHostsOf(message.text);
  const hosts = [...new Set([senderHost, ...linkHosts])].filter(meaningful);

  // a. thread
  const cited = citedMessageIds(message);
  if (cited.length) {
    const outbound = (message.citedOutbound || []).map((item) => ({ to: lower(item.to), subject: foldText(String(item.subject || '').replace(/^\s*(?:re|aw|r|rif|wg|fwd?)\s*:\s*/i, '')) }));
    const found = pool.filter((order) => cited.some((id) => order.outboundIds?.includes(id) || orderOwnsMessageId(order.id, id))
      || outbound.some((item) => item.to && item.subject.trim() && (order.outbound || []).some((sent) => lower(sent.to) === item.to
        && foldText(sent.subject) === item.subject)));
    const done = settle(found, 'thread');
    if (done) return done;
  }

  // b. operation in progress on that portal: the most recent wins
  if (message.operation) {
    const sinceOf = (order) => {
      const hits = (order.waiting || []).filter((entry) => hosts.some((host) => hostsAgree(host, entry.host)));
      return hits.length ? Math.max(...hits.map((entry) => Number(entry.since) || 0)) : null;
    };
    const waiting = pool.map((order) => ({ order, since: sinceOf(order) })).filter((entry) => entry.since !== null);
    if (waiting.length) {
      const latest = Math.max(...waiting.map((entry) => entry.since));
      const done = settle(waiting.filter((entry) => entry.since === latest).map((entry) => entry.order), 'operation');
      if (done) return done;
    }
  }

  // c. domain of the sender or of a link
  if (hosts.length) {
    const found = pool.filter((order) => (order.employerHosts || []).filter(meaningful).some((own) => hosts.some((host) => hostsAgree(host, own))));
    const done = settle(found, 'domain');
    if (done) return done;
  }

  // d. company, then posting title, in the message itself
  const haystack = foldText(`${message.subject || ''} ${message.text || ''}`);
  const byCompany = pool.filter((order) => mentions(haystack, order.companyName));
  if (byCompany.length) {
    const byTitle = byCompany.length > 1 ? byCompany.filter((order) => mentions(haystack, order.jobTitle)) : byCompany;
    const done = settle(byTitle.length ? byTitle : byCompany, 'text');
    if (done) return done;
  }

  return { orderId: null, via: null, candidates: pool.map((order) => order.id) };
}
