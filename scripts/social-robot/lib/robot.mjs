/**
 * robot.mjs — one run of the social robot, with every side effect injected.
 *
 * Per platform: pick the next post from the queue on origin/main (the same
 * queue the API posters fill — scripts/lib/social-publish-queue.mjs), download
 * its slides (Instagram) or verified MP4 (TikTok) from the site's CDN, drive
 * the platform's web flow in the owner's
 * profile, and:
 *   - dry run: stop at the publish button (screenshot), record nothing but a
 *     `dry-run` line in the local journal;
 *   - publish: press, and only with the platform's confirmation on the page
 *     dispatch social-robot-confirm.yml, which moves the entry into the
 *     ledger on main. A press without confirmation is `unconfirmed`: never
 *     pressed again automatically, an issue asks a human to look, and the
 *     platform is held — nothing else is pressed there — until a human
 *     settles it.
 * Any error: screenshot + HTML in the diagnostics folder, one issue with a
 * stable title per platform (github-issue-creator.mjs dedups and comments),
 * no retry in the same run; a login wall or a challenge pauses the platform.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import {
  SOCIAL_CHANNELS,
  isAllowedImageUrl,
  isAllowedVideoUrl,
  isConfirmedInLedger,
  parseLedger,
  parseQueue,
  selectNextPending,
} from '../../lib/social-publish-queue.mjs';
import { buildInstagramEngagementBrief, formatInstagramEngagementBrief } from '../../lib/instagram-engagement.mjs';
import {
  markSocialPublishReservationPublished,
  releaseSocialPublishReservation,
  reserveSocialPublishBatch,
  socialPublishContentFingerprint,
  socialPublishReservationKey,
} from '../../lib/social-publish-reservations.mjs';
import {
  BETWEEN_PLATFORMS_MS,
  BETWEEN_POST_AND_STORY_MS,
  BLOCKING_ERROR_CLASSES,
  HUMAN_DELAY_MS,
  MAX_POSTS_PER_DAY_PER_PLATFORM,
  MAX_STORIES_PER_DAY,
  MAX_POSTS_PER_RUN_PER_PLATFORM,
  ROBOT_TIME_ZONE,
  STORY_CHANNEL,
  TYPING_DELAY_MS,
  blockedQueueIds,
  openUnconfirmed,
  pauseChannel,
  pausedUntil,
  pendingConfirmations,
  pendingStoryPlans,
  pressedToday,
  randomBetween,
  unsettledLedgerKeys,
} from './cadence.mjs';
import { TIKTOK_VIDEO_CONTENT_TYPE } from '../../lib/social-carousel-video.mjs';
import { PRESSED_STEPS, classifyError, RobotError } from './flows.mjs';
import { FINAL_STORY_ERROR_CLASSES, declaresAiDisclosureInVideo } from './instagram-story.mjs';

export const SITE_REPO = 'valerielinc-ops/frontaliere-si-o-no';
export const CONFIRM_WORKFLOW = 'social-robot-confirm.yml';
export const PLATFORM_LABEL = Object.freeze({ instagram: 'Instagram', tiktok: 'TikTok', [STORY_CHANNEL]: 'storia Instagram' });

/** Stable issue title per platform: the creator's 60-char prefix dedup keeps one thread. */
export function issueTitleFor(channel) {
  return `Robot social: pubblicazione ${PLATFORM_LABEL[channel] || channel} non riuscita`;
}

/** A press followed by any error (not only a missing confirmation) leaves the post possibly online. */
/** A held channel is reported again at this pace until someone settles it. */
const HELD_REPORT_INTERVAL_MS = 24 * 3600_000;
const NEXT_STEP_AFTER_PRESS = 'Il bottone di pubblicazione è stato premuto prima dell\'errore: controllare a mano sul profilo se il post è online. Se sì, registrarlo con `gh workflow run social-robot-confirm.yml` (input del journal); se no, aggiungere `resolvedAt` alla riga `unconfirmed` del journal del robot (o cancellarla). Il robot resta fermo su questa piattaforma finché la riga non è risolta.';

const STORY_PRESSED_STEP = 'Share è stato premuto nel compositore storie di Business Suite senza una prova visibile. Controllare a mano in Business Suite (Contenuti → Storie attive) se la storia è online. Se sì, registrarla con `gh workflow run social-robot-confirm.yml -f channel=instagram -f story=true` (input del journal); se no, aggiungere `resolvedAt` alla riga `unconfirmed` del canale `instagram-story` nel journal del robot (o cancellarla). Il robot non ripremerà Share da solo e salta le storie finché la riga non è risolta; i post non sono toccati.';

