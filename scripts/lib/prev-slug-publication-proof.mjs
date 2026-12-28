import { readFileSync } from 'node:fs';
import { CDN_BASE, jobCanonTarget, jobCanonV2ShardKey } from '../../infra/cloudflare-worker/locale-router.js';
import { writeJsonAtomic } from './atomic-write-json.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { isInvokedDirectly } from './is-invoked-directly.mjs';
import { DEFAULT_LIVE_CHECK_USER_AGENT, EXPIRED_JOB_MARKER } from './live-link-check.mjs';
import { jsonLdBlocks } from './prospector/extract.mjs';
import { extractPageSignals, SITE_ORIGIN } from './seo-health-contract.mjs';

const candidateKey = (file, jobId, slug) => JSON.stringify([file, jobId, slug]);
const postingKey = (jobId, slug) => JSON.stringify([jobId, slug]);
const eventKey = (file, commit) => JSON.stringify([file, commit]);
const jobPath = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/){2,3}$/;

function indexPostScanEvents(events) {
  const byPosting = new Map();
  for (const event of events) {
    for (const slug of event.lost) {
      const key = postingKey(event.jobId, slug);
      if (!byPosting.has(key)) byPosting.set(key, new Set());
      byPosting.get(key).add(eventKey(event.file, event.commit));
    }
  }
  return byPosting;
}

function indexNoopProofs(items) {
  const byCandidate = new Map();
  for (const item of items) {
    const key = candidateKey(item.file, item.inputJobId, item.slug);
    // A duplicate candidate must never select a proof by iteration order.
    const proof = item.decision === 'noop' ? item.publishedRouteProof : null;
    byCandidate.set(key, byCandidate.has(key) ? null : proof);
  }
  return byCandidate;
}

function hasCompleteProof(proof, afterEvents) {
  if (!afterEvents?.size || !Array.isArray(proof?.events) || !Array.isArray(proof?.routes)
    || !proof.routes.length || typeof proof.ownerId !== 'string' || !proof.ownerId.trim()) return false;
  const beforeEvents = new Set(proof.events.map(({ file, commit }) => eventKey(file, commit)));
  if (![...afterEvents].every((key) => beforeEvents.has(key))) return false;
  return proof.routes.every(({ source, targets }) => (
    typeof source === 'string' && jobPath.test(source)
    && Array.isArray(targets) && targets.length > 0
    && targets.every((target) => typeof target === 'string' && jobPath.test(target))
  ));
}

/**
 * Exclude only post-scan losses with complete historical and live route proof.
 * Return the remaining candidate rows for both the count and commit attribution.
 */
export async function classifyPublishedPreviousSlugs({ candidates, events, planItems, verifyRoute }) {
  const byPosting = indexPostScanEvents(events);
  const proofs = indexNoopProofs(planItems);
  const residual = [];
  const confirmed = [];
  const routeChecks = new Map();
  for (const candidate of candidates) {
    const unresolved = [];
    for (const slug of candidate.slugs) {
      const proof = proofs.get(candidateKey(candidate.file, candidate.jobId, slug));
      const afterEvents = byPosting.get(postingKey(candidate.jobId, slug));
      let verified = hasCompleteProof(proof, afterEvents);
      if (verified) {
        for (const route of proof.routes) {
          const key = JSON.stringify([proof.ownerId, route.source, [...route.targets].sort()]);
          if (!routeChecks.has(key)) {
            routeChecks.set(key, await Promise.resolve().then(() => verifyRoute(route, proof.ownerId)).catch(() => false));
          }
          if (routeChecks.get(key) !== true) {
            verified = false;
            break;
          }
        }
      }
      if (verified) confirmed.push({ file: candidate.file, jobId: candidate.jobId, slug });
      else unresolved.push(slug);
    }
    if (unresolved.length) residual.push({ ...candidate, slugs: unresolved });
  }
  return { residual, confirmed };
}

const MARKER = new URL('/cdn-build-id.txt', CDN_BASE).href;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

async function readResponseText(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw new Error('Publication response exceeded proof size limit');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function sameSiteJobPath(value, source) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const url = new URL(value, SITE_ORIGIN + source);
  if (url.origin !== SITE_ORIGIN || url.username || url.password || url.search || url.hash
    || !jobPath.test(url.pathname)) return null;
  return url.pathname;
}

