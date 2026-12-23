import { describe, expect, it } from 'vitest';
import { zurichDate, zurichHour } from '../scripts/lib/border-wait-local-hour.mjs';
import { zurichHour as videoHour } from '../scripts/lib/social-explainer-border-hours.mjs';

// The history is indexed by UTC hour. The dates are the 2024 clock changes:
// a fixed past, the conversion does not depend on the day the test runs.
describe('border-wait-local-hour', () => {
  it('adds one hour in winter and two in summer', () => {
    expect(zurichHour('2024-01-15', 6)).toEqual({ hour: 7, weekday: 1, date: '2024-01-15' });
    expect(zurichHour('2024-07-15', 6)).toEqual({ hour: 8, weekday: 1, date: '2024-07-15' });
  });

  it('follows the clock change inside the same UTC day', () => {
    expect(zurichHour('2024-03-31', 0).hour).toBe(1);
    expect(zurichHour('2024-03-31', 1).hour).toBe(3);
    expect(zurichHour('2024-10-27', 0).hour).toBe(2);
    expect(zurichHour('2024-10-27', 1).hour).toBe(2);
  });

  it('moves the last UTC hours to the next Swiss day', () => {
    expect(zurichHour('2024-01-14', 23)).toEqual({ hour: 0, weekday: 1, date: '2024-01-15' });
    expect(zurichDate(new Date('2024-07-14T22:30:00Z'))).toBe('2024-07-15');
    expect(zurichDate(new Date('2024-07-14T21:30:00Z'))).toBe('2024-07-14');
  });

  it('is the conversion of the weekly video too', () => {
    expect(videoHour).toBe(zurichHour);
  });
});
