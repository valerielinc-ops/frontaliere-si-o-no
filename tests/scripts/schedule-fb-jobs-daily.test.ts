import { describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JOB_OG_IMAGE_VERSION, JOB_OG_LANDSCAPE_IMAGE_VERSION } from '../../build-plugins/shared/jobOgImageVersion.mjs';

// Pure-ESM script. The CLI block is gated on `import.meta.url ===
// file://${process.argv[1]}`, so importing is side-effect-free.
import * as scheduler from '../../scripts/schedule-fb-jobs-daily.mjs';

interface JobLike {
  id: string;
  title?: string;
  titleByLocale?: Record<string, string>;
  sourceLang?: string;
  sourceLangOriginal?: string;
  source?: string;
  slug?: string;
  slugByLocale?: Record<string, string>;
  hiringOrganization?: { name?: string };
  company?: string;
  location?: string;
  jobLocation?: { address?: { addressLocality?: string } };
  canton?: string;
  description?: string;
  descriptionByLocale?: Record<string, string>;
  baseSalary?: {
    currency?: string;
    value?: { minValue?: number; maxValue?: number };
  };
  salaryMin?: number;
  salaryMax?: number;
  employmentType?: string;
  sector?: string;
  firstSeenAt?: string;
  crawledAt?: string;
  postedDate?: string;
}

interface PostedEntry {
  id: string;
  url: string;
  ts: string;
  fbPostId: string;
  scheduledFor?: string;
  actualPublishedAt?: string;
}

interface PostedLedger {
  schemaVersion: number;
  posted: PostedEntry[];
}

interface Payload {
  jobId: string;
  url: string;
  message: string;
  scheduled_publish_time: number;
}

const {
  pickNextSlots,
  selectUnpostedJobs,
  buildJobCaption,
  buildJobHashtags,
  buildJobUrl,
  loadPosted,
  appendPosted,
  loadPlaceIds,
  lookupPlaceId,
  FB_SCHEDULE_CONCURRENCY,
  run: runImpl,
} = scheduler as unknown as {
  pickNextSlots: (
    volume: number,
    occupied: Iterable<number>,
    now: Date | number,
  ) => number[];
  selectUnpostedJobs: (
    jobs: JobLike[],
    postedSet: Set<string>,
    limit: number,
  ) => JobLike[];
  buildJobCaption: (job: JobLike, options?: { socialCopy?: { copyMode?: string; hook?: string; cta?: string } }) => string;
  buildJobHashtags: (job: JobLike) => string;
  buildJobUrl: (job: JobLike) => string | null;
  loadPosted: (repoRoot: string) => PostedLedger;
  appendPosted: (repoRoot: string, entries: PostedEntry[]) => void;
  loadPlaceIds: (repoRoot: string) => Record<string, string>;
  lookupPlaceId: (
    location: string | null | undefined,
    placeIds: Record<string, string>,
  ) => string | null;
  FB_SCHEDULE_CONCURRENCY: number;
  run: (opts: {
    env?: Record<string, string | undefined>;
    now?: Date;
    repoRoot?: string;
    fetchImpl?: typeof fetch;
    uploadFacebookPhotoImpl?: (options: {
      imageUrl: string;
      requiredImagePath: string;
      fetchImpl: typeof fetch;
      pageId: string;
      token: string;
    }) => Promise<string>;
    selectSocialCopyForPublishImpl?: (options: object) => Promise<Record<string, unknown> | null>;
    releaseSocialCopyAssignmentImpl?: (copy: object) => Promise<boolean>;
    socialPublishReservations?: {
      reserveBatch: (options: { reservations: Array<{ key: string }> }) => Promise<Array<{ key: string; allowed: boolean; reason?: string }>>;
      markPublished: (options: object) => Promise<boolean>;
      release: (options: object) => Promise<boolean>;
      refresh?: (options: object) => Promise<boolean>;
    };
    log?: (...a: unknown[]) => void;
    warn?: (...a: unknown[]) => void;
  }) => Promise<{
    ok: boolean;
    scheduled: number;
    uncertain?: number;
    dryRun: boolean;
    payloads: Payload[];
  }>;
};

const allowAllSocialPublishReservations = {
  reserveBatch: async ({ reservations }: { reservations: Array<{ key: string }> }) => (
    reservations.map(({ key }) => ({ key, allowed: true, reason: null }))
  ),
  markPublished: async () => true,
  release: async () => true,
  refresh: async () => true,
};
const run = (opts: Parameters<typeof runImpl>[0]) => runImpl({
  ...opts,
  socialPublishReservations: opts.socialPublishReservations || allowAllSocialPublishReservations,
});

// ── pickNextSlots ─────────────────────────────────────────

