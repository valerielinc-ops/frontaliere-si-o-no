import { describe, expect, it, vi } from 'vitest';
import { checkJobSupply, countJobRoom, countNewJobs, previousBusinessDay } from '../scripts/ci/check-job-supply.mjs';

const now = new Date('2026-12-16T03:00:00Z');
const date = '2026-12-15';
const history = (added: number) => ({ entries: [{ date, added }] });
const jobRoom = (companyKeys: string[]) => ({
  crawlerKey: 'seco-jobroom',
  jobs: companyKeys.map((companyKey) => ({ companyKey })),
});

function inputs(added: number, companyKeys: string[]) {
  const report = vi.fn(async (_issue: { title: string }) => ({ persisted: true }));
  const read = vi.fn((path: string): unknown => path.endsWith(`/${date}.json`) ? history(added) : jobRoom(companyKeys));
  return { now, report, read, log: vi.fn() };
}

describe('job supply monitor', () => {
  it('signals the historical low-volume case and zero Job-Room independently', async () => {
    const args = inputs(34, ['another-employer']);
    expect(await checkJobSupply(args)).toBe(0);
    expect(args.report.mock.calls.map(([issue]) => issue.title)).toEqual([
      'Annunci nuovi sotto la soglia feriale',
      'Job-Room senza annunci nel catalogo',
    ]);
  });

  it('accepts normal data and the exact volume boundary', async () => {
    const args = inputs(300, ['seco-jobroom']);
    expect(await checkJobSupply(args)).toBe(0);
    expect(args.report).not.toHaveBeenCalled();
  });

  it('logs dry-run alerts without reporting either issue', async () => {
    const args = inputs(34, []);
    expect(await checkJobSupply({ ...args, dryRun: true })).toBe(0);
    expect(args.report).not.toHaveBeenCalled();
    expect(args.log).toHaveBeenCalledTimes(2);
  });

  it('keeps unreadable inputs unknown and still checks the other source', async () => {
    const args = inputs(34, []);
    args.read.mockImplementationOnce(() => undefined);
    expect(await checkJobSupply(args)).toBe(0);
    expect(args.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'Job-Room senza annunci nel catalogo',
    }));
    expect(args.log).toHaveBeenCalledWith(expect.stringContaining('dato assente o non valido'));
    expect(countNewJobs(history(34), '2026-12-14')).toBeNull();
    expect(countJobRoom({ crawlerKey: 'seco-jobroom', jobs: [{}] })).toBeNull();
  });

  it('reports failed delivery without dropping the other alert', async () => {
    const args = inputs(34, []);
    args.report.mockResolvedValueOnce({ persisted: false });
    expect(await checkJobSupply(args)).toBe(1);
    expect(args.report).toHaveBeenCalledTimes(2);
  });

  it.each([
    '2026-12-26', '2026-12-27', '2026-12-28', '2027-01-02', '2027-01-07',
  ])('skips the non-working day before %s', (runDate) => {
    expect(previousBusinessDay(new Date(`${runDate}T01:00:00Z`))).toBeNull();
  });
});
