import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertNoRetiredJobTitle, namesRetiredJobTitle, RETIRED_JOB_TITLES } from '../build-plugins/shared/retiredJobTitleGate';

const page = (title: string, heading = title) =>
  `<!doctype html><html><head><title>${title} | Frontaliere Ticino</title></head><body><h1 class="x">${heading}</h1></body></html>`;

// Article texts are free to quote the words; symlinks point at them.
const ARTICLE_TEXTS = path.join('packages', 'articles', 'content');
const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  if (entry.isDirectory()) return file === ARTICLE_TEXTS ? [] : sourceFiles(file);
  return entry.isFile() && /\.(?:ts|tsx|js|mjs)$/.test(entry.name) ? [file] : [];
});
/** Everything that writes or serves a page: the build, the app, the article engine, the Worker. */
const PAGE_SOURCES = ['build-plugins', 'components', 'services', 'packages/articles', 'infra/cloudflare-worker'];

describe('retired unverified-job titles', () => {
  it.each(RETIRED_JOB_TITLES)('stops the build when a page is called «%s»', (title) => {
    expect(() => assertNoRetiredJobTitle(page(`${title} — Acme`), '/x/')).toThrow(/unverified job reference/);
    expect(() => assertNoRetiredJobTitle(page('Cuoco', `${title}, Lugano`), '/x/')).toThrow(/unverified job reference/);
  });

  it.each([
    'Référence d&#39;emploi non vérifiée', "Référence d'emploi non vérifiée", 'R&eacute;f&eacute;rence d&rsquo;emploi non v&eacute;rifi&eacute;e',
    'Unbest&auml;tigte Stellenreferenz', 'OFFERTA NON VERIFICATA',
  ])('recognises %s however it is written', (title) => {
    expect(namesRetiredJobTitle(title)).toBe(true);
  });

  it('lets every other page through, also one that quotes the words in its text', () => {
    expect(() => assertNoRetiredJobTitle(`${page('Lavoro a Lugano: offerte attive')}<p>Offerta non verificata</p>`, '/x/')).not.toThrow();
    expect(() => assertNoRetiredJobTitle('<p>no title</p>', '/x/')).not.toThrow();
  });

  it('checks every page and every edge record the jobs plugin writes', () => {
    const plugin = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const writers = [...plugin.matchAll(/\bcollector\.add\w*\(/g)];
    expect(writers.length).toBeGreaterThan(0);
    for (const { index } of writers) {
      expect(plugin.slice(index - 160, index)).toContain('assertNoRetiredJobTitle(content, filePath);');
    }
    expect(plugin).toMatch(/assertNoRetiredJobTitle\([^\n]+\n\s*const added = writer\.addPage\(/);
  });

  it.each(PAGE_SOURCES)('keeps the words out of %s', (dir) => {
    const files = sourceFiles(dir).filter((file) => path.basename(file) !== 'retiredJobTitleGate.ts');
    expect(files.length).toBeGreaterThan(4);
    expect(files.filter((file) => namesRetiredJobTitle(fs.readFileSync(file, 'utf8')))).toEqual([]);
  });
});
