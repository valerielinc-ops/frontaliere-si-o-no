/**
 * flows.mjs — the Instagram and TikTok web flows of the social robot.
 *
 * Each flow drives an already-logged-in page (the owner's persistent profile)
 * from the platform's home to the publish button. With `dryRun` it stops
 * there, after a screenshot; otherwise it presses the button and returns
 * `published` ONLY once the platform's own confirmation is on the page. A
 * press without a visible confirmation throws `confirmation-missing` with
 * `pressed: true`, and so does any other error after the press (a challenge,
 * a login wall, a closed page — each keeps its class): the caller must treat
 * the post as possibly online and never press it again on its own.
 *
 * Selectors are role/text based with a few structural fallbacks, in the four
 * UI languages the accounts may use (it/en/de/fr). They were written against
 * the public web apps as documented and are exercised end to end on local
 * look-alike pages by scripts/social-robot/robot-e2e.mjs; the first dry run on
 * the real sites (after the owner's login) is what validates them there. When
 * one is missing the robot saves a screenshot and the HTML of the page and
 * stops: it never guesses another button.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveSocialAiLabelMode } from '../../lib/social-automation-policy.mjs';

export const INSTAGRAM_HOME = 'https://www.instagram.com/';
export const TIKTOK_UPLOAD = 'https://www.tiktok.com/tiktokstudio/upload';
export const TIKTOK_CONTENT = 'https://www.tiktok.com/tiktokstudio/content';
export const TIKTOK_CONTENT_LOOKUP_MS = 30_000;
export const TIKTOK_POST_LIST_API = /\/tiktok\/creator\/manage\/item_list\//;
// Values read from Studio on 2026-10-31, on every published public post.
export const TIKTOK_POST_STATUS_PUBLISHED = 102;
export const TIKTOK_POST_VISIBILITY_PUBLIC = 1;
// A literal, not an import: the launchd snapshot copies only scripts/social-robot.
const TIKTOK_SPOKEN_CREATIVES = new Set(['answer-voice-v1', 'explainer-v1']);
// Creatives whose voice and images are synthetic: the platform's «AI-generated
// content» label must be on before the post is pressed. Also a literal.
const AI_LABEL_CREATIVES = new Set(['explainer-v1']);
export const DEFAULT_TIKTOK_USERNAME = 'frontaliereticino';
export const TIKTOK_MUSIC_MODES = Object.freeze(['off', 'trend']);
export const DEFAULT_TIKTOK_MUSIC_MODE = 'off';
export const DEFAULT_TIKTOK_MUSIC_ROLLOUT_PERCENT = 0;
export const TIKTOK_MUSIC_TIMEOUT_MS = 20_000;
const TIKTOK_UPLOAD_SHELL_RETRIES = 1;

export const DEFAULT_TIMEOUTS = Object.freeze({
  ui: 20_000, // a control of the page
  dialogLoading: 60_000, // an async composer/dialog must leave its loading state
  upload: 180_000, // TikTok processes the video before the post button enables
  confirm: 180_000, // the platform's confirmation after the press
  optional: 3_000, // a dialog that may or may not be there
});

/** Bound the wait for TikTok to upgrade its cookie banner and attach its action. */
export const TIKTOK_COOKIE_BANNER_ACTION_TIMEOUT_MS = 1_000;
const DIALOG_ACTION_LOOKUP_TIMEOUT_MS = 750;

const ANY_OF = (...words) => new RegExp(`^\\s*(?:${words.join('|')})\\s*$`, 'i');
const ACCESSIBLE_LABEL_WITH_ICON = (...words) => new RegExp(`^\\s*(${words.join('|')})(?:\\s*\\1)?\\s*$`, 'i');
const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');
const EXACT_TEXT_ONE_OF = (...words) => new RegExp(`^\\s*(?:${words.map(escapeRegExp).join('|')})\\s*$`, 'i');

