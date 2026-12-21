/**
 * instagram-story.mjs — the Instagram Story of the social robot, through Meta
 * Business Suite («Crea storia»), in the owner's persistent profile.
 *
 * Why Business Suite: on 2026-12-17 a read-only survey of the profile found
 * that instagram.com (desktop) has no Story entry in its Create menu, that its
 * mobile layout only takes still images (jpeg/png/avif; an MP4 is ignored
 * without an error) and that no share sheet offers «add to your story». Only
 * `business.facebook.com/latest/story_composer/` takes a video for the Story of
 * the linked account `frontaliereticino`. TikTok has no Story on the web at all.
 *
 * What the composer does (observed, English UI):
 *   - «Share to» starts with BOTH the Facebook Page and the Instagram account
 *     ticked. This flow never posts a Facebook story: it unticks the Page, then
 *     READS the state back and refuses to go on unless exactly the Instagram
 *     handle is selected. With the Page ticked a Facebook limit of 30 s also
 *     blocks «Share».
 *   - the file chooser accepts `video/*`; a 53 s 1080x1920 MP4 was accepted for
 *     Instagram only, 62 s and 128 s were refused («Video is too long»);
 *   - «Add link» is disabled for Instagram and «Edit» offers only Trim/Crop: no
 *     link sticker, no AI label control. The AI disclosure therefore lives in
 *     the video itself (`video.aiDisclosureInVideo === true`), and a live Story
 *     of a video that does not declare it is refused before the browser opens when disclosure mode is on;
 *   - the stories of the account are listed in
 *     `latest/posts/active_stories` (Active / Scheduled / Archived).
 *
 * Contract: same as the other flows. With `dryRun` it stops before «Share»,
 * after a screenshot, and discards the composer. Otherwise it presses «Share»
 * exactly once and returns `published` ONLY on a visible proof: a toast saying
 * the story was shared, or a story that was not in `active_stories` before.
 * A press without proof throws `confirmation-missing` with `pressed: true`:
 * the caller records `unconfirmed` for the story channel and never presses
 * again. Any dialog it does not know stops the flow: it never clicks blind.
 *
 * UI strings observed in English only; the Italian ones are the same words as
 * Meta's Italian Business Suite uses elsewhere and are exercised on look-alike
 * pages by scripts/social-robot/robot-e2e.mjs, not on the real Italian UI.
 */
import { STORY_CHANNEL, MAX_STORIES_PER_DAY, MAX_STORY_ATTEMPTS, STORY_RECOVERY_WINDOW_HOURS } from './cadence.mjs';
import { RobotError, DEFAULT_TIMEOUTS, clickChecked, findFirst, stepTracker } from './flows.mjs';

export { STORY_CHANNEL, MAX_STORIES_PER_DAY, MAX_STORY_ATTEMPTS, STORY_RECOVERY_WINDOW_HOURS };
export const BUSINESS_SUITE_STORY_COMPOSER = 'https://business.facebook.com/latest/story_composer/';
export const BUSINESS_SUITE_ACTIVE_STORIES = 'https://business.facebook.com/latest/posts/active_stories';
export const DEFAULT_STORY_HANDLE = 'frontaliereticino';
/** A story takes 60 s at most (53 s accepted, 62 s refused on 2026-12-17). */
export const STORY_MAX_DURATION_MS = 60_000;
export const STORY_MODES = Object.freeze(['off', 'dry', 'live']);
export const SOCIAL_STORY_MODE_ENV = 'SOCIAL_STORY_MODE';
/** Errors that a retry cannot fix: the story expires at once. */
export const FINAL_STORY_ERROR_CLASSES = Object.freeze(['story-rejected', 'ai-disclosure-missing', 'story-too-long']);

export const STORY_TIMEOUTS = Object.freeze({ ...DEFAULT_TIMEOUTS, share: 120_000, activeStories: 90_000, option: 5_000 });

/** `off | dry | live`, default `off` (the same switch as scripts/lib/social-explainer-mode.mjs, kept local: the launchd snapshot copies only scripts/social-robot). */
export function resolveStoryMode(env = process.env) {
  const raw = String(env?.[SOCIAL_STORY_MODE_ENV] ?? '').trim().toLowerCase();
  return STORY_MODES.includes(raw) ? raw : 'off';
}

/** Whether the record of the video declares the AI disclosure written in the video itself. */
export function declaresAiDisclosureInVideo(video) {
  return video?.aiDisclosureInVideo === true;
}

const ANY_OF = (...words) => new RegExp(`^\\s*(?:${words.join('|')})\\s*$`, 'i');

