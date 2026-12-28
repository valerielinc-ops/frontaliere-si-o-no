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
 * Un HTTP 429 nel log del membro corrente o una sosta Workday appena attestata
 * impedisce entrambi gli inneschi. Gli altri membri conservano i propri esiti.
 *
 * Sosta: il lancio svizzero confronta quanto ha letto con quanto aveva letto Milano. Se termina pulito e non
 * legge di piu', il membro non si rilancia per il solo calo per 7 giorni (un oggetto per membro in
 * `vm/egress/`, cosi' lanci contemporanei non si sovrascrivono). Un lancio svizzero guasto (uscita diversa
 * da 0, esito di guasto, riepilogo non riscritto, rete, 429 o 5xx nel log) non prova niente e non scrive. Il rifiuto di rete ignora
 * la sosta.
 *
 * Un membro nuovo, bloccato dal primo giorno e senza annunci, resta fuori: lo coprono le segnalazioni di
 * guasto del crawler.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CRAWLER_FETCH_FAILURE_OUTCOMES, WORKDAY_COOLDOWN_ABORT_KIND } from './crawler-fetch-outcome.mjs';

/** 429 e 401 restano fuori dal primo innesco: sono limiti di ritmo e di accesso, non un rifiuto dell'IP. */
export const NETWORK_REFUSAL_RE = /HTTP (?:403|451)\b|\bfetch failed\b|ETIMEDOUT|ECONNRESET|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|ERR_CONNECTION_[A-Z_]+|ERR_TIMED_OUT|page\.goto: Timeout|aborted due to timeout/u;
const HTTP_RATE_LIMIT_RE = /\bHTTP 429\b/u;

const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const jobCount = (slice) => (Array.isArray(slice) ? slice : slice?.jobs)?.length ?? 0;

/** Annunci letti dalla fonte secondo un riepilogo: `parsed`, o `total` per chi non lo scrive. */
const observedCount = (summary) => [summary?.parsed, summary?.total].find((value) => Number.isFinite(value)) ?? null;

/** Riepilogo e slice di un membro nel checkout. */
export const memberDataFiles = (member, workDir) => {
  const id = member.crawlerId ?? member.slug;
  return {
    summary: path.join(workDir, 'data', 'jobs-crawler-summaries', 'by-crawler', `${id}.json`),
    slice: path.join(workDir, 'data', 'jobs', 'by-crawler', `${id}.json`),
  };
};

export const EGRESS_COOLDOWN_DAYS = 7;

/** Oggetto GCS dello stato di sosta; `run-wave.mjs` legge lo stesso percorso. */
export const egressStateObject = (slug) => `vm/egress/${slug}.json`;

const memberStatus = (member, memberStateDir) => readText(path.join(memberStateDir, `${member.slug}.status`)).trim();

/**
 * Annunci letti in questo giro. Un riepilogo non riscritto non dice nulla: con un'uscita buona il conteggio
 * resta ignoto (`null`), altrimenti (watchdog, crash) il membro non ha letto niente.
 */
function observedThisRun(member, { memberStateDir, workDir, before }) {
  const summary = readJson(memberDataFiles(member, workDir).summary);
  const rewritten = summary !== null && (summary.generatedAt ?? null) !== before?.generatedAt;
  return rewritten ? observedCount(summary) : memberStatus(member, memberStateDir) === '0' ? null : 0;
}

/** Da chiamare PRIMA di lanciare i membri: i crawler riscrivono riepilogo e slice sul posto. */
export function snapshotBaselines(members, workDir) {
  return new Map(members.map((member) => {
    const files = memberDataFiles(member, workDir);
    const summary = readJson(files.summary);
    return [member.slug, { generatedAt: summary?.generatedAt ?? null, observed: observedCount(summary), published: jobCount(readJson(files.slice)) }];
  }));
}

/** @returns {{slug: string, count: number, refused: boolean}[]} `slug` e' quello che `CRAWLER_RUNNER_ONLY_MEMBERS` accetta */
export function egressSuspects({ members, memberStateDir, workDir, baselines }) {
  return members.flatMap((member) => {
    const files = memberDataFiles(member, workDir);
    const status = memberStatus(member, memberStateDir);
    const summary = readJson(files.summary);
    const before = baselines.get(member.slug);
    const log = readText(path.join(memberStateDir, `${member.slug}.log`));
    const currentCooldown = summary?.generatedAt && summary.generatedAt !== before?.generatedAt
      && summary.abortKind === WORKDAY_COOLDOWN_ABORT_KIND;
    if (HTTP_RATE_LIMIT_RE.test(log) || currentCooldown) return [];

    const observed = observedThisRun(member, { memberStateDir, workDir, before });
    const failed = (status !== '' && status !== '0') || CRAWLER_FETCH_FAILURE_OUTCOMES.has(summary?.lastFetchOutcome);
    const refused = failed && NETWORK_REFUSAL_RE.test(log) && jobCount(readJson(files.slice)) > 0;

    // L'ultimo giro accettato: il suo conteggio, o gli annunci pubblicati se quel giro non ne aveva letti.
    const accepted = before?.observed > 0 ? before.observed : before?.published ?? 0;
    const dropped = accepted > 0 && observed !== null && observed <= accepted / 2;

    return refused || dropped ? [{ slug: member.slug, count: observed ?? 0, refused }] : [];
  });
}

