import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DecisionStatsView } from '@/components/pages/AssistedApplicationDecisionStats';
import { buildDecisionStats } from '../functions/src/assistedApplicationDecisionStats.js';

afterEach(cleanup);

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);

describe('«Modello di decisione» in the panel', () => {
  it('shows one card per use with the switch, the cases and what is still missing', () => {
    const stats = buildDecisionStats({
      nowMs: NOW,
      modes: { inbox: 'shadow', portal_page: 'off' },
      records: [
        { use: 'inbox', locale: 'it', question: 'category', rules_outcome: 'other', model_outcome: 'rejection', confidence: 0.95, provider: 'openai', ms: 1200, created_at: new Date(NOW - 1000) },
      ],
    }) as any;
    render(<DecisionStatsView stats={stats} />);
    const inbox = screen.getByTestId('assisted-application-decision-inbox');
    expect(inbox.textContent).toContain('Posta dei datori');
    expect(inbox.textContent).toContain('In ombra');
    expect(inbox.textContent).toContain('Casi visti');
    expect(inbox.textContent).toContain('it 1');
    expect(inbox.textContent).toContain('servono almeno 30 per lingua');
    const page = screen.getByTestId('assisted-application-decision-portal_page');
    expect(page.textContent).toContain('Spento');
    expect(page.textContent).toContain('nessuna verifica');
    expect(page.textContent).toContain('Nessun caso nel periodo');
  });

  it('warns when the numbers are partial', () => {
    const stats = buildDecisionStats({ nowMs: NOW, records: [], partial: true }) as any;
    render(<DecisionStatsView stats={stats} />);
    expect(screen.getByRole('status').textContent).toContain('parziali');
  });
});