export const STORY_RX = Object.freeze({
  heading: /^(?:create story|crea storia|crea una storia)$/i,
  addMedia: ANY_OF('Add photo/video', 'Aggiungi foto/video', 'Aggiungi foto o video'),
  shareTo: ANY_OF('Share to', 'Condividi su', 'Condividi con', 'Pubblica su'),
  menuHeading: /^(?:post to facebook and instagram|pubblica su facebook e instagram|condividi su facebook e instagram)$/i,
  share: ANY_OF('Share', 'Condividi'),
  cancel: ANY_OF('Cancel', 'Annulla'),
  discardQuestion: /leave page|your changes will be lost|discard (?:this|the|your|changes)|unsaved|abbandonare la pagina|le modifiche (?:andranno|verranno) perse|scartare (?:questa|la) storia/i,
  discard: ANY_OF('Discard', 'Discard changes', 'Leave', 'Leave page', 'Scarta', 'Elimina', 'Esci'),
  busy: /^(?:processing media|uploading media|elaborazione(?: del)? (?:file|contenuti multimediali)|caricamento(?: del)? (?:file|contenuti multimediali))/i,
  mediaCard: /\b1080\s*[×x]\s*1920\b/,
  facebookTab: /^(?:facebook story|storia di facebook|storia su facebook)$/i,
  tooLong: /video is too long|one or more of your videos are too long|trim video length|il video è troppo lungo|uno o più video sono troppo lunghi|accorcia la durata del video|riduci la lunghezza del video/i,
  rejected: /(?:file|video|media)[^.]{0,40}(?:isn.t supported|is not supported|unsupported|couldn.t be uploaded|could not be uploaded|upload failed)|something went wrong|qualcosa è andato storto|formato (?:non )?supportat|impossibile caricare/i,
  toast: /(?:your )?(?:instagram )?story (?:has been |was |is )?(?:shared|posted|published|live)|(?:la )?(?:tua )?storia (?:è stata |è )?(?:condivisa|pubblicata)|storia condivisa/i,
  noActivity: /no activity (?:is available|during this date range)|nessuna attività/i,
  loginText: /log in to facebook|log into facebook|accedi a facebook|you must log in|devi accedere/i,
  challengeText: /confirm (?:it.s you|your identity)|help us confirm|conferma (?:che sei tu|la tua identità)|security check|controllo di sicurezza/i,
});

const TOAST_CONTAINERS = '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"], [class*="toast" i]';
const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function textVisible(page, rx) {
  try {
    return await page.getByText(rx).first().isVisible();
  } catch {
    return false;
  }
}

/** The step name of a tracker, for an error raised from a helper that only has the tracker. */
const stepOf = (step) => (typeof step?.get === 'function' ? step.get() : '');
const reason = (err) => normalize(err?.message || err).slice(0, 160);

/**
 * `textVisible` for a NEGATIVE verdict (too long, rejected, a Facebook tab): an
 * error while reading is not «nothing there», it is «could not look», and the
 * flow stops before Share instead of taking the comfortable answer.
 */
export async function textSeen(page, rx, what, step) {
  try {
    return await page.getByText(rx).first().isVisible();
  } catch (err) {
    throw new RobotError('story-read-failed', `could not read the page to check ${what}: ${reason(err)}`, { step: stepOf(step) });
  }
}

/** Login wall / checkpoint of the Meta account: the story channel pauses like the others. */
export function businessSuiteGuard(page, step) {
  return async () => {
    const url = page.url();
    if (/facebook\.com\/(?:login|recover)|\/login\.php|\/login\/|\/accounts\/login/.test(url)) {
      throw new RobotError('login-required', 'Meta Business Suite shows its login page: the profile is not logged in', { step: step.get() });
    }
    if (/\/checkpoint\/|\/challenge\//.test(url) || (await textVisible(page, STORY_RX.challengeText))) {
      throw new RobotError('challenge', 'Meta asks to confirm the identity of the account', { step: step.get() });
    }
    try {
      if (await page.locator('input[name="email"]').first().isVisible() && await page.locator('input[name="pass"]').first().isVisible()) {
        throw new RobotError('login-required', 'Meta shows a login form: the profile is not logged in', { step: step.get() });
      }
    } catch (err) {
      if (err instanceof RobotError) throw err;
    }
    if (await textVisible(page, STORY_RX.loginText) && !(await textVisible(page, STORY_RX.heading))) {
      throw new RobotError('login-required', 'Meta asks to log in', { step: step.get() });
    }
  };
}

/** Any visible dialog the flow does not know: stop, never click blind. */
export async function assertNoUnknownDialog(page, { step, snap }) {
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]');
  // an unreadable list of dialogs is not «no dialog», and a dialog that cannot be asked if it is visible counts as visible
  const total = await dialogs.count().catch((err) => {
    throw new RobotError('story-read-failed', `could not look for dialogs: ${reason(err)}`, { step: stepOf(step) });
  });
  for (let i = 0; i < total; i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => true))) continue;
    await snap('interstitial-unknown').catch(() => {});
    const text = normalize(await dialog.innerText().catch(() => ''));
    throw new RobotError('interstitial-unknown', `Meta Business Suite shows a dialog the robot does not know${text ? `: "${text.slice(0, 240)}"` : ''}`, { step: step.get() });
  }
}

