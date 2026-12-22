import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JOB_SECTION_PATH_RX } from '../scripts/lib/job-section-path.mjs';

const read = (name: string) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

describe('job section path prefixes', () => {
  it('cover every published job section in every locale', () => {
    const sections = JSON.parse(read('scripts/lib/section-shard-slugs.json')) as Record<string, Record<string, string>>;
    const missing: string[] = [];
    for (const [section, slugs] of Object.entries(sections)) {
      if (section.startsWith('_') || section.startsWith('articoli')) continue;
      for (const [locale, slug] of Object.entries(slugs)) {
        const path = `${locale === 'it' ? '' : `${locale}/`}${slug}/some-job`;
        if (!JOB_SECTION_PATH_RX.test(path) || !JOB_SECTION_PATH_RX.test(`/${path}`)) missing.push(path);
      }
    }
    expect(missing).toEqual([]);
  });

  it('leave the other sections alone', () => {
    for (const path of ['articoli-frontaliere/x', 'de/grenzgaenger-artikel/x', 'guida-frontaliere/x', 'de/gehaelter-bern', 'en/cross-border-articles/x']) {
      expect(JOB_SECTION_PATH_RX.test(path)).toBe(false);
    }
  });

  it('are the ones used by the build and by the keep-list refresh', () => {
    expect(read('build-plugins/jobsSeoPagesPlugin.ts')).toContain('if (!JOB_SECTION_PATH_RX.test(relPath)) return true;');
    expect(read('scripts/refresh-noslash-keep.mjs')).toContain("from './lib/job-section-path.mjs'");
  });
});