const INSTAGRAM_IMAGE_ACCEPT_RE = /(?:^|[,\s])(?:image\/(?:[a-z0-9][a-z0-9!#$%&'*+.^_`|~-]*|\*)|\.(?:jpe?g|png|heic))(?:[,\s]|$)/i;

export function acceptsInstagramImageUpload(accept) {
  const value = String(accept ?? '');
  return !value || INSTAGRAM_IMAGE_ACCEPT_RE.test(value);
}

export const RX = Object.freeze({
  igCreate: ANY_OF('New post', 'Create', 'Crea', 'Nuovo post', 'Neuer Beitrag', 'Erstellen', 'Créer', 'Nouvelle publication'),
  // Instagram repeats the item label in the accessible name when its icon has
  // the same aria-label as the visible text (for example: "PostPost").
  igPostMenu: ACCESSIBLE_LABEL_WITH_ICON('Post', 'Beitrag', 'Publication'),
  igReelMenu: ACCESSIBLE_LABEL_WITH_ICON('Reel', 'Reels'),
  igCropControl: EXACT_TEXT_ONE_OF('Seleziona ritaglio', 'Select crop'),
  igCropOriginal: EXACT_TEXT_ONE_OF('Originale', 'Original'),
  igCropVertical: EXACT_TEXT_ONE_OF('9:16'),
  igNext: ANY_OF('Next', 'Avanti', 'Weiter', 'Suivant'),
  igShare: ANY_OF('Share', 'Condividi', 'Teilen', 'Partager'),
  igCaption: /caption|didascalia|bildunterschrift|légende/i,
  igDiscardPostTitle: /(?:vuoi\s+eliminare(?:\s+questo|\s+il)?\s+post|discard\s+(?:this\s+)?post|delete\s+(?:this\s+)?post|(?:beitrag|post)\s+(?:löschen|verwerfen)|(?:supprimer|abandonner)\s+(?:cette\s+)?publication)/i,
  igKeepEditing: EXACT_TEXT_ONE_OF('Annulla', 'Cancel', 'Abbrechen', 'Annuler'),
  igVideoReelNotice: /video posts are now shared as reels|i post con video ora vengono condivisi come reel|video-?beiträge werden jetzt als reels geteilt|les publications vidéo sont désormais partagées sous forme de reels/i,
  igNoticeAcknowledge: EXACT_TEXT_ONE_OF('Ok', 'OK', 'Got it', 'Va bene', 'D’accord', "D'accord", 'D’accordo', "D'accordo", 'Verstanden', 'Compris'),
  // Instagram can surface the unsaved-post confirmation as a roleless div.
  // Match the complete warning and both actions before taking the safe cancel
  // path; a loose "Annulla" match could close an unrelated dialog.
  igUnsavedPostTitle: /vuoi eliminare il post\?\s*se abbandoni, le tue modifiche non verranno salvate\.?|do you want to discard (?:the )?post\?\s*if you leave, your changes won't be saved\.?|möchtest du den beitrag löschen\?\s*wenn du gehst, werden deine änderungen nicht gespeichert\.?|voulez-vous supprimer (?:la publication|le post)\s*\?\s*si vous quittez, vos modifications ne seront pas enregistrées\.?/i,
  igUnsavedPostCancel: EXACT_TEXT_ONE_OF('Annulla', 'Cancel', 'Abbrechen', 'Annuler'),
  igUnsavedPostDelete: EXACT_TEXT_ONE_OF('Elimina', 'Delete', 'Löschen', 'Supprimer'),
  // Instagram can show a roleless account-readiness notice before the Create
  // control. Require both the heading and the account-update copy before the
  // robot acknowledges it; matching only "Continua" could press an unrelated
  // action on the publishing surface.
  igMetaAccountReadyTitle: /il tuo account meta è pronto\s*il tuo account aggiornato funziona nelle app e sui dispositivi meta,\s*rendendo più semplice a/i,
  igMetaAccountReadyContinue: EXACT_TEXT_ONE_OF('Continua', 'Continue', 'Weiter', 'Continuer'),
  igConfirm: /your (?:post|reel) has been shared|(?:post|reel) shared|il tuo (?:post|reel) è stato condiviso|(?:post|reel) condiviso|dein (?:beitrag|reel) wurde geteilt|(?:beitrag|reel) geteilt|votre (?:publication|reel) a été partag(?:ée|é)|(?:publication|reel) partag(?:ée|é)/i,
  notNow: ANY_OF('Not now', 'Not Now', 'Non ora', 'Jetzt nicht', 'Plus tard'),
  ttPost: ANY_OF('Post', 'Pubblica', 'Posten', 'Veröffentlichen', 'Publier'),
  ttPostNow: ANY_OF('Post now', 'Pubblica ora', 'Jetzt posten', 'Publier maintenant'),
  // «AI-generated content» (TikTok Studio, under «Show more») and «AI label»
  // (Instagram, under «Advanced settings»), in the four site languages.
  ttShowMore: EXACT_TEXT_ONE_OF('Show more', 'Mostra altro', 'Mostra di più', 'Mehr anzeigen', 'Afficher plus', 'Voir plus'),
  ttAiLabel: /ai[- ]generated|generated (?:by|with) ai|contenut[oi] (?:generat[oi]|creat[oi]) (?:dall['’]\s*|da\s+)?(?:ia|ai|intelligenza artificiale)|(?:ia|ai)[- ]generat|ki[- ]generiert|mit ki (?:erstellt|generiert)|contenus? généré(?:s)? par (?:l['’]\s*)?ia/i,
  ttAiLabelConfirm: EXACT_TEXT_ONE_OF('Turn on', 'Attiva', 'Einschalten', 'Activer'),
  igAdvancedSettings: EXACT_TEXT_ONE_OF('Advanced settings', 'Impostazioni avanzate', 'Erweiterte Einstellungen', 'Paramètres avancés'),
  igAiLabel: /\bai label\b|add ai label|etichetta (?:ia|ai)|aggiungi etichetta (?:ia|ai)|ki[- ]kennzeichnung|étiquette ia|label ia/i,
  ttPublicVisibility: EXACT_TEXT_ONE_OF('Tutti', 'Everyone', 'Alle', 'Tout le monde', 'Public', 'Pubblico', 'Öffentlich'),
  ttContentChecksTitle: /Attivare i controlli automatici dei contenuti\?|Turn on automatic content checks\?|Automatische Inhaltsprüfungen aktivieren\?|Automatische Inhaltskontrollen aktivieren\?|Activer les contrôles automatiques du contenu\s*\?/i,
  ttContentChecksCancel: EXACT_TEXT_ONE_OF('Annulla', 'Cancel', 'Abbrechen', 'Annuler'),
  ttUnsavedDraftTitle: /video.*(?:non è stato salvato|was not saved|wurde nicht gespeichert|n.a pas été enregistré)/i,
  ttUnsavedDraftDiscard: EXACT_TEXT_ONE_OF('Scarta', 'Discard', 'Verwerfen', 'Supprimer'),
  ttCookieTitle: /Consentire i cookie da TikTok su questo browser\?|Allow cookies from TikTok on this browser\?|Cookies von TikTok in diesem Browser zulassen\?|Autoriser les cookies de TikTok sur ce navigateur\s*\?/i,
  ttCookieDecline: EXACT_TEXT_ONE_OF('Rifiuta i cookie opzionali', 'Reject optional cookies', 'Optionale Cookies ablehnen', 'Refuser les cookies facultatifs'),
  ttTourAction: EXACT_TEXT_ONE_OF('Ok', 'Last', 'Salta', 'Skip', 'Fine', 'Chiudi', 'Next', 'Avanti', 'Continua', 'Continue', 'Suivant', 'Weiter'),
  // Success wording only, matched ONLY inside TT_SUCCESS_TOAST: TikTok Studio
  // keeps "Manage your posts" in its navigation on every page, so neither that
  // phrase nor a page-wide text search can prove a press was published.
  ttConfirm: /your (?:video|post|photos?) (?:has|have) been (?:uploaded|posted|published)|(?:video|post) published|il tuo (?:video|post) è stato pubblicato|dein beitrag wurde veröffentlicht|votre publication a été publiée/i,
  // The current TikTok Studio upload flow can confirm a post with a modal on
  // the upload URL instead of a toast or redirect. Keep this scoped to a
  // dialog below so the title cannot be mistaken for ordinary page text.
  ttUploadConfirmDialog: /your (?:video|post) (?:has been|was) uploaded|(?:il )?(?:tuo )?video è stato caricato|(?:das |dein )?video wurde hochgeladen|(?:votre |la )?vidéo a été (?:mise en ligne|téléchargée)/i,
  ttConfirmUrl: /\/tiktokstudio\/content|\/creator-center\/content/,
  igChallengeText: /confirm it'?s you|help us confirm|suspicious login|conferma che sei tu|conferma la tua identità|attività sospetta|bestätige, dass du es bist|confirmez qu'il s'agit bien de vous/i,
  ttChallengeText: /verify to continue|drag the slider|trascina il cursore|verifica per continuare|schieberegler|faites glisser/i,
  ttLoginText: /log in to tiktok|accedi a tiktok|bei tiktok anmelden|se connecter à tiktok/i,
});

export const MAX_GUIDED_TOUR_STEPS = 12;

/**
 * The containers TikTok shows its post-publish success message in (a top
 * toast / live region). The confirmation text counts only inside one of
 * these, never anywhere on the page.
 */
export const TT_SUCCESS_TOAST = '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"], [class*="toast" i], [data-e2e*="toast"]';
export const TT_PROCESSING = '[role="progressbar"], [data-e2e="upload-progress"], [data-e2e*="progress" i]';
/**
 * TikTok Studio's upload card (2026-12): «job-….mp4 · 83%» with a cloud icon
 * while the file travels, «Caricato (11.69MB)» with a check icon once TikTok
 * has it. It has no progressbar role, so TT_PROCESSING does not see it.
 */
export const TT_UPLOAD_STATUS = '[data-e2e="upload_status_container"]';
export const TT_UPLOAD_DONE = '[data-icon="CheckCircleFill"], .info-status.success';
/** How the caption editor is read until TikTok stops writing into it. */
export const TIKTOK_CAPTION_SETTLE = Object.freeze({ intervalMs: 250, stableReads: 3, timeoutMs: 4_000 });

/**
 * Stable Firebase-configured assignment for the TikTok native-sound test.
 * The queue id is the experiment unit: a retry of the same post cannot move
 * between control and treatment, and the local default is always control.
 */
export function resolveTikTokMusicVariant({ queueId, env = process.env } = {}) {
  const mode = String(env?.TIKTOK_MUSIC_MODE || DEFAULT_TIKTOK_MUSIC_MODE).trim().toLowerCase();
  const rollout = Number(env?.TIKTOK_MUSIC_ROLLOUT_PERCENT);
  if (!queueId || mode !== 'trend' || !Number.isFinite(rollout) || rollout <= 0) return 'control';
  if (rollout >= 100) return 'treatment';
  const bucket = createHash('sha256').update(String(queueId)).digest().readUInt32BE(0) % 100;
  return bucket < Math.floor(rollout) ? 'treatment' : 'control';
}

export class RobotError extends Error {
  /**
   * @param {'login-required'|'challenge'|'selector-missing'|'ui-loading-timeout'|'upload-unsupported'|
   *   'confirmation-missing'|'download'|'browser'|'interstitial-unknown'|
   *   'cookie-banner-unreachable'|'account-mismatch'|'ai-label-missing'|'crop-not-original'|'story-rejected'|'story-too-long'|
   *   'story-selection'|'story-facebook-option'|'story-read-failed'|'ai-disclosure-missing'|'unexpected'} errorClass
   * @param {string} message
   * @param {{ step?: string, pressed?: boolean }} [extra]
   */
  constructor(errorClass, message, { step = '', pressed = false } = {}) {
    super(message);
    this.name = 'RobotError';
    this.errorClass = errorClass;
    this.step = step;
    this.pressed = pressed;
  }
}

export function classifyError(err) {
  if (err instanceof RobotError) return err;
  const wrapped = new RobotError('unexpected', String(err?.message || err));
  wrapped.stack = err?.stack;
  return wrapped;
}

/** Give larger/longer videos more processing time, with a bounded ceiling. */
export function timeoutForTikTokVideo(video, fallback = DEFAULT_TIMEOUTS.upload) {
  const bytes = Number(video?.bytes);
  const durationMs = Number(video?.durationMs);
  if (!Number.isFinite(bytes) || !Number.isFinite(durationMs) || bytes <= 0 || durationMs <= 0) return fallback;
  const transferMs = Math.ceil(bytes / (256 * 1024)) * 1_000;
  return Math.min(10 * 60_000, Math.max(60_000, 30_000 + transferMs + durationMs));
}

/** The confirmation step is entered only after the publish click was sent. */
export const PRESSED_STEPS = Object.freeze(['confirmation']);

/**
 * Run the publish click and wait for confirmation. The flow calls the marker
 * immediately after Playwright accepts the publish click; an intercepted or
 * blocked click therefore remains retryable instead of becoming unconfirmed.
 */
async function pressed(afterPress) {
  let pressSent = false;
  const markPressed = () => { pressSent = true; };
  try {
    return await afterPress(markPressed);
  } catch (err) {
    const e = classifyError(err);
    e.pressed = pressSent;
    throw e;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const diagnosticMetadata = new WeakMap();

function addDiagnosticMetadata(page, metadata) {
  if (!page || typeof page !== 'object') return;
  diagnosticMetadata.set(page, { ...(diagnosticMetadata.get(page) || {}), ...metadata });
}

/**
 * The first candidate locator that is visible (or attached), polling until
 * `timeout`. `guard` runs at every poll and may throw — that is how a login
 * wall or a challenge interrupts a wait at once instead of after the timeout.
 * Check every match of a candidate: React surfaces can leave an old hidden
 * toast/alert before the current visible one, and checking only `.first()`
 * would turn a visible confirmation into a false missing-confirmation error.
 */
export async function findFirst(candidates, { timeout = DEFAULT_TIMEOUTS.ui, state = 'visible', guard = null, interval = 250, unique = false } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (guard) await guard();
    for (const candidate of candidates) {
      const count = await candidate.count().catch(() => 0);
      if (unique && count !== 1) continue;
      for (let index = 0; index < count; index += 1) {
        const loc = candidate.nth(index);
        try {
          if (state === 'attached' ? (await loc.count()) > 0 : await loc.isVisible()) return loc;
        } catch {
          // detached while polling: try the next match
        }
      }
    }
    if (Date.now() >= deadline) return null;
    await sleep(interval);
  }
}

const UI_LOADING_SELECTOR = [
  '[role="progressbar"]',
  '[aria-busy="true"]',
  '[aria-label*="loading" i]',
  '[aria-label*="caricamento" i]',
  '[aria-label*="chargement" i]',
  '[aria-label*="laden" i]',
  '[data-testid*="spinner" i]',
  '[data-testid*="loading" i]',
  '[data-e2e*="loading" i]',
  '[class*="spinner" i]',
  '[class*="loading" i]',
].join(', ');

async function hasVisibleLoading(root) {
  if (typeof root.getAttribute === 'function' && typeof root.isVisible === 'function') {
    if ((await root.getAttribute('aria-busy').catch(() => null)) === 'true' && await root.isVisible().catch(() => false)) return true;
  }
  const indicators = root.locator(UI_LOADING_SELECTOR);
  const count = await indicators.count().catch(() => 0);
  for (let i = 0; i < count; i += 1) {
    if (await indicators.nth(i).isVisible().catch(() => false)) return true;
  }
  return false;
}

function activeInstagramComposerDialog(page) {
  if (!page || typeof page.locator !== 'function') return null;
  // The Create flow mounts its composer as the first visible dialog; notices
  // and other secondary dialogs must not broaden the loading signal.
  const dialogs = page.locator('[role="dialog"]:visible');
  return typeof dialogs.first === 'function' ? dialogs.first() : null;
}

export async function hasVisibleDialogLoading(dialog) {
  if (!dialog || typeof dialog.isVisible !== 'function') return false;
  if (!await dialog.isVisible().catch(() => false)) return false;
  return hasVisibleLoading(dialog);
}

export async function waitForDialogControl(page, candidates, { timeout = DEFAULT_TIMEOUTS.dialogLoading, state = 'visible', guard, step, name, dialog = null, unique = false } = {}) {
  const deadline = Date.now() + timeout;
  const composer = dialog || activeInstagramComposerDialog(page);
  for (;;) {
    if (guard) await guard();
    const control = await findFirst(candidates, { timeout: 0, state, unique });
    if (control) return control;
    const loading = await hasVisibleDialogLoading(composer);
    if (Date.now() >= deadline) {
      if (!loading) return null;
      throw new RobotError(
        'ui-loading-timeout',
        `the dialog remained in a loading state for ${timeout}ms before step "${name}"`,
        { step: name },
      );
    }
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }
}

const TIKTOK_UPLOAD_SURFACE_SELECTORS = Object.freeze([
  '#upload',
  '[data-e2e="upload"]',
  '[data-e2e*="upload" i]',
  '[data-testid*="upload" i]',
  '[class*="upload" i]',
]);

async function findTikTokUploadSurface(page) {
  for (const selector of TIKTOK_UPLOAD_SURFACE_SELECTORS) {
    const candidate = page.locator(selector).first();
    if ((await candidate.count().catch(() => 0)) > 0 && await candidate.isVisible().catch(() => false)) return candidate;
  }
  return page.locator('main').first();
}

async function waitForLoadingToSettle(root, { timeout = DEFAULT_TIMEOUTS.dialogLoading, guard, step, label } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (guard) await guard();
    if (!await hasVisibleLoading(root)) return;
    if (Date.now() >= deadline) {
      throw new RobotError('ui-loading-timeout', `${label} remained in a loading state for ${timeout}ms`, { step });
    }
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }
}

const INSTAGRAM_ACTIVE_CREATE_MENU_SELECTOR = [
  '[role="menu"]:visible',
  '[data-menu]:visible',
  '[data-popover]:visible',
  '[data-testid*="menu" i]:visible',
  '[data-testid*="popover" i]:visible',
].join(', ');

function instagramActiveCreateMenu(page) {
  return page.locator(INSTAGRAM_ACTIVE_CREATE_MENU_SELECTOR);
}

function instagramPostMenuCandidates(page) {
  const menu = instagramActiveCreateMenu(page);
  return [
    menu.getByRole('link', { name: RX.igPostMenu }),
    menu.getByRole('menuitem', { name: RX.igPostMenu }),
    menu.locator('a[href="#"]').filter({ hasText: RX.igPostMenu }),
    menu.locator('[role="menuitem"]').filter({ hasText: RX.igPostMenu }),
    menu.locator('[role="link"]').filter({ hasText: RX.igPostMenu }),
    // Instagram's active Create popover can render its Post row as a
    // roleless div. The icon remains explicitly labelled; scope it to the
    // active menu so a navigation/decoy Post cannot be clicked.
    menu.getByRole('img', { name: RX.igPostMenu }),
    // The current desktop popover is rendered as a roleless div without a
    // menu/data-popover attribute. Its icon is still an accessible image;
    // keep this fallback global. Where the rail has its own Post icon the
    // menu is never looked up: openInstagramCreate reports `direct`.
    page.locator('svg[aria-label="Post"]:visible').locator('..'),
    page.getByRole('img', { name: RX.igPostMenu }).locator('..'),
  ];
}

function instagramReelMenuCandidates(page) {
  const menu = instagramActiveCreateMenu(page);
  return [
    menu.getByRole('link', { name: RX.igReelMenu }),
    menu.getByRole('menuitem', { name: RX.igReelMenu }),
    menu.locator('a[href="#"]').filter({ hasText: RX.igReelMenu }),
    menu.locator('[role="menuitem"]').filter({ hasText: RX.igReelMenu }),
    menu.locator('[role="link"]').filter({ hasText: RX.igReelMenu }),
    // Keep Reel recognition independent from the Post fallback while still
    // supporting the same roleless icon shape in the active Create popover.
    menu.getByRole('img', { name: RX.igReelMenu }),
  ];
}

async function isEnabled(loc) {
  try {
    if (await loc.isDisabled()) return false;
    const aria = await loc.getAttribute('aria-disabled');
    return aria !== 'true';
  } catch {
    return false;
  }
}

async function waitEnabled(loc, { timeout, guard }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (guard) await guard();
    if (await isEnabled(loc)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(500);
  }
}

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

async function saveInterstitialDiagnostic(snap, label = 'interstitial-unknown') {
  try {
    await snap(label);
  } catch {
    // A diagnostic failure must not mask the fail-closed error.
  }
}

async function observeCookieBanner(root, blockedLocator = null) {
  let point = null;
  try {
    const box = blockedLocator ? await blockedLocator.boundingBox() : null;
    if (box && box.width > 0 && box.height > 0) point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  } catch {
    // The blocked control may detach while the banner is being upgraded.
  }
  return root.evaluate((host, coordinates) => {
    const defined = Boolean(customElements.get('tiktok-cookie-banner')) && host.matches(':defined');
    const shadowRootMode = host.shadowRoot ? 'open' : 'closed-or-not-ready';
    const visible = (node) => {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const contentVisible = Boolean(host.shadowRoot && [...host.shadowRoot.querySelectorAll('*')].some(visible));
    const hostVisible = visible(host);
    const hostBlocksControl = Boolean(coordinates && document.elementFromPoint(coordinates.x, coordinates.y) === host);
    return {
      cookieBannerState: defined ? (host.shadowRoot ? 'defined-open' : 'defined-closed') : 'not-defined',
      shadowRootMode,
      relevant: hostVisible || contentVisible || hostBlocksControl,
    };
  }, point).catch(() => ({ cookieBannerState: 'unknown', shadowRootMode: 'closed-or-not-ready', relevant: false }));
}

const isClickIntercepted = (err) => /intercepts pointer events|not receiving events|another element.*receives pointer events/i.test(String(err?.message || err));

export function clickHitTest(node, coordinates) {
  const top = document.elementFromPoint(coordinates.x, coordinates.y);
  const root = node.getRootNode();
  const shadowHost = root && root.host ? root.host : null;
  const clickableAncestor = node.closest?.('button, a, [role="button"], [role="link"]');
  const isTarget = top === node
    || Boolean(top && node.contains(top))
    || top === shadowHost
    || top === clickableAncestor;
  if (isTarget) return { ok: true };
  if (!top) return { ok: false, obstacle: 'no element at its center' };
  const interactive = 'input, button, select, textarea, a[href], [role="switch"], [role="checkbox"], [role="button"], [role="link"]';
  let widget = null;
  let ancestor = node.parentElement;
  for (let depth = 0; ancestor && depth < 3; depth += 1, ancestor = ancestor.parentElement) {
    const controls = ancestor.querySelectorAll(interactive);
    if (ancestor.matches(interactive) || controls.length !== 1 || controls[0] !== node) break;
    widget = ancestor;
  }
  if (widget?.contains(top)) return { ok: true, viaWidget: true };

  const text = String(top.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const identity = [top.tagName?.toLowerCase(), top.id ? `#${top.id}` : '', top.getAttribute?.('role') ? `[role="${top.getAttribute('role')}"]` : '', top.getAttribute?.('data-test-id') ? `[data-test-id="${top.getAttribute('data-test-id')}"]` : ''].filter(Boolean).join('');
  return { ok: false, obstacle: `${identity || 'element'}${text ? ` "${text}"` : ''}` };
}

async function checkClickable(locator, { step, label }) {
  let box;
  try {
    box = await locator.boundingBox();
  } catch {
    box = null;
  }
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new RobotError('selector-missing', `${label} has no clickable box`, { step: step?.get?.() || '' });
  }

  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  let hit;
  try {
    hit = await locator.evaluate(clickHitTest, point);
  } catch (err) {
    throw new RobotError('selector-missing', `${label} could not be checked before clicking: ${err?.message || err}`, { step: step?.get?.() || '' });
  }

  return hit;
}

async function ensureClickable(page, locator, { step, snap, label, platform, recovery = { used: false }, allowInterstitialRecovery = true }) {
  const hit = await checkClickable(locator, { step, label });
  if (hit?.ok) return hit;

  if (allowInterstitialRecovery && platform && !recovery.used) {
    recovery.used = true;
    await dismissKnownInterstitials({ page, platform, step, snap, timeout: DEFAULT_TIMEOUTS.optional, blockedLocator: locator });
    const retryHit = await checkClickable(locator, { step, label });
    if (retryHit?.ok) return retryHit;
    await saveInterstitialDiagnostic(snap);
    throw new RobotError(
      'interstitial-unknown',
      `${label} is blocked by an unrecognized overlay${retryHit?.obstacle ? `: ${retryHit.obstacle}` : ''}`,
      { step: step?.get?.() || '' },
    );
  }

  await saveInterstitialDiagnostic(snap);
  throw new RobotError(
    'interstitial-unknown',
    `${label} is blocked by an unrecognized overlay${hit?.obstacle ? `: ${hit.obstacle}` : ''}`,
    { step: step?.get?.() || '' },
  );
}

export async function clickChecked(page, locator, { step, snap, label = 'control', platform, allowInterstitialRecovery = true }) {
  const recovery = { used: !allowInterstitialRecovery };
  const click = (hit) => hit.viaWidget ? locator.click({ force: true }) : locator.click();
  const hit = await ensureClickable(page, locator, { step, snap, label, platform, recovery, allowInterstitialRecovery });
  try {
    await click(hit);
  } catch (err) {
    let retryIntercepted = false;
    if (isClickIntercepted(err) && platform && !recovery.used) {
      recovery.used = true;
      await dismissKnownInterstitials({ page, platform, step, snap, timeout: DEFAULT_TIMEOUTS.optional, blockedLocator: locator });
      const retryHit = await ensureClickable(page, locator, { step, snap, label, platform, recovery, allowInterstitialRecovery });
      try {
        await click(retryHit);
        return;
      } catch (retryErr) {
        if (!isClickIntercepted(retryErr)) throw retryErr;
        retryIntercepted = true;
      }
    }
    if (isClickIntercepted(err) || retryIntercepted) {
      await saveInterstitialDiagnostic(snap);
      throw new RobotError('interstitial-unknown', `${label} click was intercepted by an unrecognized overlay`, { step: step?.get?.() || '' });
    }
    throw err;
  }
}

/** Read the editor until TikTok stops writing into it (bounded); returns the last text read. */
async function settledEditorText(editor, { intervalMs, stableReads, timeoutMs } = TIKTOK_CAPTION_SETTLE) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let same = 0;
  for (;;) {
    let text;
    try {
      text = normalize(await editor.innerText());
    } catch {
      throw new RobotError('selector-missing', 'the caption editor could not be read', { step: 'caption' });
    }
    same = text === last ? same + 1 : 1;
    last = text;
    if (same >= stableReads || Date.now() >= deadline) return text;
    await sleep(intervalMs);
  }
}

async function fillTikTokCaption(page, editor, caption) {
  try {
    // fill() selects the whole editor before inserting: TikTok's pre-filled file name goes with it
    await editor.fill(String(caption));
  } catch {
    throw new RobotError('selector-missing', 'the TikTok caption editor could not be filled', { step: 'caption' });
  }
  if (/(?:^|\s)#[\p{L}\p{N}_]+$/u.test(String(caption))) {
    await page.keyboard.press('Escape');
  }
}

/**
 * The TikTok editor must hold exactly the queued caption. TikTok Studio writes
 * the uploaded file name into it on its own schedule («job-2026-12-18Cosa
 * cercano…», 19-12): when it does so after the fill, the editor is rewritten
 * ONCE, after it has settled, and checked again. Still different = stop,
 * nothing pressed.
 */
export async function ensureTikTokCaption(page, editor, caption, { settle = TIKTOK_CAPTION_SETTLE } = {}) {
  const expected = normalize(caption);
  let written;
  try {
    written = normalize(await editor.innerText());
  } catch {
    throw new RobotError('selector-missing', 'the caption editor could not be read after typing', { step: 'caption' });
  }
  if (written === expected) return { rewritten: false };
  await settledEditorText(editor, settle);
  await fillTikTokCaption(page, editor, caption);
  try {
    written = normalize(await editor.innerText());
  } catch {
    throw new RobotError('selector-missing', 'the caption editor could not be read after typing', { step: 'caption' });
  }
  if (written !== expected) {
    throw new RobotError('selector-missing', 'the caption editor does not exactly match the queued caption', { step: 'caption' });
  }
  return { rewritten: true };
}

/**
 * Fill TikTok's Draft.js editor in one input operation: repeated Enter/key
 * events can move text between blocks while TikTok updates the caption state.
 * Before the fill the editor is read until it is stable, so a file name that
 * TikTok is still writing lands before the fill, not after it.
 * Other publishers keep the human-paced line-by-line input. All routes still
 * verify that the editor contains the exact queued caption before publishing.
 */
export async function typeCaption(page, editor, caption, { human, clear = false, platform, step = null, snap = async () => {}, settle = TIKTOK_CAPTION_SETTLE } = {}) {
  const endsWithHashtag = /(?:^|\s)#[\p{L}\p{N}_]+$/u.test(String(caption));
  if (platform === 'tiktok') {
    await settledEditorText(editor, settle);
    await fillTikTokCaption(page, editor, caption);
    await ensureTikTokCaption(page, editor, caption, { settle });
    return;
  } else {
    await clickChecked(page, editor, { step, snap, platform, label: 'caption editor' });
    if (clear) {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await page.keyboard.press('Backspace');
      let cleared;
      try {
        cleared = await editor.innerText();
      } catch {
        throw new RobotError('selector-missing', 'the caption editor could not be read after clearing', { step: 'caption' });
      }
      if (normalize(cleared)) {
        throw new RobotError('selector-missing', 'the caption editor is not empty after clearing', { step: 'caption' });
      }
    }
    const lines = String(caption).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await page.keyboard.type(lines[i], { delay: human.typeDelay() });
      if (i < lines.length - 1) await page.keyboard.press('Enter');
    }
    if (platform === 'instagram' && endsWithHashtag) {
      await page.keyboard.type(' ');
      // a suggestion row reads «#tag 104.474 post»; its text content can join the two lines («#tag353 post»)
      const suggestions = page.getByText(/^#[\p{L}\p{N}_]+\s*[\d.,'\s]*\d\s*(?:[kKmM]\s*)?posts?$/iu);
      if (await findFirst([suggestions], { timeout: 0 })) {
        const dialog = page.getByRole('dialog');
        const heading = await findFirst([
          dialog.getByText(/^(?:Nuovo reel|New reel)$/i),
          // A header that contains Share or Close is not a safe click target.
          dialog.locator('header:not(:has(button, a[href], [role="button"], [role="link"], [tabindex]))'),
        ], { timeout: 0, unique: true });
        // If the title cannot be clicked, the next guarded action still checks for overlays.
        if (heading) await heading.click({ timeout: DEFAULT_TIMEOUTS.optional }).catch(() => {});
      }
    }
  }
  let written;
  try {
    written = normalize(await editor.innerText());
  } catch {
    throw new RobotError('selector-missing', 'the caption editor could not be read after typing', { step: 'caption' });
  }
  if (written !== normalize(caption)) {
    throw new RobotError('selector-missing', 'the caption editor does not exactly match the queued caption', { step: 'caption' });
  }
}

/**
 * Wait until TikTok Studio's upload card says the file is uploaded. TikTok
 * writes the file name into the caption while the file travels: a caption
 * written before the end can be rewritten under the robot (19-12, 83%).
 * No card (older layout) = nothing to wait for here; the Post button wait stays.
 */
export async function waitForTikTokUpload(page, { timeout, guard }) {
  await guard();
  const card = page.locator(TT_UPLOAD_STATUS).first();
  if ((await card.count().catch(() => 0)) === 0) return { observed: false };
  const done = card.locator(TT_UPLOAD_DONE).first();
  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    if (await done.isVisible().catch(() => false)) return { observed: true };
    if (Date.now() >= deadline) {
      throw new RobotError('ui-loading-timeout', 'TikTok is still uploading the video past the upload timeout', { step: 'processing' });
    }
    await sleep(250);
  }
}

async function waitForTikTokProcessing(page, { timeout, guard }) {
  await guard();
  const indicator = page.locator(TT_PROCESSING).first();
  if ((await indicator.count().catch(() => 0)) === 0 || !(await indicator.isVisible().catch(() => false))) return;
  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    if (!(await indicator.isVisible().catch(() => false))) return;
    if (Date.now() >= deadline) {
      throw new RobotError('ui-loading-timeout', 'TikTok keeps processing the video past the upload timeout', { step: 'processing' });
    }
    await sleep(250);
  }
}

/** Screenshot + HTML + a small meta file. Never throws: diagnosis must not mask the error. */
export async function captureDiagnostics(page, dir, label, meta = {}) {
  const saved = [];
  const pageMetadata = page && typeof page === 'object' ? diagnosticMetadata.get(page) : null;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return saved;
  }
  try {
    const file = path.join(dir, `${label}.png`);
    await page.screenshot({ path: file, fullPage: true, timeout: 15_000 });
    saved.push(file);
  } catch {
    // page gone
  }
  try {
    const file = path.join(dir, `${label}.html`);
    writeFileSync(file, await page.content(), 'utf8');
    saved.push(file);
  } catch {
    // page gone
  }
  try {
    const file = path.join(dir, `${label}.json`);
    let url = '';
    try {
      const u = new URL(page.url());
      url = `${u.origin}${u.pathname}`;
    } catch {
      // about:blank
    }
    writeFileSync(file, `${JSON.stringify({ url, ...(pageMetadata || {}), ...meta }, null, 2)}\n`, 'utf8');
    saved.push(file);
  } catch {
    // disk full
  }
  if (pageMetadata && page && typeof page === 'object') diagnosticMetadata.delete(page);
  return saved;
}

