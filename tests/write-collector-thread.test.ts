// The jobs pages reach the disk through a thread of the collector.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { WriteCollector } from '../build-plugins/batchWrite';
import { reserveJobAliasRedirectDir, reset as resetRegistry, setModeForTest } from '../build-plugins/sharedWriteRegistry';

let dir: string;
beforeEach(() => {
  resetRegistry();
  setModeForTest('report');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-thread-'));
});
afterEach(() => {
  resetRegistry();
  setModeForTest(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

const collectorOf = (root: string, writerThread: boolean) => new WriteCollector({
  distDir: root, pluginName: `test-${writerThread}`, autoFlushThreshold: 7, writerThread,
});

describe('WriteCollector with a writer thread', () => {
  it('writes the same files as the calling thread, whatever the characters', async () => {
    const texts = ['plain', 'è già «così» — ’', '職 🇨🇭', 'half \ud83d surrogate', '', 'x'.repeat(200_000)];
    const read: string[][] = [];
    for (const writerThread of [false, true]) {
      const root = path.join(dir, String(writerThread));
      const collector = collectorOf(root, writerThread);
      for (let i = 0; i < 100; i++) {
        collector.add(path.join(root, `s${i % 3}`, `p${i}`, 'index.html'), `${i} ${texts[i % texts.length]}`);
        await collector.awaitDrainSlot(2);
      }
      await collector.close();
      expect(collector.hasWritten(path.join(root, 's0', 'p0', 'index.html'))).toBe(true);
      read.push(Array.from({ length: 100 }, (_, i) => fs.readFileSync(path.join(root, `s${i % 3}`, `p${i}`, 'index.html')).toString('base64')));
    }
    expect(read[1]).toEqual(read[0]);
  }, 60_000);

  it('the last add() of a path stays, also when each one left with another batch', async () => {
    const collector = collectorOf(dir, true);
    const target = path.join(dir, 'job', 'index.html');
    for (let round = 0; round < 60; round++) {
      collector.add(target, `v${round}`);
      for (let k = 0; k < 8; k++) collector.add(path.join(dir, `f${round}`, `${k}.html`), 'x');
    }
    await collector.close();
    expect(fs.readFileSync(target, 'utf8')).toBe('v59');
  }, 60_000);

  it('a page of a reserved alias does not stay on disk when the reservation comes after the batch', async () => {
    const collector = collectorOf(dir, true);
    const kept = path.join(dir, 'keep', 'index.html');
    const alias = path.join(dir, 'alias', 'index.html');
    collector.add(kept, 'keep');
    collector.add(alias, 'alias');
    const flushed = collector.flush();
    reserveJobAliasRedirectDir(path.dirname(alias));
    expect(await flushed).toBe(1);
    await collector.close();
    expect(fs.existsSync(kept)).toBe(true);
    expect(fs.existsSync(alias)).toBe(false);
  }, 60_000);

  it('a failed write stops the build at the next flush', async () => {
    const collector = collectorOf(dir, true);
    fs.writeFileSync(path.join(dir, 'file'), 'not a directory');
    for (let i = 0; i < 7; i++) collector.add(path.join(dir, 'file', `p${i}`, 'index.html'), 'x');
    await collector.awaitDrainSlot(0);
    await expect(collector.close()).rejects.toThrow(/ENOTDIR|EEXIST/);
  }, 60_000);
});
