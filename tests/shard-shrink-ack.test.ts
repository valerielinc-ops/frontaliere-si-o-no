// Pinned shrink acknowledgements (issues #5220 / #5221 / #5222).
//
// The shrink guard in push-section-shard.sh refuses a push that would drop a
// section shard by >50% of its file count. It is self-perpetuating by design:
// the refused push never advances .shard-filecount, so the next deploy re-trips
// on the same numbers. giura fr/en/de sat in exactly that loop while the shard
// kept serving 2056 job pages built on a fabricated locality (PR #5172).
//
// The existing escape hatch, SHARD_SHRINK_GUARD_OVERRIDE_<SECTION>_<LOCALE>=true,
// is unpinned: it keeps the guard off for every later run too. These tests pin
// the ack mechanism to the ONE property that makes it safe — it must stop
// applying the moment the acknowledged push lands — and to the negative cases,
// because a rule that only ever says yes is not a guard.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkShrinkAck, DEFAULT_ACKS_PATH } from '../scripts/lib/shrink-ack-check.mjs';
import { buildFailureIssue } from '../scripts/ci/report-shard-push-failure.mjs';

const SHIPPED = JSON.parse(readFileSync(DEFAULT_ACKS_PATH, 'utf8'));
const CLI = resolve('scripts/lib/shrink-ack-check.mjs');