function stepTracker() {
  const t = { current: 'start' };
  return { set: (s) => (t.current = s), get: () => t.current };
}

async function textVisible(page, rx) {
  try {
    return await page.getByText(rx).first().isVisible();
  } catch {
    return false;
  }
}

export function instagramGuard(page, step) {
  return async () => {
    const url = page.url();
    if (/\/accounts\/login|\/accounts\/emailsignup/.test(url)) {
      throw new RobotError('login-required', 'Instagram shows its login page: the profile is not logged in', { step: step.get() });
    }
    if (/\/challenge\/|\/checkpoint\//.test(url) || (await textVisible(page, RX.igChallengeText))) {
      throw new RobotError('challenge', 'Instagram asks to confirm the identity of the account', { step: step.get() });
    }
    try {
      if (await page.locator('input[name="username"]').first().isVisible() && await page.locator('input[name="password"]').first().isVisible()) {
        throw new RobotError('login-required', 'Instagram shows a login form: the profile is not logged in', { step: step.get() });
      }
    } catch (err) {
      if (err instanceof RobotError) throw err;
    }
  };
}

export function tiktokGuard(page, step) {
  return async () => {
    const url = page.url();
    if (/\/login(?:\/|\?|$)/.test(url) || (await textVisible(page, RX.ttLoginText))) {
      throw new RobotError('login-required', 'TikTok shows its login page: the profile is not logged in', { step: step.get() });
    }
    try {
      if (await page.locator('#captcha-verify-container, .captcha_verify_container, .captcha-verify-container, [id^="captcha_container"]').first().isVisible()) {
        throw new RobotError('challenge', 'TikTok shows a captcha', { step: step.get() });
      }
    } catch (err) {
      if (err instanceof RobotError) throw err;
    }
    if (await textVisible(page, RX.ttChallengeText)) {
      throw new RobotError('challenge', 'TikTok asks to verify the account', { step: step.get() });
    }
  };
}

