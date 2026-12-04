// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  activeJobOrderTimestamp as sharedTimestamp,
  compareActiveJobsByStableOrder as sharedCompare,
} from '../build-plugins/shared/activeJobOrder.mjs';
import { isListingInventoryRecord } from '../build-plugins/shared/listingInventoryRules.mjs';
import { isListingInventoryJob } from '../services/jobBoardInventory';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

// The behaviour the plugin had before the order moved to the shared module,
// kept here verbatim as the oracle.
function referenceTimestamp(job: unknown): number {
  const record = job && typeof job === 'object' ? job as Record<string, unknown> : null;
  for (const value of [record?.datePosted, record?.firstSeenAt]) {
    const timestamp = value ? new Date(String(value)).getTime() : 0;
    if (timestamp > 0 && !Number.isNaN(timestamp)) return timestamp;
  }
  return 0;
}
function referenceCompare(left: unknown, right: unknown): number {
  const leftTimestamp = referenceTimestamp(left);
  const rightTimestamp = referenceTimestamp(right);
  if (leftTimestamp !== rightTimestamp) return rightTimestamp - leftTimestamp;
  const leftRecord = left && typeof left === 'object' ? left as Record<string, unknown> : null;
  const rightRecord = right && typeof right === 'object' ? right as Record<string, unknown> : null;
  return String(leftRecord?.id || leftRecord?.slug || '')
    .localeCompare(String(rightRecord?.id || rightRecord?.slug || ''));
}

const SAMPLE: unknown[] = [
  { id: 'b-1', datePosted: daysAgo(2) },
  { id: 'a-1', datePosted: daysAgo(2) },
  { id: 'c-1', datePosted: daysAgo(9), firstSeenAt: daysAgo(1) },
  { id: 'd-1', firstSeenAt: daysAgo(4) },
  { id: 'e-1', datePosted: 'not a date', firstSeenAt: daysAgo(6) },
  { slug: 'slug-only', datePosted: daysAgo(3) },
  { id: 'f-1' },
  { id: 'g-1', datePosted: '' },
  null,
  'text',
  42,
  {},
];

describe('active job order: shared module and plugin export', () => {
  it('is the module the plugin imports and re-exports, with no second implementation', () => {
    const plugin = fs.readFileSync(path.resolve(import.meta.dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    expect(plugin).toContain("import { activeJobOrderTimestamp, compareActiveJobsByStableOrder } from './shared/activeJobOrder.mjs';");
    expect(plugin).toContain('export { activeJobOrderTimestamp, compareActiveJobsByStableOrder };');
    expect(plugin).not.toMatch(/function (activeJobOrderTimestamp|compareActiveJobsByStableOrder)\(/);
    expect(plugin).toContain('validJobs.sort(compareActiveJobsByStableOrder);');
  });

  it('matches the original implementation on every ordered pair of the sample', () => {
    for (const left of SAMPLE) {
      expect(sharedTimestamp(left)).toBe(referenceTimestamp(left));
      for (const right of SAMPLE) {
        expect(Math.sign(sharedCompare(left, right))).toBe(Math.sign(referenceCompare(left, right)));
      }
    }
  });

  it('sorts the sample exactly like the original', () => {
    const shared = [...SAMPLE].sort(sharedCompare);
    const reference = [...SAMPLE].sort(referenceCompare);
    expect(shared).toEqual(reference);
  });
});

describe('listing inventory rules: shared module and the SPA guard', () => {
  it.each([
    [{ title: 'Elektriker', company: 'Beispiel AG', location: 'Bern' }],
    [{ title: 'Elektriker', company: 'Beispiel AG', location: 'London' }],
    [{ title: 'Elektriker', company: 'Beispiel AG', addressLocality: 'Muenchenstein', location: 'Berlin' }],
    [{ title: 'Elektriker', company: 'Beispiel AG', addressLocality: 'Münchenstein' }],
    [{ title: '  ', company: 'Beispiel AG', location: 'Bern' }],
    [{ title: 'Elektriker', company: '', location: 'Bern' }],
    [{ title: 7, company: 'Beispiel AG' }],
    [null],
    ['x'],
  ])('agrees on %j', (value) => {
    expect(isListingInventoryRecord(value)).toBe(isListingInventoryJob(value));
  });
});
