Addresses #22395

## Implementato

- Fixit's non-job `pages` sitemap partition now deduplicates repeated canonical URLs only after the existing HTTPS, source-origin, no-query/no-fragment, and locale-route checks. Duplicate URLs in the `fixitjobs` partition still fail closed as `jobs_partition/duplicate_entry`.
- The census regression uses duplicate EN and IT document URLs with one unique DE job and three unique FR jobs, and a separate negative case keeps duplicate job URLs rejected.

## Test plan

- `npx vitest run tests/fixit-ch-sitemap-census.test.ts` passed 21/21 on the workflow-supported Node 22.24.0 runtime. The regression covers duplicate EN/IT document URLs with one DE and three FR job URLs, plus fail-closed duplicate rejection in `fixitjobs`.
- After merge, the crawler-health monitor must report `healthy` with `advisory=false` for `fixit-ch` before #22395 can close.

## Non implementato (ancora)

- #22395 live monitor acceptance — blocked: healthy post-merge crawler run pending. **Motivo:** the issue is monitor-owned and closes only when main's `data/crawler-health.json` reports `healthy advisory=false`; latest main still reports `broken` with five consecutive empty runs. **Prossimo passo:** after merge, verify the next natural crawler-health run and keep the issue open until main records the exact healthy state.
- `build-plugins/jobCanonRedirectMapPlugin.ts` sibling candidate — falso positivo. **Motivo:** the detector's `closeBundle-ordering` candidate is a separate Worker-map consumer that awaits `jobsSeoPagesFlushed` before reading the active-page manifest; `tests/job-canon-redirect-map.test.ts` verifies that barrier. This Fixit change only validates source pages and job partitions. **Prossimo passo:** retain the existing ordering test and revisit the candidate only if Worker-map production ordering changes.
