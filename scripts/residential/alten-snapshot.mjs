#!/usr/bin/env node
/**
 * alten-snapshot.mjs — fetcher residenziale per il membro `alten`.
 *
 * Gira sul Mac del proprietario (IP residenziale: da un IP di datacenter
 * alten.ch risponde sempre con la challenge Cloudflare) e fa UNA cosa: scarica
 * le pagine pubbliche (elenco + dettagli svizzeri) con un Chromium con UA Chrome
 * reale e le carica su GCS. Parser, guardie, commit e traduzioni restano nella
 * pipeline normale della VM, che legge la copia con
 * `scripts/lib/residential-snapshot.mjs`.
 *
 *   node scripts/residential/alten-snapshot.mjs [--out <dir>] [--dry-run]
 *
 *   --out <dir>   copia locale (stesso layout di `residential/alten/`); senza
 *                 --out una cartella temporanea che si cancella a fine run
 *   --dry-run     niente upload (con --out la copia resta su disco)
 *
 * Codici di uscita: 0 ok; 3 challenge; 4 elenco vuoto/parziale o dettagli
 * mancanti (NIENTE upload); 5 upload fallito; 1 altro. Una copia incompleta
 * non si carica mai: la VM tiene l'ultima buona e passa agli altri gradini
 * quando diventa stantia.
 *
 * Env: RESIDENTIAL_HOST (default: nome corto della macchina) e RESIDENTIAL_ROLE
 * (primary|secondary) finiscono in manifest.json e latest.json come informazione.
 * Registro dei membri: scripts/residential/members.json.
 *
 * Ritmo: <= 0,9 richieste/s (1,1 s tra due navigazioni), tetto 40 pagine.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import {
  AntiBotChallengeError,
  createRequestPacer,
  isAntiBotChallengeError,
  isCloudflareChallenge,
} from '../lib/cloudflare-challenge.mjs';
import { chromeUserAgent } from '../lib/stealth-browser.mjs';
import { launchChromium } from '../lib/ensure-chromium.mjs';
import {
  RESIDENTIAL_BUCKET,
  RESIDENTIAL_PREFIX,
  buildResidentialManifest,
  buildResidentialPointer,
  readResidentialSnapshot,
  residentialOrigin,
  residentialObjectName,
  residentialRunPath,
  sha256Hex,
} from '../lib/residential-snapshot.mjs';

export const MEMBER = 'alten';
export const CAREERS_URL = 'https://www.alten.ch/career/jobs/';
export const MIN_REQUEST_INTERVAL_MS = 1100;
export const MAX_PAGE_REQUESTS = 40;
const LISTING_PAGE_CAP = 100;
const CHALLENGE_GRACE_MS = 20_000;
const PAGE_TIMEOUT_MS = 60_000;
const TRUSTED_HOSTS = new Set(['www.alten.ch', 'alten.ch']);

export class IncompleteSnapshotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IncompleteSnapshotError';
    this.code = 'snapshot_incomplete';
  }
}

export function isTrustedAltenUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && TRUSTED_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Dai dati dell'elenco (gia' letto dal parser) alle URL dei dettagli da
 * scaricare. Lancia se l'elenco non e' una lettura completa.
 *
 * @param {Array<{href: string, location: string}> & { altenListingMarkupSeen?: boolean, altenListingSkippedMalformedRows?: number }} rows
 * @param {(location: string) => boolean} isSwissLocation
 */
export function selectDetailUrls(rows, isSwissLocation) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new IncompleteSnapshotError('elenco vuoto: nessuna copia caricata');
  }
  if (rows.altenListingMarkupSeen !== true) {
    throw new IncompleteSnapshotError('elenco senza il contenitore degli annunci: markup non riconosciuto');
  }
  if ((rows.altenListingSkippedMalformedRows || 0) > 0) {
    throw new IncompleteSnapshotError(`elenco con ${rows.altenListingSkippedMalformedRows} righe malformate`);
  }
  if (rows.length >= LISTING_PAGE_CAP) {
    throw new IncompleteSnapshotError(`elenco al tetto di ${LISTING_PAGE_CAP} righe: terminazione non dimostrata`);
  }
  const urls = [];
  for (const row of rows) {
    if (!isSwissLocation(row.location)) continue;
    if (!isTrustedAltenUrl(row.href)) {
      throw new IncompleteSnapshotError(`URL di dettaglio fuori dominio o non assoluto: ${String(row.href).slice(0, 80)}`);
    }
    if (!urls.includes(row.href)) urls.push(row.href);
  }
  if (urls.length + 1 > MAX_PAGE_REQUESTS) {
    throw new IncompleteSnapshotError(`${urls.length} dettagli superano il tetto di ${MAX_PAGE_REQUESTS} pagine per run`);
  }
  return urls;
}