/** Normalize a TikTok handle without ever exposing session data. */
export function normalizeTikTokUsername(value) {
  return String(value || '').trim().replace(/^@+/, '').toLowerCase();
}

/**
 * Extract the authenticated creator handle from TikTok Studio's page context.
 * TikTok currently HTML-escapes this JSON inside the script tag, so accept
 * both the escaped server form and ordinary JSON used by local fixtures.
 */
export function extractTikTokAuthenticatedUsername(raw) {
  const text = String(raw || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&');
  const match = text.match(/["']uniqueId["']\s*:\s*["']([^"']+)["']/i);
  return normalizeTikTokUsername(match?.[1]);
}

/** Read only the current account identifier exposed by the Studio page. */
export async function readTikTokAuthenticatedUsername(page) {
  const context = page.locator('#__Creator_Center_Context__').first();
  if ((await context.count().catch(() => 0)) === 0) return '';
  return extractTikTokAuthenticatedUsername(await context.textContent().catch(() => ''));
}

/** Refuse to upload when Chrome is authenticated as a different TikTok account. */
export async function ensureTikTokAccount({ page, targetUsername = DEFAULT_TIKTOK_USERNAME, guard, timeout = DEFAULT_TIMEOUTS.ui }) {
  const expected = normalizeTikTokUsername(targetUsername);
  if (!expected) {
    throw new RobotError('account-mismatch', 'TikTok target account is not configured', { step: 'account' });
  }

  const deadline = Date.now() + timeout;
  let actual = '';
  for (;;) {
    await guard();
    actual = await readTikTokAuthenticatedUsername(page);
    if (actual) break;
    if (Date.now() >= deadline) {
      throw new RobotError('selector-missing', 'TikTok Studio did not expose the authenticated account identifier', { step: 'account' });
    }
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }

  if (actual !== expected) {
    throw new RobotError(
      'account-mismatch',
      `TikTok is authenticated as @${actual}, expected @${expected}; refusing to publish on the wrong account`,
      { step: 'account' },
    );
  }
  return actual;
}

async function visible(locator) {
  return Boolean(locator && await locator.isVisible().catch(() => false));
}

async function findVisible(candidates, { timeout = DEFAULT_TIMEOUTS.optional, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const candidate of candidates) {
      const count = await candidate.count().catch(() => 0);
      for (let i = 0; i < count; i += 1) {
        const loc = candidate.nth(i);
        if (await visible(loc)) return loc;
      }
    }
    if (Date.now() >= deadline) return null;
    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())));
  }
}

const TIKTOK_SOUND_BUTTON = 'button[data-button-name="sounds"]';
const TIKTOK_SOUND_SEARCH = [
  'Cerca suoni',
  'Search sounds',
  'Suche Sounds',
  'Rechercher des sons',
];
const TIKTOK_SOUND_TAB_FOR_YOU = EXACT_TEXT_ONE_OF('Per te', 'For You', 'Für dich', 'Pour toi');
const TIKTOK_SOUND_SAVE = EXACT_TEXT_ONE_OF('Salva', 'Save', 'Speichern', 'Enregistrer');

function musicSearchCandidates(page) {
  return TIKTOK_SOUND_SEARCH.map((placeholder) => page.locator(`input[placeholder="${placeholder}"]`));
}

/**
 * TikTok's music cards currently have no stable data-testid. Their contract
 * does have a stable shape: a cover image, the title/artist text and one or
 * more buttons, with the final button being the add/replace action. Scope the
 * structural fallback to the panel column beside the sound search field so a
 * preview or cover image cannot be mistaken for a track.
 */
async function findTikTokMusicCard({ page, search, guard, timeout = TIKTOK_MUSIC_TIMEOUT_MS }) {
  const deadline = Date.now() + timeout;
  const musicPanel = search.locator('xpath=ancestor::div[.//div[@role="listitem"][@data-item-id]][1]');
  for (;;) {
    await guard();

    const direct = await findVisible([
      musicPanel.locator('div[role="listitem"][data-item-id]'),
      musicPanel.locator('[data-e2e="music-card"]'),
      musicPanel.locator('[data-testid*="music-card" i]'),
      musicPanel.locator('[data-testid*="sound-card" i]'),
    ], { timeout: 0 });
    if (direct) {
      const buttons = direct.locator('button:visible');
      if (await buttons.count()) return { card: direct, label: normalize(await direct.innerText().catch(() => '')) };
    }

    const searchBox = await search.boundingBox().catch(() => null);
    if (searchBox) {
      const images = page.locator('img:visible');
      const count = await images.count().catch(() => 0);
      const candidates = [];
      for (let i = 0; i < count; i += 1) {
        const image = images.nth(i);
        const card = image.locator('xpath=ancestor::div[.//button][1]');
        const box = await card.boundingBox().catch(() => null);
        if (!box || box.y <= searchBox.y + searchBox.height || box.x < searchBox.x - 24 || box.x > searchBox.x + searchBox.width + 24 || box.width < 100 || box.height < 30) continue;
        const buttons = card.locator('button:visible');
        if (!(await buttons.count().catch(() => 0))) continue;
        const label = normalize(await card.innerText().catch(() => ''));
        if (!label) continue;
        candidates.push({ card, label, y: box.y });
      }
      candidates.sort((a, b) => a.y - b.y);
      if (candidates[0]) return candidates[0];
    }

    if (Date.now() >= deadline) {
      throw new RobotError('selector-missing', 'TikTok did not expose a usable sound in the native “Per te” library', { step: 'music' });
    }
    await sleep(Math.min(250, Math.max(1, deadline - Date.now())));
  }
}

function musicEvidence(music) {
  if (!music || music.variant !== 'treatment') return 'native-sound=control';
  const label = normalize(music.label).replace(/[\r\n]+/g, ' ').slice(0, 160);
  return `native-sound=${label || 'selected'}`;
}

function videoCreativeEvidence(video) {
  const variant = normalize(video?.creativeVariant).replace(/[\r\n]+/g, ' ').slice(0, 80);
  return `video-creative=${variant || 'legacy'}`;
}

/** Whether this queue entry's video must carry the platform's AI label. */
export function requiresAiLabel(video) {
  return AI_LABEL_CREATIVES.has(normalize(video?.creativeVariant));
}

/**
 * `SOCIAL_ROBOT_AI_LABEL_REQUIRED` (robot environment) overrides the default of
 * the flows (TikTok: required, Instagram: optional) for both platforms.
 * Unset or unrecognised = keep each platform's default.
 */
export function aiLabelOptions(env = process.env) {
  const aiLabelMode = resolveSocialAiLabelMode(env);
  const raw = String(env?.SOCIAL_ROBOT_AI_LABEL_REQUIRED ?? '').trim().toLowerCase();
  if (['false', '0', 'off', 'no'].includes(raw)) return { aiLabelMode, aiLabelRequired: false };
  if (['true', '1', 'on', 'yes'].includes(raw)) return { aiLabelMode, aiLabelRequired: true };
  return { aiLabelMode };
}

function aiLabelEvidence(aiLabel) {
  return `ai-label=${aiLabel || 'not-required'}`;
}

async function switchIsOn(control, timeout) {
  const aria = await control.getAttribute('aria-checked', { timeout }).catch(() => null);
  if (aria === 'true') return true;
  if (aria === 'false') return false;
  return control.isChecked({ timeout }).catch(() => null);
}

/**
 * The switches the AI-label text points at: by accessible name first, then the switches inside the nearest ancestor of
 * the label text. That last guess is only safe when the ancestor holds exactly ONE switch: with several, the first one
 * could be any other setting. `state.ambiguous` is set when the nearest ancestor holds more than one, and that
 * candidate then matches nothing: the caller stops with an error instead of clicking the first.
 */
function aiLabelSwitchCandidates(page, labelRx, state = { ambiguous: false }) {
  const nearest = page.getByText(labelRx).locator('xpath=ancestor::*[.//*[@role="switch"] or .//input[@type="checkbox"]][1]').locator('[role="switch"], input[type="checkbox"]');
  const near = {
    count: async () => {
      const n = await nearest.count();
      if (n > 1) { state.ambiguous = true; return 0; }
      return n;
    },
    nth: (index) => nearest.nth(index),
  };
  return [
    page.getByRole('switch', { name: labelRx }),
    page.getByRole('checkbox', { name: labelRx }),
    near,
  ];
}

/**
 * Turn the platform's «AI-generated content» label on for a synthetic video.
 *
 * Returns `'on'` (switched by the robot), `'already-on'`, or `'missing'` (no
 * such control on this account/layout). `missing` is a decision of the caller:
 * with `required` it throws BEFORE any press, so nothing is published without
 * the label; without it the post goes ahead and the journal records the gap.
 */
export async function ensureAiLabel({ page, platform, step, snap, guard, timeout = DEFAULT_TIMEOUTS.ui, required = true }) {
  step.set('ai-label');
  const labelRx = platform === 'tiktok' ? RX.ttAiLabel : RX.igAiLabel;
  // A rendered switch first: an `attached` match could be a control hidden
  // inside the collapsed section, which cannot be clicked. Only after the
  // expander has been tried is a visually hidden native input accepted.
  const ambiguity = { ambiguous: false };
  const look = (wait, state = 'visible') => findFirst(aiLabelSwitchCandidates(page, labelRx, ambiguity), { guard, timeout: wait, state });
  const refuseAmbiguous = async () => {
    if (!ambiguity.ambiguous) return;
    await snap('ai-label-ambiguous');
    // never click «the first» of several switches: it could be any other setting, so this stops even when the label is optional
    throw new RobotError('ai-label-missing', `${platform} “AI-generated content” label: the nearest group holds more than one switch, not clicking the first (ambiguous layout)`, { step: 'ai-label' });
  };
  let control = await look(DEFAULT_TIMEOUTS.optional);
  if (!control) {
    // The setting sits behind an expander: «Show more» (TikTok) / «Advanced settings» (Instagram).
    const expander = platform === 'tiktok' ? RX.ttShowMore : RX.igAdvancedSettings;
    await optionalClick([
      page.getByRole('button', { name: expander }),
      page.getByRole('tab', { name: expander }),
      page.getByText(expander),
    ], { page, platform, step, snap, guard, timeout: DEFAULT_TIMEOUTS.optional, label: `${platform} settings expander` });
    control = await look(Math.min(timeout, 8_000)) || await look(0, 'attached');
  }
  if (!control) await refuseAmbiguous();
  if (!control) {
    await snap('ai-label-missing');
    if (required) {
      throw new RobotError('ai-label-missing', `${platform} shows no “AI-generated content” control: not publishing a synthetic video without the label`, { step: 'ai-label' });
    }
    return 'missing';
  }
  if (await switchIsOn(control)) return 'already-on';
  await clickChecked(page, control, { step, snap, platform, label: `${platform} AI label switch` });
  if (platform === 'tiktok') {
    // TikTok asks once to confirm the label («Turn on»).
    await optionalClick([page.getByRole('dialog').getByRole('button', { name: RX.ttAiLabelConfirm })], {
      page, platform, step, snap, guard, timeout: DEFAULT_TIMEOUTS.optional, label: 'TikTok AI label confirmation',
    });
  }
  const deadline = Date.now() + Math.min(timeout, 8_000);
  for (;;) {
    if (await switchIsOn(control)) return 'on';
    if (Date.now() >= deadline) break;
    await sleep(250);
  }
  await snap('ai-label-not-on');
  if (required) {
    throw new RobotError('ai-label-missing', `${platform} “AI-generated content” switch did not turn on`, { step: 'ai-label' });
  }
  return 'missing';
}