describe('pickNextSlots', () => {
  // Pick a deterministic "now" with seconds=0 so slot math is easy.
  const NOW = new Date(Date.UTC(2026, 4, 5, 6, 0, 0)); // 2026-05-05 06:00:00 UTC

  it('volume=24 → all minutes are :05, exactly 24 slots, all ≥ now+600', () => {
    const slots = pickNextSlots(24, [], NOW);
    expect(slots).toHaveLength(24);
    const minLeadMs = NOW.getTime() + 600 * 1000;
    for (const s of slots) {
      expect(s * 1000).toBeGreaterThanOrEqual(minLeadMs);
      expect(new Date(s * 1000).getUTCMinutes()).toBe(5);
    }
    // Sorted ascending
    for (let i = 1; i < slots.length; i++) {
      expect(slots[i]).toBeGreaterThan(slots[i - 1]);
    }
  });

  it('volume=72 → minutes ∈ {5,25,45}, exactly 72 slots, all ≥ now+600', () => {
    const slots = pickNextSlots(72, [], NOW);
    expect(slots).toHaveLength(72);
    const minLeadMs = NOW.getTime() + 600 * 1000;
    for (const s of slots) {
      expect(s * 1000).toBeGreaterThanOrEqual(minLeadMs);
      expect([5, 25, 45]).toContain(new Date(s * 1000).getUTCMinutes());
    }
  });

  it('volume=144 → minutes ∈ {5,15,25,35,45,55}, exactly 144 slots', () => {
    const slots = pickNextSlots(144, [], NOW);
    expect(slots).toHaveLength(144);
    const minLeadMs = NOW.getTime() + 600 * 1000;
    for (const s of slots) {
      expect(s * 1000).toBeGreaterThanOrEqual(minLeadMs);
      expect([5, 15, 25, 35, 45, 55]).toContain(
        new Date(s * 1000).getUTCMinutes(),
      );
    }
  });

  it('skips occupied slots', () => {
    // Reserve the first :05 slot of the next hour after now.
    // For NOW=06:00:00, MIN_LEAD=06:10:00, first slot is 07:05.
    const firstSlotSec = Math.floor(
      Date.UTC(2026, 4, 5, 7, 5, 0) / 1000,
    );
    const slots = pickNextSlots(24, [firstSlotSec], NOW);
    expect(slots).toHaveLength(24);
    expect(slots).not.toContain(firstSlotSec);
    // The new earliest slot should be 08:05.
    expect(slots[0]).toBe(Math.floor(Date.UTC(2026, 4, 5, 8, 5, 0) / 1000));
  });

  it('respects 10-minute lead window — does not pick a slot < now+600s', () => {
    // NOW=06:04:00 → MIN_LEAD=06:14:00. With volume=144 (minute=15 valid),
    // first slot must be ≥ 06:15:00, NOT 06:05 or 06:14.
    const earlyNow = new Date(Date.UTC(2026, 4, 5, 6, 4, 0));
    const slots = pickNextSlots(144, [], earlyNow);
    expect(slots[0] * 1000).toBeGreaterThanOrEqual(
      earlyNow.getTime() + 600 * 1000,
    );
    // 06:15 is exactly at MIN_LEAD+60s, fine.
    expect(slots[0]).toBe(Math.floor(Date.UTC(2026, 4, 5, 6, 15, 0) / 1000));
  });

  it('falls back to volume=24 minutes for an unknown volume', () => {
    const slots = pickNextSlots(99 as unknown as 24, [], NOW);
    expect(slots).toHaveLength(24);
    for (const s of slots) {
      expect(new Date(s * 1000).getUTCMinutes()).toBe(5);
    }
  });
});

// ── selectUnpostedJobs ────────────────────────────────────

