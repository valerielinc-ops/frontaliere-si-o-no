/**
 * Look-alike Meta Business Suite pages and scenarios for the Instagram Story
 * flow (lib/instagram-story.mjs). Used by robot-e2e.mjs: no network, no account.
 *
 * The pages copy what the survey of the real composer found on 2026-12-17
 * (English interface): «Create story», «Add photo/video» opening a file chooser
 * that accepts `video/*`, «Share to» with the Facebook Page AND the Instagram
 * account both ticked at first, a menu «Post to Facebook and Instagram» with one
 * row per account, «Processing media», the «1080×1920» media card, «Video is too
 * long», a «Share» button, and `latest/posts/active_stories` with its empty
 * state. The Italian variant uses the strings the flow guesses for the Italian
 * UI. Variants, selected by the query string of the composer URL:
 *   confirm=toast|list|both|none   what the page shows after «Share»
 *   (always)                       while the Page is ticked the video is «too long» (Facebook's 30 s), as on the real page
 *   long=1                         the video is refused («too long») even for Instagram only
 *   sticky=1                       the Page row cannot be unticked
 *   reel=on                        the «share as a Facebook reel» switch is on, and a click turns it off
 *   reel=stuck                     it is on and a click does not change it
 *   reel=absent                    there is no such switch on the page
 *   reel=late                      the switch appears 1.2 s after the page loaded (off)
 *   reel=unreadable                the switch exists but says nothing about whether it is on (no checked, no aria-checked)
 *   reel=mixed                     the switch says aria-checked="mixed"
 *   reel=throws                    reading the controls of the page raises an error
 *   home=announce                  the page «Cancel» lands on shows an announcement with a «Leave» button
 *   dialog=unknown                 a dialog the robot does not know, on load
 *   discard=dialog|unknown         «Cancel» asks something (known / unknown)
 *   login=1                        a redirect to the login page
 *   lang=it                        Italian strings
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { instagramStoryFlow } from './lib/instagram-story.mjs';
import { emptyJournal } from './lib/cadence.mjs';
import { captureDiagnostics, stepTracker } from './lib/flows.mjs';
import { runRobot } from './lib/robot.mjs';
import { buildExplainerQueueEntry } from '../lib/social-explainer-publish.mjs';
import { parseLedger } from '../lib/social-publish-queue.mjs';

const STRINGS = {
  en: {
    heading: 'Create story', add: 'Add photo/video', shareTo: 'Share to', menu: 'Post to Facebook and Instagram', share: 'Share', cancel: 'Cancel',
    processing: 'Processing media', tooLong: 'Video is too long', toast: 'Your story was shared to Instagram.', discard: 'Discard', keep: 'Keep editing',
    and: 'and', fbTab: 'Facebook story', igTab: 'Instagram story', empty: 'No activity during this date range', discardTitle: 'Discard this story?',
  },
  it: {
    heading: 'Crea storia', add: 'Aggiungi foto/video', shareTo: 'Condividi su', menu: 'Pubblica su Facebook e Instagram', share: 'Condividi', cancel: 'Annulla',
    processing: 'Elaborazione del file', tooLong: 'Il video è troppo lungo', toast: 'La tua storia è stata condivisa su Instagram.', discard: 'Scarta', keep: 'Continua a modificare',
    and: 'e', fbTab: 'Storia di Facebook', igTab: 'Storia di Instagram', empty: 'Nessuna attività nel periodo selezionato', discardTitle: 'Scartare questa storia?',
  },
};

const shell = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0;font:14px sans-serif}.abs{position:absolute}</style></head><body>${body}<script>${script}</script></body></html>`;

export function storyState() {
  return { shares: [], cancels: 0, discards: 0, accepts: 0, composerLoads: 0, stories: [], nextId: 1, reelChanges: [] };
}

function composerPage(query) {
  const t = STRINGS[query.get('lang') === 'it' ? 'it' : 'en'];
  const cfg = {
    confirm: query.get('confirm') || 'toast',
    long: query.get('long') === '1',
    sticky: query.get('sticky') === '1',
    discard: query.get('discard') || '',
    dialog: query.get('dialog') || '',
    reel: query.get('reel') || '',
    home: query.get('home') === 'announce',
    t,
  };
  const dialog = cfg.dialog === 'unknown'
    ? '<div role="dialog" class="abs" style="left:300px;top:200px;width:400px;background:#fff;border:1px solid #888;z-index:9"><p>We updated our terms</p><button id="accept">Accept</button></div>'
    : '';
  return shell('Business Suite', `
<h1 class="abs" style="left:24px;top:8px;margin:0">${t.heading}</h1>
<button id="add" class="abs" style="left:24px;top:56px">${t.add}</button>
<input id="file" type="file" multiple accept=".jpg,.png,.jpeg,.bmp,.tif,.tiff,video/*" hidden>
<div id="status" class="abs" style="left:24px;top:100px"></div>
<div id="card" class="abs" style="left:24px;top:130px" hidden>1080×1920</div>
<div id="err" class="abs" style="left:24px;top:160px" hidden>${t.tooLong}</div>
<div class="abs" style="left:24px;top:200px">${t.shareTo}</div>
<div id="trigger" role="button" tabindex="0" class="abs" style="left:24px;top:226px"></div>
<div id="menu" class="abs" style="left:24px;top:260px;width:300px;background:#fff;border:1px solid #ccc" hidden>
  <div>${t.menu}</div>
  <div id="row-page" role="menuitemcheckbox" aria-checked="true" style="margin-top:12px"><span>Frontaliere Ticino</span></div>
  <div id="row-ig" role="menuitemcheckbox" aria-checked="true" style="margin-top:12px"><span>frontaliereticino</span></div>
</div>
<div class="abs" style="left:900px;top:100px"><div id="tab-fb">${t.fbTab}</div><div id="tab-ig">${t.igTab}</div><div>Frontaliere Ticino</div></div>
<button id="share" class="abs" style="left:700px;top:600px" disabled>${t.share}</button>
<button id="cancel" class="abs" style="left:600px;top:600px">${t.cancel}</button>
<div id="reel-box" class="abs" style="left:24px;top:420px"></div>
<div id="toasts" class="abs" style="left:24px;top:640px"></div>
${dialog}
<div id="dlg" role="dialog" class="abs" style="left:300px;top:300px;background:#fff;border:1px solid #888;z-index:9" hidden></div>
`, `
const cfg = ${JSON.stringify(cfg)}; const t = cfg.t;
const $ = (id) => document.getElementById(id);
let page = true, ig = true, ready = false, shared = false;
const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body || {}) });
const render = () => {
  // separate nodes and zero-width spaces, as in the real trigger
  const span = (text) => '<span>' + text + '</span>';
  $('trigger').innerHTML = (page && ig ? span('Frontaliere Ticino') + ' ' + span(t.and) + ' ' + span('frontaliereticino') : (ig ? span('frontaliereticino') : (page ? span('Frontaliere Ticino') : ''))) + '<span>\u200b</span>';
  $('row-page').setAttribute('aria-checked', String(page)); $('row-ig').setAttribute('aria-checked', String(ig));
  $('tab-fb').hidden = !page;
  $('err').hidden = !(ready && (cfg.long || page));
  $('share').disabled = !(ready && !cfg.long && !page && ig) || shared;
};
$('add').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => {
  $('status').textContent = t.processing;
  setTimeout(() => { $('status').textContent = ''; $('card').hidden = false; ready = true; render(); }, 300);
});
$('trigger').addEventListener('click', () => { $('menu').hidden = !$('menu').hidden; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('menu').hidden = true; });
$('row-page').addEventListener('click', () => { if (!cfg.sticky) page = !page; render(); });
$('row-ig').addEventListener('click', () => { ig = !ig; render(); });
const dialog = (title, buttons) => { const d = $('dlg'); d.innerHTML = '<p>' + title + '</p>' + buttons.map(([id, label]) => '<button id="' + id + '">' + label + '</button>').join(''); d.hidden = false; };
$('cancel').addEventListener('click', () => {
  if (cfg.discard === 'dialog') {
    dialog(t.discardTitle, [['d-discard', t.discard], ['d-keep', t.keep]]);
    $('d-discard').addEventListener('click', async () => { await post('/api/bs/discard'); $('dlg').hidden = true; location.href = '/bs/latest/home'; });
    $('d-keep').addEventListener('click', () => { $('dlg').hidden = true; });
  } else if (cfg.discard === 'unknown') {
    dialog('Something unrelated', [['d-maybe', 'Maybe']]);
  } else { post('/api/bs/cancel').then(() => { location.href = '/bs/latest/home' + (cfg.home ? '?announce=1' : ''); }); }
});
if ($('accept')) $('accept').addEventListener('click', () => post('/api/bs/accept'));
$('share').addEventListener('click', async () => {
  shared = true; render();
  await post('/api/bs/share', { pageSelected: page, igSelected: ig, confirm: cfg.confirm, reelOn: !!($('reel') && $('reel').checked) });
  if (cfg.confirm === 'toast' || cfg.confirm === 'both') {
    const el = document.createElement('div'); el.setAttribute('role', 'alert'); el.textContent = t.toast; $('toasts').appendChild(el);
  }
});
// the «share as a Facebook reel» switch, as the real page has it: an input[type=checkbox][role=switch] labelled by aria-label
const LABEL = 'Allow your story to be shared as a reel to Facebook';
const mountReel = () => {
  const box = $('reel-box');
  if (cfg.reel === 'unreadable' || cfg.reel === 'mixed') {
    box.innerHTML = '<span>' + LABEL + '</span><div id="reel" role="switch" aria-label="' + LABEL + '"' + (cfg.reel === 'mixed' ? ' aria-checked="mixed"' : '') + '>switch</div>';
    return;
  }
  box.innerHTML = '<span>' + LABEL + '</span><input id="reel" type="checkbox" role="switch" aria-label="' + LABEL + '">';
  const reel = $('reel');
  if (cfg.reel === 'on' || cfg.reel === 'stuck') reel.checked = true;
  if (cfg.reel === 'stuck') reel.addEventListener('click', (e) => e.preventDefault());
  reel.addEventListener('change', () => post('/api/bs/reel', { checked: reel.checked }));
};
if (cfg.reel === 'late') setTimeout(mountReel, 1200); else if (cfg.reel !== 'absent') mountReel();
if (cfg.reel === 'throws') {
  const query = Document.prototype.querySelectorAll;
  Document.prototype.querySelectorAll = function (selector) {
    if (String(selector).includes('role="switch"')) throw new Error('the page refuses to list its controls');
    return query.call(this, selector);
  };
}
render();
`);
}

function activeStoriesPage(state, query) {
  const t = STRINGS[query.get('lang') === 'it' ? 'it' : 'en'];
  const rows = state.stories.map((id) => `<div aria-label="Select item with ID ${id}" role="checkbox"></div>`).join('');
  return shell('Active stories', state.stories.length ? `<h1>Stories</h1>${rows}` : `<h1>Stories</h1><p>${t.empty}</p>`);
}

/** @returns {boolean} whether the request was one of the Business Suite pages */
export function storyRoute(url, send, state) {
  const prefix = '/bs';
  if (!url.pathname.startsWith(`${prefix}/`)) return false;
  const route = url.pathname.slice(prefix.length);
  if (route === '/latest/story_composer/') {
    state.composerLoads += 1;
    if (url.searchParams.get('login') === '1') return send(302, '', 'text/plain', { location: '/bs/login/' }), true;
    if (url.searchParams.get('checkpoint') === '1') return send(302, '', 'text/plain', { location: '/bs/checkpoint/' }), true;
    return send(200, composerPage(url.searchParams)), true;
  }
  if (route === '/latest/posts/active_stories') return send(200, activeStoriesPage(state, url.searchParams)), true;
  if (route === '/latest/home') {
    // Cancel lands here; an announcement on this page has a button that looks like a discard, and must stay untouched
    return send(200, shell('Business Suite', url.searchParams.get('announce') ? '<div role="dialog"><p>What is new in Business Suite</p><button id="leave" onclick="fetch(\'/api/bs/home-leave\',{method:\'POST\',body:\'{}\'})">Leave</button></div>' : '<h1>Home</h1>')), true;
  }
  if (route === '/login/') return send(200, shell('Log in to Facebook', '<form><input name="email"><input name="pass" type="password"><button>Log in</button></form>')), true;
  if (route === '/checkpoint/') return send(200, shell('Security check', '<h1>Confirm it\'s you</h1>')), true;
  return false;
}