const NEXT_STEP = {
  'login-required': 'Il proprietario apre il profilo e fa il login: `node scripts/social-robot/run.mjs --login --platform=<piattaforma>` sul Mac host agenti.',
  'account-mismatch:tiktok': 'Il profilo Chrome TikTok è autenticato con un account diverso da quello configurato. Il proprietario apre il profilo corretto e completa il login con `node scripts/social-robot/run.mjs --login --platform=tiktok` sul Mac host agenti; il robot non cambia account né pubblica finché l’handle atteso non è visibile.',
  'account-mismatch': 'Il robot non ha potuto verificare l’account atteso. Aprire il profilo della piattaforma interessata sul Mac host agenti e controllare la sessione. La pubblicazione resta ferma finché il profilo atteso non è verificabile.',
  challenge: 'Il proprietario apre il profilo (`node scripts/social-robot/run.mjs --login`) e supera la verifica della piattaforma. Il robot resta in pausa sulla piattaforma per 12 ore.',
  'confirmation-missing': 'Controllare a mano sul profilo se il post è online. Se sì, registrarlo con `gh workflow run social-robot-confirm.yml` (input del journal); se no, aggiungere `resolvedAt` alla riga `unconfirmed` del journal del robot (o cancellarla). Il robot non ripubblica questo post da solo e resta fermo su questa piattaforma finché la riga non è risolta.',
  'selector-missing': 'Confrontare screenshot e HTML della diagnosi con i selettori di `scripts/social-robot/lib/flows.mjs`, aggiornarli e coprirli in `scripts/social-robot/robot-e2e.mjs`.',
  'crop-not-original': 'Confrontare screenshot «reel-crop» e HTML della diagnosi con il menu «Ritaglia» e le dimensioni dell’anteprima in `ensureInstagramReelOriginalCrop`. Il robot si ferma prima di Avanti e ritenta al giro successivo.',
  'ai-label-missing': 'Il video explainer ha voce sintetica e la piattaforma non mostra (o non attiva) l\'etichetta «contenuto generato con IA»: il robot non pubblica senza e ritenta al giro successivo, finché la voce in coda scade (36 h). Confrontare screenshot e HTML della diagnosi con `ensureAiLabel` in `scripts/social-robot/lib/flows.mjs`. Per pubblicare comunque senza etichetta, a decisione del proprietario: `SOCIAL_ROBOT_AI_LABEL_REQUIRED=false` nell\'ambiente del robot.',
  'ai-disclosure-missing': 'La storia Instagram di Business Suite non ha un controllo per l\'etichetta IA: la dichiarazione sta scritta nel video e la voce di coda deve avere `aiDisclosureInVideo: true` (la riempie la traccia del kit). Il robot non pubblica la storia di un video senza quella dichiarazione (il post non è toccato). In modalità on correggere il kit o il record del video.',
  'story-too-long': 'Una storia dura al massimo 60 secondi: il video della coda è più lungo (o Business Suite lo rifiuta come «too long»). Accorciare il copione, mai la storia. Il post non è toccato; la storia non viene ritentata.',
  'story-rejected': 'Business Suite ha rifiutato il file della storia (formato o caricamento). Il post non è toccato. Confrontare screenshot e HTML della diagnosi.',
  'story-selection': 'Il compositore della storia non permette di lasciare selezionato solo l\'account Instagram (la Pagina Facebook resta spuntata, o lo stato letto non è quello atteso): il robot non preme Share. Confrontare screenshot e HTML con `ensureInstagramOnly` in `scripts/social-robot/lib/instagram-story.mjs`.',
  'story-facebook-option': 'Il compositore della storia ha l\'interruttore «condividi come reel su Facebook» e il robot non ha potuto portarlo a «spento» e rileggerlo così (assente, non leggibile, o ancora acceso dopo il clic): non preme Share, scarta la bozza e non è stato pubblicato nulla, quindi la storia viene ritentata al giro successivo (entro 24 ore, al massimo 3 tentativi). Se si ripete, confrontare screenshot `story-facebook-option-*` e HTML con `scanFacebookReelOption` in `scripts/social-robot/lib/instagram-story.mjs`: se Meta ha cambiato la pagina, aggiornare il lettore e coprirlo in `scripts/social-robot/story-e2e.mjs`. Mai aggirare: una storia con quell\'interruttore acceso è una pubblicazione su Facebook.',
  'story-read-failed': 'Il robot non è riuscito a leggere uno stato della pagina di Business Suite che serve a escludere un rischio (un verdetto «troppo lungo», un rifiuto del file, una scheda Facebook, un dialogo): non preme Share e prende lo stop come risposta, mai «niente da segnalare». Non è stato pubblicato nulla: la storia viene ritentata al giro successivo. Se si ripete, la pagina è cambiata o il browser cade: leggere il messaggio dell\'errore e gli screenshot della diagnosi.',
  'ui-loading-timeout': 'La UI della piattaforma è rimasta in caricamento oltre il limite: la issue viene commentata come errore transitorio e il robot ritenta al giro successivo; non trattarlo come un selettore rotto.',
  'interstitial-unknown': 'Confrontare screenshot e HTML della diagnosi con gli interstitial registrati in `scripts/social-robot/lib/flows.mjs`; aggiungere un’azione esplicitamente sicura e uno scenario E2E prima di riprovare.',
  'upload-unsupported': 'La pagina non accetta foto: verificare il flusso di caricamento dal web della piattaforma.',
  download: 'I file della coda (immagini o video) non sono scaricabili dalla CDN, anche dopo un secondo tentativo: verificare `images/social/` su R2 e la rete del Mac host. Il giro successivo riprova da solo.',
};

/** `~` instead of the home folder: the issue is public. */
export function displayPath(p, home = homedir()) {
  return home && String(p).startsWith(home) ? `~${String(p).slice(home.length)}` : String(p);
}

/**
 * The frames of an `unexpected` error, without the home directory: the message
 * alone («The operation was aborted due to timeout», 18-12) does not say which
 * call gave up.
 */
export function compactStack(stack, { home = homedir(), frames = 6 } = {}) {
  const lines = String(stack || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('at '));
  if (!lines.length) return null;
  return lines.slice(0, frames).map((l) => (home ? l.split(home).join('~') : l)).join('\n');
}

export function buildIssueDescription({ channel, error, entry, diagnostics, mode }) {
  const stack = error.errorClass === 'unexpected' ? compactStack(error.stack) : null;
  return [
    `Il robot Playwright (\`scripts/social-robot/\`) si è fermato su **${PLATFORM_LABEL[channel] || channel}**.`,
    '',
    `- Classe: \`${error.errorClass}\``,
    `- Passo: \`${error.step || 'n/d'}\``,
    `- Messaggio: ${String(error.message).slice(0, 500)}`,
    `- ${channel === STORY_CHANNEL ? 'Contenuto della storia (id coda del post)' : 'Post della coda'}: \`${entry?.id || 'n/d'}\``,
    `- Modalità: \`${mode}\``,
    `- Bottone premuto: ${error.pressed ? `**sì** (${channel === STORY_CHANNEL ? 'la storia' : 'il post'} potrebbe essere online)` : 'no'}`,
    `- Diagnosi sul Mac host: \`${diagnostics ? displayPath(diagnostics) : 'n/d'}\` (screenshot + HTML)`,
    ...(stack ? ['', 'Stack dell\'errore:', '```text', stack, '```'] : []),
    '',
    `**Prossimo passo:** ${channel === STORY_CHANNEL && error.pressed
      ? STORY_PRESSED_STEP
      : (error.pressed && error.errorClass !== 'confirmation-missing' ? `${NEXT_STEP_AFTER_PRESS} ` : '') + (NEXT_STEP[`${error.errorClass}:${channel}`] || NEXT_STEP[error.errorClass] || 'Leggere la diagnosi e il log del robot (`~/Library/Logs/frontaliere/social-robot.log`).')}`,
  ].join('\n');
}

const DOWNLOAD_ATTEMPTS = 2;
const DOWNLOAD_RETRY_PAUSE_MS = 5_000;

/**
 * GET with the timeout covering headers AND body. A transport failure (no
 * answer, a body that does not arrive in time, a 5xx/429) is retried once
 * after a pause; anything else is the caller's to judge. Every failure is a
 * `download` error: before 19-12 the body was read outside the try, and a
 * slow body surfaced as `unexpected … aborted due to timeout`.
 */
