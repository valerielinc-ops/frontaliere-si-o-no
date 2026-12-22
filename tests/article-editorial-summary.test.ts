import { describe, expect, it } from 'vitest';
import { extractArticleEditorialSummary } from '../packages/articles/engine/shared/articleEditorialSummary';

describe('article editorial summary', () => {
 it.each(['In breve', 'In short', 'Kurz gesagt', 'En bref'])('extracts the authored block for %s', (label) => {
  const body = `Prima.\n\n## ${label}\n- Primo punto\n- Secondo punto\n### Sotto-sezione\nDettaglio.\n\n## Dopo\nCorpo.`;
  expect(extractArticleEditorialSummary([body, 'Altro testo.'])).toEqual({
   segmentIndex: 0,
   markdown: `## ${label}\n- Primo punto\n- Secondo punto\n### Sotto-sezione\nDettaglio.`,
   startBlock: 1,
   endBlock: 2,
  });
 });

 it('leaves prose, fenced examples and duplicate summaries in their original positions', () => {
  expect(extractArticleEditorialSummary(['In breve, una frase normale.'])).toBeNull();
  expect(extractArticleEditorialSummary(['```md\n## In breve\nEsempio.\n```'])).toBeNull();
  expect(extractArticleEditorialSummary(['## In breve\nUno.', '## In breve\nDue.'])).toBeNull();
  expect(extractArticleEditorialSummary(['## In breve\n\n## Dopo\nCorpo.'])).toBeNull();
 });
});
