#!/usr/bin/env node
import { isInvokedDirectly } from './is-invoked-directly.mjs';
import { fanoutSectionTree, rewriteSectionTreeIndex } from './ticino-tree-fanout.mjs';
import { parseFanoutAutoThreshold, decideSectionTreeFanout } from './section-tree-fanout-policy.mjs';
import { readSectionTreeLayoutRegistry } from './section-tree-layout-registry.mjs';
import { DEFAULT_LIVE_CHECK_USER_AGENT } from './live-link-check.mjs';
import {
  sectionTreeLayoutSections,
  SECTION_TREE_LAYOUT_SETTLE_MS,
} from '../../infra/cloudflare-worker/section-tree-layout-schema.js';

export const WORKER_LAYOUT_PROBE_ATTEMPTS = 18;
export const WORKER_LAYOUT_PROBE_RETRY_MS = 20_000;
// Main already centralizes the Cloudflare-safe publisher identity. Keep the
// probe-specific contract from the publish PR without duplicating that UA.
export const WORKER_LAYOUT_PROBE_USER_AGENT = DEFAULT_LIVE_CHECK_USER_AGENT;

function responseHeader(response, name) {
  return response?.headers?.get?.(name) ?? response?.headers?.[name] ?? null;
}

function workerProbeUrl(sub, section) {
  const path = sub.replace(/^\/+|\/+$/gu, '');
  const url = new URL(`https://frontaliereticino.ch/${path}/`);
  url.searchParams.set('__frontaliere_section_tree_layout', 'hash-v1');
  url.searchParams.set('section', section);
  return url.toString();
}

/**
 * Wait until every Worker isolate must know that `sections` are promoted. A
 * probe cannot tell: it reaches one isolate, while another may still hold the
 * registry it read before the registration and answer 404 for pages that exist
 * only in `_tree`. The wait counts from the durable `since`, so a rerun or
 * another publisher waits only for what is left, and an old section never waits.
 */
export async function waitForSectionTreeLayoutSettled(registry, sections, {
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stderr = console.error,
} = {}) {
  const startedAt = now();
  const left = sections
    .map((section) => ({ section, since: registry?.sections?.[section]?.since }))
    .filter(({ since }) => since !== undefined)
    // A `since` ahead of this clock waits one full window, never more.
    .map(({ section, since }) => ({
      section,
      ms: Math.min(SECTION_TREE_LAYOUT_SETTLE_MS, Date.parse(since) + SECTION_TREE_LAYOUT_SETTLE_MS - startedAt),
    }))
    .filter(({ ms }) => ms > 0);
  if (left.length === 0) return 0;
  const waitMs = Math.max(...left.map(({ ms }) => ms));
  stderr(`[section-tree-layout] waiting ${Math.ceil(waitMs / 1000)} s for every Worker isolate to learn hash-v1 of ${left.map(({ section }) => section).join(', ')}`);
  await sleep(waitMs);
  return waitMs;
}

export async function requireWorkerSectionTreeLayout(section, sub, {
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = WORKER_LAYOUT_PROBE_ATTEMPTS,
  retryMs = WORKER_LAYOUT_PROBE_RETRY_MS,
} = {}) {
  const url = workerProbeUrl(sub, section);
  let lastFailure = 'probe did not return a response';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'HEAD',
        cache: 'no-store',
        headers: { 'User-Agent': WORKER_LAYOUT_PROBE_USER_AGENT },
        signal: AbortSignal.timeout(20_000),
      });
      const generic = response?.headers?.get?.('x-frontaliere-section-tree-layout');
      const advertisedSection = responseHeader(response, 'x-frontaliere-section');
      const legacy = responseHeader(response, `x-frontaliere-${section}-tree-layout`);
      if (response?.status === 204 && generic === 'hash-v1' && advertisedSection === section) return;
      if (response?.status === 204 && legacy === 'hash-v1') return;
      lastFailure = `HTTP ${response?.status ?? 'no response'} did not advertise hash-v1 for ${section}`;
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    if (attempt < attempts) await sleep(retryMs);
  }
  throw new Error(`[section-tree-layout] Worker did not confirm hash-v1 for ${section} after ${attempts} probes (${lastFailure}); refusing to publish hashed paths`);
}

