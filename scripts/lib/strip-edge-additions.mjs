// What the public zone adds to our pages while it serves them: the Worker's head
// tags, and Cloudflare's own scripts. A publisher that starts from the served
// page must take them off before it writes the page back.
import { decodeCfEmailText } from "./email-finder.mjs";

const CLOUDFLARE_JS_DETECTION_RX =
  /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?__CF\$cv\$params(?:(?!<\/script>)[\s\S])*?<\/script>/g;

/**
 * Remove the JS-detection snippet Cloudflare injects into every HTML response.
 *
 * A page fetched through the public zone carries that snippet, and writing it
 * back turned one response-time injection into stored page content. Each refresh
 * added a copy with a new ray id: `/articoli-frontaliere/` reached 327 KB with
 * 293 copies, 304 KB of its inline script (GEO audit 2026-10-31), and each copy
 * runs a challenge of its own in the browser. Cloudflare adds its own when it
 * serves the page, so removing all of them also heals the pages already affected.
 */
export function stripCloudflareJsDetection(html) {
  return String(html ?? "").replace(CLOUDFLARE_JS_DETECTION_RX, "");
}

// Cloudflare email obfuscation, in the exact shapes it writes on the served page.
const CF_EMAIL_HEX = "((?:[0-9a-f]{2}){2,})";
const CF_EMAIL_PLACEHOLDER = "\\[email&#160;protected\\]";
const CF_EMAIL_TEXT = new RegExp(
  `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${CF_EMAIL_HEX}">${CF_EMAIL_PLACEHOLDER}</a>`,
  "gu",
);
// The text of a mailto link gets a span, because an anchor cannot nest.
const CF_EMAIL_SPAN = new RegExp(
  `<span class="__cf_email__" data-cfemail="${CF_EMAIL_HEX}">${CF_EMAIL_PLACEHOLDER}</span>`,
  "gu",
);
const CF_EMAIL_HREF = new RegExp(`(<a\\s(?:[^<>]*\\s)?)href="/cdn-cgi/l/email-protection#${CF_EMAIL_HEX}"`, "gu");
const CF_EMAIL_DECODER_SCRIPT = /<script data-cfasync="false" src="\/cdn-cgi\/scripts\/[0-9a-f]+\/cloudflare-static\/email-decode\.min\.js"><\/script>/gu;
const DECODED_EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;
const DECODED_MAILTO = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\?[^\s"'<>]*)?$/u;

/** Puts the address back where Cloudflare hid it; anything unexpected stays, and fails parity. */
export function restoreCloudflareEmails(html) {
  const text = (form, hex) => {
    const email = decodeCfEmailText(hex);
    return DECODED_EMAIL.test(email) ? email : form;
  };
  return html
    .replace(CF_EMAIL_TEXT, text)
    .replace(CF_EMAIL_SPAN, text)
    .replace(CF_EMAIL_HREF, (form, open, hex) => {
      const target = decodeCfEmailText(hex);
      return DECODED_MAILTO.test(target) ? `${open}href="mailto:${target.replaceAll("&", "&amp;")}"` : form;
    })
    .replace(CF_EMAIL_DECODER_SCRIPT, "");
}

// Written by infra/cloudflare-worker/locale-router.js. Matched by shape, not by
// the text it writes today: on 2026-12-26 the article hubs still held 16 copies
// that point at the previous corpus host.
const ARTICLES_API_BASE_SCRIPT = /<script>window\.__ARTICLES_API_BASE__=window\.__ARTICLES_API_BASE__\|\|"[^"<]*"<\/script>/gu;
const AGENT_SEARCH_TAGS = /<meta name="agent:[a-z]+" content="[^"]*">|<link rel="search" type="application\/opensearchdescription\+xml"[^>]*>/gu;

/**
 * The page as we published it: every copy of every edge addition removed.
 *
 * The edge puts its own copy back on the next response, so a page that already
 * stored some is clean again after one publish.
 */
export function stripEdgeAdditions(html) {
  return restoreCloudflareEmails(stripCloudflareJsDetection(html))
    .replace(ARTICLES_API_BASE_SCRIPT, "")
    .replace(AGENT_SEARCH_TAGS, "");
}