/**
 * Scrive su `stageDir` il run e (per ultimo) latest.json. Ritorna i percorsi
 * relativi dei file del run nell'ordine di upload.
 *
 * @param {{ stageDir: string, member?: string, fetchedAt: string, pages: Array<{ kind: string, url: string, status: number, title: string, html: string }>, host?: string, role?: string }} input
 */
export function writeSnapshotFiles({ stageDir, member = MEMBER, fetchedAt, pages, host, role }) {
  const run = residentialRunPath(fetchedAt);
  const runDir = path.join(stageDir, run);
  fs.mkdirSync(runDir, { recursive: true });
  let detailCount = 0;
  const entries = pages.map((page) => {
    const file = page.kind === 'listing' ? 'listing.html' : `detail-${++detailCount}.html`;
    const buffer = Buffer.from(page.html, 'utf8');
    fs.writeFileSync(path.join(runDir, file), buffer);
    return {
      kind: page.kind,
      url: page.url,
      file,
      status: page.status,
      title: page.title,
      sha256: sha256Hex(buffer),
      bytes: buffer.length,
    };
  });
  const manifest = buildResidentialManifest({ member, fetchedAt, pages: entries, host, role });
  fs.writeFileSync(path.join(runDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const pointer = buildResidentialPointer({ run, fetchedAt, pages: entries.length, host, role });
  fs.writeFileSync(path.join(stageDir, 'latest.json'), `${JSON.stringify(pointer, null, 2)}\n`);
  return { run, runFiles: [...entries.map((entry) => entry.file), 'manifest.json'], pointer, manifest };
}

/** Comandi `gcloud storage` (rispetta CLOUDSDK_CONFIG); i file del run prima, latest.json per ultimo. */
export function planUploads({ stageDir, run, runFiles, bucket = RESIDENTIAL_BUCKET, prefix = RESIDENTIAL_PREFIX, member = MEMBER }) {
  const runDest = `gs://${bucket}/${residentialObjectName(member, run, prefix)}`;
  const steps = [{
    args: ['storage', 'cp', '--quiet', ...runFiles.map((file) => path.join(stageDir, run, file)), runDest],
  }, {
    args: ['storage', 'cp', '--quiet', path.join(stageDir, 'latest.json'), `gs://${bucket}/${residentialObjectName(member, 'latest.json', prefix)}`],
  }];
  return steps;
}

function parseArgs(argv) {
  const options = { out: '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--out') options.out = argv[++i] || '';
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`opzione sconosciuta: ${arg}`);
  }
  return options;
}

// ---- browser ---------------------------------------------------------------

async function snapshotOf(page) {
  const title = await page.title().catch(() => '');
  const html = await page.content().catch(() => '');
  return { title, html };
}

async function fetchPage(page, pacer, url, { kind, parser }) {
  const result = await fetchPageOnce(page, pacer, url, { kind, parser });
  if (result.status !== 200) throw new IncompleteSnapshotError(`${kind} ${url}: HTTP ${result.status}`);
  return result;
}

async function fetchPageOnce(page, pacer, url, { kind, parser }) {
  await pacer.take(url);
  const startedAt = Date.now();
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
  const nav = {
    status: typeof response?.status === 'function' ? response.status() : 0,
    cfMitigated: typeof response?.headers === 'function' ? (response.headers()['cf-mitigated'] ?? null) : null,
  };
  let previousSignature = null;
  for (;;) {
    const { title, html } = await snapshotOf(page);
    if (isCloudflareChallenge({ title, html, status: nav.status, cfMitigated: nav.cfMitigated })) {
      if (Date.now() - startedAt >= CHALLENGE_GRACE_MS) {
        throw new AntiBotChallengeError(
          `alten challenge not cleared after ${Math.round((Date.now() - startedAt) / 1000)}s on ${kind} (title "${title.slice(0, 40)}")`,
          { tier: 'mac-residential', waitedMs: Date.now() - startedAt, title },
        );
      }
    } else if (kind === 'listing') {
      const rows = parser.parseAltenListingHtml(html);
      const hasEvidence = rows.length > 0 || rows.altenListingEmptyStateObserved === true;
      const signature = JSON.stringify(rows.map((row) => [row.title, row.href, row.location]));
      if (hasEvidence && signature === previousSignature) return { url, status: nav.status, title, html };
      previousSignature = signature;
    } else if (/wp-block-jobboard-offer/i.test(html) && parser.parseAltenDetailHtml(html, url).title) {
      return { url, status: nav.status, title, html };
    }
    if (Date.now() - startedAt >= PAGE_TIMEOUT_MS) {
      throw new IncompleteSnapshotError(`${kind} ${url}: contenuto non disponibile entro ${PAGE_TIMEOUT_MS / 1000}s (HTTP ${nav.status})`);
    }
    await page.waitForTimeout(1000);
  }
}

