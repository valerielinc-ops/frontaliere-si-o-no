import { describe, expect, it } from 'vitest';
import { isInventedByline, publicArticleByline } from '@/packages/articles/engine/shared/publicByline.mjs';
import { mergeArticleByline } from '@/services/authorProfileService';
import { resolveArticleAuthorUrl } from '@/services/seo/articleAuthorUrl';
import { getAuthorBySlug } from '@/data/authors';

const NEWSROOM = { authorSlug: 'redazione', authorName: 'Redazione Frontaliere Ticino' };

describe('public article byline', () => {
  it('signs an article recorded under an invented byline as the newsroom', () => {
    expect(publicArticleByline({ authorSlug: 'marco-ferrari', authorName: 'Marco Ferrari' })).toEqual(NEWSROOM);
    expect(publicArticleByline({ authorName: ' Laura Bianchi ' })).toEqual(NEWSROOM);
    expect(getAuthorBySlug(NEWSROOM.authorSlug)?.name).toBe(NEWSROOM.authorName);
  });

  it('leaves real authors and the newsroom as recorded', () => {
    const guest = { authorSlug: 'samuele-valente', authorName: 'Samuele Valente' };
    expect(publicArticleByline(guest)).toEqual(guest);
    expect(publicArticleByline(NEWSROOM)).toEqual(NEWSROOM);
    expect(publicArticleByline({})).toEqual({});
    expect(isInventedByline('Samuele Valente')).toBe(false);
  });

  it('is what the page, its admin override and article:author all use', () => {
    const recorded = { authorSlug: 'laura-bianchi', authorName: 'Laura Bianchi' };
    expect(mergeArticleByline(null, recorded)).toEqual(NEWSROOM);
    expect(mergeArticleByline({ authorSlug: 'marco-ferrari', authorName: 'Marco Ferrari' }, NEWSROOM)).toEqual(NEWSROOM);
    expect(resolveArticleAuthorUrl({ authorSlug: 'marco-ferrari' })).toBe('https://frontaliereticino.ch/autori/redazione/');
  });
});