/** Run the CLI; returns the exit code (0 = acknowledged) and its stdout. */
function runCli(args: string[], acksPath = DEFAULT_ACKS_PATH) {
  try {
    const out = execFileSync('node', [CLI, ...args, '--acks', acksPath], { encoding: 'utf8' });
    return { code: 0, out };
  } catch (err: any) {
    return { code: err.status as number, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

describe('checkShrinkAck — the acknowledged transition', () => {
  it('accepts the exact reviewed transition (giura/fr 4948 -> 1259)', () => {
    const r = checkShrinkAck({ section: 'giura', locale: 'fr', prev: 4948, next: 1259, acks: SHIPPED });
    expect(r.acknowledged).toBe(true);
  });

  it('accepts en and de, the same correction on their own baselines', () => {
    expect(checkShrinkAck({ section: 'giura', locale: 'en', prev: 4835, next: 1203, acks: SHIPPED }).acknowledged).toBe(true);
    expect(checkShrinkAck({ section: 'giura', locale: 'de', prev: 4737, next: 1125, acks: SHIPPED }).acknowledged).toBe(true);
  });
});

describe('checkShrinkAck — intentional IT transitions from PR #15036', () => {
  const transitions = [
    ['appenzello', 9707, 3210],
    ['friburgo', 23857, 10760],
    ['giura', 6702, 1507],
    ['svitto', 15786, 6171],
    ['zugo', 20582, 9385],
    ['sciaffusa', 16085, 5947],
    ['neuchatel', 10426, 3369],
    ['obvaldo', 9584, 2868],
    ['nidvaldo', 8752, 2627],
    ['uri', 7976, 2005],
    ['glarona', 5902, 1225],
    ['vallese', 26966, 12382],
  ] as const;

  it.each(transitions)('accepts the measured %s-it transition (%s -> %s)', (section, prev, next) => {
    expect(checkShrinkAck({ section, locale: 'it', prev, next, acks: SHIPPED }).acknowledged).toBe(true);
  });
});

// If the mechanism were wrong, every one of these would go green — which is the
// whole failure mode being guarded against.
describe('checkShrinkAck — negative controls', () => {
  it('SELF-EXPIRES: once the acknowledged push lands and the baseline moves, it no longer applies', () => {
    // The very next deploy after the ack is consumed: prev is now 1259, not 4948.
    // A collapse from there must be refused even though giura/fr HAS an entry.
    const r = checkShrinkAck({ section: 'giura', locale: 'fr', prev: 1259, next: 40, acks: SHIPPED });
    expect(r.acknowledged).toBe(false);
    expect(r.reason).toMatch(/pinned to from=4948/);
  });

  it('refuses a drop deeper than the one reviewed, on the SAME baseline', () => {
    // prev matches, so the pin alone would wave this through — the floor is what
    // catches a build that emitted almost nothing.
    const r = checkShrinkAck({ section: 'giura', locale: 'fr', prev: 4948, next: 12, acks: SHIPPED });
    expect(r.acknowledged).toBe(false);
    expect(r.reason).toMatch(/below the acknowledged floor/);
  });

  it('refuses a section with no acknowledgement at all', () => {
    expect(SHIPPED['never-acknowledged']).toBeUndefined();
    expect(checkShrinkAck({ section: 'never-acknowledged', locale: 'fr', prev: 353163, next: 10, acks: SHIPPED }).acknowledged).toBe(false);
  });

  it('refuses a locale that was never acknowledged (vallese/fr)', () => {
    // This issue acknowledges vallese-it only. Its sibling locale must not
    // inherit the pin, even when it has the same old baseline.
    expect(SHIPPED.vallese.it).toBeDefined();
    expect(SHIPPED.vallese.fr).toBeUndefined();
    expect(checkShrinkAck({ section: 'vallese', locale: 'fr', prev: 26966, next: 10, acks: SHIPPED }).acknowledged).toBe(false);
  });

  it('refuses non-integer counts rather than coercing them', () => {
    expect(checkShrinkAck({ section: 'giura', locale: 'fr', prev: NaN, next: 1259, acks: SHIPPED }).acknowledged).toBe(false);
    expect(checkShrinkAck({ section: 'giura', locale: 'fr', prev: 4948, next: NaN, acks: SHIPPED }).acknowledged).toBe(false);
  });

  it('refuses an entry missing its floor instead of treating it as unbounded', () => {
    const acks = { s: { l: { from: 100 } } };
    expect(checkShrinkAck({ section: 's', locale: 'l', prev: 100, next: 1, acks }).acknowledged).toBe(false);
  });
});

// ticino en/de/fr: the build stops writing the legacy-TI copies of non-TI jobs
// (~373k expired + ~31k active per locale), a ~57% drop. The shard grows ~18k
// files per deploy and deploys several times a day, so the ack is a BAND.
describe('checkShrinkAck — self-expiring band (ticino en/de/fr)', () => {
  it.each(['en', 'de', 'fr'])('accepts the measured %s transition and its growth before merge', (locale) => {
    expect(checkShrinkAck({ section: 'ticino', locale, prev: 712136, next: 305000, acks: SHIPPED }).acknowledged).toBe(true);
    expect(checkShrinkAck({ section: 'ticino', locale, prev: 790000, next: 330000, acks: SHIPPED }).acknowledged).toBe(true);
  });

  it('SELF-EXPIRES: the count the acknowledged push leaves behind is outside the band', () => {
    // After landing, prev is ~305k: a further collapse must be refused.
    const r = checkShrinkAck({ section: 'ticino', locale: 'fr', prev: 305000, next: 100000, acks: SHIPPED });
    expect(r.acknowledged).toBe(false);
    expect(r.reason).toMatch(/pinned to from=650000\.\.900000/);
  });

  it('still refuses a drop below the floor inside the band', () => {
    const r = checkShrinkAck({ section: 'ticino', locale: 'fr', prev: 712136, next: 40000, acks: SHIPPED });
    expect(r.acknowledged).toBe(false);
    expect(r.reason).toMatch(/below the acknowledged floor/);
  });

  it('does not extend to the IT shard, which this change does not shrink', () => {
    expect(SHIPPED.ticino.it).toBeUndefined();
    expect(checkShrinkAck({ section: 'ticino', locale: 'it', prev: 700000, next: 300000, acks: SHIPPED }).acknowledged).toBe(false);
  });

  it('refuses a band too wide to self-expire, or malformed', () => {
    const wide = { s: { l: { from: 100, from_max: 201, min_new: 10 } } };
    expect(checkShrinkAck({ section: 's', locale: 'l', prev: 150, next: 50, acks: wide }).acknowledged).toBe(false);
    const inverted = { s: { l: { from: 200, from_max: 100, min_new: 10 } } };
    expect(checkShrinkAck({ section: 's', locale: 'l', prev: 150, next: 50, acks: inverted }).acknowledged).toBe(false);
  });

  it('every shipped band satisfies from <= from_max <= 2*from', () => {
    for (const [section, locales] of Object.entries(SHIPPED)) {
      if (section.startsWith('_')) continue;
      for (const ack of Object.values(locales as Record<string, { from: number; from_max?: number; min_new: number }>)) {
        if (ack.from_max === undefined) continue;
        expect(ack.from_max).toBeGreaterThanOrEqual(ack.from);
        expect(ack.from_max).toBeLessThanOrEqual(2 * ack.from);
        expect(ack.min_new).toBeLessThan(ack.from);
      }
    }
  });
});

describe('shrink-ack-check CLI — exit codes are the shell contract', () => {
  it('exits 0 on the acknowledged transition and 1 otherwise', () => {
    expect(runCli(['--section', 'giura', '--locale', 'fr', '--prev', '4948', '--new', '1259']).code).toBe(0);
    expect(runCli(['--section', 'giura', '--locale', 'fr', '--prev', '1259', '--new', '40']).code).toBe(1);
  });

  it('fails CLOSED on an unreadable or malformed acks file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acks-'));
    const bad = join(dir, 'broken.json');
    writeFileSync(bad, '{ not json');
    expect(runCli(['--section', 'giura', '--locale', 'fr', '--prev', '4948', '--new', '1259'], bad).code).toBe(1);
    expect(runCli(['--section', 'giura', '--locale', 'fr', '--prev', '4948', '--new', '1259'], join(dir, 'absent.json')).code).toBe(1);
  });
});