async function fetchAllPages() {
  const parser = await import('../lib/alten-job-parser.mjs');
  const pacer = createRequestPacer({ minIntervalMs: MIN_REQUEST_INTERVAL_MS, maxRequests: MAX_PAGE_REQUESTS });
  const browser = await launchChromium({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try {
    const context = await browser.newContext({
      userAgent: process.env.JOBS_CRAWLER_USER_AGENT || chromeUserAgent(browser.version()),
      viewport: { width: 1440, height: 1200 },
      locale: 'de-CH',
      timezoneId: 'Europe/Zurich',
    });
    const page = await context.newPage();
    const fetchedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const listing = await fetchPage(page, pacer, CAREERS_URL, { kind: 'listing', parser });
    const rows = parser.parseAltenListingHtml(listing.html);
    const detailUrls = selectDetailUrls(rows, parser.isAltenSwissLocation);
    console.log(`elenco: ${rows.length} righe, ${detailUrls.length} svizzere`);
    const pages = [{ kind: 'listing', ...listing }];
    for (const url of detailUrls) {
      const detail = await fetchPage(page, pacer, url, { kind: 'detail', parser });
      pages.push({ kind: 'detail', ...detail });
      console.log(`dettaglio ${pages.length - 1}/${detailUrls.length}: ${url} (HTTP ${detail.status})`);
    }
    return { fetchedAt, pages, requests: pacer.count };
  } finally {
    await browser.close().catch(() => {});
  }
}

function gcloud(args) {
  return execFileSync('gcloud', args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 5 * 60_000 });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('uso: alten-snapshot.mjs [--out <dir>] [--dry-run]');
    return 0;
  }
  const keepStage = Boolean(options.out);
  const stageDir = options.out ? path.resolve(options.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'alten-residential-'));
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    const origin = residentialOrigin(); // prima del fetch: un ruolo errato non deve costare 40 richieste
    const { fetchedAt, pages, requests } = await fetchAllPages();
    const written = writeSnapshotFiles({ stageDir, fetchedAt, pages, ...origin });
    // Prova di contratto: la copia appena scritta deve passare il lettore che
    // usera' la VM (sha256, challenge, status, freschezza).
    const check = await readResidentialSnapshot({ member: MEMBER, dir: stageDir });
    console.log(`copia ${written.run}: ${check.pages.length} pagine, ${requests} richieste, host ${origin.host}${origin.role ? ` ruolo ${origin.role}` : ''}, lettore OK`);
    for (const entry of check.manifest.pages) {
      console.log(`  ${entry.file}  HTTP ${entry.status}  ${entry.bytes} B  sha256 ${entry.sha256.slice(0, 16)}…  ${entry.url}`);
    }
    if (options.dryRun) {
      console.log(`dry-run: nessun upload${keepStage ? ` (copia in ${stageDir})` : ''}`);
      return 0;
    }
    const bucket = process.env.JOBS_RESIDENTIAL_BUCKET || RESIDENTIAL_BUCKET;
    try {
      for (const step of planUploads({ stageDir, run: written.run, runFiles: written.runFiles, bucket })) gcloud(step.args);
    } catch (error) {
      console.error(`upload fallito: ${error.message}`);
      return 5;
    }
    console.log(`caricato gs://${bucket}/${residentialObjectName(MEMBER, written.run)} e latest.json`);
    return 0;
  } catch (error) {
    if (isAntiBotChallengeError(error)) {
      console.error(`challenge: ${error.message}`);
      return 3;
    }
    if (error?.code === 'snapshot_incomplete' || error?.code === 'request_budget_exhausted') {
      console.error(`copia incompleta, non caricata: ${error.message}`);
      return 4;
    }
    console.error(`errore: ${error?.stack || error}`);
    return 1;
  } finally {
    if (!keepStage) fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().then((code) => { process.exitCode = code; });
}
