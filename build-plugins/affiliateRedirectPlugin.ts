/**
 * Affiliate Redirect Plugin — /go/{partner} static redirect pages.
 *
 * Generates a lightweight redirect page for each affiliate partner.
 * Users land on /go/wise, /go/fineco, etc. and get redirected to the
 * partner URL with UTM tracking. The static page also contains a visible
 * fallback link, so the redirect works even with JS disabled.
 *
 * Pages are noindex (no SEO value, just a tracking intermediary).
 */
import path from 'node:path';
import type { Plugin } from 'vite';
import {
 PARTNERS,
 PUBREF_HASH_LEN,
 PUBREF_HASH_MULTIPLIER,
 PUBREF_HASH_SEED,
 PUBREF_ALLOWED_RE,
 PUBREF_INVALID_RE,
 PUBREF_MAX_LEN,
 buildAffiliateUrl,
 isPartnerizeUrl,
 partnerRelAttr,
} from '../services/affiliateService';
import {
 ADSENSE_SNIPPET,
 BASE_URL,
 CF_BEACON_SNIPPET,
 GA4_MEASUREMENT_ID,
 ANALYTICS_EMISSION_ID_FACTORY_JS,
 GA4_BOT_GATE_FN,
 GTAG_LOADER_SNIPPET,
 META_PIXEL_BASE_CODE,
 TELEMETRY_SANITIZER_JS,
 THIRD_PARTY_DOCUMENT_GUARD_SNIPPET,
 POSTHOG_SNIPPET,
 SEO_STATIC_CSS_LINK,
} from './constants';
import { PLACEMENT_PARAM } from '../functions/src/lib/newsletterPlacements.js';
import { WriteCollector } from './batchWrite';

/**
 * How long the redirect waits for the GA4 pageview beacon before firing
 * anyway. The shared `ANALYTICS_SNIPPET`/`GTAG_SNIPPET` load gtag.js `async`
 * and their config bootstrap `defer` (build-plugins/constants.ts), so a plain
 * `location.replace()` right after used to navigate away before either
 * script got a chance to run — the pageview never queued, let alone sent.
 * This bootstraps gtag inline and synchronously (queueing works regardless
 * of load order) and gates the redirect on the pageview's `event_callback`,
 * with this timeout as the ceiling so a blocked/slow/absent gtag.js never
 * delays a real user.
 *
 * This page deliberately uses `GTAG_LOADER_SNIPPET` (library only) instead of
 * the shared `GTAG_SNIPPET`/`ANALYTICS_SNIPPET`, which also queue a SECOND,
 * deferred `gtag('config', ...)` call (`gtag-init.js`) — a second config call
 * for the same measurement ID fires its own automatic page_view (config's
 * `send_page_view:false` isn't sticky across calls), which would double-count
 * every redirect on top of the explicit page_view below.
 */
const REDIRECT_TRACKING_TIMEOUT_MS = 400;
const REDIRECT_LINK_PATCH_MAX_ATTEMPTS = 3;

/**
 * Query parameter every surface may append to `/go/{partner}/` to declare WHICH
 * slot the click came from (`/go/wise/?pos=nl-partner-2-wise`). The redirect
 * turns it into the Partnerize `pubref`, which is the per-position signal the
 * dashboard reports on. Without it the page falls back to the referrer, so
 * surfaces that don't (yet) pass it still land in a distinguishable bucket
 * instead of collapsing into one undifferentiated count.
 *
 * That fallback is deliberately COARSE: the first path segment of a same-origin
 * referrer (`ref-lavoro`, `ref-home`), and a single `ref-ext` for everything
 * off-site. The full pathname would mint one bucket per slug and one more per
 * external SERP/social URL — unbounded cardinality on the very dimension that
 * exists to compare slots, plus silent collisions once `PUBREF_MAX_LEN` cuts
 * two long paths to the same 48 characters.
 *
 * The name is NOT declared here: it comes from the same module the email
 * surfaces build their placements with (#7695). Two literals would let the
 * emitter and this consumer drift apart without anything failing — the reader
 * would just miss the param and quietly fall back, i.e. affiliate revenue with
 * no slot attached.
 */