/**
 * The Share-to trigger: the first LINE of text below the «Share to» heading,
 * all its fragments joined («Frontaliere Ticino» + «and» + «frontaliereticino»
 * may be separate nodes). Geometry, not class names: Meta's classes are hashed.
 * Returns the text and the centre of its box, or null.
 */
async function readShareTo(page) {
  return page.evaluate(({ headingSource }) => {
    const headingRx = new RegExp(headingSource, 'i');
    const clean = (text) => (text || '').replace(/[\u200b\u200e\u200f\ufeff]/g, '').replace(/\s+/g, ' ').trim();
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const leaves = [...document.querySelectorAll('body *')]
      .filter((el) => el.children.length === 0 && visible(el) && clean(el.textContent))
      .map((el) => ({ b: el.getBoundingClientRect(), text: clean(el.textContent) }));
    const heading = leaves.find(({ text }) => headingRx.test(text));
    if (!heading) return null;
    const hb = heading.b;
    const below = leaves
      // the real page repeats the label «Share to» (a visually hidden twin): it is never part of the value
      .filter(({ text }) => !headingRx.test(text))
      .filter(({ b }) => b.top >= hb.bottom - 4 && b.top <= hb.bottom + 90 && b.left >= hb.left - 8 && b.left < hb.left + 520)
      .sort((x, y) => x.b.top - y.b.top || x.b.left - y.b.left);
    if (!below.length) return null;
    const line = below.filter(({ b }) => Math.abs(b.top - below[0].b.top) < 10).sort((x, y) => x.b.left - y.b.left);
    const left = Math.min(...line.map(({ b }) => b.left));
    const right = Math.max(...line.map(({ b }) => b.right));
    const top = Math.min(...line.map(({ b }) => b.top));
    const bottom = Math.max(...line.map(({ b }) => b.bottom));
    return { text: line.map(({ text }) => text).join(' '), x: (left + right) / 2, y: (top + bottom) / 2, headingBottom: hb.bottom, left: hb.left };
  }, { headingSource: STORY_RX.shareTo.source });
}

/**
 * What the trigger text says: which accounts are selected, relative to the
 * Instagram handle. «Frontaliere Ticino and frontaliereticino» = Page + handle;
 * «frontaliereticino» = handle only.
 */
export function parseShareTo(text, handle = DEFAULT_STORY_HANDLE) {
  const t = normalize(text).toLowerCase();
  const wanted = String(handle).toLowerCase();
  const hasHandle = t.includes(wanted);
  const rest = t.split(wanted).join(' ').replace(/\b(?:and|e|und|et|&)\b/g, ' ').replace(/[,·|]/g, ' ').replace(/\s+/g, ' ').trim();
  return { hasHandle, onlyHandle: hasHandle && rest === '', other: rest };
}

async function openShareToMenu(page, trigger, { guard, timeout }) {
  await page.mouse.click(trigger.x, trigger.y);
  const heading = await findFirst([page.getByText(STORY_RX.menuHeading)], { guard, timeout });
  if (!heading) throw new RobotError('selector-missing', 'the Share-to menu did not open', { step: 'story-share-to' });
  return heading;
}

/** Click the row of the menu that is NOT the Instagram handle (the Facebook Page). */
async function untickFacebookPage(page, { handle, trigger, guard, timeout }) {
  const heading = await openShareToMenu(page, trigger, { guard, timeout });
  const hb = await heading.boundingBox();
  if (!hb) throw new RobotError('selector-missing', 'the Share-to menu has no box', { step: 'story-share-to' });
  const row = await page.evaluate(({ top, left, wanted }) => {
    const clean = (text) => (text || '').replace(/[\u200b\u200e\u200f\ufeff]/g, '').replace(/\s+/g, ' ').trim();
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const rows = [...document.querySelectorAll('body *')]
      .filter((el) => el.children.length === 0 && visible(el) && clean(el.textContent))
      .map((el) => ({ b: el.getBoundingClientRect(), text: clean(el.textContent) }))
      .filter(({ b, text }) => b.top > top && b.top < top + 220 && Math.abs(b.left - left) < 420 && /frontaliere/i.test(text) && text.toLowerCase() !== wanted)
      .sort((a, b) => a.b.top - b.b.top);
    return rows[0] ? { x: rows[0].b.left + rows[0].b.width / 2, y: rows[0].b.top + rows[0].b.height / 2, text: rows[0].text } : null;
  }, { top: hb.y + hb.height - 2, left: hb.x, wanted: handle.toLowerCase() });
  if (!row) throw new RobotError('story-selection', 'the Facebook Page row of the Share-to menu was not found', { step: 'story-share-to' });
  await page.mouse.click(row.x, row.y);
  await sleep(600);
  await page.keyboard.press('Escape');
  await sleep(600);
}

