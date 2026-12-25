/**
 * Which slug of an ordered list a text contains.
 *
 * The orphan URLs of a build leg (about 490,000) were each compared with
 * thousands of companies and Swiss places, one by one. A slug has a dozen
 * words: looking up its own parts in a map asks far fewer questions, and the
 * position in the list still decides between two slugs that both match.
 */
export class SlugPartIndex {
  /** Ascending positions of each slug: a list may hold one slug twice. */
  private readonly positions = new Map<string, number[]>();
  private longest = 0;

  constructor(slugs: Iterable<string>) {
    let position = 0;
    for (const slug of slugs) {
      const known = this.positions.get(slug);
      if (known) known.push(position);
      else this.positions.set(slug, [position]);
      this.longest = Math.max(this.longest, slug.length);
      position++;
    }
  }

  /** Position of the first slug with `(?:^|-)slug(?:-|$)` in `text`, or -1. */
  firstBounded(text: string, from = 0): number {
    return this.firstPart([0, ...afterHyphens(text)], [...hyphens(text), text.length], text, from);
  }

  /** Position of the first slug, at `from` or later, with `text.includes('-' + slug + '-')`, or -1. */
  firstInside(text: string, from = 0): number {
    return this.firstPart(afterHyphens(text), hyphens(text), text, from);
  }

  /** Position of the first slug, at `from` or later, with `text.endsWith(slug)`, or -1. */
  firstSuffix(text: string, from = 0): number {
    let first = -1;
    for (let start = Math.max(0, text.length - this.longest); start <= text.length; start++) {
      first = earlier(first, this.positionFrom(text.slice(start), from));
    }
    return first;
  }

  private firstPart(starts: readonly number[], ends: readonly number[], text: string, from: number): number {
    let first = -1;
    for (const start of starts) {
      for (const end of ends) {
        if (end < start) continue;
        if (end - start > this.longest) break;
        first = earlier(first, this.positionFrom(text.slice(start, end), from));
      }
    }
    return first;
  }

  private positionFrom(slug: string, from: number): number {
    return this.positions.get(slug)?.find((position) => position >= from) ?? -1;
  }
}

const earlier = (a: number, b: number): number => (a < 0 ? b : b < 0 ? a : Math.min(a, b));

/** Ascending. */
function hyphens(text: string): number[] {
  const at: number[] = [];
  for (let i = text.indexOf('-'); i >= 0; i = text.indexOf('-', i + 1)) at.push(i);
  return at;
}

const afterHyphens = (text: string): number[] => hyphens(text).map((i) => i + 1);
