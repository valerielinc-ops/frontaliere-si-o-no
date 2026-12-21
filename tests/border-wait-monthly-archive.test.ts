// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { compactBorderWaitArchiveDay, readBorderWaitArchive, writeBorderWaitArchive } from '../scripts/lib/border-wait-monthly-archive.mjs';
import { generateBorderWaitArchives } from '../build-plugins/borderWaitPagesPlugin';
import { buildArchivePath } from '../build-plugins/borderWaitData';
import { htmlHasIndexableRobots } from '../build-plugins/shared/incrementalHtmlReuse.mjs';
const today = new Date();
const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
const previousDay = new Date(monthStart.getTime() - 86400000).toISOString().slice(0, 10);
const now = today.toISOString().slice(0, 10);
const row = (date = previousDay, avg = 12) => ({ date, perCrossing: { gaggiolo: Array.from({ length: 24 }, () => ({ avg, min: 0, max: 20, samples: 3, waitQuality: 'live', providerSamples: { tomtom: 3 } })) } });

describe('durable border-wait monthly facts', () => {
  it('indexes an observed zero but not crossings with no observations in the month', () => {
    const pages = generateBorderWaitArchives({ history: [row(previousDay, 0)], today });
    expect(Object.keys(pages)).toHaveLength(20);
    for (const [url, html] of Object.entries(pages)) {
      expect(htmlHasIndexableRobots(html), url).toBe(url.includes('/gaggiolo/'));
      expect(html).toContain(`https://frontaliereticino.ch${url}`);
    }
    const source = fs.readFileSync(new URL('../build-plugins/borderWaitPagesPlugin.ts', import.meta.url), 'utf8');
    const writer = source.slice(source.indexOf('for (const [path, html] of Object.entries(archives))'));
    expect(writer).toContain('if (htmlHasIndexableRobots(html)) sitemapPaths.push(path)');
  });
  it('marks legacy-only archive pages noindex and indexes an attested zero', () => {
    const legacy = { date: previousDay, perCrossing: { gaggiolo: [{ avg: 5 }] } };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const archivePath = buildArchivePath(locale, 'gaggiolo', previousDay.slice(0, 7));
      const withoutEvidence = generateBorderWaitArchives({ history: [legacy], today })[archivePath];
      expect(withoutEvidence).toContain('<meta name=robots content=noindex,follow>');
      const withZero = generateBorderWaitArchives({ history: [row(previousDay, 0)], today })[archivePath];
      expect(htmlHasIndexableRobots(withZero)).toBe(true);
    }
  });

  it('stages monthly facts in every active workflow that directly invokes a collector entry point', () => {
    const workflowsDir = new URL('../.github/workflows/', import.meta.url);
    const writers = fs.readdirSync(workflowsDir).filter((file) => /\.ya?ml$/.test(file)).map((file) => {
      const workflow = parse(fs.readFileSync(new URL(file, workflowsDir), 'utf8'));
      const commands = Object.values(workflow?.jobs || {}).flatMap((job: any) => (job.steps || []).map((step: any) => step.run).filter((run: unknown): run is string => typeof run === 'string'));
      return { file, commands };
    }).filter(({ commands }) => commands.some((run) => /^\s*node scripts\/(?:collect-traffic|snapshot-border-wait-history)\.mjs\b/m.test(run)));
    expect(writers.length).toBeGreaterThan(0);
    for (const { file, commands } of writers) {
      const stages = commands.flatMap((run) => [...run.matchAll(/\bgit add ([^\n]+)/g)].map((match) => match[1]));
      expect(stages.length, file).toBeGreaterThan(0);
      for (const stage of stages) expect(stage, file).toContain('data/border-wait-archive');
    }
  });

  it('keeps only observed hourly means for archive crossings, including zero', () => {
    const compact = compactBorderWaitArchiveDay({ ...row(previousDay, 0), privateData: 'discard', perCrossing: { ...row(previousDay, 0).perCrossing, unrelated: [{ avg: 999 }] } });
    expect(compact.perCrossing.gaggiolo[0]).toEqual({ avg: 0, waitQuality: 'live', samples: 3, providerSamples: { tomtom: 3 } });
    expect(Object.keys(compact.perCrossing)).toEqual(['gaggiolo']);
    expect(compact).not.toHaveProperty('privateData');
    expect(compactBorderWaitArchiveDay({ date: previousDay, perCrossing: {} })).toBeNull();
  });

  it('keeps legacy cells readable while excluding them from monthly averages and sample counts', () => {
    const day = row();
    const legacyDay = { ...day, perCrossing: { gaggiolo: day.perCrossing.gaggiolo.map(() => ({ avg: 999 })) } };
    const legacyArchive = compactBorderWaitArchiveDay(legacyDay);
    expect(legacyArchive.perCrossing.gaggiolo[0]).toEqual({ avg: 999 });

    const earlier = new Date(Date.parse(previousDay) - 86_400_000).toISOString().slice(0, 10);
    const archives = generateBorderWaitArchives({ history: [day, { ...legacyArchive, date: earlier }], today });
    const italian = Object.entries(archives).find(([url]) => url.startsWith('/traffico-dogane/gaggiolo/'))?.[1];
    expect(italian).toContain('media 12 min');
    expect(italian).toContain('Campioni verificati · 72');
    expect(italian).not.toContain('999 min');
  });

  it.each([
    ['it', 'Rispetto a', 'Nessuna misura verificata disponibile'],
    ['en', 'Compared with', 'No verified measurements are available'],
    ['de', 'Gegenüber', 'keine geprüften Messungen vor'],
    ['fr', 'Par rapport à', 'Aucune mesure vérifiée disponible'],
  ] as const)('%s compares only attested months using the same sample weights as the tile', (locale, comparison, unavailable) => {
    const prevDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 0)).toISOString().slice(0, 10);
    const current = { date: previousDay, perCrossing: {
      gaggiolo: [
        { avg: 4, samples: 1, waitQuality: 'live' },
        { avg: 24, samples: 9, waitQuality: 'live' },
        { avg: 999 },
      ],
    } };
    const legacy = { date: prevDate, perCrossing: { gaggiolo: [{ avg: 888 }] } };
    const attested = { date: prevDate, perCrossing: { gaggiolo: [{ avg: 9, samples: 2, waitQuality: 'live' }] } };
    const currentPath = buildArchivePath(locale, 'gaggiolo', previousDay.slice(0, 7));
    const previousPath = buildArchivePath(locale, 'gaggiolo', prevDate.slice(0, 7));
    const withoutEvidence = generateBorderWaitArchives({ history: [current, legacy], today });
    expect(withoutEvidence[previousPath]).toContain(unavailable);
    expect(withoutEvidence[previousPath]).not.toMatch(/888 min|TomTom|15 (minuti|minuten|minutes)/i);
    expect(withoutEvidence[currentPath]).not.toContain(comparison);

    const verified = generateBorderWaitArchives({ history: [current, attested], today })[currentPath];
    const insight = verified.match(new RegExp(`${comparison}[^<]*`))?.[0];
    expect(insight).toContain('9 min');
    expect(insight).toContain('22 min');
    expect(verified).toContain('· 10</small>');
    expect(verified).not.toMatch(/999 min|TomTom|15 (minuti|minuten|minutes)/i);
    expect(verified).toContain(`https://frontaliereticino.ch${currentPath}`);
  });

  it('retains closed months after daily files disappear, without archiving the current month', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'border-archive-'));
    const history = path.join(root, 'history'); const archive = path.join(root, 'archive');
    fs.mkdirSync(history);
    try {
      const old = path.join(history, `${previousDay}.json`);
      fs.writeFileSync(old, JSON.stringify(row()));
      fs.writeFileSync(path.join(history, `${now}.json`), JSON.stringify(row(now)));
      expect(writeBorderWaitArchive(history, archive, now)).toBe(1);
      expect(writeBorderWaitArchive(history, archive, now)).toBe(0);
      fs.unlinkSync(old);
      writeBorderWaitArchive(history, archive, now);
      expect(readBorderWaitArchive(archive)).toEqual([compactBorderWaitArchiveDay(row())]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('preserves archive rendering and lets the rolling snapshot replace overlapping dates once', () => {
    const day = row(); const compact = compactBorderWaitArchiveDay(day);
    const rawPages = generateBorderWaitArchives({ history: [day], today });
    expect(generateBorderWaitArchives({ history: [compact], today })).toEqual(rawPages);
    expect(generateBorderWaitArchives({ history: [compact, row(previousDay, 9)], today })).toEqual(generateBorderWaitArchives({ history: [row(previousDay, 9)], today }));
    expect(Object.keys(rawPages)).toHaveLength(20);
  });
});
