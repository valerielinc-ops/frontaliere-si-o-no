// @vitest-environment node

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const guideSource = readFileSync(new URL('../components/tabs/GuidaTabContent.tsx', import.meta.url), 'utf8');

describe('guide dossier CDN assets', () => {
  it('resolves the runtime covers through the CDN and references public files', () => {
    expect(guideSource).toContain('src={cdnDataUrl(coverVisual.src)}');

    const covers = Array.from(guideSource.matchAll(/src: '(\/assets\/guide-editorial\/[^']+)'/g), ([, path]) => path);
    expect(covers.length).toBeGreaterThan(0);
    for (const path of new Set(covers)) {
      expect(existsSync(new URL(`../public${path}`, import.meta.url)), path).toBe(true);
    }
  });

  it('resolves the generated dossier index through the CDN before fetching it', () => {
    expect(guideSource).toContain("fetch(cdnDataUrl('/data/guide-dossier-index.json'),");
  });
});
