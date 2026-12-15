import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isSliceFile } from '../lib/crawler-slice-files.mjs';
import { captureJobCanonActiveOwners, jobCanonOwnerHandoff } from '../../build-plugins/shared/jobCanonActiveOwners';

const sourceSha = process.env.GITHUB_SHA ?? '';
const generation = process.env.DEPLOY_BUILD_ID ?? '';
const output = process.env.GITHUB_OUTPUT;
if (!output || !/^[a-f0-9]{40}$/.test(sourceSha)) throw new Error('Missing job-canon source authority');

const git = (...args: string[]): string => execFileSync('git', args, {
  encoding: 'utf8',
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
});
if (git('rev-parse', 'HEAD').trim() !== sourceSha) throw new Error('Wrong job-canon source checkout');
const sliceDir = 'data/jobs/by-crawler';
const sliceTree = git('rev-parse', sourceSha + ':' + sliceDir).trim();
const files: string[] = [];
const expected: string[] = [];
for (const entry of git('ls-tree', '-z', sliceTree).split('\0').filter(Boolean)) {
  const [metadata, name] = entry.split('\t');
  if (!name || !isSliceFile(name)) continue;
  const match = /^100644 blob ([a-f0-9]{40})$/.exec(metadata);
  if (!match || !/^[A-Za-z0-9][A-Za-z0-9._-]+\.json$/.test(name)) throw new Error('Invalid source crawler slice');
  const file = sliceDir + '/' + name;
  if (!fs.lstatSync(file).isFile()) throw new Error('Nonregular source crawler slice');
  files.push(file);
  expected.push(match[1]);
}
const verifySourceBytes = (): void => {
  const observed = git('hash-object', '--no-filters', '--', ...files).trim().split('\n');
  if (observed.length !== expected.length || expected.some((oid, index) => oid !== observed[index])) {
    throw new Error('Crawler slice bytes differ from the committed source');
  }
};
verifySourceBytes();
const inventory = captureJobCanonActiveOwners(files, sourceSha, generation, sliceTree);
verifySourceBytes();
fs.writeFileSync(jobCanonOwnerHandoff, inventory, { flag: 'wx' });
fs.appendFileSync(output, `sha256=${createHash('sha256').update(inventory).digest('hex')}\n`);
