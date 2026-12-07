import { describe, expect, it } from 'vitest';
import { candidateProposalDeliveryWindow } from '../functions/src/candidateProposalDeliveryWindow.js';

const morning = Date.parse('2026-07-08T08:00:00+02:00');
const regular = Date.parse('2026-07-08T16:00:00+02:00');
const deadline = (validThrough: string, validThroughSource = 'source') => ({
  validThrough, validThroughSource,
});

describe('candidate proposal delivery window', () => {
  it('holds ordinary offers for the afternoon in Zurich', () => {
    expect(candidateProposalDeliveryWindow({}, morning, morning)).toEqual({
      dayKey: '2026-07-08', shouldSend: false,
    });
    expect(candidateProposalDeliveryWindow({}, regular, regular).shouldSend).toBe(true);
  });

  it('allows early delivery only when the verified deadline precedes the ordinary slot', () => {
    const soon = '2026-07-08T12:00:00+02:00';
    expect(candidateProposalDeliveryWindow(deadline(soon), morning, morning).shouldSend).toBe(true);
    expect(candidateProposalDeliveryWindow(deadline(soon, 'observed'), morning, morning).shouldSend).toBe(false);
    expect(candidateProposalDeliveryWindow(deadline('2026-07-08'), morning, morning).shouldSend).toBe(false);
    expect(candidateProposalDeliveryWindow(deadline(soon), regular, regular).shouldSend).toBe(false);
  });

  it('rejects cross-day retries using the local date in winter', () => {
    const winter = Date.parse('2026-01-07T16:00:00+01:00');
    const nextDay = Date.parse('2026-01-08T00:01:00+01:00');
    expect(candidateProposalDeliveryWindow({}, winter, nextDay)).toEqual({
      dayKey: '2026-01-08', shouldSend: false,
    });
  });
});