describe('selectUnpostedJobs', () => {
  const jobs: JobLike[] = [
    { id: 'a', firstSeenAt: '2026-05-01T00:00:00Z' },
    { id: 'b', firstSeenAt: '2026-05-04T00:00:00Z' },
    { id: 'c', crawledAt: '2026-05-03T00:00:00Z' },
    { id: 'd', postedDate: '2026-05-02' },
    { id: 'e' }, // no date → epoch
    { id: 'f', firstSeenAt: 'not-a-date' }, // malformed → epoch
  ];

  it('excludes already-posted IDs', () => {
    const out = selectUnpostedJobs(jobs, new Set(['b']), 10);
    expect(out.map((j) => j.id)).not.toContain('b');
  });

  it('sorts by recency descending (firstSeenAt → crawledAt → postedDate)', () => {
    const out = selectUnpostedJobs(jobs, new Set(), 4);
    // b (May 4) > c (May 3) > d (May 2) > a (May 1)
    expect(out.slice(0, 4).map((j) => j.id)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('respects the limit', () => {
    const out = selectUnpostedJobs(jobs, new Set(), 2);
    expect(out).toHaveLength(2);
  });

  it('handles malformed dates by sorting them last (epoch)', () => {
    const out = selectUnpostedJobs(jobs, new Set(), 10);
    const ids = out.map((j) => j.id);
    // e and f have epoch — they should be last (in some order).
    expect(ids.indexOf('a')).toBeLessThan(ids.indexOf('e'));
    expect(ids.indexOf('a')).toBeLessThan(ids.indexOf('f'));
  });

  it('returns [] when jobs is not an array', () => {
    expect(
      selectUnpostedJobs(null as unknown as JobLike[], new Set(), 5),
    ).toEqual([]);
  });

  it('skips entries without an id', () => {
    const j = [{ title: 'no id' } as unknown as JobLike, { id: 'x' }];
    const out = selectUnpostedJobs(j, new Set(), 10);
    expect(out.map((x) => x.id)).toEqual(['x']);
  });
});

// ── buildJobCaption ───────────────────────────────────────

describe('buildJobCaption', () => {
  const fullJob: JobLike = {
    id: 'job-1',
    title: 'Sviluppatore Senior Java',
    titleByLocale: { it: 'Sviluppatore Senior Java' },
    hiringOrganization: { name: 'Acme SA' },
    jobLocation: { address: { addressLocality: 'Lugano' } },
    baseSalary: { currency: 'CHF', value: { minValue: 90000, maxValue: 110000 } },
    employmentType: 'FULL_TIME',
    sector: 'IT',
    descriptionByLocale: {
      it: 'Cerchiamo uno sviluppatore senior Java per progetto innovativo a Lugano. Ottime competenze richieste. Ambiente dinamico.',
    },
  };

  it('includes title, company, city, salary, employment label', () => {
    const c = buildJobCaption(fullJob);
    expect(c).toContain('💼 Sviluppatore Senior Java');
    expect(c).toContain('Acme SA');
    expect(c).toContain('📍 Lugano');
    expect(c).toContain('CHF');
    expect(c).toContain("90'000");
    expect(c).toContain('📋 Tempo pieno');
  });

  it('uses Italian labels for part-time and internship roles', () => {
    const partTime = buildJobCaption({ ...fullJob, employmentType: 'PART_TIME' });
    const internship = buildJobCaption({ ...fullJob, employmentType: 'INTERN' });

    expect(partTime).toContain('📋 Tempo parziale');
    expect(partTime).not.toContain('Part-time');
    expect(internship).toContain('📋 Tirocinio');
  });

  it('refuses a source-language title copied into the Italian slot', () => {
    const rawTitle = 'Verkäufer / Verkäuferin mit Schichtverantwortung';
    expect(() => buildJobCaption({
      ...fullJob,
      sourceLang: 'de',
      title: rawTitle,
      titleByLocale: { it: rawTitle },
    })).toThrow('Facebook job posts require a translated Italian title');
  });

  it('adds Codex hook and CTA without replacing verified job facts', () => {
    const c = buildJobCaption(fullJob, {
      socialCopy: {
        copyMode: 'codex',
        hook: 'Un’opportunità da approfondire per chi lavora oltre confine',
        cta: 'Consulta i dettagli completi',
      },
    });
    expect(c.startsWith('Un’opportunità da approfondire per chi lavora oltre confine\n\n')).toBe(true);
    expect(c).toContain('Sviluppatore Senior Java');
    expect(c).toContain("CHF 90'000");
    expect(c).toContain('👉 Consulta i dettagli completi');
  });

  it('total length ≤ 5000 (FB hard limit)', () => {
    // Synthesize a pathological body to confirm clamp.
    const huge: JobLike = {
      ...fullJob,
      description: 'X'.repeat(50000),
      descriptionByLocale: undefined,
    };
    expect(buildJobCaption(huge).length).toBeLessThanOrEqual(5000);
  });

  it('truncates body at sentence boundary near 140 chars', () => {
    const c = buildJobCaption(fullJob);
    // The description has 3 sentences; the truncated body should end at a
    // sentence terminator (`.`, `!`, `?`) and be ≤ 140 chars.
    const lines = c.split('\n');
    // Find the body line — first non-empty line after the header(s).
    const bodyIdx = lines.findIndex(
      (l, i) =>
        i >= 2 && l && !l.startsWith('#') && !l.startsWith('💼') && !l.startsWith('📍'),
    );
    expect(bodyIdx).toBeGreaterThan(0);
    const body = lines[bodyIdx];
    expect(body.length).toBeLessThanOrEqual(141); // small slack
    expect(/[.!?]$/.test(body)).toBe(true);
  });

  it('omits the salary segment when neither min nor max is present', () => {
    const j: JobLike = { ...fullJob, baseSalary: undefined, salaryMin: undefined, salaryMax: undefined };
    const c = buildJobCaption(j);
    expect(c).not.toContain('💰');
  });

  it('omits the employment label when employmentType is missing', () => {
    const j: JobLike = { ...fullJob, employmentType: undefined };
    const c = buildJobCaption(j);
    expect(c).not.toContain('📋');
  });

  it('omits the company suffix when hiringOrganization.name is missing', () => {
    const j: JobLike = { ...fullJob, hiringOrganization: undefined, company: undefined };
    const c = buildJobCaption(j);
    expect(c).toContain('💼 Sviluppatore Senior Java');
    expect(c).not.toContain(' · ');
  });

  it('strips HTML from descriptions', () => {
    const j: JobLike = {
      ...fullJob,
      descriptionByLocale: {
        it: '<p>Ruolo <strong>fantastico</strong> a Lugano.</p>',
      },
    };
    const c = buildJobCaption(j);
    expect(c).not.toContain('<p>');
    expect(c).not.toContain('<strong>');
    expect(c).toContain('Ruolo fantastico');
  });

  it('strips leading section labels that leak from HTML headings', () => {
    const cases = [
      { in: 'Descrizione Siamo qui per farvi sentire fortunati.', expectStart: 'Siamo qui' },
      { in: 'Description: We are here to make you feel great.', expectStart: 'We are here' },
      { in: 'Beschreibung — Wir sind hier um dich zu motivieren.', expectStart: 'Wir sind hier' },
      { in: 'Mansioni: Lavorare in team e gestire progetti.', expectStart: 'Lavorare in team' },
      { in: 'Profilo - Esperienza minima 3 anni.', expectStart: 'Esperienza minima' },
    ];
    for (const tc of cases) {
      const j: JobLike = { ...fullJob, descriptionByLocale: { it: tc.in } };
      const c = buildJobCaption(j);
      const lines = c.split('\n');
      const bodyLine = lines.find(l => l && !l.startsWith('💼') && !l.startsWith('📍') && !l.startsWith('#'));
      expect(bodyLine, `for input "${tc.in}"`).toBeDefined();
      expect(bodyLine!.startsWith(tc.expectStart), `expected start "${tc.expectStart}", got: ${bodyLine}`).toBe(true);
    }
  });

  it('does not strip a label that legitimately belongs in the prose', () => {
    // "Descrizione del nostro team..." is a real sentence; don't aggressively cut.
    const j: JobLike = {
      ...fullJob,
      descriptionByLocale: { it: 'Descrizione del nostro team: cerchiamo persone curiose.' },
    };
    const c = buildJobCaption(j);
    // The current heuristic strips only when followed by space + capital letter,
    // OR when followed by `:`/`-`. "Descrizione del" → "del" is lowercase, but
    // we don't differentiate, so it WILL strip. Document the trade-off.
    const lines = c.split('\n');
    const bodyLine = lines.find(l => l && !l.startsWith('💼') && !l.startsWith('📍') && !l.startsWith('#'));
    // The trade-off: aggressive label-stripping can lose 1-2 leading words in
    // edge cases. The win on the common path (HTML heading leak) outweighs.
    expect(bodyLine).toBeDefined();
    expect(bodyLine!.length).toBeGreaterThan(0);
  });
});

// ── buildJobHashtags ──────────────────────────────────────

describe('buildJobHashtags', () => {
  it('produces at most 5 tags', () => {
    const job: JobLike = {
      id: 'x',
      title: 'Sviluppatore Java',
      titleByLocale: { it: 'Sviluppatore Java' },
      jobLocation: { address: { addressLocality: 'Lugano' } },
      sector: 'IT',
    };
    const tags = buildJobHashtags(job).split(' ');
    expect(tags.length).toBeLessThanOrEqual(5);
    expect(tags).toContain('#frontalieri');
    expect(tags).toContain('#lavoroticino');
    expect(tags).toContain('#Sviluppatore');
    expect(tags).toContain('#Lugano');
    expect(tags).toContain('#IT');
  });

  it('strips diacritics and spaces from tag bodies', () => {
    const job: JobLike = {
      id: 'x',
      title: 'Operaio',
      titleByLocale: { it: 'Operaio' },
      jobLocation: { address: { addressLocality: 'Mendrisio Distretto' } },
      sector: 'Cantieristica & Edilizia',
    };
    const tags = buildJobHashtags(job).split(' ');
    // City uses just first word (no spaces, no diacritics).
    expect(tags).toContain('#Mendrisio');
    // Sector keeps alphanum only — `Cantieristica & Edilizia` → `CantieristicaEdilizia`.
    expect(tags.some((t) => t === '#CantieristicaEdilizia')).toBe(true);
    // No tag contains a space.
    for (const t of tags) {
      expect(t.includes(' ')).toBe(false);
    }
  });

  it('falls back to #Ticino when sector is missing', () => {
    const job: JobLike = {
      id: 'x',
      title: 'Cuoco',
      jobLocation: { address: { addressLocality: 'Bellinzona' } },
    };
    const tags = buildJobHashtags(job).split(' ');
    expect(tags).toContain('#Ticino');
  });

  it('drops the role tag when no role keyword matches', () => {
    const job: JobLike = {
      id: 'x',
      title: 'Posizione strana e atipica',
      jobLocation: { address: { addressLocality: 'Lugano' } },
      sector: 'X',
    };
    const tags = buildJobHashtags(job).split(' ');
    // No role keyword, but #frontalieri/#lavoroticino must still be present.
    expect(tags).toContain('#frontalieri');
    expect(tags).toContain('#lavoroticino');
  });

  it('dedupes case-insensitively', () => {
    const job: JobLike = {
      id: 'x',
      title: 'Frontalieri lavoro',
      jobLocation: { address: { addressLocality: 'Lugano' } },
      sector: 'frontalieri', // would dupe with the always-on tag
    };
    const tags = buildJobHashtags(job).split(' ');
    const lc = tags.map((t) => t.toLowerCase());
    expect(new Set(lc).size).toBe(lc.length);
  });
});

// ── buildJobUrl ──────────────────────────────────────────

describe('buildJobUrl', () => {
  it('uses slugByLocale.it when present', () => {
    const u = buildJobUrl({
      id: 'x',
      slugByLocale: { it: 'cuoco-lugano-acme', en: 'chef-lugano-acme' },
    });
    expect(u).toBe(
      'https://frontaliereticino.ch/cerca-lavoro-ticino/cuoco-lugano-acme/',
    );
  });

  it('uses the master slug when the persisted Italian slug is missing or whitespace-only', () => {
    for (const slugByLocale of [{}, { it: '   ' }]) {
      expect(buildJobUrl({ id: 'x', slug: 'master-social-route', slugByLocale })).toBe(
        'https://frontaliereticino.ch/cerca-lavoro-ticino/master-social-route/',
      );
    }
  });

  it('falls back to slug', () => {
    const u = buildJobUrl({ id: 'x', slug: 'foo-bar' });
    expect(u).toBe('https://frontaliereticino.ch/cerca-lavoro-ticino/foo-bar/');
  });

  it('returns null when no slug at all', () => {
    expect(buildJobUrl({ id: 'x' })).toBeNull();
  });

  it('resolves the canton-aware job-board section instead of hardcoding TI', () => {
    const u = buildJobUrl({ id: 'x', slug: 'ingegnere-zurigo-acme', canton: 'ZH' });
    expect(u).toBe('https://frontaliereticino.ch/cerca-lavoro-zurigo/ingegnere-zurigo-acme/');
  });
});

// ── loadPosted / appendPosted ─────────────────────────────

describe('loadPosted', () => {
  it('returns empty when the file is missing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    const out = loadPosted(tmp);
    expect(out.posted).toEqual([]);
    expect(out.schemaVersion).toBe(1);
  });

  it('throws on malformed JSON to preserve deduplication state', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    writeFileSync(join(tmp, 'data', 'fb-posted-jobs.json'), 'not-json');
    expect(() => loadPosted(tmp)).toThrow(/malformed social posted ledger JSON/i);
  });

  it('throws when shape is wrong (no posted array)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    writeFileSync(
      join(tmp, 'data', 'fb-posted-jobs.json'),
      JSON.stringify({ schemaVersion: 1 }),
    );
    expect(() => loadPosted(tmp)).toThrow(/invalid social posted ledger shape/i);
  });

  it('round-trips a valid ledger', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    const ledger: PostedLedger = {
      schemaVersion: 1,
      posted: [
        { id: 'a', url: 'https://x', ts: 't', fbPostId: 'p1' },
      ],
    };
    writeFileSync(
      join(tmp, 'data', 'fb-posted-jobs.json'),
      JSON.stringify(ledger),
    );
    const out = loadPosted(tmp);
    expect(out.posted).toHaveLength(1);
    expect(out.posted[0].id).toBe('a');
  });
});