function staticRedirect(html, source) {
  const tags = scanMarkupStartTags(html, 'meta')
    .filter(({ raw }) => readAttr(raw, 'http-equiv').toLowerCase() === 'refresh');
  if (tags.length === 0) return undefined;
  if (tags.length !== 1) return null;
  const match = /^0\s*;\s*url\s*=\s*(\S+)$/i.exec(readAttr(tags[0].raw, 'content').trim());
  return match ? sameSiteJobPath(match[1], source) : null;
}

export async function confirmPublishedPreviousSlugs({ candidates, events, planItems, fetchImpl = fetch }) {
  const unchanged = { residual: candidates, confirmed: [], release: null };
  if (!planItems.some((item) => item.publishedRouteProof)) return unchanged;
  const batchSignal = AbortSignal.timeout(60_000);
  const request = (url) => fetchImpl(url, {
    redirect: 'manual',
    headers: { 'User-Agent': DEFAULT_LIVE_CHECK_USER_AGENT },
    signal: AbortSignal.any([batchSignal, AbortSignal.timeout(5_000)]),
  });
  const readOk = async (url) => {
    const response = await request(url);
    if (response.status === 200) return readResponseText(response);
    await response.body?.cancel();
    return null;
  };

  try {
    const release = (await readOk(MARKER))?.trim();
    if (!/^\d{1,20}$/.test(release ?? '')) return unchanged;
    const buckets = new Map();
    const verifyRoute = async ({ source, targets }, ownerId) => {
      const parts = source.split('/').filter(Boolean);
      const locale = ['en', 'de', 'fr'].includes(parts[0]) ? parts[0] : 'it';
      const slug = parts.at(-1);
      const key = jobCanonV2ShardKey(slug);
      if (!buckets.has(key)) {
        const url = new URL(`/job-canon/releases/${release}/v2/${key}.json`, CDN_BASE);
        const body = await readOk(url.href);
        buckets.set(key, body === null ? null : JSON.parse(body));
      }
      const entry = buckets.get(key)?.[slug];
      const explicit = entry?.exactVacancyRedirects?.[source]?.destination;
      const expected = sameSiteJobPath(explicit ?? jobCanonTarget(entry, slug, locale), source);
      if (!targets.includes(expected)) return false;
      return verifyLiveRoute({ source, expected, targets, ownerId, request, readOk });
    };
    const result = await classifyPublishedPreviousSlugs({ candidates, events, planItems, verifyRoute });
    return result.confirmed.length && (await readOk(MARKER))?.trim() !== release
      ? unchanged
      : { ...result, release };
  } catch {
    return unchanged;
  }
}

async function verifyLiveRoute({ source, expected, targets, ownerId, request, readOk }) {
  const response = await request(SITE_ORIGIN + source);
  let html;
  if (response.status === 301) {
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (sameSiteJobPath(location, source) !== expected || expected === source) return false;
  } else if (response.status === 200) {
    html = await readResponseText(response);
    const redirect = staticRedirect(html, source);
    if (redirect !== undefined) {
      const { canonical } = extractPageSignals(html, SITE_ORIGIN + source);
      if (redirect !== expected || expected === source || sameSiteJobPath(canonical, source) !== expected) return false;
      html = undefined;
    } else if (expected !== source) return false;
  } else {
    await response.body?.cancel();
    return false;
  }
  const terminal = html ?? await readOk(SITE_ORIGIN + expected);
  if (terminal === null || terminal.includes(EXPIRED_JOB_MARKER)) return false;
  const signals = extractPageSignals(terminal, SITE_ORIGIN + expected);
  const postings = jsonLdBlocks(terminal)
    .filter((node) => [node['@type']].flat().includes('JobPosting'));
  const canonical = sameSiteJobPath(signals.canonical, expected);
  return staticRedirect(terminal, expected) === undefined
    && postings.length === 1 && postings[0].identifier?.value === ownerId
    && targets.includes(canonical) && sameSiteJobPath(postings[0].url, expected) === canonical;
}

if (isInvokedDirectly(import.meta.url)) {
  const [candidatesFile, eventsFile, planFile, residualFile, reportFile] = process.argv.slice(2);
  const candidates = JSON.parse(readFileSync(candidatesFile, 'utf8'));
  const events = readFileSync(eventsFile, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const { items: planItems } = JSON.parse(readFileSync(planFile, 'utf8'));
  const { residual, confirmed, release } = await confirmPublishedPreviousSlugs({ candidates, events, planItems });
  writeJsonAtomic(residualFile, residual);
  writeJsonAtomic(reportFile, { release, confirmed });
}
