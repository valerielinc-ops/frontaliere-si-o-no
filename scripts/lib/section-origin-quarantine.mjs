#!/usr/bin/env node
/**
 * Temporary quarantine of section shards whose origin no longer exists.
 *
 * WHY. The account that hosts some section shards is suspended. Their push,
 * heartbeat and live checks cannot succeed, and each of them stops the publish
 * of the whole site. The declaration lives in section-origin-quarantine.json.
 *
 * FAIL-CLOSED. A declaration alone does nothing. A (section, locale) pair is
 * quarantined only while ALL of these hold:
 *   - the declaration is well formed, spans at most 7 days and has not expired;
 *   - the effective site shard map still assigns the section to the declared owner;
 *   - the owner account, the shard repository and the shard origin URL ALL
 *     answer exactly 404, probed live.
 * Any other answer (200, redirect, 401, 403, 429, 5xx, network error) leaves
 * the pair on the normal path, where a missing origin still turns the run red.
 *
 * The publisher resolves the set ONCE per run and hands it to every job through
 * SECTION_ORIGIN_QUARANTINE, so push, strip, assemble and validation agree.
 * A quarantined section is never reported as published: no ok-marker and no
 * durable receipt is written for it, and its remote content is not touched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './is-invoked-directly.mjs';
import { DEFAULT_LIVE_CHECK_USER_AGENT } from './live-link-check.mjs';

export const QUARANTINE_ENV = 'SECTION_ORIGIN_QUARANTINE';
export const MAX_QUARANTINE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const QUARANTINE_PUBLICATION = 'quarantined-not-published';
const LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROBE_ATTEMPTS = 3;
const PROBE_RETRY_MS = 5_000;
const PROBE_TIMEOUT_MS = 20_000;

function readLibJson(name) {
  return JSON.parse(fs.readFileSync(path.join(LIB_DIR, name), 'utf8'));
}

export function readSectionSlugs() {
  return readLibJson('section-shard-slugs.json');
}

/**
 * `null` when no declaration file exists. An unreadable or malformed one never
 * throws: it comes back as `{ unreadable }`, which is evaluated as inactive, so
 * a broken edit cannot stop the publisher and cannot skip anything either.
 */
export function readQuarantineConfig(file = path.join(LIB_DIR, 'section-origin-quarantine.json')) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) };
  }
}

/** Is the declaration usable now? `reason` explains every inactive verdict. */
export function evaluateQuarantineConfig(config, {
  now = Date.now(),
  owners = { ...readLibJson('section-shard-owners.json'), ...readLibJson('section-shard-site-owners.json') },
  slugs = readSectionSlugs(),
} = {}) {
  const inactive = (reason) => ({ active: false, reason, sections: [] });
  if (config === null || config === undefined) return inactive('no quarantine is declared');
  if (config.unreadable) return inactive(`the declaration file is unreadable (${String(config.unreadable).replace(/\s+/gu, ' ')})`);
  if (config.version !== 1) return inactive('unsupported quarantine declaration version');
  if (!Array.isArray(config.sections)) return inactive('sections must be an array');
  if (config.sections.length === 0) return inactive('no section is declared');
  if (typeof config.owner !== 'string' || !/^[A-Za-z0-9-]+$/u.test(config.owner)) return inactive('owner is missing or malformed');
  const declaredAt = Date.parse(config.declaredAt);
  const expiresAt = Date.parse(config.expiresAt);
  if (!Number.isFinite(declaredAt) || !Number.isFinite(expiresAt)) return inactive('declaredAt and expiresAt must be ISO timestamps');
  if (expiresAt <= declaredAt) return inactive('expiresAt must follow declaredAt');
  if (expiresAt - declaredAt > MAX_QUARANTINE_WINDOW_MS) return inactive('the declared window is longer than 7 days');
  if (now < declaredAt) return inactive(`the declaration starts in the future (${config.declaredAt})`);
  if (now >= expiresAt) return inactive(`the declaration EXPIRED at ${config.expiresAt}; renew it explicitly or restore the origin`);
  if (new Set(config.sections).size !== config.sections.length) return inactive('sections contains duplicates');
  for (const section of config.sections) {
    if (!Object.hasOwn(slugs, section) || section.startsWith('_')) return inactive(`unknown section ${JSON.stringify(section)}`);
    if (owners[section] !== config.owner) return inactive(`section ${section} is no longer owned by ${config.owner}`);
  }
  return { active: true, reason: 'declaration is within its window', sections: [...config.sections] };
}

function sectionSubPath(slugs, section, locale) {
  const slug = slugs[section]?.[locale];
  if (!slug) throw new Error(`[origin-quarantine] no slug for ${section}/${locale}`);
  return locale === 'it' ? slug : `${locale}/${slug}`;
}

/** Status of one URL; transient answers are retried, `0` means no answer. */
async function probeStatus(url, { fetchImpl, headers, sleep, attempts }) {
  let status = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      status = Number(response?.status) || 0;
      await response?.body?.cancel?.().catch(() => {});
    } catch {
      status = 0;
    }
    if (status !== 0 && status !== 429 && status < 500) return status;
    if (attempt < attempts) await sleep(PROBE_RETRY_MS);
  }
  return status;
}

