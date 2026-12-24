import { describe, expect, it } from 'vitest';
import { parsePath } from '@/services/router';

describe('video section paths', () => {
  it.each(['/video/', '/video/permesso-g-x/'])('%s is a static page, not the not-found view', (pathname) => {
    expect(parsePath(pathname)).toMatchObject({ route: { staticOverlay: true }, locale: 'it' });
    expect(parsePath(pathname).notFoundPath).toBeUndefined();
  });

  it('does not claim deeper paths', () => {
    expect(parsePath('/video/a/b/').route.staticOverlay).toBeFalsy();
  });
});
