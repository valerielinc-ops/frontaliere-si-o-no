/** L'app sostituisce il `<main>` statico: la tabella degli esempi deve restare. */

import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import FiscalExamplesSection from '../components/calculator/FiscalExamplesSection';
import { fiscalExampleRows } from '../build-plugins/shared/fiscalExamplesTable';

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ locale: 'it', t: (key: string) => key }) }));

describe('FiscalExamplesSection', () => {
  it('mostra le otto righe del motore fuori da aside e details', () => {
    const { container } = render(<FiscalExamplesSection />);
    expect(screen.getByRole('table')).toBeTruthy();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(fiscalExampleRows().length);
    expect(container.querySelector('aside, details')).toBeNull();
  });
});
