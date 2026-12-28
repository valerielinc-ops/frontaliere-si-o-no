#!/usr/bin/env node
/**
 * Create a private, report-only audit from the final built `dist` and the
 * existing active-JobPosting sidecar. Usage:
 *   node scripts/ci/audit-active-jobposting-title-locale.mjs <dist> <sidecar> <private-report>
 *
 * The report path must be outside the repository. Only aggregate counts are
 * serialized, with mode 0600; nothing is printed beyond a success marker.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadJobs, makeUrlResolver } from '../audit-job-title-locale.mjs';
import { readDistPage } from './assert-active-jobposting-coverage.mjs';
import { auditFinalJobPostingTitles } from '../lib/jobposting-title-locale-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function normalizePagePath(value) {
  const rel = String(value || '').split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, '');
  return rel ? `/${rel}/` : '/';
}

function buildJobPathIndex(jobs, urlFor) {
  const index = new Map();
  if (typeof urlFor !== 'function') return index;
  for (const job of jobs) {
    for (const locale of ['de', 'en', 'fr', 'it']) {
      const url = urlFor(job, locale);
      if (!url) continue;
      let route;
      try { route = normalizePagePath(new URL(url).pathname); } catch { continue; }
      const key = `${locale}:${route}`;
      if (index.has(key)) index.set(key, null);
      else index.set(key, job);
    }
  }
  return index;
}

function assertPrivateReportPath(reportPath) {
  const requested = path.resolve(reportPath);
  const isInsideRepository = (candidate) => {
    const relative = path.relative(ROOT, candidate);
    return relative === ''
      || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  };
  if (isInsideRepository(requested)) {
    throw new Error('report path must be outside the repository');
  }
  if (fs.existsSync(path.dirname(requested))) {
    const resolved = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
    if (isInsideRepository(resolved)) throw new Error('report path must be outside the repository');
    if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
      throw new Error('report path must not be a symbolic link');
    }
  }
  return requested;
}

export function writePrivateReport(reportPath, report) {
  const requested = assertPrivateReportPath(reportPath);
  fs.mkdirSync(path.dirname(requested), { recursive: true, mode: 0o700 });
  const target = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  const relative = path.relative(ROOT, target);
  const insideRepository = relative === ''
    || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  if (insideRepository) {
    throw new Error('report path must be outside the repository');
  }
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw new Error('report path must not be a symbolic link');
  }
  fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(target, 0o600);
}

async function main(argv) {
  if (argv.length !== 3) throw new Error('expected dist, sidecar, and private report paths');
  const [distArg, sidecarArg, reportArg] = argv;
  assertPrivateReportPath(reportArg);
  const distDir = path.resolve(distArg);
  const sidecarPath = path.resolve(sidecarArg);
  const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
  const { jobs } = loadJobs({ root: ROOT });
  const urlFor = await makeUrlResolver(ROOT);
  const index = buildJobPathIndex(jobs, urlFor);
  const report = auditFinalJobPostingTitles({
    sidecar,
    readPage: (pagePath) => readDistPage(distDir, pagePath),
    jobForPage: (page) => {
      const locale = String(page?.locale || '').trim().toLowerCase().split(/[-_]/)[0];
      return index.get(`${locale}:${normalizePagePath(page?.path)}`) || null;
    },
  });
  writePrivateReport(reportArg, report);
  process.stdout.write('Private title audit report written.\n');
}

if ((() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})()) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write('Title audit unavailable; no report written.\n');
    process.exitCode = 2;
  });
}