export async function fetchMedia(url, { fetchImpl = fetch, timeoutMs, attempts = DOWNLOAD_ATTEMPTS, pause = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = '';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 500 || res.status === 429) {
        last = `GET ${url} → ${res.status}`;
      } else {
        const type = String(res.headers?.get?.('content-type') || '');
        const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
        return { res, type, buf };
      }
    } catch (err) {
      last = `GET ${url} failed (${err?.name === 'TimeoutError' ? `no complete answer within ${Math.round(timeoutMs / 1000)} s` : err?.message || err})`;
    }
    if (attempt < attempts) await pause(DOWNLOAD_RETRY_PAUSE_MS);
  }
  throw new RobotError('download', `${last}${attempts > 1 ? ` — ${attempts} attempts` : ''}`);
}

/** Download the slides of `entry` into `dir`; only from the site's CDN, only images. */
export async function downloadImages(entry, dir, { fetchImpl = fetch, timeoutMs = 30_000, pause } = {}) {
  mkdirSync(dir, { recursive: true });
  const files = [];
  for (const [i, url] of entry.imageUrls.entries()) {
    if (!isAllowedImageUrl(url)) throw new RobotError('download', `image outside the site's CDN: ${url}`);
    const { res, type, buf } = await fetchMedia(url, { fetchImpl, timeoutMs, pause });
    if (!res.ok || !type.startsWith('image/')) throw new RobotError('download', `GET ${url} → ${res.status} ${type}`);
    if (buf.length === 0) throw new RobotError('download', `GET ${url} → empty body`);
    const file = path.join(dir, `slide-${i + 1}.jpg`);
    writeFileSync(file, buf);
    files.push(file);
  }
  return files;
}