/** Touch only a unique, visible automatic-caption control in the upload form. */
async function enableTikTokAutoCaptions(page, guard) {
  const name = /^(?:Auto(?:matic)? captions|Sottotitoli automatici|Didascalie automatiche|Automatische Untertitel|Sous-titres automatiques)$/iu;
  const control = page.getByRole('switch', { name }).or(page.getByRole('checkbox', { name })).filter({ visible: true });
  await guard();
  const count = await control.count();
  if (count === 0) return 'absent';
  if (count !== 1) return 'unconfirmed';
  const timeout = 1_500;
  const initial = await switchIsOn(control, timeout);
  if (initial === true) return 'on';
  if (initial !== false) return 'unconfirmed';
  try {
    await control.click({ timeout });
  } catch {
    // A missing/unstable optional switch is non-blocking. The normal guard still detects a login or challenge.
    await guard();
    return 'unconfirmed';
  }
  await guard();
  return await switchIsOn(control, timeout) ? 'on' : 'unconfirmed';
}

/** Add a native TikTok recommendation and leave the original-audio control intact. */
export async function ensureTikTokMusic({ page, musicVariant = 'control', human, snap = async () => {}, guard, step, timeout = TIKTOK_MUSIC_TIMEOUT_MS }) {
  if (musicVariant !== 'treatment') return { variant: 'control', source: 'original' };

  step.set('music');
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: DEFAULT_TIMEOUTS.optional });
  const sounds = await required(step, 'music-button', [
    page.locator(`${TIKTOK_SOUND_BUTTON}:visible`),
    page.getByRole('button', { name: TIKTOK_SOUND_TAB_FOR_YOU }),
    page.getByRole('button', { name: EXACT_TEXT_ONE_OF('Suoni', 'Sounds', 'Töne', 'Sons') }),
  ], { guard, timeout: DEFAULT_TIMEOUTS.ui });
  await clickChecked(page, sounds, { step, snap, platform: 'tiktok', label: 'TikTok native sound panel' });

  const search = await required(step, 'music-panel', musicSearchCandidates(page), { guard, timeout });
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: 0 });
  const forYou = await findVisible([page.getByText(TIKTOK_SOUND_TAB_FOR_YOU)], { timeout: 0 });
  if (!forYou) {
    throw new RobotError('selector-missing', 'TikTok native sound panel did not expose the “Per te” tab', { step: 'music' });
  }

  const selected = await findTikTokMusicCard({ page, search, guard, timeout });
  const add = selected.card.locator('button:visible').last();
  if (!(await add.count().catch(() => 0))) {
    throw new RobotError('selector-missing', 'TikTok sound card has no add control', { step: 'music' });
  }
  await snap('music-selection');
  await clickChecked(page, add, { step, snap, platform: 'tiktok', label: 'TikTok native sound add control' });
  await human.pause();

  const save = await required(step, 'music-save', [
    page.getByRole('button', { name: TIKTOK_SOUND_SAVE }),
    page.locator('button').filter({ hasText: TIKTOK_SOUND_SAVE }),
  ], { guard, timeout: DEFAULT_TIMEOUTS.ui });
  await clickChecked(page, save, { step, snap, platform: 'tiktok', label: 'TikTok sound editor save control' });

  const deadline = Date.now() + DEFAULT_TIMEOUTS.ui;
  for (;;) {
    await guard();
    if (!(await search.isVisible().catch(() => false))) break;
    if (Date.now() >= deadline) {
      throw new RobotError('selector-missing', 'TikTok did not close the native sound editor after saving', { step: 'music' });
    }
    await sleep(100);
  }
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: DEFAULT_TIMEOUTS.optional });
  const music = { variant: 'treatment', source: 'tiktok-native', tab: 'for_you', label: selected.label.slice(0, 200) };
  addDiagnosticMetadata(page, { tiktokMusic: music });
  await snap('music-applied');
  return music;
}

/**
 * Interstitials that the robot may close without changing account settings.
 * Dialogs are matched by role plus title; the title alternatives cover the
 * four account languages. TikTok's cookie banner is a custom element whose
 * visible shadow-DOM text is backed by `#tiktok-cookie-banner-config`.
 *
 * Joyride is deliberately structural: its portal and tooltip/alertdialog
 * markers identify an informational tour, while its button markers/text
 * identify only the safe advance/close actions.
 */
export const INTERSTITIAL_REGISTRY = Object.freeze({
  instagram: Object.freeze([
    Object.freeze({ id: 'instagram-not-now', surface: 'button', name: RX.notNow, safeAction: 'click' }),
    Object.freeze({ id: 'instagram-discard-post-confirmation', surface: 'dialog', role: 'dialog', title: RX.igDiscardPostTitle, name: RX.igKeepEditing, safeAction: 'keep-editing' }),
    Object.freeze({ id: 'instagram-video-reel-notice', surface: 'dialog', role: 'dialog', title: RX.igVideoReelNotice, name: RX.igNoticeAcknowledge, safeAction: 'click-dialog-acknowledge' }),
    Object.freeze({
      id: 'instagram-unsaved-post',
      surface: 'text-container',
      title: RX.igUnsavedPostTitle,
      name: RX.igUnsavedPostCancel,
      secondaryName: RX.igUnsavedPostDelete,
      safeAction: 'cancel-unsaved-post',
    }),
    Object.freeze({
      id: 'instagram-meta-account-ready',
      surface: 'text-container',
      title: RX.igMetaAccountReadyTitle,
      name: RX.igMetaAccountReadyContinue,
      safeAction: 'continue-meta-account',
    }),
  ]),
  tiktok: Object.freeze([
    // Cookie consent is always handled first: it can cover a tour action.
    Object.freeze({
      id: 'tiktok-cookie-banner',
      surface: 'banner',
      title: RX.ttCookieTitle,
      rootSelectors: Object.freeze(['tiktok-cookie-banner', '[data-e2e="cookie-banner"]', '[role="banner"]']),
      name: RX.ttCookieDecline,
      safeAction: 'decline-optional-cookies',
    }),
    Object.freeze({
      id: 'tiktok-content-checks',
      surface: 'dialog',
      role: 'dialog',
      title: RX.ttContentChecksTitle,
      safeAction: 'cancel-or-close',
    }),
    Object.freeze({
      id: 'tiktok-unsaved-draft',
      surface: 'dialog',
      role: 'dialog',
      title: RX.ttUnsavedDraftTitle,
      name: RX.ttUnsavedDraftDiscard,
      safeAction: 'discard-unsaved-draft',
    }),
    Object.freeze({
      id: 'tiktok-guided-tour',
      surface: 'guided-tour',
      rootSelectors: Object.freeze(['.react-joyride__tooltip', '#react-joyride-portal [role="alertdialog"]']),
      safeAction: 'advance-guided-tour',
    }),
  ]),
});

