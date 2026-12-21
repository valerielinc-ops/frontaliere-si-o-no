Addresses #22491

## Implementato

- Hardened the fast-publisher sitemap receipt contract: every entry needs a nonblank canonical primary `loc`, including a German primary when Italian is not eligible; validate each primary and variant URL against the full-build locale allowlist and rendered active pages. The producer emits the first exact owner route as primary, and only Italian primaries enter the Italian root sitemap. Coverage exercises the German producer receipt through `prepareSitemapUpdates`, confirms it enters the DE shard and not the IT root, and rejects a missing/blank primary loc even with an allowlisted German variant.
- Bound each selected durable retry-hub batch and include retry-hub output in active-job admission. The publisher does not admit even the first active job when its planned pages and fixed retry hubs exceed the 200-page cap; retries beyond the current batch remain queued. Coverage checks the 199-page retry-plus-active boundary, same-canton de-duplication, and an oversized first candidate.
- When a fast shard refuses history flattening at the history cap, write a run-scoped marker and queue a full-deploy rearm from the failure workflow. The regression verifies that the refused fast overlay leaves the remote unchanged, each recovery marker maps to its literal reason, and the history-cap branch has priority while preserving the section-layout preflight reason.

## Test plan

- Targeted admission contract tests on Node 22.24.0: 3/3 passed.
- After the workflow-reason fix, the focused `tests/section-tree-layout.test.ts` and `tests/jobs-fast-publish-workflow.test.ts` run passed 39/39 on Node 22.24.0.
- The added DE-primary writer regression is awaiting the next scoped test slot; no result is claimed yet.
- Required CI on the previous PR head `2b809139` failed because the section-layout branch passed its reason through a variable instead of retaining the literal workflow contract. The new head needs its own required CI result; no green result is claimed yet.
- The local four-file scoped run finished 73/81; all eight failures were shard timing assertions. This is not a passing full scoped run. Measurements and baseline comparison are recorded below.
- Post-merge monitor acceptance is live-only and remains pending as described below.

## Non implementato (ancora)

- Local shard timing evidence — blocked: no representative Linux CI timing result yet. **Motivo:** on Node 22.24.0 the batch-thousands assertion failed at 42.75s on this candidate and 40.36s on clean `origin/main` against the unchanged 15s limit; the full-section test timed out at 46.27s on the candidate and 57.79s on `origin/main`. The candidate Unicode case also timed out at 89.17s, without a baseline run. These local results are inconclusive and are not green. **Prossimo passo:** use the required PR CI result on the Linux merge ref; if any unchanged timing assertion fails there, profile the specific shard subprocess and fix its cause before merge.
- #22491 monitor acceptance — blocked: a healthy post-merge run is not available yet. **Motivo:** the issue is monitor-owned and closes only after the deployed fast-publisher/recovery path is healthy. **Prossimo passo:** after merge, observe the automatic jobs-fast run and any full-deploy rearm, then keep the issue open until the monitor reports healthy output within the 200-page cap.
- `build-plugins/jobCanonRedirectMapPlugin.ts` sibling candidate — falso positivo. **Motivo:** this `closeBundle` consumer awaits `jobsSeoPagesFlushed` when the jobs SEO producer is registered before it reads the active-page manifest; `tests/job-canon-redirect-map.test.ts` verifies the barrier. That synchronization path is separate from fast-publish batch admission and history-cap recovery. **Prossimo passo:** retain the barrier test and revisit this candidate if the Worker-map producer/consumer ordering changes.
- `scripts/lib/ticino-tree-fanout.sh` sibling candidate — falso positivo. **Motivo:** it writes the existing `section-tree-layout-preflight-required` marker for a section-layout preflight failure; this change adds a separate history-cap marker and preserves the section-marker recovery branch in the same workflow. `tests/section-tree-layout.test.ts` covers the existing section recovery contract. **Prossimo passo:** keep that contract test and extend the section path only if its marker or recovery reason changes.
