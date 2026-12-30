import { appendFileSync } from 'node:fs';

const RSS_METADATA_STEP_PREFIX = 'job-alert-rss-v1:';
export const RSS_METADATA_OUTPUT_NAME = 'rss_metadata_step_name';

function isRssBytes(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function maxSampledRssBytes(current, sample) {
  if (!isRssBytes(sample)) return isRssBytes(current) ? current : null;
  return isRssBytes(current) ? Math.max(current, sample) : sample;
}

export function formatRssMetadataStepName(peakRssBytes) {
  const value = isRssBytes(peakRssBytes) ? String(peakRssBytes) : 'unknown';
  return `${RSS_METADATA_STEP_PREFIX}${value}`;
}

export function formatPeakRssMiB(peakRssBytes) {
  return isRssBytes(peakRssBytes)
    ? (peakRssBytes / 1024 ** 2).toFixed(1)
    : 'unknown';
}

export function appendRssMetadataStepOutput(outputPath, peakRssBytes, appendFile = appendFileSync) {
  if (!outputPath) return false;
  try {
    appendFile(outputPath, `${RSS_METADATA_OUTPUT_NAME}=${formatRssMetadataStepName(peakRssBytes)}\n`);
    return true;
  } catch {
    return false;
  }
}

export async function withRssMetadataStepOutput(
  operation,
  outputPath,
  getPeakRssBytes,
  appendFile = appendFileSync,
) {
  try {
    return await operation();
  } finally {
    appendRssMetadataStepOutput(outputPath, getPeakRssBytes(), appendFile);
  }
}

export function peakRssBytesFromJobMetadata(job) {
  const markerSteps = (Array.isArray(job?.steps) ? job.steps : [])
    .filter((step) => typeof step?.name === 'string'
      && step.name.startsWith(RSS_METADATA_STEP_PREFIX));
  if (markerSteps.length !== 1) return null;

  const [markerStep] = markerSteps;
  if (markerStep.status !== 'completed' || markerStep.conclusion !== 'success') return null;

  const match = /^job-alert-rss-v1:(unknown|(?:0|[1-9]\d{0,15}))$/.exec(markerStep.name);
  if (!match || match[1] === 'unknown') return null;

  const peakRssBytes = Number(match[1]);
  return isRssBytes(peakRssBytes) ? peakRssBytes : null;
}
