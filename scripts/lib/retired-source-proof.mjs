/**
 * Parser-supplied evidence that stored jobs left their source for good.
 *
 * A crawler that moves from one publishing surface to another (an ATS tenant
 * to the employer's branded careers site, for instance) leaves stored jobs
 * whose URLs point at the surface it stopped reading. The central shrink
 * guard probes those URLs, and a retired surface that answers a datacenter
 * egress with 403/429 can never yield the definitive 404/410 the guard needs:
 * the whole retirement is refused forever (rituals-cosmetics, 212 jobs).
 *
 * A parser that owns the replacement surface can prove absence there: it
 * returns `retiredSourceProof` in its fetch metadata, one entry per stored
 * job, each backed by a definitive verdict it observed this run on the
 * source it now reads. This module only admits entries that name a job the
 * pipeline is actually removing, so a parser can never retire a job the
 * merge kept, and it never widens what the guard accepts: the entries travel
 * through the same `housekeepingProof` channel as thin-source quarantines.
 */

/**
 * @param {object[]} removedJobs jobs the merge is dropping this run
 * @param {unknown} proofEntries `retiredSourceProof` from the fetch metadata
 * @returns {{ proof: object[], coversAll: boolean }}
 */
export function selectRetiredSourceProof(removedJobs, proofEntries) {
  const removed = Array.isArray(removedJobs) ? removedJobs : [];
  if (!Array.isArray(proofEntries) || proofEntries.length === 0 || removed.length === 0) {
    return { proof: [], coversAll: false };
  }
  const removedByUrl = new Map();
  for (const job of removed) {
    if (typeof job?.url === 'string' && job.url && !removedByUrl.has(job.url)) {
      removedByUrl.set(job.url, job);
    }
  }
  const proof = [];
  const seen = new Set();
  for (const entry of proofEntries) {
    if (entry?.definitive !== true) continue;
    const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
    const url = entry.job?.url;
    if (!reason || typeof url !== 'string' || seen.has(url)) continue;
    const removedJob = removedByUrl.get(url);
    if (!removedJob) continue;
    seen.add(url);
    proof.push({ job: removedJob, reason, definitive: true });
  }
  return { proof, coversAll: proof.length > 0 && proof.length === removed.length };
}
