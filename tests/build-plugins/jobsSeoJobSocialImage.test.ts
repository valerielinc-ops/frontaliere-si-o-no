import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  copyProvenLandscapeOg,
  prepareLandscapeOgInventory,
  renderJobOgImages,
} from '../../build-plugins/jobOgImagesPlugin';
import { activeJobOgImageMetadata } from '../../build-plugins/shared/jobOgImageVersion.mjs';
import { certifyLandscapeCoverage } from '../../build-plugins/shared/jobOgLandscapeProof';
import { selectJobOgPhoto } from '../../build-plugins/shared/jobPhotoClassification';
import { JOB_EMPLOYMENT_LABELS_BY_LOCALE } from '../../scripts/lib/job-employment-type.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
const CARD_SOURCE = fs.readFileSync(path.join(ROOT, 'build-plugins/jobOgImagesPlugin.ts'), 'utf8');
const OG_URL_SOURCE = fs.readFileSync(path.join(ROOT, 'build-plugins/shared/jobOgImageVersion.mjs'), 'utf8');
const ACTIVE_JOB_HEAD_START = SOURCE.indexOf('<meta property="og:type" content="article">');
const ACTIVE_JOB_HEAD_END = SOURCE.indexOf('<link rel="canonical" href="${effectiveCanonicalUrl}">', ACTIVE_JOB_HEAD_START);
const ACTIVE_JOB_HEAD = SOURCE.slice(ACTIVE_JOB_HEAD_START, ACTIVE_JOB_HEAD_END);

