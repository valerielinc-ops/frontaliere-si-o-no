/**
 * Membri da rilanciare dalla Svizzera quando la VM dei crawler gira in un'altra regione.
 *
 * Alcuni siti rifiutano l'IP italiano (misurato il 2026-12-23: `www.stadt-zuerich.ch` non risponde da
 * europe-west8 e risponde in 0,2 s da europe-west6; `locarnofestival.ch` da' 403 al robots.txt solo da
 * Milano). Nessun elenco scritto a mano: un membro e' sospetto quando scatta almeno uno dei due inneschi.
 *
 * 1. Rifiuto di rete: e' fallito (uscita diversa da 0, o esito di fetch fra quelli di guasto), il suo log
 *    porta un rifiuto (403/451, connessione fallita o scaduta) e ha annunci pubblicati.
 * 2. Calo del conteggio: in questo giro non ha letto annunci, o ne ha letti meta' o meno di quelli
 *    dell'ultimo giro accettato. Vale qualunque sia l'uscita: un rifiuto puo' presentarsi come pagina
 *    vuota, filtro a zero o elenco monco, con uscita 0 e senza errori di rete nel log.
 *
 * Un membro nuovo, bloccato dal primo giorno e senza annunci, resta fuori: lo coprono le segnalazioni di
 * guasto del crawler.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CRAWLER_FETCH_FAILURE_OUTCOMES } from './crawler-fetch-outcome.mjs';

/** 429 e 401 restano fuori dal primo innesco: sono limiti di ritmo e di accesso, non un rifiuto dell'IP. */
export const NETWORK_REFUSAL_RE = /HTTP (?:403|451)\b|\bfetch failed\b|ETIMEDOUT|ECONNRESET|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|ERR_CONNECTION_[A-Z_]+|ERR_TIMED_OUT|page\.goto: Timeout|aborted due to timeout/u;

const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const jobCount = (slice) => (Array.isArray(slice) ? slice : slice?.jobs)?.length ?? 0;

/** Annunci letti dalla fonte secondo un riepilogo: `parsed`, o `total` per chi non lo scrive. */
const observedCount = (summary) => [summary?.parsed, summary?.total].find((value) => Number.isFinite(value)) ?? null;

const dataFiles = (member, workDir) => {
  const id = member.crawlerId ?? member.slug;
  return {
    summary: path.join(workDir, 'data', 'jobs-crawler-summaries', 'by-crawler', `${id}.json`),
    slice: path.join(workDir, 'data', 'jobs', 'by-crawler', `${id}.json`),
  };
};

/** Da chiamare PRIMA di lanciare i membri: i crawler riscrivono riepilogo e slice sul posto. */
export function snapshotBaselines(members, workDir) {
  return new Map(members.map((member) => {
    const files = dataFiles(member, workDir);
    const summary = readJson(files.summary);
    return [member.slug, { generatedAt: summary?.generatedAt ?? null, observed: observedCount(summary), published: jobCount(readJson(files.slice)) }];
  }));
}

/** @returns {string[]} gli slug (quelli che `CRAWLER_RUNNER_ONLY_MEMBERS` accetta) */
export function egressSuspects({ members, memberStateDir, workDir, baselines }) {
  return members.filter((member) => {
    const files = dataFiles(member, workDir);
    const status = readText(path.join(memberStateDir, `${member.slug}.status`)).trim();
    const summary = readJson(files.summary);
    const before = baselines.get(member.slug);

    const failed = (status !== '' && status !== '0') || CRAWLER_FETCH_FAILURE_OUTCOMES.has(summary?.lastFetchOutcome);
    if (failed && NETWORK_REFUSAL_RE.test(readText(path.join(memberStateDir, `${member.slug}.log`))) && jobCount(readJson(files.slice)) > 0) return true;

    // L'ultimo giro accettato: il suo conteggio, o gli annunci pubblicati se quel giro non ne aveva letti.
    const accepted = before?.observed > 0 ? before.observed : before?.published ?? 0;
    if (!(accepted > 0)) return false;
    // Un riepilogo non riscritto non dice nulla di questo giro: con un'uscita buona il conteggio resta ignoto,
    // altrimenti (watchdog, crash) il membro non ha letto niente.
    const rewritten = summary !== null && (summary.generatedAt ?? null) !== before.generatedAt;
    const observed = rewritten ? observedCount(summary) : status === '0' ? null : 0;
    return observed !== null && observed <= accepted / 2;
  }).map((member) => member.slug);
}

/** Riga che `run-wave.mjs` cerca nei log del container. */
export function egressSuspectsLine(group, slugs) {
  return `EGRESS_SOSPETTI gruppo=${group} membri=${slugs.join(',')}`;
}
