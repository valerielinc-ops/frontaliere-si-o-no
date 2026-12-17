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
 *     of a video that does not declare it is refused before the browser opens;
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

export const STORY_TIMEOUTS = Object.freeze({ ...DEFAULT_TIMEOUTS, share: 120_000, activeStories: 90_000 });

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
async function assertNoUnknownDialog(page, { step, snap }) {
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]');
  for (let i = 0, count = await dialogs.count().catch(() => 0); i < count; i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    await snap('interstitial-unknown').catch(() => {});
    const text = normalize(await dialog.innerText().catch(() => ''));
    throw new RobotError('interstitial-unknown', `Meta Business Suite shows a dialog the robot does not know${text ? `: "${text.slice(0, 240)}"` : ''}`, { step: step.get() });
  }
}

/**
 * The Share-to trigger: the first leaf text that names an account, below the
 * «Share to» heading. Geometry, not class names: Meta's classes are hashed.
 * Returns the text and the centre of its box, or null.
 */
async function readShareTo(page) {
  return page.evaluate(({ headingSource, accountSource }) => {
    const headingRx = new RegExp(headingSource, 'i');
    const accountRx = new RegExp(accountSource, 'i');
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const leaves = [...document.querySelectorAll('body *')].filter((el) => el.children.length === 0 && visible(el) && (el.textContent || '').trim());
    const heading = leaves.find((el) => headingRx.test((el.textContent || '').trim()));
    if (!heading) return null;
    const hb = heading.getBoundingClientRect();
    const rows = leaves
      .map((el) => ({ el, b: el.getBoundingClientRect(), text: (el.textContent || '').replace(/\s+/g, ' ').replace(/[\u200b\u200e\u200f]/g, '').trim() }))
      .filter(({ b, text }) => accountRx.test(text) && b.top >= hb.bottom - 4 && b.top <= hb.bottom + 140 && b.left < 760)
      .sort((a, b) => a.b.top - b.b.top);
    if (!rows.length) return null;
    const { b, text } = rows[0];
    return { text, x: b.left + b.width / 2, y: b.top + b.height / 2, headingBottom: hb.bottom };
  }, { headingSource: STORY_RX.shareTo.source, accountSource: 'frontaliere' });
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
  const row = await page.evaluate(({ top, wanted }) => {
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const leaves = [...document.querySelectorAll('body *')].filter((el) => el.children.length === 0 && visible(el) && (el.textContent || '').trim());
    const rows = leaves
      .map((el) => ({ b: el.getBoundingClientRect(), text: (el.textContent || '').replace(/\s+/g, ' ').replace(/[\u200b\u200e\u200f]/g, '').trim() }))
      .filter(({ b, text }) => b.top > top && b.top < top + 200 && b.left < 760 && /frontaliere/i.test(text) && text.toLowerCase() !== wanted)
      .sort((a, b) => a.b.top - b.b.top);
    return rows[0] ? { x: rows[0].b.left + rows[0].b.width / 2, y: rows[0].b.top + rows[0].b.height / 2, text: rows[0].text } : null;
  }, { top: hb.y + hb.height - 2, wanted: handle.toLowerCase() });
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
  if (await textVisible(page, STORY_RX.facebookTab)) {
    await snap('story-share-to-facebook-tab');
    throw new RobotError('story-selection', 'the composer still previews a Facebook story', { step: 'story-share-to' });
  }
  return { shareTo: trigger.text.slice(0, 80) };
}

/** An error Meta shows next to the media: too long, unsupported, upload failed. */
async function assertNoMediaError(page, { step, snap }) {
  if (await textVisible(page, STORY_RX.tooLong)) {
    await snap('story-too-long');
    throw new RobotError('story-too-long', 'Business Suite says the video is too long for a story', { step: step.get() });
  }
  if (await textVisible(page, STORY_RX.rejected)) {
    await snap('story-rejected');
    throw new RobotError('story-rejected', 'Business Suite rejected the media', { step: step.get() });
  }
}

async function waitForMedia(page, { timeout, guard, step, snap }) {
  step.set('story-processing');
  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    await assertNoMediaError(page, { step, snap });
    const busy = await textVisible(page, STORY_RX.busy);
    const card = await textVisible(page, STORY_RX.mediaCard);
    if (!busy && card) return;
    if (Date.now() >= deadline) {
      throw new RobotError('ui-loading-timeout', 'Business Suite kept processing the story media past the timeout', { step: 'story-processing' });
    }
    await sleep(500);
  }
}

