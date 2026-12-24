import { describe, expect, it } from 'vitest';
import { pdfTextAsHtml } from '../scripts/lib/prospector/spec-crawler.mjs';

describe('testo di un PDF trasformato in HTML', () => {
  it('codifica «&», «<» e «>» invece di scrivere [object Object]', () => {
    const html = pdfTextAsHtml('F&B and Events Intern\n\nEtà > 18 e < 65');
    expect(html).toContain('F&amp;B and Events Intern');
    expect(html).toContain('Età &gt; 18 e &lt; 65');
    expect(html).not.toContain('[object Object]');
  });
});
