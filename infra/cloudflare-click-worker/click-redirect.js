/**
 * click.frontaliereticino.ch — the link every tracked email carries.
 *
 * The sending provider (Maileroo) rewrites each link to this host, records the
 * click and answers 302. That hop was the slowest part of the arrival on the
 * site. This Worker answers the 302 itself when the destination is a page of
 * ours, and hands the same click to Maileroo in the background, so clicks,
 * statistics and webhooks keep counting. Everything else (opens, external
 * links, unknown paths, other methods) goes to Maileroo untouched.
 *
 * Link shapes, read from a delivered test message on 2027-01-02:
 *   /v3/u<account>/<message ref>/click?sig=<signature>&url=<encoded URL>
 *   /v3/u<account>/<message ref>/open?sig=<signature>     (pixel)
 * and, in messages sent earlier, /v2/redirect/<base64 payload>.
 *
 * NOTHING HERE LOGS. Destinations carry autologin codes and addresses: no
 * console call, and wrangler.toml keeps Workers Logs off.
 */

export const TRACKER_HOST = 'click.frontaliereticino.ch';
/** Maileroo's own name for the same server (the CNAME target of TRACKER_HOST). */
export const MAILEROO_HOST = 'click.maileroo.net';
export const COUNT_TIMEOUT_MS = 10_000;

const V3_CLICK = /^\/v3\/u\d+\/[A-Za-z0-9_-]+\/click$/;
const V2_CLICK = /^\/v2\/redirect\/([A-Za-z0-9+/_-]+)(?:=|%3D){0,2}$/i;

// Our origin followed by nothing or by a path, query or fragment: a port,
// credentials or a longer host cannot match. Printable ASCII only, no backslash.
const SITE_URL = /^https:\/\/frontaliereticino\.ch(?:[/?#][\x21-\x5b\x5d-\x7e]*)?$/;
// A path that a browser or a server could read as another host or a new header:
// `//`, or an encoded slash, backslash or control character.
const UNSAFE_PATH = /\/\/|%(?:[01][0-9a-f]|2f|5c|7f)/i;

/** The value itself when it is a page of our site, byte for byte; otherwise null. */
export function siteDestination(value) {
  if (typeof value !== 'string' || !SITE_URL.test(value)) return null;
  const path = value.slice('https://frontaliereticino.ch'.length).split(/[?#]/, 1)[0];
  return UNSAFE_PATH.test(path) ? null : value;
}

function v3Destination(search) {
  const pairs = search.slice(1).split('&');
  const urls = pairs.filter((pair) => pair.startsWith('url='));
  if (urls.length !== 1 || !pairs.some((pair) => /^sig=./.test(pair))) return null;
  try {
    return decodeURIComponent(urls[0].slice('url='.length).replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

function v2Destination(payload) {
  try {
    const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const text = new TextDecoder('utf-8', { fatal: true })
      .decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    if (!text.startsWith('{')) return text;
    const urls = Object.values(JSON.parse(text)).filter((v) => typeof v === 'string' && /^https?:/i.test(v));
    return urls.length === 1 ? urls[0] : null;
  } catch {
    return null;
  }
}

/** Where a tracked click lands, only when that is certainly a page of ours. */
export function trackedDestination(url) {
  if (V3_CLICK.test(url.pathname)) return siteDestination(v3Destination(url.search));
  const v2 = V2_CLICK.exec(url.pathname);
  return v2 ? siteDestination(v2Destination(v2[1])) : null;
}

/**
 * The same path and query on Maileroo. v3 links answer on Maileroo's own host
 * (verified: same redirect, same recorded click), which is never on our zone.
 * The rest keeps our host, as Maileroo receives it today — including the
 * /.well-known/acme-challenge/ requests that renew its certificate for it. On
 * the route, a fetch to our own host goes to the DNS target, not back here:
 * that is why wrangler.toml must not set `global_fetch_strictly_public`.
 */
export function upstreamUrl(url) {
  const host = url.pathname.startsWith('/v3/') ? MAILEROO_HOST : TRACKER_HOST;
  return `https://${host}${url.pathname}${url.search}`;
}

/**
 * Maileroo records X-Forwarded-For verbatim as the click's address, and our
 * scanner filter (functions/src/lib/syntheticClicks.js) reads that address: it
 * must be the visitor's alone, never a list. Towards our own host Cloudflare
 * adds the header itself, and would append to one already there.
 */
function setVisitorAddress(headers, request, upstream) {
  const ip = request.headers.get('CF-Connecting-IP');
  headers.delete('X-Forwarded-For');
  if (!ip) return;
  headers.set('X-Real-IP', ip);
  if (new URL(upstream).hostname === MAILEROO_HOST) headers.set('X-Forwarded-For', ip);
}

/** Never rejects: a click Maileroo misses must not cost the visitor anything. */
async function countClick(request, url) {
  const upstream = upstreamUrl(url);
  const headers = new Headers();
  for (const name of ['User-Agent', 'Accept-Language']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  setVisitorAddress(headers, request, upstream);
  try {
    const response = await fetch(upstream, {
      headers,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(COUNT_TIMEOUT_MS),
    });
    await response.body?.cancel();
  } catch {
    // Not retried: after a timeout Maileroo may already have counted it.
  }
}

async function passThrough(request, url) {
  const upstream = upstreamUrl(url);
  const headers = new Headers(request.headers);
  setVisitorAddress(headers, request, upstream);
  try {
    return await fetch(new Request(upstream, new Request(request, { headers, redirect: 'manual' })));
  } catch {
    return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function handleRequest(request, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET' || request.method === 'HEAD') {
    const destination = trackedDestination(url);
    if (destination) {
      // Maileroo answers 405 to HEAD and counts nothing: neither do we.
      if (request.method === 'GET') ctx.waitUntil(countClick(request, url));
      return new Response(null, {
        status: 302,
        headers: { Location: destination, 'Cache-Control': 'no-store' },
      });
    }
  }
  return passThrough(request, url);
}

export default {
  fetch(request, _env, ctx) {
    ctx.passThroughOnException();
    return handleRequest(request, ctx);
  },
};