async function findKnownInterstitial(page, entry, timeout = DEFAULT_TIMEOUTS.optional, { blockedLocator = null } = {}) {
  if (entry.surface === 'button') {
    const button = await findVisible([page.getByRole('button', { name: entry.name })], { timeout });
    return button ? { root: button, action: button } : null;
  }

  if (entry.surface === 'dialog') {
    const deadline = Date.now() + timeout;
    const dialog = await findVisible([page.getByRole(entry.role).filter({ hasText: entry.title })], { timeout });
    if (!dialog) return null;
    if (!entry.name) return { root: dialog };
    const action = await findVisible([
      dialog.getByRole('button', { name: entry.name }),
      dialog.locator('button').filter({ hasText: entry.name }),
    ], { timeout: Math.max(DIALOG_ACTION_LOOKUP_TIMEOUT_MS, deadline - Date.now()) });
    return { root: dialog, action };
  }

  if (entry.surface === 'text-container') {
    const deadline = Date.now() + timeout;
    for (;;) {
      const containers = page.locator('div').filter({ hasText: entry.title });
      const matches = [];
      const count = await containers.count().catch(() => 0);
      for (let i = 0; i < count; i += 1) {
        const root = containers.nth(i);
        if (!await visible(root)) continue;
        const action = await findVisible([
          root.getByRole('button', { name: entry.name }),
          root.locator('button').filter({ hasText: entry.name }),
        ], { timeout: 0 });
        const secondary = entry.secondaryName
          ? await findVisible([
            root.getByRole('button', { name: entry.secondaryName }),
            root.locator('button').filter({ hasText: entry.secondaryName }),
          ], { timeout: 0 })
          : null;
        if (!action || (entry.secondaryName && !secondary)) continue;
        matches.push({ root, action, textLength: normalize(await root.innerText().catch(() => '')).length });
      }
      if (matches.length > 0) {
        matches.sort((a, b) => a.textLength - b.textLength);
        if (matches.length === 1 || matches[0].textLength < matches[1].textLength) return matches[0];
        return null;
      }
      if (Date.now() >= deadline) return null;
      await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
  }

  if (entry.surface === 'banner') {
    const titleInConfig = page.locator('#tiktok-cookie-banner-config').filter({ hasText: entry.title });
    const configPresent = (await titleInConfig.count().catch(() => 0)) > 0;
    for (const selector of entry.rootSelectors) {
      const isCookieHost = selector === 'tiktok-cookie-banner';
      if (isCookieHost) {
        const hosts = page.locator(selector);
        const count = await hosts.count().catch(() => 0);
        for (let i = 0; i < count; i += 1) {
          const root = hosts.nth(i);
          const state = await observeCookieBanner(root, blockedLocator);
          if (!state.relevant) continue;
          const action = await findVisible([
            // Page locators pierce TikTok's open shadow root even when the host has no box.
            page.locator('tiktok-cookie-banner button').filter({ hasText: entry.name }),
            page.getByRole('button', { name: entry.name }),
          ], { timeout: Math.min(Math.max(timeout, 0), TIKTOK_COOKIE_BANNER_ACTION_TIMEOUT_MS) });
          if (!action) return { root, action: null, unreachable: state };
          return { root, action };
        }
        continue;
      }

      const root = await findVisible([page.locator(selector)], { timeout: 0 });
      if (!root) continue;
      const title = await findVisible([
        root.getByText(entry.title),
        root.locator('h1, h2, h3, [role="heading"]').filter({ hasText: entry.title }),
      ], { timeout: 0 });
      if (!title && !configPresent) continue;
      const action = await findVisible([
        root.locator('button').filter({ hasText: entry.name }),
        root.getByRole('button', { name: entry.name }),
      ], { timeout: 0 });
      if (!action) {
        continue;
      }
      return { root, action };
    }
    return null;
  }

  if (entry.surface === 'guided-tour') {
    const root = await findVisible(entry.rootSelectors.map((selector) => page.locator(selector)), { timeout });
    if (!root) return null;
    const action = await findVisible([
      root.locator('[data-test-id="button-primary"]'),
      root.locator('[data-test-id="button-close"]'),
      root.locator('[data-test-id="button-skip"]'),
      root.getByRole('button', { name: RX.ttTourAction }),
      root.locator('button').filter({ hasText: RX.ttTourAction }),
    ], { timeout: 0 });
    return { root, action };
  }

  return null;
}

async function dismissKnownInterstitial({ page, platform, target, entry, step, snap }) {
  if (entry.safeAction === 'click' || entry.safeAction === 'decline-optional-cookies') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe action`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `safe action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'click-dialog-acknowledge') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe acknowledgement`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `acknowledge action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'keep-editing') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe keep-editing action`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `keep editing action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'discard-unsaved-draft') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe discard action`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `discard action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'cancel-unsaved-post') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe cancel action`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `safe cancel action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'continue-meta-account') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe continue action`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `continue action for ${entry.id}` });
    return;
  }

  if (entry.safeAction === 'cancel-or-close') {
    const cancel = await findVisible([
      target.root.getByRole('button', { name: RX.ttContentChecksCancel }),
      target.root.locator('button').filter({ hasText: RX.ttContentChecksCancel }),
    ], { timeout: 0 });
    if (cancel) {
      await clickChecked(page, cancel, { step, snap, platform, allowInterstitialRecovery: false, label: `cancel action for ${entry.id}` });
      return;
    }
    const close = await findVisible([target.root.locator('.common-modal-close, [data-e2e="modal-close"]')], { timeout: 0 });
    if (close) {
      await clickChecked(page, close, { step, snap, platform, allowInterstitialRecovery: false, label: `close action for ${entry.id}` });
      return;
    }
    throw new RobotError('interstitial-unknown', `known interstitial "${entry.id}" has no safe cancel or close control`, { step: step.get() });
  }

  if (entry.safeAction === 'advance-guided-tour') {
    if (!await visible(target.action)) {
      throw new RobotError('interstitial-unknown', `guided tour "${entry.id}" has no safe advance or close control`, { step: step.get() });
    }
    await clickChecked(page, target.action, { step, snap, platform, allowInterstitialRecovery: false, label: `safe action for ${entry.id}` });
    return;
  }

  throw new RobotError('interstitial-unknown', `interstitial "${entry.id}" has no registered safe action`, { step: step.get() });
}

/** Dismiss registered interstitials and fail closed on any other visible dialog. */
export async function dismissKnownInterstitials({ page, platform, step, snap = async () => {}, timeout = DEFAULT_TIMEOUTS.optional, blockedLocator = null }) {
  const entries = INTERSTITIAL_REGISTRY[platform] || [];
  const maxPasses = entries.length + MAX_GUIDED_TOUR_STEPS + 2;
  let settled = false;
  let tourSteps = 0;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let dismissed = false;
    const scanDeadline = Date.now() + (pass === 0 ? timeout : 0);
    for (const entry of entries) {
      const target = await findKnownInterstitial(page, entry, Math.max(0, scanDeadline - Date.now()), { blockedLocator });
      if (!target) continue;
      if (entry.safeAction === 'advance-guided-tour') {
        if (tourSteps >= MAX_GUIDED_TOUR_STEPS) {
          await saveInterstitialDiagnostic(snap);
          throw new RobotError('interstitial-unknown', `guided tour "${entry.id}" exceeded the ${MAX_GUIDED_TOUR_STEPS}-step safety limit`, { step: step.get() });
        }
        tourSteps += 1;
      }
      if (target.unreachable) {
        const { cookieBannerState, shadowRootMode } = target.unreachable;
        addDiagnosticMetadata(page, { cookieBannerState, shadowRootMode });
        await saveInterstitialDiagnostic(snap, 'cookie-banner-unreachable');
        throw new RobotError(
          'cookie-banner-unreachable',
          `TikTok cookie banner is visible but its "Rifiuta i cookie opzionali" control is unreachable after the bounded wait (state ${cookieBannerState}, shadow root ${shadowRootMode}). The owner must reject optional cookies once in the robot profile via VNC.`,
          { step: step.get() },
        );
      }
      const safeDialogActionReady = entry.surface === 'dialog'
        && ['click-dialog-acknowledge', 'keep-editing', 'discard-unsaved-draft'].includes(entry.safeAction)
        && await visible(target.action);
      if (safeDialogActionReady) {
        await dismissKnownInterstitial({ page, platform, target, entry, step, snap });
        await snap(`interstitial-${entry.id}-dismissed`);
      } else {
        await snap(`interstitial-${entry.id}`);
        await dismissKnownInterstitial({ page, platform, target, entry, step, snap });
      }
      dismissed = true;
    }
    if (!dismissed) {
      settled = true;
      break;
    }
  }

  if (!settled) {
    await saveInterstitialDiagnostic(snap);
    throw new RobotError('interstitial-unknown', 'registered interstitials did not settle within the safety limit', { step: step.get() });
  }

  if (platform !== 'tiktok') return;
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]');
  for (let i = 0, count = await dialogs.count().catch(() => 0); i < count; i += 1) {
    const dialog = dialogs.nth(i);
    if (!await visible(dialog)) continue;
    await snap('interstitial-unknown');
    const role = await dialog.getAttribute('role').catch(() => 'dialog');
    const text = normalize(await dialog.innerText().catch(() => ''));
    throw new RobotError(
      'interstitial-unknown',
      `TikTok shows an unrecognized ${role}${text ? `: "${text.slice(0, 240)}"` : ''}`,
      { step: step.get() },
    );
  }
}

async function required(step, name, candidates, opts = {}) {
  step.set(name);
  const { waitForDialog, ...findOpts } = opts;
  if (waitForDialog) {
    const early = await waitForDialogControl(waitForDialog.page, candidates, {
      timeout: waitForDialog.timeout,
      state: findOpts.state,
      guard: findOpts.guard,
      step: name,
      name,
      dialog: waitForDialog.dialog,
      unique: findOpts.unique,
    });
    if (early) return early;
  }
  const loc = await findFirst(candidates, findOpts);
  if (!loc) throw new RobotError('selector-missing', `no control found for step "${name}"`, { step: name });
  return loc;
}

const FAIL_CLOSED_INTERSTITIAL_ERRORS = Object.freeze(['interstitial-unknown', 'cookie-banner-unreachable']);

async function optionalClick(candidates, { timeout = DEFAULT_TIMEOUTS.optional, guard, page, platform, step, snap, label = 'optional control' } = {}) {
  const loc = await findFirst(candidates, { timeout, guard });
  if (loc) {
    try {
      await clickChecked(page, loc, { step, snap, platform, label });
    } catch (err) {
      if (err instanceof RobotError && FAIL_CLOSED_INTERSTITIAL_ERRORS.includes(err.errorClass)) throw err;
    }
  }
  return Boolean(loc);
}

const TIKTOK_VISIBILITY_CONTAINER = '[data-e2e="video_visibility_container"]';

/**
 * TikTok can remember a private default for the owner profile. Selecting the
 * public option is safe and deterministic; every other visibility choice is
 * rejected before the Post button can be pressed.
 */
export function isTikTokPublicVisibility(value) {
  return RX.ttPublicVisibility.test(normalize(value));
}

async function readTikTokVisibility(control) {
  return normalize(await control.innerText().catch(() => ''));
}

/** Ensure the upload composer is explicitly set to a public audience. */
export async function ensureTikTokPublicVisibility({ page, step, snap, guard, timeout = DEFAULT_TIMEOUTS.ui }) {
  step.set('visibility');
  const container = await findFirst([page.locator(TIKTOK_VISIBILITY_CONTAINER)], { guard, timeout });
  if (!container) {
    throw new RobotError('selector-missing', 'TikTok did not show the audience visibility control', { step: 'visibility' });
  }

  const control = await findFirst([
    container.getByRole('combobox'),
    container.locator('[role="combobox"]'),
    container.locator('button'),
  ], { guard, timeout });
  if (!control) {
    throw new RobotError('selector-missing', 'TikTok audience visibility control has no selectable button', { step: 'visibility' });
  }

  let current = await readTikTokVisibility(control);
  if (isTikTokPublicVisibility(current)) return current;

  await snap('visibility-before-publish');
  await clickChecked(page, control, { step, snap, platform: 'tiktok', label: 'TikTok audience visibility control' });
  const publicOption = await findFirst([
    page.getByRole('option', { name: RX.ttPublicVisibility }),
    page.getByRole('menuitem', { name: RX.ttPublicVisibility }),
    page.locator('[role="listbox"] [role="option"], [role="menu"] [role="menuitem"], [role="option"], [role="menuitem"]').filter({ hasText: RX.ttPublicVisibility }),
  ], { guard, timeout });
  if (!publicOption) {
    throw new RobotError('selector-missing', 'TikTok did not expose the public audience option', { step: 'visibility' });
  }
  await clickChecked(page, publicOption, { step, snap, platform: 'tiktok', label: 'TikTok public audience option' });

  const deadline = Date.now() + timeout;
  for (;;) {
    await guard();
    current = await readTikTokVisibility(control);
    if (isTikTokPublicVisibility(current)) return current;
    if (Date.now() >= deadline) {
      throw new RobotError('selector-missing', `TikTok audience remains non-public after selection ("${current || 'unknown'}")`, { step: 'visibility' });
    }
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }
}

export async function waitForInstagramReelPreview({ page, step, snap, guard, timeout = DEFAULT_TIMEOUTS.upload, dialog = null }) {
  step.set('reel-next-preview');
  const deadline = Date.now() + timeout;
  const candidates = [page.getByRole('button', { name: RX.igNext })];

  for (;;) {
    await guard();
    await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
    const next = await findFirst(candidates, { guard, timeout: 0 });
    if (next) return next;
    if (Date.now() >= deadline) {
      if (await hasVisibleDialogLoading(dialog || activeInstagramComposerDialog(page))) {
        throw new RobotError('ui-loading-timeout', `the Instagram Reel preview dialog remained in a loading state for ${timeout}ms`, { step: 'reel-next-preview' });
      }
      throw new RobotError('selector-missing', 'no control found for step "reel-next-preview"', { step: 'reel-next-preview' });
    }
    await sleep(Math.min(100, deadline - Date.now()));
  }
}

/** Require a vertical crop before advancing from the Reel preview. */
export async function ensureInstagramReelOriginalCrop({ page, dialog, step, snap, guard, timeout = DEFAULT_TIMEOUTS.optional }) {
  step.set('reel-crop');
  const fail = (message) => new RobotError('crop-not-original', message, { step: 'reel-crop' });
  const clickOptions = { step, snap, platform: 'instagram' };
  try {
    if (!dialog) throw fail('Instagram Reel composer dialog is missing');
    const control = await findFirst([
      dialog.locator('button').filter({ has: page.getByRole('img', { name: RX.igCropControl }) }),
    ], { guard, timeout: 0 });
    if (control) {
      await clickChecked(page, control, { ...clickOptions, label: 'Instagram Reel crop control' });
      const original = await findFirst([dialog.getByText(RX.igCropOriginal)], {
        guard, timeout: Math.min(timeout, DIALOG_ACTION_LOOKUP_TIMEOUT_MS), interval: 100,
      });
      const crop = original || await findFirst([dialog.getByText(RX.igCropVertical)], { guard, timeout: 0 });
      if (!crop) throw fail('Instagram Reel crop menu offers neither Original nor 9:16');
      await clickChecked(page, crop, { ...clickOptions, label: 'Instagram Reel vertical crop option' });
    }

    const deadline = Date.now() + timeout;
    for (;;) {
      await guard();
      const ratio = await dialog.locator('video:visible, img:visible').evaluateAll((media) => {
        let preview = null;
        for (const element of media) {
          const { width, height } = element.getBoundingClientRect();
          if (width <= 0 || height <= 0) continue;
          const video = element.tagName === 'VIDEO';
          if (!preview || (video && !preview.video)
            || (video === preview.video && width * height > preview.width * preview.height)) {
            preview = { width, height, video };
          }
        }
        return preview ? preview.height / preview.width : null;
      });
      if (ratio >= 1.5) return 'original';
      if (Date.now() >= deadline) {
        const measured = ratio === null ? 'unavailable' : ratio.toFixed(2);
        throw fail(`Instagram Reel preview is not vertical (height/width: ${measured}, crop control: ${control ? 'found' : 'missing'})`);
      }
      await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
  } finally {
    await saveInterstitialDiagnostic(snap, 'reel-crop');
  }
}

const INSTAGRAM_PROFILE_LABEL = /^(profile|profilo|profil|perfil)$/i;

/**
 * Where the signed-in account's own links lead, outside the feed and any dialog.
 * The collapsed rail names that link after the avatar, not «Profilo», so both
 * count; feed and suggestion links never do.
 */
async function instagramOwnProfilePaths(page) {
  return page.locator('a[href]').evaluateAll((links, label) => {
    const named = new RegExp(label, 'i');
    return [...new Set(links
      .filter((link) => link.getClientRects().length > 0
        && !link.closest('main, [role="main"], article, [role="dialog"]')
        && (link.querySelector('img') || named.test((link.getAttribute('aria-label') || link.textContent || '').trim())))
      .map((link) => {
        // the anchor's own URL parts never throw, whatever the href says
        return link.origin === window.location.origin ? link.pathname.toLowerCase().replace(/\/?$/, '/') : link.href;
      }))];
  }, INSTAGRAM_PROFILE_LABEL.source);
}

async function ensureInstagramAccount(page, startUrl, step, guard, timeout) {
  const origin = new URL(startUrl).origin;
  const deadline = Date.now() + timeout;
  // The page hydrates in parts: our links alone, twice in a row, are the proof.
  // Anything else waits until the deadline and is then refused.
  let matches = 0;
  for (;;) {
    if (guard) await guard();
    const paths = await instagramOwnProfilePaths(page).catch(() => []);
    matches = paths.length === 1 && paths[0] === '/frontaliereticino/' ? matches + 1 : 0;
    if (matches >= 2 || Date.now() >= deadline) break;
    await sleep(250);
  }
  const cookies = (await page.context().cookies(page.url())).filter(({ name }) => name === 'ds_user_id');
  if (new URL(page.url()).origin !== origin || matches < 2
      || cookies.length !== 1 || !/^\d+$/.test(cookies[0].value)) {
    throw new RobotError('account-mismatch', 'the authenticated Instagram profile could not be verified', { step: step.get() });
  }
  return cookies[0].value;
}

/** The post's ID from Instagram's own answer, or the one check that refused it. */
export function instagramConfigureMedia(payload, account, captions) {
  const media = payload?.media;
  if (payload?.status !== 'ok' || !media) return { refused: 'status' };
  // A numeric `pk` has already lost its last digits in JSON.parse: the string
  // form `<pk>_<account>` in `id` is the other exact source.
  const fromId = /^(\d+)_(\d+)$/.exec(typeof media.id === 'string' ? media.id : '');
  const id = typeof media.pk === 'string' ? media.pk : fromId?.[2] === account ? fromId[1] : '';
  if (!/^\d+$/.test(id)) return { refused: 'id' };
  const author = media.user?.pk ?? media.user?.pk_id ?? media.user?.id ?? fromId?.[2] ?? '';
  if (String(author) !== account) return { refused: 'author' };
  if (typeof media.caption?.text !== 'string' || !captions.has(instagramCaptionText(media.caption.text))) return { refused: 'caption' };
  return { id };
}

/** Name of a publishing request, without its parameters: what the journal keeps when no ID was read. */
export function instagramRequestName(rawUrl, friendlyName = '') {
  const url = new URL(rawUrl);
  if (!/(^|\.)instagram\.com$/.test(url.hostname)) return '';
  if (/graphql/.test(url.pathname)) return /media|clip|post|publish|share|create/i.test(friendlyName) ? `graphql:${friendlyName.slice(0, 80)}` : '';
  return /media|clip|configure/.test(url.pathname) ? `${url.hostname}${url.pathname.replace(/\d{4,}/g, 'N')}`.slice(0, 120) : '';
}

function instagramCaptionText(value) {
  return String(value).replace(/\r\n/g, '\n').trim();
}

/** Observe only the request attributable to the account and caption being sent. */
async function pressInstagramShare({ page, share, editor, caption, account, step, snap, guard, timeout, label }) {
  return pressed(async (markPressed) => {
    await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
    // The contenteditable may serialize blank lines differently from the
    // queued caption. Both strings are read before Share and compared exactly.
    const renderedCaption = await editor.innerText();
    if (normalize(renderedCaption) !== normalize(caption)) {
      throw new RobotError('selector-missing', 'the Instagram caption changed before Share', { step: step.get() });
    }
    const captions = new Set([instagramCaptionText(caption), instagramCaptionText(renderedCaption)]);
    const matches = new Set();
    const refused = new Set();
    const seen = new Set();
    const pending = [];
    const listen = (response) => {
      const url = new URL(response.url());
      if (response.request().method() === 'POST' && seen.size < 12) {
        const name = instagramRequestName(url.href, response.request().headers()['x-fb-friendly-name']);
        if (name) seen.add(`${name} ${response.status()}`);
      }
      if (url.origin !== new URL(page.url()).origin
          || !/^\/api\/v1\/media\/configure(?:_to_clips)?\/$/.test(url.pathname)
          || response.request().method() !== 'POST' || response.status() !== 200) return;
      pending.push(response.json().then((body) => {
        const read = instagramConfigureMedia(body, account, captions);
        if (read.id) matches.add(read.id);
        else refused.add(read.refused);
      }).catch(() => { refused.add('body'); }));
    };
    page.on('response', listen);
    try {
      await clickChecked(page, share, { step, snap, platform: 'instagram', label });
      markPressed();
      step.set('confirmation');
      const confirmation = await findFirst([page.getByText(RX.igConfirm)], { timeout, guard });
      if (!confirmation) {
        throw new RobotError('confirmation-missing', 'Share was pressed but Instagram showed no confirmation', { step: 'confirmation', pressed: true });
      }
      const evidence = normalize(await confirmation.innerText().catch(() => 'confirmation visible'));
      // Only a bounded observation after visible confirmation, with no second click.
      await sleep(Math.min(1_000, timeout));
      page.off('response', listen);
      await Promise.race([Promise.all(pending), sleep(Math.min(1_000, timeout))]);
      await snap('confirmed');
      return {
        status: 'published',
        evidence,
        ...(matches.size === 1
          ? { mediaId: [...matches][0] }
          : { mediaIdMissing: { refused: matches.size ? ['ambiguous'] : [...refused], seen: [...seen] } }),
      };
    } finally {
      page.off('response', listen);
    }
  });
}

// Since December 2026 the rail has no «Crea»: «Post», «Video in diretta» and «Inserzione» sit in it as entries of their
// own. The anchor is outside the feed and any dialog, so a post in the feed never stands in for it.
const INSTAGRAM_RAIL_POST_SELECTOR = ['Post', 'Beitrag', 'Publication']
  .map((label) => `a[href="#"]:not(main a):not([role="main"] a):not(article a):not([role="dialog"] a):has(svg[aria-label="${label}"])`)
  .join(', ');

/** Open the composer. `direct` means the rail's own «Post» entry was used: there is no menu to choose from. */
async function openInstagramCreate(page, { step, snap, human, guard, timeout, label }) {
  const create = await required(step, 'create', [
    page.getByRole('link', { name: RX.igCreate }),
    page.getByRole('button', { name: RX.igCreate }),
    page.locator('svg[aria-label="New post"], svg[aria-label="Nuovo post"], svg[aria-label="Neuer Beitrag"], svg[aria-label="Nouvelle publication"]'),
    page.locator(INSTAGRAM_RAIL_POST_SELECTOR),
  ], { guard, timeout });
  const direct = await create.evaluate((element, selector) => element.matches(selector), INSTAGRAM_RAIL_POST_SELECTOR);
  await clickChecked(page, create, { step, snap, platform: 'instagram', label });
  await human.pause();
  return { direct };
}

/** Publish one video through Instagram's Reel composer. */
async function instagramReelFlow({ page, files, caption, video, dryRun, human, snap, startUrl = INSTAGRAM_HOME, aiLabelRequired = false, aiLabelMode = 'on', timeouts = {}, step = stepTracker() }) {
  const t = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const guard = instagramGuard(page, step);
  const dialogWait = { page, timeout: t.dialogLoading, dialog: activeInstagramComposerDialog(page) };
  step.set('open');
  await page.goto(startUrl, { waitUntil: 'domcontentloaded' });
  await guard();
  await human.pause();
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: t.optional });

  const account = await ensureInstagramAccount(page, startUrl, step, guard, t.ui);
  const { direct } = await openInstagramCreate(page, { step, snap, human, guard, timeout: t.ui, label: 'Instagram create control for Reel' });

  step.set('create-menu');
  const reelMenu = direct ? null : await findFirst([
    ...instagramReelMenuCandidates(page),
  ], { guard, timeout: t.optional });
  if (reelMenu) {
    await snap('create-menu');
    await clickChecked(page, reelMenu, { step, snap, platform: 'instagram', label: 'Instagram Reel menu item' });
    await human.pause();
  } else {
    // Instagram currently exposes video publishing under the Post entry for
    // some professional accounts. That composer still creates a Reel for a
    // video, but it does not render a separate Reel menu item. Keep the
    // explicit Reel path preferred and use the normal Post entry only as this
    // bounded, video-validated fallback; a missing menu is still allowed for
    // layouts that opened the upload dialog directly.
    const postMenu = direct ? null : await findFirst(instagramPostMenuCandidates(page), { guard, timeout: t.optional });
    if (postMenu) {
      await snap('create-menu');
      await clickChecked(page, postMenu, { step, snap, platform: 'instagram', label: 'Instagram Post menu fallback for Reel' });
      await human.pause();
    }
  }

  const input = await required(step, 'reel-upload', [
    page.locator('div[role="dialog"] input[type="file"][accept*="video" i]'),
    page.locator('form[enctype="multipart/form-data"] input[type="file"][accept*="video" i]'),
    page.locator('input[type="file"][accept*="video" i]'),
    page.locator('div[role="dialog"] input[type="file"]'),
    // Some current desktop builds omit both the dialog wrapper and accept
    // attribute from the shared media input. The upload dialog is already
    // scoped by the preceding Create click, so this final fallback remains
    // bounded to the one visible file control.
    page.locator('input[type="file"]'),
  ], { guard, timeout: t.ui, state: 'attached', unique: true, waitForDialog: dialogWait });
  const accept = String((await input.getAttribute('accept').catch(() => '')) || '');
  if (accept && !/video(?:\/|,|\s|$)/i.test(accept)) {
    throw new RobotError('upload-unsupported', `Instagram Reel upload field does not accept video/*: "${accept}"`, { step: 'reel-upload' });
  }
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
  await input.setInputFiles(files);
  await human.pause();
  // The first video upload on some accounts opens an informational Reel notice
  // over the preview. It changes no setting; dismiss it only when its exact
  // dialog title and bounded acknowledgement control are both present.
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: t.optional });

  // Instagram has shipped both a one-Next and a two-Next Reel editor. Try the
  // first transition, then only look for a second one when the caption editor
  // is not present yet; never guess a publish control.
  // Video processing can outlast the ordinary UI timeout. Waiting for the
  // first transition with the bounded upload timeout keeps slow valid uploads
  // alive without allowing the flow to wait indefinitely.
  const firstNext = await waitForInstagramReelPreview({ page, step, snap, guard, timeout: t.upload, dialog: dialogWait.dialog });
  const crop = await ensureInstagramReelOriginalCrop({ page, dialog: dialogWait.dialog, step, snap, guard, timeout: t.optional });
  step.set('reel-next-preview');
  await clickChecked(page, firstNext, { step, snap, platform: 'instagram', label: 'Instagram Reel preview next' });
  await human.pause();

  let editor = await findFirst([
    page.getByRole('textbox', { name: RX.igCaption }),
    page.locator('div[role="dialog"] div[contenteditable="true"][aria-label]'),
  ], { guard, timeout: t.optional });
  if (!editor) {
    const secondNext = await required(step, 'reel-next-edit', [page.getByRole('button', { name: RX.igNext })], { guard, timeout: t.ui, waitForDialog: dialogWait });
    await clickChecked(page, secondNext, { step, snap, platform: 'instagram', label: 'Instagram Reel edit next' });
    await human.pause();
    editor = await required(step, 'reel-caption', [
      page.getByRole('textbox', { name: RX.igCaption }),
      page.locator('div[role="dialog"] div[contenteditable="true"][aria-label]'),
    ], { guard, timeout: t.ui, waitForDialog: dialogWait });
  }

  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
  await typeCaption(page, editor, caption, { human, platform: 'instagram', step, snap });
  await human.pause();

  // A synthetic-voice explainer gets Instagram's AI label where the account
  // offers it; elsewhere the gap is recorded in the journal (not required by
  // default, unlike TikTok: SOCIAL_ROBOT_AI_LABEL_REQUIRED).
  let aiLabel = null;
  if (requiresAiLabel(video)) {
    aiLabel = aiLabelMode === 'off'
      ? 'not-required'
      : await ensureAiLabel({ page, platform: 'instagram', step, snap, guard, timeout: t.ui, required: aiLabelRequired });
  }

  const share = await required(step, 'reel-share-button', [page.getByRole('button', { name: RX.igShare })], { guard, timeout: t.ui, waitForDialog: dialogWait });
  if (!(await waitEnabled(share, { timeout: t.ui, guard }))) {
    throw new RobotError('selector-missing', 'the Instagram Reel Share button stays disabled', { step: 'reel-share-button' });
  }
  await snap('ready-to-publish');
  if (dryRun) return { status: 'dry-run', step: 'reel-share-button', crop, ...(aiLabel ? { aiLabel } : {}) };

  step.set('publish');
  const result = await pressInstagramShare({
    page, share, editor, caption, account, step, snap, guard, timeout: t.confirm, label: 'Instagram Reel Share control',
  });
  return {
    ...result,
    evidence: `${result.evidence}; crop=${crop}${aiLabel ? `; ${aiLabelEvidence(aiLabel)}` : ''}`,
    crop,
    ...(aiLabel ? { aiLabel, creativeVariant: video?.creativeVariant } : {}),
  };
}

/**
 * @param {{ page: import('playwright').Page, files: string[], caption: string,
 *   dryRun: boolean, human: { pause: () => Promise<void>, typeDelay: () => number },
 *   snap: (label: string) => Promise<unknown>, startUrl?: string,
 *   video?: object, timeouts?: Partial<typeof DEFAULT_TIMEOUTS>, step?: ReturnType<typeof stepTracker> }} opts
 */
