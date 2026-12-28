import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writePrivateReport } from '../scripts/ci/audit-active-jobposting-title-locale.mjs';
import {
  auditFinalJobPostingTitles,
  classifyFinalJobPostingTitle,
} from '../scripts/lib/jobposting-title-locale-audit.mjs';

function page(title: string) {
  return `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title,
    datePosted: '2026-12-28',
  })}</script>`;
}

const normalJob = {
  slug: 'private-synthetic-normal',
  sourceLang: 'de',
  titleByLocale: {
    de: 'Betriebsleiter Logistik',
    it: 'Direttore operativo logistica',
    en: 'Operations director logistics',
    fr: 'Directeur opérationnel logistique',
  },
};

const untranslatedJob = {
  slug: 'private-synthetic-copy',
  sourceLang: 'de',
  titleByLocale: {
    de: 'Betriebsleiter Logistik',
    it: 'Betriebsleiter Logistik',
  },
};

const truncatedJob = {
  slug: 'private-synthetic-truncated',
  sourceLang: 'it',
  title: 'Macchinista M1, M2,M3',
  titleByLocale: { it: 'Macchinista M1, M2,M3', en: 'M1, M2' },
};

describe('final JobPosting title locale audit', () => {
  it('accepts a normal translated title from the final HTML', () => {
    expect(classifyFinalJobPostingTitle({
      html: page('Direttore operativo logistica'),
      job: normalJob,
      locale: 'it',
    })).toBe('eligibleTranslated');
  });

  it('excludes source-copy titles from the translated population', () => {
    expect(classifyFinalJobPostingTitle({
      html: page('Betriebsleiter Logistik'),
      job: untranslatedJob,
      locale: 'it',
    })).toBe('excludedUntranslated');
  });

  it('excludes a truncated translation even when the renderer fell back to the source title', () => {
    expect(classifyFinalJobPostingTitle({
      html: page('Macchinista M1, M2,M3'),
      job: truncatedJob,
      locale: 'en',
    })).toBe('excludedTruncated');
  });

  it('keeps only aggregate fields in the private report schema', () => {
    const report = auditFinalJobPostingTitles({
      sidecar: {
        pages: [
          { locale: 'it', path: '/synthetic/normal/' },
          { locale: 'it', path: '/synthetic/copy/' },
          { locale: 'en', path: '/synthetic/truncated/' },
        ],
      },
      readPage: (route: string) => ({
        '/synthetic/normal/': page('Direttore operativo logistica'),
        '/synthetic/copy/': page('Betriebsleiter Logistik'),
        '/synthetic/truncated/': page('Macchinista M1, M2,M3'),
      } as Record<string, string>)[route] ?? null,
      jobForPage: (entry: { path: string }) => ({
        '/synthetic/normal/': normalJob,
        '/synthetic/copy/': untranslatedJob,
        '/synthetic/truncated/': truncatedJob,
      } as Record<string, object>)[entry.path] ?? null,
    });

    expect(report.totals).toMatchObject({
      activePages: 3,
      eligibleTranslated: 1,
      excludedUntranslated: 1,
      excludedTruncated: 1,
      unknown: 0,
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('Direttore operativo logistica');
    expect(serialized).not.toContain('Betriebsleiter Logistik');
    expect(serialized).not.toContain('private-synthetic');
    expect(serialized).not.toContain('/synthetic/');
  });

  it('writes the report outside the repository with owner-only permissions', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jobposting-title-audit-'));
    const target = path.join(dir, 'private-report.json');
    try {
      writePrivateReport(target, { schemaVersion: 1, totals: { eligibleTranslated: 1 } });
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ schemaVersion: 1, totals: { eligibleTranslated: 1 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses report paths inside the repository', () => {
    const dir = path.join(process.cwd(), '.title-audit-private-test-dir');
    const target = path.join(dir, 'private-report.json');
    expect(() => writePrivateReport(target, {})).toThrow('report path must be outside the repository');
    expect(existsSync(dir)).toBe(false);
  });
});
