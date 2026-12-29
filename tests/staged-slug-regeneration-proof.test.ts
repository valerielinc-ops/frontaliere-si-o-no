import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSlugRegenerationProof, snapshotSlugCorpus } from '../scripts/lib/slug-regeneration-proof.mjs';
import { proveStagedSlugRegeneration } from '../scripts/lib/staged-slug-regeneration-proof.mjs';

const claimantFile = 'data/jobs/by-crawler/claimant.json';
const targetFile = 'data/jobs/by-crawler/target.json';
const generationToken = '987-1';
const claimant = { id: 'claimant', slug: 'master', slugByLocale: { en: 'old-en' } };
const target = { id: 'target', slug: 'target-master' };
const renamed = {
  ...claimant,
  slugByLocale: { en: 'new-en' },
  previousSlugsByLocale: { en: ['old-en'] },
};
const withoutOldSlug = { ...renamed, previousSlugsByLocale: {} };
const keeper = { ...target, previousSlugsByLocale: { en: ['old-en'] } };

describe('slug regeneration proof at the Git write boundary', () => {
  let repo: string;
  let parent: string;
  let before: ReturnType<typeof snapshotSlugCorpus>;
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const stage = () => {
    git('add', claimantFile, targetFile);
    return git('write-tree');
  };
  const commit = (tree: string) => git(
    '-c', 'user.name=Slug proof fixture', '-c', 'user.email=slug-proof@example.invalid',
    'commit-tree', tree, '-m', 'remote parent',
  );
  const write = (file: string, job: object) =>
    fs.writeFileSync(path.join(repo, file), JSON.stringify({ jobs: [job] }));
  const snapshot = () =>
    snapshotSlugCorpus([claimantFile, targetFile].map((file) => path.join(repo, file)), { root: repo });
  const receipt = (withTransfer = false) => createSlugRegenerationProof({
    generationToken,
    before,
    after: snapshot(),
    verification: { pass: true },
    transfers: withTransfer ? [{
      filePath: path.join(repo, claimantFile),
      jobId: 'claimant',
      locale: 'en',
      slug: 'old-en',
      targetFilePath: path.join(repo, targetFile),
      targetJobId: 'target',
    }] : [],
  });
  const prove = (candidateTree: string, writerReceipt = receipt()) =>
    proveStagedSlugRegeneration({ repo, parent, candidateTree, generationToken, writerReceipt });

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-slug-proof-'));
    fs.mkdirSync(path.join(repo, 'data/jobs/by-crawler'), { recursive: true });
    git('init', '--quiet');
    write(claimantFile, claimant);
    write(targetFile, target);
    parent = commit(stage());
    before = snapshot();
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('attests the staged blob after merging a newer remote bridge', () => {
    write(claimantFile, { ...claimant, previousSlugsByLocale: { en: ['remote-only'] } });
    parent = commit(stage());
    write(claimantFile, { ...renamed, previousSlugsByLocale: { en: ['old-en', 'remote-only'] } });
    const staged = stage();
    write(claimantFile, renamed);

    const writerReceipt = receipt();
    const result = prove(staged, writerReceipt);
    expect(result).toMatchObject({
      candidateTree: staged,
      remoteParent: parent,
      missingRouteCount: 0,
      files: [{
        path: claimantFile,
        beforeBlob: git('rev-parse', `${parent}:${claimantFile}`),
        candidateBlob: git('rev-parse', `${staged}:${claimantFile}`),
        candidateDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      }],
    });
    expect(result.files[0].candidateDigest)
      .not.toBe(writerReceipt.after.files.find((file) => file.path === claimantFile)?.digest);
  });

  it('rejects post-merge ownership loss despite a green writer receipt', () => {
    write(claimantFile, withoutOldSlug);
    write(targetFile, keeper);
    const staged = stage();
    write(claimantFile, renamed);

    expect(() => prove(staged)).toThrow(/claimant\.json claimant en old-en/);
  });

  it('rejects a stale writer receipt when neither the worktree nor the staged blob matches it', () => {
    write(claimantFile, renamed);
    const writerReceipt = receipt();
    write(claimantFile, { ...renamed, slug: 'different-master' });

    expect(() => prove(stage(), writerReceipt)).toThrow(/writer digest mismatch/);
  });

  it.each(['de', 'it'])('does not extend an English registry attestation to %s', (locale) => {
    const foreignEn = 'employee-a-hotel-industry-40-50-vitrea-gesundheit-zihlschlacht-sitterdorf';
    const correctedOwner = {
      id: 'vitrea-gesundheit-0496669fb737',
      url: 'https://vamed-ag-ch.onlyfy.jobs/job/7fucdjp7605ic6xi6wk5yn527vbbrr9',
      canton: 'TG',
      slug: 'current-master',
    };
    write(claimantFile, {
      ...correctedOwner,
      previousSlugsByLocale: { en: [foreignEn], [locale]: [foreignEn] },
    });
    parent = commit(stage());
    before = snapshot();

    write(claimantFile, { ...correctedOwner, previousSlugsByLocale: { [locale]: [foreignEn] } });
    expect(prove(stage()).missingRouteCount).toBe(0);

    write(claimantFile, correctedOwner);
    expect(() => prove(stage())).toThrow(
      `claimant.json ${correctedOwner.id} ${locale} ${foreignEn}`,
    );
  });

  it('requires an attested transfer to reach the exact job and locale in the staged tree', () => {
    write(claimantFile, withoutOldSlug);
    write(targetFile, keeper);
    const writerReceipt = receipt(true);
    expect(prove(stage(), writerReceipt).missingRouteCount).toBe(0);

    write(targetFile, { ...target, previousSlugsByLocale: { fr: ['old-en'] } });
    const wronglyLocalized = stage();
    write(targetFile, keeper);

    expect(() => prove(wronglyLocalized, writerReceipt)).toThrow(/claimant\.json claimant en old-en/);

    write(targetFile, { ...keeper, id: 'other-job' });
    const wrongOwner = stage();
    write(targetFile, keeper);

    expect(() => prove(wrongOwner, writerReceipt)).toThrow(/claimant\.json claimant en old-en/);
  });
});
