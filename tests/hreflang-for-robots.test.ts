import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hreflangForRobots } from '../build-plugins/shared/hreflangForRobots';
import { applyHreflangDecision, classifyHreflangPage, decideHreflangBlock } from '../scripts/lib/hreflang-index-manifest.mjs';

const PAGE_URL = 'https://frontaliereticino.ch/cerca-lavoro-ticino/some-job/';
const LINKS = ['it', 'en', 'de', 'fr', 'x-default']
  .map((lang) => `<link rel="alternate" hreflang="${lang}" href="${PAGE_URL}">`)
  .join('\n');
const page = (robots: string, links: string) =>
  `<!DOCTYPE html><html lang="it"><head>${robots}<link rel="canonical" href="${PAGE_URL}">\n${links}\n</head><body></body></html>`;

describe('hreflangForRobots', () => {
  const noindex = '<meta name="robots" content="noindex,follow">';
  const indexable = '<meta name="robots" content="index,follow,max-image-preview:large">';

  it('leaves out on a noindex page exactly what the publication pass would remove', () => {
    expect(hreflangForRobots(noindex, LINKS)).toBe('');
    const before = page(noindex, LINKS);
    const decision = decideHreflangBlock(classifyHreflangPage(before, '/cerca-lavoro-ticino/some-job/'), () => true);
    expect(decision.action).toBe('strip');
    const stripped = applyHreflangDecision(before, decision) as string;
    expect(stripped).not.toContain('hreflang');
    expect(page(noindex, hreflangForRobots(noindex, LINKS)).replace(/\s+/g, '')).toBe(stripped.replace(/\s+/g, ''));
  });

  it('keeps the links of an indexable page', () => {
    expect(hreflangForRobots(indexable, LINKS)).toBe(LINKS);
    expect(hreflangForRobots('', LINKS)).toBe(LINKS);
  });

  it('is applied by the expired-page composer', () => {
    const plugin = fs.readFileSync(new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url), 'utf8');
    expect(plugin).toContain('${hreflangForRobots(robotsTag, hreflangLinks)}');
  });
});
