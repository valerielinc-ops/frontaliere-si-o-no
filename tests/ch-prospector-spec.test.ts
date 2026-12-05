import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Global Sana prospector spec', () => {
  it('requires exact source-backed employer identity from each detail page', () => {
    const spec = JSON.parse(fs.readFileSync(
      path.join(root, 'data/prospector/crawlers/ch.json'),
      'utf8',
    ));

    expect(spec).toMatchObject({
      companyKey: 'ch',
      platform: 'talent.com',
      detailEnrichment: true,
      tenantScope: {
        nativeMarker: 'company',
        expectedText: 'Global Sana AG',
      },
    });
  });
});
