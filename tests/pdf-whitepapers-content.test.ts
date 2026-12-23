import { describe, expect, it } from 'vitest';
import { parsePdfContent } from '../build-plugins/pdfWhitepapersPlugin';

/**
 * The guide PDFs are rendered from article markdown with the built-in PDF fonts.
 * Before this contract they printed raw HTML anchors, garbled emoji and an empty
 * table made of its own separator row.
 */
describe('guide PDF content', () => {
  const markdown = [
    '## 📌 Confronto',
    '',
    '| Aspetto | Permesso G | Permesso B |',
    '|---|---|---|',
    '| **Residenza** | 🇮🇹 Italia | 🇨🇭 Svizzera |',
    '',
    '---',
    'Fonte: <a href="https://www.priminfo.admin.ch/x.pdf" target="_blank">Priminfo</a> → [UFSP](https://www.bag.admin.ch)',
    '💡 Costo: 300 € – «stima»',
  ].join('\n');
  const { sections, blocks } = parsePdfContent(markdown);
  const texts = blocks.map((block) => block.text);

  it('renders each table row with its column names and no separator row', () => {
    expect(texts).toContain('Residenza — Permesso G: Italia; Permesso B: Svizzera');
    expect(texts.join('\n')).not.toMatch(/\|/);
  });

  it('keeps link text, drops HTML and characters the PDF fonts cannot encode', () => {
    expect(texts).toContain('Fonte: Priminfo -> UFSP');
    expect(texts).toContain('Costo: 300 € – «stima»');
    expect(sections).toEqual([{ type: 'h2', text: 'Confronto' }]);
    expect(texts.join('\n')).not.toMatch(/<a |href=|\p{Extended_Pictographic}/u);
  });
});
