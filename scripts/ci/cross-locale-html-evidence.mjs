import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { jobsSeoSourceHtmlDigest } from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import { streamIncrementalManifest } from '../../build-plugins/shared/incrementalManifest.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const KIND = 'cross-locale-reconciliation';
const SCHEMA = 'cross-locale-html-evidence-v1';
const SHA256 = /^[a-f0-9]{64}$/u;
const GIT_OID = /^[a-f0-9]{40}$/u;
const POSITIVE_INT = /^[1-9]\d*$/u;

function htmlPath(route, locale) {
  if (typeof route !== 'string' || !/^[a-z0-9][a-z0-9/-]*\/$/u.test(route)) {
    throw new Error(`unsafe alias path: ${JSON.stringify(route)}`);
  }
  const parts = route.slice(0, -1).split('/');
  if (parts.some((segment) => !segment) || (locale === 'it'
    ? parts.length !== 2 || !parts[0].startsWith('cerca-lavoro-')
    : parts.length !== 3 || parts[0] !== locale)) {
    throw new Error(`alias path is outside locale ${locale}: ${route}`);
  }
  return `${route}index.html`;
}

function assertIdentity({ locale, runId, runAttempt, sourceSha }) {
  if (!LOCALES.includes(locale) || !POSITIVE_INT.test(runId) || !POSITIVE_INT.test(runAttempt)
      || !GIT_OID.test(sourceSha)) {
    throw new Error('invalid full-build provenance');
  }
}

