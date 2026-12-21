import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const MARKER = /<meta name="jobs-fast-generation" content="[a-f0-9]{64}">/gu;
const REQUEST_TIMEOUT_MS = 15_000;
const PAGES_TIMEOUT_MS = 15 * 60_000;
const PURGE_PROPAGATION_MS = 30_000;

export function stripFastPageGeneration(html) {
  return html.replace(MARKER, "");
}

function fastPageFingerprint(html) {
  return createHash("sha256").update(stripFastPageGeneration(html)).digest("hex");
}

export function stampFastPage(html, digest = fastPageFingerprint(html)) {
  const clean = stripFastPageGeneration(html);
  const marker = `<meta name="jobs-fast-generation" content="${digest}">`;
  const head = clean.indexOf("</head>");
  if (head < 0) throw new Error("[jobs-fast] cannot stamp page without closing head");
  return { html: clean.slice(0, head) + marker + clean.slice(head), marker };
}

export function stampFastShardPages(pages) {
  // Even an unchanged sentinel must identify the new payload if another
  // page in the shard changed. Sort by path for identical retry trees.
  const fingerprints = pages.map(({ route, html, servedHtml }) =>
    JSON.stringify([route, fastPageFingerprint(servedHtml ?? html)])).sort();
  const generation = fastPageFingerprint(JSON.stringify(fingerprints));
  return pages.map(({ html }) => stampFastPage(html, generation));
}

export async function probeFastPagesOrigin(url, marker, timeoutMs, fetchOrigin = fetch) {
  const target = new URL(url);
  target.searchParams.set("_jobs_fast", randomUUID());
  try {
    const response = await fetchOrigin(target, {
      redirect: "manual",
      signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, timeoutMs)),
      headers: { "cache-control": "no-cache, no-store", pragma: "no-cache" },
    });
    const { headers } = response;
    const cf = headers.get("cf-cache-status");
    // GitHub Pages exposes a separate internal x-origin-cache. The
    // query-sensitive Fastly layer exposes x-cache and Age.
    const bypassed = (!cf || /^(DYNAMIC|BYPASS|MISS)$/iu.test(cf)) &&
      (!headers.has("age") || headers.get("age") === "0") &&
      (headers.has("x-cache")
        ? headers.get("x-cache").split(",").every((value) => value.trim() === "MISS")
        : !!cf);
    if (response.status !== 200 || !bypassed) {
      await response.body?.cancel();
      return { ready: false };
    }
    return {
      ready: (await response.text()).includes(marker),
      lastModified: headers.get("last-modified"),
    };
  } catch {
    return { ready: false };
  }
}

export async function propagateFastShards(shards, {
  purge, assertHealthy, probe = probeFastPagesOrigin, now = Date.now, wait = sleep,
  timeoutMs = PAGES_TIMEOUT_MS, pollMs = 10_000, settleMs = PURGE_PROPAGATION_MS,
}) {
  const ready = new Set();
  const proofs = await Promise.allSettled(shards.map(async ({ sentinels }) => {
    const expiresAt = now() + timeoutMs;
    while (now() < expiresAt) {
      assertHealthy();
      const probes = await Promise.all(sentinels.map(({ url, marker }) =>
        probe(url, marker, Math.max(1, expiresAt - now()))));
      if (probes.every(({ ready: current }) => current)) {
        return { pagesReadyAt: now(), lastModified: probes[0].lastModified };
      }
      const remaining = expiresAt - now();
      if (remaining > 0) await wait(Math.min(pollMs, remaining));
    }
    return {};
  }));
  const failed = proofs.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  const stamp = (time) => new Date(time).toISOString();
  // The writer heartbeat supervises one purge child at a time.
  for (const [index, shard] of shards.entries()) {
    const { key, pushedAt } = shard;
    const { pagesReadyAt, lastModified } = proofs[index].value;
    let purgeAt;
    try {
      if (pagesReadyAt !== undefined) {
        assertHealthy();
        await purge(shard);
        purgeAt = now();
        ready.add(key);
      }
    } finally {
      console.log(`[jobs-fast] shard=${key} push_at=${stamp(pushedAt)} pages_ready_at=${pagesReadyAt === undefined ? "timeout" : stamp(pagesReadyAt)} purge_at=${purgeAt === undefined ? "-" : stamp(purgeAt)} last_modified=${lastModified || "-"}`);
    }
  }
  // Targeted purges skip the CLI's full-zone wait.
  if (ready.size > 0) await wait(settleMs);
  assertHealthy();
  return ready;
}

export async function fetchFastPageGeneration(url, marker, {
  fetchText, assertHealthy, wait = sleep, attempts = 4,
}) {
  let lastError;
  let observedOld = false;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    assertHealthy();
    try {
      const html = await fetchText(url);
      if (html?.includes(marker)) return html;
      observedOld = true;
    } catch (error) {
      lastError = error;
    }
    if (attempt + 1 < attempts) await wait(5_000);
  }
  if (!observedOld && lastError) throw lastError;
  return null;
}