/** Riga che `run-wave.mjs` cerca nei log del container. */
export function egressSuspectsLine(group, suspects) {
  return `EGRESS_SOSPETTI gruppo=${group} membri=${suspects.map((s) => `${s.slug}:${s.count}:${s.refused ? 'rete' : 'calo'}`).join(',')}`;
}

/** `CRAWLER_EGRESS_MILAN_COUNTS` (`slug:n,slug:n`), presente solo nel lancio di ripiego. */
export function parseMilanCounts(value) {
  const pairs = String(value ?? '').split(',').map((part) => /^([a-z0-9-]+):(\d+)$/u.exec(part.trim())).filter(Boolean);
  return pairs.length ? new Map(pairs.map(([, slug, count]) => [slug, Number(count)])) : null;
}

async function metadataToken(fetchImpl) {
  const token = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!token.ok) throw new Error(`metadata token HTTP ${token.status}`);
  return (await token.json()).access_token;
}

async function getEgressState(object, { bucket, fetchImpl = fetch }) {
  const response = await fetchImpl(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`, {
    headers: { Authorization: `Bearer ${await metadataToken(fetchImpl)}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GCS get ${object} HTTP ${response.status}`);
  return response.json();
}

async function putEgressState(object, body, { bucket, fetchImpl = fetch }) {
  const response = await fetchImpl(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(object)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await metadataToken(fetchImpl)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GCS put ${object} HTTP ${response.status}`);
}

/** Limiti di ritmo e guasti del server: come un rifiuto di rete, la lettura puo' essere parziale. */
const SOURCE_TROUBLE_RE = /HTTP (?:429|5\d\d)\b/u;

/**
 * Lettura che prova qualcosa: uscita 0, riepilogo riscritto in questo giro, nessun esito di guasto. L'esito e'
 * facoltativo: con una riga di rete, 429 o 5xx nel log la lettura non vale, qualunque sia il conteggio.
 */
function cleanRead(member, { memberStateDir, workDir, before }) {
  if (memberStatus(member, memberStateDir) !== '0') return null;
  const summary = readJson(memberDataFiles(member, workDir).summary);
  if (summary === null || (summary.generatedAt ?? null) === before?.generatedAt) return null;
  if (CRAWLER_FETCH_FAILURE_OUTCOMES.has(summary.lastFetchOutcome)) return null;
  const log = readText(path.join(memberStateDir, `${member.slug}.log`));
  return NETWORK_REFUSAL_RE.test(log) || SOURCE_TROUBLE_RE.test(log) ? null : observedCount(summary);
}

/** Giorni di sosta totale dopo N lanci svizzeri inutili di fila: il primo non basta, puo' essere un guasto passeggero. */
const uselessPauseDays = (useless) => (useless < 2 ? 0 : useless === 2 ? 3 : EGRESS_COOLDOWN_DAYS);

/**
 * Nel lancio svizzero, scrive quanto e' servito a ogni membro:
 * - `until`: lettura pulita che non supera Milano. Per 7 giorni niente rilancio per un calo; il rifiuto di rete passa.
 * - `blockedUntil`: secondo lancio di fila senza un annuncio piu' di Milano, comunque sia finito (timeout, 429,
 *   rifiuto anche qui). Niente rilancio per nessun motivo per 3 giorni, poi 7: dal 23 al 26-12-2026 i membri rotti
 *   in entrambe le sedi ripartivano a ogni ondata, 86 lanci su 115 senza un annuncio in piu'.
 * Un lancio utile azzera il conto. Un errore di lettura o scrittura dello stato non fa fallire il gruppo: al
 * massimo si rilancia ancora.
 */
export async function recordSwissOutcomes({
  milanCounts, members, memberStateDir, workDir, baselines, bucket, now = new Date(), log = () => {},
  read = (object) => getEgressState(object, { bucket }),
  write = (object, body) => putEgressState(object, body, { bucket }),
}) {
  const after = (days) => new Date(now.getTime() + days * 86_400_000).toISOString();
  for (const member of members) {
    if (!milanCounts.has(member.slug)) continue;
    const object = egressStateObject(member.slug);
    const before = baselines.get(member.slug);
    const milan = milanCounts.get(member.slug);
    const clean = cleanRead(member, { memberStateDir, workDir, before });
    const swiss = clean ?? observedThisRun(member, { memberStateDir, workDir, before });
    try {
      const previous = await read(object);
      if (swiss !== null && swiss > milan) {
        if (previous) await write(object, { slug: member.slug, milan, swiss, useless: 0, until: null, blockedUntil: null, checkedAt: now.toISOString() });
        log(`[egress] ${member.slug}: Milano ${milan}, Svizzera ${swiss}, nessuna sosta`);
        continue;
      }
      const useless = (previous?.useless ?? 0) + 1;
      const pause = uselessPauseDays(useless);
      const until = clean === null ? null : after(EGRESS_COOLDOWN_DAYS);
      const blockedUntil = pause ? after(pause) : null;
      await write(object, { slug: member.slug, milan, swiss, useless, until, blockedUntil, checkedAt: now.toISOString() });
      log(`[egress] ${member.slug}: Milano ${milan}, Svizzera ${swiss ?? 'senza lettura'}, lancio inutile n. ${useless}, calo in sosta fino al ${until ?? '-'}, tutto fino al ${blockedUntil ?? '-'}`);
    } catch (error) {
      log(`[egress] ${member.slug}: stato non aggiornato (${error.message})`);
    }
  }
}
