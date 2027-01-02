/**
 * Coda delle richieste di articoli ASTRA (`config/astra_vehicle_stats.articleOutbox`).
 *
 * Il refresh aggiunge una richiesta `pending` per ogni settimana o mese nuovo; `dispatch-astra-articles.mjs`
 * la consegna al generatore del corpus (coda Firestore della VM) e al giro dopo ne legge l'esito. Stati:
 *   pending     da consegnare (anche dopo un tentativo senza articolo)
 *   queued      consegnata, esito non ancora letto
 *   generated   articolo nel corpus
 *   drafted     bozza italiana salvata, traduzioni incomplete: la riprende il generatore nei giri della sezione
 *   superseded  sostituita da un periodo piu' recente della stessa rubrica
 *   failed      tentativi finiti
 *   dispatched  consegnata, esito non leggibile: non si ripete, per non scrivere due articoli sullo stesso periodo
 */
import { createHash } from "node:crypto";
import { isKnownPeriod } from "./astra-vehicle-stats-parser.mjs";

const ARTICLE_OUTBOX_LIMIT = 100;
export const MAX_ARTICLE_ATTEMPTS = 3;
const OPEN_STATUSES = new Set(["pending", "queued"]);
const STATUSES = new Set([...OPEN_STATUSES, "generated", "drafted", "superseded", "failed", "dispatched"]);

const byCreation = (a, b) =>
  String(a.createdAt || "").localeCompare(String(b.createdAt || "")) ||
  String(a.key).localeCompare(String(b.key));

const withoutUndefined = (entry) =>
  Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));

/**
 * Keep article dispatch separate from the current data snapshot. The refresh
 * must be allowed to fail after Firestore has been updated without losing the
 * one-shot signal for the next run.
 */
export function buildArticleOutbox(previous, weeklyPeriod, monthlyPeriod, generatedAt) {
  const entries = new Map();
  for (const entry of Array.isArray(previous?.articleOutbox) ? previous.articleOutbox : []) {
    if (!entry?.key || !entry?.url) continue;
    if (!STATUSES.has(entry.status)) continue;
    if (!isKnownPeriod(entry.period)) continue;
    entries.set(String(entry.key), { ...entry });
  }

  const enqueue = (cadence, period, section) => {
    const previousValue = previous?.[cadence]?.latest?.period;
    if (!previousValue || !isKnownPeriod(period) || previousValue === period) return;
    const key = `${cadence}/${period}/${section}`;
    if (entries.has(key)) return;
    entries.set(key, {
      key,
      cadence,
      period,
      section,
      url: `stats-astra://${cadence}/${encodeURIComponent(period)}/${section}`,
      status: "pending",
      createdAt: generatedAt,
    });
  };
  enqueue("weekly", weeklyPeriod, "frontaliere");
  enqueue("monthly", monthlyPeriod, "svizzera");
  enqueue("monthly", monthlyPeriod, "frontaliere");

  const sorted = [...entries.values()].sort(byCreation);
  const open = sorted.filter((entry) => OPEN_STATUSES.has(entry.status));
  const closed = sorted.filter((entry) => !OPEN_STATUSES.has(entry.status));
  const closedSlots = Math.max(0, ARTICLE_OUTBOX_LIMIT - open.length);
  return [...(closedSlots > 0 ? closed.slice(-closedSlots) : []), ...open].sort(byCreation);
}

/**
 * Sezione del corpus in cui esce la richiesta. I dati sul Ticino vanno in `canton-ti`: in `frontaliere` il
 * controllo di pertinenza del generatore li rifiuta, perche' non provano un nesso con chi passa il confine.
 */
export function articleTarget(entry) {
  return entry.section === "svizzera"
    ? { section: "svizzera", env: {} }
    : { section: "canton-ti", env: { STATS_ASTRA_CANTON_TI: "1" } };
}

/** Id stabile del lavoro: stessa fonte = stesso documento di coda (come `queueId` del runner). */
export function articleJobId(url) {
  return `astra-${createHash("sha256").update(url).digest("hex").slice(0, 40)}`;
}

