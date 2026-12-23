/**
 * The Partnerize tag was removed: no emitted page may load it, and the names
 * that published pages still request must serve an inert file.
 * The inline guard that used to travel with the tag is pinned in
 * third-party-document-guard-emitters.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import * as constants from '../build-plugins/constants';
import { listRetiredScriptFiles, listStaticScriptFiles, staticScriptsPlugin } from '../build-plugins/staticScriptsPlugin';
import { thirdPartyShellAssetSnapshot } from '../scripts/ci/export-third-party-shell-assets';

const ROOT = path.resolve(__dirname, '..');
const VENDOR = /performancehorizon|prf\.hn\/tag|pzthc|c98741ed-da90-49d5-a83f-d66821a170e5/;
const RETIRED = ['partnerize-tag.js', 'partnerize-tag-36e15c1b9672.js', 'partnerize-tag-bd99f75355f6.js'];
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const EMITTERS = [
  'index.html',
  'components/comparators/CurrencyExchange.tsx',
  ...['constants', 'htmlTemplate', 'jobsSeoPagesPlugin', 'jobSectorPagesPlugin', 'jobRecencyPagesPlugin',
    'affiliateRedirectPlugin', 'seoHubsPlugin', 'staticPagesPlugin', 'staticScriptsPlugin',
    'articlesSiteShellBootstrap'].map((name) => `build-plugins/${name}.ts`),
];

describe('Partnerize tag removal', () => {
  it('no head snippet or shell script loads it', () => {
    const exported = Object.values(constants).filter((value): value is string => typeof value === 'string');
    for (const value of [...exported, ...listStaticScriptFiles().map(([, content]) => content)]) {
      expect(value).not.toMatch(VENDOR);
      expect(value).not.toContain('partnerize-tag');
    }
  });

  it('no page emitter, root page or comparator brings it back', () => {
    for (const file of EMITTERS) {
      const source = read(file);
      expect(source, file).not.toMatch(VENDOR);
      expect(source, file).not.toMatch(/<script[^>]+partnerize|pz-ad-landscape/);
    }
  });

  it('overwrites every name published pages still request with the same inert file', () => {
    const files = listRetiredScriptFiles();
    expect(files.map(([name]) => name)).toEqual(RETIRED);
    for (const [, content] of files) {
      expect(content).not.toMatch(/https?:|\/\/[a-z0-9-]+\.[a-z]/i);
      const touched: unknown[] = [];
      const trap = new Proxy({}, { get: (_t, key) => { touched.push(key); return undefined; } });
      expect(vm.runInNewContext(content, { window: trap, document: trap })).toBe(undefined);
      expect(touched).toEqual([]);
    }
  });

  it('writes them in the full build, and keeps them out of what fast emitters check', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-tag-'));
    try {
      const close = staticScriptsPlugin(dir).closeBundle as () => Promise<void>;
      await close();
      for (const name of RETIRED) {
        expect(fs.readFileSync(path.join(dir, 'dist', 'assets', name), 'utf-8')).toBe(constants.RETIRED_VENDOR_TAG_CONTENT);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(listStaticScriptFiles().filter(([name]) => name.startsWith('partnerize'))).toEqual([]);
    expect(thirdPartyShellAssetSnapshot().assets.filter((asset) => asset.name.startsWith('partnerize'))).toEqual([]);
  });

  it('keeps their CDN cache headers, so no publisher re-uploads the old bytes over them', () => {
    for (const name of RETIRED.slice(1)) {
      // Same immutable prefix rules as before: a 600 s object would look stale
      // to a publisher that still holds the vendor bytes under this name.
      expect(read('public/_headers')).toContain('/assets/partnerize-tag-*');
      expect(read('scripts/cf-locale-failover-setup.mjs')).toContain("'/assets/partnerize-tag-',");
      expect(name).toMatch(/^partnerize-tag-[a-f0-9]{12}\.js$/);
      expect(createHash('sha256').update(constants.RETIRED_VENDOR_TAG_CONTENT).digest('hex').slice(0, 12))
        .not.toBe(name.slice(-15, -3));
    }
  });
});
