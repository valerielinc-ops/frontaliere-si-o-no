import { describe, expect, it } from 'vitest';

import { truncateAtWordBoundary } from '../scripts/lib/social-text.mjs';

describe('social display text truncation', () => {
  it('includes the ellipsis within the maximum and preserves Unicode code points', () => {
    const result = truncateAtWordBoundary('🙂'.repeat(50), 90);

    expect(result.length).toBeLessThanOrEqual(90);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });

  it('keeps short text unchanged and returns no text for a zero limit', () => {
    expect(truncateAtWordBoundary('Titolo breve', 90)).toBe('Titolo breve');
    expect(truncateAtWordBoundary('Titolo lungo', 0)).toBe('');
  });
});
