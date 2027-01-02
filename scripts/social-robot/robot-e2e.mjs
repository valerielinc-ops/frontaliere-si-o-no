#!/usr/bin/env node
/**
 * End-to-end check of the social robot's web flows on LOCAL look-alike pages
 * of Instagram and TikTok: no network, no account, no secret. Run by
 * social-robot-e2e.yml when the robot changes, and by hand:
 *
 *   node scripts/social-robot/robot-e2e.mjs
 *   (PLAYWRIGHT_CHROMIUM_PATH=<binary> to use a local Chromium build)
 *
 * vitest cannot cover it: tests.yml has no browser. The pages copy the
 * structure the selectors of lib/flows.mjs rely on (roles, labels, the hidden
 * file input, TikTok's Draft.js editor and its late-enabled Post button), in
 * Italian for Instagram and English for TikTok, so both language branches of
 * the selectors run. Scenarios:
 *   - dry run on both: reaches the publish button, screenshot, NOTHING sent;
 *   - publish on both: pressed once, confirmation seen, caption and slides
 *     received by the fake platform;
 *   - a press with no confirmation: `confirmation-missing`, pressed = true —
 *     on TikTok also with the persistent "Manage your posts" navigation on the
 *     page, which is not a confirmation; the success toast and upload modal are;
 *   - a challenge (Instagram) or a captcha (TikTok) right after the press:
 *     keeps its class, pressed = true — the post may be online;
 *   - login wall, challenge, and a video-only upload field with processing;
 *   - Instagram's roleless Meta account-readiness notice is acknowledged only
 *     when its full context and Continue action are present;
 *   - Instagram Reel dry-run and publish confirmation with a single MP4;
 *   - an Instagram SVG-only create fallback whose hit target is its button;
 *     a non-actionable TikTok cookie config beside an unrelated banner; a
 *     cookie banner whose custom element is defined late, one that appears on
 *     the Post hover, one with a zero-size host and fixed shadow content, one
 *     that blocks the optional Post now click, or one with a closed shadow root;
 *   - the Instagram Story of a video through look-alike Meta Business Suite pages
 *     (story-e2e.mjs): Instagram-only selection read back after unticking the
 *     Page, toast / active-stories proof, a press without proof, too long, no AI
 *     declaration, login wall, unknown dialogs, English and Italian, and the
 *     post + story of one runRobot() run;
 *   - one whole runRobot() publish through the persistent profile: the confirm
 *     dispatch happens after the confirmation, never in a dry run.
 */
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildQueueEntry, parseLedger } from '../lib/social-publish-queue.mjs';
import { openProfile } from './lib/browser.mjs';
import { emptyJournal } from './lib/cadence.mjs';
import { FLOWS, RobotError, captureDiagnostics, stepTracker } from './lib/flows.mjs';
import { runRobot } from './lib/robot.mjs';
import { runStoryScenarios, storyPost, storyRoute, storyState } from './story-e2e.mjs';

const CAPTION = '📰 I 5 articoli più letti di ieri su frontaliereticino.ch\n\n1. Uno — 10 visualizzazioni\n2. Due — 8 visualizzazioni\n\n#frontalieri #ticino';
const normalized = (text) => String(text || '').replace(/\s+/g, ' ').trim();

const page = (title, body, script = '') => `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;

function instagramPage({ railPost = false, collapsedRail = false, confirm = true, afterShare = '', createMenu = true, fallbackCreate = false, rolelessCreateMenu = false, missingUpload = false, bareUpload = false, externalPost = false, reel = false, reelMenu = true, reelNextDelayMs = 0, reelCropStuck = false, confirmText = '', videoReelNotice = false, videoReelNoticeDelayMs = 0, discardPromptBeforeCaption = false, discardPromptOutsideDialog = false, discardPromptMissingSafeAction = false, uploadDialogDelayMs = 0, uploadDialogLoadingForever = false, unsavedPost = false, metaAccountReady = false, aiLabel = '', profile = 'frontaliereticino', responseAuthor = '123456789' } = {}) {
  const igAiMarkup = aiLabel === 'advanced'
    ? '<div id="ig-advanced" role="button" tabindex="0">Impostazioni avanzate</div><div id="ig-advanced-panel" hidden><span>Aggiungi etichetta IA</span><input id="ig-ai-switch" type="checkbox" role="switch" aria-label="Aggiungi etichetta IA" aria-checked="false"></div>'
    : '';
  const menuItem = (id, label) => rolelessCreateMenu
    ? `<div id="${id}"><span>${label}</span><svg aria-label="${label}" role="img"><title>${label}</title></svg></div>`
    : `<a href="#" id="${id}" role="link"><span>${label}</span><svg aria-label="${label}" role="img"><title>${label}</title></svg></a>`;
  const createMenuMarkup = createMenu ? `
<div id="menu" data-popover="create" hidden>
  ${menuItem('post-item', 'Post')}
  ${reel && reelMenu ? menuItem('reel-item', 'Reel') : ''}
  ${menuItem('live-item', 'Video in diretta')}
  ${menuItem('ad-item', 'Inserzione')}
</div>` : '';
  // The December 2026 rail: no «Crea», the entries are icons named «Post», «Video in diretta» and «Inserzione».
  const railEntry = (id, label) => `<a href="#"${id ? ` id="${id}"` : ''}><svg aria-label="${label}" role="img" width="24" height="24"><title>${label}</title></svg></a>`;
  const createMarkup = railPost
    ? railEntry('create', 'Post') + railEntry('', 'Video in diretta') + railEntry('', 'Inserzione')
    : fallbackCreate
      ? '<button type="button" id="create" aria-label="Open composer"><svg aria-label="New post" role="img" width="24" height="24"></svg></button>'
      : '<a href="#" id="create" role="link">Crea</a>';
  const uploadInput = missingUpload ? '' : bareUpload
    ? '<input id="file" type="file" multiple style="display:none">'
    : `<input id="file" type="file" accept="${reel ? 'video/mp4,video/quicktime' : 'image/jpeg,image/png,image/heic'}" multiple style="display:none">`;
  const dialogContent = `
  <h2>Crea nuovo post</h2>
  <div id="pick"><form enctype="multipart/form-data">${uploadInput}</form><button type="button">Seleziona dal computer</button></div>
  <div id="crop" hidden><p>Ritaglia</p>${reel ? '<video id="reel-preview" style="width: 170px; height: 170px"></video><button id="crop-format" type="button"><svg aria-label="Seleziona ritaglio" role="img" width="16" height="16"></svg></button><div id="crop-options" hidden><div id="crop-original" role="button"><span>Originale</span></div></div>' : ''}<div role="button" tabindex="0" class="next">Avanti</div></div>
  <div id="edit" hidden><p>Modifica</p><div role="button" tabindex="0" class="next">Avanti</div></div>
  <div id="share-step" hidden><div id="caption" contenteditable="true" role="textbox" aria-label="Scrivi una didascalia..."></div>${igAiMarkup}<div role="button" tabindex="0" id="share">Condividi</div></div>
  <div id="done" hidden><img alt="" src="data:,"><span>${confirmText || `Il tuo ${reel ? 'reel' : 'post'} è stato condiviso.`}</span></div>`;
  const dialogLoadingContent = '<div id="upload-loading" role="progressbar" aria-label="Loading">Loading…</div>';
  const dialogMarkup = createMenu || railPost
    ? '<div id="dialog" role="dialog" hidden></div>'
    : `<div id="dialog" role="dialog" hidden>${dialogContent}</div>`;
  const externalPostMarkup = externalPost
    ? '<div id="external-post"><span>Post</span><svg aria-label="Post" role="img"><title>Post</title></svg></div>'
    : '';
  const noticeMarkup = videoReelNotice
    ? '<div id="video-reel-notice" role="dialog" aria-modal="true" style="position:fixed;inset:0;z-index:20;background:#fff;padding:20%" hidden><h2>I post con video ora vengono condivisi come reel</h2><p>Il tuo account è pubblico, pertanto chiunque può scoprire il tuo video.</p><button id="video-reel-notice-ok" type="button">Ok</button></div>'
    : '';
  const discardPromptMarkup = discardPromptBeforeCaption
    ? '<div id="discard-post-confirmation" role="dialog" aria-modal="true" style="position:fixed;inset:0;z-index:30;background:#fff;padding:20%" hidden><h2>Vuoi eliminare il post?</h2><button id="keep-editing" type="button">Annulla</button><button id="discard-post" type="button">Elimina</button></div>'
    : discardPromptOutsideDialog
      ? '<div id="discard-post-confirmation" style="position:fixed;inset:0;z-index:30;background:#fff;padding:20%"><h2>Vuoi eliminare il post?</h2><button id="keep-editing" type="button">Annulla</button><button id="discard-post" type="button">Elimina</button></div>'
      : discardPromptMissingSafeAction
        ? '<div id="discard-post-confirmation" role="dialog" aria-modal="true" style="position:fixed;inset:0;z-index:30;background:#fff;padding:20%" hidden><h2>Vuoi eliminare il post?</h2><button id="discard-post" type="button">Elimina</button></div>'
        : '';
  const unsavedPostMarkup = unsavedPost
    ? '<div id="instagram-unsaved-post" data-action="none" hidden style="position:fixed;inset:0;z-index:30;background:#fff;padding:25% 20%"><div>Vuoi eliminare il post?</div><div>Se abbandoni, le tue modifiche non verranno salvate.</div><button id="instagram-delete-post" type="button">Elimina</button><button id="instagram-cancel-post" type="button">Annulla</button></div>'
    : '';
  const metaAccountReadyMarkup = metaAccountReady
    ? '<div id="meta-account-ready" style="position:fixed;inset:0;z-index:40;background:#fff;padding:25% 20%"><h2>Il tuo account Meta è pronto</h2><p>Il tuo account aggiornato funziona nelle app e sui dispositivi Meta, rendendo più semplice accedere, controllare le impostazioni e proteggere le tue informazioni.</p><button id="meta-account-ready-continue" type="button">Continua</button></div>'
    : '';
  const openDialog = (entry) => {
    const entryCode = JSON.stringify(entry);
    const mount = `$('dialog').innerHTML = ${JSON.stringify(dialogContent)}; $('dialog').dataset.entry = ${entryCode}; $('dialog').hidden = false; bindDialog();`;
    if (uploadDialogLoadingForever) return `$('dialog').innerHTML = ${JSON.stringify(dialogLoadingContent)}; $('dialog').dataset.entry = ${entryCode}; $('dialog').hidden = false;`;
    if (Number(uploadDialogDelayMs) > 0) return `$('dialog').innerHTML = ${JSON.stringify(dialogLoadingContent)}; $('dialog').dataset.entry = ${entryCode}; $('dialog').hidden = false; setTimeout(() => { ${mount} }, ${Number(uploadDialogDelayMs)});`;
    return mount;
  };
  const createAction = createMenu ? "$('menu').hidden = false;" : openDialog('direct');
  const postAction = createMenu ? `$('post-item').onclick = (e) => { e.preventDefault(); $('menu').hidden = true; ${openDialog('post')} };${reel && reelMenu ? `$('reel-item').onclick = (e) => { e.preventDefault(); $('menu').hidden = true; ${openDialog('reel')} };` : ''}` : '';
  return page('Instagram', `