export async function instagramFlow(opts) {
  if (opts?.video) return instagramReelFlow(opts);
  return instagramPostFlow(opts);
}

async function instagramPostFlow({ page, files, caption, dryRun, human, snap, startUrl = INSTAGRAM_HOME, timeouts = {}, step = stepTracker() }) {
  const t = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const guard = instagramGuard(page, step);
  const dialogWait = { page, timeout: t.dialogLoading, dialog: activeInstagramComposerDialog(page) };
  step.set('open');
  await page.goto(startUrl, { waitUntil: 'domcontentloaded' });
  await guard();
  await human.pause();
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: t.optional });

  const account = await ensureInstagramAccount(page, startUrl, step, guard, t.ui);
  const { direct } = await openInstagramCreate(page, { step, snap, human, guard, timeout: t.ui, label: 'Instagram create control' });
  // Newer layouts open a small menu (Post / Live / Ad) before the dialog.
  step.set('create-menu');
  const postMenu = direct ? null : await findFirst(instagramPostMenuCandidates(page), { guard, timeout: t.optional });
  if (postMenu) {
    await snap('create-menu');
    await clickChecked(page, postMenu, { step, snap, platform: 'instagram', label: 'Instagram Post menu item' });
    await human.pause();
  }

  const input = await required(step, 'upload', [
    page.locator('div[role="dialog"] input[type="file"]'),
    page.locator('form[enctype="multipart/form-data"] input[type="file"]'),
    page.locator('input[type="file"][accept*="image" i]'),
    // Some current desktop builds omit both the dialog wrapper and the
    // accept attribute from the shared media input. The preceding Create
    // action bounds this fallback to the upload step; validate the input's
    // accept value below before handing it the queued images.
    page.locator('input[type="file"]'),
  ], { guard, timeout: t.ui, state: 'attached', unique: true, waitForDialog: dialogWait });
  const accept = String((await input.getAttribute('accept').catch(() => '')) || '');
  if (!acceptsInstagramImageUpload(accept)) {
    throw new RobotError('upload-unsupported', `Instagram post upload field does not accept image/*: "${accept}"`, { step: 'upload' });
  }
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
  await input.setInputFiles(files);
  await human.pause();

  for (const name of ['next-crop', 'next-edit']) {
    const next = await required(step, name, [page.getByRole('button', { name: RX.igNext })], { guard, timeout: t.ui, waitForDialog: dialogWait });
    await clickChecked(page, next, { step, snap, platform: 'instagram', label: `Instagram ${name} control` });
    await human.pause();
  }

  const editor = await required(step, 'caption', [
    page.getByRole('textbox', { name: RX.igCaption }),
    page.locator('div[role="dialog"] div[contenteditable="true"][aria-label]'),
  ], { guard, timeout: t.ui, waitForDialog: dialogWait });
  await dismissKnownInterstitials({ page, platform: 'instagram', step, snap, timeout: 0 });
  await typeCaption(page, editor, caption, { human, platform: 'instagram', step, snap });
  await human.pause();

  const share = await required(step, 'share-button', [
    page.getByRole('button', { name: RX.igShare }),
  ], { guard, timeout: t.ui, waitForDialog: dialogWait });
  if (!(await waitEnabled(share, { timeout: t.ui, guard }))) {
    throw new RobotError('selector-missing', 'the Share button stays disabled', { step: 'share-button' });
  }
  await snap('ready-to-publish');
  if (dryRun) return { status: 'dry-run', step: 'share-button' };

  step.set('publish');
  return pressInstagramShare({
    page, share, editor, caption, account, step, snap, guard, timeout: t.confirm, label: 'Instagram Share control',
  });
}