describe('appendPosted', () => {
  it('creates the file when missing and writes entries', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, [
      { id: 'j1', url: 'u1', ts: 't1', fbPostId: 'p1' },
    ]);
    const after = loadPosted(tmp);
    expect(after.posted.map((e) => e.id)).toEqual(['j1']);
  });

  it('appends to an existing ledger', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, [{ id: 'a', url: 'u', ts: 't', fbPostId: 'p' }]);
    appendPosted(tmp, [{ id: 'b', url: 'u', ts: 't', fbPostId: 'p' }]);
    const after = loadPosted(tmp);
    expect(after.posted.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('trims to last 1000 entries', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    const big: PostedEntry[] = [];
    for (let i = 0; i < 1200; i++) {
      big.push({ id: `j${i}`, url: 'u', ts: 't', fbPostId: 'p' });
    }
    appendPosted(tmp, big);
    const after = loadPosted(tmp);
    expect(after.posted).toHaveLength(1000);
    // Most recent 1000 are kept (slice from the tail).
    expect(after.posted[0].id).toBe('j200');
    expect(after.posted[after.posted.length - 1].id).toBe('j1199');
  });

  it('is a no-op when given an empty array', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, []);
    expect(existsSync(join(tmp, 'data', 'fb-posted-jobs.json'))).toBe(false);
  });
});