/**
 * Make the Instagram account the ONLY destination and prove it by reading the
 * state back. Never relies on the click having worked.
 */
export async function ensureInstagramOnly({ page, handle = DEFAULT_STORY_HANDLE, step, snap, guard, timeout = DEFAULT_TIMEOUTS.ui }) {
  step.set('story-share-to');
  const read = async () => {
    const trigger = await readShareTo(page);
    if (!trigger) throw new RobotError('selector-missing', 'the Share-to selector of the story composer was not found', { step: 'story-share-to' });
    return { trigger, state: parseShareTo(trigger.text, handle) };
  };
  let { trigger, state } = await read();
  if (!state.hasHandle) {
    await snap('story-share-to-no-instagram');
    throw new RobotError('account-mismatch', `the story composer does not offer the Instagram account ${handle} (shows "${trigger.text.slice(0, 80)}")`, { step: 'story-share-to' });
  }
  if (!state.onlyHandle) {
    await untickFacebookPage(page, { handle, trigger, guard, timeout });
    ({ trigger, state } = await read());
  }
  if (!state.onlyHandle) {
    await snap('story-share-to-not-exclusive');
    throw new RobotError('story-selection', `the story would not go only to Instagram ${handle}: Share to shows "${trigger.text.slice(0, 80)}"`, { step: 'story-share-to' });
  }
  if (await textSeen(page, STORY_RX.facebookTab, 'a Facebook story tab', step)) {
    await snap('story-share-to-facebook-tab');
    throw new RobotError('story-selection', 'the composer still previews a Facebook story', { step: 'story-share-to' });
  }
  return { shareTo: trigger.text.slice(0, 80) };
}

/**
 * What the page says about «Allow your story to be shared as a reel to
 * Facebook». One self-contained function (Playwright serialises it), used in
 * two modes: `'read'` returns the state of every control that carries that label,
 * `'first-on'` returns the first control that is on.
 *
 * Evidence (survey of 2026-12-17, ten captures of the composer, Page+Instagram
 * and Instagram only, English interface): the control is ALWAYS on the page, an
 * `input[type=checkbox][role=switch]` labelled by `aria-label`, even with the
 * Page unticked (the page then adds «currently available for Facebook only»).
 * So «not on the page» means the composer changed, not «off».
 */
export function scanFacebookReelOption(mode) {
  const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => [
    el.getAttribute('aria-label') || '',
    ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => text(document.getElementById(id))),
    ...[...(el.labels || [])].map(text),
    text(el.closest('label')),
    el.tagName === 'INPUT' ? '' : text(el),
  ].join(' ');
  const controls = [...document.querySelectorAll('input[type="checkbox"], [role="switch"], [role="checkbox"]')]
    .filter((el) => { const label = labelOf(el); return /reel/i.test(label) && /facebook/i.test(label); });
  // `on` wins over everything, `off` needs a positive signal: a switch whose state cannot be told is `unknown`
  const stateOf = (el) => {
    const aria = el.getAttribute('aria-checked');
    if (el.checked === true || aria === 'true') return 'on';
    if (aria === 'mixed') return 'unknown';
    if (el.tagName === 'INPUT' && el.type === 'checkbox') return 'off';
    return aria === 'false' ? 'off' : 'unknown';
  };
  if (mode === 'first-on') return controls.find((el) => stateOf(el) === 'on') || null;
  return controls.map(stateOf);
}

/** `{ state: 'off' | 'on' | 'absent' | 'unreadable' }`: the three outcomes the flow acts on, plus «could not read». */
export async function readFacebookReelOption(page) {
  let states;
  try {
    states = await page.evaluate(scanFacebookReelOption, 'read');
  } catch (err) {
    return { state: 'unreadable', count: 0, why: `the page could not be read: ${reason(err)}` };
  }
  if (!Array.isArray(states)) return { state: 'unreadable', count: 0, why: 'the page returned no list of controls' };
  if (states.length === 0) return { state: 'absent', count: 0 };
  if (states.includes('unknown')) return { state: 'unreadable', count: states.length, why: 'a control with that label does not say whether it is on' };
  return { state: states.includes('on') ? 'on' : 'off', count: states.length };
}

/**
 * The switch «share the story as a reel to Facebook» must be OFF before Share:
 * a switch that is on is a Facebook publication. Three outcomes, never a
 * default: off → go on; on → turn it off, READ IT AGAIN, and go on only if the
 * second read says off; absent or unreadable → stop (and a second read that is
 * not `off` stops too). Nothing here presses Share: a stop is `story-facebook-option`,
 * not pressed, so the story is tried again at the next round.
 *
 * @returns {Promise<'off'|'turned-off'>}
 */
