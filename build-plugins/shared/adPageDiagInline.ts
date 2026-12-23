/**
 * ES5 twin of services/adPageDiag.ts `startAdPageDiag()` for the static
 * AdSense loader (ADSENSE_LOADER_CONTENT in build-plugins/constants.ts).
 *
 * `AD_PAGE_DIAG_FN` is a function-expression string `function(isBot)`, like
 * BOT_GATE_FN: the loader calls it once, before its no-ads and bot-gate early
 * returns, so those page views are reported too (`ad_path`). Every literal it
 * shares with the SPA is interpolated from the TS source — the page-template
 * rules, storage keys, consent values, consent and CMP events, the delay and
 * the event name — so only the control flow is re-expressed here.
 * tests/ad-page-diag-parity.test.ts runs this collector and the TS one on the
 * same DOM and requires identical parameters, and pins the once-per-page-view
 * behaviour of both.
 *
 * `window.__ftAdDiag` is the shared hand-off: the static page's first page view
 * is started here; when the SPA hydrates it finds the same path already taken
 * and steps aside, and on its first route change it calls this handle's
 * `flush(1)` before starting its own.
 */
import {
  ADS_CMP_SHOWN_EVENT,
  ADS_CONSENT_CHANGE_EVENT,
  ADS_CONSENT_DENIED,
  ADS_CONSENT_GRANTED,
  ADS_CONSENT_STORAGE_KEY,
} from '../../services/adsConsent';
import {
  AD_PAGE_DIAG_DELAY_MS,
  AD_PAGE_DIAG_EVENT,
  AUTO_REWARDED_REACTIVE_TYPE,
  FC_CONSENT_ROOT_SELECTOR,
  FC_OFFERWALL_DIALOG_SELECTOR,
  UNRELEASED_WALL_EVENT,
  UNRELEASED_WALL_POLL_MS,
  UNRELEASED_WALL_WATCH_MS,
} from '../../services/adPageDiag';
import { AD_BANNER_STATE_ATTR } from '../../services/adsenseSlots';
import { AD_PAGE_TEMPLATE_INLINE_FN } from '../../services/adPageTemplate';
import { READER_NOADS_ACTIVE_KEY } from '../../services/readerEntitlementKey';
import { ARTICLE_DETAIL_ATF_EXPERIMENT_ID } from '../../packages/articles/engine/shared/articleAtfAdExperiment';

const COLLECT_JS =
  `function collect(hidden){var ls=function(k){try{return w.localStorage.getItem(k);}catch(e){return null;}};` +
  `var c=w.__ftAdsConsentDecision||ls('${ADS_CONSENT_STORAGE_KEY}'),consent=c==='${ADS_CONSENT_GRANTED}'?'granted':c==='${ADS_CONSENT_DENIED}'?'denied':'none';` +
  `var path=ls('${READER_NOADS_ACTIVE_KEY}')==='true'?'noads_entitlement':isBot()?'bot_gated':consent==='none'?'waiting_consent':'loaded';` +
  `var a=w.adsbygoogle,g=w.googlefc,o=w.__ftOfferwallGate,s=o?o.state:undefined;` +
  `var gate=(s==='held'&&typeof o.release==='function')||s==='released'||s==='suppressed'||s==='off_board'?s:s==='idle'?'off_board':'absent';` +
  `var ins=d.querySelectorAll('ins[data-ad-slot]'),tot=0,fil=0,unf=0,col=0;` +
  `for(var i=0;i<ins.length;i++){var el=ins[i];if(!man(el))continue;tot++;var st=el.getAttribute('data-ad-status');if(st==='filled')fil++;else if(st==='unfilled')unf++;if(el.hasAttribute('data-ft-static-ad-collapsed')||el.closest('[${AD_BANNER_STATE_ATTR}="collapsed"]'))col++;}` +
  `var an=d.querySelector('ins[data-anchor-status]');` +
  `var pt=(${AD_PAGE_TEMPLATE_INLINE_FN})(h.path,d),av='none',am=d.querySelector('[data-ad-experiment="${ARTICLE_DETAIL_ATF_EXPERIMENT_ID}"][data-ad-variant]');if(am){var ax=am.getAttribute('data-ad-variant');if(ax==='control'||ax==='atf')av=ax;}else if(pt==='article_detail')av='control';if(pt==='article_detail')pt=pt+'_'+av;` +
  `var rs=w.google_reactive_ads_global_state;` +
  `return{page_template:pt,consent_state:consent,ad_path:path,` +
  `adsbygoogle_loaded:a&&(a.loaded===true||(typeof a.push==='function'&&a.push!==Array.prototype.push))?1:0,` +
  `fc_loaded:g&&(typeof g.getAdBlockerStatus==='function'||typeof g.showRevocationMessage==='function'||g.MessageTypeEnum!=null)?1:0,` +
  `gate_status:gate,slots_total:tot,slots_filled:fil,slots_unfilled:unf,slots_collapsed:col,` +
  `anchor_status:an?(String(an.getAttribute('data-anchor-status')||'').toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,40)||'none'):'none',` +
  `vignette_ready:d.querySelector('ins[data-vignette-loaded="true"]')?1:0,` +
  `auto_placed:d.querySelectorAll('.google-auto-placed').length,first_fill_ms:h.ff,` +
  `cmp_shown:h.cmp||d.querySelector('${FC_CONSENT_ROOT_SELECTOR}')?1:0,` +
  `ad_blocked:w.__ftAdBlock&&w.__ftAdBlock.blocked===true?1:0,diag_hidden:hidden,` +
  `auto_rewarded_config:rs&&rs.wasReactiveAdConfigReceived&&rs.wasReactiveAdConfigReceived[${AUTO_REWARDED_REACTIVE_TYPE}]?1:0,` +
  `auto_rewarded_shown:rs&&rs.wasAutoRewardedContentGateShown===true?1:0};}`;