<nav>${collapsedRail ? (profile ? `<a href="/${profile}/"><img alt="Immagine del profilo di ${profile}" width="24" height="24"></a>` : '') : `<a href="/${profile}/" aria-label="Profilo">Profilo</a>`}${createMarkup}<a href="/">Home</a><a href="/reels/">Reels</a></nav>
${collapsedRail ? '<main><article><a href="/frontaliereticino/"><img alt="Immagine del profilo di frontaliereticino" width="24" height="24"></a></article>' + (profile ? '<a href="/altro/"><img alt="Immagine del profilo di altro" width="24" height="24"></a>' : '') + '</main>' : ''}
${externalPostMarkup}
${createMenuMarkup}
${dialogMarkup}${noticeMarkup}${discardPromptMarkup}${unsavedPostMarkup}${metaAccountReadyMarkup}`, `
const $ = (id) => document.getElementById(id);
let count = 0;
if ($('create')) $('create').onclick = (e) => { e.preventDefault(); ${railPost ? "fetch('/api/ig/rail-post', { method: 'POST', body: '{}' }); " : ''}${createAction} };
${postAction}
${videoReelNotice ? "$('video-reel-notice-ok').onclick = () => { $('video-reel-notice').hidden = true; $('dialog').removeAttribute('aria-hidden'); };" : ''}
${discardPromptBeforeCaption || discardPromptOutsideDialog || discardPromptMissingSafeAction ? "$('keep-editing')?.addEventListener('click', async () => { await fetch('/api/ig/keep-editing', { method: 'POST', body: '{}' }); $('discard-post-confirmation').hidden = true; }); $('discard-post').onclick = async () => { await fetch('/api/ig/discard-post', { method: 'POST', body: '{}' }); $('discard-post-confirmation').hidden = true; };" : ''}
${metaAccountReady ? "$('meta-account-ready-continue').onclick = () => { $('meta-account-ready').dataset.action = 'continue'; $('meta-account-ready').hidden = true; };" : ''}
function bindDialog() {
  $('file').onchange = () => {
    count = $('file').files.length;
    $('pick').hidden = true;
    ${videoReelNotice ? (Number(videoReelNoticeDelayMs) > 0
      ? `setTimeout(() => { $('dialog').setAttribute('aria-hidden', 'true'); $('video-reel-notice').hidden = false; }, ${Number(videoReelNoticeDelayMs)});`
      : "$('dialog').setAttribute('aria-hidden', 'true'); $('video-reel-notice').hidden = false;") : ''}
    ${reel && Number(reelNextDelayMs) > 0
      ? `$('crop').hidden = true; setTimeout(() => { $('crop').hidden = false; }, ${Number(reelNextDelayMs)});`
      : "$('crop').hidden = false;"}
  };
  ${reel ? "$('crop-format').onclick = () => { $('crop-options').hidden = false; }; $('crop-original').onclick = () => { $('crop-options').hidden = true; " + (reelCropStuck ? '' : "$('reel-preview').style.width = '95px';") + " };" : ''}
  const steps = ['crop', 'edit', 'share-step'];
  document.querySelectorAll('.next').forEach((b) => b.onclick = () => { const i = steps.findIndex((s) => !$(s).hidden); const nextStep = steps[i + 1]; $(steps[i]).hidden = true; $(nextStep).hidden = false; ${discardPromptBeforeCaption || discardPromptMissingSafeAction ? "if (nextStep === 'share-step') $('discard-post-confirmation').hidden = false;" : ''} ${unsavedPost ? "if (nextStep === 'share-step') setTimeout(() => { $('instagram-unsaved-post').hidden = false; }, 0);" : ''} });
  ${unsavedPost ? "$('instagram-delete-post').onclick = () => { $('instagram-unsaved-post').dataset.action = 'delete'; $('instagram-unsaved-post').hidden = true; }; $('instagram-cancel-post').onclick = () => { $('instagram-unsaved-post').dataset.action = 'cancel'; $('instagram-unsaved-post').hidden = true; };" : ''}
  ${aiLabel === 'advanced' ? "$('ig-advanced').onclick = () => { $('ig-advanced-panel').hidden = false; }; $('ig-ai-switch').onclick = () => { $('ig-ai-switch').setAttribute('aria-checked', String($('ig-ai-switch').getAttribute('aria-checked') !== 'true')); };" : ''}
  $('share').onclick = async () => {
    await fetch(${JSON.stringify(reel ? '/api/v1/media/configure_to_clips/' : '/api/v1/media/configure/')}, { method: 'POST', body: JSON.stringify({ caption: $('caption').innerText, author: ${JSON.stringify(responseAuthor)}, files: count, aiLabel: ${aiLabel === 'advanced' ? "$('ig-ai-switch').getAttribute('aria-checked')" : "'absent'"} }) });
    $('share-step').hidden = true;
    ${afterShare ? `location.href = '${afterShare}';` : confirm ? "$('done').hidden = false;" : ''}
  };
}
${createMenu || railPost ? '' : 'bindDialog();'}`);
}

const instagramLogin = () => page('Login • Instagram', '<form><input name="username" aria-label="Username"><input name="password" type="password" aria-label="Password"><button>Accedi</button></form>');

function tiktokPage({
  accept = 'video/*',
  captcha = false,
  captchaAfterPost = false,
  afterPost = 'redirect',
  cookieBanner = false,
  lateCookieBanner = false,
  zeroSizeCookieBanner = false,
  closedCookieBanner = false,
  delayedCookieBanner = false,
  optionalPostCookieBanner = false,
  cookieConfig = false,
  unrelatedBanner = false,
  contentChecks = false,
  guidedTour = false,
  unknownOverlay = false,
  lateUnknownOverlay = false,
  unsavedDraft = false,
  prefilledCaption = 'video',
  // TikTok Studio 2026-12: an upload card (no progressbar role) and the file name written into the caption WHILE the file travels
  studioUpload = false,
  visibility = 'Tutti',
  username = 'frontaliereticino',
  music = false,
  // '' (no control) | 'visible' | 'show-more' | 'confirm' | 'already-on' | 'stuck' (switch never turns on)
  aiLabel = '',
  autoCaptions = false,
} = {}) {
  const aiRow = '<div id="ai-row"><span>Contenuti generati dall\'IA</span><input id="ai-switch" type="checkbox" role="switch" aria-label="Contenuti generati dall\'IA" aria-checked="' + (aiLabel === 'already-on' ? 'true' : 'false') + '"></div>';
  const aiMarkup = !aiLabel ? '' : aiLabel === 'show-more'
    ? '<button id="show-more" type="button">Mostra altro</button><div id="ai-more" hidden>' + aiRow + '</div>'
    : aiRow + (aiLabel === 'confirm' ? '<div id="ai-confirm" role="dialog" hidden><h2>Attivare l\'etichetta?</h2><button id="ai-turn-on" type="button">Attiva</button><button type="button">Annulla</button></div>' : '');
  const cookieShadowMarkup = `
    <style>
      :host { display: block; position: fixed; inset: auto 0 0; z-index: 2000; height: 260px; background: #0aa; color: white; font: 16px sans-serif; }
      section { box-sizing: border-box; height: 100%; padding: 24px 64px; }
      .actions { display: flex; gap: 16px; justify-content: flex-end; }
      button { background: white; border: 0; border-radius: 4px; color: #111; font: 600 16px sans-serif; padding: 14px 20px; }
      ${zeroSizeCookieBanner ? 'section { position: fixed; inset: 0; z-index: 2000; width: 100vw; height: 100vh; background: #0aa; }' : ''}
    </style>
    <section aria-label="Consentire i cookie da TikTok su questo browser?">
      <h2>Consentire i cookie da TikTok su questo browser?</h2>
      <p>TikTok utilizza cookie e tecnologie simili per fornire, migliorare, proteggere e analizzare i nostri servizi.</p>
      <div class="actions">
        <button id="cookie-decline">Rifiuta i cookie opzionali</button>
        <button id="cookie-accept">Consenti tutti</button>
      </div>
    </section>`;
  const hasCookieBanner = cookieBanner || lateCookieBanner || zeroSizeCookieBanner || closedCookieBanner || delayedCookieBanner || optionalPostCookieBanner;
  const cookieVisibleOnLoad = cookieBanner || delayedCookieBanner;
  const cookieMode = closedCookieBanner || optionalPostCookieBanner ? 'closed' : 'open';
  const cookieAttributes = zeroSizeCookieBanner
    ? ' style="display:block;position:fixed;inset:auto 0 0;width:0;height:0"'
    : optionalPostCookieBanner
    ? ' hidden style="display:none"'
    : cookieVisibleOnLoad
    ? (delayedCookieBanner ? ' style="display:block;position:fixed;inset:auto 0 0;height:260px;z-index:2000"' : '')
    : ' hidden';
  const after = {
    redirect: "location.href = '/tiktokstudio/content';",
    // The POST answers 200 and the page stays where it is: no toast, no redirect.
    stay: '',
    toast: "document.body.insertAdjacentHTML('beforeend', '<div class=\"TUXTopToast\" role=\"alert\"><span>Your post has been published</span></div>');",
    // A stale hidden alert can precede the live success toast in the real
    // composer. The flow must inspect all matching surfaces, not only the
    // first DOM match.
    'stale-toast': "document.body.insertAdjacentHTML('beforeend', '<div role=\"alert\" hidden><span>Your post has been published</span></div><div class=\"TUXTopToast\" role=\"alert\"><span>Your post has been published</span></div>');",
    // TikTok Studio's upload confirmation is a dialog on the upload URL in
    // some locales, not a toast and not a redirect to Manage your posts.
    'upload-modal': "document.body.insertAdjacentHTML('beforeend', '<div class=\"common-modal-confirm-modal\" role=\"dialog\" title=\"Il video è stato caricato\"><div>Il video è stato caricato</div><div>Puoi gestire i post o caricare un altro video.</div><button>Gestisci i post</button><button>Carica</button></div>');",
  }[afterPost];
  return page('TikTok Studio', `
<nav><a href="/tiktokstudio/content">Manage your posts</a><a href="/tiktokstudio/upload">Upload</a></nav>
<main>
  ${captcha ? '<div id="captcha-verify-container"><p>Drag the slider to fit the puzzle</p></div>' : ''}
  <div id="upload"><input id="file" type="file" accept="${accept}"><p>Select a video to upload</p></div>
  ${studioUpload
    ? '<div data-e2e="upload_status_container" id="upload-card" hidden><span>video.mp4</span><div id="upload-status" class="info-status info"><span data-icon="CloudUpload"></span><span id="upload-text">40%</span></div></div>'
    : '<div id="processing" data-e2e="upload-progress" role="progressbar" hidden>Processing video…</div>'}
  <div id="editor" hidden>
    <div data-e2e="caption_container"><div class="public-DraftEditor-content" contenteditable="true" role="combobox" id="caption"></div><div id="hashtag-suggestions" role="listbox" hidden><div role="option">different-suggestion</div></div></div>
    <div data-e2e="video_visibility_container"><span>Who can view this post</span><button id="visibility" type="button" role="combobox"><span id="visibility-value">${visibility}</span></button><div id="visibility-options" role="listbox" hidden><div role="option">Tutti</div><div role="option">Amici</div><div role="option">Solo io</div></div></div>
    ${music ? '<button data-button-name="sounds" id="sounds" type="button">Suoni</button><span id="selected-sound"></span><span role="listitem" data-item-id="unrelated-sound"><button type="button">Decoy</button></span><div id="music-panel" hidden><input id="sound-search" placeholder="Cerca suoni"><div role="tab">Per te</div><div role="listitem" data-item-id="5000000001364709436"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="><span>Trend sound Ticino</span><span>00:15 · Artist</span><button id="music-add" type="button" aria-label="Aggiungi suono">+</button></div><button id="music-save" type="button">Salva</button></div>' : ''}
    ${aiMarkup}
    ${autoCaptions ? '<label><input type="checkbox">Sottotitoli automatici</label>' : ''}
    <button data-e2e="post_video_button" id="post" disabled>Post</button>
  </div>
  <script id="__Creator_Center_Context__" type="application/json">${JSON.stringify({ user: { uniqueId: username } })}</script>
  ${(hasCookieBanner || cookieConfig) ? '<script id="tiktok-cookie-banner-config" type="application/json">{"i18n":{"cookieBannerTitle":"Consentire i cookie da TikTok su questo browser?","cookieBannerBtnDecline":"Rifiuta i cookie opzionali"}}</script>' : ''}
  ${hasCookieBanner ? `<tiktok-cookie-banner id="cookie-banner"${cookieAttributes}></tiktok-cookie-banner>` : ''}
  ${unsavedDraft ? '<div id="unsaved-draft" role="dialog" style="position:fixed;inset:0;z-index:1200;background:#fff;padding:25% 20%"><h2>Un video che stavi modificando non è stato salvato. Continuare la modifica?</h2><button id="discard-draft" type="button">Scarta</button><button type="button">Continua</button></div>' : ''}
  ${optionalPostCookieBanner ? '<button id="post-now" hidden style="position:fixed;left:30px;bottom:30px;z-index:100">Post now</button>' : ''}
  ${unrelatedBanner ? '<div id="unrelated-banner" role="banner">Account navigation</div>' : ''}
  ${contentChecks ? '<div id="content-checks" role="dialog" hidden style="position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.4);padding:25% 20%"><h2>Attivare i controlli automatici dei contenuti?</h2><p>Esamineremo automaticamente il tuo video per escludere problemi con il copyright e altre possibili violazioni.</p><label><input type="checkbox" checked>Controllo a campione dei contenuti</label><button id="content-cancel">Annulla</button><button id="content-activate">Attiva</button><button id="content-close" aria-label="Close">×</button></div>' : ''}
  ${guidedTour ? '<div id="react-joyride-portal" hidden><div class="react-joyride__overlay" data-test-id="overlay" role="presentation" style="position:fixed;inset:0;z-index:1001;pointer-events:auto;background:rgba(0,0,0,.5)"></div><div class="react-joyride__tooltip" role="alertdialog" aria-modal="true" style="position:fixed;left:50%;bottom:125px;z-index:1002;width:280px;transform:translateX(-50%);background:white;color:#111;padding:20px"><h2>Nuove funzionalità di editing aggiunte</h2><p>Ora è più facile che mai creare video professionali e coinvolgenti.</p><button id="tour-action">Ok</button></div></div>' : ''}
  ${unknownOverlay || lateUnknownOverlay ? '<div id="unknown-overlay" hidden style="position:fixed;inset:0;z-index:1100;pointer-events:auto;background:rgba(120,0,0,.25)"><h2>Conferma il tuo account creator</h2><button id="unknown-continue">Continua</button></div>' : ''}
</main>`, `
const $ = (id) => document.getElementById(id);
let count = 0;
let popupEscapes = 0;
let contentAction = 'none';
let cookieAction = 'none';
let cookieAcceptClicks = 0;
let cookieShownByHover = false;
let selectedVisibility = ${JSON.stringify(visibility)};
let musicAction = 'none';
let musicLabel = '';
let aiLabelState = ${JSON.stringify(aiLabel === 'already-on' ? 'on' : aiLabel ? 'off' : 'absent')};
const setAi = (on) => { aiLabelState = on ? 'on' : 'off'; $('ai-switch').setAttribute('aria-checked', String(on)); };
$('show-more')?.addEventListener('click', () => { $('ai-more').hidden = false; });
$('ai-switch')?.addEventListener('click', () => {
  const next = $('ai-switch').getAttribute('aria-checked') !== 'true';
  if (${JSON.stringify(aiLabel === 'stuck')}) return;
  if (${JSON.stringify(aiLabel === 'confirm')} && next) { $('ai-confirm').hidden = false; return; }
  setAi(next);
});
$('ai-turn-on')?.addEventListener('click', () => { setAi(true); $('ai-confirm').hidden = true; });
${hasCookieBanner ? `
const cookie = $('cookie-banner');
const installCookie = (host, mode) => {
  const cookieRoot = host.attachShadow({ mode });
  cookieRoot.innerHTML = ${JSON.stringify(cookieShadowMarkup)};
  cookieRoot.getElementById('cookie-decline').addEventListener('click', () => { cookieAction = 'decline'; host.hidden = true; host.style.display = 'none'; });
  cookieRoot.getElementById('cookie-accept').addEventListener('click', () => { cookieAcceptClicks += 1; cookieAction = 'accept'; host.hidden = true; host.style.display = 'none'; });
};
${delayedCookieBanner ? "setTimeout(() => customElements.define('tiktok-cookie-banner', class extends HTMLElement { connectedCallback() { installCookie(this, 'open'); } }), 150);" : `customElements.define('tiktok-cookie-banner', class extends HTMLElement {}); installCookie(cookie, ${JSON.stringify(cookieMode)});`}
${lateCookieBanner ? "$('post').addEventListener('mouseenter', () => { cookieShownByHover = true; cookie.hidden = false; cookie.style.display = ''; }, { once: true });" : ''}
${zeroSizeCookieBanner ? "cookie.shadowRoot.querySelector('section').hidden = true; $('post').addEventListener('mouseenter', () => { cookie.shadowRoot.querySelector('section').hidden = false; }, { once: true });" : ''}
` : ''}
${lateUnknownOverlay ? "$('post').addEventListener('mouseenter', () => { $('unknown-overlay').hidden = false; }, { once: true });" : ''}
$('content-cancel')?.addEventListener('click', () => { contentAction = 'cancel'; $('content-checks').hidden = true; });
$('content-activate')?.addEventListener('click', () => { contentAction = 'activate'; $('content-checks').hidden = true; });
$('content-close')?.addEventListener('click', () => { contentAction = 'close'; $('content-checks').hidden = true; });
$('discard-draft')?.addEventListener('click', () => { $('unsaved-draft').remove(); });
let tourStep = 0;
$('tour-action')?.addEventListener('click', () => {
  if (tourStep === 0) {
    tourStep = 1;
    $('tour-action').textContent = 'Last';
  } else {
    $('react-joyride-portal').remove();
  }
});
$('file').onchange = () => {
  count = $('file').files.length;
  if (${studioUpload}) {
    $('upload-card').hidden = false;
    // the file name lands in front of whatever the caption holds, while the file is still uploading
    setTimeout(() => { $('caption').innerText = 'video' + $('caption').innerText; }, 900);
    setTimeout(() => {
      $('upload-status').className = 'info-status success';
      $('upload-status').innerHTML = '<span data-icon="CheckCircleFill"></span><span>Caricato</span>';
      $('post').disabled = false;
    }, 1500);
  } else {
    $('processing').hidden = false;
  }
  setTimeout(() => {
    $('editor').hidden = false;
    $('caption').innerText = ${JSON.stringify(prefilledCaption)};
    if (${contentChecks}) $('content-checks').hidden = false;
    if (${guidedTour}) $('react-joyride-portal').hidden = false;
    if (${unknownOverlay}) $('unknown-overlay').hidden = false;
  }, 400);
  if (!${studioUpload}) setTimeout(() => { $('processing').hidden = true; $('post').disabled = false; }, 1200);
};
$('caption').addEventListener('input', () => {
  const text = $('caption').innerText;
  $('hashtag-suggestions').hidden = !(text.includes('#') && !text.endsWith(' '));
});
$('caption').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { popupEscapes += 1; $('hashtag-suggestions').hidden = true; }
  if (e.key === ' ') $('hashtag-suggestions').hidden = true;
});
$('visibility').addEventListener('click', () => { $('visibility-options').hidden = false; });
document.querySelectorAll('#visibility-options [role="option"]').forEach((option) => option.addEventListener('click', () => {
  selectedVisibility = option.innerText;
  $('visibility-value').innerText = selectedVisibility;
  $('visibility-options').hidden = true;
}));
${music ? "$('sounds').addEventListener('click', () => { $('music-panel').hidden = false; }); $('music-add').addEventListener('click', () => { musicAction = 'added'; musicLabel = 'Trend sound Ticino · Artist'; }); $('music-save').addEventListener('click', () => { if (musicAction === 'added') $('selected-sound').innerText = musicLabel; $('music-panel').hidden = true; });" : ''}
const sendPost = async () => {
  await fetch('/api/tt/post', { method: 'POST', body: JSON.stringify({ caption: $('caption').innerText, files: count, popupEscapes, contentAction, cookieAction, cookieAcceptClicks, cookieShownByHover, visibility: selectedVisibility, musicAction, musicLabel, aiLabel: aiLabelState }) });
  ${captchaAfterPost
    ? "document.querySelector('main').insertAdjacentHTML('afterbegin', '<div id=\"captcha-verify-container\"><p>Drag the slider to fit the puzzle</p></div>');"
    : after}
};
$('post').onclick = async () => {
  if (${optionalPostCookieBanner}) {
    $('post-now').hidden = false;
    $('cookie-banner').hidden = false;
    $('cookie-banner').style.display = '';
    return;
  }
  await sendPost();
};
$('post-now')?.addEventListener('click', sendPost);
`);
}

const tiktokUploadShell = () => page('TikTok Studio', `
<nav><a href="/tiktokstudio/content">Manage your posts</a><a href="/tiktokstudio/upload">Upload</a></nav>
<main><div aria-label="Loading">TikTok Studio</div><script id="__Creator_Center_Context__" type="application/json">${JSON.stringify({ user: { uniqueId: 'frontaliereticino' } })}</script></main>`);

function fakePlatforms() {
  const state = { ttOpenAttempts: 0, igShares: [], igReels: [], igKeepEditingClicks: 0, igDiscardClicks: 0, igRailPostClicks: 0, ttPosts: [], story: storyState() };
  let shellRetryPending = true;
  const server = http.createServer((req, res) => {
    const send = (status, body, type = 'text/html; charset=utf-8', headers = {}) => {
      res.writeHead(status, { 'content-type': type, ...headers });
      res.end(body);
    };
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const data = JSON.parse(body || '{}');
        if (req.url === '/api/v1/media/configure/' || req.url === '/api/v1/media/configure_to_clips/') {
          const reel = req.url.includes('configure_to_clips');
          (reel ? state.igReels : state.igShares).push(data);
          return send(200, JSON.stringify({
            status: 'ok', media: { pk: reel ? '222' : '111', user: { pk: data.author }, caption: { text: data.caption } },
          }), 'application/json');
        }
        if (req.url === '/api/ig/keep-editing') state.igKeepEditingClicks += 1;
        if (req.url === '/api/ig/discard-post') state.igDiscardClicks += 1;
        if (req.url === '/api/ig/rail-post') state.igRailPostClicks += 1;
        if (req.url === '/api/tt/post') state.ttPosts.push(data);
        storyPost(req.url, data, state.story);
        send(200, '{}', 'application/json');
      });
      return;
    }
    const url = new URL(req.url, 'http://x');
    if (storyRoute(url, send, state.story)) return;
    switch (url.pathname) {
      case '/ig-wrong-profile/': return send(200, instagramPage({ profile: 'other' }));
      case '/ig-collapsed-rail/': return send(200, instagramPage({ collapsedRail: true }));
      case '/ig-collapsed-wrong-profile/': return send(200, instagramPage({ collapsedRail: true, profile: 'other' }));
      case '/ig-feed-only/': return send(200, instagramPage({ collapsedRail: true, profile: null }));
      case '/ig-wrong-author/': return send(200, instagramPage({ responseAuthor: '4321' }));
      case '/tt-retry-open/tiktokstudio/upload':
        state.ttOpenAttempts += 1;
        return send(200, tiktokPage());
      case '/ig/': return send(200, instagramPage());
      case '/ig-meta-account-ready/': return send(200, instagramPage({ metaAccountReady: true }));
      case '/ig-discard-confirmation/': return send(200, instagramPage({ discardPromptBeforeCaption: true }));
      case '/ig-discard-confirmation-unscoped/': return send(200, instagramPage({ discardPromptOutsideDialog: true }));
      case '/ig-discard-confirmation-no-safe-action/': return send(200, instagramPage({ discardPromptMissingSafeAction: true }));
      case '/ig-direct/': return send(200, instagramPage({ createMenu: false }));
      case '/ig-rail-post/': return send(200, instagramPage({ createMenu: false, collapsedRail: true, railPost: true }));
      case '/ig-rail-post-reel/': return send(200, instagramPage({ createMenu: false, collapsedRail: true, railPost: true, reel: true }));
      case '/ig-feed-post-icon/': return send(200, page('Instagram', `<nav><a href="/frontaliereticino/" aria-label="Profilo">Profilo</a></nav><main><article><a href="#"><svg aria-label="Post" role="img" width="24" height="24"></svg></a></article></main>`));
      case '/ig-svg-fallback/': return send(200, instagramPage({ createMenu: false, fallbackCreate: true }));
      case '/ig-roleless-create-menu/': return send(200, instagramPage({ rolelessCreateMenu: true, externalPost: true }));
      case '/ig-roleless-create-menu-no-upload/': return send(200, instagramPage({ rolelessCreateMenu: true, missingUpload: true, externalPost: true }));
      case '/ig-bare-upload/': return send(200, instagramPage({ bareUpload: true }));
      case '/ig-unsaved-post/': return send(200, instagramPage({ unsavedPost: true }));
      case '/ig-reel-roleless-menu/': return send(200, instagramPage({ reel: true, rolelessCreateMenu: true, externalPost: true }));
      case '/ig-silent/': return send(200, instagramPage({ confirm: false }));
      case '/ig-challenge-after-share/': return send(200, instagramPage({ afterShare: '/challenge/' }));
      case '/ig-reel/': return send(200, instagramPage({ reel: true }));
      case '/ig-reel-crop-stuck/': return send(200, instagramPage({ reel: true, reelCropStuck: true }));
      case '/ig-reel-ai/': return send(200, instagramPage({ reel: true, aiLabel: 'advanced' }));
      case '/ig-reel-post-fallback/': return send(200, instagramPage({ reel: true, reelMenu: false }));
      case '/ig-reel-video-notice/': return send(200, instagramPage({ reel: true, reelMenu: false, videoReelNotice: true }));
      case '/ig-reel-delayed-video-notice/': return send(200, instagramPage({ reel: true, reelMenu: false, videoReelNotice: true, videoReelNoticeDelayMs: 250, reelNextDelayMs: 800 }));
      case '/ig-reel-direct/': return send(200, instagramPage({ createMenu: false, reel: true }));
      case '/ig-reel-slow-preview/': return send(200, instagramPage({ reel: true, reelNextDelayMs: 150 }));
      case '/ig-delayed-upload/': return send(200, instagramPage({ uploadDialogDelayMs: 1_000 }));
      case '/ig-stuck-upload/': return send(200, instagramPage({ uploadDialogLoadingForever: true }));
      case '/ig-reel-de/': return send(200, instagramPage({ reel: true, confirmText: 'Dein Reel wurde geteilt.' }));
      case '/ig-reel-fr/': return send(200, instagramPage({ reel: true, confirmText: 'Votre Reel a été partagé.' }));
      case '/challenge/': return send(200, page('Instagram', '<h1>Help us confirm it\'s you</h1>'));
      case '/ig-logged-out/': return send(302, '', 'text/plain', { location: '/accounts/login/' });
      case '/accounts/login/': return send(200, instagramLogin());
      case '/tiktokstudio/upload': return send(200, tiktokPage());
      case '/tt-studio-upload/tiktokstudio/upload': return send(200, tiktokPage({ studioUpload: true, prefilledCaption: '' }));
      case '/tt-shell-retry/tiktokstudio/upload': {
        if (shellRetryPending) {
          shellRetryPending = false;
          return send(200, tiktokUploadShell());
        }
        return send(200, tiktokPage());
      }
      case '/tt-ai-visible/tiktokstudio/upload': return send(200, tiktokPage({ aiLabel: 'visible', autoCaptions: true }));
      case '/tt-ai-show-more/tiktokstudio/upload': return send(200, tiktokPage({ aiLabel: 'show-more' }));
      case '/tt-ai-confirm/tiktokstudio/upload': return send(200, tiktokPage({ aiLabel: 'confirm' }));
      case '/tt-ai-already-on/tiktokstudio/upload': return send(200, tiktokPage({ aiLabel: 'already-on' }));
      case '/tt-ai-stuck/tiktokstudio/upload': return send(200, tiktokPage({ aiLabel: 'stuck' }));
      case '/tt-ai-missing/tiktokstudio/upload': return send(200, tiktokPage());
      case '/tt-music/tiktokstudio/upload': return send(200, tiktokPage({ music: true }));
      case '/tt-wrong-account/tiktokstudio/upload': return send(200, tiktokPage({ username: 'valerie.linc' }));
      case '/tt-captcha/tiktokstudio/upload': return send(200, tiktokPage({ captcha: true }));
      case '/tt-private/tiktokstudio/upload': return send(200, tiktokPage({ visibility: 'Solo io' }));
      case '/tt-video-only/tiktokstudio/upload': return send(200, tiktokPage({ accept: 'video/*' }));
      case '/tt-captcha-after-post/tiktokstudio/upload': return send(200, tiktokPage({ captchaAfterPost: true }));
      case '/tt-silent/tiktokstudio/upload': return send(200, tiktokPage({ afterPost: 'stay' }));
      case '/tt-toast/tiktokstudio/upload': return send(200, tiktokPage({ afterPost: 'toast' }));
      case '/tt-stale-toast/tiktokstudio/upload': return send(200, tiktokPage({ afterPost: 'stale-toast' }));
      case '/tt-upload-modal/tiktokstudio/upload': return send(200, tiktokPage({ afterPost: 'upload-modal' }));
      case '/tt-cookie-config-no-action/tiktokstudio/upload': return send(200, tiktokPage({ cookieConfig: true, unrelatedBanner: true }));
      case '/tt-unsaved-draft/tiktokstudio/upload': return send(200, tiktokPage({ unsavedDraft: true }));
      case '/tt-late-cookie/tiktokstudio/upload': return send(200, tiktokPage({ lateCookieBanner: true }));
      case '/tt-zero-size-cookie/tiktokstudio/upload': return send(200, tiktokPage({ zeroSizeCookieBanner: true }));
      case '/tt-delayed-cookie/tiktokstudio/upload': return send(200, tiktokPage({ delayedCookieBanner: true }));
      case '/tt-closed-cookie/tiktokstudio/upload': return send(200, tiktokPage({ closedCookieBanner: true }));
      case '/tt-optional-cookie-intercept/tiktokstudio/upload': return send(200, tiktokPage({ optionalPostCookieBanner: true }));
      case '/tt-unknown-publish/tiktokstudio/upload': return send(200, tiktokPage({ lateUnknownOverlay: true }));
      case '/tt-interstitials/tiktokstudio/upload': return send(200, tiktokPage({ cookieBanner: true, contentChecks: true, guidedTour: true }));
      case '/tt-unknown/tiktokstudio/upload': return send(200, tiktokPage({ unknownOverlay: true }));
      case '/tiktokstudio/content': return send(200, page('Manage posts', '<h1>Manage your posts</h1>'));
      default: return send(404, 'not found', 'text/plain');
    }
  });
  return { server, state };
}

function check(cond, message) {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.log(`  ✓ ${message}`);
}

async function main() {
  const work = mkdtempSync(path.join(tmpdir(), 'social-robot-e2e-'));
  const { server, state } = fakePlatforms();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const files = [1, 2, 3].map((i) => {
    const f = path.join(work, `slide-${i}.jpg`);
    writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    return f;
  });
  const video = path.join(work, 'article-2026-10-03.mp4');
  writeFileSync(video, Buffer.from('fake-mp4'));
  const videoFiles = [video];
  const human = { pause: () => new Promise((r) => setTimeout(r, 30)), typeDelay: () => 0 };
  const timeouts = { ui: 5_000, upload: 10_000, confirm: 3_000, optional: 800 };
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const stateDir = path.join(work, 'state');
  const context = await openProfile({ stateDir, headless: true, launch: executablePath ? { executablePath, kind: 'explicit' } : { kind: 'playwright-default' } });
  await context.addCookies([{ name: 'ds_user_id', value: '123456789', url: base }]);
  const tab = context.pages()[0] || (await context.newPage());
  tab.setDefaultTimeout(1_500);
  // Browser startup can exceed the short selector timeout on the Mac host;
  // navigation has its own bounded budget so the local fixture is not flaky.
  tab.setDefaultNavigationTimeout(30_000);

  const run = async (channel, startUrl, { dryRun, label, reel = false, musicVariant = 'control', flowTimeouts = timeouts, creativeVariant, aiLabelRequired, aiLabelMode }) => {
    const dir = path.join(work, 'diagnostics', label);
    const step = stepTracker();
    const snap = (name, activeTab = tab) => captureDiagnostics(activeTab, dir, name, { channel, step: step.get() });
    try {
      return { result: await FLOWS[channel]({ page: tab, files: channel === 'tiktok' || reel ? videoFiles : files, caption: CAPTION, dryRun, human, snap, startUrl, musicVariant, timeouts: flowTimeouts, video: channel === 'tiktok' || reel ? { bytes: 8, durationMs: 7_750, ...(creativeVariant ? { creativeVariant } : {}) } : undefined, ...(aiLabelRequired === undefined ? {} : { aiLabelRequired }), aiLabelMode, step }), dir };
    } catch (err) {
      return { error: err, dir };
    }
  };

  try {
    console.log('Instagram (it)');
    let r = await run('instagram', `${base}/ig/`, { dryRun: true, label: 'ig-dry' });
    check(r.result?.status === 'dry-run', `dry run stops at the Share button (${r.error?.message || 'ok'})`);
    check(existsSync(path.join(r.dir, 'create-menu.png')), 'submenu leaves a screenshot before Post is selected');
    check(existsSync(path.join(r.dir, 'ready-to-publish.png')), 'dry run leaves a screenshot of the ready post');
    check(state.igShares.length === 0, 'dry run shares nothing');

    r = await run('instagram', `${base}/ig-roleless-create-menu/`, { dryRun: true, label: 'ig-roleless-create-menu', flowTimeouts: { ...timeouts, optional: 100 } });
    check(r.result?.status === 'dry-run', `a roleless Create menu opens Post before the upload wait (${r.error?.message || 'ok'})`);
    check(await tab.locator('#dialog').getAttribute('data-entry') === 'post', 'roleless Post comes from the active Create menu, not the external Post decoy');
    check(state.igShares.length === 0, 'roleless-menu dry run never shares');

    r = await run('instagram', `${base}/ig-roleless-create-menu-no-upload/`, { dryRun: true, label: 'ig-roleless-create-menu-no-upload', flowTimeouts: { ...timeouts, optional: 100 } });
    check(r.error?.errorClass === 'selector-missing' && r.error?.step === 'upload', 'roleless Post recognition still fails closed when the upload input is missing');
    check(await tab.locator('#dialog').isVisible(), 'roleless Post opened its composer before the missing upload field was rejected');
    check(state.igShares.length === 0, 'missing-upload dry run never shares');

    r = await run('instagram', `${base}/ig-bare-upload/`, { dryRun: true, label: 'ig-bare-upload' });
    check(r.result?.status === 'dry-run', `a bare upload input without accept metadata remains usable (${r.error?.message || 'ok'})`);
    check(state.igShares.length === 0, 'bare-upload dry run never shares');

    r = await run('instagram', `${base}/ig-unsaved-post/`, { dryRun: true, label: 'ig-unsaved-post' });
    check(r.result?.status === 'dry-run', `a roleless unsaved-post confirmation is cancelled before caption entry (${r.error?.message || 'ok'})`);
    check(await tab.locator('#instagram-unsaved-post').getAttribute('data-action') === 'cancel', 'the unsaved-post interstitial uses only the safe cancel action');
    check(!(await tab.locator('#instagram-unsaved-post').isVisible()), 'the unsaved-post interstitial is gone before the dry-run publish checkpoint');

    r = await run('instagram', `${base}/ig-meta-account-ready/`, { dryRun: true, label: 'ig-meta-account-ready' });
    check(r.result?.status === 'dry-run', `the roleless Meta account notice is acknowledged before Create (${r.error?.message || 'ok'})`);
    check(await tab.locator('#meta-account-ready').getAttribute('data-action') === 'continue', 'the Meta account notice uses only its explicit Continue action');
    check(!(await tab.locator('#meta-account-ready').isVisible()), 'the Meta account notice is gone before the dry-run publish checkpoint');

    r = await run('instagram', `${base}/ig-reel-roleless-menu/`, { dryRun: true, label: 'ig-reel-roleless-menu', reel: true, flowTimeouts: { ...timeouts, optional: 100 } });
    check(r.result?.status === 'dry-run', `a roleless Reel menu opens the Reel composer (${r.error?.message || 'ok'})`);
    check(await tab.locator('#dialog').getAttribute('data-entry') === 'reel', 'roleless Reel wins over both the roleless Post row and the external Post decoy');
    check(state.igReels.length === 0, 'roleless-Reel dry run never shares');

    r = await run('instagram', `${base}/ig-direct/`, { dryRun: true, label: 'ig-direct-dry' });
    check(r.result?.status === 'dry-run', `legacy direct dialog remains supported (${r.error?.message || 'ok'})`);

    let railClicks = state.igRailPostClicks;
    r = await run('instagram', `${base}/ig-rail-post/`, { dryRun: true, label: 'ig-rail-post' });
    check(r.result?.status === 'dry-run', `the rail's own Post entry opens the composer (${r.error?.message || 'ok'})`);
    check(state.igRailPostClicks === railClicks + 1, `the rail Post entry is clicked exactly once (${state.igRailPostClicks - railClicks})`);

    r = await run('instagram', `${base}/ig-feed-post-icon/`, { dryRun: true, label: 'ig-feed-post-icon' });
    check(r.error?.errorClass === 'selector-missing' && r.error.pressed === false, `a Post icon in the feed is not the create control (${r.error?.errorClass || r.result?.status})`);

    r = await run('instagram', `${base}/ig-svg-fallback/`, { dryRun: true, label: 'ig-svg-fallback' });
    check(r.result?.status === 'dry-run', `an SVG-only create fallback clicks through its button parent (${r.error?.message || 'ok'})`);

    r = await run('instagram', `${base}/ig/`, { dryRun: false, label: 'ig-publish' });
    check(r.result?.status === 'published' && /condiviso/i.test(r.result.evidence), `publish returns only with the confirmation (${r.result?.evidence || r.error?.message})`);
    check(state.igShares.length === 1 && state.igShares[0].files === files.length, 'one share with every slide');
    check(state.igShares[0].caption.includes('I 5 articoli più letti') && state.igShares[0].caption.includes('#frontalieri'), 'the caption reached the platform');

    check(r.result?.mediaId === '111', 'the final Instagram response records the exact native ID');
    const sharesBeforeWrongProfile = state.igShares.length;
    r = await run('instagram', `${base}/ig-wrong-profile/`, { dryRun: false, label: 'ig-wrong-profile' });
    check(r.error?.errorClass === 'account-mismatch' && state.igShares.length === sharesBeforeWrongProfile, 'a different authenticated profile never reaches Share');
    r = await run('instagram', `${base}/ig-collapsed-wrong-profile/`, { dryRun: false, label: 'ig-collapsed-wrong-profile' });
    check(r.error?.errorClass === 'account-mismatch' && state.igShares.length === sharesBeforeWrongProfile, 'another account is refused when the rail is icon-only');
    r = await run('instagram', `${base}/ig-feed-only/`, { dryRun: false, label: 'ig-feed-only' });
    check(r.error?.errorClass === 'account-mismatch' && state.igShares.length === sharesBeforeWrongProfile, 'our own post in the feed does not stand in for the signed-in profile');
    r = await run('instagram', `${base}/ig-collapsed-rail/`, { dryRun: true, label: 'ig-collapsed-rail' });
    check(r.result?.status === 'dry-run', `the icon-only rail is recognised by its avatar link (${r.error?.message || r.result?.status})`);
    r = await run('instagram', `${base}/ig-wrong-author/`, { dryRun: false, label: 'ig-wrong-author' });
    check(r.result?.status === 'published' && !r.result.mediaId, 'visible proof still counts but a different author supplies no native ID');
    check(r.result?.mediaIdMissing?.refused.join() === 'author', `the journal says which check refused the ID (${JSON.stringify(r.result?.mediaIdMissing)})`);

    const sharesBeforeDiscardPrompt = state.igShares.length;
    const keepEditingBeforeDiscardPrompt = state.igKeepEditingClicks;
    r = await run('instagram', `${base}/ig-discard-confirmation/`, { dryRun: false, label: 'ig-discard-confirmation' });
    check(r.result?.status === 'published', `the exact discard-post confirmation is safely cancelled and publishing continues (${r.result?.evidence || r.error?.message})`);
    check(state.igKeepEditingClicks === keepEditingBeforeDiscardPrompt + 1, 'the robot chooses only Annulla to preserve the Instagram draft');
    check(state.igShares.length === sharesBeforeDiscardPrompt + 1, 'the post is shared once after preserving the draft');
    check(state.igDiscardClicks === 0, 'the robot never chooses Elimina when preserving a draft');

    const sharesBeforeUnscopedDialog = state.igShares.length;
    const keepEditingBeforeUnscopedDialog = state.igKeepEditingClicks;
    r = await run('instagram', `${base}/ig-discard-confirmation-unscoped/`, { dryRun: false, label: 'ig-discard-confirmation-unscoped' });
    check(r.error?.errorClass === 'interstitial-unknown' && r.error.pressed === false, 'a matching phrase outside a dialog remains an unknown overlay and fails closed');
    check(state.igKeepEditingClicks === keepEditingBeforeUnscopedDialog, 'the robot does not click Annulla for an unscoped phrase');
    check(state.igDiscardClicks === 0 && state.igShares.length === sharesBeforeUnscopedDialog, 'an unscoped confirmation neither discards nor publishes');

    const sharesBeforeMissingSafeAction = state.igShares.length;
    const keepEditingBeforeMissingSafeAction = state.igKeepEditingClicks;
    r = await run('instagram', `${base}/ig-discard-confirmation-no-safe-action/`, { dryRun: false, label: 'ig-discard-confirmation-no-safe-action' });
    check(r.error?.errorClass === 'interstitial-unknown' && r.error.pressed === false, 'a discard dialog without a keep-editing action fails closed');
    check(state.igKeepEditingClicks === keepEditingBeforeMissingSafeAction, 'the robot does not invent a missing keep-editing action');
    check(state.igDiscardClicks === 0 && state.igShares.length === sharesBeforeMissingSafeAction, 'a dialog without the safe action neither discards nor publishes');

    r = await run('instagram', `${base}/ig-reel/`, { dryRun: true, label: 'ig-reel-dry', reel: true });
    check(r.result?.status === 'dry-run', `Reel dry run reaches the Reel share button (${r.error?.message || 'ok'})`);
    check(state.igReels.length === 0, 'Reel dry run shares nothing');

    r = await run('instagram', `${base}/ig-reel/`, { dryRun: false, label: 'ig-reel-publish', reel: true });
    check(r.result?.status === 'published' && r.result.crop === 'original' && /crop=original/.test(r.result.evidence), `Reel publish returns only with the confirmation (${r.result?.evidence || r.error?.message})`);
    check(state.igReels.length === 1 && state.igReels[0].files === 1, 'one Reel upload reaches the platform as one video file');
    check(state.igReels[0].caption.includes('#frontalieri'), 'the Reel caption reached the platform');

    r = await run('instagram', `${base}/ig-reel-crop-stuck/`, { dryRun: false, label: 'ig-reel-crop-stuck', reel: true, flowTimeouts: { ...timeouts, optional: 150 } });
    check(r.error?.errorClass === 'crop-not-original' && !r.error.pressed, 'a square Reel preview fails before publishing');
    check(await tab.locator('#crop').isVisible(), 'the square Reel never advances past Crop');

    r = await run('instagram', `${base}/ig-reel-post-fallback/`, { dryRun: true, label: 'ig-reel-post-fallback', reel: true });
    check(r.result?.status === 'dry-run', `the Post composer fallback supports Reel video upload (${r.error?.message || 'ok'})`);

    r = await run('instagram', `${base}/ig-reel-video-notice/`, { dryRun: true, label: 'ig-reel-video-notice', reel: true });
    check(r.result?.status === 'dry-run', `the first-upload Reel notice is dismissed safely (${r.error?.message || 'ok'})`);

    r = await run('instagram', `${base}/ig-reel-delayed-video-notice/`, { dryRun: true, label: 'ig-reel-delayed-video-notice', reel: true, flowTimeouts: { ...timeouts, optional: 100, upload: 2_000 } });
    check(r.result?.status === 'dry-run', `a delayed Reel notice is dismissed while waiting for preview (${r.error?.message || 'ok'})`);
    check(state.igReels.length === 1, 'the delayed-notice dry run does not publish a Reel');

    r = await run('instagram', `${base}/ig-reel-direct/`, { dryRun: true, label: 'ig-reel-direct', reel: true });
    check(r.result?.status === 'dry-run', `a Reel layout with a direct upload dialog remains supported (${r.error?.message || 'ok'})`);

    railClicks = state.igRailPostClicks;
    r = await run('instagram', `${base}/ig-rail-post-reel/`, { dryRun: true, label: 'ig-rail-post-reel', reel: true });
    check(r.result?.status === 'dry-run', `a Reel opens from the rail's own Post entry without a menu (${r.error?.message || 'ok'})`);
    check(state.igRailPostClicks === railClicks + 1, `the rail Post entry is clicked exactly once for a Reel (${state.igRailPostClicks - railClicks})`);

    r = await run('instagram', `${base}/ig-reel-slow-preview/`, { dryRun: true, label: 'ig-reel-slow-preview', reel: true, flowTimeouts: { ...timeouts, ui: 50, upload: 1_000 } });
    check(r.result?.status === 'dry-run', `a delayed Reel preview uses the bounded upload wait (${r.error?.message || 'ok'})`);

    r = await run('instagram', `${base}/ig-delayed-upload/`, { dryRun: true, label: 'ig-delayed-upload', flowTimeouts: { ...timeouts, ui: 50, dialogLoading: 1_500 } });
    check(r.result?.status === 'dry-run', `an Instagram upload waits for a dialog spinner before looking for the file input (${r.error?.message || 'ok'})`);

    r = await run('instagram', `${base}/ig-stuck-upload/`, { dryRun: true, label: 'ig-stuck-upload', flowTimeouts: { ...timeouts, ui: 50, dialogLoading: 100 } });
    check(r.error?.errorClass === 'ui-loading-timeout' && r.error?.step === 'upload', 'a dialog that never leaves loading is retryable ui-loading-timeout');

    for (const [locale, pathName] of [['German', 'ig-reel-de'], ['French', 'ig-reel-fr']]) {
      r = await run('instagram', `${base}/${pathName}/`, { dryRun: false, label: `ig-reel-${pathName}`, reel: true });
      check(r.result?.status === 'published', `${locale} Reel confirmation is accepted (${r.result?.evidence || r.error?.message})`);
    }

    r = await run('instagram', `${base}/ig-silent/`, { dryRun: false, label: 'ig-silent' });
    check(r.error instanceof RobotError && r.error.errorClass === 'confirmation-missing' && r.error.pressed === true, 'a press without confirmation is confirmation-missing, pressed');

    const sharesBeforeChallenge = state.igShares.length;
    r = await run('instagram', `${base}/ig-challenge-after-share/`, { dryRun: false, label: 'ig-challenge-after' });
    check(state.igShares.length === sharesBeforeChallenge + 1, 'the share reached the platform before the challenge');
    check(r.error?.errorClass === 'challenge' && r.error.pressed === true, `a challenge after the press stays a challenge, pressed (${r.error?.errorClass}, pressed=${r.error?.pressed})`);

    const before = state.igShares.length;
    r = await run('instagram', `${base}/ig-logged-out/`, { dryRun: false, label: 'ig-login' });
    check(r.error?.errorClass === 'login-required', 'a login wall is login-required');
    check(state.igShares.length === before, 'nothing shared from a login wall');

    console.log('TikTok (en)');
    r = await run('tiktok', `${base}/tiktokstudio/upload`, { dryRun: true, label: 'tt-dry' });
    check(r.result?.status === 'dry-run', `dry run waits for the Post button to enable and stops (${r.error?.message || 'ok'})`);
    check(existsSync(path.join(r.dir, 'ready-to-publish.png')), 'dry run leaves a screenshot of the ready post');
    check(state.ttPosts.length === 0, 'dry run posts nothing');

    r = await run('tiktok', `${base}/tt-shell-retry/tiktokstudio/upload`, { dryRun: true, label: 'tt-shell-retry' });
    check(r.result?.status === 'dry-run', `an SSR-only upload shell is recovered with one bounded reload (${r.error?.message || 'ok'})`);
    check(state.ttPosts.length === 0, 'the shell-retry dry run posts nothing');

    r = await run('tiktok', `${base}/tt-studio-upload/tiktokstudio/upload`, { dryRun: true, label: 'tt-studio-upload' });
    check(r.result?.status === 'dry-run', `the caption is written after the upload card says uploaded (${r.error?.message || 'ok'})`);
    check(normalized(await tab.locator('#caption').innerText()) === normalized(CAPTION), 'the file name TikTok writes during the upload is not left in front of the caption');
    check(state.ttPosts.length === 0, 'the upload-card dry run posts nothing');

    r = await run('tiktok', `${base}/tt-private/tiktokstudio/upload`, { dryRun: true, label: 'tt-private' });
    check(r.result?.status === 'dry-run', `a remembered private audience is switched to public before publishing (${r.error?.message || 'ok'})`);
    check(await tab.locator('#visibility-value').innerText() === 'Tutti', 'the visibility guard selects the public audience');
    check(state.ttPosts.length === 0, 'the visibility dry run posts nothing');

    r = await run('tiktok', `${base}/tt-wrong-account/tiktokstudio/upload`, { dryRun: true, label: 'tt-wrong-account' });
    check(r.error?.errorClass === 'account-mismatch' && r.error?.step === 'account', 'the TikTok flow refuses a different authenticated account before upload');
    check(state.ttPosts.length === 0, 'the wrong-account guard posts nothing');

    r = await run('tiktok', `${base}/tt-cookie-config-no-action/tiktokstudio/upload`, { dryRun: true, label: 'tt-cookie-config-no-action' });
    check(r.result?.status === 'dry-run', `a non-actionable cookie config does not block upload (${r.error?.message || 'ok'})`);

    r = await run('tiktok', `${base}/tt-unsaved-draft/tiktokstudio/upload`, { dryRun: true, label: 'tt-unsaved-draft' });
    check(r.result?.status === 'dry-run', `an abandoned TikTok draft is discarded before the queued video is uploaded (${r.error?.message || 'ok'})`);

    r = await run('tiktok', `${base}/tiktokstudio/upload`, { dryRun: false, label: 'tt-publish' });
    check(r.result?.status === 'published', `publish returns with the redirect to the content page (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.length === 1 && !state.ttPosts[0].caption.includes('slide-1.jpg'), 'the pre-filled file name was replaced by the caption');
    check(normalized(state.ttPosts[0].caption) === normalized(CAPTION) && state.ttPosts[0].files === videoFiles.length, 'the exact caption, including hashtags, and video reached the platform');
    check(state.ttPosts[0].visibility === 'Tutti', 'published TikTok content is sent with the public audience');

    r = await run('tiktok', `${base}/tt-music/tiktokstudio/upload`, { dryRun: false, label: 'tt-music', musicVariant: 'treatment' });
    check(r.result?.status === 'published' && r.result.music?.variant === 'treatment', `the treatment selects and saves a native TikTok sound (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.at(-1).musicAction === 'added' && /Trend sound Ticino/.test(state.ttPosts.at(-1).musicLabel), 'the selected native sound reaches the fake platform');

    r = await run('tiktok', `${base}/tt-captcha/tiktokstudio/upload`, { dryRun: false, label: 'tt-captcha' });
    check(r.error?.errorClass === 'challenge', 'a captcha is a challenge');
    r = await run('tiktok', `${base}/tt-video-only/tiktokstudio/upload`, { dryRun: false, label: 'tt-video' });
    check(r.result?.status === 'published', 'the video-only upload field accepts the MP4');
    check(state.ttPosts.length === 3, 'only the captcha was skipped');
    r = await run('tiktok', `${base}/tt-captcha-after-post/tiktokstudio/upload`, { dryRun: false, label: 'tt-captcha-after' });
    check(state.ttPosts.length === 4, 'the post reached the platform before the captcha');
    check(r.error?.errorClass === 'challenge' && r.error.pressed === true, `a captcha after the press stays a challenge, pressed (${r.error?.errorClass}, pressed=${r.error?.pressed})`);
    r = await run('tiktok', `${base}/tt-silent/tiktokstudio/upload`, { dryRun: false, label: 'tt-silent' });
    check(state.ttPosts.length === 5, 'the silent page sent the post (200, no redirect)');
    check(r.result?.status !== 'published' && r.error?.errorClass === 'confirmation-missing' && r.error.pressed === true,
      `the persistent "Manage your posts" navigation is no confirmation: confirmation-missing, pressed (${r.result?.status || r.error?.errorClass}, pressed=${r.error?.pressed})`);
    r = await run('tiktok', `${base}/tt-toast/tiktokstudio/upload`, { dryRun: false, label: 'tt-toast' });
    check(r.result?.status === 'published' && /has been published/i.test(r.result.evidence), `the success toast confirms without a redirect (${r.result?.evidence || r.error?.message})`);

    r = await run('tiktok', `${base}/tt-stale-toast/tiktokstudio/upload`, { dryRun: false, label: 'tt-stale-toast' });
    check(r.result?.status === 'published' && /has been published/i.test(r.result.evidence), `a visible success toast is found after a stale hidden alert (${r.result?.evidence || r.error?.message})`);

    r = await run('tiktok', `${base}/tt-upload-modal/tiktokstudio/upload`, { dryRun: false, label: 'tt-upload-modal' });
    check(r.result?.status === 'published' && /Il video è stato caricato/i.test(r.result.evidence), `the upload confirmation dialog confirms without a redirect or toast (${r.result?.evidence || r.error?.message})`);

    r = await run('tiktok', `${base}/tt-late-cookie/tiktokstudio/upload`, { dryRun: false, label: 'tt-late-cookie' });
    check(r.result?.status === 'published', `a cookie banner shown at publish is dismissed and the retry publishes (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.at(-1).cookieShownByHover === true && state.ttPosts.at(-1).cookieAction === 'decline' && state.ttPosts.at(-1).cookieAcceptClicks === 0, 'the late banner used only the optional-cookie rejection, never the accept-all action');

    r = await run('tiktok', `${base}/tt-zero-size-cookie/tiktokstudio/upload`, { dryRun: false, label: 'tt-zero-size-cookie' });
    check(r.result?.status === 'published', `a zero-size cookie host with visible fixed shadow content is dismissed and the retry publishes (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.at(-1).cookieAction === 'decline' && state.ttPosts.at(-1).cookieAcceptClicks === 0, 'the zero-size cookie host uses only the exact optional-cookie rejection, never the accept-all action');

    r = await run('tiktok', `${base}/tt-delayed-cookie/tiktokstudio/upload`, { dryRun: false, label: 'tt-delayed-cookie' });
    check(r.result?.status === 'published', `a not-yet-defined cookie host is waited for and dismissed (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.at(-1).cookieAction === 'decline' && state.ttPosts.at(-1).cookieAcceptClicks === 0, 'the delayed cookie host uses only the optional-cookie rejection');

    const beforeClosedCookie = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-closed-cookie/tiktokstudio/upload`, { dryRun: false, label: 'tt-closed-cookie' });
    check(r.error?.errorClass === 'cookie-banner-unreachable' && /shadow root closed/i.test(r.error.message) && /VNC/i.test(r.error.message), 'a closed cookie shadow root fails closed with the VNC manual action');
    check(r.error?.pressed === false, 'an intercepted publish click records pressed=false');
    check(state.ttPosts.length === beforeClosedCookie, 'the closed cookie banner never posted');
    const closedCookieDiagnostic = JSON.parse(readFileSync(path.join(r.dir, 'cookie-banner-unreachable.json'), 'utf8'));
    check(closedCookieDiagnostic.shadowRootMode === 'closed-or-not-ready' && closedCookieDiagnostic.cookieBannerState === 'defined-closed', 'the closed cookie diagnostic records the observed defined-closed state');

    const beforeOptionalCookie = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-optional-cookie-intercept/tiktokstudio/upload`, { dryRun: false, label: 'tt-optional-cookie-intercept' });
    check(r.error?.errorClass === 'cookie-banner-unreachable' && r.error?.step === 'publish', 'an unreachable cookie banner intercepted Post now and propagated its fail-closed error');
    check(state.ttPosts.length === beforeOptionalCookie, 'the intercepted optional Post now click never entered confirmation');

    const beforeUnknownAtPublish = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-unknown-publish/tiktokstudio/upload`, { dryRun: false, label: 'tt-unknown-publish' });
    check(r.error?.errorClass === 'interstitial-unknown' && r.error?.step === 'publish', 'an unknown overlay at the publish click remains interstitial-unknown');
    check(state.ttPosts.length === beforeUnknownAtPublish && existsSync(path.join(r.dir, 'interstitial-unknown.png')), 'the unknown publish overlay never posted and left a diagnostic');

    const beforeInterstitials = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-interstitials/tiktokstudio/upload`, { dryRun: false, label: 'tt-interstitials' });
    check(r.result?.status === 'published', `known interstitials are dismissed before caption and publish (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.length === beforeInterstitials + 1, 'the known-interstitial post reached the fake platform');
    check(normalized(state.ttPosts.at(-1).caption) === normalized(CAPTION), 'the pre-filled TikTok caption was replaced exactly, hashtags included');
    check(state.ttPosts.at(-1).contentAction === 'cancel' && state.ttPosts.at(-1).cookieAction === 'decline', 'known interstitials used only safe actions');

    const unknownStarted = Date.now();
    r = await run('tiktok', `${base}/tt-unknown/tiktokstudio/upload`, { dryRun: false, label: 'tt-unknown' });
    const unknownElapsed = Date.now() - unknownStarted;
    check(r.error?.errorClass === 'interstitial-unknown' && r.error?.step === 'publish', `an unknown overlay fails closed at the publish control (${r.error?.errorClass || r.error?.message})`);
    check(unknownElapsed < 10_000, `the unknown overlay fails closed without the long click timeout (${unknownElapsed}ms)`);
    check(state.ttPosts.length === beforeInterstitials + 1, 'the unknown-overlay scenario never posted');
    check(existsSync(path.join(r.dir, 'interstitial-unknown.png')), 'the unknown overlay leaves a dedicated screenshot');

    console.log('Explainer video: AI-generated label');
    const beforeAi = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-ai-visible/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-visible', creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'on' && /ai-label=on/.test(r.result.evidence), `the explainer turns the TikTok AI label on and records it (${r.result?.evidence || r.error?.message})`);
    check(state.ttPosts.length === beforeAi + 1 && state.ttPosts.at(-1).aiLabel === 'on', 'the post reaches TikTok with the label on');
    check(!/native-sound=(?!control)/.test(r.result.evidence), 'a spoken explainer never gets a trending sound');

    r = await run('tiktok', `${base}/tt-ai-show-more/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-show-more', creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'published' && r.result.captions === 'absent' && state.ttPosts.at(-1).aiLabel === 'on', `the label behind «Mostra altro» is found and switched on (${r.result?.evidence || r.error?.message})`);

    r = await run('tiktok', `${base}/tt-ai-confirm/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-confirm', creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'on' && state.ttPosts.at(-1).aiLabel === 'on', `the TikTok «Attiva» confirmation of the label is accepted (${r.result?.evidence || r.error?.message})`);

    r = await run('tiktok', `${base}/tt-ai-already-on/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-already-on', creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'already-on' && state.ttPosts.at(-1).aiLabel === 'on', 'a label that is already on is left on, not toggled off');

    r = await run('tiktok', `${base}/tt-ai-visible/tiktokstudio/upload`, { dryRun: true, label: 'tt-ai-dry', creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'dry-run' && r.result.aiLabel === 'on' && r.result.captions === 'on', 'a dry run exercises both the AI label and automatic captions');

    r = await run('tiktok', `${base}/tt-ai-visible/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-mode-off', creativeVariant: 'explainer-v1', aiLabelMode: 'off' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'not-required' && state.ttPosts.at(-1).aiLabel === 'off', 'TikTok mode off leaves the AI switch untouched');

    const beforeNoLabelVideo = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-ai-visible/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-not-explainer', creativeVariant: 'answer-voice-v1' });
    check(r.result?.status === 'published' && r.result.aiLabel === undefined && state.ttPosts.at(-1).aiLabel === 'off', 'only explainer entries touch the AI label');
    check(state.ttPosts.length === beforeNoLabelVideo + 1, 'the other creative still publishes as before');

    const beforeMissing = state.ttPosts.length;
    r = await run('tiktok', `${base}/tt-ai-missing/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-missing', creativeVariant: 'explainer-v1', flowTimeouts: { ...timeouts, optional: 150, ui: 1_500 } });
    check(r.error?.errorClass === 'ai-label-missing' && r.error?.step === 'ai-label' && r.error?.pressed === false, `a missing TikTok label fails closed before the press (${r.error?.errorClass || r.result?.status})`);
    check(state.ttPosts.length === beforeMissing && existsSync(path.join(r.dir, 'ai-label-missing.png')), 'nothing was published and the diagnosis has a screenshot');

    r = await run('tiktok', `${base}/tt-ai-stuck/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-stuck', creativeVariant: 'explainer-v1', flowTimeouts: { ...timeouts, optional: 150, ui: 1_500 } });
    check(r.error?.errorClass === 'ai-label-missing' && state.ttPosts.length === beforeMissing, 'a switch that never turns on also stops before the press');

    r = await run('tiktok', `${base}/tt-ai-missing/tiktokstudio/upload`, { dryRun: false, label: 'tt-ai-optional', creativeVariant: 'explainer-v1', aiLabelRequired: false, flowTimeouts: { ...timeouts, optional: 150, ui: 1_500 } });
    check(r.result?.status === 'published' && r.result.aiLabel === 'missing' && /ai-label=missing/.test(r.result.evidence), 'with the owner knob off, the gap is published AND recorded as ai-label=missing');

    r = await run('instagram', `${base}/ig-reel-ai/`, { dryRun: false, label: 'ig-reel-ai', reel: true, creativeVariant: 'explainer-v1' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'on' && state.igReels.at(-1).aiLabel === 'true', `the Instagram AI label under «Impostazioni avanzate» is switched on (${r.result?.evidence || r.error?.message})`);

    r = await run('instagram', `${base}/ig-reel/`, { dryRun: false, label: 'ig-reel-no-ai-control', reel: true, creativeVariant: 'explainer-v1', flowTimeouts: { ...timeouts, optional: 150, ui: 1_500 } });
    check(r.result?.status === 'published' && r.result.aiLabel === 'missing', 'Instagram without an AI-label control still publishes (not required there) and records the gap');

    r = await run('instagram', `${base}/ig-reel/`, { dryRun: false, label: 'ig-reel-no-ai-required', reel: true, creativeVariant: 'explainer-v1', aiLabelRequired: true, flowTimeouts: { ...timeouts, optional: 150, ui: 1_500 } });
    check(r.error?.errorClass === 'ai-label-missing', 'with the knob set to required, Instagram stops too');

    r = await run('instagram', `${base}/ig-reel-ai/`, { dryRun: false, label: 'ig-ai-mode-off', reel: true, creativeVariant: 'explainer-v1', aiLabelMode: 'off' });
    check(r.result?.status === 'published' && r.result.aiLabel === 'not-required' && state.igReels.at(-1).aiLabel === 'false', 'Instagram mode off leaves the AI switch untouched');

    console.log('runRobot, persistent profile');
    const entry = buildQueueEntry({
      channel: 'instagram', kind: 'article', day: '2026-10-03', caption: CAPTION,
      imageUrls: ['https://cdn.frontaliereticino.ch/images/social/instagram/article-2026-10-03-0.jpg'],
      ledgerEntries: [{ id: 'uno', kind: 'article', url: 'https://frontaliereticino.ch/x/', day: '2026-10-03', views: 10 }],
    });
    let journal = emptyJournal();
    const dispatched = [];
    const robot = (cliMode, rcMode, startUrl) => runRobot({
      cliMode, rcMode, platforms: ['instagram'], sleep: async () => {},
      socialPublishAccountId: 'instagram-e2e-account',
      socialPublishRepoRoot: work,
      socialPublishReservations: {
        reserveBatch: async ({ reservations }) => reservations.map(({ key }) => ({ key, allowed: true })),
        markPublished: async () => true,
        release: async () => true,
      },
      reader: {
        readQueue: () => ({ pending: [entry] }),
        readLedger: () => parseLedger('{"schemaVersion":1,"posted":[]}'),
      },
      journalStore: { load: () => journal, save: (j) => { journal = j; } },
      fetchImages: async () => files,
      diagnosticsFor: () => path.join(work, 'diagnostics', `robot-${cliMode}-${rcMode}`),
      publishWith: (channel, e, f, { dryRun, human: h, diagnosticsDir }) => FLOWS[channel]({ page: tab, files: f, caption: e.caption, dryRun, human: h, timeouts, startUrl, snap: (n) => captureDiagnostics(tab, diagnosticsDir, n) }),
      dispatchConfirm: async (args) => { dispatched.push({ ...args, sharesAtDispatch: state.igShares.length }); return { ok: true }; },
      reportIssue: async () => { throw new Error('no issue expected'); },
      log: { log: () => {}, warn: () => {}, error: console.error },
    });
    const tabsBefore = context.pages().length;
    const postsBeforeRetry = state.ttPosts.length;
    const openedTabs = [];
    const recordTab = (opened) => openedTabs.push(opened);
    context.on('page', recordTab);
    const originalGoto = tab.goto;
    let timedOutNavigations = 0;
    tab.goto = async (url, options) => {
      if (url === 'about:blank') return originalGoto.call(tab, url, options);
      timedOutNavigations += 1;
      throw Object.assign(new Error('simulated pre-upload navigation timeout'), { name: 'TimeoutError' });
    };
    try {
      r = await run('tiktok', `${base}/tt-retry-open/tiktokstudio/upload`, {
        dryRun: true, label: 'tt-retry-open',
      });
    } finally {
      tab.goto = originalGoto;
      context.off('page', recordTab);
    }
    check(r.result?.status === 'dry-run' && timedOutNavigations === 1
      && state.ttOpenAttempts === 1 && state.ttPosts.length === postsBeforeRetry,
    `TikTok retries one pre-upload timeout on a new tab without posting (${r.error?.message || 'ok'})`);
    check(openedTabs.length === 1 && openedTabs[0] !== tab && openedTabs[0].isClosed() && context.pages().length === tabsBefore, 'one distinct retry tab opened and closed');

    const shares = state.igShares.length;
    let out = await robot('publish', 'dry', `${base}/ig/`);
    check(out.dryRun && out.results[0].outcome === 'dry-run' && dispatched.length === 0 && state.igShares.length === shares, '--publish with Remote Config "dry" stays a dry run');
    out = await robot('publish', 'live', `${base}/ig/`);
    check(out.results[0].outcome === 'published' && dispatched.length === 1, 'live publish dispatches one confirmation');
    check(journal.attempts.find((row) => row.outcome === 'published')?.mediaId === '111', 'the journal persists the confirmed native media ID');
    check(dispatched[0].sharesAtDispatch === shares + 1 && dispatched[0].queueId === entry.id, 'the dispatch follows the confirmed share of that entry');
    out = await robot('publish', 'live', `${base}/ig/`);
    check(out.results[0].outcome === 'empty' && state.igShares.length === shares + 1, 'the same entry is never pressed twice');

    await runStoryScenarios({ tab, base, state, work, files: videoFiles, human, timeouts, check });

    console.log('\n✅ social robot e2e: all scenarios passed');
  } finally {
    await context.close().catch(() => {});
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`❌ ${err.stack || err.message}`);
  process.exit(1);
});
