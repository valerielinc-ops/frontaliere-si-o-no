/**
 * The calculator sits on the /en/, /de/ and /fr/ home pages: its button and
 * profile tag must not keep the Italian words.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('calculator results labels', () => {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'components/calculator/ResultsView.tsx'), 'utf-8');

  it('take the PDF button and the salary tag from the translations', () => {
    expect(source).not.toContain('>Scarica PDF<');
    expect(source).not.toContain('`RAL: CHF');
    expect(source).toContain("{t('results.downloadPDF')}</span>");
    expect(source).toContain("`${t('input.ral')}: CHF");
  });
});
