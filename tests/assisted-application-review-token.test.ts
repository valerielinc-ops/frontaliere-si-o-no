import { describe, expect, it } from 'vitest';
import { readReviewToken } from '@/services/assistedApplicationReviewToken';

const MAC = '0123456789abcdef0123456789abcdef';
const read = (token: string) => readReviewToken(`?assisted_application_review=${token}`);

describe('readReviewToken', () => {
  it.each(['ar1', 'af1'])('returns a well formed %s token', (kind) => {
    const token = `${kind}.order_123.1.abc.${MAC}`;
    expect(read(token)).toBe(token);
  });

  it.each([`ax1.order_123.1.abc.${MAC}`, 'ar1.order_123.1.abc.deadbeef', ''])('refuses %j', (token) => {
    expect(read(token)).toBeNull();
  });

  it('is null without the parameter', () => {
    expect(readReviewToken('?q=lugano')).toBeNull();
  });
});
