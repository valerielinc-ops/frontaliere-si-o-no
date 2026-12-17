// components/pages/AssistedApplicationFieldFailures.tsx: the queue of fields a portal does not save, most frequent first.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { FieldFailuresView } from '@/components/pages/AssistedApplicationFieldFailures';

afterEach(cleanup);

const failure = (over: object) => ({ host: 'jobs.example-portal.test', control: 'text|text', label: 'Città di residenza', cause: 'value_lost', count: 1, lastAt: Date.UTC(2026, 11, 17, 9, 0), ...over });

describe('failing-field queue', () => {
  it('lists the question, the portal, the control type, the cause in words and the count, in the order it is given', () => {
    render(<FieldFailuresView memory={{
      failures: [failure({ count: 7 }), failure({ label: 'Paese', control: 'select|select', cause: 'value_rejected', count: 2 })],
      notes: [], partial: false,
    }} />);
    const items = within(screen.getByTestId('assisted-application-field-failures')).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Città di residenza');
    expect(items[0].textContent).toContain('7');
    expect(items[0].textContent).toContain('Il portale ha svuotato il campo');
    expect(items[0].textContent).toContain('jobs.example-portal.test');
    expect(items[1].textContent).toContain('Il portale ha segnato il valore come non valido');
  });

  it('says so when nothing was noted, and warns when the list is partial', () => {
    const { rerender } = render(<FieldFailuresView memory={{ failures: [], notes: [], partial: false }} />);
    expect(screen.getByText('Nessun campo segnalato dal robot.')).toBeTruthy();
    rerender(<FieldFailuresView memory={{ failures: [failure({})], notes: [], partial: true }} />);
    expect(screen.getByRole('status').textContent).toContain('parziale');
  });
});
