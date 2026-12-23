/** L'app sostituisce il `<main>` statico: la tabella degli esempi deve restare. */

import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import FiscalExamplesSection from '../components/calculator/FiscalExamplesSection';
import { fiscalExampleRows, renderFiscalExamplesTable } from '../build-plugins/shared/fiscalExamplesTable';
import { holdStaticNodeOutsideRoot } from '../services/staticFallbackHandoff';
import { readFileSync } from 'node:fs';

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ locale: 'it', t: (key: string) => key }) }));

describe('FiscalExamplesSection', () => {
  it('mostra le otto righe del motore fuori da aside e details', () => {
    const { container } = render(<FiscalExamplesSection />);
    expect(screen.getByRole('table')).toBeTruthy();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(fiscalExampleRows().length);
    expect(container.querySelector('aside, details')).toBeNull();
  });

  it('keeps the static table through the takeover and leaves one when the app draws it', () => {
    const root = document.createElement('div');
    root.id = 'root';
    root.innerHTML = `<main>${renderFiscalExamplesTable('it')}</main>`;
    document.body.appendChild(root);
    holdStaticNodeOutsideRoot(root, '#fiscal-examples-2026');
    // What createRoot().render() does to the prerendered children.
    root.innerHTML = '';
    expect(document.querySelectorAll('#fiscal-examples-2026 table')).toHaveLength(1);
    const view = render(<FiscalExamplesSection />, { container: root });
    const tables = document.querySelectorAll('#fiscal-examples-2026');
    expect(tables).toHaveLength(1);
    expect(root.contains(tables[0])).toBe(true);
    view.unmount();
    root.remove();
  });

  it('the app entry parks the table before the first React render', () => {
    const entry = readFileSync('index.tsx', 'utf8');
    const hold = entry.indexOf("holdStaticNodeOutsideRoot(rootElement, '#fiscal-examples-2026')");
    expect(hold).toBeGreaterThan(-1);
    expect(hold).toBeLessThan(entry.indexOf('root.render(React.createElement('));
  });
});