/** Manual-slot predicate, shared by collect() and the start-time first-fill check. */
const MANUAL_SLOT_JS =
  `function man(el){return el.hasAttribute('data-ad-slot')&&!el.hasAttribute('data-anchor-status')&&!el.hasAttribute('data-vignette-loaded')&&!el.closest('.google-auto-placed');}`;

const SEND_JS =
  `function send(p){p.page_location=w.location.origin+h.path;p.transport_type='beacon';if(typeof w.gtag==='function'){w.gtag('event','${AD_PAGE_DIAG_EVENT}',p);return;}` +
  `var q=w.dataLayer=w.dataLayer||[];(function(){q.push(arguments);})('event','${AD_PAGE_DIAG_EVENT}',p);}`;

/** Twin of watchUnreleasedRewardedWall (services/adPageDiag.ts). */
const WALL_WATCH_JS =
  `var na=null;try{na=w.localStorage.getItem('${READER_NOADS_ACTIVE_KEY}');}catch(e){}` +
  `try{if(!w.__ftRewardedWallWatch&&na!=='true'&&!isBot()){w.__ftRewardedWallWatch=true;var n=${UNRELEASED_WALL_WATCH_MS / UNRELEASED_WALL_POLL_MS};` +
  `var iv=setInterval(function(){try{var g=w.google_reactive_ads_global_state;` +
  `var pv=d.visibilityState==='hidden'?null:g&&g.wasAutoRewardedContentGateShown===true?'adsense_auto_rewarded':!w.__ftOfferwallReleased&&d.querySelector('${FC_OFFERWALL_DIALOG_SELECTOR}')?'adsense_offerwall':null;` +
  `n--;if(pv===null&&n>0)return;clearInterval(iv);if(pv===null)return;` +
  `var x={reason:'unreleased',provider:pv,page_location:w.location.origin+String(w.location.pathname),transport_type:'beacon'};` +
  `if(typeof w.gtag==='function'){w.gtag('event','${UNRELEASED_WALL_EVENT}',x);return;}` +
  `var q=w.dataLayer=w.dataLayer||[];(function(){q.push(arguments);})('event','${UNRELEASED_WALL_EVENT}',x);` +
  `}catch(e){clearInterval(iv);}},${UNRELEASED_WALL_POLL_MS});}}catch(e){}`;

export const AD_PAGE_DIAG_FN =
  `function(isBot){try{var w=window,d=document,cur=w.__ftAdDiag,p=String(w.location.pathname);` +
  `${WALL_WATCH_JS}if(cur&&cur.path===p)return;` +
  `if(cur&&!cur.done){try{cur.flush(1);}catch(e){}}` +
  `var now=function(){try{return w.performance.now();}catch(e){return 0;}},t0=cur?now():0,offs=[];` +
  `var h={path:p,done:false,ff:-1,cmp:0};` +
  `var noteCmp=function(){if(d.querySelector('${FC_CONSENT_ROOT_SELECTOR}'))h.cmp=1;};noteCmp();${MANUAL_SLOT_JS}` +
  `var pre=d.querySelectorAll('ins.adsbygoogle[data-ad-status="filled"]');for(var q=0;q<pre.length;q++)if(man(pre[q])){h.ff=Math.max(0,Math.round(now()-t0));break;}` +
  `if(typeof MutationObserver!=='undefined'){` +
  `if(h.ff<0){var fo=new MutationObserver(function(rs){for(var i=0;i<rs.length;i++){var t=rs[i].target;if(t.tagName==='INS'&&t.getAttribute('data-ad-status')==='filled'&&man(t)){h.ff=Math.max(0,Math.round(now()-t0));fo.disconnect();return;}}});` +
  `fo.observe(d.documentElement,{subtree:true,attributes:true,attributeFilter:['data-ad-status']});offs.push(function(){fo.disconnect();});}` +
  `if(d.body){var co=new MutationObserver(function(){noteCmp();if(h.cmp)co.disconnect();});co.observe(d.body,{childList:true});offs.push(function(){co.disconnect();});}}` +
  `var onC=function(){h.cmp=1;},onM=function(){h.cmp=1;},onS=function(e){if(e.key===null||e.key==='${ADS_CONSENT_STORAGE_KEY}')h.cmp=1;};` +
  `w.addEventListener('${ADS_CONSENT_CHANGE_EVENT}',onC);w.addEventListener('${ADS_CMP_SHOWN_EVENT}',onM);w.addEventListener('storage',onS);` +
  `offs.push(function(){w.removeEventListener('${ADS_CONSENT_CHANGE_EVENT}',onC);w.removeEventListener('${ADS_CMP_SHOWN_EVENT}',onM);w.removeEventListener('storage',onS);});` +
  `${COLLECT_JS}${SEND_JS}h.collect=collect;` +
  `h.flush=function(hidden){if(h.done)return;h.done=true;for(var i=0;i<offs.length;i++)try{offs[i]();}catch(e){}try{send(collect(hidden));}catch(e){}};` +
  `var tm=setTimeout(function(){h.flush(0);},${AD_PAGE_DIAG_DELAY_MS});offs.push(function(){clearTimeout(tm);});` +
  `var onV=function(){if(d.visibilityState==='hidden')h.flush(1);},onH=function(){h.flush(1);};` +
  `d.addEventListener('visibilitychange',onV);w.addEventListener('pagehide',onH);` +
  `offs.push(function(){d.removeEventListener('visibilitychange',onV);w.removeEventListener('pagehide',onH);});` +
  `w.__ftAdDiag=h;}catch(e){}}`;