export async function ensureFacebookReelOptionOff(page, { step, snap, guard, timeouts = {} }) {
  step.set('story-facebook-option');
  const stop = async (name, message) => {
    await snap(name).catch(() => {});
    throw new RobotError('story-facebook-option', message, { step: 'story-facebook-option' });
  };
  // the control may render a moment after the media card: «absent» is declared only after a short wait
  const deadline = Date.now() + (timeouts.option ?? STORY_TIMEOUTS.option);
  let read = await readFacebookReelOption(page);
  while (read.state === 'absent' && Date.now() < deadline) {
    await guard();
    await sleep(300);
    read = await readFacebookReelOption(page);
  }
  if (read.state === 'off') return 'off';
  if (read.state === 'absent') {
    await stop('story-facebook-option-absent', 'the «share as a Facebook reel» switch is not on the composer (every capture of 2026-12-17 had it): the page changed, the robot does not press');
  }
  if (read.state === 'unreadable') {
    await stop('story-facebook-option-unreadable', `the state of the «share as a Facebook reel» switch cannot be read (${read.why}): the robot does not press`);
  }
  // on: turn it off, then read it again
  await snap('story-facebook-option-on').catch(() => {});
  try {
    const handle = await page.evaluateHandle(scanFacebookReelOption, 'first-on');
    const control = handle.asElement();
    if (!control) throw new Error('the switch that was on is gone');
    await control.click({ timeout: timeouts.ui ?? DEFAULT_TIMEOUTS.ui });
  } catch (err) {
    await stop('story-facebook-option-click-failed', `the «share as a Facebook reel» switch is on and could not be turned off (${reason(err)}): the robot does not press`);
  }
  await sleep(600);
  read = await readFacebookReelOption(page);
  if (read.state !== 'off') {
    await stop('story-facebook-option-still-on', `the «share as a Facebook reel» switch was turned off but the second read says "${read.state}"${read.why ? ` (${read.why})` : ''}: the robot does not press`);
  }
  return 'turned-off';
}

/** An error Meta shows next to the media: too long, unsupported, upload failed. */
async function assertNoMediaError(page, { step, snap, tooLong = true }) {
  if (tooLong && await textSeen(page, STORY_RX.tooLong, 'the «too long» verdict', step)) {
    await snap('story-too-long');
    throw new RobotError('story-too-long', 'Business Suite says the video is too long for a story', { step: step.get() });
  }
  if (await textSeen(page, STORY_RX.rejected, 'a media rejection', step)) {
    await snap('story-rejected');
    throw new RobotError('story-rejected', 'Business Suite rejected the media', { step: step.get() });
  }
}

/**
 * `tooLong: false` while the Facebook Page is still ticked: Business Suite then
 * judges the video by the 30 s of a Facebook story and shows «Video is too long»
 * for a 53 s video that Instagram takes. The verdict counts only once Instagram
 * is the only destination (see waitForNoTooLong).
 */
async function waitForMedia(page, { timeout, guard, step, snap, tooLong = true }) {
  step.set('story-processing');
  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    await assertNoMediaError(page, { step, snap, tooLong });
    const busy = await textVisible(page, STORY_RX.busy);
    const card = await textVisible(page, STORY_RX.mediaCard);
    if (!busy && card) return;
    if (Date.now() >= deadline) {
      throw new RobotError('ui-loading-timeout', 'Business Suite kept processing the story media past the timeout', { step: 'story-processing' });
    }
    await sleep(500);
  }
}

/** With Instagram as the only destination the composer drops the Facebook 30 s verdict; one that stays is the real one. */
async function waitForNoTooLong(page, { timeout, guard, step, snap }) {
  step.set('story-processing');
  const deadline = Date.now() + Math.min(timeout, 6_000);
  while (await textSeen(page, STORY_RX.tooLong, 'the «too long» verdict', step)) {
    await guard();
    if (Date.now() >= deadline) {
      await snap('story-too-long');
      throw new RobotError('story-too-long', 'Business Suite says the video is too long for an Instagram story', { step: 'story-processing' });
    }
    await sleep(400);
  }
  await assertNoMediaError(page, { step, snap });
}

/**
 * What the `active_stories` page shows, read inside the page (passed as is to
 * page.evaluate, so it uses nothing from this module).
 *
 * Measured on Business Suite (19-12, English UI): a `<thead>` row of five
 * column headers («Story», «Viewers», «Date published», «Status») is a row too,
 * and the Story cell reads «0:48Video · 49 seconds23 hours remainingBoost»:
 * its countdown, like the viewer count, changes between the read before Share
 * and the read after it. So the header row is never a story, and a story row
 * is known by its «Date published» cell («19 December 18:58»), which does not
 * change while the story is live. Without that column the row text is used,
 * still without the header row.
 */
