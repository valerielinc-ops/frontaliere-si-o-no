import { describe, expect, it } from 'vitest';
// Keep this import on the public barrel so related-test selection exercises index.ts.
import * as articles from '../packages/articles';
import type {
  PartialArticleSlugs,
  PartialSwissArticleSlugs,
  SwissSlugFallbackReason,
} from '../packages/articles';

describe('packages/articles public slug registry API', () => {
  it('keeps blog and Swiss slug registries addressable through the barrel', () => {
    const blogSlugContract: PartialArticleSlugs = { it: 'blog-slug' };
    const swissSlugContract: PartialSwissArticleSlugs = { it: 'swiss-slug', fr: 'slug-suisse' };
    const fallbackContract: SwissSlugFallbackReason = { source: 'it-slug', reason: 'fixture' };

    expect(articles.BLOG_SLUGS['stipendio-netto-2026']?.it).toBe('stipendio-netto-frontaliere-2026');
    expect(articles.SWISS_SLUGS['costo-vita-svizzera-2026']?.it).toBe('costo-vita-svizzera-2026');
    expect(articles.ALL_SWISS_ARTICLE_IDS).toContain('costo-vita-svizzera-2026');
    expect(articles.REVERSE_SWISS.it['costo-vita-svizzera-2026']).toBe('costo-vita-svizzera-2026');
    expect(articles.SWISS_SLUG_FALLBACK_REASONS).toBeDefined();
    expect(blogSlugContract.it).toBe('blog-slug');
    expect(swissSlugContract.fr).toBe('slug-suisse');
    expect(fallbackContract.source).toBe('it-slug');
  });
});