/** Same contract as instagramFlow. */
export async function tiktokFlow(opts) {
  const { page, startUrl = TIKTOK_UPLOAD, snap, timeouts = {}, step = stepTracker() } = opts;
  step.set('open');
  const open = (tab) => tab.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: timeouts.navigation ?? 30_000 });
  diagnosticMetadata.delete(page);
  try {
    await open(page);
  } catch (error) {
    if (error?.name !== 'TimeoutError') throw error;
    // Retire a pending navigation before another tab opens the same URL.
    await page.goto('about:blank', { waitUntil: 'commit', timeout: 5_000 }).catch(() => {});
    const retry = await page.context().newPage();
    try {
      await open(retry);
      addDiagnosticMetadata(retry, { tiktokOpenRetry: true });
      return await tiktokUploadFlow({ ...opts, page: retry, step, snap: (label) => snap(label, retry) });
    } catch (retryError) {
      await snap('retry-tab-error', retry).catch(() => {});
      throw retryError;
    } finally {
      await retry.close().catch(() => {});
    }
  }
  return tiktokUploadFlow({ ...opts, step });
}

async function tiktokUploadFlow({ page, files, caption, video, dryRun, human, snap, targetUsername = DEFAULT_TIKTOK_USERNAME, musicVariant = 'control', aiLabelRequired = true, aiLabelMode = 'on', timeouts = {}, step = stepTracker() }) {
  const baseTimeouts = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const t = { ...baseTimeouts, upload: timeoutForTikTokVideo(video, baseTimeouts.upload) };
  const guard = tiktokGuard(page, step);
  await guard();
  await human.pause();

  await ensureTikTokAccount({ page, targetUsername, guard, timeout: t.ui });

  step.set('upload');
  let input = null;
  for (let attempt = 0; attempt <= TIKTOK_UPLOAD_SHELL_RETRIES; attempt += 1) {
    await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: t.optional });
    input = await findFirst([page.locator('input[type="file"]')], { guard, timeout: t.ui, state: 'attached' });
    if (input) break;
    if (attempt === TIKTOK_UPLOAD_SHELL_RETRIES) break;

    // TikTok can answer the initial navigation with the SSR shell while its
    // Creator Center bundle is still loading. A single bounded reload recovers
    // that transient state without guessing a new upload control or bypassing
    // the account/interstitial guards.
    addDiagnosticMetadata(page, { tiktokUploadShellRetry: true });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.max(t.ui, 30_000) });
    await guard();
    await ensureTikTokAccount({ page, targetUsername, guard, timeout: t.ui });
  }
  if (!input) {
    // TikTok's upload route has no Create dialog; retain the bounded SSR-shell
    // reload above, then distinguish a persistent loading surface from a
    // genuinely missing file control before failing the retryable run.
    const uploadSurface = await findTikTokUploadSurface(page);
    await waitForLoadingToSettle(uploadSurface, { timeout: t.dialogLoading, guard, step: 'upload', label: 'TikTok upload surface' });
    throw new RobotError('selector-missing', 'no control found for step "upload"', { step: 'upload' });
  }
  const accept = String((await input.getAttribute('accept').catch(() => '')) || '');
  if (accept && !/video(?:\/|,|\s|$)/i.test(accept)) {
    throw new RobotError('upload-unsupported', `the upload field does not accept video/*: "${accept}"`, { step: 'upload' });
  }
  await input.setInputFiles(files);
  await human.pause();
  await waitForTikTokProcessing(page, { timeout: t.upload, guard });
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: t.optional });
  // A spoken video is its own audio track: a trending sound would replace it.
  const effectiveMusicVariant = TIKTOK_SPOKEN_CREATIVES.has(video?.creativeVariant) ? 'control' : musicVariant;
  const music = await ensureTikTokMusic({ page, musicVariant: effectiveMusicVariant, human, snap, guard, step, timeout: TIKTOK_MUSIC_TIMEOUT_MS });

  const editor = await required(step, 'caption', [
    page.locator('[data-e2e="caption_container"] [contenteditable="true"]'),
    page.locator('.public-DraftEditor-content[contenteditable="true"]'),
    page.getByRole('combobox').and(page.locator('[contenteditable="true"]')),
  ], { guard, timeout: t.upload });
  await waitForTikTokUpload(page, { timeout: t.upload, guard });
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: 0 });
  await typeCaption(page, editor, caption, { platform: 'tiktok', step, snap });
  await human.pause();
  await ensureTikTokPublicVisibility({ page, step, snap, guard, timeout: t.ui });
  let aiLabel = null;
  if (requiresAiLabel(video)) {
    aiLabel = aiLabelMode === 'off'
      ? 'not-required'
      : await ensureAiLabel({ page, platform: 'tiktok', step, snap, guard, timeout: t.ui, required: aiLabelRequired });
  }

  const captions = await enableTikTokAutoCaptions(page, guard);
  const post = await required(step, 'post-button', [
    page.locator('button[data-e2e="post_video_button"]'),
    page.getByRole('button', { name: RX.ttPost }),
  ], { guard, timeout: t.ui });
  if (!(await waitEnabled(post, { timeout: t.upload, guard }))) {
    throw new RobotError('selector-missing', 'the Post button stays disabled (upload not processed?)', { step: 'post-button' });
  }
  await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: t.optional });
  // the caption again, after visibility, AI label and Post wait: TikTok may have written into it meanwhile
  step.set('caption');
  await ensureTikTokCaption(page, editor, caption);
  step.set('post-button');
  await snap('ready-to-publish');
  if (dryRun) return { status: 'dry-run', step: 'post-button', music, captions, creativeVariant: video?.creativeVariant || 'legacy', ...(aiLabel ? { aiLabel } : {}) };

  step.set('publish');
  return pressed(async (markPressed) => {
    await post.scrollIntoViewIfNeeded();
    await sleep(Math.min(250, t.optional));
    await dismissKnownInterstitials({ page, platform: 'tiktok', step, snap, timeout: t.optional });
    // last read before the press: a different caption stops here, not pressed
    await ensureTikTokCaption(page, editor, caption);
    await clickChecked(page, post, { step, snap, platform: 'tiktok', label: 'TikTok Post control' });
    markPressed();
    // TikTok may ask once more ("content check still running — post now?").
    await optionalClick([page.getByRole('button', { name: RX.ttPostNow })], { page, platform: 'tiktok', step, snap, guard, timeout: 5_000, label: 'TikTok Post now control' });
    step.set('confirmation');
    const deadline = Date.now() + t.confirm;
    for (;;) {
      await guard();
      if (RX.ttConfirmUrl.test(page.url())) {
        await snap('confirmed');
        return { status: 'published', evidence: `redirected to ${new URL(page.url()).pathname}; ${videoCreativeEvidence(video)}; ${musicEvidence(music)}; captions=${captions}${aiLabel ? `; ${aiLabelEvidence(aiLabel)}` : ''}`, music, captions, creativeVariant: video?.creativeVariant || 'legacy', ...(aiLabel ? { aiLabel } : {}) };
      }
      const text = await findFirst([
        page.getByRole('dialog').filter({ hasText: RX.ttUploadConfirmDialog }),
        page.locator(TT_SUCCESS_TOAST).filter({ hasText: RX.ttConfirm }),
      ], { timeout: 1_000 });
      if (text) {
        const evidence = normalize(await text.innerText().catch(() => 'confirmation visible'));
        await snap('confirmed');
        return { status: 'published', evidence: `${evidence}; ${videoCreativeEvidence(video)}; ${musicEvidence(music)}; captions=${captions}${aiLabel ? `; ${aiLabelEvidence(aiLabel)}` : ''}`, music, captions, creativeVariant: video?.creativeVariant || 'legacy', ...(aiLabel ? { aiLabel } : {}) };
      }
      if (Date.now() >= deadline) break;
    }
    throw new RobotError('confirmation-missing', 'Post was pressed but TikTok showed no confirmation', { step: 'confirmation', pressed: true });
  });
}

/**
 * Look for an unconfirmed press in TikTok Studio's post list. Read-only: the
 * proof is a public, published row of the list API with the exact caption, so
 * a draft or a similar post can never release a hold.
 */
export async function findTikTokPublishedPost({ page, caption, startUrl = TIKTOK_CONTENT, timeout = TIKTOK_CONTENT_LOOKUP_MS, step = stepTracker() }) {
  const expected = normalize(caption);
  if (!expected) return null;
  const guard = tiktokGuard(page, step);
  let found = null;
  const onResponse = async (response) => {
    if (!TIKTOK_POST_LIST_API.test(response.url())) return;
    const payload = await response.json().catch(() => null);
    const row = (payload?.item_list || []).find((item) => (
      item?.status === TIKTOK_POST_STATUS_PUBLISHED
      && item?.visibility === TIKTOK_POST_VISIBILITY_PUBLIC
      && normalize(item?.desc) === expected
    ));
    if (row) found = row.item_id;
  };
  page.on('response', onResponse);
  try {
    step.set('open');
    await page.goto(startUrl, { waitUntil: 'domcontentloaded' });
    const deadline = Date.now() + timeout;
    for (;;) {
      await guard();
      if (found) return `published row ${found} in ${new URL(page.url()).pathname}`;
      if (Date.now() >= deadline) return null;
      await sleep(1_000);
    }
  } finally {
    page.off('response', onResponse);
  }
}

export const FLOWS = Object.freeze({ instagram: instagramFlow, tiktok: tiktokFlow });
export { stepTracker };
