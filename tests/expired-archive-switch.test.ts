// Archive lane switched off, or without a ledger it can use: the build writes
// every page, the same as ever, and leaves nothing to the publisher.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

import { complete, footerOf, laneRoot, shortBuild, useLaneRoot } from './helpers/archiveLane';
import { sweep } from './helpers/expiredSweepSite';

useLaneRoot();

it('writes every page with the lane off, or when the ledger cannot be used', async () => {
  // As a build of today: none of the variables of the lane.
  const off = await sweep(laneRoot(), { lean: true, env: { INCREMENTAL_MANIFEST: '1' } });
  expect(off.archive).toBe('');
  expect([off.list, off.file].filter((file) => fs.existsSync(file))).toEqual([]);
  expect(footerOf(off.manifest)).not.toHaveProperty('retained');
  expect(footerOf(off.manifest).archive ?? {}).not.toHaveProperty('run');

  const reference = await complete();
  expect(reference.tree).toEqual(off.tree);
  expect(footerOf(reference.manifest).archive).toMatchObject({ rendered: true, run: '100' });

  // The plan says short, the ledger of this language never came.
  const lost = await shortBuild(reference, {}, { previous: path.join(laneRoot(), 'missing.jsonl') });
  expect(lost.archive).toMatch(/every page is rendered, the ledger cannot be used/);
  expect(lost.tree).toEqual(off.tree);
  expect(fs.existsSync(lost.list)).toBe(false);
  expect(footerOf(lost.manifest).archive).not.toHaveProperty('run');
}, 300_000);
