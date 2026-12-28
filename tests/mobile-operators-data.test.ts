import { describe, expect, it } from 'vitest';

import { MOBILE_OPERATORS } from '../data/mobileOperators';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

describe('mobile operator comparison data', () => {
  it('keeps the promised count in the title and description aligned with the data', () => {
    const count = MOBILE_OPERATORS.length;
    const metadata = SEO_PAGES_METADATA.mobile;

    expect(metadata.title).toMatch(new RegExp(`^${count} `));
    expect(metadata.description).toContain(`${count} piani`);
    expect(metadata.ogDescription).toContain(`${count} piani`);
  });

  it('gives every plan an official source URL and a check date', () => {
    expect(MOBILE_OPERATORS).toHaveLength(17);
    for (const operator of MOBILE_OPERATORS) {
      expect(operator.sourceUrl).toMatch(/^https:\/\//);
      expect(operator.checkedOn).toMatch(/^\d{4}-\d{2}(?:-\d{2})?$/);
    }
  });
});