/** The POST side of the fake: records what the page sent, and adds a story when the variant says it is listed. */
export function storyPost(pathname, data, state) {
  if (pathname === '/api/bs/share') {
    state.shares.push(data);
    if (data.confirm === 'list' || data.confirm === 'both') state.stories.push(`s${state.nextId++}`);
  }
  if (pathname === '/api/bs/reel') state.reelChanges.push(data.checked === true);
  if (pathname === '/api/bs/cancel') state.cancels += 1;
  if (pathname === '/api/bs/discard') state.discards += 1;
  if (pathname === '/api/bs/accept') state.accepts += 1;
  if (pathname === '/api/bs/home-leave') state.homeLeaves = (state.homeLeaves || 0) + 1;
}

const VIDEO = { url: 'https://cdn.frontaliereticino.ch/images/social/video/reel-2026-12-18.mp4', bytes: 8, sha256: 'a'.repeat(64), durationMs: 52_000, width: 1080, height: 1920 };

export async function runStoryScenarios({ tab, base, state, work, files, human, timeouts, check }) {
  const story = state.story;
  const t = { ...timeouts, share: 8_000, activeStories: 6_000, option: 3_000 };
  const url = (query = '') => `${base}/bs/latest/story_composer/${query ? `?${query}` : ''}`;
  const activeStoriesUrl = `${base}/bs/latest/posts/active_stories`;
  const run = async (label, { query = '', dryRun, aiLabelMode, video = { ...VIDEO, aiDisclosureInVideo: true } }) => {
    const dir = path.join(work, 'diagnostics', label);
    const step = stepTracker();
    const snap = (name) => captureDiagnostics(tab, dir, name, { channel: 'instagram-story', step: step.get() });
    try {
      return { result: await instagramStoryFlow({ page: tab, files, dryRun, human, snap, step, video, aiLabelMode, composerUrl: url(query), activeStoriesUrl, timeouts: t }), dir };
    } catch (err) {
      return { error: err, dir };
    }
  };

  console.log('Instagram Story, Business Suite (en)');
  let before = { shares: story.shares.length, loads: story.composerLoads };
  let r = await run('story-dry', { dryRun: true });
  check(r.result?.status === 'dry-run' && r.result.shareTo === 'frontaliereticino', `a dry run reaches «Share» with only the Instagram account selected (${r.result?.shareTo || r.error?.message})`);
  check(story.shares.length === before.shares && story.cancels === 1 && existsSync(path.join(r.dir, 'ready-to-publish.png')), 'a dry run presses nothing, leaves the composer with «Cancel» and saves the screenshot');

  r = await run('story-live-toast', { dryRun: false, query: 'confirm=toast' });
  check(r.result?.status === 'published' && /toast/.test(r.result.evidence), `a live story is confirmed by the toast (${r.result?.evidence || r.error?.message})`);
  check(story.shares.length === before.shares + 1 && story.shares.at(-1).pageSelected === false && story.shares.at(-1).igSelected === true, 'Share was pressed once, with the Facebook Page unticked');

  before = { shares: story.shares.length, stories: story.stories.length };
  r = await run('story-live-list', { dryRun: false, query: 'confirm=list' });
  check(r.result?.status === 'published' && /active_stories/.test(r.result.evidence) && story.stories.length === before.stories + 1, `without a toast, a new story in the active list is the proof (${r.result?.evidence || r.error?.message})`);

  check(r.result?.storyId === story.stories.at(-1), 'the new native Story ID is captured only from the active list');

  before = { shares: story.shares.length };
  r = await run('story-live-silent', { dryRun: false, query: 'confirm=none' });
  check(r.error?.errorClass === 'confirmation-missing' && r.error.pressed === true && story.shares.length === before.shares + 1, `a press with no toast and no new story is confirmation-missing with pressed=true (${r.error?.errorClass || r.result?.status})`);

  before = { shares: story.shares.length };
  r = await run('story-sticky-page', { dryRun: false, query: 'sticky=1' });
  check(r.error?.errorClass === 'story-selection' && r.error.pressed === false && story.shares.length === before.shares, `a Facebook Page that stays ticked stops before Share (${r.error?.errorClass || r.result?.status})`);

  r = await run('story-too-long', { dryRun: false, query: 'long=1' });
  check(r.error?.errorClass === 'story-too-long' && r.error.pressed === false && story.shares.length === before.shares, `«Video is too long» is a final, unpressed error (${r.error?.errorClass || r.result?.status})`);

  before = { loads: story.composerLoads };
  r = await run('story-no-ai-declaration', { dryRun: false, video: { ...VIDEO } });
  check(r.error?.errorClass === 'ai-disclosure-missing' && story.composerLoads === before.loads, 'a live story of a video without aiDisclosureInVideo is refused before the browser opens the composer');
  r = await run('story-no-ai-declaration-dry', { dryRun: true, video: { ...VIDEO } });
  check(r.result?.status === 'dry-run' && r.result.aiDisclosureInVideo === false, 'a dry run still rehearses it and reports aiDisclosureInVideo=false');

  r = await run('story-live-label-off', { dryRun: false, query: 'confirm=toast', video: { ...VIDEO }, aiLabelMode: 'off' });
  check(r.result?.status === 'published' && r.result.aiDisclosureInVideo === false, 'mode off permits a live story without an in-video disclosure');

  r = await run('story-too-long-record', { dryRun: false, video: { ...VIDEO, durationMs: 62_000, aiDisclosureInVideo: true } });
  check(r.error?.errorClass === 'story-too-long' && r.error.step === 'story-precheck', 'a record longer than 60 s is refused before the browser opens');

  r = await run('story-login', { dryRun: true, query: 'login=1' });
  check(r.error?.errorClass === 'login-required', `a login page is login-required (${r.error?.errorClass || r.result?.status})`);
  r = await run('story-checkpoint', { dryRun: true, query: 'checkpoint=1' });
  check(r.error?.errorClass === 'challenge', `a checkpoint is a challenge (${r.error?.errorClass || r.result?.status})`);

  // The «share as a Facebook reel» switch: three outcomes, and a read that fails is never «off».
  before = { shares: story.shares.length, changes: story.reelChanges.length };
  r = await run('story-facebook-reel-off', { dryRun: false, query: 'confirm=toast' });
  check(r.result?.status === 'published' && r.result.facebookReelOption === 'off' && story.reelChanges.length === before.changes && story.shares.at(-1).reelOn === false, `a switch that is off is left alone and the story goes out (${r.result?.facebookReelOption || r.error?.message})`);

  before = { shares: story.shares.length, changes: story.reelChanges.length };
  r = await run('story-facebook-reel-on', { dryRun: false, query: 'reel=on&confirm=toast' });
  check(r.result?.status === 'published' && r.result.facebookReelOption === 'turned-off' && story.reelChanges.slice(before.changes).join() === 'false' && story.shares.length === before.shares + 1 && story.shares.at(-1).reelOn === false, `a switch that is on is turned off, read again, and only then does Share go (${r.result?.facebookReelOption || r.error?.message})`);

  before = { shares: story.shares.length };
  r = await run('story-facebook-reel-late', { dryRun: true, query: 'reel=late' });
  check(r.result?.status === 'dry-run' && r.result.facebookReelOption === 'off', `a switch that renders a moment late is waited for (${r.result?.facebookReelOption || r.error?.message})`);

  const stops = [
    ['stuck', 'a switch that stays on after the click', /second read says "on"/],
    ['absent', 'a switch that is not on the page', /not on the composer/],
    ['unreadable', 'a switch that does not say whether it is on', /cannot be read/],
    ['mixed', 'a switch that says aria-checked="mixed"', /cannot be read/],
    ['throws', 'a page that refuses to be read', /cannot be read/],
  ];
  for (const [variant, what, message] of stops) {
    for (const dryRun of [false, true]) {
      before = { shares: story.shares.length, cancels: story.cancels };
      r = await run(`story-facebook-reel-${variant}${dryRun ? '-dry' : ''}`, { dryRun, query: `reel=${variant}` });
      check(
        r.error?.errorClass === 'story-facebook-option' && r.error.pressed === false && message.test(r.error.message)
          && story.shares.length === before.shares && story.cancels === before.cancels + 1 && /draft discarded/.test(r.error.message),
        `${what} stops ${dryRun ? 'a dry run' : 'a live story'} before Share, unpressed, with the draft discarded (${r.error?.errorClass || r.result?.status}: ${r.error?.message?.slice(0, 90)})`,
      );
    }
  }

  before = { accepts: story.accepts, shares: story.shares.length };
  r = await run('story-unknown-dialog', { dryRun: false, query: 'dialog=unknown' });
  check(r.error?.errorClass === 'interstitial-unknown' && story.accepts === before.accepts && story.shares.length === before.shares, 'an unknown dialog stops the flow and is never clicked');

  before = { discards: story.discards };
  r = await run('story-discard-dialog', { dryRun: true, query: 'discard=dialog' });
  check(r.result?.status === 'dry-run' && story.discards === before.discards + 1, 'a known discard confirmation after «Cancel» is answered with «Discard»');
  r = await run('story-discard-unknown', { dryRun: true, query: 'discard=unknown' });
  check(r.error?.errorClass === 'interstitial-unknown', 'an unknown question after «Cancel» stops the flow');

  before = { cancels: story.cancels };
  r = await run('story-cancel-lands-on-announcement', { dryRun: true, query: 'home=announce' });
  check(r.result?.status === 'dry-run' && /left the composer/.test(r.result.discarded) && !story.homeLeaves, `an announcement on the page «Cancel» lands on is never clicked (${r.result?.discarded || r.error?.message})`);

  console.log('Instagram Story, Business Suite (it)');
  before = { shares: story.shares.length };
  r = await run('story-it-dry', { dryRun: true, query: 'lang=it' });
  check(r.result?.status === 'dry-run' && r.result.shareTo === 'frontaliereticino', `the Italian composer is recognised too (${r.result?.shareTo || r.error?.message})`);
  r = await run('story-it-live', { dryRun: false, query: 'lang=it&confirm=toast' });
  check(r.result?.status === 'published' && story.shares.length === before.shares + 1, `an Italian toast confirms (${r.result?.evidence || r.error?.message})`);

  console.log('runRobot: post, then story in the same run');
  const entry = buildExplainerQueueEntry({
    channel: 'instagram', kind: 'article', day: '2026-12-18', caption: 'Spiegazione parlata',
    coverUrl: 'https://cdn.frontaliereticino.ch/images/social/video/article-2026-12-18.jpg',
    video: { ...VIDEO },
    trace: { aiDisclosureInVideo: true },
    ledgerEntries: [{ id: 'uno', kind: 'article', url: 'https://frontaliereticino.ch/x/', day: '2026-12-18' }],
    story: true,
  });
  let journal = emptyJournal();
  const dispatched = [];
  const robot = (storyQuery) => runRobot({
    cliMode: 'publish', rcMode: 'live', platforms: ['instagram'], storyMode: 'live', sleep: async () => {},
    socialPublishAccountId: 'instagram-e2e-account', socialPublishRepoRoot: work,
    socialPublishReservations: { reserveBatch: async ({ reservations }) => reservations.map(({ key }) => ({ key, allowed: true })), markPublished: async () => true, release: async () => true },
    reader: { readQueue: () => ({ pending: [entry] }), readLedger: () => parseLedger('{"schemaVersion":1,"posted":[]}') },
    journalStore: { load: () => journal, save: (j) => { journal = j; } },
    fetchImages: async () => files,
    diagnosticsFor: (channel) => path.join(work, 'diagnostics', `robot-${channel}-${storyQuery}`),
    publishWith: async (channel, e, f, { dryRun, human: h, diagnosticsDir, video }) => {
      const snap = (n) => captureDiagnostics(tab, diagnosticsDir, n);
      if (channel === 'instagram-story') return instagramStoryFlow({ page: tab, files: f, dryRun, human: h, snap, video, composerUrl: url(storyQuery), activeStoriesUrl, timeouts: t });
      return { status: 'published', evidence: 'Post condiviso' };
    },
    dispatchConfirm: async (args) => { dispatched.push(args); return { ok: true }; },
    reportIssue: async () => {},
    log: { log: () => {}, warn: () => {}, error: () => {} },
  });
  const sharesBefore = story.shares.length;
  const out = await robot('confirm=toast');
  check(out.results[0].outcome === 'published' && out.storyResults[0]?.outcome === 'published', `the Reel post and its story both come out in one run (${JSON.stringify(out.storyResults)})`);
  check(dispatched.length === 2 && dispatched[0].channel === 'instagram' && dispatched[1].channel === 'instagram-story' && story.shares.length === sharesBefore + 1, 'two confirmations are dispatched, the post first and the story on its own channel');
  check(journal.attempts.map((a) => a.channel).join() === 'instagram,instagram-story', 'the journal has its own row for the story');
}
