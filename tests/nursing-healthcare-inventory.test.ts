import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { aggregateNursingJobs } from '../build-plugins/nursingJobsAggregate';
import { renderNursingFeaturedJobsForTest } from '../build-plugins/nursingLandingsPlugin';

it.each([2, 3])('renders the full TI inventory with %i private-clinic jobs', (privateCount) => {
  const root = mkdtempSync(join(tmpdir(), 'nursing-inventory-'));
  const date = '2026-12-26T00:00:00Z';
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'jobs.json'), JSON.stringify(
      Array.from({ length: 54 }, (_, index) => ({
        id: `health-${index}`,
        slug: `health-${index}`,
        title: 'Infermiere diplomato',
        canton: 'TI',
        company: index < privateCount ? 'Clinica Luganese Moncucco'
          : index === 3 ? 'Ente Ospedaliero Cantonale (EOC)'
            : index === 4 ? 'Organizzazione Sociopsichiatrica Cantonale (OSC) — Cantone Ticino'
              : 'Datore sconosciuto',
        firstSeenAt: date,
        postedDate: date,
      })),
    ));
    const snapshots = aggregateNursingJobs(root, Date.parse(date));
    const snapshot = snapshots['healthcare-ticino'];
    const html = renderNursingFeaturedJobsForTest('healthcare-ticino', 'it', snapshot);
    const page = new JSDOM(html).window.document;
    const groups = Array.from(page.querySelectorAll('section > section'));
    expect(snapshot.liveCount).toBe(54);
    expect(snapshot.featured).toHaveLength(3);
    expect(snapshots.nurses.jobs).toBeUndefined();
    expect(page.querySelectorAll('article')).toHaveLength(snapshot.liveCount);
    expect(groups[0].querySelector('h3')?.textContent).toBe(
      privateCount === 3 ? 'Cliniche private' : 'Ospedali pubblici (EOC)',
    );
    const privateGroup = groups.find((group) => group.querySelector('h3')?.textContent === 'Cliniche private');
    expect(privateGroup?.querySelectorAll('article')).toHaveLength(privateCount);
    expect(privateGroup?.textContent).toContain('Clinica Luganese Moncucco');
    expect(groups.at(-1)?.textContent).toContain('Organizzazione Sociopsichiatrica Cantonale');
    expect(groups.at(-1)?.textContent).toContain('Datore sconosciuto');
    expect(page.querySelector('a[href="/cerca-lavoro-ticino/infermieri/"]')).not.toBeNull();
    expect(page.querySelector('a[href="/cerca-lavoro-ticino/case-anziani/"]')).not.toBeNull();
  } finally {
    rmSync(root, { recursive: true });
  }
});
