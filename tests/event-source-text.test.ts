import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EVENT_DESCRIPTION_PROMPT_VERSION,
  EVENT_DESCRIPTION_REWRITE_MODEL,
  rewriteCacheKey,
  sanitizeEventForPublication,
  sourceDescriptionHash,
} from '../scripts/lib/event-description-policy.mjs';
import { buildMinimalRewriteDescriptions } from '../scripts/lib/event-description-fallback.mjs';
import { pickSourceText } from '../scripts/lib/event-source-text.mjs';
import { EVENTS_DATASET_PATH, EVENT_DESCRIPTION_REWRITE_CACHE_PATH } from '../scripts/lib/events-utils.mjs';

const short = {
  description: 'The listing gives a short account of a local indoor workshop with a guided format.',
};

const goodDescriptions = {
  it: 'L’attività viene presentata come laboratorio al chiuso. La descrizione indica una formula guidata e un contesto locale.',
  en: 'The activity is presented as an indoor workshop. Its description names a guided format and a local setting.',
  de: 'Das Angebot wird als Workshop in Innenräumen beschrieben. Der Text nennt ein begleitetes Format und einen lokalen Rahmen.',
  fr: 'L’activité est présentée comme un atelier en intérieur. Le texte indique une formule guidée et un cadre local.',
};

function cacheWithDescriptions(id, source, descriptions) {
  const sourceHash = sourceDescriptionHash({ id, ...source });
  const description = descriptions.it;
  return {
    entries: {
      [rewriteCacheKey(id, sourceHash)]: {
        id,
        sourceDescriptionHash: sourceHash,
        description,
        descriptionByLocale: descriptions,
        model: EVENT_DESCRIPTION_REWRITE_MODEL,
        promptVersion: EVENT_DESCRIPTION_PROMPT_VERSION,
        rewrittenAt: '2026-12-20T00:00:00.000Z',
      },
    },
  };
}

describe('event source text selection', () => {
  it('keeps the short source when it already has a valid non-filler rewrite', () => {
    const id = 'ef1-good-short';
    const cache = cacheWithDescriptions(id, short, goodDescriptions);
    const result = pickSourceText({
      id,
      short,
      long: { description: 'A longer source text adds details about the same workshop format and setting.' },
      cache,
    });

    expect(result).toEqual(short);
    expect(sourceDescriptionHash({ id, ...result })).toBe(sourceDescriptionHash({ id, ...short }));
  });

  it('uses the longer source when the short rewrite is the generated filler', () => {
    const id = 'ef1-minimal-short';
    const source = { description: 'A brief listing identifies an indoor workshop.' };
    const minimal = buildMinimalRewriteDescriptions({ facts: { venue: 'Example Hall', category: 'Workshop' } });
    const cache = cacheWithDescriptions(id, source, minimal);
    const result = pickSourceText({
      id,
      short: { ...source, venue: 'Example Hall', category: 'Workshop' },
      long: { description: 'The invented longer description explains the workshop activities and venue in more detail.' },
      cache,
    });

    expect(result.description).toContain('invented longer description');
  });

  it('uses the longer source when the short has no cache entry', () => {
    const result = pickSourceText({
      id: 'ef1-no-entry',
      short,
      long: { description: 'A longer invented account adds extra context about the activity sequence, the guide role, and the setting for participants.' },
      cache: { entries: {} },
    });

    expect(result.description).toContain('longer invented account');
  });

  it('uses the longer source when a cache rewrite adds a number absent from the short source', () => {
    const id = 'ef1-number-rejected';
    const numberChanged = {
      ...goodDescriptions,
      it: 'L’attività si svolge in uno spazio al chiuso. Una sessione aggiuntiva è prevista nel 2027.',
    };
    const cache = cacheWithDescriptions(id, short, numberChanged);
    const result = pickSourceText({
      id,
      short,
      long: { description: 'A longer invented account adds extra context about the activity sequence, the guide role, and the setting for participants.' },
      cache,
    });

    expect(result.description).toContain('longer invented account');
  });

  it('keeps the short source when the cleaned long source is shorter', () => {
    const longerShort = {
      description: 'The short source already gives a complete invented summary of the indoor workshop format.',
    };
    const result = pickSourceText({
      id: 'ef1-short-wins',
      short: longerShort,
      long: { description: 'Brief.' },
      cache: { entries: {} },
    });

    expect(result).toEqual(longerShort);
  });

  it('removes contact details from long text and truncates at a sentence boundary', () => {
    const sentence = 'A guided workshop takes place in an indoor studio. ';
    const long = `${sentence.repeat(68)}For details contact info@example.test or call +41 91 555 12 34. ${sentence.repeat(24)}`;
    const result = pickSourceText({
      id: 'ef1-sanitized-long',
      short: { description: 'Brief.' },
      long: { description: long },
      cache: { entries: {} },
    });

    expect(result.description).not.toContain('info@example.test');
    expect(result.description).not.toContain('+41');
    expect(result.description.length).toBeLessThanOrEqual(4000);
    expect(result.description.endsWith('.')).toBe(true);
  });

  it('keeps only the source fingerprint at the publication sanitizer boundary', () => {
    const id = 'ef1-publication-boundary';
    const selected = pickSourceText({
      id,
      short: { description: 'Brief.' },
      long: { description: 'A longer invented account explains the activity sequence and setting for participants.' },
      cache: { entries: {} },
    });
    const sanitized = sanitizeEventForPublication({ id, ...selected });

    expect(sanitized).not.toHaveProperty('description');
    expect(sanitized).not.toHaveProperty('descriptionByLocale');
    expect(sanitized.sourceDescriptionHash).toBe(sourceDescriptionHash({ id, ...selected }));
  });

  // An absent cache reads as an empty one, so a wrong path drops every rewrite
  // on the next page read without failing anything.
  it.each(['crawl-guidle-events.mjs', 'crawl-myswitzerland-events.mjs'])(
    'lets %s look up rewrites in the cache the assembler publishes from',
    (script) => {
      expect(EVENT_DESCRIPTION_REWRITE_CACHE_PATH)
        .toBe(path.join(path.dirname(EVENTS_DATASET_PATH), 'events-description-rewrites.json'));
      const source = readFileSync(path.join(__dirname, '..', 'scripts', script), 'utf8');
      const loads = [...source.matchAll(/loadEventDescriptionRewriteCache\(\s*([^)]*)\)/gu)].map((match) => match[1].trim());
      expect(loads).toEqual(['EVENT_DESCRIPTION_REWRITE_CACHE_PATH']);
    },
  );
});