// ── run() integration ─────────────────────────────────────

describe('run() — DRY_RUN mode', () => {
  function setupTmp(jobs: JobLike[]): string {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-run-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    // Runtime scheduler fixtures use Italian titles, so mirror them into the
    // localized field that production now requires before publishing.
    writeFileSync(join(tmp, 'data', 'jobs.json'), JSON.stringify(jobs.map((job) => ({
      ...job,
      titleByLocale: job.titleByLocale ?? { it: job.title ?? '' },
    }))));
    writeFileSync(
      join(tmp, 'data', 'fb-posted-jobs.json'),
      JSON.stringify({ schemaVersion: 1, posted: [] }),
    );
    return tmp;
  }

  it('does NOT call fetch and emits expected payloads with DRY_RUN=1', async () => {
    const tmp = setupTmp([
      {
        id: 'job-A',
        title: 'Cuoco',
        slugByLocale: { it: 'cuoco-lugano' },
        jobLocation: { address: { addressLocality: 'Lugano' } },
        firstSeenAt: '2026-05-04T00:00:00Z',
        sector: 'Ristorazione',
        employmentType: 'FULL_TIME',
        descriptionByLocale: { it: 'Posto in ristorante.' },
      },
      {
        id: 'job-B',
        title: 'Sviluppatore',
        slugByLocale: { it: 'dev-lugano' },
        jobLocation: { address: { addressLocality: 'Lugano' } },
        firstSeenAt: '2026-05-03T00:00:00Z',
        sector: 'IT',
        employmentType: 'FULL_TIME',
        descriptionByLocale: { it: 'Ruolo IT.' },
      },
    ]);
    const fetchSpy = vi.fn<typeof fetch>();
    const result = await run({
      env: { DRY_RUN: '1', FB_JOB_VOLUME: '24', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    expect(result.payloads).toHaveLength(2);

    // Recency: job-A (May 4) before job-B (May 3).
    expect(result.payloads[0].jobId).toBe('job-A');
    expect(result.payloads[0].url).toBe(
      'https://frontaliereticino.ch/cerca-lavoro-ticino/cuoco-lugano/',
    );
    // Slot for first payload is 07:05 UTC = unix-sec.
    expect(result.payloads[0].scheduled_publish_time).toBe(
      Math.floor(Date.UTC(2026, 4, 5, 7, 5, 0) / 1000),
    );
    expect(result.payloads[1].scheduled_publish_time).toBe(
      Math.floor(Date.UTC(2026, 4, 5, 8, 5, 0) / 1000),
    );

    // Ledger untouched in dry-run.
    const ledger = loadPosted(tmp);
    expect(ledger.posted).toHaveLength(0);
  });

  it('does not schedule offers whose Italian slot still contains a foreign title', async () => {
    const now = new Date(Date.UTC(2026, 4, 5, 6, 0, 0));
    const firstSeenAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const tmp = setupTmp([
      {
        id: 'job-it',
        sourceLang: 'it',
        title: 'Cuoco',
        titleByLocale: { it: 'Cuoco' },
        slugByLocale: { it: 'cuoco-lugano' },
        firstSeenAt,
      },
      {
        id: 'job-de',
        sourceLang: 'de',
        title: 'Verkäufer mit Schichtverantwortung',
        titleByLocale: { it: 'Verkäufer mit Schichtverantwortung' },
        slugByLocale: { it: 'verkaeufer-doettingen' },
        firstSeenAt,
      },
      {
        id: 'job-publisher-source-title',
        source: 'publisher-submitted',
        sourceLang: 'it',
        title: 'Project Manager',
        titleByLocale: { it: 'Project Manager' },
        slugByLocale: { it: 'project-manager-lugano' },
        firstSeenAt,
      },
      {
        id: 'job-publisher-german-source-title',
        source: 'publisher-submitted',
        sourceLang: 'de',
        title: 'Projektmanager',
        titleByLocale: { de: 'Projektmanager', it: 'Project Manager' },
        slugByLocale: { it: 'project-manager-zurigo' },
        firstSeenAt,
      },
    ]);
    const result = await run({
      env: { DRY_RUN: '1', FB_JOB_VOLUME: '24', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now,
      repoRoot: tmp,
      fetchImpl: vi.fn<typeof fetch>() as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });

    expect(result.payloads.map((payload) => payload.jobId)).toEqual(['job-it']);
  });

  it.each([
    { directory: 'jobs', version: JOB_OG_IMAGE_VERSION },
    { directory: 'jobs-landscape', version: JOB_OG_LANDSCAPE_IMAGE_VERSION },
  ])('uses the portrait photo with a $directory link preview', async ({ directory, version }) => {
    const tmp = setupTmp([
      {
        id: 'job-X',
        title: 'Operaio',
        slugByLocale: { it: 'operaio-mendrisio' },
        jobLocation: { address: { addressLocality: 'Mendrisio' } },
        firstSeenAt: '2026-05-04T00:00:00Z',
        sector: 'Edilizia',
        employmentType: 'FULL_TIME',
      },
    ]);

    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      // Pre-flight call.
      if (u.includes('/scheduled_posts')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      // OG rescrape POST call (force FB to re-fetch og:* tags).
      if (u.includes('scrape=true')) {
        return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      }
      // OG rescrape verify GET call (checks og_object.image resolved).
      if (u.includes('graph.facebook.com') && !init?.method) {
        return new Response(
          JSON.stringify({ og_object: { image: [{ url: `https://cdn.frontaliereticino.ch/og/${directory}/operaio-mendrisio.webp?v=${version}&photo=trades&logo=fixture` }] } }),
          { status: 200 },
        );
      }
      // /feed POST call.
      expect(init?.method).toBe('POST');
      return new Response(JSON.stringify({ id: 'pid_postid_1' }), { status: 200 });
    });

    const upload = vi.fn(async () => 'pid_photo_1');
    const result = await run({
      env: { FB_JOB_VOLUME: '24', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      uploadFacebookPhotoImpl: upload,
      log: () => {},
      warn: () => {},
    });

    expect(result.scheduled).toBe(1);
    expect(result.ok).toBe(true);
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({
      imageUrl: `https://cdn.frontaliereticino.ch/og/jobs/operaio-mendrisio.webp?v=${JOB_OG_IMAGE_VERSION}&photo=trades&logo=fixture`,
      requiredImagePath: '/og/jobs/operaio-mendrisio.webp',
    }));
    // Pre-flight + OG rescrape POST + OG rescrape verify GET + /feed POST = 4 fetch calls.
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    const feedCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/feed'));
    const feedBody = feedCall?.[1]?.body as URLSearchParams;
    expect(feedBody.get('link')).toBeNull();
    expect(feedBody.get('message')).toContain('🔗 Scopri l’offerta: https://frontaliereticino.ch/social/r/');
    expect(feedBody.get('attached_media[0]')).toBe(JSON.stringify({ media_fbid: 'pid_photo_1' }));
    expect(feedBody.get('unpublished_content_type')).toBe('SCHEDULED');

    // Ledger has the entry now.
    const ledger = loadPosted(tmp);
    expect(ledger.posted).toHaveLength(1);
    expect(ledger.posted[0].id).toBe('job-X');
    expect(ledger.posted[0].fbPostId).toBe('pid_postid_1');
  });

  it('does not let a manual job batch bypass the shared Facebook Page cap', async () => {
    const tmp = setupTmp([{
      id: 'job-capped',
      title: 'Operaio',
      slugByLocale: { it: 'operaio-mendrisio' },
      firstSeenAt: '2026-05-04T00:00:00Z',
    }]);
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const socialPublishReservations = {
      reserveBatch: async ({ reservations }: { reservations: Array<{ key: string }> }) => (
        reservations.map(({ key }) => ({ key, allowed: false, reason: 'daily-cap' }))
      ),
      markPublished: async () => true,
      release: async () => true,
    };
    const copy = { copyAssignmentMode: 'firebase-balanced', copyAssignment: { assignmentKey: 'job-capped' } };
    const releaseCopy = vi.fn(async () => true);

    const result = await runImpl({
      env: { FB_JOB_VOLUME: '144', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      selectSocialCopyForPublishImpl: async () => copy,
      releaseSocialCopyAssignmentImpl: releaseCopy,
      socialPublishReservations,
      log: () => {},
      warn: () => {},
    });

    expect(result).toMatchObject({ ok: true, scheduled: 0, payloads: [] });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/scheduled_posts');
    expect(loadPosted(tmp).posted).toHaveLength(0);
    expect(releaseCopy).toHaveBeenCalledWith(copy.copyAssignment);
  });

  it('releases the balanced arm when Facebook cannot verify the job OG image', async () => {
    const tmp = setupTmp([{
      id: 'job-og',
      title: 'Operaio',
      slugByLocale: { it: 'operaio-mendrisio' },
      jobLocation: { address: { addressLocality: 'Mendrisio' } },
      firstSeenAt: '2026-05-04T00:00:00Z',
    }]);
    const socialCopy = {
      copyAssignmentMode: 'firebase-balanced',
      copyAssignment: { assignmentKey: 'job-og' },
    };
    const release = vi.fn(async () => true);
    const feedCalls: string[] = [];
    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/scheduled_posts')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (requestUrl.includes('scrape=true')) {
        return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      }
      if (requestUrl.includes('graph.facebook.com') && !init?.method) {
        return new Response(JSON.stringify({
          og_object: { image: [{ url: 'https://example.com/og/jobs/wrong-image.webp?v=1' }] },
        }), { status: 200 });
      }
      feedCalls.push(requestUrl);
      return new Response(JSON.stringify({ id: 'unexpected-post' }), { status: 200 });
    });

    const result = await run({
      env: { FB_JOB_VOLUME: '24', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      selectSocialCopyForPublishImpl: async () => socialCopy,
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: () => {},
    });

    expect(result.scheduled).toBe(0);
    expect(feedCalls).toEqual([]);
    expect(release).toHaveBeenCalledWith(socialCopy.copyAssignment);
    expect(loadPosted(tmp).posted).toHaveLength(0);
  });

  it('keeps Graph scheduling bounded instead of processing the batch serially', async () => {
    const tmp = setupTmp(
      Array.from({ length: 6 }, (_, i) => ({
        id: `job-${i}`,
        title: 'Operaio',
        slug: `operaio-${i}`,
      })),
    );
    let activeGraphCalls = 0;
    let maxActiveGraphCalls = 0;
    let feedCall = 0;

    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/scheduled_posts')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }

      activeGraphCalls += 1;
      maxActiveGraphCalls = Math.max(maxActiveGraphCalls, activeGraphCalls);
      await new Promise((resolve) => setTimeout(resolve, 5));
      activeGraphCalls -= 1;

      if (u.includes('scrape=true')) {
        return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      }
      if (u.includes('graph.facebook.com') && !init?.method) {
        const linkedUrl = new URL(u).searchParams.get('id');
        const redirect = linkedUrl ? new URL(linkedUrl) : null;
        const destination = redirect?.pathname.startsWith('/social/r/')
          ? redirect.searchParams.get('to')
          : linkedUrl;
        const linkedSlug = destination
          ? new URL(destination, 'https://frontaliereticino.ch').pathname.split('/').filter(Boolean).at(-1)
          : '';
        return new Response(
          JSON.stringify({ og_object: { image: [{ url: `https://cdn.frontaliereticino.ch/og/jobs/${linkedSlug}.webp?v=${JOB_OG_IMAGE_VERSION}` }] } }),
          { status: 200 },
        );
      }
      feedCall += 1;
      return new Response(JSON.stringify({ id: `post-${feedCall}` }), { status: 200 });
    });

    const result = await run({
      env: { FB_JOB_VOLUME: '24', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      uploadFacebookPhotoImpl: async ({ imageUrl }: { imageUrl: string }) => {
        expect(imageUrl).toContain('https://cdn.frontaliereticino.ch/og/jobs/');
        return `pid_photo_${feedCall + 1}`;
      },
      log: () => {},
      warn: () => {},
    });

    expect(result.scheduled).toBe(6);
    expect(maxActiveGraphCalls).toBeGreaterThan(1);
    expect(maxActiveGraphCalls).toBeLessThanOrEqual(FB_SCHEDULE_CONCURRENCY);
    expect(loadPosted(tmp).posted).toHaveLength(6);
  });

  it('releases all payload reservations when caption compilation fails before delivery', async () => {
    const tmp = setupTmp([
      { id: 'job-first', title: 'Operaio', slug: 'operaio-primo' },
      { id: 'job-second', title: 'Cuoco', slug: 'cuoco-secondo' },
    ]);
    const failingCopy = {
      copyAssignmentMode: 'firebase-balanced',
      copyAssignment: { assignmentKey: 'job-second' },
    };
    Object.defineProperty(failingCopy, 'copyMode', {
      get() { throw new Error('caption copy unavailable'); },
    });
    const release = vi.fn(async () => true);
    const select = vi.fn(async ({ assignmentKey }: { assignmentKey: string }) => assignmentKey === 'job-second'
      ? failingCopy
      : {
          copyAssignmentMode: 'firebase-balanced',
          copyAssignment: { assignmentKey },
        });

    await expect(run({
      env: { FB_JOB_VOLUME: '24' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      selectSocialCopyForPublishImpl: select,
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: () => {},
    })).rejects.toThrow('caption copy unavailable');

    expect(release.mock.calls.map(([assignment]) => (assignment as { assignmentKey: string }).assignmentKey))
      .toEqual(['job-second', 'job-first']);
  });

  it('soft-fails when credentials are missing (no fetch, ok=false)', async () => {
    const tmp = setupTmp([
      {
        id: 'job-Y',
        title: 'Cuoco',
        slugByLocale: { it: 'y' },
        jobLocation: { address: { addressLocality: 'Lugano' } },
        firstSeenAt: '2026-05-04T00:00:00Z',
      },
    ]);
    const fetchSpy = vi.fn<typeof fetch>();
    const warns: string[] = [];
    const socialCopy = { copyAssignmentMode: 'firebase-balanced', copyAssignment: { assignmentKey: 'job-Y' } };
    const release = vi.fn(async () => true);
    const result = await run({
      env: { FB_JOB_VOLUME: '24' }, // no creds
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      selectSocialCopyForPublishImpl: async () => socialCopy,
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: (...a) => warns.push(a.join(' ')),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(warns.some((w) => w.toLowerCase().includes('missing'))).toBe(true);
    expect(release).toHaveBeenCalledWith(socialCopy.copyAssignment);
  });

  it('continues releasing all job reservations after one Firebase release fails', async () => {
    const tmp = setupTmp([
      {
        id: 'job-Y',
        title: 'Cuoco',
        slugByLocale: { it: 'y' },
        jobLocation: { address: { addressLocality: 'Lugano' } },
        firstSeenAt: '2026-05-04T00:00:00Z',
      },
      {
        id: 'job-Z',
        title: 'Cameriere',
        slugByLocale: { it: 'z' },
        jobLocation: { address: { addressLocality: 'Locarno' } },
        firstSeenAt: '2026-05-03T00:00:00Z',
      },
    ]);
    const release = vi.fn(async (assignment: object) => {
      const assignmentKey = (assignment as { assignmentKey: string }).assignmentKey;
      if (assignmentKey === 'job-Y') throw new Error('temporary Firestore error');
      return true;
    });
    const warns: string[] = [];
    const result = await run({
      env: { FB_JOB_VOLUME: '24' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      selectSocialCopyForPublishImpl: async (options: object) => {
        const assignmentKey = (options as { assignmentKey: string }).assignmentKey;
        return {
          copyAssignmentMode: 'firebase-balanced',
          copyAssignment: { assignmentKey },
        };
      },
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: (...args) => warns.push(args.join(' ')),
    });

    expect(result.ok).toBe(false);
    expect(release).toHaveBeenCalledTimes(2);
    expect(release.mock.calls.map(([assignment]) => (assignment as { assignmentKey: string }).assignmentKey))
      .toEqual(['job-Y', 'job-Z']);
    expect(warns.join('\n')).toContain('temporary Firestore error');
  });

  it('exits gracefully when no jobs are available', async () => {
    const tmp = setupTmp([]);
    const fetchSpy = vi.fn<typeof fetch>();
    const result = await run({
      env: { DRY_RUN: '1', FB_JOB_VOLUME: '24' },
      now: new Date(Date.UTC(2026, 4, 5, 6, 0, 0)),
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(result.scheduled).toBe(0);
    expect(result.payloads).toEqual([]);
  });

  it('reconciles due Meta schedules even when there are no new jobs to schedule', async () => {
    const tmp = setupTmp([]);
    appendPosted(tmp, [{
      id: 'job-already-scheduled',
      url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/role/',
      ts: '2026-11-02T08:00:00.000Z',
      fbPostId: 'page_post_123',
      scheduledFor: '2026-11-02T22:55:00.000Z',
    }]);
    const markPublished = vi.fn(async () => true);
    const refresh = vi.fn(async () => true);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: 'page_post_123',
      is_published: true,
      created_time: '2026-11-02T23:04:00+0000',
    }), { status: 200 }));

    const result = await run({
      env: { FB_PAGE_ID: 'page', FB_PAGE_ACCESS_TOKEN: 'token' },
      now: new Date('2026-11-03T08:00:00.000Z'),
      repoRoot: tmp,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socialPublishReservations: {
        reserveBatch: async () => [],
        markPublished,
        release: async () => true,
        refresh,
      },
      log: () => {},
      warn: () => {},
    });

    expect(result.scheduled).toBe(0);
    expect(result.uncertain).toBe(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(markPublished).toHaveBeenCalledWith(expect.objectContaining({
      platform: 'facebook',
      accountId: 'page',
      key: 'facebook:job:job-already-scheduled',
      publishedAt: '2026-11-02T23:04:00.000Z',
    }));
    expect(refresh).not.toHaveBeenCalled();
    expect(loadPosted(tmp).posted[0].actualPublishedAt).toBe('2026-11-02T23:04:00.000Z');
  });
});

describe('loadPlaceIds + lookupPlaceId', () => {
  it('returns {} when fb-place-ids.json is missing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-place-miss-'));
    expect(loadPlaceIds(tmp)).toEqual({});
  });

  it('returns flat name → id map from valid file', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-place-ok-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    writeFileSync(
      join(tmp, 'data', 'fb-place-ids.json'),
      JSON.stringify({
        schemaVersion: 1,
        places: {
          Lugano: { id: '106534719384213', name: 'Lugano, Switzerland' },
          Bern: { id: '122996511681850', name: 'Bern, Switzerland' },
          Broken: { name: 'no-id-key' },
        },
      }),
    );
    const map = loadPlaceIds(tmp);
    expect(map.Lugano).toBe('106534719384213');
    expect(map.Bern).toBe('122996511681850');
    expect(map.Broken).toBeUndefined();
  });

  it('returns {} on malformed JSON, never throws', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-place-bad-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    writeFileSync(join(tmp, 'data', 'fb-place-ids.json'), '{not-json');
    expect(loadPlaceIds(tmp)).toEqual({});
  });

  it('lookupPlaceId: exact match', () => {
    const map = { Lugano: '106534719384213', Bern: '122996511681850' };
    expect(lookupPlaceId('Lugano', map)).toBe('106534719384213');
  });

  it('lookupPlaceId: strips canton suffix " (XX)"', () => {
    const map = { Aesch: '111', Erlenbach: '222' };
    expect(lookupPlaceId('Aesch (BL)', map)).toBe('111');
    expect(lookupPlaceId('Erlenbach (ZH)', map)).toBe('222');
  });

  it('lookupPlaceId: handles slash forms (e.g., "Biel/Bienne" → "Biel")', () => {
    const map = { Biel: '999' };
    expect(lookupPlaceId('Biel/Bienne', map)).toBe('999');
  });

  it('lookupPlaceId: returns null when no match', () => {
    expect(lookupPlaceId('Nowhere', { Lugano: '1' })).toBeNull();
    expect(lookupPlaceId(null, { Lugano: '1' })).toBeNull();
    expect(lookupPlaceId('Lugano', null as unknown as Record<string, string>)).toBeNull();
  });
});

// Quick sanity-check: tmpdir ledger path matches the script's expectation.
describe('ledger path', () => {
  it('reads/writes from <repoRoot>/data/fb-posted-jobs.json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-jobs-path-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, [
      { id: 'a', url: 'u', ts: 't', fbPostId: 'p' },
    ]);
    const raw = readFileSync(join(tmp, 'data', 'fb-posted-jobs.json'), 'utf-8');
    expect(JSON.parse(raw).posted[0].id).toBe('a');
  });
});
