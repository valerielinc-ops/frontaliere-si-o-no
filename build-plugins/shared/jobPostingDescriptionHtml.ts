import { decodeHtmlText } from '../../packages/articles/engine/shared/htmlEntities';
import { escHtml } from './htmlEscape';
import { sanitizeJobDescriptionHtml } from './jobDescription/sanitizeHtml';
import { peelDanglingClauseTail } from './titleSuffix';

export const JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT = 5_000;
export const JOB_POSTING_DESCRIPTION_HTML_PERCENT_ENV = 'JOB_POSTING_DESCRIPTION_HTML_PERCENT';
export const JOB_POSTING_DESCRIPTION_HTML_SALT = 'v16-jobposting-description-html-2026-12';

type PercentEnvironment = Record<string, string | undefined>;

/** Only the owner-approved rollout values are accepted; missing input stays off. */
export function jobPostingDescriptionHtmlPercent(
  env: PercentEnvironment = globalThis.process?.env ?? {},
): 0 | 50 | 100 {
  const value = String(env[JOB_POSTING_DESCRIPTION_HTML_PERCENT_ENV] ?? '').trim();
  if (value === '50') return 50;
  if (value === '100') return 100;
  return 0;
}

/** Stable only by job ID and this experiment's independent salt, never locale. */
export function jobPostingDescriptionHtmlBucket(
  jobId: string | number | null | undefined,
): number | null {
  const id = String(jobId ?? '').trim();
  if (!id) return null;

  const key = `${JOB_POSTING_DESCRIPTION_HTML_SALT}|${id}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) % 100;
}

export function usesHtmlJobPostingDescription(
  jobId: string | number | null | undefined,
  percent: 0 | 50 | 100,
): boolean {
  if (percent !== 50 && percent !== 100) return false;
  const bucket = jobPostingDescriptionHtmlBucket(jobId);
  return bucket !== null && bucket < percent;
}

/** Preserve the pre-V16 cache input for plain IDs; only changed output gets a new key. */
export function jobPostingDescriptionRenderDataDigest(
  baseDigest: string,
  jobId: string | number | null | undefined,
  percent: 0 | 50 | 100,
): string {
  return usesHtmlJobPostingDescription(jobId, percent)
    ? `${baseDigest}|v16-jobposting-description-html=html`
    : baseDigest;
}

const DESCRIPTION_STRUCTURE_TAGS = new Set([
  'p', 'br', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

type DescriptionToken =
  | { kind: 'text'; raw: string }
  | { kind: 'tag'; name: string; closing: boolean };

type TextPiece = { visible: string; html: string };

function tokenizeDescriptionHtml(html: string): DescriptionToken[] {
  const tokens: DescriptionToken[] = [];
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>/g;
  let cursor = 0;

  for (const match of html.matchAll(tagPattern)) {
    const index = match.index ?? cursor;
    if (index > cursor) tokens.push({ kind: 'text', raw: html.slice(cursor, index) });
    tokens.push({
      kind: 'tag',
      name: match[1].toLowerCase(),
      closing: match[0].startsWith('</'),
    });
    cursor = index + match[0].length;
  }

  if (cursor < html.length) tokens.push({ kind: 'text', raw: html.slice(cursor) });
  return tokens;
}

function visibleDescriptionText(tokens: readonly DescriptionToken[]): string {
  return tokens
    .map((token) => token.kind === 'tag' ? ' ' : decodeHtmlText(token.raw))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
}

function chooseDescriptionCut(plain: string): { prefix: string; ellipsis: boolean } {
  const visibleCharacters = Array.from(plain);
  if (visibleCharacters.length <= JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT) {
    return { prefix: plain, ellipsis: false };
  }

  const window = visibleCharacters.slice(0, JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT).join('');
  const sentenceMatch = window.match(/^[\s\S]*[.!?](?=\s)/u);
  if (sentenceMatch && Array.from(sentenceMatch[0]).length >= 200) {
    return { prefix: sentenceMatch[0].trim(), ellipsis: false };
  }

  const lastSpace = window.lastIndexOf(' ');
  const candidate = lastSpace > 200 ? window.slice(0, lastSpace) : window;
  const trimmedCandidate = candidate.trim();
  const peeled = peelDanglingClauseTail(trimmedCandidate) || trimmedCandidate;
  const prefixCharacters = Array.from(peeled);
  const prefix = prefixCharacters.length >= JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT
    ? prefixCharacters.slice(0, JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT - 1).join('')
    : peeled;
  return { prefix, ellipsis: true };
}

function textPieces(raw: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  const entityOrCodePoint = /&(?:#(?:[xX][0-9a-fA-F]+|\d+)|[a-zA-Z][a-zA-Z0-9]*);|[\s\S]/gu;
  for (const match of raw.matchAll(entityOrCodePoint)) {
    const source = match[0];
    const decoded = decodeHtmlText(source);
    const isUnknownReference = decoded === source && source.startsWith('&');
    pieces.push({
      visible: isUnknownReference ? source : decoded,
      html: isUnknownReference ? source.replace(/^&/u, '&amp;') : source,
    });
  }
  return pieces;
}

function closeTopTag(output: string[], stack: string[]): void {
  const tag = stack.pop();
  if (tag) output.push(`</${tag}>`);
}

function closeBeforeOpen(output: string[], stack: string[], next: string): void {
  const top = stack[stack.length - 1];
  if (next === 'p' && (top === 'p' || (top && HEADING_TAGS.has(top)))) closeTopTag(output, stack);
  if (HEADING_TAGS.has(next) && top && (top === 'p' || HEADING_TAGS.has(top))) {
    closeTopTag(output, stack);
  }
  if (next === 'li') {
    while (stack[stack.length - 1] === 'p' || stack[stack.length - 1] === 'li') {
      closeTopTag(output, stack);
    }
  }
  if ((next === 'ul' || next === 'ol') && (stack[stack.length - 1] === 'p' || HEADING_TAGS.has(stack[stack.length - 1]))) {
    closeTopTag(output, stack);
  }
}

function renderSafeStructure(
  tokens: readonly DescriptionToken[],
  targetVisibleLength = Number.POSITIVE_INFINITY,
  ellipsis = false,
): string {
  const output: string[] = [];
  const stack: string[] = [];
  let visibleLength = 0;
  let lastWasSpace = false;
  let sawStructure = false;
  let pendingInlineSeparator = false;
  let lastVisibleTextCharacter = '';
  let stopped = false;

  const appendVisible = (character: string): boolean => {
    if (/^\s$/u.test(character)) {
      if (visibleLength === 0 || lastWasSpace) return false;
      visibleLength += 1;
      lastWasSpace = true;
    } else {
      visibleLength += 1;
      lastWasSpace = false;
    }
    return visibleLength >= targetVisibleLength;
  };

  for (const token of tokens) {
    if (token.kind === 'tag') {
      const reachedTarget = appendVisible(' ');
      if (token.name === 'br' && !token.closing) {
        output.push('<br>');
        sawStructure = true;
        pendingInlineSeparator = false;
        lastVisibleTextCharacter = '';
      } else if (DESCRIPTION_STRUCTURE_TAGS.has(token.name) && token.name !== 'br') {
        pendingInlineSeparator = false;
        lastVisibleTextCharacter = '';
        if (token.closing) {
          const matchingIndex = stack.lastIndexOf(token.name);
          if (matchingIndex >= 0) {
            while (stack.length > matchingIndex) closeTopTag(output, stack);
          }
        } else {
          closeBeforeOpen(output, stack, token.name);
          output.push(`<${token.name}>`);
          stack.push(token.name);
          sawStructure = true;
        }
      } else if (!DESCRIPTION_STRUCTURE_TAGS.has(token.name)) {
        // The legacy plain serializer replaced every non-structural tag with
        // a space. Add one only when adjacent text would otherwise join.
        pendingInlineSeparator = true;
      }
      if (reachedTarget && Number.isFinite(targetVisibleLength)) {
        stopped = true;
        break;
      }
      continue;
    }

    for (const piece of textPieces(token.raw)) {
      if (pendingInlineSeparator && piece.visible) {
        const firstCharacter = Array.from(piece.visible)[0];
        if (
          firstCharacter
          && lastVisibleTextCharacter
          && !/^\s$/u.test(firstCharacter)
          && !/^\s$/u.test(lastVisibleTextCharacter)
        ) {
          output.push(' ');
        }
        pendingInlineSeparator = false;
      }
      if (visibleLength >= targetVisibleLength) {
        stopped = true;
        break;
      }

      const characters = Array.from(piece.visible);
      const keptCharacters: string[] = [];
      let reachedTarget = false;
      for (const character of characters) {
        if (visibleLength >= targetVisibleLength) break;
        reachedTarget = appendVisible(character);
        keptCharacters.push(character);
        if (reachedTarget && Number.isFinite(targetVisibleLength)) break;
      }

      if (keptCharacters.length === characters.length) {
        output.push(piece.html);
      } else if (keptCharacters.length) {
        output.push(escHtml(keptCharacters.join('')));
      }
      if (keptCharacters.length) lastVisibleTextCharacter = keptCharacters[keptCharacters.length - 1];

      if (reachedTarget && Number.isFinite(targetVisibleLength)) {
        stopped = true;
        break;
      }
    }
    if (stopped) break;
  }

  if (stopped && ellipsis) output.push('…');
  while (stack.length) closeTopTag(output, stack);

  const html = output.join('');
  if (!html || sawStructure) return html;
  return `<p>${html}</p>`;
}

/**
 * Keep semantic block structure in JobPosting descriptions with a 5,000-
 * character budget for visible text.
 * The repository sanitizer runs before serialization so untrusted ATS markup
 * cannot introduce attributes, unsafe links, or executable content.
 */
export function renderJobPostingDescriptionHtml(input: string): string {
  if (!input) return input;

  const tokens = tokenizeDescriptionHtml(sanitizeJobDescriptionHtml(String(input)));
  const plain = visibleDescriptionText(tokens);
  if (!plain) return '';

  const visibleLength = Array.from(plain).length;
  if (visibleLength <= JOB_POSTING_DESCRIPTION_VISIBLE_CHAR_LIMIT) {
    return renderSafeStructure(tokens);
  }

  const cut = chooseDescriptionCut(plain);
  return renderSafeStructure(tokens, Array.from(cut.prefix).length, cut.ellipsis);
}

/** Keep the established plain output for control IDs and render HTML only in treatment. */
export function selectJobPostingDescription(
  jobId: string | number | null | undefined,
  percent: 0 | 50 | 100,
  legacyDescription: string,
  sourceDescriptionHtml: string,
): string {
  return usesHtmlJobPostingDescription(jobId, percent)
    ? renderJobPostingDescriptionHtml(sourceDescriptionHtml)
    : legacyDescription;
}