/** Probe the declaration live and return the proven-absent pairs. */
export async function resolveOriginQuarantine({
  config = readQuarantineConfig(),
  now = Date.now(),
  owners,
  slugs = readSectionSlugs(),
  fetchImpl = globalThis.fetch,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = PROBE_ATTEMPTS,
} = {}) {
  const verdict = evaluateQuarantineConfig(config, { now, slugs, ...(owners ? { owners } : {}) });
  if (!verdict.active) return { pairs: [], probes: [], reason: verdict.reason, active: false };

  const apiHeaders = {
    'User-Agent': DEFAULT_LIVE_CHECK_USER_AGENT,
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const options = { fetchImpl, sleep, attempts };
  const accountStatus = await probeStatus(`https://api.github.com/users/${config.owner}`, { ...options, headers: apiHeaders });

  // All pairs at once: probed section by section, an unreachable network would
  // outlast the 10-minute job that owns this decision.
  const targets = verdict.sections.flatMap((section) => LOCALES.map((locale) => ({ section, locale })));
  const probes = await Promise.all(targets.map(async ({ section, locale }) => {
    const repoStatus = await probeStatus(
      `https://api.github.com/repos/${config.owner}/frontaliere-${section}-${locale}`,
      { ...options, headers: apiHeaders },
    );
    const originStatus = await probeStatus(
      `https://origin-${section}-${locale}.frontaliereticino.ch/${sectionSubPath(slugs, section, locale)}/?_=${now}`,
      { ...options, headers: { 'User-Agent': DEFAULT_LIVE_CHECK_USER_AGENT, 'Cache-Control': 'no-cache' } },
    );
    return {
      pair: `${section}-${locale}`,
      accountStatus,
      repoStatus,
      originStatus,
      quarantined: accountStatus === 404 && repoStatus === 404 && originStatus === 404,
    };
  }));
  const pairs = probes.filter((probe) => probe.quarantined).map((probe) => probe.pair);
  return { pairs, probes, reason: verdict.reason, active: true, expiresAt: config.expiresAt };
}

/** Parse the run-wide decision. A malformed token throws: never guess. */
export function parseQuarantinePairs(value, slugs = readSectionSlugs()) {
  const pairs = new Set();
  for (const token of String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean)) {
    const match = /^([a-z0-9]+)-(it|en|de|fr)$/u.exec(token);
    if (!match || !slugs[match[1]]?.[match[2]]) {
      throw new Error(`[origin-quarantine] invalid pair ${JSON.stringify(token)} in ${QUARANTINE_ENV}`);
    }
    pairs.add(token);
  }
  return pairs;
}

/** The quarantined pair serving a URL or path, or `''`. Segment-bounded. */
export function quarantinedPairForUrl(urlOrPath, pairs, slugs = readSectionSlugs()) {
  if (!pairs || pairs.size === 0) return '';
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(urlOrPath, 'https://frontaliereticino.ch').pathname);
  } catch {
    return '';
  }
  for (const pair of pairs) {
    const cut = pair.lastIndexOf('-');
    const prefix = `/${sectionSubPath(slugs, pair.slice(0, cut), pair.slice(cut + 1))}`;
    if (pathname === prefix || pathname === `${prefix}.html` || pathname.startsWith(`${prefix}/`)) return pair;
  }
  return '';
}

export function quarantineOutputs(pairs) {
  const locales = LOCALES.filter((locale) => pairs.some((pair) => pair.endsWith(`-${locale}`)));
  return [
    `origin_quarantine=${pairs.join(',')}`,
    `origin_quarantine_locales=${JSON.stringify(locales)}`,
    `origin_quarantine_articles=${pairs.some((pair) => pair.startsWith('articoli'))}`,
  ];
}

async function main(args = process.argv.slice(2)) {
  const outputIndex = args.indexOf('--github-output');
  const outputFile = outputIndex === -1 ? process.env.GITHUB_OUTPUT : args[outputIndex + 1];
  const result = await resolveOriginQuarantine();
  if (!result.active) {
    const level = /no section is declared|no quarantine is declared/u.test(result.reason) ? 'notice' : 'warning';
    console.log(`::${level} title=Origin quarantine inactive::${result.reason}. Every section follows the normal fail-closed path.`);
  }
  const summary = [];
  for (const probe of result.probes) {
    const statuses = `account=${probe.accountStatus} repo=${probe.repoStatus} origin=${probe.originStatus}`;
    if (probe.quarantined) {
      console.log(`::warning title=Origin quarantine::${probe.pair} QUARANTINED until ${result.expiresAt} (${statuses}). It will NOT be pushed, heartbeated, receipted or live-validated; its pages stay unavailable.`);
    } else {
      console.log(`[origin-quarantine] ${probe.pair} NOT quarantined (${statuses}): normal behaviour`);
    }
    summary.push(`| ${probe.pair} | ${probe.accountStatus} | ${probe.repoStatus} | ${probe.originStatus} | ${probe.quarantined ? 'QUARANTINED' : 'normal'} |`);
  }
  if (process.env.GITHUB_STEP_SUMMARY && summary.length > 0) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Section origin quarantine (expires ${result.expiresAt})\n\n| Pair | Account | Repo | Origin | Decision |\n|---|---:|---:|---:|---|\n${summary.join('\n')}\n`);
  }
  if (outputFile) fs.appendFileSync(outputFile, `${quarantineOutputs(result.pairs).join('\n')}\n`);
  console.log(JSON.stringify({ pairs: result.pairs, reason: result.reason }));
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
