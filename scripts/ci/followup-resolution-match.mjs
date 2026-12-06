/**
 * followup-resolution-match.mjs — shared, pure matcher for "done-but-open" follow-ups.
 *
 * Single source of truth for the deterministic "is this follow-up already resolved?"
 * heuristic, used by BOTH:
 *   - scripts/ci/reconcile-followups.mjs (scheduled advisory pass — flags w/ comment)
 *   - scripts/ci/check-issue-already-resolved.mjs (issue-fix.yml pre-flight gate —
 *     short-circuits the Claude fixer BEFORE it spends Max OAuth quota on a no-op)
 *
 * Extracting it here (AGENTS.md non-negotiable #6: a regex/heuristic duplicated
 * literally in ≥2 files → ONE shared module) makes the two callers drift-proof
 * by construction: the gate and the reconciler can never diverge on what counts as
 * "distinctive token" / "cited file" / "suggested-action region".
 *
 * SIGNAL (intentionally conservative — a false short-circuit drops a real bug, far
 * worse than a wasted run): a follow-up is "likely resolved" when a DISTINCTIVE code
 * token quoted in its `Suggested action` region appears verbatim in the cited file's
 * CURRENT content. Tokens are scoped to `Suggested action` (the PRESCRIBED fix), never
 * `Original text` (the status-quo the issue wants CHANGED — that token is in the file
 * precisely because the work is NOT done). Bare prose words and plain identifiers are
 * rejected; only tokens carrying code punctuation qualify. Pure functions, no I/O —
 * the caller supplies a `readFile(path) -> string|null` resolver (disk, or
 * `git show origin/main:<path>`), so the same logic works on a worktree or a ref.
 */

import { createHash } from 'node:crypto';
import { isRegexLiteralStart } from '../lib/inline-comment-marker.mjs';

export const FOLLOWUP_DAILY_TIME_ZONE = 'Europe/Zurich';
export const FOLLOWUP_ITEM_ID_RE = /\bFU-(\d{4}-\d{2}-\d{2})-(\d{3})\b/g;
export const FOLLOWUP_ITEM_ID_SINGLE_RE = /^FU-\d{4}-\d{2}-\d{2}-\d{3}$/;

/**
 * Return the calendar day used to identify a successful triage bucket.
 * The input is deliberately the triage time, never a PR's `mergedAt`.
 *
 * @param {number|string|Date} [value]
 * @param {string} [timeZone]
 * @returns {string}
 */
export function dailyKeyZurich(value = Date.now(), timeZone = FOLLOWUP_DAILY_TIME_ZONE) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return dailyKeyZurich(Date.now(), timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

/** Stable title for one daily bucket. */
export function dailyBucketTitle(dailyKey, targetRepository, itemCount = 1) {
  const key = String(dailyKey || '').trim();
  const repo = String(targetRepository || '').trim();
  const count = Math.max(1, Math.floor(Number(itemCount) || 1));
  return `follow-up(daily:${key}): ${count} item${count === 1 ? '' : 's'} — ${repo}`;
}

/** Stable item identifier; numbering is allocated only when an item is first added. */
export function followupItemId(dailyKey, sequence) {
  const key = String(dailyKey || '').trim();
  const n = Math.max(1, Math.floor(Number(sequence) || 1));
  return `FU-${key}-${String(n).padStart(3, '0')}`;
}

/** Parse the stable daily-bucket title, or return null for legacy per-PR titles. */
export function dailyBucketInfo(title = '') {
  const m = String(title || '').match(
    /^follow-up\(daily:(\d{4}-\d{2}-\d{2})\):\s*(\d+)\s+items?\s*[—-]\s*(\S.*)$/i,
  );
  if (!m) return null;
  return { dailyKey: m[1], itemCount: Number(m[2]), targetRepository: m[3].trim() };
}

export function isDailyBucketTitle(title = '') {
  return !!dailyBucketInfo(title);
}

// Aggregate grammar is shared by the pre-flight gate, the lessons harvester,
// and the adapted reconciler. Keep the vocabulary/count regexes and inline
// Markdown masking in this pure module so those callers cannot drift.
export const AGGREGATE_ITEM_COUNT_RE = /\b(\d+)\s+items?\s+(?:deferred|deferit[oi])\b/i;
export const AGGREGATE_KEYWORD_RE = /\b(?:sweep|batch|bulk)\b/i;
const AGGREGATE_HEADING_ITEM_RE = /^#{2,3}[ \t]*(?:Item[ \t]*)?(?!\d{4}\b)\d+[ \t]*[.)—–]/gim;

export function maskInlineCodeSpans(text) {
  return String(text || '').replace(/(`+)([^`\n]*?)\1/g, (span) => span.replace(/[^\n]/g, ' '));
}

/** Remove fenced Markdown blocks before classifying issue enumerations. */
export function stripFencedBlocks(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let fence = null;
  let fenceStart = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = /^([ \t]*)(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const closes = match
        && match[2][0] === fence.char
        && match[2].length >= fence.length
        && match[1].length >= fence.indent;
      if (closes) fence = null;
      continue;
    }
    if (match) {
      fence = { char: match[2][0], length: match[2].length, indent: match[1].length };
      fenceStart = i;
      continue;
    }
    out.push(line);
  }

  return fence ? [...out, ...lines.slice(fenceStart)].join('\n') : out.join('\n');
}

/** Count the shared h2/h3 item grammar used by aggregate routing. */
export function countAggregateHeadingItems(body) {
  const b = stripFencedBlocks(body);
  return (b.match(AGGREGATE_HEADING_ITEM_RE) || []).length;
}

function isBoldTitleLead(rest, lines = [], start = 0) {
  const bold = /^\*\*(?![ \t])(?:[^*]|\*(?!\*))+\*\*/;
  let candidate = String(rest || '');
  if (bold.test(candidate)) return true;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (/^[ \t]*(?:\d+[.)]|[-*])[ \t]+/.test(line)) break;
    candidate += '\n' + line;
    if (bold.test(candidate)) return true;
  }
  return false;
}

/** Detect at least two real, Markdown-style issue items. */
export function hasEnumeratedItems(body) {
  const b = stripFencedBlocks(body);
  if (countAggregateHeadingItems(b) >= 2) return true;
  const lines = b.split('\n');
  const orderedBoldItems = lines.reduce((count, line, index) => {
    const match = /^[ \t]*\d+[.)][ \t]+(.*)$/.exec(line);
    return count + (match && isBoldTitleLead(match[1], lines, index + 1) ? 1 : 0);
  }, 0);
  if (orderedBoldItems >= 2) return true;
  const boldLeadBullets = lines.reduce((count, line, index) => {
    const match = /^[-*][ \t]+(?:\[[ xX]\][ \t]*)?(.*)$/.exec(line);
    return count + (match && isBoldTitleLead(match[1], lines, index + 1) ? 1 : 0);
  }, 0);
  return boldLeadBullets >= 2;
}

/**
 * Normalize a fingerprint component without changing the acceptance oracle.
 * Punctuation meaningful to code tokens is retained; whitespace/case drift is not.
 */
export function normalizeFingerprintPart(value) {
  return String(value || '').trim().toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ');
}

/**
 * Fingerprint for bucket-level deduplication. It is scoped by target repository and
 * target file, so site and corpus findings can never collapse into one issue.
 */
export function followupFingerprint({
  targetRepository = '',
  targetFile = '',
  acceptanceToken = '',
  suggestedAction = '',
} = {}) {
  const tokenOrAction = String(acceptanceToken || '').trim() || suggestedAction;
  const material = [targetRepository, targetFile, tokenOrAction]
    .map(normalizeFingerprintPart)
    .join('|');
  return createHash('sha256').update(material).digest('hex');
}

/**
 * Return the identity shared by daily buckets.  The repository is part of the
 * key deliberately: a site finding and a corpus finding can have the same
 * day/file/token shape without belonging to the same issue.
 */
export function dailyBucketIdentity(title = '') {
  const info = dailyBucketInfo(title);
  if (!info) return null;
  return `${info.dailyKey}|${normalizeFingerprintPart(info.targetRepository)}`;
}

/**
 * Choose one deterministic owner for every daily bucket identity.  GitHub issue
 * search/list results are not a uniqueness constraint, so callers must apply this
 * map before creating, queueing, or sealing a bucket.  The oldest issue wins;
 * ties are resolved by the numeric issue number.
 */
export function canonicalDailyBuckets(issues) {
  const canonical = new Map();
  for (const issue of Array.isArray(issues) ? issues : []) {
    const identity = dailyBucketIdentity(issue?.title || '');
    if (!identity) continue;
    const number = Number(issue?.number);
    const current = canonical.get(identity);
    if (!current || (
      Number.isInteger(number) && number > 0
      && (!Number.isInteger(Number(current.number)) || number < Number(current.number))
    )) {
      canonical.set(identity, issue);
    }
  }
  return canonical;
}