export function activeStoriesSnapshot() {
  const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const idOf = (el) => (el.getAttribute('aria-label') || '').match(/ID\s*([\w-]+)/i)?.[1] || el.getAttribute('data-story-id') || '';
  const ids = [...document.querySelectorAll('[aria-label*="item with ID" i], [data-story-id]')].map(idOf).filter(Boolean);
  const isHeader = (row) => Boolean(row.closest('thead') || row.querySelector('th, [role="columnheader"]'));
  // the column headers of the table a row belongs to: «Date published» is looked up there, never in another table
  const columnsOf = (row) => {
    const table = row.closest('table, [role="grid"], [role="table"]');
    const header = table ? [...table.querySelectorAll('[role="row"], tr')].find(isHeader) : null;
    const headers = header ? [...header.querySelectorAll('th, [role="columnheader"]')].map(text) : [];
    return { headers, date: headers.findIndex((h) => /date published|published|data di pubblicazione|pubblicat|veröffentlicht|date de publication/i.test(h)) };
  };
  const rows = [];
  for (const row of document.querySelectorAll('[role="row"], tr')) {
    if (isHeader(row)) continue;
    const cells = [...row.querySelectorAll('td, [role="cell"], [role="gridcell"]')];
    const columns = columnsOf(row);
    const date = columns.date >= 0 && cells.length === columns.headers.length ? text(cells[columns.date]) : '';
    if (date) { rows.push(`published:${date}`); continue; }
    const whole = text(row).slice(0, 60);
    if (whole) rows.push(`row:${whole}`);
  }
  return { ids: [...new Set(ids)], rows: [...new Set(rows)].slice(0, 60), text: (document.body?.innerText || document.body?.textContent || '').replace(/\s+/g, ' ') };
}

/**
 * What `active_stories` shows now: story ids when rows expose them (else the
 * identity of each row, see activeStoriesSnapshot), whether the empty state is
 * on, and whether the list could be read at all. An unreadable list never
 * counts as proof.
 */
export async function readActiveStories(page, { url = BUSINESS_SUITE_ACTIVE_STORIES, guard, step, timeout = DEFAULT_TIMEOUTS.ui } = {}) {
  step?.set?.('story-active-stories');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (guard) await guard();
  const deadline = Date.now() + timeout;
  for (;;) {
    const snapshot = await page.evaluate(activeStoriesSnapshot).catch(() => null);
    if (snapshot) {
      const empty = STORY_RX.noActivity.test(snapshot.text);
      if (snapshot.ids.length > 0) return { ids: snapshot.ids, empty: false, unreadable: false, nativeIds: true };
      if (empty) return { ids: [], empty: true, unreadable: false };
      if (snapshot.rows.length > 0) return { ids: snapshot.rows, empty: false, unreadable: false };
    }
    if (Date.now() >= deadline) return { ids: [], empty: false, unreadable: true };
    await sleep(500);
  }
}

/** A story that was not in the list before and is now. Neither list may be unreadable. */
export function storyAppeared(before, after) {
  if (!before || !after || before.unreadable || after.unreadable) return false;
  const known = new Set(before.ids);
  if (after.ids.some((id) => !known.has(id))) return true;
  return before.empty === true && after.empty === false;
}

async function waitForToast(page, { timeout, guard }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    const toast = await findFirst([
      page.locator(TOAST_CONTAINERS).filter({ hasText: STORY_RX.toast }),
      page.getByRole('dialog').filter({ hasText: STORY_RX.toast }),
    ], { timeout: 500 });
    if (toast) return normalize(await toast.innerText().catch(() => 'text not readable'));
    if (Date.now() >= deadline) return null;
    await sleep(250);
  }
}

/**
 * Dry-run exit: leave the composer without sharing. On the real page «Cancel»
 * leaves the composer for Business Suite's home. A question that keeps the
 * composer on screen is answered only if it is about discarding the story and
 * has a known discard button; any other dialog (an announcement on the page it
 * lands on included) is not touched.
 */
