/**
 * Membri da rilanciare dalla Svizzera quando la VM dei crawler gira in un'altra regione.
 *
 * Alcuni siti rifiutano l'IP italiano (misurato il 2026-12-23: `www.stadt-zuerich.ch` non risponde da
 * europe-west8 e risponde in 0,2 s da europe-west6; `locarnofestival.ch` da' 403 al robots.txt solo da
 * Milano). Nessun elenco scritto a mano: un membro e' sospetto quando valgono insieme
 *   1. e' fallito (uscita diversa da 0, o esito di fetch fra quelli di guasto);
 *   2. il suo log porta un rifiuto di rete (403/451, connessione fallita o scaduta);
 *   3. ha annunci pubblicati, quindi c'e' qualcosa da non far invecchiare.
 * Il punto 3 lascia fuori un membro nuovo, bloccato dal primo giorno e ancora a zero annunci: quello
 * resta coperto dalle segnalazioni di guasto del crawler.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CRAWLER_FETCH_FAILURE_OUTCOMES } from './crawler-fetch-outcome.mjs';

/** 429 e 401 restano fuori: sono limiti di ritmo e di accesso, non un rifiuto dell'IP. */
export const NETWORK_REFUSAL_RE = /HTTP (?:403|451)\b|\bfetch failed\b|ETIMEDOUT|ECONNRESET|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|ERR_CONNECTION_[A-Z_]+|ERR_TIMED_OUT|page\.goto: Timeout|aborted due to timeout/u;

const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const jobCount = (slice) => (Array.isArray(slice) ? slice : slice?.jobs)?.length ?? 0;

/** @returns {string[]} gli slug (quelli che `CRAWLER_RUNNER_ONLY_MEMBERS` accetta) */
export function egressSuspects({ members, memberStateDir, workDir }) {
  return members.filter((member) => {
    const id = member.crawlerId ?? member.slug;
    const status = readText(path.join(memberStateDir, `${member.slug}.status`)).trim();
    const outcome = readJson(path.join(workDir, 'data', 'jobs-crawler-summaries', 'by-crawler', `${id}.json`))?.lastFetchOutcome;
    const failed = (status !== '' && status !== '0') || CRAWLER_FETCH_FAILURE_OUTCOMES.has(outcome);
    if (!failed) return false;
    if (!NETWORK_REFUSAL_RE.test(readText(path.join(memberStateDir, `${member.slug}.log`)))) return false;
    return jobCount(readJson(path.join(workDir, 'data', 'jobs', 'by-crawler', `${id}.json`))) > 0;
  }).map((member) => member.slug);
}

/** Riga che `run-wave.mjs` cerca nei log del container. */
export function egressSuspectsLine(group, slugs) {
  return `EGRESS_SOSPETTI gruppo=${group} membri=${slugs.join(',')}`;
}
