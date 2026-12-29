import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { digestDocument } from './canonical-json-digest.mjs';
import { resolveCrawlerGenerationToken } from './crawler-generation-token.mjs';
import { isInvokedDirectly } from './is-invoked-directly.mjs';
import { resolveJobDiffKey } from './job-match-key.mjs';
import { indexSlugTransfers, missingRouteReferences, snapshotSlugCorpus } from './slug-regeneration-proof.mjs';
import { sourcePostingSlugCorrection } from './slug-registry-corrections.mjs';

const SLICE_DIR = 'data/jobs/by-crawler/';
const SLICE_PATH = /^data\/jobs\/by-crawler\/[^/]+\.json$/;
const BLOB_LIMIT = 101 * 1024 * 1024;

function readWriterProof(receipt, generationToken, repo) {
  if (!generationToken || receipt?.generationToken !== generationToken
    || receipt.schemaVersion !== 1 || receipt.kind !== 'slug-regeneration-post-run-proof'
    || receipt.verification?.pass !== true || !Array.isArray(receipt.after?.files)
    || digestDocument(receipt.after.files) !== receipt.after.digest
    || !Array.isArray(receipt.declaredEvictions) || !Array.isArray(receipt.transfers)) {
    throw new Error('Missing, stale or invalid slug regeneration writer receipt');
  }
  const written = new Map(receipt.after.files.map(({ path: file, digest }) => [file, digest]));
  const transfers = receipt.transfers.map((transfer) => {
    if (!SLICE_PATH.test(transfer?.filePath) || !SLICE_PATH.test(transfer?.targetFilePath)
      || !written.has(transfer.filePath) || !written.has(transfer.targetFilePath)
      || !transfer.jobId || !transfer.targetJobId || !transfer.slug
      || (transfer.locale !== null && !['it', 'en', 'de', 'fr'].includes(transfer.locale))) {
      throw new Error('Invalid ownership transfer in slug regeneration writer receipt');
    }
    return {
      ...transfer,
      filePath: path.join(repo, transfer.filePath),
      targetFilePath: path.join(repo, transfer.targetFilePath),
    };
  });
  return { written, transfers, declaredEvictions: receipt.declaredEvictions };
}

function attestedForeignRoutes(previous) {
  const foreign = new Map();
  for (const job of Array.isArray(previous) ? previous : previous.jobs) {
    const key = resolveJobDiffKey(job);
    if (!key) continue;
    const attestation = sourcePostingSlugCorrection(job);
    const wrongSlugsByLocale = new Map(Object.entries(attestation?.locales ?? {})
      .map(([locale, { from }]) => [locale, new Set([from].flat())]));
    // An ambiguous record key is not sufficient authority to drop a route.
    foreign.set(key, foreign.has(key) ? new Map() : wrongSlugsByLocale);
  }
  return foreign;
}

/**
 * Read the immutable blobs from the private index's written tree. Worktree
 * digests only authenticate the incoming writer receipt. The remote parent,
 * not the writer's pre-run worktree, establishes which routes must survive.
 */
export function proveStagedSlugRegeneration({ repo, parent, candidateTree, generationToken, writerReceipt }) {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: BLOB_LIMIT,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const remoteParent = git('rev-parse', '--verify', `${parent}^{commit}`).trim();
  const tree = git('rev-parse', '--verify', `${candidateTree}^{tree}`).trim();
  const { written, transfers, declaredEvictions } = readWriterProof(writerReceipt, generationToken, repo);
  const readBlob = (blob) => JSON.parse(git('cat-file', 'blob', blob));
  const diff = git('diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', remoteParent, tree,
    '--', SLICE_DIR).split('\0');
  const verifiedWriterFiles = new Set();
  const files = [];
  const missing = [];
  let missingCount = 0;
  const transferTargets = new Map();

  function verifyWriterFile(file, stagedDigest) {
    if (verifiedWriterFiles.has(file)) return;
    const expected = written.get(file);
    if (!expected || (stagedDigest !== expected
      && digestDocument(JSON.parse(fs.readFileSync(path.join(repo, file), 'utf8'))) !== expected)) {
      throw new Error(`Slug regeneration writer digest mismatch: ${file}`);
    }
    verifiedWriterFiles.add(file);
  }

  for (let index = 0; index + 1 < diff.length; index += 2) {
    const [, , oldBlob, newBlob, status] = diff[index].split(' ');
    const file = diff[index + 1];
    if (!SLICE_PATH.test(file)) continue;
    if (status === 'D') throw new Error(`Slug regeneration removed crawler slice: ${file}`);
    const filePath = path.join(repo, file);
    const candidate = readBlob(newBlob);
    const after = snapshotSlugCorpus([filePath], { root: repo, read: () => candidate });
    const candidateDigest = after.files[0].digest;
    verifyWriterFile(file, candidateDigest);

    if (status === 'A') {
      files.push({ path: file, beforeBlob: null, candidateBlob: newBlob, candidateDigest });
      continue;
    }
    const previous = readBlob(oldBlob);
    const before = snapshotSlugCorpus([filePath], { root: repo, read: () => previous });
    for (const transfer of transfers) {
      if (transfer.filePath !== filePath || transfer.targetFilePath === filePath) continue;
      const target = path.relative(repo, transfer.targetFilePath);
      verifyWriterFile(target);
      if (!transferTargets.has(target)) {
        const entry = git('ls-tree', '-z', tree, '--', target);
        const blob = /^\d+ blob ([a-f0-9]+)\t/.exec(entry)?.[1];
        const snapshot = blob ? snapshotSlugCorpus([transfer.targetFilePath], {
          root: repo, read: () => readBlob(blob),
        }) : null;
        transferTargets.set(target, snapshot?.owners ?? new Map());
      }
      for (const [owner, routes] of transferTargets.get(target)) after.owners.set(owner, routes);
    }
    const foreign = attestedForeignRoutes(previous);
    const lost = missingRouteReferences(before, after, declaredEvictions, indexSlugTransfers(transfers))
      .filter(({ jobId, locale, slug }) => !foreign.get(jobId)?.get(locale)?.has(slug));
    missingCount += lost.length;
    missing.push(...lost.slice(0, Math.max(0, 10 - missing.length)));
    files.push({ path: file, beforeBlob: oldBlob, candidateBlob: newBlob, candidateDigest });
  }
  if (missingCount > 0) {
    const examples = missing.map(({ filePath, jobId, locale, slug }) =>
      `${path.relative(repo, filePath)} ${jobId} ${locale ?? 'flat'} ${slug}`).join('\n');
    throw new Error(`Staged slug regeneration lost ${missingCount} route reference(s):\n${examples}`);
  }

  return {
    schemaVersion: 1,
    kind: 'staged-slug-regeneration-proof',
    generationToken,
    remoteParent,
    candidateTree: tree,
    files,
    missingRouteCount: 0,
  };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const [repo, parent, candidateTree, writerPath, outputPath] = process.argv.slice(2);
    const receipt = proveStagedSlugRegeneration({
      repo,
      parent,
      candidateTree,
      generationToken: resolveCrawlerGenerationToken(),
      writerReceipt: JSON.parse(fs.readFileSync(writerPath, 'utf8')),
    });
    fs.writeFileSync(outputPath, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(`Staged slug regeneration verified ${receipt.files.length} changed slice(s) at tree ${receipt.candidateTree}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