async function discardComposer(page, { step, snap, guard }) {
  step.set('story-discard');
  const cancel = await findFirst([page.getByRole('button', { name: STORY_RX.cancel })], { timeout: DEFAULT_TIMEOUTS.optional });
  if (!cancel) return { discarded: false, how: 'no Cancel button' };
  await clickChecked(page, cancel, { step, snap, label: 'story composer Cancel' });
  const inComposer = () => /story_composer/.test(page.url());
  const deadline = Date.now() + 4_000;
  while (inComposer() && Date.now() < deadline) {
    const dialog = await findFirst([page.locator('[role="dialog"], [role="alertdialog"]')], { timeout: 400 });
    // the page may have left the composer while the dialog was being looked up: a dialog of the page it lands on is not ours
    if (dialog && !inComposer()) break;
    if (dialog) {
      const question = normalize(await dialog.innerText().catch(() => '')).slice(0, 200);
      await snap('story-discard-dialog');
      const discard = STORY_RX.discardQuestion.test(question)
        ? await findFirst([dialog.getByRole('button', { name: STORY_RX.discard })], { timeout: 1_000 })
        : null;
      if (!discard) {
        throw new RobotError('interstitial-unknown', `the composer asked something the robot does not know: "${question}"`, { step: 'story-discard' });
      }
      await clickChecked(page, discard, { step, snap, label: 'story composer discard' });
      await sleep(500);
      return { discarded: true, how: `Cancel + discard (${question})` };
    }
    await sleep(200);
  }
  await guard();
  return { discarded: true, how: inComposer() ? 'Cancel (still on the composer)' : 'Cancel (left the composer)' };
}

/**
 * @param {{ page: import('playwright').Page, files: string[], dryRun: boolean,
 *   human: { pause: () => Promise<void> }, snap: (label: string) => Promise<unknown>,
 *   video?: { durationMs?: number, aiDisclosureInVideo?: boolean, bytes?: number },
 *   targetUsername?: string, composerUrl?: string, activeStoriesUrl?: string,
 *   timeouts?: Partial<typeof STORY_TIMEOUTS>, step?: ReturnType<typeof stepTracker> }} opts
 */
