#!/usr/bin/env node
/**
 * Consegna al generatore del corpus le richieste di articoli ASTRA e ne legge l'esito.
 *
 *   node scripts/dispatch-astra-articles.mjs [--dry-run] [--reopen <chiave>]...
 *
 * Il generatore gira sulla VM del corpus e prende i lavori da Firestore `corpus_runner_queue`, la stessa coda
 * riempita dal tick: qui si scrive un lavoro `generate --section S --url stats-astra://...`, che passa per gli
 * stessi controlli di qualita' e di doppione degli altri articoli e va online col lotto successivo.
 * `--reopen` rimette in attesa una richiesta chiusa (per esempio `monthly/2026-12/svizzera`).
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  articleHoldReason,
  articleJobId,
  articleRunId,
  articleTarget,
  settleQueuedEntry,
  supersedeOlderPeriods,
} from "./lib/astra-article-outbox.mjs";

const STATS_DOC = "config/astra_vehicle_stats";
const RUNNER_CONFIG_DOC = "config/corpus_runner";
const QUEUE = "corpus_runner_queue";
const utcDay = (date) => date.toISOString().slice(0, 10);

async function readRun(db, entry) {
  // Il funnel sta sotto il giorno di avvio: di norma quello della consegna, altrimenti il successivo.
  const queuedAt = Date.parse(entry.queuedAt);
  for (const day of [0, 1, 2]) {
    const path = `corpus_runner_funnel/${utcDay(new Date(queuedAt + day * 86_400_000))}/runs/${articleRunId(entry)}`;
    const snapshot = await db.doc(path).get();
    if (snapshot.exists) return snapshot.data();
  }
  return null;
}

export async function dispatchAstraArticles({ db, now = new Date(), reopen = [], dryRun = false, log = console.error }) {
  const statsRef = db.doc(STATS_DOC);
  const nowIso = now.toISOString();
  const snapshot = await statsRef.get();
  if (!snapshot.exists) throw new Error(`${STATS_DOC} assente`);
  const stored = Array.isArray(snapshot.data().articleOutbox) ? snapshot.data().articleOutbox : [];

  let outbox = [];
  for (const entry of stored) {
    if (reopen.includes(entry.key) && !["pending", "queued"].includes(entry.status)) {
      outbox.push({ ...entry, status: "pending", attempts: 0, reopenedAt: nowIso });
    } else if (entry.status === "queued") {
      const job = (await db.doc(`${QUEUE}/${articleJobId(entry.url)}`).get()).data();
      outbox.push(settleQueuedEntry(entry, { job, run: await readRun(db, entry), now: nowIso }));
    } else {
      outbox.push(entry);
    }
  }
  const unknown = reopen.filter((key) => !stored.some((entry) => entry.key === key));
  if (unknown.length) throw new Error(`richieste ASTRA inesistenti: ${unknown.join(", ")}`);
  outbox = supersedeOlderPeriods(outbox, nowIso);

  for (const [index, entry] of outbox.entries()) {
    if (entry.status !== stored[index].status) log(`ASTRA ${entry.key}: ${stored[index].status} -> ${entry.status} (${entry.reason || entry.outcome || "riaperta"})`);
  }
  if (!dryRun) await statsRef.update({ articleOutbox: outbox });

  const queued = [];
  for (const [index, entry] of outbox.entries()) {
    if (entry.status !== "pending") continue;
    const target = articleTarget(entry);
    const jobRef = db.doc(`${QUEUE}/${articleJobId(entry.url)}`);
    const dayRef = db.doc(`corpus_runner_stats/${utcDay(now)}`);
    // Lavoro, contatori e stato della richiesta nella stessa transazione: un giro interrotto non consegna due volte.
    const hold = await db.runTransaction(async (transaction) => {
      const [configSnap, daySnap, jobSnap, active] = await Promise.all([
        transaction.get(db.doc(RUNNER_CONFIG_DOC)),
        transaction.get(dayRef),
        transaction.get(jobRef),
        transaction.get(db.collection(QUEUE).where("active", "==", true)),
      ]);
      if (jobSnap.data()?.active) return "gia' in coda";
      const config = configSnap.data();
      const stats = daySnap.data();
      const reason = articleHoldReason({ config, stats, activeJobs: active.docs.map((doc) => doc.data()), section: target.section });
      if (reason || dryRun) return reason;
      const next = { ...entry, status: "queued", attempts: (entry.attempts || 0) + 1, queuedAt: nowIso };
      transaction.set(jobRef, {
        kind: "generate",
        args: ["generate", "--section", target.section, "--url", entry.url],
        env: { ...target.env, ...(config.codexModels ? { CODEX_MODELS: JSON.stringify(config.codexModels) } : {}) },
        status: "queued",
        active: true,
        queuedAt: now,
        attempts: 0,
      });
      transaction.set(dayRef, {
        day: utcDay(now),
        launched: (stats?.launched || 0) + 1,
        launchedBySection: { [target.section]: (stats?.launchedBySection?.[target.section] || 0) + 1 },
        updatedAt: now,
      }, { merge: true });
      outbox[index] = next;
      transaction.update(statsRef, { articleOutbox: outbox });
      return null;
    });
    if (hold) log(`ASTRA ${entry.key}: resta in attesa (${hold})`);
    else {
      queued.push(entry.key);
      log(`ASTRA ${entry.key}: ${dryRun ? "sarebbe consegnata" : "consegnata"} al generatore`);
    }
  }
  const failed = outbox.filter((entry, index) => entry.status === "failed" && stored[index].status !== "failed");
  return { queued, failed: failed.map((entry) => `${entry.key} (${entry.outcome})`), outbox };
}

async function main(argv) {
  const reopen = argv.flatMap((value, index) => (value === "--reopen" ? [argv[index + 1]] : []));
  if (!getApps().length) {
    initializeApp({ credential: applicationDefault(), projectId: process.env.GCLOUD_PROJECT || "frontaliere-ticino" });
  }
  const { failed } = await dispatchAstraArticles({ db: getFirestore(), reopen, dryRun: argv.includes("--dry-run") });
  if (failed.length) {
    console.error(`::error::articoli ASTRA senza esito dopo tutti i tentativi: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`❌ consegna articoli ASTRA fallita: ${error?.stack || error}`);
    process.exit(1);
  });
}