describe('active job social image metadata', () => {
  it('rejects a same-run admission for different jobs data or a previous attempt', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'landscape-admission-'));
    const slug = 'verified-build-job';
    const job = {
      id: slug, slug, slugByLocale: { it: slug },
      title: 'Tecnico', titleByLocale: { it: 'Tecnico' },
      company: 'Esempio SA', location: 'Lugano', sourceLang: 'it',
    };
    try {
      fs.symlinkSync(path.join(ROOT, 'public'), path.join(root, 'public'), 'dir');
      fs.symlinkSync(path.join(ROOT, 'build-plugins'), path.join(root, 'build-plugins'), 'dir');
      fs.mkdirSync(path.join(root, 'data'));
      const dataset = JSON.stringify([job]);
      fs.writeFileSync(path.join(root, 'data/jobs.json'), dataset);
      const plan = prepareLandscapeOgInventory(root, [job]);
      const admission = path.join(root, 'admission.json');
      const proof = {
        sourceRunId: '123', sourceRunAttempt: '2', sourceSha: 'a'.repeat(40),
        snapshotSha256: createHash('sha256').update(dataset).digest('hex'),
        jobsDescriptorKeys: plan.inventory.jobs,
        archiveDescriptorKey: plan.inventory.archive,
        slugToCacheName: Object.fromEntries(plan.files),
        coverageReceiptSha256: '',
      };
      const copy = () => copyProvenLandscapeOg(root, [job], path.join(root, 'dist'));
      vi.stubEnv('JOB_OG_LANDSCAPE_ENABLED', '1');
      vi.stubEnv('JOB_OG_LANDSCAPE_ADMISSION_FILE', admission);
      vi.stubEnv('GITHUB_RUN_ID', '123');
      vi.stubEnv('GITHUB_RUN_ATTEMPT', '2');
      vi.stubEnv('GITHUB_SHA', proof.sourceSha);
      fs.writeFileSync(admission, JSON.stringify({ ...proof, sourceRunAttempt: '1' }));
      expect(copy).toThrow(/build run and attempt/u);
      fs.writeFileSync(admission, JSON.stringify({ ...proof, snapshotSha256: '0'.repeat(64) }));
      expect(copy).toThrow(/jobs snapshot/u);
      fs.writeFileSync(admission, JSON.stringify({ ...proof, slugToCacheName: {} }));
      expect(copy).toThrow(/descriptor is missing/u);
      expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps portrait metadata by default and selects landscape only for a proven copied card', () => {
    expect(SOURCE).toContain('const italianJobTitle = getItalianJobTitle(job)');
    expect(SOURCE).toContain('const italianJobPhoto = italianJobTitle');
    expect(SOURCE).toContain("process.env.JOB_OG_LANDSCAPE_ENABLED === '1'");
    expect(SOURCE).toContain('copyProvenLandscapeOg(rootDir, activeJobsToRender, distDir)');
    expect(SOURCE).toContain('landscapeJobImageSlugs.has(perLocaleSlug.it)');
    expect(SOURCE).toContain('activeJobOgImageMetadata(');
    expect(SOURCE).toContain('useLandscapeJobImage,');
    expect(SOURCE).toContain('const jobOgMetadata = italianJobPhoto');
    expect(OG_URL_SOURCE).toContain('versionedJobOgImageUrl(');
    expect(OG_URL_SOURCE).toContain('versionedJobOgLandscapeImageUrl(');
    expect(SOURCE).toContain('jobOgLogoFingerprint(job.companyKey)');
    expect(SOURCE).toContain('const socialImage = italianJobImageUrl || `${BASE_URL}/og-image.png`');
    expect(SOURCE).toContain('const socialImageWidth = jobOgMetadata?.width ?? 1200');
    expect(SOURCE).toContain('const socialImageHeight = jobOgMetadata?.height ?? 630');
    expect(SOURCE).toContain("const socialImageType = jobOgMetadata?.type ?? 'image/png'");
    expect(ACTIVE_JOB_HEAD).toContain('<meta property="og:image" content="${socialImage}">');
    expect(ACTIVE_JOB_HEAD).toContain('<meta property="og:image:width" content="${socialImageWidth}">');
    expect(ACTIVE_JOB_HEAD).toContain('<meta property="og:image:height" content="${socialImageHeight}">');
    expect(ACTIVE_JOB_HEAD).toContain('<meta property="og:image:type" content="${socialImageType}">');
  });

  it('emits a landscape URL only after copying its exact certified bytes, and falls back to portrait without proof', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'job-og-social-layout-'));
    const previousFlag = process.env.JOB_OG_LANDSCAPE_ENABLED;
    const slug = `synthetic-proof-layout-${'long-job-title-'.repeat(9)}job`;
    const job = {
      id: 'synthetic-proof-layout-job-id',
      slug,
      slugByLocale: { it: slug },
      title: 'Consulente vendita',
      titleByLocale: { it: 'Consulente vendita' },
      company: 'Esempio SA',
      location: 'Lugano',
      sourceLang: 'it',
    };
    try {
      const cacheRoot = path.join(scratch, 'landscape-cache');
      const plan = prepareLandscapeOgInventory(ROOT, [job], cacheRoot);
      expect(plan.files.get(slug)).toMatch(/^[a-f0-9]{64}\.v\d+-landscape\.webp$/u);
      await renderJobOgImages(ROOT, [job], {
        format: 'landscape', cacheRoot, outDir: null, cacheOnly: true, strict: true,
      });
      await certifyLandscapeCoverage(plan.directory, plan.inventory);

      delete process.env.JOB_OG_LANDSCAPE_ENABLED;
      const disabledDist = path.join(scratch, 'disabled-dist');
      expect(copyProvenLandscapeOg(ROOT, [job], disabledDist, cacheRoot).size).toBe(0);
      expect(fs.existsSync(path.join(disabledDist, 'og/jobs-landscape', `${slug}.webp`))).toBe(false);

      process.env.JOB_OG_LANDSCAPE_ENABLED = '1';
      const landscapeDist = path.join(scratch, 'landscape-dist');
      const provenSlugs = copyProvenLandscapeOg(ROOT, [job], landscapeDist, cacheRoot);
      const photo = selectJobOgPhoto(job, slug);
      const landscapeMetadata = activeJobOgImageMetadata(
        'https://frontaliereticino.ch', slug, photo.urlPhotoKey, undefined, provenSlugs.has(slug),
      );
      const landscapeTarget = path.join(landscapeDist, new URL(landscapeMetadata.url!).pathname.slice(1));
      expect(provenSlugs.has(slug)).toBe(true);
      expect(new URL(landscapeMetadata.url!).pathname).toBe(`/og/jobs-landscape/${slug}.webp`);
      expect(landscapeMetadata).toMatchObject({ width: 1200, height: 630, type: 'image/webp' });
      expect(fs.readFileSync(landscapeTarget)).toEqual(
        fs.readFileSync(path.join(plan.directory, plan.files.get(slug)!)),
      );

      const noProofDist = path.join(scratch, 'no-proof-dist');
      const noProofSlugs = copyProvenLandscapeOg(
        ROOT, [job], noProofDist, path.join(scratch, 'missing-proof-cache'),
      );
      const portraitDist = path.join(scratch, 'portrait-dist');
      await renderJobOgImages(ROOT, [job], {
        format: 'portrait', cacheRoot: path.join(scratch, 'portrait-cache'),
        outDir: portraitDist, strict: true,
      });
      const portraitMetadata = activeJobOgImageMetadata(
        'https://frontaliereticino.ch', slug, photo.urlPhotoKey, undefined, noProofSlugs.has(slug),
      );
      const portraitTarget = path.join(portraitDist, new URL(portraitMetadata.url!).pathname.slice(1));
      expect(noProofSlugs.size).toBe(0);
      expect(portraitMetadata).toMatchObject({ width: 1080, height: 1350, type: 'image/webp' });
      expect(new URL(portraitMetadata.url!).pathname).toBe(`/og/jobs/${slug}.webp`);
      expect(fs.existsSync(portraitTarget)).toBe(true);
      expect(fs.existsSync(path.join(noProofDist, 'og/jobs-landscape', `${slug}.webp`))).toBe(false);
    } finally {
      if (previousFlag === undefined) delete process.env.JOB_OG_LANDSCAPE_ENABLED;
      else process.env.JOB_OG_LANDSCAPE_ENABLED = previousFlag;
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('uses a verified Italian title in the Italian link preview', () => {
    expect(SOURCE).toContain("const socialTitle = locale === 'it'");
    expect(SOURCE).toContain("stripLiteralMarkdownFromTitle(getItalianJobTitle(job)) || 'Offerta di lavoro'");
    expect(SOURCE).toContain('const ogTitle = composeSerpJobTitle(socialTitle, ');
    expect(ACTIVE_JOB_HEAD).toContain('<meta property="og:title" content="${esc(ogTitle)}">');
  });

  it('includes the chosen social image in the incremental page input', () => {
    const start = SOURCE.indexOf('const activeJobManifestInput = incrementalManifests');
    const end = SOURCE.indexOf('const activeJobReuseInput =', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(SOURCE.slice(start, end)).toContain('socialImage,');
  });

  it('renders only the verified Italian title into the image', () => {
    expect(CARD_SOURCE).toContain('const italianTitle = getItalianJobTitle(job)');
    expect(CARD_SOURCE).toContain('if (!slug || !italianTitle)');
    expect(CARD_SOURCE).toContain('title: truncateText(italianTitle, 82)');
  });

  it('renders the card with Italian employment labels', () => {
    expect(CARD_SOURCE).toContain('const EMPLOYMENT_LABEL_IT: Record<string, string> = JOB_EMPLOYMENT_LABELS_BY_LOCALE.it');
    expect(JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.PART_TIME).toBe('Tempo parziale');
    expect(JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.INTERN).toBe('Tirocinio');
    expect(Object.values(JOB_EMPLOYMENT_LABELS_BY_LOCALE.it)).not.toContain('Part-time');
  });
});