/** What `active_stories` shows now: story ids when rows expose them, and whether the empty state is on. */
export async function readActiveStories(page, { url = BUSINESS_SUITE_ACTIVE_STORIES, guard, step, timeout = DEFAULT_TIMEOUTS.ui } = {}) {
  step?.set?.('story-active-stories');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (guard) await guard();
  const deadline = Date.now() + timeout;
  for (;;) {
    const snapshot = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[aria-label^="Select item with ID"], [aria-label*="item with ID" i], [data-story-id]')]
        .map((el) => (el.getAttribute('aria-label') || '').match(/ID\s*([\w-]+)/i)?.[1] || el.getAttribute('data-story-id') || '')
        .filter(Boolean);
      return { ids: [...new Set(ids)], text: (document.body?.innerText || '').replace(/\s+/g, ' ') };
    }).catch(() => null);
    if (snapshot) {
      const empty = STORY_RX.noActivity.test(snapshot.text);
      if (snapshot.ids.length > 0 || empty) return { ids: snapshot.ids, empty };
    }
    if (Date.now() >= deadline) throw new RobotError('ui-loading-timeout', 'the list of active stories did not load', { step: 'story-active-stories' });
    await sleep(500);
  }
}

/** A story that was not in the list before and is now. */
export function storyAppeared(before, after) {
  if (!before || !after) return false;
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
    if (toast) return normalize(await toast.innerText().catch(() => 'story shared'));
    if (Date.now() >= deadline) return null;
    await sleep(250);
  }
}

/** Dry-run exit: leave the composer without sharing. A confirmation dialog is answered only with a known discard label. */
async function discardComposer(page, { step, snap, guard }) {
  step.set('story-discard');
  const cancel = await findFirst([page.getByRole('button', { name: STORY_RX.cancel })], { timeout: DEFAULT_TIMEOUTS.optional });
  if (!cancel) return { discarded: false, how: 'no Cancel button' };
  await clickChecked(page, cancel, { step, snap, label: 'story composer Cancel' });
  await sleep(800);
  const dialog = await findFirst([page.locator('[role="dialog"], [role="alertdialog"]')], { timeout: 1_500 });
  if (dialog) {
    const discard = await findFirst([dialog.getByRole('button', { name: STORY_RX.discard })], { timeout: 1_000 });
    if (!discard) {
      await snap('story-discard-unknown-dialog');
      throw new RobotError('interstitial-unknown', `the composer asked something the robot does not know: "${normalize(await dialog.innerText().catch(() => '')).slice(0, 200)}"`, { step: 'story-discard' });
    }
    await clickChecked(page, discard, { step, snap, label: 'story composer discard' });
    await sleep(500);
    return { discarded: true, how: 'Cancel + discard' };
  }
  await guard();
  return { discarded: true, how: 'Cancel' };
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
  timeouts = {}, step = stepTracker(),
}) {
  const t = { ...STORY_TIMEOUTS, ...timeouts };
  const guard = businessSuiteGuard(page, step);
  const aiDisclosure = declaresAiDisclosureInVideo(video);

  // Before the browser is touched: what can be decided from the record alone.
  step.set('story-precheck');
  if (!dryRun && !aiDisclosure) {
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
  const accept = String((await chooser.element().getAttribute('accept').catch(() => '')) || '');
  if (accept && !/video/i.test(accept)) {
    throw new RobotError('upload-unsupported', `the story upload field does not accept video: "${accept}"`, { step: 'story-upload' });
  }
  await chooser.setFiles(files);
  await human.pause();
  await waitForMedia(page, { timeout: t.upload, guard, step, snap });
  await assertNoUnknownDialog(page, { step, snap });

  const destination = await ensureInstagramOnly({ page, handle: targetUsername, step, snap, guard, timeout: t.ui });
  await human.pause();
  await waitForMedia(page, { timeout: t.upload, guard, step, snap });
  await assertNoMediaError(page, { step, snap });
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
  // The destination is read once more, right before the click: nothing may have changed it since.
  const last = await readShareTo(page);
  if (!last || !parseShareTo(last.text, targetUsername).onlyHandle) {
    await snap('story-share-to-changed');
    throw new RobotError('story-selection', 'the Share-to state changed before the press: not Instagram only', { step: 'story-share-button' });
  }
  await snap('ready-to-publish');
  if (dryRun) {
    const left = await discardComposer(page, { step, snap, guard });
    return { status: 'dry-run', step: 'story-share-button', shareTo: destination.shareTo, aiDisclosureInVideo: aiDisclosure, discarded: left.how };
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
    if (!toast && !listed) {
      throw new RobotError('confirmation-missing', 'Share was pressed but Business Suite showed no story toast and no new active story', { step: 'confirmation', pressed: true });
    }
    await snap('confirmed');
    return {
      status: 'published',
      evidence: [toast ? `toast: ${toast.slice(0, 80)}` : null, listed ? `active_stories +${Math.max(1, after.ids.filter((id) => !before.ids.includes(id)).length)}` : null].filter(Boolean).join('; '),
      shareTo: destination.shareTo,
      aiDisclosureInVideo: aiDisclosure,
    };
  });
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
