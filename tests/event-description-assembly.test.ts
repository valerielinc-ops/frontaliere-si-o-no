import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assemble } from '../scripts/assemble-events-dataset.mjs';
import { loadEventsDataset } from '../scripts/lib/events-utils.mjs';
import {
  EVENT_DESCRIPTION_PROMPT_VERSION,
  EVENT_DESCRIPTION_REWRITE_MODEL,
  rewriteCacheKey,
  sourceDescriptionHash,
} from '../scripts/lib/event-description-policy.mjs';

describe('event description assembly boundary', () => {
  it('publishes only an exact rewrite-cache hit and keeps pending events factual-only', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'event-description-assembly-'));
    try {
      const sliceDir = path.join(root, 'data', 'events', 'by-source');
      const datasetPath = path.join(root, 'data', 'events.json');
      const cachePath = path.join(root, 'data', 'events-description-rewrites.json');
      const sourceEvent = {
        id: 'guidle:rewritten',
        title: 'Mostra civica',
        // Inside the public window, so the public copy carries both events.
        startDate: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10),
        venue: 'Museo civico',
        comune: 'Lugano',
        canton: 'TI',
        url: 'https://example.test/rewritten',
        sourceKey: 'guidle',
        sourceName: 'Guidle',
        description: 'La mostra presenta opere locali nel museo civico durante la stagione autunnale.',
      };
      const pendingEvent = {
        ...sourceEvent,
        id: 'guidle:pending',
        url: 'https://example.test/pending',
        description: 'La mostra presenta una selezione di fotografie locali raccolte durante il progetto autunnale.',
      };
      const rewrittenHash = sourceDescriptionHash(sourceEvent)!;
      const pendingHash = sourceDescriptionHash(pendingEvent)!;
      const slice = { schemaVersion: 1, sourceKey: 'guidle', assembledAt: '2026-10-06T08:00:00.000Z', events: [sourceEvent, pendingEvent] };
      mkdirSync(sliceDir, { recursive: true });
      writeFileSync(path.join(sliceDir, 'guidle.json'), `${JSON.stringify(slice)}\n`);
      writeFileSync(cachePath, `${JSON.stringify({
        schemaVersion: 1,
        entries: {
          [rewriteCacheKey(sourceEvent.id, rewrittenHash)]: {
            id: sourceEvent.id,
            sourceDescriptionHash: rewrittenHash,
            description: 'La mostra riunisce opere locali. L’appuntamento si tiene al museo civico.',
            descriptionByLocale: {
              it: 'La mostra riunisce opere locali. L’appuntamento si tiene al museo civico.',
              en: 'The exhibition brings together local works. The event takes place at the civic museum.',
              de: 'Die Ausstellung versammelt lokale Werke. Der Anlass findet im Stadtmuseum statt.',
              fr: 'L’exposition réunit des œuvres locales. Le rendez-vous a lieu au musée civique.',
            },
            model: EVENT_DESCRIPTION_REWRITE_MODEL,
            promptVersion: EVENT_DESCRIPTION_PROMPT_VERSION,
            rewrittenAt: '2026-10-06T08:00:00.000Z',
          },
        },
      }, null, 2)}\n`);

      const result = assemble({ sliceDir, datasetPath, rewriteCachePath: cachePath });
      const byId = new Map(result.events.map((event: any) => [event.id, event]));
      expect(byId.get(sourceEvent.id)).toMatchObject({
        description: 'La mostra riunisce opere locali. L’appuntamento si tiene al museo civico.',
        sourceDescriptionHash: rewrittenHash,
        descriptionRewriteValidated: true,
        descriptionNamesVerified: true,
      });
      expect(byId.get(sourceEvent.id)?.descriptionByLocale?.en).toContain('exhibition');
      expect(byId.get(pendingEvent.id)?.description).toBeUndefined();
      expect(byId.get(pendingEvent.id)?.descriptionByLocale).toBeUndefined();
      expect(byId.get(pendingEvent.id)?.sourceDescriptionHash).toBe(pendingHash);
      const publicPath = path.join(root, 'public', 'data', 'events.json');
      const before = readFileSync(datasetPath, 'utf8');
      const partPath = path.join(root, 'data', JSON.parse(before).parts[0].path);
      const partBefore = readFileSync(partPath, 'utf8');
      const publicBefore = readFileSync(publicPath, 'utf8');
      expect(JSON.parse(publicBefore).events).toEqual(loadEventsDataset(datasetPath, { normalizeStartTimes: false }).events);
      const byteLength = Buffer.byteLength;
      const measure = vi.spyOn(Buffer, 'byteLength').mockImplementation((value, encoding) => (
        typeof value === 'string' && value.startsWith('{\n  "schemaVersion"') && value.includes('"totalEvents"')
          ? 95_000_001
          : byteLength(value, encoding)
      ));
      try {
        expect(() => assemble({ sliceDir, datasetPath, rewriteCachePath: cachePath })).toThrow('95 MB');
      } finally {
        measure.mockRestore();
      }
      expect(readFileSync(datasetPath, 'utf8')).toBe(before);
      expect(readFileSync(partPath, 'utf8')).toBe(partBefore);
      expect(readFileSync(publicPath, 'utf8')).toBe(publicBefore);
      const publicDataset = JSON.parse(publicBefore);
      expect(publicDataset.events).toHaveLength(2);
      expect(publicDataset.events.find((event: any) => event.id === pendingEvent.id)?.description).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a reviewed correction consistent with the publication gate', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'event-description-reviewed-'));
    try {
      const sliceDir = path.join(root, 'data', 'events', 'by-source');
      const datasetPath = path.join(root, 'data', 'events.json');
      const cachePath = path.join(root, 'data', 'events-description-rewrites.json');
      const rewritten = {
        id: 'guidle:reviewed',
        title: 'Mostra civica',
        startDate: '2026-10-12',
        venue: 'Museo civico',
        comune: 'Lugano',
        canton: 'TI',
        url: 'https://example.test/reviewed',
        sourceKey: 'guidle',
        sourceName: 'Guidle',
        description: 'La mostra presenta opere locali nel museo civico durante la stagione autunnale.',
      };
      // Same correction, but the source text changed and its rewrite is not ready.
      const waiting = { ...rewritten, id: 'guidle:waiting', title: 'Concerto civico', url: 'https://example.test/waiting' };
      const hash = sourceDescriptionHash(rewritten)!;
      const cached = {
        it: 'La mostra riunisce opere locali. L’appuntamento si tiene al museo civico.',
        en: 'The exhibition brings together local works. The event takes place at the civic museum.',
        de: 'Die Ausstellung versammelt lokale Werke. Der Anlass findet im Stadtmuseum statt.',
        fr: 'L’exposition réunit des œuvres locales. Le rendez-vous a lieu au musée civique.',
      };
      const reviewed = {
        it: 'La mostra riunisce fotografie locali. L’appuntamento si tiene al museo civico.',
        en: 'The exhibition brings together local photographs. The event takes place at the civic museum.',
        de: 'Die Ausstellung versammelt lokale Fotografien. Der Anlass findet im Stadtmuseum statt.',
        fr: 'L’exposition réunit des photographies locales. Le rendez-vous a lieu au musée civique.',
      };
      mkdirSync(sliceDir, { recursive: true });
      writeFileSync(path.join(sliceDir, 'guidle.json'), JSON.stringify({
        schemaVersion: 1, sourceKey: 'guidle', assembledAt: '2026-10-06T08:00:00.000Z', events: [rewritten, waiting],
      }));
      writeFileSync(cachePath, JSON.stringify({
        schemaVersion: 1,
        entries: {
          [rewriteCacheKey(rewritten.id, hash)]: {
            id: rewritten.id,
            sourceDescriptionHash: hash,
            description: cached.it,
            descriptionByLocale: cached,
            model: EVENT_DESCRIPTION_REWRITE_MODEL,
            promptVersion: EVENT_DESCRIPTION_PROMPT_VERSION,
            rewrittenAt: '2026-10-06T08:00:00.000Z',
          },
        },
      }));
      writeFileSync(path.join(root, 'data', 'event-editorial-overrides.json'), JSON.stringify({
        schemaVersion: 1,
        overrides: {
          [rewritten.id]: { category: 'mostra', descriptionByLocale: reviewed },
          [waiting.id]: { category: 'mostra', descriptionByLocale: reviewed },
        },
      }));

      const byId = new Map(assemble({ sliceDir, datasetPath, rewriteCachePath: cachePath })
        .events.map((event: any) => [event.id, event]));
      const published = byId.get(rewritten.id);
      expect(published).toMatchObject({
        category: 'mostra', description: reviewed.it, descriptionByLocale: reviewed, descriptionRewriteValidated: true,
      });
      // The marker promises the exact cached bundle; the reviewed copy is not that bundle.
      expect(published).not.toHaveProperty('descriptionNamesVerified');
      const pending = byId.get(waiting.id);
      expect(pending?.category).toBe('mostra');
      for (const field of ['description', 'descriptionByLocale', 'descriptionRewriteValidated', 'descriptionNamesVerified']) {
        expect(pending).not.toHaveProperty(field);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
