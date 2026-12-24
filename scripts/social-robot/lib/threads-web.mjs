/**
 * Threads dal profilo del robot. La API di Meta chiede un account developer che il progetto non ha; la sessione
 * web del profilo invece c'è. Un post al giorno (Europe/Zurich) con il video explainer in coda per Instagram o
 * TikTok. «Pubblica» si preme una volta sola per video: lo stato `pressed` si scrive prima del clic, e un esito
 * incerto si riconcilia leggendo il profilo, mai ripremendo.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { socialPublishLocalDay } from '../../lib/social-publish-reservations.mjs';
import { RobotError } from './flows.mjs';
import { downloadVideo, isExplainerEntry } from './robot.mjs';

export const SOCIAL_THREADS_WEB_MODE_ENV = 'SOCIAL_THREADS_WEB_MODE';
export const THREADS_WEB_MODES = Object.freeze(['off', 'dry', 'live']);
export const THREADS_WEB_HANDLE = 'frontaliereticino';
export const THREADS_WEB_ORIGIN = 'https://www.threads.com';
export const THREADS_WEB_ISSUE_TITLE = 'Robot social: pubblicazione Threads non riuscita';
export const THREADS_WEB_MAX_TEXT = 500;
const BIO_LINE = '🔎 Per dettagli e fonti: link in bio.';
const PENDING_TTL_MS = 36 * 3_600_000;
const MAX_ATTEMPTS = 3;
const KEPT_POSTS = 60;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Spento di default. Se il publisher via API è in `live`, questa strada resta spenta: mai due pubblicatori. */
export function resolveThreadsWebMode(env = process.env) {
  if (String(env?.SOCIAL_VIDEO_THREADS_MODE ?? '').trim().toLowerCase() === 'live') return 'off';
  const raw = String(env?.[SOCIAL_THREADS_WEB_MODE_ENV] ?? '').trim().toLowerCase();
  return THREADS_WEB_MODES.includes(raw) ? raw : 'off';
}

/** La didascalia Instagram entro i 500 caratteri di Threads: si accorcia il corpo, mai il rimando alle fonti. */
export function threadsWebCaption(caption) {
  const lines = String(caption || '').split('\n');
  const at = lines.findIndex((line) => line.trim() === BIO_LINE);
  const body = (at >= 0 ? lines.slice(0, at) : lines).join('\n').trim();
  const suffix = `\n\n${(at >= 0 ? lines.slice(at) : [BIO_LINE]).join('\n').trim()}`;
  let out = '';
  for (const character of body) {
    if (out.length + character.length + suffix.length > THREADS_WEB_MAX_TEXT) break;
    out += character;
  }
  return out.trimEnd() + suffix;
}

/**
 * Il testo che identifica un post: tutta la didascalia prima degli hashtag e del rimando. Titolo e prime righe si
 * ripetono da un giorno all'altro, quindi un inizio non basta; gli hashtag restano fuori perché Threads può
 * mostrarne uno come argomento del post.
 */
export function captionFingerprint(caption) {
  const lines = String(caption || '').split('\n');
  const end = lines.findIndex((line) => /^\s*#/u.test(line) || line.trim() === BIO_LINE);
  return normalize((end > 0 ? lines.slice(0, end) : lines).join('\n'));
}

export function threadsWebCandidates(queues, now) {
  const seen = new Set();
  return queues
    .flatMap((queue) => queue?.pending || [])
    .filter((entry) => {
      const age = now.getTime() - Date.parse(entry?.createdAt || '');
      if (!isExplainerEntry(entry) || !entry.video?.url || !entry.video?.sha256 || !entry.caption) return false;
      if (!(age < PENDING_TTL_MS) || seen.has(entry.video.sha256)) return false;
      seen.add(entry.video.sha256);
      return true;
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

const emptyState = () => ({ schemaVersion: 1, pending: null, posts: [], attempts: {} });

export function readThreadsState(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return emptyState();
    throw err;
  }
  // Uno stato illeggibile ferma la pubblicazione: ripartire da vuoto farebbe ripremere un video già uscito.
  const state = JSON.parse(raw);
  if (state?.schemaVersion !== 1 || !Array.isArray(state.posts)) throw new Error('stato Threads non valido');
  return { ...emptyState(), ...state };
}

function writeThreadsState(file, state) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...state, posts: state.posts.slice(-KEPT_POSTS) }, null, 2)}\n`);
  renameSync(tmp, file);
}

async function openOwnProfile(page, handle, pause) {
  await page.goto(`${THREADS_WEB_ORIGIN}/@${handle}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await pause(6_000);
  const own = page.getByText(/^(?:Modifica profilo|Edit profile)$/).first();
  try {
    await own.waitFor({ state: 'visible', timeout: 20_000 });
  } catch {
    throw new RobotError('login-required', `Threads non mostra il profilo @${handle} con la sessione collegata`);
  }
  return normalize(await page.locator('body').innerText());
}

