// The archive lane leaves expired-job pages online until their data change. A
// change of how they are made is not in the data: EXPIRED_ARCHIVE_REVISION says
// it, by hand. This notices when it was forgotten.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { EXPIRED_ARCHIVE_REVISION } from '../scripts/lib/expired-archive-lane.mjs';
import { sweep } from './helpers/expiredSweepSite';

/** The pages of one posting in the four languages, as of this revision. */
const KNOWN = { revision: 1, pages: 'd8dc27fe3075665ef23edfffe39a627ee1f0ef405f1135a0c0f68883e84705b2' };

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-revision-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it('a change to the expired-job pages comes with a new revision', async () => {
  const digest = createHash('sha256');
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const { tree } = await sweep(root, { locale, names: ['alfa'], lean: 'minified' });
    const pages = Object.keys(tree).filter((file) => new RegExp(`/${locale}-sachbearbeitung-alfa-bern/index\\.html$`).test(file)).sort();
    expect(pages.length, locale).toBeGreaterThan(0);
    for (const page of pages) {
      expect(tree[page]).toMatch(/noindex/);
      digest.update(`${page}\n${tree[page]}\n`);
    }
  }
  expect({ revision: EXPIRED_ARCHIVE_REVISION, pages: digest.digest('hex') }, [
    'The expired-job pages are made differently: raise EXPIRED_ARCHIVE_REVISION in',
    'scripts/lib/expired-archive-lane.mjs, or the ones already online keep the old version,',
    'and copy the new revision and digest into KNOWN.',
  ].join(' ')).toEqual(KNOWN);
}, 600_000);
