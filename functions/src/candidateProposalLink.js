export function isCandidateProposalId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

export function candidateProposalIdFromSearch(search) {
  const ids = new URLSearchParams(search).getAll('candidate_proposal');
  return ids.length === 1 && isCandidateProposalId(ids[0]) ? ids[0] : null;
}

export function candidateJobIdentityUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch {
    return '';
  }
}