async function firstPostPath(page, handle) {
  const hrefs = await page.locator(`a[href*="/@${handle}/post/"]`).evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  return hrefs[0] ? hrefs[0].split('/media')[0] : null;
}

/**
 * @returns {{status: 'already'|'dry'|'posted'|'unconfirmed', permalink?: string|null}}
 */
export async function threadsWebFlow({
  page, file, caption, dryRun, beforePress, handle = THREADS_WEB_HANDLE, pause = sleep,
}) {
  const fingerprint = captionFingerprint(caption);
  if ((await openOwnProfile(page, handle, pause)).includes(fingerprint)) return { status: 'already', permalink: null };

  await page.goto(`${THREADS_WEB_ORIGIN}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await pause(5_000);
  await page.getByText(/^(?:Cosa c'è di nuovo\?|What's new\?)$/).first().click({ timeout: 20_000 });
  const dialog = page.locator('[role="dialog"]').last();
  await dialog.waitFor({ state: 'visible', timeout: 20_000 });
  if (!(await dialog.innerText()).includes(handle)) {
    throw new RobotError('wrong-account', `il compositore di Threads non è di @${handle}`);
  }
  await dialog.locator('input[type="file"]').first().setInputFiles(file);
  const box = dialog.locator('[role="textbox"]').first();
  await box.click();
  await page.keyboard.insertText(caption);
  await dialog.locator('video').first().waitFor({ state: 'attached', timeout: 90_000 });
  await pause(12_000);
  if (normalize(await box.innerText()) !== normalize(caption)) {
    throw new RobotError('caption-mismatch', 'il testo nel compositore di Threads non è quello atteso');
  }
  const publish = dialog.getByRole('button', { name: /^(?:Pubblica|Post)$/ });
  await publish.waitFor({ state: 'visible', timeout: 10_000 });

  if (dryRun) {
    // La prova è già riuscita: un «Annulla» mancato non è un errore, la pagina viene ricaricata al giro dopo.
    await dialog.getByRole('button', { name: /^(?:Annulla|Cancel)$/ }).first().click({ timeout: 10_000 }).catch(() => {});
    await pause(2_000);
    await page.getByRole('button', { name: /^(?:Non salvare|Don't save)$/ }).first().click({ timeout: 10_000 }).catch(() => {});
    return { status: 'dry' };
  }

  beforePress();
  await publish.click();
  await page.getByText(/^(?:Pubblicato|Posted)$/).first().waitFor({ state: 'visible', timeout: 180_000 }).catch(() => {});
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await pause(15_000);
    if ((await openOwnProfile(page, handle, pause)).includes(fingerprint)) {
      return { status: 'posted', permalink: await firstPostPath(page, handle) };
    }
  }
  return { status: 'unconfirmed' };
}

/**
 * Un giro: sceglie il video, lo pubblica al più una volta al giorno e non lancia mai (un errore di Threads non
 * cambia l'esito degli altri canali).
 */
export async function runThreadsWeb({
  mode, stateDir, readQueue, openPage, now = () => new Date(), download = downloadVideo, flow = threadsWebFlow,
  reportIssue = async () => {}, resolveIssue = async () => {}, log = console,
}) {
  if (mode === 'off') return { status: 'off' };
  const stateFile = path.join(stateDir, 'threads-web.json');
  const downloads = path.join(stateDir, 'downloads', 'threads');
  let id = null;
  let pressed = false;
  let state = null;
  const alarm = async (status, message) => {
    log.warn?.(`⚠️  Threads: ${status} — ${message}`);
    try {
      await reportIssue({
        title: THREADS_WEB_ISSUE_TITLE,
        description: `Esito: \`${status}\`${id ? `, video \`${id}\`` : ''}.\n\n${message}\n\n`
          + 'Controllare a mano il profilo Threads: il robot non ripreme «Pubblica» per un video già premuto.',
        labels: ['Bug'],
      });
    } catch (err) {
      log.warn?.(`⚠️  Threads: allarme non registrato (${err.message})`);
    }
  };
  // Chiudere l'allarme non può cambiare l'esito di un post già uscito.
  const resolved = async () => {
    try {
      await resolveIssue({ title: THREADS_WEB_ISSUE_TITLE });
    } catch (err) {
      log.warn?.(`⚠️  Threads: allarme non chiuso (${err.message})`);
    }
  };
  try {
    state = readThreadsState(stateFile);
    const at = now();
    const today = socialPublishLocalDay(at);
    if (state.posts.some((post) => post.day === today && post.status === 'posted')) return { status: 'daily-cap' };
    const open = state.posts.find((post) => post.day === today && post.status === 'pressed');
    const queues = ['instagram', 'tiktok'].map((channel) => {
      try {
        return readQueue(channel);
      } catch {
        return null;
      }
    });
    const [fresh] = threadsWebCandidates(queues, at)
      .filter((entry) => !state.posts.some((post) => post.sha256 === entry.video.sha256));
    if (fresh) {
      state.pending = { id: fresh.id, caption: fresh.caption, video: fresh.video, createdAt: fresh.createdAt };
      writeThreadsState(stateFile, state);
    }
    const stale = state.pending && !(at.getTime() - Date.parse(state.pending.createdAt) < PENDING_TTL_MS);
    const entry = open || (stale ? null : state.pending);
    if (!entry) return { status: 'nothing' };
    id = entry.id;
    const sha256 = open ? open.sha256 : entry.video.sha256;
    if (!open && state.posts.some((post) => post.sha256 === sha256)) return { status: 'nothing' };
    const caption = threadsWebCaption(entry.caption);

    if (open) {
      // Premuto in un giro precedente senza prova: si guarda il profilo e basta.
      const page = await openPage();
      const text = await openOwnProfile(page, THREADS_WEB_HANDLE, sleep);
      if (!text.includes(captionFingerprint(caption))) {
        await alarm('unconfirmed', 'Il post premuto in un giro precedente non compare sul profilo.');
        return { status: 'unconfirmed', id };
      }
      open.status = 'posted';
      writeThreadsState(stateFile, state);
      await resolved();
      return { status: 'posted', id };
    }

    if ((state.attempts[id] || 0) >= MAX_ATTEMPTS) return { status: 'gave-up', id };
    const dryRun = mode !== 'live';
    if (!dryRun) {
      state.attempts[id] = (state.attempts[id] || 0) + 1;
      writeThreadsState(stateFile, state);
    }
    const file = await download({ id, video: entry.video }, downloads);
    const post = { id, sha256, day: today, status: 'pressed', caption: entry.caption, at: at.toISOString() };
    const result = await flow({
      page: await openPage(),
      file,
      caption,
      dryRun,
      beforePress: () => {
        state.posts.push(post);
        writeThreadsState(stateFile, state);
        pressed = true;
      },
    });
    if (result.status === 'dry') return { status: 'dry', id };
    if (result.status === 'unconfirmed') {
      await alarm('unconfirmed', '«Pubblica» è stato premuto ma il post non compare sul profilo.');
      return { status: 'unconfirmed', id };
    }
    if (!pressed) state.posts.push(post);
    post.status = 'posted';
    post.permalink = result.permalink || null;
    delete post.caption;
    state.pending = null;
    delete state.attempts[id];
    writeThreadsState(stateFile, state);
    await resolved();
    return { status: result.status, id, permalink: post.permalink };
  } catch (err) {
    const status = pressed ? 'unconfirmed' : err?.errorClass || 'error';
    await alarm(status, String(err?.message || err).replace(/\s+/g, ' ').slice(0, 300));
    return { status, ...(id ? { id } : {}) };
  } finally {
    rmSync(downloads, { recursive: true, force: true });
  }
}