// The flat `<slug>.html` twins leave de/jobs-in-*: about half of the files.
describe('checkShrinkAck — flat twins removed from de/jobs-in-*', () => {
  it('accepts the measured transition and expires after it', () => {
    expect(checkShrinkAck({ section: 'zurigo', locale: 'de', prev: 798810, next: 398000, acks: SHIPPED }).acknowledged).toBe(true);
    expect(checkShrinkAck({ section: 'zurigo', locale: 'de', prev: 398000, next: 190000, acks: SHIPPED }).acknowledged).toBe(false);
  });

  it('refuses a deeper collapse', () => {
    expect(checkShrinkAck({ section: 'zurigo', locale: 'de', prev: 798810, next: 100000, acks: SHIPPED }).acknowledged).toBe(false);
  });
});

describe('push-locale-shard.sh — wiring', () => {
  const script = readFileSync(resolve('scripts/lib/push-locale-shard.sh'), 'utf8');

  it('consults the pinned acks with the built count and fails closed', () => {
    expect(script).toMatch(/shrink-ack-check\.mjs" \\\n\s+--section locale-shard --locale "\$loc" --prev "\$prev_n" --new "\$built_n"/);
    expect(script).toMatch(/shrink_acked=0/);
    expect(script).not.toMatch(/shrink-ack-check\.mjs[^\n]*\|\|\s*true/);
  });
});

describe('push-section-shard.sh — wiring', () => {
  const script = readFileSync(resolve('scripts/lib/push-section-shard.sh'), 'utf8');

  it('consults the ack checker inside the shrink branch', () => {
    expect(script).toMatch(/shrink-ack-check\.mjs/);
  });

  it('treats only a zero exit as acknowledgement (fails closed on any error)', () => {
    // `if ack_msg="$(node …)"; then shrink_acked=1; fi` — shrink_acked stays 0
    // on every non-zero exit. A `|| true` here would silently wave through a
    // crashed checker, which is the same class of defect as the guard itself.
    expect(script).toMatch(/shrink_acked=0/);
    expect(script).not.toMatch(/shrink-ack-check\.mjs[^\n]*\|\|\s*true/);
  });

  it('records the real failure cause for the auto-filed issue', () => {
    expect(script).toMatch(/shard-fail-reason-\$section-\$loc/);
  });
});

describe('report-shard-push-failure — the filed issue leads with the measured cause', () => {
  it('puts the recorded cause ABOVE the ranked checklist, not after it', () => {
    const { description } = buildFailureIssue({
      locale: 'fr',
      shards: ['giura'],
      reasons: { giura: 'shrink guard refused: 4948 -> 1259 files (>50%)' },
    });
    const cause = description.indexOf('Causa rilevata');
    const checklist = description.indexOf('Cosa guardare, in ordine');
    const auth = description.indexOf('**Auth**');
    expect(cause).toBeGreaterThan(-1);
    expect(description).toContain('4948 -> 1259');
    // Position is the whole point: #5220 was diagnosed toward deploy keys
    // because the checklist's first item is auth and the real cause was third.
    expect(cause).toBeLessThan(checklist);
    expect(cause).toBeLessThan(auth);
  });

  it('says plainly that a shrink refusal is not an auth failure', () => {
    const { description } = buildFailureIssue({
      locale: 'de',
      shards: ['giura'],
      reasons: { giura: 'shrink guard refused: 4737 -> 1125 files (>50%)' },
    });
    expect(description).toMatch(/non è un guasto di auth/);
  });

  it('omits the block entirely when no cause was recorded (unchanged behaviour)', () => {
    const { description } = buildFailureIssue({ locale: 'en', shards: ['uri'] });
    expect(description).not.toContain('Causa rilevata');
    expect(description).toContain('Cosa guardare, in ordine');
  });

  it('names only the shards whose cause is known', () => {
    const { description } = buildFailureIssue({
      locale: 'fr',
      shards: ['giura', 'uri'],
      reasons: { giura: 'shrink guard refused: 4948 -> 1259 files (>50%)' },
    });
    const block = description.slice(description.indexOf('Causa rilevata'), description.indexOf('### Conseguenza'));
    expect(block).toContain('`giura-fr`');
    expect(block).not.toContain('`uri-fr`');
  });
});

describe('section-shard-shrink-acks.json — every entry is reviewable', () => {
  for (const [section, locales] of Object.entries(SHIPPED)) {
    if (section.startsWith('_')) continue;
    for (const [locale, ack] of Object.entries(locales as Record<string, any>)) {
      it(`${section}/${locale} carries a baseline, a floor, an issue and a reason`, () => {
        expect(Number.isInteger(ack.from)).toBe(true);
        expect(Number.isInteger(ack.min_new)).toBe(true);
        expect(ack.min_new).toBeGreaterThan(0);
        expect(ack.min_new).toBeLessThan(ack.from);
        expect(Number.isInteger(ack.issue)).toBe(true);
        expect(String(ack.reason ?? '').length).toBeGreaterThan(40);
      });
    }
  }
});