export async function instagramStoryFlow({
  page, files, dryRun, human, snap, video, targetUsername = DEFAULT_STORY_HANDLE,
  composerUrl = BUSINESS_SUITE_STORY_COMPOSER, activeStoriesUrl = BUSINESS_SUITE_ACTIVE_STORIES,
  timeouts = {}, step = stepTracker(), aiLabelMode = 'on',
}) {
  const t = { ...STORY_TIMEOUTS, ...timeouts };
  const guard = businessSuiteGuard(page, step);
  const aiDisclosure = declaresAiDisclosureInVideo(video);

  // Before the browser is touched: what can be decided from the record alone.
  step.set('story-precheck');
  if (!dryRun && aiLabelMode !== 'off' && !aiDisclosure) {
    throw new RobotError('ai-disclosure-missing', 'the story composer has no AI label control: a live story needs a video whose record declares aiDisclosureInVideo: true (the disclosure written in the video)', { step: 'story-precheck' });
  }
  if (Number.isFinite(video?.durationMs) && video.durationMs > STORY_MAX_DURATION_MS) {
    throw new RobotError('story-too-long', `the video lasts ${(video.durationMs / 1000).toFixed(1)} s: a story takes ${STORY_MAX_DURATION_MS / 1000} s at most`, { step: 'story-precheck' });
  }
  if (!Array.isArray(files) || files.length !== 1) {
    throw new RobotError('upload-unsupported', 'a story takes exactly one MP4', { step: 'story-precheck' });
  }

  // The list of active stories BEFORE: the proof of a new story is the difference.
  let before = null;
  if (!dryRun) {
    const side = await page.context().newPage();
    try {
      before = await readActiveStories(side, { url: activeStoriesUrl, guard: businessSuiteGuard(side, step), step, timeout: t.ui * 2 });
    } finally {
      await side.close().catch(() => {});
    }
  }

  step.set('story-open');
  await page.goto(composerUrl, { waitUntil: 'domcontentloaded' });
  await guard();
  await human.pause();
  const heading = await findFirst([page.getByText(STORY_RX.heading)], { guard, timeout: t.ui });
  if (!heading) throw new RobotError('selector-missing', 'no «Create Story» composer on the page', { step: 'story-open' });
  await assertNoUnknownDialog(page, { step, snap });

  step.set('story-upload');
  const addMedia = await findFirst([page.getByRole('button', { name: STORY_RX.addMedia }), page.getByText(STORY_RX.addMedia)], { guard, timeout: t.ui });
  if (!addMedia) throw new RobotError('selector-missing', 'no «Add photo/video» control in the story composer', { step: 'story-upload' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: t.ui }),
    clickChecked(page, addMedia, { step, snap, label: 'story Add photo/video' }),
  ]);
  const accept = String((await chooser.element().getAttribute('accept').catch((err) => {
    throw new RobotError('story-read-failed', `could not read what the upload field accepts: ${reason(err)}`, { step: 'story-upload' });
  })) || '');
  if (accept && !/video/i.test(accept)) {
    throw new RobotError('upload-unsupported', `the story upload field does not accept video: "${accept}"`, { step: 'story-upload' });
  }
  await chooser.setFiles(files);
  await human.pause();
  await waitForMedia(page, { timeout: t.upload, guard, step, snap, tooLong: false });
  await assertNoUnknownDialog(page, { step, snap });

  const destination = await ensureInstagramOnly({ page, handle: targetUsername, step, snap, guard, timeout: t.ui });
  await human.pause();
  await waitForMedia(page, { timeout: t.upload, guard, step, snap, tooLong: false });
  await waitForNoTooLong(page, { timeout: t.ui, guard, step, snap });
  await assertNoUnknownDialog(page, { step, snap });

  step.set('story-share-button');
  const share = await findFirst([page.getByRole('button', { name: STORY_RX.share })], { guard, timeout: t.ui });
  if (!share) throw new RobotError('selector-missing', 'no «Share» button in the story composer', { step: 'story-share-button' });
  const enabled = async () => !(await share.evaluate((el) => el.disabled || el.getAttribute('aria-disabled') === 'true').catch(() => true));
  const enabledDeadline = Date.now() + t.ui;
  while (!(await enabled())) {
    if (Date.now() >= enabledDeadline) {
      await assertNoMediaError(page, { step, snap });
      throw new RobotError('selector-missing', 'the story Share button stays disabled', { step: 'story-share-button' });
    }
    await sleep(250);
  }
  // The Facebook-reel switch is settled BEFORE the last read of the destination, so that read is the last thing that touches the page.
  let reelOption;
  try {
    reelOption = await ensureFacebookReelOptionOff(page, { step, snap, guard, timeouts: t });
    await assertNoUnknownDialog(page, { step, snap });
  } catch (err) {
    // A stop here is certain not to have published anything: leave the composer so no draft stays open.
    if (err instanceof RobotError && err.errorClass === 'story-facebook-option') {
      err.message += await leaveComposerAfterStop(page, { step, snap, guard });
    }
    throw err;
  }
  // The destination is read once more, right before the click: nothing may have changed it since.
  const last = await readShareTo(page);
  if (!last || !parseShareTo(last.text, targetUsername).onlyHandle) {
    await snap('story-share-to-changed');
    throw new RobotError('story-selection', 'the Share-to state changed before the press: not Instagram only', { step: 'story-share-button' });
  }
  await snap('ready-to-publish');
  if (dryRun) {
    const left = await discardComposer(page, { step, snap, guard });
    return { status: 'dry-run', step: 'story-share-button', shareTo: destination.shareTo, facebookReelOption: reelOption, aiDisclosureInVideo: aiDisclosure, discarded: left.how };
  }

  step.set('story-publish');
  return pressed(async (markPressed) => {
    await assertNoUnknownDialog(page, { step, snap });
    await clickChecked(page, share, { step, snap, label: 'story Share control' });
    markPressed();
    step.set('confirmation');
    const toast = await waitForToast(page, { timeout: Math.min(t.confirm, 20_000), guard });
    const deadline = Date.now() + t.activeStories;
    let after = null;
    const side = await page.context().newPage();
    try {
      for (;;) {
        await guard();
        after = await readActiveStories(side, { url: activeStoriesUrl, guard: businessSuiteGuard(side, step), step, timeout: t.ui * 2 });
        if (storyAppeared(before, after) || Date.now() >= deadline) break;
        await sleep(5_000);
      }
    } finally {
      await side.close().catch(() => {});
    }
    const listed = storyAppeared(before, after);
    const hasComparableIds = listed && after.nativeIds && (before.nativeIds || before.empty);
    const newIds = hasComparableIds ? after.ids.filter((id) => !before.ids.includes(id)) : [];
    const storyId = newIds.length === 1 && /^[\w-]+$/.test(newIds[0]) ? newIds[0] : null;
    if (!toast && !listed) {
      throw new RobotError('confirmation-missing', 'Share was pressed but Business Suite showed no story toast and no new active story', { step: 'confirmation', pressed: true });
    }
    await snap('confirmed');
    return {
      status: 'published',
      evidence: [toast ? `toast: ${toast.slice(0, 80)}` : null, listed ? `active_stories +${Math.max(1, after.ids.filter((id) => !before.ids.includes(id)).length)}` : null].filter(Boolean).join('; '),
      ...(storyId ? { storyId } : {}),
      shareTo: destination.shareTo,
      facebookReelOption: reelOption,
      aiDisclosureInVideo: aiDisclosure,
    };
  });
}

/** Best effort after a stop before Share: say in the error whether the draft was discarded; never hide the original error. */
async function leaveComposerAfterStop(page, { step, snap, guard }) {
  try {
    const left = await discardComposer(page, { step, snap, guard });
    return left.discarded ? ' (draft discarded)' : ` (draft NOT discarded: ${left.how})`;
  } catch (err) {
    return ` (draft NOT discarded: ${reason(err)})`;
  }
}

async function pressed(afterPress) {
  let pressSent = false;
  try {
    return await afterPress(() => { pressSent = true; });
  } catch (err) {
    const e = err instanceof RobotError ? err : new RobotError('unexpected', String(err?.message || err));
    e.pressed = pressSent;
    throw e;
  }
}
