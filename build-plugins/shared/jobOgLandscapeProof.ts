import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readImageDimensions } from '../../scripts/lib/company-logo-audit.mjs';
import { JOB_OG_LANDSCAPE_IMAGE_VERSION } from './jobOgImageVersion.mjs';
import { JOB_OG_LANDSCAPE_HEIGHT, JOB_OG_LANDSCAPE_WIDTH } from './jobOgLandscapeCard';

export const LANDSCAPE_COVERAGE_RECEIPT = '.landscape-coverage.json';
const SCHEMA = 1;
const MAX_CARD_BYTES = 2 * 1024 * 1024;

export type LandscapeInventory = { jobs: string[]; archive: string };
type CardProof = { sha256: string; bytes: number };
type CoverageReceipt = { schema: number; version: string; files: Record<string, CardProof> };

function inventoryNames(inventory: LandscapeInventory): string[] {
  const names = [...inventory.jobs, inventory.archive];
  if (!inventory.jobs.length || new Set(names).size !== names.length || names.some((name) => (
    !/^[A-Za-z0-9][A-Za-z0-9._-]*\.webp$/u.test(name)
    || !name.endsWith(`.${JOB_OG_LANDSCAPE_IMAGE_VERSION}.webp`)
  ))) throw new Error('Invalid landscape OG descriptor inventory');
  return names;
}

function readReceipt(directory: string): CoverageReceipt | null {
  try {
    const receipt = JSON.parse(readFileSync(path.join(directory, LANDSCAPE_COVERAGE_RECEIPT), 'utf8'));
    return receipt?.schema === SCHEMA && receipt.version === JOB_OG_LANDSCAPE_IMAGE_VERSION
      && receipt.files && typeof receipt.files === 'object' && !Array.isArray(receipt.files) ? receipt : null;
  } catch {
    return null;
  }
}

function readCard(directory: string, name: string): Buffer | null {
  try {
    const filename = path.join(directory, name);
    const info = lstatSync(filename);
    if (!info.isFile() || info.size < 16 || info.size > MAX_CARD_BYTES) return null;
    const bytes = readFileSync(filename);
    const dimensions = readImageDimensions(bytes, 'webp');
    return dimensions?.width === JOB_OG_LANDSCAPE_WIDTH && dimensions.height === JOB_OG_LANDSCAPE_HEIGHT
      && bytes.length === info.size && bytes.toString('ascii', 0, 4) === 'RIFF'
      && bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) === bytes.length - 8
      ? bytes : null;
  } catch {
    return null;
  }
}

const cardProof = (bytes: Buffer): CardProof => ({
  bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
});

export function inspectLandscapeCoverage(directory: string, inventory: LandscapeInventory) {
  const started = performance.now();
  const receipt = readReceipt(directory);
  const proved: Record<string, CardProof> = Object.create(null);
  const missing: string[] = [];
  let bytesRead = 0;
  for (const name of inventoryNames(inventory)) {
    const prior = receipt?.files[name];
    const bytes = prior && readCard(directory, name);
    if (bytes) {
      bytesRead += bytes.length;
      const current = cardProof(bytes);
      if (current.bytes === prior.bytes && current.sha256 === prior.sha256) {
        proved[name] = current;
        continue;
      }
    }
    missing.push(name);
  }
  return { proved, missing, bytesRead, elapsedMs: Math.round(performance.now() - started) };
}

/** Off-deploy certification. Previously certified identical bytes need no repeat decode. */
export async function certifyLandscapeCoverage(directory: string, inventory: LandscapeInventory) {
  const { proved, missing } = inspectLandscapeCoverage(directory, inventory);
  const sharp = missing.length > 0 ? (await import('sharp')).default : null;
  for (const name of missing) {
    const bytes = readCard(directory, name);
    if (!bytes) throw new Error(`Missing landscape WebP: ${name}`);
    const image = sharp!(bytes);
    const meta = await image.metadata();
    if (meta.format !== 'webp' || meta.width !== JOB_OG_LANDSCAPE_WIDTH
      || meta.height !== JOB_OG_LANDSCAPE_HEIGHT || (meta.pages ?? 1) !== 1) {
      throw new Error(`Invalid landscape WebP dimensions: ${name}`);
    }
    await image.stats();
    proved[name] = cardProof(bytes);
  }
  const filename = path.join(directory, LANDSCAPE_COVERAGE_RECEIPT);
  const temporary = `${filename}.tmp-${process.pid}`;
  writeFileSync(temporary, JSON.stringify({ schema: SCHEMA, version: JOB_OG_LANDSCAPE_IMAGE_VERSION, files: proved }));
  renameSync(temporary, filename);
  return { entries: Object.keys(proved).length, decoded: missing.length };
}
