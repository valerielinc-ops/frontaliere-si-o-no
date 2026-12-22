import { normalizeMarkdownLinesWithFenceState, normalizeArticleMarkdown } from './normalizeArticleMarkdown';

const summaryHeadings = new Set(['in breve', 'in short', 'at a glance', 'tl;dr', 'kurz gesagt', 'auf einen blick', 'en bref']);
const headingPattern = /^ {0,3}(#{2,4})[ \t]+(.+?)\s*$/;

export function extractArticleEditorialSummary(segments: readonly string[]) {
 let found: { segmentIndex: number; start: number; end: number; lines: string[] } | undefined;
 for (const [segmentIndex, segment] of segments.entries()) {
  const lines = normalizeMarkdownLinesWithFenceState(normalizeArticleMarkdown(segment));
  for (let index = 0; index < lines.length; index++) {
   const line = lines[index];
   const heading = !line.fenced && headingPattern.exec(line.text);
   if (!heading || !summaryHeadings.has(heading[2].replace(/[\s:#]+$/, '').toLowerCase())) continue;
   if (found) return null;
   const level = heading[1].length;
   let end = index + 1;
   for (; end < lines.length; end++) {
    const next = lines[end];
    if (next.fenced) continue;
    const boundary = /^ {0,3}(#{1,6})[ \t]+/.exec(next.text);
    if (boundary && boundary[1].length <= level) break;
   }
   found = { segmentIndex, start: index, end, lines: lines.map(({ text }) => text) };
  }
 }
 if (!found) return null;
 const { segmentIndex, start, end, lines } = found;
 const content = lines.slice(start + 1, end).join('\n').trim();
 if (!content || !/[\p{L}\p{N}]/u.test(content)) return null;

 // The SPA consumes paragraphs separated by blank lines. Relocate only
 // complete renderer blocks, so a heading embedded inside a paragraph stays put.
 const before = lines.slice(0, start).join('\n');
 const markdown = lines.slice(start, end).join('\n').trimEnd();
 if ((before.trim() && !before.endsWith('\n')) || (end < lines.length && lines[end - 1] !== '')) return null;
 const blockCount = (value: string) => value.split('\n\n').filter(block => block.trim()).length;
 const startBlock = blockCount(before);
 return { segmentIndex, markdown, startBlock, endBlock: startBlock + blockCount(markdown) };
}
