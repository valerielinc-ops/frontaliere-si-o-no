import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rankSocialTopics } from '../scripts/post-social-explainer.mjs';

describe('riordino argomenti social', () => {
  it('mantiene 59 argomenti senza URL esterni', () => {
    const feed = JSON.parse(readFileSync('data/social-reference-topics/feed.json', 'utf8'));
    expect(feed).toHaveLength(59);
    expect(new Set(feed.map((row: { id: string }) => row.id)).size).toBe(59);
    expect(JSON.stringify(feed)).not.toMatch(/https?:\/\//);
  });

  it('mantiene ordine e identità a zero e riordina con peso 0,3', () => {
    const first = { slug: 'imposte-svizzera', title: 'Imposte svizzere', views: 100 };
    const second = { slug: 'lavoro-ticino', title: 'Lavoro Ticino', views: 90 };
    const candidates = [first, second];
    const topics = [{ argomento: 'Lavoro Ticino', punteggioPerformance: 100 }];
    expect(rankSocialTopics(candidates, topics, 0)).toBe(candidates);
    expect(rankSocialTopics(candidates, topics, 0.3)).toEqual([second, first]);
    expect(rankSocialTopics(candidates, topics, 'invalid')).toBe(candidates);
  });
});
