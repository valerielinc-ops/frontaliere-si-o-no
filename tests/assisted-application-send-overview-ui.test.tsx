// components/pages/AssistedApplicationSendOverview.tsx: the queue by cause and the sends per portal.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CauseQueue, SendStatsView, formatSpan } from '@/components/pages/AssistedApplicationSendOverview';
import { buildSendStats } from '../functions/src/assistedApplicationSendStats.js';

afterEach(cleanup);

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const HOUR = 60 * 60 * 1000;
const stuck = (id: string, heldBy: string[], heldHoursAgo: number) => ({
  orderId: id, submissionStatus: 'in_progress', hasCv: true, paidAt: new Date(NOW - 100 * HOUR).toISOString(),
  automation: { flow: { state: 'owner_takeover', heldBy, heldSince: NOW - heldHoursAgo * HOUR, history: [], deadlineAt: null } },
}) as any;

describe('queue by cause', () => {
  const orders = [
    stuck('o1', ['portal:captcha'], 5), stuck('o2', ['portal:captcha'], 72), stuck('o3', ['email_ambiguous'], 3), stuck('o4', ['portal:something_new'], 1),
  ];

  it('lists each cause with its count, the oldest wait and the action the panel offers', () => {
    render(<CauseQueue orders={orders} selected="all" onSelect={() => {}} nowMs={NOW} />);
    const captcha = screen.getByRole('button', { name: /CAPTCHA sul portale/ });
    expect(captcha.textContent).toContain('2');
    expect(captcha.textContent).toContain('La più vecchia aspetta da 3 giorni');
    expect(captcha.textContent).toContain('Compila con l’estensione');
    expect(screen.getByRole('button', { name: /E-mail con esito incerto/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Causa non riconosciuta: portal:something_new/ })).toBeTruthy();
  });

  it('a row narrows the queue to its cause, and pressing it again lets go', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<CauseQueue orders={orders} selected="all" onSelect={onSelect} nowMs={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /CAPTCHA sul portale/ }));
    expect(onSelect).toHaveBeenLastCalledWith('captcha');
    rerender(<CauseQueue orders={orders} selected="captcha" onSelect={onSelect} nowMs={NOW} />);
    expect(screen.getByRole('button', { name: /CAPTCHA sul portale/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /CAPTCHA sul portale/ }));
    expect(onSelect).toHaveBeenLastCalledWith('all');
    fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte' }));
    expect(onSelect).toHaveBeenLastCalledWith('all');
  });

  it('shows nothing when no order is stuck', () => {
    const { container } = render(<CauseQueue orders={[{ orderId: 'x', submissionStatus: 'submitted', hasCv: true, automation: null } as any]} selected="all" onSelect={() => {}} nowMs={NOW} />);
    expect(container.textContent).toBe('');
  });

  it('writes spans in the shortest honest unit', () => {
    expect(formatSpan(null)).toBe('—');
    expect(formatSpan(30 * 1000)).toBe('30 s');
    expect(formatSpan(12 * 60 * 1000)).toBe('12 min');
    expect(formatSpan(5 * HOUR)).toBe('5 h');
    expect(formatSpan(72 * HOUR)).toBe('3 giorni');
  });
});

describe('sends per portal', () => {
  const stats = buildSendStats({
    nowMs: NOW,
    orders: [
      { order: { submissionStatus: 'submitted', paymentStatus: 'paid', paidAt: NOW - 30 * HOUR, submittedAt: NOW - 24 * HOUR }, flow: { state: 'submitted', submittedVia: 'portal', history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
      { order: { submissionStatus: 'in_progress', paymentStatus: 'paid', paidAt: NOW - 30 * HOUR, paymentOption: 'on_submission' }, flow: { state: 'owner_takeover', heldBy: ['charge_failed'], history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
    ],
  });

  it('shows the family, the channels, the top cause, the payment split and the refused charges', () => {
    render(<SendStatsView stats={stats} />);
    const card = screen.getByTestId('assisted-application-send-stats-workday');
    expect(within(card).getByText('Workday')).toBeTruthy();
    expect(card.textContent).toContain('Inviate1');
    expect(card.textContent).toContain('Senza intervento1');
    // The robot's column: what went out through the portal.
    expect(card.textContent).toContain('Robot1');
    expect(card.textContent).toContain('Addebito rifiutato (1)');
    expect(card.textContent).toContain('6 h');
    expect(screen.getByText(/Addebiti rifiutati/).parentElement?.textContent).toContain('Addebiti rifiutati: 1');
    expect(screen.getByText('A candidatura inviata')).toBeTruthy();
  });

  it('switches between 30 days and 7 days', () => {
    render(<SendStatsView stats={stats} />);
    expect(screen.getByRole('button', { name: 'Ultimi 30 giorni' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Ultimi 7 giorni' }));
    expect(screen.getByRole('button', { name: 'Ultimi 7 giorni' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('assisted-application-send-stats-workday')).toBeTruthy();
  });

  it('warns that the numbers are partial when the read was capped, and only then', () => {
    const { unmount } = render(<SendStatsView stats={buildSendStats({ orders: [], nowMs: NOW, partial: true })} />);
    expect(screen.getByTestId('assisted-application-send-stats-partial').textContent).toContain('Numeri parziali');
    unmount();
    render(<SendStatsView stats={buildSendStats({ orders: [], nowMs: NOW })} />);
    expect(screen.queryByTestId('assisted-application-send-stats-partial')).toBeNull();
  });

  it('shows the charges that wait for a decision or are uncertain', () => {
    const held = buildSendStats({ nowMs: NOW, orders: [
      { order: { submissionStatus: 'submitted', paymentStatus: 'charge_failed', paymentOption: 'on_submission', authorizedAt: NOW - 30 * HOUR, submittedAt: NOW - 24 * HOUR, submissionCharge: { status: 'held' } }, flow: { state: 'submitted', submittedVia: 'portal', history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
    ] });
    render(<SendStatsView stats={held} />);
    expect(screen.getByText(/Addebiti rifiutati/).parentElement?.textContent).toContain('da decidere: 1');
    expect(screen.getByText(/Addebiti rifiutati/).parentElement?.textContent).toContain('esito incerto: 0');
  });

  it('says so when the period is empty', () => {
    render(<SendStatsView stats={buildSendStats({ orders: [], nowMs: NOW })} />);
    expect(screen.getByText('Nessun invio né ordine fermo nel periodo.')).toBeTruthy();
  });
});
