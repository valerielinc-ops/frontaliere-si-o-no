import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_REQUESTS,
  DEFAULT_REFRESH_HOURS,
  FAMILY_SPARSE,
  loadResidentialMembers,
  parseResidentialMembers,
  unionSparse,
} from '../scripts/residential/members.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
type Member = { member: string; fetcher: string; family?: string; crawl?: { module: string; export: string }; sparse: string[] };
const workdayMembers = () => (loadResidentialMembers() as Member[]).filter((entry) => entry.family === 'workday');

describe('workday members in the residential registry', () => {
  it('registers the 40 Workday members that the datacenter egress cannot read, with the shared fetcher', () => {
    const members = workdayMembers();
    expect(members).toHaveLength(40);
    for (const entry of members) {
      expect(entry.fetcher).toBe('scripts/residential/workday-store.mjs');
    }
    for (const name of ['roche', 'lonza', 'novartis', 'swisscom-sede-ticino', 'trumpf-schweiz', 'kone', 'julius-baer', 'otis', 'medtronic']) {
      expect(members.map((entry) => entry.member)).toContain(name);
    }
    expect(loadResidentialMembers().map((entry: Member) => entry.member)).toContain('alten');
  });

  it('every member points at a crawl function that its module really exports', () => {
    for (const entry of workdayMembers()) {
      const crawl = entry.crawl as { module: string; export: string };
      const source = fs.readFileSync(path.join(ROOT, crawl.module), 'utf8');
      const declared = new RegExp(`export\\s+(?:async\\s+function\\s+${crawl.export}\\b|const\\s+${crawl.export}\\b)`).test(source);
      expect(`${entry.member}:${declared}`).toBe(`${entry.member}:true`);
    }
  });

  it('gives each member its own crawl function (no two members share a crawl)', () => {
    const keys = workdayMembers().map((entry) => `${entry.crawl?.module}#${entry.crawl?.export}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('the sparse union adds the family set once, never the heavy data trees', () => {
    const union = unionSparse(loadResidentialMembers()) as string[];
    for (const pattern of FAMILY_SPARSE.workday) expect(union.filter((entry) => entry === pattern)).toHaveLength(1);
    for (const pattern of union) expect(pattern).not.toMatch(/^\/(public|data\/jobs|packages\/articles\/content)(\/|$)/);
    expect(union).toContain('/data/swiss-postal-codes.json');
  });

  it('keeps the member identity the VM relies on: housekeeping scope and slice named after the member', () => {
    const dirWorkflows = path.join(ROOT, '.github', 'workflows');
    if (!fs.existsSync(dirWorkflows)) return; // sparse worktree without workflows: CI has them
    const text = fs.readdirSync(dirWorkflows)
      .filter((file) => /^crawler-group-\d+\.yml$/.test(file))
      .map((file) => fs.readFileSync(path.join(dirWorkflows, file), 'utf8'))
      .join('\n');
    // Confronto sulla sola coda del percorso della slice: il test legge i workflow, non i dati.
    for (const entry of workdayMembers()) {
      const sliceLine = new RegExp(`JOBS_SLICE_FILE: \\S*/by-crawler/${entry.member}\\.json\\n`);
      expect(`${entry.member}:${text.includes(`JOBS_HOUSEKEEPING_SCOPE: ${entry.member}\n`) && sliceLine.test(text)}`).toBe(`${entry.member}:true`);
    }
  });
});

describe('workday registry validation', () => {
  const good = { member: 'acme', fetcher: 'scripts/residential/workday-store.mjs', family: 'workday', crawl: { module: 'scripts/lib/acme-job-parser.mjs', export: 'fetchAllAcmeJobs' } };

  it('accepts a workday member and merges the family sparse set', () => {
    const [member] = parseResidentialMembers([good]) as Member[];
    expect(member.family).toBe('workday');
    expect(member.sparse).toEqual([...FAMILY_SPARSE.workday]);
    expect(DEFAULT_REFRESH_HOURS).toBe(20);
    expect(DEFAULT_MAX_REQUESTS).toBeGreaterThan(100);
  });

  it('rejects a workday member without crawl, a crawl outside parsers and update scripts, and bad limits', () => {
    const bad = [
      { ...good, member: 'nocrawl', crawl: undefined },
      { ...good, member: 'elsewhere', crawl: { module: 'scripts/ci/x.mjs', export: 'fetchAll' } },
      { ...good, member: 'traversal', crawl: { module: 'scripts/lib/../x-job-parser.mjs', export: 'fetchAll' } },
      { ...good, member: 'weirdexport', crawl: { module: good.crawl.module, export: 'a b' } },
      { ...good, member: 'hours', refreshHours: 0 },
      { ...good, member: 'requests', maxRequests: 99999 },
      { ...good, member: 'family', family: 'Bad Family' },
    ];
    let message = '';
    try {
      parseResidentialMembers(bad, { fetcherExists: () => true });
    } catch (error) {
      message = (error as Error).message;
    }
    for (const needle of ['nocrawl: un membro workday dichiara crawl', 'elsewhere: crawl deve essere', 'traversal: crawl deve essere', 'weirdexport: crawl deve essere', 'hours: refreshHours fuori', 'requests: maxRequests fuori', 'family: family non valida']) {
      expect(message).toContain(needle);
    }
  });

  it('rejects a crawl module that does not exist', () => {
    expect(() => parseResidentialMembers([good], { fetcherExists: (file: string) => file !== good.crawl.module })).toThrow(/modulo del crawl .* non esiste/);
  });

  it('keeps an old alten entry exactly as before (no new fields)', () => {
    const [alten] = parseResidentialMembers([{ member: 'alten', fetcher: 'scripts/residential/alten-snapshot.mjs', sparse: ['/services/'] }]) as Member[];
    expect(alten).toEqual({ member: 'alten', fetcher: 'scripts/residential/alten-snapshot.mjs', sparse: ['/services/'] });
  });
});