/** Come `queueRunId` del runner: e' anche il nome del documento del funnel con l'esito. */
export function articleRunId(entry) {
  return `vm-${articleJobId(entry.url)}-${Date.parse(entry.queuedAt)}`;
}

/** Aggiorna una richiesta `queued` dal documento di coda e dall'esito del funnel del runner. */
export function settleQueuedEntry(entry, { job, run, now }) {
  if (entry.status !== "queued" || job?.active) return entry;
  const close = (status, outcome) => withoutUndefined({ ...entry, status, outcome, settledAt: now });
  if (run?.outcome === "generated") return close("generated", "generated");
  // La bozza salvata esce coi giri normali della sezione: una seconda consegna scriverebbe un altro articolo.
  if (run?.rows?.some((row) => row.reason === "translation-incomplete")) return close("drafted", "translation-incomplete");
  // Passata a Cloud Run, documento sparito o uscita senza esito: l'articolo potrebbe esserci.
  const failedRun = job?.status === "done" && Number(job.exitCode) !== 0;
  if (!run && !failedRun) return close("dispatched", job?.status === "handed-off" ? "cloud-run" : "unknown");
  if (run?.outcome === "unknown") return close("dispatched", "unknown");

  const outcome = run ? [run.outcome, run.reason].filter(Boolean).join("/") : `exit-${job.exitCode}`;
  // Fermata prima di generare (quota Codex, suite rossa): non e' un tentativo.
  const attempts = Math.max(0, (entry.attempts || 0) - (run?.outcome === "skipped" ? 1 : 0));
  return { ...close(attempts >= MAX_ARTICLE_ATTEMPTS ? "failed" : "pending", outcome), attempts };
}

/** Un solo periodo in attesa per rubrica: i piu' vecchi restano in elenco, chiusi con il motivo. */
export function supersedeOlderPeriods(outbox, now) {
  const newest = new Map();
  for (const entry of outbox) {
    const line = `${entry.cadence}/${entry.section}`;
    if (!newest.has(line) || entry.period > newest.get(line)) newest.set(line, entry.period);
  }
  return outbox.map((entry) => {
    const latest = newest.get(`${entry.cadence}/${entry.section}`);
    if (entry.status !== "pending" || entry.period === latest) return entry;
    return {
      ...entry,
      status: "superseded",
      supersededBy: latest,
      reason: `dati superati dal periodo ${latest}: un articolo per periodo arretrato sarebbe quasi uguale`,
      settledAt: now,
    };
  });
}

/**
 * Motivo per cui la richiesta aspetta il prossimo giro, o null. Sono i limiti del tick del corpus
 * (`runner/lib/generate-tick.mjs`): un articolo ASTRA sta dentro i tetti giornalieri, non sopra.
 */
export function articleHoldReason({ config, stats, activeJobs, section }) {
  if (!config || config.paused !== false) return "runner in pausa";
  const routed = !Array.isArray(config.dispatchSections) || config.dispatchSections.includes(section);
  if (!["vm", "auto"].includes(config.dispatch) || !routed) return "la sezione non passa dalla coda della VM";
  const generating = activeJobs.filter((job) => job.kind === "generate");
  if ((stats?.generated || 0) + generating.length >= (config.maxDaily ?? 0)) return "tetto giornaliero di articoli";
  if ((stats?.launched || 0) >= (config.maxLaunchDaily ?? 0)) return "tetto giornaliero di lanci";
  const press = Array.isArray(config.pressSections) && config.pressSections.includes(section);
  const cap = press ? config.pressSectionDailyCap : config.sectionDailyCap;
  const inFlight = generating.filter((job) => job.args?.[job.args.indexOf("--section") + 1] === section).length;
  if (cap > 0 && (stats?.sections?.[section] || 0) + inFlight >= cap) return "tetto giornaliero della sezione";
  return null;
}