export function buildRedirectPage(partner: typeof PARTNERS[number]): string {
 const targetUrl = buildAffiliateUrl(partner, 'go-redirect');
 // Same normalisation as `sanitizePubref`, inlined because this snippet runs in
 // the browser with no bundler — the character class and the cap come from the
 // single definition in services/affiliateService.ts.
 const canRewritePartnerizePubref = (() => {
 if (!isPartnerizeUrl(partner.url)) return false;
 try {
 return !new URL(partner.url).search;
 } catch {
 return false;
 }
 })();
 const pubrefRewriteJs = canRewritePartnerizePubref
 ? `try{
var q=new URLSearchParams(location.search);
var raw=q.get(${JSON.stringify(PLACEMENT_PARAM)})||q.get('utm_content')||q.get('utm_campaign')||'';
if(!raw&&document.referrer){try{var r=new URL(document.referrer);raw=r.origin===location.origin?'ref-'+(r.pathname.split('/')[1]||'home'):'ref-ext';}catch(e){}}
var ref=String(raw).toLowerCase().replace(new RegExp(${JSON.stringify(PUBREF_INVALID_RE.source)},'g'),'-').replace(/^-+|-+$/g,'');
if(ref.length>${PUBREF_MAX_LEN}){var h=${PUBREF_HASH_SEED};for(var i=0;i<ref.length;i+=1)h=Math.imul(h^ref.charCodeAt(i),${PUBREF_HASH_MULTIPLIER});var s='-'+(h>>>0).toString(36).padStart(${PUBREF_HASH_LEN},'0');ref=ref.slice(0,${PUBREF_MAX_LEN}-s.length).replace(/-+$/,'')+s;}
if(ref&&!new RegExp(${JSON.stringify(PUBREF_ALLOWED_RE.source)}).test(ref))ref='';
if(ref){var t=new URL(u);t.searchParams.set('pubref',ref);u=t.toString();
var patchAttempts=0;var patch=function(){patchAttempts+=1;var a=document.getElementById('go-link');if(!a){if(patchAttempts<${REDIRECT_LINK_PATCH_MAX_ATTEMPTS})setTimeout(patch,0);return false;}a.setAttribute('href',u);return true;};
if(document.readyState!=='loading')patch();else document.addEventListener('DOMContentLoaded',patch);}
}catch(e){}
`
 : '';
 const esc = (s: string) =>
 s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

 return `<!DOCTYPE html>
<html lang="it">
 <head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${esc(partner.name)} | Frontaliere Ticino</title>
 <meta name="robots" content="noindex,nofollow">
 <link rel="canonical" href="${BASE_URL}/go/${partner.id}/">
 ${SEO_STATIC_CSS_LINK}
 ${META_PIXEL_BASE_CODE}
 ${GTAG_LOADER_SNIPPET}
 ${CF_BEACON_SNIPPET}
 ${POSTHOG_SNIPPET}
 ${ADSENSE_SNIPPET}
 ${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}
 <script>(function(){
var u=${JSON.stringify(targetUrl)};
${pubrefRewriteJs}var redirected=false;
function go(){if(redirected)return;redirected=true;window.location.replace(u);}
if((${GA4_BOT_GATE_FN})()){go();return;}
window.dataLayer=window.dataLayer||[];
function gtag(){dataLayer.push(arguments)}
gtag('js',new Date());
gtag('config',${JSON.stringify(GA4_MEASUREMENT_ID)},Object.assign({transport_type:'beacon',send_page_view:false},(${TELEMETRY_SANITIZER_JS})({page_location:location.href,page_referrer:document.referrer})));
var emissionId=(${ANALYTICS_EMISSION_ID_FACTORY_JS})();
gtag('event','page_view',{emission_id:emissionId,event_callback:go,event_timeout:${REDIRECT_TRACKING_TIMEOUT_MS}});
setTimeout(go,${REDIRECT_TRACKING_TIMEOUT_MS});
})();</script>
 </head>
 <body>
 <main class="s-9MsAg7">
 <p class="s-16ZGVZ">${partner.emoji}</p>
 <h1 class="s-0Ns7AE">Stai per visitare ${esc(partner.name)}</h1>
 <p class="s-a4vtCV">Verrai reindirizzato automaticamente. Se non succede, clicca il link qui sotto.</p>
 <p><a id="go-link" class="s-uJ0x5V" href="${esc(targetUrl)}" rel="${partnerRelAttr(partner)}">Vai a ${esc(partner.name)} &rarr;</a></p>
 </main>
 </body>
</html>`;
}

export function affiliateRedirectPlugin(rootDir: string): Plugin {
 return {
 name: 'affiliate-redirect-pages',
 apply: 'build',
 async closeBundle() {
 const distDir = path.resolve(rootDir, 'dist');
 const writer = new WriteCollector({ distDir, pluginName: 'affiliateRedirectPlugin' });

 // Disabled partners are dormant config (no surface links them) → no
 // redirect page. Flipping `enabled` re-emits /go/{id}/ on the next
 // build, before any surface can link it.
 for (const partner of PARTNERS.filter((p) => p.enabled)) {
 const html = buildRedirectPage(partner);
 const filePath = path.join(distDir, 'go', partner.id, 'index.html');
 writer.add(filePath, html);
 }

 const written = await writer.flush();
 console.log(` [affiliate-redirects] ${written} /go/{partner} redirect pages`);
 },
 };
}