export async function stageSectionTreeLayout({
  section,
  locale,
  percent,
  threshold = parseFanoutAutoThreshold(process.env.FANOUT_AUTO_THRESHOLD_PCT),
  stage,
  sub,
  mode = 'filesystem',
  readRegistry = readSectionTreeLayoutRegistry,
  probeWorker = requireWorkerSectionTreeLayout,
  waitSettled = waitForSectionTreeLayoutSettled,
  workerLayoutConfirmed = false,
  registeredUnmeasured = false,
  applyFilesystemFanout = fanoutSectionTree,
  applyIndexFanout = rewriteSectionTreeIndex,
  stderr = console.error,
} = {}) {
  if (!section || !locale || !stage || !sub) throw new Error('section, locale, stage and sub are required');
  if (!['filesystem', 'index'].includes(mode)) throw new Error(`unsupported section tree staging mode: ${mode}`);
  if (typeof workerLayoutConfirmed !== 'boolean') throw new Error('workerLayoutConfirmed must be a boolean');
  const registry = await readRegistry();
  const initialSections = sectionTreeLayoutSections(registry);
  // The caller skipped the measurement because its registry read listed the
  // section. Without that registration here there is no percentage to decide on.
  if (registeredUnmeasured && !initialSections.includes(section)) {
    throw new Error(`[section-tree-layout] ${section} was not measured in ${locale} because it was registered, but the durable registry no longer lists it; refusing to publish`);
  }
  const shownPercent = registeredUnmeasured ? 'not-measured' : percent;
  const decision = decideSectionTreeFanout({
    percent,
    threshold,
    alreadyFanned: initialSections.includes(section),
  });
  if (decision !== 'already' && Number(percent) >= 30) {
    stderr(`::warning::[tree-fanout] section=${section} locale=${locale} pct=${percent} warning=unfanned-tree-at-least-30`);
  }
  stderr(`[tree-fanout] section=${section} locale=${locale} pct=${shownPercent} decision=${decision}`);

  if (decision === 'keep') {
    return { decision, moved: 0, sections: initialSections };
  }
  if (decision === 'fan') {
    throw new Error(`[section-tree-layout:preflight-required] ${section} crosses the automatic fan-out threshold in ${locale}, but is not in the durable registry; the cross-locale preflight must register and probe it before any section push`);
  }
  const sections = initialSections;
  // Normally over already in the preflight. It is left for a publisher that has
  // no preflight (jobs-fast-publish) and meets a section registered just now.
  await waitSettled(registry, [section], { stderr });
  // The section publisher probes the active Worker before its expensive
  // canonical-tree measurement. It may consume that exact confirmation here
  // after the measurement; direct callers keep the fail-closed probe default.
  if (!workerLayoutConfirmed) await probeWorker(section, sub);

  let moved = 0;
  if (mode === 'filesystem') {
    applyFilesystemFanout(`${stage}/${sub}`);
  } else {
    moved = applyIndexFanout(stage, section, sub, 'hash-v1');
  }
  return { decision, moved, sections };
}

function flag(args, name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  if (!args[index + 1]) throw new Error(`${name} requires a value`);
  return args[index + 1];
}

async function main(args = process.argv.slice(2)) {
  if (args[0] === 'probe') {
    await requireWorkerSectionTreeLayout(flag(args, '--section'), flag(args, '--sub'));
    return;
  }
  if (args[0] !== 'stage') throw new Error('usage: section-tree-layout-stage.mjs probe --section NAME --sub PATH | stage --section NAME --locale LOCALE --pct PCT --stage DIR --sub PATH --mode filesystem|index [--worker-layout-confirmed] [--registered-unmeasured]');
  const result = await stageSectionTreeLayout({
    section: flag(args, '--section'),
    locale: flag(args, '--locale'),
    percent: Number(flag(args, '--pct')),
    threshold: parseFanoutAutoThreshold(flag(args, '--threshold', process.env.FANOUT_AUTO_THRESHOLD_PCT)),
    stage: flag(args, '--stage'),
    sub: flag(args, '--sub'),
    mode: flag(args, '--mode'),
    workerLayoutConfirmed: args.includes('--worker-layout-confirmed'),
    registeredUnmeasured: args.includes('--registered-unmeasured'),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