async function shaFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function readAlias(root, route, locale) {
  const file = path.join(root, htmlPath(route, locale));
  try {
    const stat = await lstat(file);
    const resolved = await realpath(file);
    if (!stat.isFile() || !resolved.startsWith(root + path.sep)) {
      throw new Error(`alias is not a regular file inside dist: ${route}`);
    }
    return await readFile(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function captureCrossLocaleEvidence({
  dist, manifest, activeDataset, expiredDataset, locale, runId, runAttempt, sourceSha,
}) {
  const identity = { locale, runId, runAttempt, sourceSha };
  assertIdentity(identity);
  const started = performance.now();
  const root = await realpath(dist);
  const entries = new Map();
  const { data } = await streamIncrementalManifest(manifest, (entry) => {
    if (entry.kind !== KIND) return;
    const { path: route, inputHash, reuseHash = inputHash } = entry;
    htmlPath(route, locale);
    if (!SHA256.test(inputHash) || !SHA256.test(reuseHash) || entries.has(route)) {
      throw new Error(`invalid or duplicate alias manifest entry: ${route}`);
    }
    entries.set(route, { path: route, inputHash, reuseHash });
  }, { validateUniquePaths: false });
  if (data.locale !== locale || !entries.size || data.counts.byKind[KIND] !== entries.size) {
    throw new Error(`missing or mismatched alias manifest population for ${locale}`);
  }

  const [active, expired] = await Promise.all([shaFile(activeDataset), shaFile(expiredDataset)]);
  const rows = [];
  let totalHtmlBytes = 0;
  let missing = 0;
  for (const entry of entries.values()) {
    const html = await readAlias(root, entry.path, locale);
    if (html === null) {
      missing += 1;
      rows.push({ ...entry, rawSha: null, normalizedSha: null });
      continue;
    }
    totalHtmlBytes += html.length;
    rows.push({
      ...entry,
      rawSha: createHash('sha256').update(html).digest('hex'),
      normalizedSha: jobsSeoSourceHtmlDigest(html.toString('utf8')),
    });
  }
  return {
    schema: SCHEMA,
    ...identity,
    dataset: { active, expired },
    counts: { declared: entries.size, hashed: entries.size - missing, missing, totalHtmlBytes },
    elapsedMs: Math.round(performance.now() - started),
    rows,
  };
}

function readCohort(receipts) {
  const [first] = receipts;
  const byLocale = new Map();
  for (const receipt of receipts) {
    assertIdentity(receipt);
    const { counts, dataset, locale, rows } = receipt;
    if (receipt.schema !== SCHEMA || receipt.runId !== first.runId || receipt.runAttempt !== first.runAttempt
      || receipt.sourceSha !== first.sourceSha || !SHA256.test(dataset?.active) || !SHA256.test(dataset?.expired)
      || dataset.active !== first.dataset.active || dataset.expired !== first.dataset.expired
      || !Array.isArray(rows) || !rows.length || rows.length !== counts?.declared || byLocale.has(locale)) {
      throw new Error(`invalid or mixed build evidence for ${locale}`);
    }
    const byPath = new Map();
    let missing = 0;
    for (const row of rows) {
      htmlPath(row.path, locale);
      const absent = row.rawSha === null && row.normalizedSha === null;
      if (!SHA256.test(row.inputHash) || !SHA256.test(row.reuseHash) || byPath.has(row.path)
        || (!absent && (!SHA256.test(row.rawSha) || !SHA256.test(row.normalizedSha)))) {
        throw new Error(`invalid or duplicate evidence row: ${row.path}`);
      }
      if (absent) missing += 1;
      byPath.set(row.path, row);
    }
    if (missing !== counts.missing || rows.length - missing !== counts.hashed) {
      throw new Error(`missing/hashed evidence counts disagree for ${locale}`);
    }
    byLocale.set(locale, { byPath, missing });
  }
  if (byLocale.size !== LOCALES.length) throw new Error('expected one receipt for each of the four locales');
  return { byLocale, identity: { runId: first.runId, runAttempt: first.runAttempt, sourceSha: first.sourceSha, dataset: first.dataset } };
}

export function compareCrossLocaleEvidence(beforeReceipts, afterReceipts) {
  const before = readCohort(beforeReceipts);
  const after = readCohort(afterReceipts);
  if (before.identity.runId === after.identity.runId
      || (before.identity.dataset.active === after.identity.dataset.active
        && before.identity.dataset.expired === after.identity.dataset.expired)) {
    throw new Error('comparison requires distinct full builds with different assembled jobs data');
  }
  const locales = Object.fromEntries(LOCALES.map((locale) => {
    const previous = before.byLocale.get(locale);
    const current = after.byLocale.get(locale);
    const changes = [];
    let common = 0;
    let removed = 0;
    let comparable = 0;
    let missingCommon = 0;
    for (const [route, old] of previous.byPath) {
      const now = current.byPath.get(route);
      if (!now) {
        removed += 1;
        continue;
      }
      common += 1;
      if (old.rawSha === null || now.rawSha === null) {
        missingCommon += 1;
        continue;
      }
      comparable += 1;
      const equalInput = old.inputHash === now.inputHash;
      const equalReuse = old.reuseHash === now.reuseHash;
      if (old.rawSha !== now.rawSha && (equalInput || equalReuse)) {
        changes.push({ path: route, equalInput, equalReuse, markerOnly: old.normalizedSha === now.normalizedSha });
      }
    }
    return [locale, {
      common, comparable, missingCommon, removed, added: current.byPath.size - common,
      missingBefore: previous.missing, missingAfter: current.missing,
      equalInputDifferentRaw: changes.filter((row) => row.equalInput).length,
      equalReuseDifferentRaw: changes.filter((row) => row.equalReuse).length,
      markerOnly: changes.filter((row) => row.markerOnly).length,
      differentNormalized: changes.filter((row) => !row.markerOnly).length,
      changes,
    }];
  }));
  const results = Object.values(locales);
  const complete = results.every((result) =>
    result.comparable > 0 && result.missingBefore === 0 && result.missingAfter === 0);
  return {
    before: before.identity, after: after.identity, complete,
    rawConsistent: complete && results.every((result) => result.changes.length === 0),
    normalizedConsistent: complete && results.every((result) => result.differentNormalized === 0),
    locales,
  };
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'capture') {
    const { values } = parseArgs({ args, options: {
      dist: { type: 'string' }, manifest: { type: 'string' }, out: { type: 'string' },
      'active-dataset': { type: 'string' }, 'expired-dataset': { type: 'string' },
      locale: { type: 'string' }, 'run-id': { type: 'string' },
      'run-attempt': { type: 'string' }, 'source-sha': { type: 'string' },
    } });
    const evidence = await captureCrossLocaleEvidence({
      dist: values.dist, manifest: values.manifest, locale: values.locale,
      runId: values['run-id'], runAttempt: values['run-attempt'], sourceSha: values['source-sha'],
      activeDataset: values['active-dataset'], expiredDataset: values['expired-dataset'],
    });
    await mkdir(path.dirname(values.out), { recursive: true });
    await writeFile(values.out, JSON.stringify(evidence) + '\n');
    console.log(`[cross-locale-html] ${evidence.locale} ${JSON.stringify(evidence.counts)} elapsedMs=${evidence.elapsedMs}`);
  } else if (command === 'compare') {
    const { values } = parseArgs({ args, options: {
      before: { type: 'string', multiple: true, default: [] },
      after: { type: 'string', multiple: true, default: [] },
    } });
    const load = (files) => Promise.all(files.map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    const result = compareCrossLocaleEvidence(await load(values.before), await load(values.after));
    console.log(JSON.stringify(result, null, 2));
    if (!result.complete) process.exitCode = 1;
    else if (!result.normalizedConsistent) process.exitCode = 2;
  } else {
    throw new Error('expected capture, or compare with four --before and four --after receipts');
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => {
    console.error(`[cross-locale-html] ${error.message}`);
    process.exitCode = 1;
  });
}
