import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WriteCollector } from '../build-plugins/batchWrite';
import { assertNoRetiredJobTitle, namesRetiredJobTitle, RETIRED_JOB_TITLES } from '../build-plugins/shared/retiredJobTitleGate';

const page = (title: string, heading = title) =>
  `<!doctype html><html><head><title>${title} | Frontaliere Ticino</title></head><body><h1 class="x">${heading}</h1></body></html>`;

describe('retired unverified-job titles', () => {
  let dist: string;
  beforeEach(() => { dist = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-title-')); });
  afterEach(() => fs.rmSync(dist, { recursive: true, force: true }));

  it.each(RETIRED_JOB_TITLES)('stops the build when a page is called «%s»', (title) => {
    const collector = new WriteCollector({ distDir: dist, pluginName: 'any-plugin' });
    const file = path.join(dist, 'cerca-lavoro-ticino', 'x', 'index.html');
    expect(() => collector.add(file, page(`${title} — Acme`))).toThrow(/unverified job reference/);
    expect(() => collector.add(file, page('Cuoco', `${title}, Lugano`))).toThrow(/unverified job reference/);
  });

  it.each([
    'Référence d&#39;emploi non vérifiée', "Référence d'emploi non vérifiée", 'R&eacute;f&eacute;rence d&rsquo;emploi non v&eacute;rifi&eacute;e',
    'Unbest&auml;tigte Stellenreferenz', 'OFFERTA NON VERIFICATA',
  ])('recognises %s however it is written', (title) => {
    expect(namesRetiredJobTitle(title)).toBe(true);
  });

  it('lets every other page through, also one that quotes the words in its text', async () => {
    const collector = new WriteCollector({ distDir: dist, pluginName: 'any-plugin' });
    const file = path.join(dist, 'guida', 'index.html');
    collector.add(file, `${page('Lavoro a Lugano: offerte attive')}<p>Offerta non verificata</p>`);
    await collector.flush();
    expect(fs.readFileSync(file, 'utf8')).toContain('Lavoro a Lugano');
    expect(() => assertNoRetiredJobTitle('<p>no title</p>', '/x/')).not.toThrow();
  });

  it('keeps the words out of every renderer', () => {
    for (const file of ['build-plugins/jobsSeoPagesPlugin.ts', 'build-plugins/shared/unresolvedJobLanding.ts', 'build-plugins/shared/jobArchiveEvidence.ts', 'build-plugins/shared/expiredJobCoreHtml.ts', 'components/community/JobOrphanView.tsx']) {
      expect(namesRetiredJobTitle(fs.readFileSync(file, 'utf8')), file).toBe(false);
    }
    // The edge records do not pass through WriteCollector.
    expect(fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8')).toMatch(/assertNoRetiredJobTitle\([^\n]+\n\s*const added = writer\.addPage\(/);
  });
});
