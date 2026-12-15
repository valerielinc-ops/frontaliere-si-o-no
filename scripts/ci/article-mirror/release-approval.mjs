const corpusRepository = 'labadmin/frontaliere-articles';
const commitPattern = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

export function validateMirrorPin(receipt) {
  if (!receipt || receipt.sourceRepo !== corpusRepository
    || !matches(receipt.commit, commitPattern)
    || !matches(receipt.manifestSha256, digestPattern)
    || !matches(receipt.archiveSha256, digestPattern)) {
    throw new Error('Invalid article mirror receipt');
  }
}

export function validateReleaseApproval(receipt, now = Date.now()) {
  validateMirrorPin(receipt);
  if (receipt.use !== 'release'
    || receipt.distribution !== 'approved-public-projection'
    || !matches(receipt.releaseId, digestPattern)
    || !Number.isSafeInteger(receipt.approvedAtMs)
    || !Number.isSafeInteger(receipt.expiresAtMs)
    || receipt.approvedAtMs <= 0 || receipt.approvedAtMs > now || now >= receipt.expiresAtMs) {
    throw new Error('Fresh release approval required');
  }
}

export function publicReleaseApproval(receipt) {
  validateReleaseApproval(receipt);
  const { use, distribution, sourceRepo, commit, releaseId, manifestSha256, archiveSha256,
    approvedAtMs, expiresAtMs } = receipt;
  return { use, distribution, sourceRepo, commit, releaseId, manifestSha256, archiveSha256,
    approvedAtMs, expiresAtMs };
}