/**
 * A token qualifies only if it carries CODE PUNCTUATION (paren/brace/quote/backtick,
 * dot-member, `::`, `=>`, comparison/assignment operator, `:digit`). Bare prose words
 * AND bare identifiers — `previousSlugs`, `mergedCount`, `getList`, `markStale` on their
 * own — are REJECTED.
 *
 * Why no bare-identifier allowlist (was `getList|markStale|mergedCount|previousSlugs`):
 * those are exactly the funnel-critical #829 field names cited in REVIEW.md L92. They
 * occur in the cited file INDEPENDENTLY of the prescribed fix (`previousSlugs` lives in
 * every slug/redirect builder; `mergedCount` in any orphan-merge), so promoting a bare
 * occurrence to "distinctive" lets a coincidental field-name hit short-circuit the gate
 * and DROP a still-pending redirect/canonical fix. A token must therefore appear WITH
 * code punctuation in the issue's `Suggested action` (e.g. `markStale()`,
 * `job.previousSlugs`, `mergedCount >= 1`) before it can ever count as evidence. Test
 * matchers (`toContain`/`expect`/…) likewise only qualify inside a call/member shape via
 * the generic punctuation classes below — never as a bare word.
 */
export function isDistinctiveToken(s) {
  if (s.length < 6 || s.length > 80) return false;
  // Markdown source locations such as `scripts/ci/review-gate.mjs:L410` are
  // citation metadata, not prescribed code.  The file is already extracted by
  // `citedFiles()`; counting its `:Lnnn` suffix as a second token makes a
  // resolved item look unresolved whenever the issue includes a line anchor.
  if (/^[\w./-]+\.[a-z0-9]{2,5}:L?\d+(?:-L?\d+)?$/i.test(s) && s.includes('/')) return false;
  if (/^[\w./-]+$/.test(s) && /\.[a-z]{2,4}$/i.test(s)) return false; // bare file path
  if (/\s/.test(s.trim()) && !/[(){}'"`:=<>]|\.\w/.test(s)) return false; // prose phrase
  // ONLY code punctuation qualifies. A bare identifier (even a familiar field/helper name
  // like `previousSlugs` / `mergedCount` / `getList` / a vitest matcher) is NOT distinctive:
  // it occurs in a cited file independently of any fix (e.g. `previousSlugs` lives in every
  // slug/redirect builder), so allowlisting bare words would let a still-pending
  // funnel-critical fix (redirect/canonical/previousSlugs) be short-circuited and silently
  // dropped — the exact false-positive the gate must never produce (#1647, REVIEW.md L92).
  // Such names still qualify in their real form (`previousSlugs.push(`, `getList()`) via the
  // dot-member/paren branches below.
  return /[(){}'"`]|::|=>|\.\w|:\d|>=|<=/.test(s);
}

/**
 * The single MOST-SPECIFIC token among a candidate set: the one carrying the richest code
 * structure (most punctuation, longest). Exported for inspection/telemetry; the
 * short-circuit bar in detectAlreadyResolved requires ALL distinctive tokens present
 * (a superset of "most-specific present"), which is not sensitive to this ordering.
 */
export function mostSpecificToken(tokens) {
  if (!tokens.length) return null;
  const score = (t) => {
    const punct = (t.match(/[(){}[\]'"`.:;=<>+\-*/!&|?]/g) || []).length;
    return punct * 100 + t.length; // punctuation dominates, length tie-breaks
  };
  return [...tokens].sort((a, b) => score(b) - score(a))[0];
}

const BACKTICKED_FILE_REFERENCE_RE = /`([\w./-]+\.[a-z]{2,5})(?::L?\d+(?:-L?\d+)?)?`/gi;
const FILE_REFERENCE_RE = /(?:^|[\s(`'":=])([\w./-]+\/[\w./-]+\.[a-z]{2,5})(?::L?\d+(?:-L?\d+)?)?(?=$|[\s`'":,;.)\]}])/gim;

function addExistingFileReference(out, candidate, fileExists) {
  const path = String(candidate || '');
  if (path.includes('/') && fileExists(path)) out.add(path);
}

/**
 * Legacy follow-ups put the source location inside a quoted `Original text`
 * block instead of a live `Target file` field. The quoted code remains excluded
 * from token extraction; only an explicitly backticked path is recovered as a
 * locator, and the acceptance token must still come from `Suggested action`.
 */
function legacyOriginalText(body) {
  const lines = String(body || '').split('\n');
  const out = [];
  let inOriginalText = false;
  for (const line of lines) {
    if (/^\s*-\s+Original text\s*:/i.test(line)) {
      inOriginalText = true;
      continue;
    }
    if (inOriginalText && !/^\s*>/.test(line) && isOriginalTextBoundary(line)) {
      inOriginalText = false;
      continue;
    }
    if (inOriginalText) out.push(line);
  }
  return out.join('\n');
}

/**
 * File paths in the body that exist according to `fileExists(path)`. Current
 * bodies use explicit `Suggested action` or `Target file` metadata; legacy
 * bodies may cite the source path in quoted `Original text`, while newer
 * suggested actions sometimes write a path as ordinary prose. Tokens remain
 * restricted to `Suggested action`.
 *
 * @param {string} body
 * @param {(path: string) => boolean} fileExists
 * @returns {string[]}
 */
export function citedFiles(body, fileExists) {
  const out = new Set();
  const actionText = explicitSuggestedActionText(body);
  const unprotected = markdownRecords(body)
    .filter((record) => !record.protected)
    .map((record) => record.line)
    .join('\n');
  for (const m of actionText.matchAll(BACKTICKED_FILE_REFERENCE_RE)) {
    addExistingFileReference(out, m[1], fileExists);
  }
  for (const m of actionText.matchAll(FILE_REFERENCE_RE)) {
    addExistingFileReference(out, m[1], fileExists);
  }
  for (const m of legacyOriginalText(body).matchAll(BACKTICKED_FILE_REFERENCE_RE)) {
    addExistingFileReference(out, m[1], fileExists);
  }
  for (const m of unprotected.matchAll(/(?:^|\n)\s*(?:[-*]\s*)?Target file:\s*`?([\w./-]+\.[a-z]{2,5})(?::L?\d+(?:-L?\d+)?)?`?\s*$/gim)) {
    addExistingFileReference(out, m[1], fileExists);
  }
  return [...out];
}

const ITEM_HEADING_START = /^#{2,3}\s/i;
// `Funnel impact` is no longer emitted by the schema, but it remains a boundary
// for backwards compatibility with already-minted issues. Removing it would
// absorb the legacy line into `Suggested action` and recreate the too-wide-region
// false positive fixed by #7902.
const ITEM_FIELD_START = /^-\s+(?:State|Sources?|Stato dichiarato nella PR|Target repository|Target file|Acceptance token|Original text|Funnel impact|Rationale|Suggested action|METRICA|OSSERVATORE)\s*:/i;
const POST_ORIGINAL_FIELD_START = /^-\s+(?:State|Sources?|Stato dichiarato nella PR|Target repository|Target file|Acceptance token|Funnel impact|Rationale|Suggested action|METRICA|OSSERVATORE)\s*:/i;
const DECORATED_SHEET_START = /^\s*\*{0,2}\d+\s*-\s*(?:METRICA|OSSERVATORE)(?:\s*[.:]\s*\*{0,2}|\s*\*{0,2}\s*[.:])/i;
const METRIC_SHEET_START = /^(?:-\s+METRICA\s*:|\s*\*{0,2}\d+\s*-\s*METRICA(?:\s*[.:]\s*\*{0,2}|\s*\*{0,2}\s*[.:]))/i;

function isOriginalTextBoundary(line) {
  return ITEM_HEADING_START.test(line) || POST_ORIGINAL_FIELD_START.test(line) || DECORATED_SHEET_START.test(line);
}

function isSuggestedActionSectionBreak(line) {
  return ITEM_HEADING_START.test(line) || ITEM_FIELD_START.test(line) || DECORATED_SHEET_START.test(line);
}

/**
 * Keep only the part of an item that can describe the current acceptance condition.
 * `Original text` is quoted status quo, so it must be excluded for every acceptance
 * predicate, including the sheet branch that does not require `Suggested action`.
 */
function acceptanceScopeText(body) {
  const lines = markdownRecords(body);
  const scoped = [];
  let inOriginalText = false;

  for (const { line, protected: protectedLine } of lines) {
    // Fenced/quoted Markdown is evidence quoted by the item, never a live field
    // boundary. Drop it from the acceptance scope so a nested `Suggested action`,
    // `Target file`, or code token cannot become a close signal.
    if (protectedLine) continue;
    if (/^-\s+Original text\s*:/i.test(line)) {
      inOriginalText = true;
      continue;
    }
    if (inOriginalText && isOriginalTextBoundary(line)) inOriginalText = false;
    if (!inOriginalText) scoped.push(line);
  }
  return scoped.join('\n');
}

/**
 * Scope token extraction to the `Suggested action` region(s) when present — that text
 * describes the PRESCRIBED fix, so a token from it appearing in the file is real signal
 * of "done". Falls back to the item text outside `Original text` for free-form issues.
 * Avoids the trap where an issue QUOTES the status-quo code it wants changed — that token
 * is in the file because the work is NOT done, the opposite of what we want to flag.
 */
export function suggestedActionText(body) {
  const scoped = acceptanceScopeText(body);
  const regions = suggestedActionRegions(body, scoped);
  return regions.length ? regions.join('\n') : scoped;
}

/** Return only explicit Suggested action regions; unlike `suggestedActionText`, never falls back. */
function explicitSuggestedActionText(body) {
  return suggestedActionRegions(body).join('\n');
}

function suggestedActionRegions(body, scoped = acceptanceScopeText(body)) {
  const lines = scoped.split('\n');
  const regions = [];
  for (let i = 0; i < lines.length; i++) {
    if (/suggested action/i.test(lines[i])) {
      const buf = [lines[i]];
      for (let j = i + 1; j < lines.length; j++) {
        if (isSuggestedActionSectionBreak(lines[j])) break;
        buf.push(lines[j]);
      }
      regions.push(buf.join('\n'));
    }
  }
  return regions;
}

/** Backticked spans inside the suggested-action region → distinctive tokens (capped, deduped). */
export function citedTokens(body) {
  const out = new Set();
  for (const m of suggestedActionText(body).matchAll(/`([^`]{3,90})`/g)) {
    const t = m[1].trim();
    if (isDistinctiveToken(t)) out.add(t);
  }
  return [...out].slice(0, 8);
}

/** Normalize the explicit acceptance token carried by a stable daily item. */
export function normalizeAcceptanceToken(value) {
  return String(value || '').trim().replace(/^`+|`+$/g, '').trim();
}

function escapedRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Mask JavaScript text that cannot contain an executable call.  The matcher is
 * intentionally fail-closed: comments, quoted strings, template text and regex
 * literals are replaced by spaces while line breaks are retained for diagnostics
 * and for the surrounding token boundaries.  Template interpolations are masked
 * as one string as well; that may miss a real call, but can never turn prose into
 * completion evidence.
 */
function maskNonExecutableJavaScript(source, { onStringLiteral } = {}) {
  const text = String(source || '');
  const out = text.split('');
  let state = 'code';
  let quote = '';
  let literalStart = -1;
  let escaped = false;
  let regexClass = false;

  const blank = (index) => {
    if (text[index] !== '\n' && text[index] !== '\r') out[index] = ' ';
  };
  const previousSignificant = (index) => {
    const lineStart = Math.max(
      text.lastIndexOf('\n', index - 1),
      text.lastIndexOf('\r', index - 1),
    ) + 1;
    for (let i = index - 1; i >= lineStart; i -= 1) {
      if (!/\s/.test(out[i])) return out[i];
    }
    return '';
  };
  const nextSignificant = (index) => {
    for (let i = index + 1; i < text.length; i += 1) {
      if (!/\s/.test(text[i])) return text[i];
    }
    return '';
  };
  const matchingParenStart = (closeIndex) => {
    let depth = 0;
    for (let i = closeIndex; i >= 0; i -= 1) {
      if (out[i] === ')') depth += 1;
      else if (out[i] === '(') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  };
  const regexCanStart = (index) => {
    const previous = previousSignificant(index);
    if (previous === '}') {
      // A closing brace can end either a block or an object expression. At
      // this boundary we fail closed for a possible regex literal, except for
      // the unambiguous `} / /regex/` division shape: leave its first slash in
      // code so the shared lexer can recognize the second slash as a regex.
      return nextSignificant(index) !== '/';
    }
    if (previous === ')') {
      const openIndex = matchingParenStart(index - 1);
      const control = out.slice(0, openIndex).join('').match(/([A-Za-z_$][\w$]*)\s*$/u)?.[1];
      if (/^(?:catch|for|if|switch|while|with)$/u.test(control || '')) return true;
    }
    // Keep this scanner aligned with the shared regex/comment lexer. Its
    // line-aware context preserves regexes after ASI while retaining division
    // handling such as `value / /needle/`.
    return isRegexLiteralStart(text, index, out);
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (state === 'line-comment') {
      blank(i);
      if (ch === '\n' || ch === '\r') state = 'code';
      continue;
    }
    if (state === 'block-comment') {
      blank(i);
      if (ch === '*' && next === '/') {
        blank(i + 1);
        i += 1;
        state = 'code';
      }
      continue;
    }
    if (state === 'string' || state === 'template' || state === 'regex') {
      blank(i);
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (state === 'regex') {
        if (ch === '[') regexClass = true;
        else if (ch === ']' && regexClass) regexClass = false;
        else if (ch === '/' && !regexClass) {
          state = 'code';
          while (/[A-Za-z]/u.test(text[i + 1] || '')) {
            i += 1;
            blank(i);
          }
        }
      } else if (ch === quote) {
        onStringLiteral?.({
          start: literalStart,
          end: i + 1,
          quote,
          raw: text.slice(literalStart + 1, i),
        });
        state = 'code';
        quote = '';
        literalStart = -1;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      blank(i);
      blank(i + 1);
      i += 1;
      state = 'line-comment';
    } else if (ch === '/' && next === '*') {
      blank(i);
      blank(i + 1);
      i += 1;
      state = 'block-comment';
    } else if (ch === '/' && regexCanStart(i)) {
      blank(i);
      state = 'regex';
      regexClass = false;
      escaped = false;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      blank(i);
      state = ch === '`' ? 'template' : 'string';
      quote = ch;
      literalStart = i;
      escaped = false;
    }
  }
  return out.join('');
}

function matchingParenEnd(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const TYPE_DECLARATION_BLOCK_RE = /\b(?:interface\s+[A-Za-z_$][\w$]*(?:\s+extends\s+[^{}]+)?|type\s+[A-Za-z_$][\w$]*(?:\s*<[^{}]*>)?\s*=\s*)\{/gu;

function isInsideTypeDeclaration(source, index) {
  for (const match of source.matchAll(TYPE_DECLARATION_BLOCK_RE)) {
    const openIndex = (match.index ?? 0) + match[0].lastIndexOf('{');
    let depth = 0;
    for (let i = openIndex; i < index; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth -= 1;
    }
    if (depth > 0) return true;
  }
  return false;
}

function nearestOpenBrace(source, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (source[i] === '}') depth += 1;
    else if (source[i] === '{') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

function matchingArrayEnd(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === '[') depth += 1;
    else if (source[i] === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isTopLevelCodePosition(source, index) {
  let depth = 0;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') depth -= 1;
  }
  return depth === 0;
}

function operationalLoopClockEntriesArray(source) {
  const exportedTable = /\bexport\s+const\s+LOOP_CLOCK_ENTRIES\s*=\s*Object\.freeze\s*\(\s*([A-Za-z_$][\w$]*)\.map\s*\(/u.exec(source);
  if (!exportedTable) return null;

  const entriesName = exportedTable[1];
  const declaration = new RegExp(`\\bconst\\s+${escapedRegExp(entriesName)}\\s*=\\s*\\[`, 'gu');
  for (const match of source.matchAll(declaration)) {
    const declarationStart = match.index ?? 0;
    if (!isTopLevelCodePosition(source, declarationStart)) continue;
    const openIndex = declarationStart + match[0].lastIndexOf('[');
    const closeIndex = matchingArrayEnd(source, openIndex);
    if (closeIndex >= 0) return { openIndex, closeIndex };
  }
  return null;
}

function isDirectArrayElementObject(source, arrayRange, objectStart) {
  if (objectStart <= arrayRange.openIndex || objectStart >= arrayRange.closeIndex) return false;
  let bracketDepth = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  for (let i = arrayRange.openIndex + 1; i < objectStart; i += 1) {
    if (source[i] === '[') bracketDepth += 1;
    else if (source[i] === ']') bracketDepth -= 1;
    else if (source[i] === '{') braceDepth += 1;
    else if (source[i] === '}') braceDepth -= 1;
    else if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') parenDepth -= 1;
  }
  if (bracketDepth !== 0 || braceDepth !== 0 || parenDepth !== 0) return false;

  let previous = objectStart - 1;
  while (previous > arrayRange.openIndex && /\s/u.test(source[previous])) previous -= 1;
  return source[previous] === '[' || source[previous] === ',';
}

function isObjectLiteralOpeningBrace(source, index) {
  const before = source.slice(0, index).trimEnd();
  if (/(?:=|\(|\[|,)\s*$/u.test(before) || /\b(?:return|yield|default)\s*$/u.test(before)) {
    return true;
  }
  // Nested object values follow a property colon. Require the containing brace
  // itself to be an object literal so a labelled/block statement cannot satisfy it.
  if (!/:\s*$/u.test(before)) return false;
  const parent = nearestOpenBrace(source, index);
  return parent >= 0 && isObjectLiteralOpeningBrace(source, parent);
}

function isDeclarationCall(source, nameStart, closeIndex) {
  const beforeName = source.slice(0, nameStart);
  if (/\bfunction\s*\*?\s*$/u.test(beforeName)) return true;

  // A class/object method has the same `name(...)` prefix as a call, but its
  // parameter list is followed by the method body.  Include the common typed
  // return annotation so a TS-shaped fixture cannot bypass this guard.
  const afterCall = source.slice(closeIndex + 1);
  // TypeScript interface/type-literal methods use a return annotation followed
  // by `;` (or the end of the declaration). A valid invocation cannot have a
  // colon immediately after its closing parenthesis, so fail closed here.
  if (/^\s*:/u.test(afterCall)) return true;
  // Some TypeScript method signatures omit the return annotation (`foo();`).
  // Restrict that extra veto to an actual interface/type-literal block so a
  // normal call statement in executable code remains valid evidence.
  if (/^\s*;/u.test(afterCall) && isInsideTypeDeclaration(source, nameStart)) return true;
  return /^\s*(?::\s*[^;{}=]*?)?\s*\{/u.test(afterCall);
}

/**
* Match a prescribed zero-argument call token against a real invocation with
 * arguments. The acceptance field names the callable (`foo()`), while the
 * implementation may necessarily pass data (`foo(value)`). A declaration is
 * not an invocation and must not satisfy this normalization.
 */
function codeTokenMatches(content, token) {
  const emptyCall = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(\)$/u.exec(token);
  const literalProperty = /^([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"\\\r\n]*)\2$/u.exec(token);
  if (literalProperty) {
    // Data tokens can include a string value. Keep the executable source masked,
    // then pair only a real literal with its code-side object-property prefix.
    // `workflow` is the only literal-valued key with a documented operational
    // context today; other keys need their own consumer-specific discriminator.
    const [, property, , value] = literalProperty;
    if (property !== 'workflow') return false;

    const stringLiterals = [];
    const executable = maskNonExecutableJavaScript(content, {
      onStringLiteral: (literal) => stringLiterals.push(literal),
    });
    // A workflow property is evidence only as a direct row in the array that
    // LOOP_CLOCK_ENTRIES exports to the dispatcher. Same-shaped objects elsewhere
    // in the source are examples or dead data, not proof of an active dispatch.
    const loopClockArray = operationalLoopClockEntriesArray(executable);
    if (!loopClockArray) return false;
    const propertyPrefix = new RegExp(`(?:^|[,{])\\s*${escapedRegExp(property)}\\s*:\\s*$`, 'u');
    for (const literal of stringLiterals) {
      if (literal.raw !== value || literal.raw.includes('${')) continue;
      const before = executable.slice(0, literal.start);
      if (!propertyPrefix.test(before) || isInsideTypeDeclaration(executable, literal.start)) continue;
      const openBrace = nearestOpenBrace(executable, literal.start);
      if (openBrace < 0 || !isObjectLiteralOpeningBrace(executable, openBrace)) continue;
      if (!isDirectArrayElementObject(executable, loopClockArray, openBrace)) continue;
      return true;
    }
    return false;
  }
  const executable = maskNonExecutableJavaScript(content);
  if (!emptyCall) return executable.includes(token);
  const callRe = new RegExp(`(^|[^A-Za-z0-9_$])${escapedRegExp(emptyCall[1])}\\s*\\(`, 'gu');
  for (const match of executable.matchAll(callRe)) {
    const callStart = (match.index ?? 0) + match[1].length;
    const openIndex = (match.index ?? 0) + match[0].length - 1;
    const closeIndex = matchingParenEnd(executable, openIndex);
    if (closeIndex < 0 || isDeclarationCall(executable, callStart, closeIndex)) continue;
    return true;
  }
  return false;
}

/**
 * Un item di follow-up è TRACCIABILE solo se porta una condizione di
 * accettazione FALSIFICABILE: qualcosa che, girando, può provare che è stato
 * affrontato. Decisione del proprietario del 2026-09-05.
 *
 * L'oracolo non è nuovo ed è deliberatamente lo stesso che chiude l'item:
 * `citedTokens()`. Un item che non cita nemmeno un token-codice distintivo non
 * offre appiglio a nessun check — né oggi né mai — quindi non è lavoro
 * verificabile ma un rischio ipotetico in prosa. Usare due oracoli diversi per
 * «si può aprire» e «si può chiudere» produrrebbe esattamente la classe di
 * item che entra in coda e non ne esce più.
 *
 * Misurato il 2026-09-05 sul sito: 36 dei 49 item (73%) delle aggregate
 * bloccate non citano alcun token, e sulle ultime 60 follow-up sono 81 item su
 * 129 (63%). Sono in massima parte rischi sollevati dal reviewer in
 * `## Adversarial check` con `Stato dichiarato nella PR: nessuno`.
 *
 * NON è un criterio di chiusura: un item non falsificabile non viene chiuso
 * «lo stesso», viene RICLASSIFICATO come mai-stato-un-item — resta leggibile
 * nel corpo della issue e nel commento della PR, ma non fa da gate.
 */
export const ACCEPTANCE_CONDITION = Object.freeze({
  id: 'cited-code-token',
  describe: 'almeno un token-codice distintivo citato in `Suggested action`',
  /**
   * La regione `Suggested action` va richiesta ESPLICITAMENTE, non dedotta dai
   * token. `suggestedActionText()` usa lo stesso `acceptanceScopeText()` degli
   * altri predicati, quindi il suo fallback non legge mai `Original text`; il
   * requisito esplicito resta comunque necessario perché un item senza azione
   * prescritta non è falsificabile per definizione.
   *
   * Un item senza `Suggested action` può quindi passare solo per la condizione
   * alternativa della scheda. I suoi eventuali token non entrano nel detector
   * di chiusura: quello consuma token prescritti soltanto dalla regione
   * `Suggested action`.
   *
   * @param {string} itemText @returns {boolean}
   */
  holds: (itemText) => {
    const s = String(itemText || '');
    if (!/suggested action/i.test(s)) return false;
    return citedTokens(s).length > 0;
  },
});

/**
 * Il `COMANDO` di una scheda, oppure `null`. Copre le DUE forme già in uso, che
 * differiscono solo per decorazione: la riga del template di `issue-decompose.yml`
 * (`- METRICA: prima=<n> atteso=<n> | COMANDO: <comando>`) e quella emessa da
 * `scripts/audit-canton-url-drift.mjs` (`**3-METRICA.** … | **COMANDO**: \`<comando>\``).
 * Il marker `COMANDO` è l'ancora esplicita e viene cercato solo su una riga
 * `METRICA`: non si deduce da una riga che «sembra» un comando né da prosa che
 * contiene la stringa `COMANDO:`, per la stessa ragione per cui
 * `ACCEPTANCE_CONDITION` pretende la regione `Suggested action` invece di dedurla
 * dai token. Puro.
 *
 * @param {string} itemText @returns {string|null}
 */
export function schedaCommand(itemText) {
  for (const line of acceptanceScopeText(itemText).split('\n')) {
    if (!METRIC_SHEET_START.test(line)) continue;
    const m = line.match(/\*{0,2}COMANDO\*{0,2}\s*:\s*(.+)$/);
    if (!m) continue;
    const cmd = m[1].trim().replace(/^`+|`+$/g, '').trim();
    if (cmd) return cmd;
  }
  return null;
}

/**
 * Il referente nominato da un comando: il primo path di repository che il comando
 * cita (con almeno una `/`; può essere un file con o senza estensione oppure una
 * directory terminata da `/`). È la metà VERIFICABILE della scheda —
 * un nome si scrive, un referente si risolve.
 *
 * Il vincolo della `/` è lo stesso di `citedFiles()`, e per la stessa ragione: un
 * `package.json` nudo non individua un file in questo repo. Un comando che non
 * nomina nessun referente (`npm test`, `gh run list --branch main`) NON è
 * risolvibile: non dice su cosa si legge il verdetto. Puro.
 *
 * @param {string} command @returns {string|null}
 */
export function commandReferent(command) {
  const m = String(command || '').match(
    /(?:^|[\s`'":=(])((?:[\w.-]+\/)+[\w.-]+\/?)(?=$|[\s`'":,)])/i,
  );
  return m ? m[1] : null;
}

/**
 * La scheda dichiara una metrica GIA' al bersaglio (`prima=N atteso=N`)?
 *
 * È il terzo stato della D2: referente esistente e già verde → l'item non muove
 * niente, è irrobustimento travestito da lavoro. Si legge dal TESTO, solo dalla
 * riga `METRICA` della scheda, non eseguendo il comando: questo modulo non
 * esegue nulla.
 *
 * Solo numeri NUDI. `atteso=<6.17%` dichiara una soglia sotto cui scendere, non un
 * bersaglio raggiunto: leggerlo come «già verde» scarterebbe lavoro vero, e in
 * questo gate scartare a torto costa più che ammettere a torto (l'item demoto esce
 * dal tracciamento, l'item ammesso resta comunque da chiudere con una PR). Puro.
 *
 * @param {string} itemText @returns {boolean}
 */
export function metricAlreadyGreen(itemText) {
  const metricLine = acceptanceScopeText(itemText).split('\n').find((line) => METRIC_SHEET_START.test(line));
  const m = metricLine?.match(/prima\s*=\s*([^\s|]+)\s+atteso\s*=\s*([^\s|]+)/i);
  if (!m) return false;
  if (/[<>≤≥]/.test(m[1]) || /[<>≤≥]/.test(m[2])) return false;
  const a = Number.parseFloat(m[1].replace(/%$/, ''));
  const b = Number.parseFloat(m[2].replace(/%$/, ''));
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

/**
 * Seconda condizione di accettazione: la scheda con un `COMANDO` risolvibile.
 *
 * Perché SOSTITUISCE e non si somma (decisione del proprietario, D3 del 2026-09-07):
 * un `COMANDO` che nomina un referente prova più di un token backtickato — il token
 * è un proxy dell'azionabilità, il comando *è* l'azionabilità. Sommarli in
 * congiunzione farebbe pagare due volte la stessa prova e alzerebbe un tasso di
 * demozione già al 55%.
 *
 * NON è un allentamento di `isDistinctiveToken()`. Quel tentativo è stato misurato e
 * ritirato il 2026-09-06 — ammetteva +93 item di cui 32 su 45 portavano un token GIA'
 * presente nel file citato, cioè `detectAlreadyResolved()` avrebbe letto «fatto» su
 * lavoro pendente (classe #1647). Qui la soglia del token resta intatta: questo ramo
 * apre una strada DIVERSA, e non può produrre quella classe di falso positivo perché
 * non alimenta `citedTokens()` — un item ammesso di qui non ha alcun token prescritto
 * da confermare, quindi `detectAlreadyResolved()` resta `false` e l'aggregata NON si
 * auto-chiude su di lui. È la D2 letta al contrario, ed è l'effetto voluto: un item
 * che si chiude solo quando un referente esiste, per chiudersi ha bisogno di una PR.
 *
 * Per la stessa ragione qui non serve il guardrail che `ACCEPTANCE_CONDITION` mette
 * sulla regione `Suggested action`: la trappola che quel guardrail chiude è
 * l'AUTO-CHIUSURA su token dello status quo, e un item ammesso da questo ramo non è
 * auto-chiudibile per costruzione.
 *
 * Quello che questo ramo NON fa, deliberatamente: eseguire il comando. Il gate
 * verifica che il `COMANDO` ci sia e nomini un referente, mai che oggi fallisca —
 * eseguire una stringa derivata dal body di una PR dentro un job con `GH_TOKEN` in
 * scrittura è una decisione separata (D8), non una conseguenza di questa.
 */
export const COMMAND_CONDITION = Object.freeze({
  id: 'scheda-comando',
  describe: 'un `COMANDO` di scheda che nomina un referente (file/script/test)',
  /** @param {string} itemText @returns {boolean} */
  holds: (itemText) => {
    const s = String(itemText || '');
    const cmd = schedaCommand(s);
    if (!cmd || !commandReferent(cmd)) return false;
    return !metricAlreadyGreen(s);
  },
});

/**
 * True se l'item porta una condizione di accettazione falsificabile.
 *
 * DISGIUNZIONE, non congiunzione (D3). Le due condizioni sono strade alternative
 * verso la stessa prova, e questa funzione è l'UNICO punto in cui vivono: la usano
 * sia il gate in APERTURA (`scripts/ci/gate-minted-followups.mjs`) sia il predicato
 * in CHIUSURA (`aggregateCloseGate()` in `scripts/ci/reconcile-followups.mjs`).
 * Allargarla qui le allarga insieme, nello stesso commit e per costruzione — che è
 * esattamente il vincolo di #7587: un criterio più permissivo in apertura che in
 * chiusura è ciò che ha prodotto la coda immortale.
 */
export function hasFalsifiableAcceptance(itemText) {
  const s = String(itemText || '');
  return ACCEPTANCE_CONDITION.holds(s) || COMMAND_CONDITION.holds(s);
}

/**
 * Heading riconosciuti per gli item. Il primo ramo è il formato stabile dei bucket
 * giornalieri; il secondo mantiene la compatibilità con le follow-up già pubblicate.
 * H3 resta il formato canonico del contratto; gli ID FU stabili sono accettati anche
 * a H2 per leggere i bucket storici. Gli item numerati legacy restano limitati a H3.
 * I candidati devono essere heading completi a inizio riga e non protetti da quote/fence.
 */
const FOLLOWUP_ITEM_HEADING_LINE_RE = /^(#{2,3})\s+(?:(FU-\d{4}-\d{2}-\d{2}-\d{3})(?:\s*[—–-]\s*(.*?))?|(\d+)\.\s*(.*))\s*$/i;

// Alcuni body storici hanno serializzato il separatore fra due item come i
// caratteri letterali `\\n\\n`, invece di due newline Markdown. Accettarlo in
// modo generico trasformerebbe testo o codice in struttura; il caso sicuro è
// solo la sequenza immediatamente seguita da un heading FU stabile.
const ESCAPED_DAILY_ITEM_BOUNDARY_RE = /(?:\\n)+[ \t]*(?=#{2,3}\s+FU-\d{4}-\d{2}-\d{2}-\d{3}\b)/giu;
const ESCAPED_DAILY_ITEM_SUFFIX_RE = /(?:\\n)+[ \t]*$/u;

/** Rimuove il separatore serializzato dalla coda di un item già riconosciuto. */
export function stripEscapedDailyItemBoundary(value) {
  return String(value || '').replace(ESCAPED_DAILY_ITEM_SUFFIX_RE, '');
}

/**
 * Split Markdown into lines while marking fenced/quoted lines as protected.
 * Metadata and item headings are meaningful only on unprotected lines: a PR body
 * often embeds another Markdown document verbatim in `Original text`, and parsing
 * its headings/fields as live bucket data silently changes the item set.
 */
function markdownRecords(text) {
  const source = String(text || '');
  const records = [];
  let fence = null;
  let offset = 0;
  for (const line of source.split('\n')) {
    const start = offset;
    const end = start + line.length;
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    const quoted = /^\s*>/.test(line);
    const protectedLine = quoted || !!fence;
    records.push({ line, start, end, protected: protectedLine });
    if (fence) {
      if (!quoted && marker && marker[1][0] === fence.char
          && marker[1].length >= fence.length && /^\s*$/.test(marker[2])) {
        fence = null;
      }
    } else if (!quoted && marker) {
      fence = { char: marker[1][0], length: marker[1].length };
    }
    offset = end + 1;
  }
  Object.defineProperty(records, 'unterminatedFence', {
    value: !!fence,
    enumerable: false,
  });
  return records;
}

/**
 * Aggiunge record virtuali solo per heading FU stabili preceduti da `\\n`.
 * Gli offset restano quelli del body originale, così gli aggiornamenti di stato
 * continuano a sostituire il campo giusto senza riscrivere il resto dell'item.
 */
function itemHeadingRecords(text) {
  const records = markdownRecords(text);
  const expanded = [];
  for (const record of records) {
    expanded.push(record);
    if (record.protected) continue;
    const structuralLine = maskInlineCodeSpans(record.line);
    for (const boundary of record.line.matchAll(ESCAPED_DAILY_ITEM_BOUNDARY_RE)) {
      if (structuralLine[boundary.index] === ' ') continue;
      const offset = boundary.index + boundary[0].length;
      const line = record.line.slice(offset);
      if (!FOLLOWUP_ITEM_HEADING_LINE_RE.test(line)) continue;
      expanded.push({
        ...record,
        line,
        start: record.start + offset,
        serializedBoundary: true,
      });
    }
  }
  return expanded;
}

/** True when Markdown opens a fenced block and never closes it. */
export function hasUnterminatedMarkdownFence(text) {
  return markdownRecords(text).unterminatedFence === true;
}

/**
 * Read State fields only from real Markdown lines.  A quoted/fenced example is
 * evidence, not metadata; conversely two live State lines are ambiguous even
 * when they happen to carry the same value.  The latter must not be reduced to
 * "take the first one": a later writer could otherwise smuggle a conflicting
 * state past the queue/close gates.
 */
function fieldValuesOutsideMarkdownProtection(text, field) {
  const escaped = String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*-\\s+${escaped}\\s*:\\s*(.*?)\\s*$`, 'i');
  const values = [];
  for (const record of markdownRecords(text)) {
    if (record.protected) continue;
    const match = re.exec(record.line);
    if (match) values.push(match[1].trim());
  }
  return values;
}

/**
 * Read bucket-header fields in both forms emitted by the triage prompt:
 * `- Field: value` (canonical) and `Field: value` (legacy/Claude shorthand).
 * Item fields remain strict bullet fields; only the slice before the first item
 * may use the shorthand, so quoted/fenced content cannot become metadata.
 */
function headerFieldValuesOutsideMarkdownProtection(text, field) {
  const escaped = String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*(?:-\\s+)?${escaped}\\s*:\\s*(.*?)\\s*$`, 'i');
  const values = [];
  for (const record of markdownRecords(text)) {
    if (record.protected) continue;
    const match = re.exec(record.line);
    if (match) values.push(match[1].trim());
  }
  return values;
}

function stateFieldValuesOutsideMarkdownProtection(text) {
  return fieldValuesOutsideMarkdownProtection(text, 'State').map((value) => value.toLowerCase());
}

function itemStateFromText(text) {
  const values = stateFieldValuesOutsideMarkdownProtection(text);
  if (values.length !== 1) return null;
  return /^(open|in-progress|done|blocked)$/i.test(values[0]) ? values[0] : null;
}

function hasDuplicateItemState(text) {
  return stateFieldValuesOutsideMarkdownProtection(text).length > 1;
}

function itemFieldFromText(text, field) {
  return fieldValuesOutsideMarkdownProtection(text, field)[0] || '';
}

function replaceFirstUnprotectedField(text, field, value) {
  const escaped = String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(\\s*-\\s+${escaped}\\s*:\\s*)(.*?)\\s*$`, 'i');
  const source = String(text || '');
  for (const record of markdownRecords(source)) {
    if (record.protected) continue;
    const match = re.exec(record.line);
    if (!match) continue;
    const replacement = `${match[1]}${value}`;
    return `${source.slice(0, record.start)}${replacement}${source.slice(record.end)}`;
  }
  return null;
}

/**
 * Parse both legacy numbered items and stable `FU-YYYY-MM-DD-NNN` items.
 * `text` intentionally preserves the old split semantics: it starts immediately after
 * the heading, so existing acceptance/matcher callers and tests remain unchanged.
 *
 * @param {string} body
 * @returns {Array<{id:string|null, number:number|null, title:string, heading:string,
 *                  text:string, raw:string, state:string|null, targetRepository:string,
 *                  targetFile:string, acceptanceToken:string, suggestedAction:string}>}
 */
export function parseFollowupItems(body) {
  const source = String(body || '');
  const unterminatedFence = hasUnterminatedMarkdownFence(source);
  const matches = [];
  for (const record of itemHeadingRecords(source)) {
    if (record.protected) continue;
    const match = FOLLOWUP_ITEM_HEADING_LINE_RE.exec(record.line);
    // Only stable IDs widen to H2. A generic H2 numbered section is not a follow-up item.
    if (match && (match[1] === '###' || match[2])) {
      matches.push({
        ...match,
        index: record.start,
        serializedBoundary: record.serializedBoundary === true,
      });
    }
  }
  const parsed = matches.map((match, index) => {
    const heading = match[0];
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? source.length;
    // Legacy callers historically received the suffix immediately after `### N.`
    // (including its leading space). Stable headings own the short title, so their
    // text starts after the complete heading line.
    const contentStart = match[4]
      ? start + heading.indexOf('.') + 1
      : start + heading.length;
    const raw = source.slice(start, end);
    const itemText = source.slice(contentStart, end);
    const text = matches[index + 1]?.serializedBoundary
      ? stripEscapedDailyItemBoundary(itemText)
      : itemText;
    const id = match[2] || null;
    const number = match[4] ? Number(match[4]) : null;
    const title = (match[3] ?? match[5] ?? '').trim();
    return {
      id,
      number,
      title,
      heading,
      start,
      end,
      text,
      raw,
      state: itemStateFromText(text),
      targetRepository: itemFieldFromText(text, 'Target repository'),
      targetFile: itemFieldFromText(text, 'Target file'),
      acceptanceToken: itemFieldFromText(text, 'Acceptance token'),
      suggestedAction: itemFieldFromText(text, 'Suggested action'),
      stateConflict: hasDuplicateItemState(text),
    };
  });
  // A duplicate/conflicting live State makes the whole parse unusable.  Returning
  // no items is intentional: every caller already treats an empty parse as
  // unparsed/unsafe and therefore leaves the issue untouched (no queue/close or
  // destructive rewrite).  State examples inside quotes/fences are ignored by
  // `hasDuplicateItemState` and cannot poison a valid item.
  const result = parsed.some((item) => item.stateConflict) ? [] : parsed;
  // Keep the signal non-enumerable so existing callers/tests that compare the
  // parsed item records byte-for-byte retain the legacy shape. Lifecycle callers
  // can fail closed without rescanning or guessing whether the tail was fenced.
  Object.defineProperty(result, 'unterminatedFence', {
    value: unterminatedFence,
    enumerable: false,
  });
  return result;
}

/** Extract source PRs only from live `Sources` metadata of a daily bucket. */
export function dailyBucketSourcePrNumbers(body) {
  const numbers = [];
  for (const item of parseFollowupItems(body)) {
    for (const field of ['Sources', 'Source']) {
      for (const value of fieldValuesOutsideMarkdownProtection(item.text, field)) {
        for (const match of value.matchAll(/\bPR\s+#(\d+)\b/gi)) {
          const number = Number(match[1]);
          if (Number.isInteger(number) && number > 0) numbers.push(number);
        }
      }
    }
  }
  return [...new Set(numbers)];
}

function sourceValuesFromText(text) {
  const values = [];
  let fence = null;
  for (const line of String(text || '').split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char
          && marker[1].length >= fence.length && /^\s*$/.test(marker[2])) {
        fence = null;
      }
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    const match = /^\s*-\s+Sources?\s*:\s*(.*?)\s*$/i.exec(line);
    if (!match) continue;
    values.push(...match[1].split(/\s*;\s*/).map((value) => value.trim()).filter(Boolean));
  }
  return values;
}

function withMergedSources(text, sources) {
  const source = String(text || '');
  const merged = [...new Set((sources || []).map((value) => String(value).trim()).filter(Boolean))];
  if (!merged.length) return source;
  const lines = source.split('\n');
  let fence = null;
  let replaced = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char
          && marker[1].length >= fence.length && /^\s*$/.test(marker[2])) {
        fence = null;
      }
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    const match = /^(\s*-\s+Sources?\s*:\s*).*$/i.exec(line);
    if (!match) continue;
    lines[index] = `${match[1]}${merged.join('; ')}`;
    replaced = true;
    break;
  }
  if (!replaced) {
    const trimmed = source.replace(/\s+$/, '');
    return `${trimmed}${trimmed ? '\n' : ''}- Sources: ${merged.join('; ')}\n`;
  }
  return lines.join('\n');
}

/** Fingerprint one parsed item, or null when the item lacks a usable identity. */
export function dailyItemFingerprint(item, bucketTargetRepository = '') {
  const text = typeof item === 'string' ? item : item?.text || item?.raw || '';
  const declaredRepositories = fieldValuesOutsideMarkdownProtection(text, 'Target repository');
  if (declaredRepositories.length > 1) return null;
  const declaredRepository = String(
    declaredRepositories.length
      ? declaredRepositories[0]
      : (typeof item === 'object' && item?.targetRepository) || '',
  ).trim();
  const bucketRepository = String(bucketTargetRepository || '').trim();
  if (bucketRepository && declaredRepository
      && normalizeRepositoryPart(bucketRepository) !== normalizeRepositoryPart(declaredRepository)) return null;
  // A bucket-level repository is authoritative. An item field may confirm it, but
  // must never override it and move a fingerprint into another repository.
  const targetRepository = bucketRepository || declaredRepository;
  const targetFile = String(
    (typeof item === 'object' && item?.targetFile) || itemFieldFromText(text, 'Target file'),
  ).trim();
  const acceptanceToken = String(
    (typeof item === 'object' && item?.acceptanceToken) || itemFieldFromText(text, 'Acceptance token'),
  ).trim();
  const suggestedAction = String(
    (typeof item === 'object' && item?.suggestedAction) || itemFieldFromText(text, 'Suggested action'),
  ).trim();
  if (!targetRepository || !targetFile || (!acceptanceToken && !suggestedAction)) return null;
  return followupFingerprint({ targetRepository, targetFile, acceptanceToken, suggestedAction });
}

/** Merge source provenance when two item records share the same fingerprint. */
export function mergeDailyItemSources(primary, duplicate) {
  const first = primary || {};
  const second = duplicate || {};
  const sources = [...new Set([
    ...sourceValuesFromText(first.text || first.raw || ''),
    ...sourceValuesFromText(second.text || second.raw || ''),
  ])];
  if (!sources.length) return first;
  return {
    ...first,
    text: withMergedSources(first.text || '', sources),
    raw: withMergedSources(first.raw || first.text || '', sources),
    sources: sources.join('; '),
  };
}

/**
 * Deduplicate parsed daily items in production.  Items with no complete
 * fingerprint are retained: the caller must let the acceptance/state gates deal
 * with them rather than silently dropping work on an incomplete record.
 *
 * In ogni record di `duplicates`, `kept` è il superstite AL MOMENTO di
 * quell'accorpamento, non quello finale: con tre o più gemelli un `done` arrivato
 * dopo può sostituirlo. Il superstite finale si legge in `items`.
 */
export function dedupeDailyItems(items, bucketTargetRepository = '') {
  const unique = [];
  const duplicates = [];
  const byFingerprint = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const fingerprint = dailyItemFingerprint(item, bucketTargetRepository);
    if (!fingerprint || !byFingerprint.has(fingerprint)) {
      if (fingerprint) byFingerprint.set(fingerprint, unique.length);
      unique.push(item);
      continue;
    }
    const index = byFingerprint.get(fingerprint);
    const kept = unique[index];
    // Stati diversi: vince il `done`. Scartarlo a favore del gemello `open`
    // cancellerebbe il registro del lavoro fatto e riaprirebbe l'item. Il `done`
    // resta al SUO posto nell'ordine sorgente, col suo ID stabile.
    if (item?.state === 'done' && kept?.state !== 'done') {
      const survivor = mergeDailyItemSources(item, kept);
      unique[index] = null;
      byFingerprint.set(fingerprint, unique.length);
      unique.push(survivor);
      duplicates.push({ item: kept, fingerprint, kept: survivor });
      continue;
    }
    unique[index] = mergeDailyItemSources(kept, item);
    duplicates.push({ item, fingerprint, kept: unique[index] });
  }
  return { items: unique.filter(Boolean), duplicates };
}

/**
 * Spezza il corpo di una follow-up nei suoi item (`### 1.`, `### 2.`, … oppure
 * `### FU-YYYY-MM-DD-NNN — ...`). Ritorna `[]` se il corpo non ha struttura.
 */
export function splitFollowupItems(body) {
  return parseFollowupItems(body).map((item) => item.text);
}

/** True when every parsed item has a unique stable FU identifier. */
export function hasStableItemIds(body) {
  const items = parseFollowupItems(body);
  const ids = items.map((item) => item.id);
  return ids.length > 0 && ids.every((id) => FOLLOWUP_ITEM_ID_SINGLE_RE.test(String(id)))
    && new Set(ids).size === ids.length;
}

/** Return the daily key embedded in one stable item ID, or null when malformed. */
export function followupItemDailyKey(itemId) {
  const match = /^FU-(\d{4}-\d{2}-\d{2})-\d{3}$/i.exec(String(itemId || '').trim());
  return match ? match[1] : null;
}

/** Return the bucket's declared daily key from its unprotected header metadata. */
export function dailyKeyFromBucketBody(body) {
  const source = String(body || '');
  const firstItem = parseFollowupItems(source)[0];
  const head = source.slice(0, firstItem?.start ?? source.length);
  const values = headerFieldValuesOutsideMarkdownProtection(head, 'Daily key');
  const keys = values
    .map((value) => /^(\d{4}-\d{2}-\d{2})\b/.exec(value)?.[1] || null)
    .filter(Boolean);
  if (keys.length === 1 && values.length === 1) return keys[0];
  if (values.length) return null;

  // The prompt has historically required the stable date in every item ID but
  // did not always print a separate `Daily key` header.  Recover that form only
  // when every parsed item carries one valid, identical date; mixed/malformed
  // IDs remain fail-closed.
  const itemKeys = parseFollowupItems(source).map((item) => followupItemDailyKey(item.id));
  const uniqueKeys = [...new Set(itemKeys)];
  return itemKeys.length > 0 && itemKeys.every(Boolean) && uniqueKeys.length === 1
    ? uniqueKeys[0]
    : null;
}

/** Remove only a complete Markdown inline-code delimiter from a repository field. */
export function normalizeRepositoryFieldValue(value) {
  const source = String(value ?? '').trim();
  const codeSpan = /^(`+)([^`\r\n]+)\1$/u.exec(source);
  return codeSpan ? codeSpan[2] : source;
}

function normalizeRepositoryPart(value) {
  return normalizeRepositoryFieldValue(value).toLowerCase();
}

/** Return the single live bucket-level Target repository field, or null. */
export function dailyBucketTargetRepository(body) {
  const source = String(body || '');
  const firstItem = parseFollowupItems(source)[0];
  const head = source.slice(0, firstItem?.start ?? source.length);
  const values = headerFieldValuesOutsideMarkdownProtection(head, 'Target repository');
  if (values.length === 1) return normalizeRepositoryFieldValue(values[0]);
  if (values.length) return null;

  // A bucket without a header is still safe to inspect when every item declares
  // exactly one same target repository.  Never infer an owner from only a subset
  // of items: that would let a mixed bucket cross the site/corpus boundary.
  const itemRepositories = parseFollowupItems(source).map((item) => {
    const declared = fieldValuesOutsideMarkdownProtection(item.text, 'Target repository');
    return declared.length === 1 ? normalizeRepositoryFieldValue(declared[0]) : null;
  });
  const normalized = [...new Set(itemRepositories.filter(Boolean).map(normalizeRepositoryPart))];
  if (!itemRepositories.length || itemRepositories.some((value) => !value) || normalized.length !== 1) return null;
  return itemRepositories[0];
}

/** Require title/header/item repository declarations to agree when present. */
export function hasDailyBucketRepositoryConsistency(body, expectedRepository = '') {
  const items = parseFollowupItems(body);
  const headerRepository = dailyBucketTargetRepository(body);
  const expected = String(expectedRepository || '').trim();
  if (!items.length || !headerRepository
      || (expected && normalizeRepositoryPart(headerRepository) !== normalizeRepositoryPart(expected))) {
    return false;
  }
  return items.every((item) => {
    const values = fieldValuesOutsideMarkdownProtection(item.text, 'Target repository');
    return values.length <= 1 && (!values.length
      || normalizeRepositoryPart(values[0]) === normalizeRepositoryPart(headerRepository));
  });
}

/** Require unique stable IDs whose date is exactly the bucket's daily key. */
export function hasStableItemIdsForDailyKey(bodyOrItems, dailyKey) {
  const key = String(dailyKey || '').trim();
  const items = Array.isArray(bodyOrItems) ? bodyOrItems : parseFollowupItems(bodyOrItems);
  const ids = items.map((item) => typeof item === 'string' ? item : item?.id);
  return /^\d{4}-\d{2}-\d{2}$/.test(key)
    && ids.length > 0
    && ids.every((id) => FOLLOWUP_ITEM_ID_SINGLE_RE.test(String(id || ''))
      && followupItemDailyKey(id) === key)
    && new Set(ids.map((id) => String(id).toUpperCase())).size === ids.length;
}

/** Return the bucket-level collecting/sealed state, or null for malformed bodies. */
export function bucketState(body) {
  const source = String(body || '');
  const firstItem = parseFollowupItems(source)[0];
  // The bucket state belongs to the Batch header. Do not mistake a quoted
  // `- State: collecting` inside an item's Original text/code fence for it.
  const head = source.slice(0, firstItem?.start ?? source.length);
  const values = headerFieldValuesOutsideMarkdownProtection(head, 'State').map((value) => value.toLowerCase());
  if (values.length !== 1 || !/^(collecting|sealed)$/i.test(values[0])) return null;
  return values[0].toLowerCase();
}

/** The first stable item explicitly waiting for a fixer. */
export function selectFirstOpenItem(body) {
  return parseFollowupItems(body).find((item) => item.id && item.state === 'open') || null;
}

/**
 * Validate the frozen scope used by issue-fix before classifying a daily
 * bucket as terminal. A missing/ambiguous item is not evidence that the
 * bucket is complete: only a structurally valid sealed bucket with no open or
 * in-progress item is terminal.
 */
export function dailyBucketScopeDecision(title, body) {
  const info = dailyBucketInfo(title || '');
  if (!info) return { isDaily: false, valid: true, terminal: false, reason: null, item: null };
  const source = String(body || '');
  const invalid = (reason) => ({ isDaily: true, valid: false, terminal: false, reason, item: null });
  if (hasUnterminatedMarkdownFence(source)) return invalid('unterminated-markdown-fence');
  if (bucketState(source) !== 'sealed') return invalid('bucket-not-sealed');
  if (dailyKeyFromBucketBody(source) !== info.dailyKey) return invalid('mismatched-daily-key');
  if (!hasDailyBucketRepositoryConsistency(source, info.targetRepository)) {
    return invalid('mismatched-target-repository');
  }

  const items = parseFollowupItems(source);
  if (items.length !== info.itemCount) return invalid('mismatched-item-count');
  if (!hasStableItemIds(source)) return invalid('missing-stable-item-id');
  if (!hasStableItemIdsForDailyKey(items, info.dailyKey)) return invalid('mismatched-stable-item-id');
  if (items.some((item) => !['open', 'in-progress', 'done', 'blocked'].includes(item.state))) {
    return invalid('invalid-item-state');
  }

  const item = items.find((entry) => entry.state === 'open') || null;
  if (item) return { isDaily: true, valid: true, terminal: false, reason: null, item };
  if (items.some((entry) => entry.state === 'in-progress')) {
    return { isDaily: true, valid: true, terminal: false, reason: 'item-in-progress', item: null };
  }
  return { isDaily: true, valid: true, terminal: true, reason: 'no-open-item', item: null };
}

/** Replace one stable item's state without touching neighboring body text. */
export function updateFollowupItemState(body, itemId, state) {
  const wanted = String(itemId || '').toUpperCase();
  if (!FOLLOWUP_ITEM_ID_SINGLE_RE.test(wanted) || !/^(open|in-progress|done|blocked)$/i.test(String(state || ''))) return null;
  const source = String(body || '');
  const item = parseFollowupItems(source).find((candidate) => candidate.id?.toUpperCase() === wanted);
  if (!item || !item.state) return null;
  const next = String(state).toLowerCase();
  const updatedRaw = replaceFirstUnprotectedField(item.raw, 'State', next);
  if (!updatedRaw) return null;
  return `${source.slice(0, item.start)}${updatedRaw}${source.slice(item.end)}`;
}

/** Extract the item ID from a PR marker such as `Follow-up item: FU-...`. */
export function followupItemMarkers(text) {
  const out = [];
  const seen = new Set();
  const source = String(text || '');
  const markerRe = /Follow-up\s+item\s*:\s*(FU-\d{4}-\d{2}-\d{2}-\d{3})\b/gi;
  for (const match of source.matchAll(markerRe)) {
    const id = match[1].toUpperCase();
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Explicit cross-reference signal: is this issue declared resolved by a MERGED PR?
 *
 * Orthogonal to the token matcher (which reads file CONTENT). Here the signal is a human/
 * agent DECLARATION: a merged PR whose title/body names this issue on a line that also
 * carries a closing/supersede keyword (`Closes`/`Fixes`/`Resolves`/`Supersedes #N`). This
 * catches two done-but-open classes the verbatim-token matcher structurally cannot:
 *   1. The multi-issue `Closes #a #b #c` gotcha (AGENTS.md): GitHub auto-closes ONLY the
 *      first issue after a closing keyword, so `#b`/`#c` stay OPEN despite being declared
 *      done in the merged PR (PR #1320: 9 issues on one line → 8 left open, manual cleanup).
 *   2. `Supersedes #N` — deliberately non-auto-closing by GitHub, but an explicit "this PR
 *      makes the issue moot" declaration.
 *
 * SAFE / bias-to-PROCEED: this is an EXPLICIT author declaration, not a content heuristic —
 * far stronger than a coincidental token hit, and the caller still only short-circuits to an
 * advisory `maybe-resolved` (never auto-closes; human confirms). A merged PR is required
 * (a closed-unmerged PR's `Closes` is void). The `#N(?!\d)` guard prevents `#2035` matching
 * `#20350`; requiring a keyword on the SAME line avoids bare `Related: #N` mentions.
 *
 * Pure: the caller injects the merged-PR list (the gate fetches it via `gh pr list`).
 *
 * @param {number|string} issueNumber
 * @param {Array<{number?: number, title?: string, body?: string}>} mergedPrs
 * @returns {number|null}  the declaring PR number, or null
 */
// Match a closing keyword IMMEDIATELY followed by a run of issue refs separated
// ONLY by separators (whitespace / comma / `&` / "and") — the multi-issue
// `Closes #a #b #c` (and `Closes #a, #b and #c`) shape. Requiring the ref to be
// part of that unbroken keyword-anchored list (not merely on the same line)
// rejects `Fixes #8 and touches #N`: the word "touches" breaks the run, so #N
// is NOT in the closing list (reviewer adversarial #1/#2 — a same-line match
// would have false-flagged it and dropped a legit agent:fix). Single source of
// truth: `closedIssueRefs` (the grandchild-suppression gate) and `closingMergedPr`
// (the already-resolved gate) MUST agree byte-for-byte on what a "closing ref" is
// (AGENTS.md #6 — a regex duplicated literally in ≥2 files → ONE shared module).
//
// Italian closure declarations (issue #567): this repo's own PR bodies state
// closure in Italian prose ("Chiude anche la issue #402", PR #418) — a form
// GitHub itself never honors (see scripts/lib/pr-body-closes-check.mjs, which
// flags exactly that as an ineffective keyword and tells the author to write
// `Closes #N` instead), but which IS a real, unambiguous author declaration
// this gate must read. `chiud[eo]`/`risolv[eo]`/`super[ae]` cover the
// present-tense forms observed in the corpus (chiude/chiudo, risolve/risolvo,
// supera); `IT_BRIDGE` absorbs the optional filler words ("anche", "la"/"le",
// "issue") Italian prose puts between the verb and the `#N`, bounded to that
// fixed word list so a real sentence boundary still breaks the run exactly
// like the English case above.
const IT_BRIDGE = '(?:anche[ \\t]+)?(?:l[ae][ \\t]+)?(?:issue[ \\t]+)?';
const CLOSE_KW_LIST = new RegExp(
  `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|supersede[sd]?|chiud[eo]|risolv[eo]|super[ae])\\b[ \\t]*:?[ \\t]*${IT_BRIDGE}((?:#\\d+(?:[ \\t,&]+(?:and[ \\t]+)?)?)+)`,
  'ig',
);

/**
 * Every issue number declared closed/superseded by a closing-keyword list in `text`
 * (PR title+body). Returns a deduped array of positive integers (the `#` numbers in
 * each keyword-anchored run). Empty array on non-string / no match.
 *
 * Backs `closingMergedPr` (the already-resolved gate's explicit cross-ref signal).
 * NB: deliberately NOT used by the post-merge-followup grandchild-suppression gate —
 * that gate anchors on the fixer BRANCH (`fix/issue-<N>`), not the body, because any
 * "closes #N" in prose (even describing another PR) false-positives here and would skip
 * a real organic PR's triage (regression seen on PR #2214). Pure — no I/O.
 *
 * @param {string} text  PR title + body (or any prose)
 * @returns {number[]}   deduped closed-issue numbers, in first-seen order
 */
export function closedIssueRefs(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(CLOSE_KW_LIST)) {
    for (const ref of (m[1] || '').match(/#\d+/g) || []) {
      const n = Number(ref.slice(1));
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) { seen.add(n); out.push(n); }
    }
  }
  return out;
}

export function closingMergedPr(issueNumber, mergedPrs) {
  const n = Number(issueNumber);
  if (!Number.isInteger(n) || n <= 0 || !Array.isArray(mergedPrs)) return null;
  // The exact `#${n}` string compare also makes the `#2035` vs `#20350` guard fall
  // out for free (closedIssueRefs returns parsed integers, compared exactly).
  for (const pr of mergedPrs) {
    const refs = closedIssueRefs(`${pr?.title || ''}\n${pr?.body || ''}`);
    if (refs.includes(n)) return pr?.number ?? null;
  }
  return null;
}

/**
 * Core resolution check: does the cited file's CURRENT content already contain the
 * prescribed fix? Pure — the caller injects file access.
 *
 * SHORT-CIRCUIT BAR (deliberately high — a false short-circuit drops a REAL bug, far
 * worse than a wasted run):
 *   1. There is at least one distinctive cited token (code-punctuation-carrying — a bare
 *      field name like `previousSlugs` no longer qualifies); AND
 *   2. EVERY token in the selected prescribed set is present in a cited file. Stable daily
 *      items use their explicit `Acceptance token`; legacy bodies use every distinctive
 *      token from `Suggested action`. Requiring ALL of them — not merely *some* token, and not just the
 *      heuristic "most-specific" one — means a single coincidental field-name hit can
 *      never alone flip `resolved` to true; the whole prescribed shape must be on main.
 *      (This is a strict superset of "most-specific token present", and unlike that test
 *      it is not sensitive to any token-scoring heuristic.)
 * Anything weaker/partial/ambiguous → `resolved=false` → the caller PROCEEDS (runs the
 * fixer). The worst outcome — dropping a still-pending fix — is structurally excluded.
 *
 * TOTAL / DEFENSIVE: any malformed body or resolver fault is swallowed and reported as
 * `resolved=false` (proceed), so a throw can NEVER strand an issue (the issue-fix
 * pre-flight has no continue-on-error; a throw there would skip the `agent:fix` removal
 * AND the fixer → labeled-but-undispatched). Never throws.
 *
 * @param {string} body                              issue body markdown
 * @param {object} io
 * @param {(path: string) => boolean} io.fileExists  true if the path resolves
 * @param {(path: string) => (string|null)} io.readFile  current file content, or null
 * @param {{acceptanceToken?: string}} [options] explicit stable-item acceptance token;
 *        when present it replaces the legacy Suggested-action token set
 * @returns {{ resolved: boolean, evidence: Array<{file:string, tok:string}>,
 *             files: string[], tokens: string[] }}
 */
export function detectAlreadyResolved(body, io, options = {}) {
  const empty = { resolved: false, evidence: [], files: [], tokens: [] };
  try {
    const fileExists = io && typeof io.fileExists === 'function' ? io.fileExists : () => false;
    const readFile = io && typeof io.readFile === 'function' ? io.readFile : () => null;
    const bodyText = typeof body === 'string' ? body : '';
    const files = citedFiles(bodyText, fileExists);
    // A sheet-only item is accepted through `COMMAND_CONDITION`, not through a
    // prescribed token. Keep it out of the token-resolution path entirely, while
    // preserving the free-form issue fallback for bodies with no sheet at all.
    const sheetOnly = COMMAND_CONDITION.holds(bodyText) && !ACCEPTANCE_CONDITION.holds(bodyText);
    const acceptanceToken = normalizeAcceptanceToken(options?.acceptanceToken);
    const tokens = acceptanceToken
      ? (isDistinctiveToken(acceptanceToken) ? [acceptanceToken] : [])
      : (sheetOnly ? [] : citedTokens(bodyText));
    const evidence = [];
    if (files.length && tokens.length) {
      const cache = new Map();
      for (const file of files) {
        if (!cache.has(file)) cache.set(file, readFile(file));
        const content = cache.get(file);
        if (typeof content !== 'string') continue;
        for (const tok of tokens) {
          const matched = acceptanceToken
            ? codeTokenMatches(content, tok)
            : content.includes(tok);
          if (matched) evidence.push({ file, tok });
        }
      }
    }
    // Bar: EVERY distinctive prescribed token must be matched (high bar — a coincidental
    // single field-name hit can never short-circuit and drop a real fix).
    const matched = new Set(evidence.map((e) => e.tok));
    const resolved = tokens.length > 0 && tokens.every((t) => matched.has(t));
    return { resolved, evidence, files, tokens };
  } catch {
    // Malformed body / faulty resolver → proceed-safe. Never strand the issue.
    return empty;
  }
}