function downloadTimeoutForVideo(video, baseMs = 30_000) {
  const bytes = Number(video?.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return baseMs;
  return Math.min(120_000, Math.max(baseMs, 10_000 + Math.ceil(bytes / (512 * 1024)) * 1_000));
}

/** Download and verify the MP4 signed by the poster before Playwright sees it. */
export async function downloadVideo(entry, dir, { fetchImpl = fetch, timeoutMs = 30_000, pause } = {}) {
  const video = entry?.video;
  if (!video || !isAllowedVideoUrl(video.url)) {
    throw new RobotError('download', `video outside the site's CDN: ${video?.url || 'missing'}`);
  }
  mkdirSync(dir, { recursive: true });
  const { res, type: rawType, buf } = await fetchMedia(video.url, { fetchImpl, timeoutMs: downloadTimeoutForVideo(video, timeoutMs), pause });
  const type = rawType.split(';', 1)[0].trim().toLowerCase();
  if (!res.ok || type !== TIKTOK_VIDEO_CONTENT_TYPE) throw new RobotError('download', `GET ${video.url} → ${res.status} ${type}`);
  if (buf.length === 0 || buf.length !== video.bytes) {
    throw new RobotError('download', `GET ${video.url} → byte count ${buf.length}, expected ${video.bytes}`);
  }
  const sha256 = createHash('sha256').update(buf).digest('hex');
  if (sha256 !== video.sha256) throw new RobotError('download', `GET ${video.url} → sha256 mismatch`);
  const stem = String(entry?.id || 'video').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'video';
  const file = path.join(dir, `${stem}.mp4`);
  writeFileSync(file, buf);
  return file;
}

/** TikTok consumes the verified MP4; Instagram keeps its existing slide list. */
export async function downloadEntryFiles(entry, dir, opts = {}) {
  if (entry?.video) return [await downloadVideo(entry, dir, opts)];
  return downloadImages(entry, dir, opts);
}

/**
 * Reads the queue and the ledger from origin/main of the site checkout
 * (after one fetch per run). A failed fetch leaves the last fetched view:
 * the journal still prevents a second press.
 */
export function gitMainReader({ repoDir, exec = execFileSync, log = console }) {
  let fetched = false;
  const git = (args) => exec('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  const show = (rel) => {
    if (!fetched) {
      fetched = true;
      try {
        git(['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60', 'fetch', '-q', 'origin', 'main']);
      } catch (err) {
        log.warn(`⚠️  git fetch origin main failed (${String(err.message).split('\n')[0]}): using the last fetched origin/main`);
      }
    }
    try {
      return git(['show', `origin/main:${rel}`]);
    } catch {
      return null;
    }
  };
  return {
    readQueue: (channel) => {
      const rel = `data/${channel}-queue.json`;
      const raw = show(rel);
      if (raw === null) throw new Error(`Cannot read required queue from origin/main: ${rel}`);
      return parseQueue(raw);
    },
    readLedger: (channel) => {
      const rel = `data/${channel}-posted.json`;
      const raw = show(rel);
      // The story ledger appears on main with the first confirmed story: until then it is empty by construction.
      if (raw === null && channel === STORY_CHANNEL) return parseLedger('{"schemaVersion":1,"posted":[]}');
      if (raw === null) throw new Error(`Cannot read required posted ledger from origin/main: ${rel}`);
      return parseLedger(raw);
    },
  };
}

/** `gh workflow run social-robot-confirm.yml` through the coordinator shim. */
export function ghConfirmDispatcher({ ghBin = 'gh', exec = execFileSync, repo = SITE_REPO } = {}) {
  return async ({ channel, queueId, confirmedAt, evidence, ledgerEntries }) => {
    // A story is confirmed through the same workflow, into its own ledger (`story=true`): the post's row is untouched.
    const story = channel === STORY_CHANNEL;
    try {
      exec(ghBin, [
        'workflow', 'run', CONFIRM_WORKFLOW,
        '--repo', repo,
        '--ref', 'main',
        '-f', `channel=${story ? 'instagram' : channel}`,
        ...(story ? ['-f', 'story=true'] : []),
        '-f', `queue_id=${queueId}`,
        '-f', `confirmed_at=${confirmedAt}`,
        '-f', `evidence=${String(evidence || '').slice(0, 200)}`,
        '-f', `ledger_entries=${JSON.stringify(ledgerEntries || [])}`,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: String(err.stderr || err.message).split('\n').filter(Boolean).slice(-1)[0] || 'gh failed' };
    }
  };
}

/**
 * The video a story is made from: the verified MP4 plus what the queue entry says about the AI disclosure written in
 * the picture (`entry.aiDisclosureInVideo`, from the kit's trace; the same value sits in `video.explainer`). Only a
 * literal `true` counts; the story composer has no AI label control, so nothing else can stand in for it.
 */
export function storyVideoOf(entry) {
  const declared = entry?.aiDisclosureInVideo === true || entry?.video?.explainer?.aiDisclosureInVideo === true;
  return { ...entry.video, aiDisclosureInVideo: declared, ...(entry.profile === 'long' ? { profile: 'long' } : {}) };
}

/**
 * Whether the queue entry is a video of the explainer kit (its metadata carries the kit's trace). The legacy Reels of
 * the experiment workflow also carry a `video`, but they were never made for a story: only the kit's videos are
 * rehearsed with `SOCIAL_STORY_MODE=dry`, where the queue entry is still unmarked.
 */
export function isExplainerEntry(entry) {
  const trace = entry?.video?.explainer;
  return Boolean(trace) && typeof trace === 'object' && !Array.isArray(trace);
}

/** The fields of the verified video a later story needs: the URL, its signature, and what it declares. */
export function storyPlanVideo(video) {
  const plan = {};
  for (const key of ['url', 'bytes', 'sha256', 'durationMs', 'width', 'height', 'aiDisclosureInVideo', 'profile']) {
    if (video?.[key] !== undefined) plan[key] = video[key];
  }
  return plan;
}

/**
 * @param {object} deps
 * @param {'dry-run'|'publish'} deps.cliMode   what the command line asked
 * @param {'off'|'dry'|'live'} deps.rcMode     SOCIAL_ROBOT_PUBLISHING_MODE from Remote Config
 * @param {string[]} [deps.platforms]
 * @param {() => number} [deps.now]
 * @param {() => number} [deps.rng]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {{ readQueue: Function, readLedger: Function }} deps.reader
 * @param {{ load: Function, save: Function }} deps.journalStore
 * @param {(entry: object) => Promise<string[]>} deps.fetchImages
 * @param {(args: { channel: string, entry: object }) => Promise<void>|void} [deps.cleanupFiles]
 * @param {(channel: string, entry: object, files: string[], opts: { dryRun: boolean, human: object, diagnosticsDir: string, video?: object }) => Promise<{status: string, evidence?: string}>} deps.publishWith
 * @param {(args: object) => Promise<{ok: boolean, reason?: string}>} deps.dispatchConfirm
 * @param {(args: { title: string, description: string, labels: string[] }) => Promise<unknown>} deps.reportIssue
 * @param {(args: { title: string, channel: string, queueId: string }) => unknown} [deps.resolveIssue]
 * @param {(channel: string, attempt: object) => Promise<string|null>} [deps.findPublishedPost] evidence when an unconfirmed press is online
 *   Closes the platform's open failure issue after a REAL publish (never after a
 *   dry run): reportIssue reopens the same stable title, so without this the
 *   issue stayed open for days after the platform had recovered (#11755, #11754).
 * @param {(channel: string, entry: object|null, at: number) => string} deps.diagnosticsFor
 * @param {boolean} [deps.repeatDryRun]  false for an unattended run: one dry run per queue entry
 * @param {'on'|'off'} [deps.aiLabelMode] whether live stories require in-video disclosure
 * @param {'off'|'dry'|'live'} [deps.storyMode] SOCIAL_STORY_MODE: Instagram Story of each video through Business Suite (default off)
 * @param {Pick<Console, 'log'|'warn'|'error'>} [deps.log]
 * @param {string} [deps.socialPublishAccountId] Instagram professional account ID used by the shared account-wide cap
 * @param {string} [deps.socialPublishRepoRoot] checkout whose current Instagram ledger is used to seed that cap
 * @param {{ reserveBatch: Function, markPublished: Function, release: Function }} [deps.socialPublishReservations]
 */
export async function runRobot(deps) {
  const {
    cliMode,
    rcMode,
    platforms = [...SOCIAL_CHANNELS],
    confirmationPlatforms = platforms,
    now = () => Date.now(),
    rng = Math.random,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    reader,
    journalStore,
    fetchImages,
    cleanupFiles = () => {},
    publishWith,
    dispatchConfirm,
    reportIssue,
    resolveIssue,
    findPublishedPost,
    diagnosticsFor,
    repeatDryRun = true,
    storyMode = 'off',
    aiLabelMode = 'on',
    log = console,
    socialPublishAccountId,
    socialPublishRepoRoot,
    socialPublishReservations = {
      reserveBatch: reserveSocialPublishBatch,
      markPublished: markSocialPublishReservationPublished,
      release: releaseSocialPublishReservation,
    },
  } = deps;

  const results = [];
  const confirmationRetries = [];
  // The Instagram Story of a video is reported apart: a story failure never changes the exit code, the post outcomes or the delivery snapshot.
  const storyResults = [];
  const storyConfirmationRetries = [];
  if (rcMode === 'off') {
    log.log('ℹ️  SOCIAL_ROBOT_PUBLISHING_MODE=off: browser publishing is disabled');
    return { dryRun: true, results, confirmationRetries, storyResults, storyConfirmationRetries };
  }
  const dryRun = !(cliMode === 'publish' && rcMode === 'live');
  if (cliMode === 'publish' && dryRun) {
    log.log(`ℹ️  --publish asked, but SOCIAL_ROBOT_PUBLISHING_MODE=${rcMode}: dry run (Remote Config must say "live")`);
  }
  const human = {
    pause: () => sleep(randomBetween(rng, HUMAN_DELAY_MS)),
    typeDelay: () => randomBetween(rng, TYPING_DELAY_MS),
  };

  const journal = journalStore.load();
  const ledgers = new Map();
  const ledgerOf = (channel) => {
    if (!ledgers.has(channel)) ledgers.set(channel, reader.readLedger(channel));
    return ledgers.get(channel);
  };
  const confirmedOn = (channel) => (queueId) => isConfirmedInLedger(ledgerOf(channel), queueId);
  const storyEnabled = storyMode !== 'off' && platforms.includes('instagram');
  // Only `live` presses Share, and only in a publishing run: every other combination stops at the button.
  const storyDry = dryRun || storyMode !== 'live';

  // A post already pressed and confirmed whose confirmation has not reached
  // the ledger (dispatch failed, or dispatched but dropped/failed on the
  // GitHub side): dispatch again first, so the ledger catches up before
  // anything new. confirmQueueEntry is idempotent.
  for (const attempt of pendingConfirmations(journal, { now: now(), isConfirmed: (channel, queueId) => confirmedOn(channel)(queueId) })
    .filter((pending) => confirmationPlatforms.includes(pending.channel)
      || (pending.channel === STORY_CHANNEL && confirmationPlatforms.includes('instagram')))) {
    const res = await dispatchConfirm({
      channel: attempt.channel,
      queueId: attempt.queueId,
      confirmedAt: attempt.at,
      evidence: attempt.evidence,
      ledgerEntries: attempt.ledgerEntries,
    });
    attempt.confirmDispatched = res.ok;
    if (res.ok) attempt.confirmDispatchedAt = new Date(now()).toISOString();
    (attempt.channel === STORY_CHANNEL ? storyConfirmationRetries : confirmationRetries).push({
      channel: attempt.channel,
      queueId: attempt.queueId,
      confirmDispatched: res.ok,
    });
    log.log(`${res.ok ? '✅' : '⚠️ '} confirm re-dispatch ${attempt.channel}/${attempt.queueId}${res.ok ? '' : `: ${res.reason}`}`);
  }
  journalStore.save(journal);

  /**
   * A press the page did not confirm may still be online: the published list
   * is a stronger proof than any toast. Only a post found there is registered;
   * anything else keeps the channel held, so a duplicate stays impossible.
   */
  const settlePressFromPlatform = async (channel, attempt) => {
    if (dryRun || !findPublishedPost || !attempt.caption) return false;
    try {
      const evidence = await findPublishedPost(channel, attempt);
      if (!evidence) return false;
      const dispatched = await dispatchConfirm({
        channel,
        queueId: attempt.queueId,
        confirmedAt: attempt.at,
        evidence,
        ledgerEntries: attempt.ledgerEntries,
      });
      if (!dispatched.ok) {
        log.warn(`⚠️  ${channel}: ${attempt.queueId} found online, confirm dispatch failed: ${dispatched.reason}`);
        return false;
      }
      attempt.outcome = 'published';
      attempt.evidence = evidence;
      attempt.confirmDispatched = true;
      attempt.confirmDispatchedAt = new Date(now()).toISOString();
      journalStore.save(journal);
      log.log(`✅ ${channel}: ${attempt.queueId} found online, hold released (${evidence})`);
      return true;
    } catch (error) {
      log.warn(`⚠️  ${channel}: could not check ${attempt.queueId} on the platform: ${error.message}`);
      return false;
    }
  };

  /** A hold stops publishing, so it must stay visible until someone settles it. */
  const reportHeldPress = async (channel, attempt) => {
    const lastReport = Date.parse(attempt.heldReportedAt ?? '');
    if (dryRun || (Number.isFinite(lastReport) && now() - lastReport < HELD_REPORT_INTERVAL_MS)) return;
    try {
      await reportIssue({
        title: issueTitleFor(channel),
        description: channel === STORY_CHANNEL
          ? `**Storie Instagram ferme.** La storia di \`${attempt.queueId}\` è stata premuta il ${attempt.at} senza conferma e la riga \`unconfirmed\` del journal è ancora aperta: finché resta così il robot non pubblica altre storie (i post continuano).\n\n**Prossimo passo:** ${STORY_PRESSED_STEP}`
          : `**Pubblicazione ${channel} ferma.** \`${attempt.queueId}\` è stato premuto il ${attempt.at} senza conferma e la riga \`unconfirmed\` del journal è ancora aperta: finché resta così il robot non pubblica nulla su questa piattaforma.\n\n**Prossimo passo:** ${NEXT_STEP['confirmation-missing']}`,
        labels: ['Bug', 'needs-human'],
      });
      attempt.heldReportedAt = new Date(now()).toISOString();
      journalStore.save(journal);
    } catch (issueErr) {
      log.error(`⚠️  could not report the ${channel} hold: ${issueErr.message}`);
    }
  };

  /**
   * The Instagram Story of a video, pressed in Business Suite after the post of
   * the same content. NEVER throws and never touches `results`: a story error
   * is journalled on its own channel (`instagram-story`), reported in one
   * deduplicated issue, and leaves the post and the next posts alone. A press
   * without proof holds only the story channel.
   *
   * @param {{ queueId: string, video: object, story: boolean, explainer?: boolean, files?: string[], source: 'post'|'recovery' }} spec
   * @returns {Promise<boolean>} whether the browser was opened (the caller paces the next action)
   */
  const attemptStoryUnsafe = async ({ queueId, video, story, explainer = false, files = null, source }) => {
    const record = (result) => { storyResults.push({ channel: STORY_CHANNEL, queueId, source, ...result }); };
    if (!storyEnabled || !video || video.profile === 'long') return false;
    if (!(story === true || (storyMode === 'dry' && explainer === true))) {
      log.log(`⏭️  ${STORY_CHANNEL}: ${queueId} has no story mark in the queue (story-not-marked)`);
      record({ outcome: 'skipped', reason: 'story-not-marked' });
      return false;
    }
    const at = now();
    const ledger = () => { try { return ledgerOf(STORY_CHANNEL); } catch { return { posted: [] }; } };
    if (blockedQueueIds(journal, STORY_CHANNEL, { skipDryRun: storyDry && !repeatDryRun }).has(queueId) || confirmedOn(STORY_CHANNEL)(queueId)) {
      record({ outcome: 'skipped', reason: 'already-done' });
      return false;
    }
    const paused = pausedUntil(journal, STORY_CHANNEL, at);
    if (paused) {
      log.log(`⏸️  ${STORY_CHANNEL}: paused until ${paused} — not insisting`);
      record({ outcome: 'paused' });
      return false;
    }
    const held = openUnconfirmed(journal, STORY_CHANNEL, confirmedOn(STORY_CHANNEL));
    if (held.length) {
      log.log(`✋ ${STORY_CHANNEL}: held — ${held.map((a) => a.queueId).join(', ')} was pressed without proof and no human has settled it yet`);
      await reportHeldPress(STORY_CHANNEL, held[0]);
      record({ outcome: 'held', heldQueueId: held[0].queueId });
      return false;
    }
    if (!storyDry && pressedToday(journal, STORY_CHANNEL, at, ROBOT_TIME_ZONE, ledger()) >= MAX_STORIES_PER_DAY) {
      log.log(`🛑 ${STORY_CHANNEL}: daily cap of ${MAX_STORIES_PER_DAY} reached`);
      record({ outcome: 'cap', reason: 'robot-daily-cap' });
      return false;
    }

    const entry = { id: queueId, channel: 'instagram', video };
    const publishAtStory = new Date(at);
    let reservationHeld = false;
    let storyDelivered = false;
    let ownFiles = null;
    const diagnostics = diagnosticsFor(STORY_CHANNEL, entry, at);
    try {
      // Declared before any download or browser step: a live story of a video that does not say it is AI-voiced never starts, and takes no slot of the shared cap.
      if (!storyDry && aiLabelMode !== 'off' && !declaresAiDisclosureInVideo(video)) {
        throw new RobotError('ai-disclosure-missing', 'the queue entry does not declare aiDisclosureInVideo: true', { step: 'story-precheck' });
      }
      if (!storyDry) {
        const reservation = (await socialPublishReservations.reserveBatch({
          platform: 'instagram',
          capGroup: 'story',
          accountId: socialPublishAccountId,
          repoRoot: socialPublishRepoRoot,
          ledgerData: {},
          reservations: [{ key: socialPublishReservationKey('instagram', 'story', queueId), publishAt: publishAtStory }],
          now: publishAtStory,
        }))?.[0];
        if (!reservation?.allowed) {
          log.log(`🛑 ${STORY_CHANNEL}: ${queueId} held by the shared daily story cap (${reservation?.reason || 'reservation-denied'})`);
          record({ outcome: 'cap', reason: reservation?.reason || 'reservation-denied' });
          return false;
        }
        reservationHeld = true;
      }
      if (source === 'post' && !storyDry) await sleep(randomBetween(rng, BETWEEN_POST_AND_STORY_MS));
      let storyFiles = files;
      if (!storyFiles) {
        ownFiles = await fetchImages(entry);
        storyFiles = ownFiles;
      }
      log.log(`▶️  ${STORY_CHANNEL}: ${queueId} — ${storyDry ? 'dry run' : 'publish'}${source === 'recovery' ? ' (recovery)' : ''}`);
      const res = await publishWith(STORY_CHANNEL, entry, storyFiles, { dryRun: storyDry, human, diagnosticsDir: diagnostics, video });
      if (res.status === 'published') {
        storyDelivered = true;
        const row = {
          channel: STORY_CHANNEL,
          queueId,
          at: new Date(now()).toISOString(),
          outcome: 'published',
          evidence: res.evidence || '',
          ledgerEntries: [],
          confirmDispatched: false,
          ...(res.storyId ? { storyId: res.storyId } : {}),
          source,
        };
        journal.attempts.push(row);
        journalStore.save(journal);
        if (reservationHeld) {
          try {
            await socialPublishReservations.markPublished({
              platform: 'instagram',
              capGroup: 'story',
              accountId: socialPublishAccountId,
              key: socialPublishReservationKey('instagram', 'story', queueId),
              publishAt: publishAtStory,
              publishedAt: row.at,
            });
          } catch (reservationError) {
            log.warn(`⚠️  ${STORY_CHANNEL}: accepted story ${queueId} remains reserved after shared-ledger update failed: ${reservationError.message}`);
          }
          reservationHeld = false;
        }
        const dispatched = await dispatchConfirm({ channel: STORY_CHANNEL, queueId, confirmedAt: row.at, evidence: row.evidence, ledgerEntries: [] });
        row.confirmDispatched = dispatched.ok;
        if (dispatched.ok) row.confirmDispatchedAt = new Date(now()).toISOString();
        journalStore.save(journal);
        log.log(`✅ ${STORY_CHANNEL}: published ${queueId} (${row.evidence})${dispatched.ok ? '' : ` — confirm dispatch failed, retried next run: ${dispatched.reason}`}`);
        record({ outcome: 'published', confirmDispatched: dispatched.ok });
      } else if (res.status === 'dry-run') {
        journal.attempts.push({ channel: STORY_CHANNEL, queueId, at: new Date(now()).toISOString(), outcome: 'dry-run', source });
        journalStore.save(journal);
        log.log(`🧪 ${STORY_CHANNEL}: ${queueId} ready at Share (not pressed) — screenshot in ${displayPath(diagnostics)}`);
        record({ outcome: 'dry-run' });
      } else {
        throw new RobotError('unexpected', `story flow returned status "${res.status}"`);
      }
    } catch (raw) {
      const error = classifyError(raw);
      if (PRESSED_STEPS.includes(error.step)) error.pressed = true;
      if (reservationHeld && !storyDelivered && !error.pressed) {
        try {
          await socialPublishReservations.release({
            platform: 'instagram',
            capGroup: 'story',
            accountId: socialPublishAccountId,
            key: socialPublishReservationKey('instagram', 'story', queueId),
            publishAt: publishAtStory,
          });
        } catch (reservationError) {
          log.warn(`⚠️  ${STORY_CHANNEL}: reservation for ${queueId} stays held after a pre-publish failure: ${reservationError.message}`);
        }
      }
      const outcome = error.pressed ? 'unconfirmed' : 'error';
      const final = !error.pressed && FINAL_STORY_ERROR_CLASSES.includes(error.errorClass);
      const failuresBefore = journal.attempts.filter((a) => a.channel === STORY_CHANNEL && a.queueId === queueId && a.outcome === 'error').length;
      journal.attempts.push({
        channel: STORY_CHANNEL,
        queueId,
        at: new Date(now()).toISOString(),
        outcome,
        errorClass: error.errorClass,
        step: error.step,
        message: String(error.message).slice(0, 300),
        source,
        ...(final ? { final: true } : {}),
        ...(error.pressed ? { ledgerEntries: [] } : {}),
      });
      const blocking = BLOCKING_ERROR_CLASSES.includes(error.errorClass);
      if (blocking) pauseChannel(journal, STORY_CHANNEL, now());
      journalStore.save(journal);
      log.error(`❌ ${STORY_CHANNEL}: ${error.errorClass} at ${error.step || 'n/a'} — ${error.message}`);
      // One thread, not one issue per retry: the first failure, a dead end, a press without proof, or a login wall.
      if (failuresBefore === 0 || final || error.pressed || blocking) {
        try {
          await reportIssue({
            title: issueTitleFor(STORY_CHANNEL),
            description: buildIssueDescription({ channel: STORY_CHANNEL, error, entry, diagnostics, mode: storyDry ? 'dry-run' : 'publish' }),
            labels: blocking || error.pressed || final ? ['Bug', 'needs-human'] : ['Bug'],
          });
        } catch (issueErr) {
          log.error(`⚠️  could not open the story issue: ${issueErr.message}`);
        }
      }
      record({ outcome, errorClass: error.errorClass });
    } finally {
      if (ownFiles) {
        try {
          await cleanupFiles({ channel: 'instagram', entry });
        } catch (cleanupError) {
          log.warn(`⚠️  could not clean ${STORY_CHANNEL} download artifacts: ${cleanupError.message}`);
        }
      }
    }
    return true;
  };

  const attemptStory = async (spec) => {
    try {
      return await attemptStoryUnsafe(spec);
    } catch (unexpected) {
      log.error(`❌ ${STORY_CHANNEL}: unexpected failure before the story started — ${unexpected?.message || unexpected}`);
      storyResults.push({ channel: STORY_CHANNEL, queueId: spec.queueId, source: spec.source, outcome: 'error', errorClass: 'unexpected' });
      return false;
    }
  };

  /** Stories whose post was confirmed in an earlier window and that never came out: retried for 24 h, then expired. */
  const recoverStories = async () => {
    if (!storyEnabled || dryRun || storyMode !== 'live') return false;
    const { due, expired } = pendingStoryPlans(journal, { now: now(), isConfirmed: () => false });
    for (const post of expired) {
      if (post.storyPlan.video.profile === 'long') continue;
      journal.attempts.push({
        channel: STORY_CHANNEL,
        queueId: post.queueId,
        at: new Date(now()).toISOString(),
        outcome: 'error',
        errorClass: 'story-expired',
        step: 'story-recovery',
        message: 'the story did not come out within the recovery window; a story older than 24 h is no longer posted',
        final: true,
      });
      journalStore.save(journal);
      log.log(`⌛ ${STORY_CHANNEL}: ${post.queueId} expired without a story`);
      storyResults.push({ channel: STORY_CHANNEL, queueId: post.queueId, source: 'recovery', outcome: 'expired' });
      try {
        await reportIssue({
          title: issueTitleFor(STORY_CHANNEL),
          description: `La storia Instagram del contenuto \`${post.queueId}\` non è uscita entro 24 ore dal post ed è scaduta: il robot non la pubblica più.\n\n**Prossimo passo:** guardare le righe \`instagram-story\` del journal del robot (errori precedenti) e la diagnosi sul Mac host; il post è online e non è toccato.`,
          labels: ['Bug'],
        });
      } catch (issueErr) {
        log.error(`⚠️  could not report the expired story: ${issueErr.message}`);
      }
    }
    let opened = false;
    for (const post of due) {
      if (await attemptStory({ queueId: post.queueId, video: post.storyPlan.video, story: true, source: 'recovery' })) opened = true;
      // A press, proven or not, ends the recovery of this run: one story per window.
      if (storyResults.some((r) => r.outcome === 'published' || r.outcome === 'unconfirmed')) break;
    }
    return opened;
  };

  let acted = false;
  const resolvedChannels = new Set();
  for (const channel of platforms) {
    const at = now();
    const paused = pausedUntil(journal, channel, at);
    if (paused) {
      log.log(`⏸️  ${channel}: paused until ${paused} (login wall or challenge) — not insisting`);
      results.push({ channel, outcome: 'paused' });
      continue;
    }
    if (channel === 'instagram' && await recoverStories()) acted = true;
    const held = openUnconfirmed(journal, channel, confirmedOn(channel));
    const unsettled = [];
    for (const attempt of held) {
      if (!(await settlePressFromPlatform(channel, attempt))) unsettled.push(attempt);
    }
    if (unsettled.length) {
      log.log(`✋ ${channel}: held — ${unsettled.map((a) => a.queueId).join(', ')} was pressed without a confirmation and no human has settled it yet`);
      await reportHeldPress(channel, unsettled[0]);
      results.push({ channel, outcome: 'held', queueId: unsettled[0].queueId });
      continue;
    }
    if (!dryRun && pressedToday(journal, channel, at, ROBOT_TIME_ZONE, ledgerOf(channel)) >= MAX_POSTS_PER_DAY_PER_PLATFORM) {
      log.log(`🛑 ${channel}: daily cap of ${MAX_POSTS_PER_DAY_PER_PLATFORM} reached`);
      results.push({ channel, outcome: 'cap' });
      continue;
    }

    const skippedIds = new Set();
    let postsThisRun = 0;
    while (postsThisRun < MAX_POSTS_PER_RUN_PER_PLATFORM) {
      const entry = selectNextPending(reader.readQueue(channel), {
        channel,
        now: at,
        ledger: ledgerOf(channel),
        blockedIds: new Set([
          ...blockedQueueIds(journal, channel, { skipDryRun: dryRun && !repeatDryRun }),
          ...skippedIds,
        ]),
        blockedLedgerKeys: unsettledLedgerKeys(journal, channel, confirmedOn(channel)),
      });
      if (!entry) {
        log.log(`ℹ️  ${channel}: nothing ready in data/${channel}-queue.json on origin/main`);
        results.push({ channel, outcome: 'empty' });
        break;
      }
      if (channel === 'tiktok' && !entry.video) {
        skippedIds.add(entry.id);
        log.log(`⏭️  tiktok: ${entry.id} skipped (no-video legacy queue entry)`);
        results.push({ channel, outcome: 'skipped', reason: 'no-video', queueId: entry.id });
        continue;
      }
      if (channel === 'instagram' && entry.kind === 'reel' && !entry.video) {
        skippedIds.add(entry.id);
        log.log(`⏭️  instagram: ${entry.id} skipped (Reel queue entry has no verified video)`);
        results.push({ channel, outcome: 'skipped', reason: 'reel-no-video', queueId: entry.id });
        continue;
      }
      if (acted) await sleep(randomBetween(rng, BETWEEN_PLATFORMS_MS));
      acted = true;

      const diagnostics = diagnosticsFor(channel, entry, at);
      log.log(`▶️  ${channel}: ${entry.id} (${entry.imageUrls.length} slides) — ${dryRun ? 'dry run' : 'publish'}`);
      if (channel === 'instagram') {
        const engagementBrief = buildInstagramEngagementBrief(entry);
        if (engagementBrief) log.log(formatInstagramEngagementBrief(engagementBrief));
      }
      let reservationHeld = false;
      let deliveryConfirmed = false;
      const publishAt = new Date(now());
      try {
        if (!dryRun && channel === 'instagram') {
          const reservationKey = socialPublishReservationKey('instagram', 'post', entry.id);
          const reservations = await socialPublishReservations.reserveBatch({
            platform: 'instagram',
            accountId: socialPublishAccountId,
            repoRoot: socialPublishRepoRoot,
            ledgerData: { 'data/instagram-posted.json': ledgerOf(channel) },
            reservations: [{
              key: reservationKey,
              publishAt,
              nativeContentFingerprint: socialPublishContentFingerprint('instagram', { caption: entry.caption }),
            }],
            now: publishAt,
          });
          const reservation = reservations?.[0];
          if (!reservation?.allowed) {
            skippedIds.add(entry.id);
            log.log(`🛑 instagram: ${entry.id} held by shared daily cap (${reservation?.reason || 'reservation-denied'})`);
            results.push({ channel, outcome: 'cap', reason: reservation?.reason || 'reservation-denied', queueId: entry.id });
            continue;
          }
          reservationHeld = true;
        }
        const files = await fetchImages(entry);
        const res = await publishWith(channel, entry, files, { dryRun, human, diagnosticsDir: diagnostics, video: entry.video });
        if (res.status === 'published') {
          deliveryConfirmed = true;
          postsThisRun += 1;
          const attempt = {
            channel,
            queueId: entry.id,
            at: new Date(now()).toISOString(),
            outcome: 'published',
            evidence: res.evidence || '',
            ledgerEntries: entry.ledgerEntries,
            confirmDispatched: false,
            ...(res.mediaId ? { mediaId: res.mediaId } : {}),
            ...(res.mediaIdMissing ? { mediaIdMissing: res.mediaIdMissing } : {}),
            ...(res.music ? { music: res.music } : {}),
            ...(res.creativeVariant ? { creativeVariant: res.creativeVariant } : {}),
            ...(res.aiLabel ? { aiLabel: res.aiLabel } : {}),
            ...(res.captions ? { captions: res.captions } : {}),
            // What a later window needs to post the story: the queue entry leaves the queue once the post is confirmed.
            ...(storyEnabled && storyMode === 'live' && channel === 'instagram' && entry.video && entry.profile !== 'long' && entry.video.profile !== 'long' && entry.story === true
              ? { storyPlan: { video: storyPlanVideo(storyVideoOf(entry)) } }
              : {}),
          };
          journal.attempts.push(attempt);
          journalStore.save(journal);
          // Persist the UI confirmation before closing the shared reservation.
          // If the local write fails, the reservation continues to block replay.
          if (reservationHeld) {
            try {
              await socialPublishReservations.markPublished({
                platform: 'instagram',
                accountId: socialPublishAccountId,
                key: socialPublishReservationKey('instagram', 'post', entry.id),
                publishAt,
                publishedAt: attempt.at,
              });
            } catch (reservationError) {
              log.warn(`⚠️  instagram: accepted post ${entry.id} remains reserved after shared-ledger update failed: ${reservationError.message}`);
            }
            reservationHeld = false;
          }
          const dispatched = await dispatchConfirm({
            channel,
            queueId: entry.id,
            confirmedAt: attempt.at,
            evidence: attempt.evidence,
            ledgerEntries: entry.ledgerEntries,
          });
          attempt.confirmDispatched = dispatched.ok;
          if (dispatched.ok) attempt.confirmDispatchedAt = new Date(now()).toISOString();
          journalStore.save(journal);
          log.log(`✅ ${channel}: published ${entry.id} (${attempt.evidence})${dispatched.ok ? '' : ` — confirm dispatch failed, retried next run: ${dispatched.reason}`}`);
          if (resolveIssue && !resolvedChannels.has(channel)) {
            resolvedChannels.add(channel);
            try {
              await resolveIssue({ title: issueTitleFor(channel), channel, queueId: entry.id });
            } catch (issueErr) {
              log.warn(`⚠️  could not close the ${channel} issue: ${issueErr.message}`);
            }
          }
          results.push({
            channel,
            outcome: 'published',
            queueId: entry.id,
            confirmDispatched: dispatched.ok,
            ...(res.music ? { music: res.music } : {}),
            ...(res.creativeVariant ? { creativeVariant: res.creativeVariant } : {}),
            ...(res.aiLabel ? { aiLabel: res.aiLabel } : {}),
            ...(res.captions ? { captions: res.captions } : {}),
          });
          if (channel === 'instagram' && entry.video) {
            await attemptStory({ queueId: entry.id, video: storyVideoOf(entry), story: entry.story === true, explainer: isExplainerEntry(entry), files, source: 'post' });
          }
        } else if (res.status === 'dry-run') {
          postsThisRun += 1;
          journal.attempts.push({
            channel,
            queueId: entry.id,
            at: new Date(now()).toISOString(),
            outcome: 'dry-run',
            ...(res.music ? { music: res.music } : {}),
            ...(res.creativeVariant ? { creativeVariant: res.creativeVariant } : {}),
            ...(res.aiLabel ? { aiLabel: res.aiLabel } : {}),
            ...(res.captions ? { captions: res.captions } : {}),
          });
          journalStore.save(journal);
          log.log(`🧪 ${channel}: ${entry.id} ready at the publish button (not pressed) — screenshot in ${displayPath(diagnostics)}`);
          results.push({
            channel,
            outcome: 'dry-run',
            queueId: entry.id,
            ...(res.music ? { music: res.music } : {}),
            ...(res.creativeVariant ? { creativeVariant: res.creativeVariant } : {}),
            ...(res.aiLabel ? { aiLabel: res.aiLabel } : {}),
            ...(res.captions ? { captions: res.captions } : {}),
          });
          if (channel === 'instagram' && entry.video) {
            await attemptStory({ queueId: entry.id, video: storyVideoOf(entry), story: entry.story === true, explainer: isExplainerEntry(entry), files, source: 'post' });
          }
        } else {
          throw new RobotError('unexpected', `flow returned status "${res.status}"`);
        }
      } catch (raw) {
        const error = classifyError(raw);
        // Second layer behind the flows' own marking: an error in the
        // confirmation step is a press; the publish step is still before the
        // click marker and must stay retryable when that click was blocked.
        if (PRESSED_STEPS.includes(error.step)) error.pressed = true;
        if (reservationHeld && !deliveryConfirmed && !error.pressed) {
          try {
            await socialPublishReservations.release({
              platform: 'instagram',
              accountId: socialPublishAccountId,
              key: socialPublishReservationKey('instagram', 'post', entry.id),
              publishAt,
            });
            reservationHeld = false;
          } catch (reservationError) {
            log.warn(`⚠️  instagram: reservation for ${entry.id} stays held after pre-publish failure: ${reservationError.message}`);
          }
        }
        const outcome = error.pressed ? 'unconfirmed' : 'error';
        const stack = error.errorClass === 'unexpected' ? compactStack(error.stack) : null;
        journal.attempts.push({
          channel,
          queueId: entry.id,
          at: new Date(now()).toISOString(),
          outcome,
          errorClass: error.errorClass,
          step: error.step,
          message: String(error.message).slice(0, 300),
          ...(stack ? { stack } : {}),
          ...(error.pressed ? { ledgerEntries: entry.ledgerEntries, caption: entry.caption } : {}),
        });
        if (BLOCKING_ERROR_CLASSES.includes(error.errorClass)) pauseChannel(journal, channel, now());
        journalStore.save(journal);
        log.error(`❌ ${channel}: ${error.errorClass} at ${error.step || 'n/a'} — ${error.message}${stack ? `\n${stack.split('\n').map((l) => `   ${l}`).join('\n')}` : ''}`);
        const needsHuman = BLOCKING_ERROR_CLASSES.includes(error.errorClass) || error.pressed;
        try {
          await reportIssue({
            title: issueTitleFor(channel),
            description: buildIssueDescription({ channel, error, entry, diagnostics, mode: dryRun ? 'dry-run' : 'publish' }),
            labels: needsHuman ? ['Bug', 'needs-human'] : ['Bug'],
          });
        } catch (issueErr) {
          log.error(`⚠️  could not open the issue: ${issueErr.message}`);
        }
        results.push({ channel, outcome, errorClass: error.errorClass, queueId: entry.id });
        break;
      } finally {
        try {
          await cleanupFiles({ channel, entry });
        } catch (cleanupError) {
          log.warn(`⚠️  could not clean ${channel} download artifacts: ${cleanupError.message}`);
        }
      }
    }
  }
  return { dryRun, results, confirmationRetries, storyResults, storyConfirmationRetries, storyMode };
}
