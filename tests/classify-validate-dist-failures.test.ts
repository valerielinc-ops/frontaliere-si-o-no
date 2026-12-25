/**
 * The `publish` gate's classification contract (issues #4828, #5128).
 *
 * `publish` — Google Indexing API, IndexNow, GSC submit,
 * previous-slug-winners sync — used to be gated on
 * `needs.validate-dist.result == 'success'`. One red SEO audit therefore
 * sequestered every indexing notification: 18 consecutive runs with
 * `publish: skipped` while the site was live and updated.
 *
 * These tests pin the two properties that keep the new gate honest:
 *   1. DEFAULT-DENY — anything not explicitly classified as a quality gate
 *      blocks. A gate added to the workflow later cannot silently slip
 *      through.
 *   2. FAIL-CLOSED — an unknown/unreadable result set blocks.
 *
 * Together they are why this is not a blind `continue-on-error`.
 */
import { describe, it, expect } from 'vitest';

import {
  QUALITY_GATES,
  classifyFailures,
  evaluateIntegrity,
  parseResultRows,
} from '../scripts/ci/classify-validate-dist-failures.mjs';

describe('validate-dist failure classification', () => {
  it('lets publish run when only advisory (class C) gates failed', () => {
    const v = evaluateIntegrity(['audit:all/text-html-ratio', 'audit:all/title-length']);
    expect(v.integrityOk).toBe(true);
    expect(v.quality).toEqual(['audit:all/text-html-ratio', 'audit:all/title-length']);
    expect(v.blocking).toEqual([]);
  });

  it('lets publish run when only quality gates failed — the #5128 case', () => {
    // Exactly what run 30974294824 produced: audit:hreflang red, everything
    // else green, deploy + validate-live both success. audit:hreflang is
    // class B since 2026-10-02 (P2 issue on regression), and the owner decided
    // that no B or C gate blocks publication.
    const v = evaluateIntegrity(['audit:hreflang']);
    expect(v.integrityOk).toBe(true);
    expect(v.quality).toEqual(['audit:hreflang']);
    expect(v.blocking).toEqual([]);
  });

  it('owner decision 2026-10-03: the class A sitemap validators no longer block publish', () => {
    // They used to: publish submits the sitemap URL set verbatim to IndexNow
    // + Indexing API. The owner chose to let publish run and have the P1
    // issue drive the fix (scripts/ci/lib/seo-gate-classes.mjs). A sitemap
    // gate that is NOT classified there is reported as unclassified and,
    // since the owner decision of 2026-10-07 («nessun gate blocca»), does not
    // block either.
    for (const gate of ['validate:sitemap-pages', 'validate:sitemap-links']) {
      const v = evaluateIntegrity([gate]);
      expect(v.integrityOk, `${gate} is class A, issue-only`).toBe(true);
      expect(v.quality).toEqual([gate]);
    }
    const unclassified = evaluateIntegrity(['audit:sitemap-canonicals']);
    expect(unclassified.integrityOk).toBe(true);
    expect(unclassified.blocking).toEqual([]);
    expect(unclassified.unclassified).toEqual(['audit:sitemap-canonicals']);
  });

  it('classifies sitemap family coverage as an issue-only regression gate', () => {
    const v = evaluateIntegrity(['validate:sitemap-family-coverage']);
    expect(v.integrityOk).toBe(true);
    expect(v.quality).toEqual(['validate:sitemap-family-coverage']);
    expect(v.blocking).toEqual([]);
  });

  it('reports an unclassified gate apart from a classified one, without blocking', () => {
    const v = evaluateIntegrity(['audit:all/title-length', 'validate:crawler-summaries']);
    expect(v.integrityOk).toBe(true);
    expect(v.blocking).toEqual([]);
    expect(v.unclassified).toEqual(['validate:crawler-summaries']);
    expect(v.quality).toEqual(['audit:all/title-length']);
  });

  it('owner decision 2026-10-07: an unclassified gate no longer blocks, it is flagged', () => {
    // Was DEFAULT-DENY. `deploy` runs in parallel and is never rolled back,
    // so a gate added tomorrow cannot un-publish anything: blocking it only
    // withheld IndexNow/GSC for pages already live (validate:og-images, runs
    // 37543977878 and 37571743923). It stays visible as `unclassified`.
    const v = evaluateIntegrity(['audit:some-gate-invented-next-quarter']);
    expect(v.integrityOk).toBe(true);
    expect(v.blocking).toEqual([]);
    expect(v.unclassified).toEqual(['audit:some-gate-invented-next-quarter']);
  });

  it('FAIL-CLOSED: an unavailable result set blocks', () => {
    expect(evaluateIntegrity(null).integrityOk).toBe(false);
    expect(evaluateIntegrity(undefined).integrityOk).toBe(false);
  });

  it('allows publish when nothing failed', () => {
    const v = evaluateIntegrity([]);
    expect(v.integrityOk).toBe(true);
    expect(v.reason).toMatch(/no gate failures/);
  });

  it('keeps the quality allowlist small and explicit', () => {
    // A growing allowlist is how "not a blind continue-on-error" erodes.
    // If this number goes up, it should be a deliberate, reviewed decision.
    //
    // Raised 6 → 14 deliberately when `audit:all` was expanded into
    // `audit:all/<auditor>` (#4828). The bundle used to arrive as ONE opaque
    // name and blocked publish for any of its 12 auditors, cosmetic included.
    // Eight of the twelve are now classified individually.
    //
    // Raised 4 → 5 top-level deliberately for `dist:quality-tests` (issue
    // #5656 item 1): five vitest RUN_DIST_GATES files, newly wired into
    // post-deploy-validate-dist.yml, running for the first time ever against
    // production dist/ — same "page renders and serves" class as
    // content-duplicates/h1-title-duplicates below.
    //
    // Raised 15 → 19 deliberately for #5845 item 6, and this one adds NO new
    // defect class: four of the five files behind `dist:quality-tests` became
    // auditors in scripts/audit-all.mjs, so the same four invariants that were
    // already classified QUALITY under one top-level name now arrive as
    // `audit:all/<name>`. Leaving them off would not have been "keeping the
    // allowlist small" — it would have re-classified four cosmetic gates as
    // deploy-invalidating by default-deny, silently, which is #4828's failure
    // mode. `dist:quality-tests` stays: the fifth file still runs under it.
    //
    // Raised 19 → 21 deliberately for issue #6462 (VISION.md driver D9):
    // `audit:all/breadcrumb-coverage` and `audit:all/information-gain` were
    // registered auditors with NO QUALITY_GATES entry, so default-deny left
    // them deploy-invalidating — despite neither checking anything Google
    // requires for indexing/rich-results. Same defect class as the other
    // `audit:all/*` entries above: a page missing either still serves.
    //
    // 2026-10-02: the allowlist is DERIVED from the shared classification
    // (scripts/ci/lib/seo-gate-classes.mjs): every class B and C gate. Raised
    // 19 → 20 by one deliberate owner decision: `audit:all/faqpage-validity`
    // moved from A to C (FAQ rich results are limited to government/health
    // sites since 2023-09-14).
    //
    // 2026-10-03: raised 20 → 31 by one deliberate owner decision: class A
    // gates open a P1 issue instead of sequestering publish, so every
    // classified gate is on the list. The list still cannot grow by itself:
    // a gate enters it only by being classified (with evidence) in
    // seo-gate-classes.mjs, and everything else stays default-deny.
    //
    // 2026-10-07: raised 31 → 32 by one deliberate owner decision
    // («nessun gate dovrebbe bloccare la pubblicazione ma aprire solo una
    // issue»): `validate:og-images`, added unclassified by #11924, sequestered
    // publish on runs 37543977878 and 37571743923 while the deploy was live.
    // 2026-11-04: raised 32 → 33 by classifying the sitemap family coverage
    // regression gate, which was wired into post-deploy validation but missing
    // from the shared table.
    // 2026-12-25: raised 33 → 34 for `audit:all/job-offensive-emission`, same
    // case: a registered auditor missing from the table. It loosens nothing,
    // because its report always passes: it only counts.
    expect(Object.keys(QUALITY_GATES).length).toBeLessThanOrEqual(34);
    const topLevel = Object.keys(QUALITY_GATES).filter((g) => !g.startsWith('audit:all/'));
    expect(topLevel).toHaveLength(15);
    // Every entry carries a rationale string, not a bare flag.
    for (const [gate, why] of Object.entries(QUALITY_GATES)) {
      expect(String(why).length, `${gate} needs a rationale`).toBeGreaterThan(10);
    }
  });

  it('keeps the non-SEO validators out of the SEO allowlist, flagged as unclassified', () => {
    // They are not SEO gates, so they stay out of the classification; since
    // 2026-10-07 («nessun gate blocca») they are reported, not blocking.
    const MUST_BLOCK = [
      'audit:sitemap-canonicals',
      'validate:keyword-landing-coverage',
      'validate:translation-completeness',
      'validate:crawler-summaries',
      'validate:third-party-secrets',
    ];
    for (const gate of MUST_BLOCK) {
      expect(QUALITY_GATES, `${gate} must never be allowlisted`).not.toHaveProperty(gate);
      const v = evaluateIntegrity([gate]);
      expect(v.integrityOk, gate).toBe(true);
      expect(v.unclassified, gate).toEqual([gate]);
    }
  });
});

describe('audit:all bundle expansion (#4828)', () => {
  // `audit:all` runs 12 auditors and reports ONE gate name. Handed to a
  // default-deny classifier that name is unclassifiable, so ANY of the 12
  // going red sequestered publish. Run 31077435060 is the recorded case:
  // audit:all red for h1-title-duplicates + text-html-ratio +
  // no-literal-markdown, every structural auditor green, `publish` skipped.
  const RUN_31077435060_SUB_AUDITS = [
    'audit:all/h1-title-duplicates',
    'audit:all/text-html-ratio',
    'audit:all/no-literal-markdown',
  ];

  it('the opaque bundle name still blocks — the fail-closed fallback', () => {
    // When scripts/audit-all.mjs prints no `failed-audits=` marker (older
    // script, OOM, crash before the summary) the workflow keeps the opaque
    // name. Expansion must never be load-bearing for safety.
    const v = evaluateIntegrity(['audit:all']);
    expect(v.integrityOk).toBe(false);
    expect(v.blocking).toEqual(['audit:all']);
    expect(QUALITY_GATES).not.toHaveProperty('audit:all');
  });

  it('lets publish run when only cosmetic sub-auditors failed', () => {
    const v = evaluateIntegrity(RUN_31077435060_SUB_AUDITS);
    expect(v.integrityOk).toBe(true);
    expect(v.blocking).toEqual([]);
    expect(v.quality).toEqual(RUN_31077435060_SUB_AUDITS);
  });

  it('owner decision 2026-10-03: the class A sub-auditors are issue-only too', () => {
    // footer-root-presence, jsonld-no-nested-scripts and image-object-license
    // used to sequester publish. They now open a P1 issue and publish runs;
    // `audit:all/faqpage-validity` had already left A for C on 2026-10-02.
    const CLASS_A = [
      'audit:all/footer-root-presence',
      'audit:all/jsonld-no-nested-scripts',
      'audit:all/image-object-license',
    ];
    for (const gate of CLASS_A) {
      expect(QUALITY_GATES, `${gate} is classified`).toHaveProperty(gate);
      const v = evaluateIntegrity([gate]);
      expect(v.integrityOk, `${gate} lets publish run`).toBe(true);
      expect(v.quality).toEqual([gate]);
    }
  });

  it('an unclassified sub-auditor is flagged next to many classified ones', () => {
    const v = evaluateIntegrity([
      ...RUN_31077435060_SUB_AUDITS,
      'audit:all/auditor-added-next-quarter',
    ]);
    expect(v.integrityOk).toBe(true);
    expect(v.blocking).toEqual([]);
    expect(v.unclassified).toEqual(['audit:all/auditor-added-next-quarter']);
    expect(v.quality).toEqual(RUN_31077435060_SUB_AUDITS);
  });

  it('issue #6462: breadcrumb-coverage and information-gain are quality, not blocking', () => {
    // BreadcrumbList is an optional SERP enhancement (class C); information-gain
    // is class B since 2026-10-02 (P2 issue on regression). Neither blocks
    // publish: owner decision, 2026-10-02.
    const v = evaluateIntegrity(['audit:all/breadcrumb-coverage', 'audit:all/information-gain']);
    expect(v.integrityOk).toBe(true);
    expect(v.blocking).toEqual([]);
    expect(v.quality).toEqual(['audit:all/breadcrumb-coverage', 'audit:all/information-gain']);
  });

  it('the namespace prefix is not a wildcard: a new sub-auditor is unclassified', () => {
    // A 13th auditor registered in scripts/audit-all.mjs tomorrow arrives as
    // `audit:all/<new>`: not classified by its prefix, so it is flagged; it
    // does not block (owner decision 2026-10-07).
    const v = evaluateIntegrity(['audit:all/auditor-added-next-quarter']);
    expect(v.integrityOk).toBe(true);
    expect(v.quality).toEqual([]);
    expect(v.unclassified).toEqual(['audit:all/auditor-added-next-quarter']);
  });

  it('expansion does not classify a non-SEO validator: it stays flagged', () => {
    // Run 31077435060's sub-audits plus a red non-SEO validator: the expanded
    // sub-audits are classified, the validator is not. Since 2026-10-07 it is
    // reported as unclassified and publish proceeds.
    const v = evaluateIntegrity([
      'validate:translation-completeness',
      ...RUN_31077435060_SUB_AUDITS,
    ]);
    expect(v.integrityOk).toBe(true);
    expect(v.unclassified).toEqual(['validate:translation-completeness']);
  });
});

describe('verdict-job availability sentinel (#4828)', () => {
  it('NEGATIVE CASE: the classifier-unavailable sentinel blocks', () => {
    // Emitted by the workflow when the classifier cannot run at all. Before
    // this sentinel existed the step died BEFORE writing to $GITHUB_OUTPUT, so
    // `integrity_ok` reached the caller EMPTY (run 31055982487,
    // MODULE_NOT_FOUND). Empty also blocks, but attributes to nothing — and
    // note the loss came from never writing the value, not from the job's
    // colour: a failed job's outputs DO cross the boundary (probe 31081857672).
    const v = evaluateIntegrity(['__CLASSIFIER_UNAVAILABLE__']);
    expect(v.integrityOk).toBe(false);
    expect(v.blocking).toEqual(['__CLASSIFIER_UNAVAILABLE__']);
    expect(QUALITY_GATES).not.toHaveProperty('__CLASSIFIER_UNAVAILABLE__');
  });

  it('NEGATIVE CASE: a gate job that died outside its gate step blocks', () => {
    for (const s of ['__UNKNOWN__', '__UNKNOWN__:postbuild', '__UNKNOWN__:bfs']) {
      expect(evaluateIntegrity([s]).integrityOk, `${s} must block`).toBe(false);
    }
  });
});

describe('gate result parsing', () => {
  it('reads the workflow\'s `<name> <secs> rc=<code>` rows', () => {
    const rows = [
      'audit:hreflang                              12.30 rc=1',
      'validate:sitemap-pages                       4.10 rc=0',
      'audit:all                                 1200.00 rc=0',
    ].join('\n');
    expect(parseResultRows(rows)).toEqual(['audit:hreflang']);
  });

  it('treats an unparseable row as undecidable (fails closed downstream)', () => {
    // The workflow's own summary loop routes a missing rc into FAIL. A row
    // we cannot even name has to block rather than be dropped silently.
    expect(parseResultRows('audit:hreflang   12.30')).toBeNull();
    expect(evaluateIntegrity(parseResultRows('garbage')).integrityOk).toBe(false);
  });

  it('ignores blank lines', () => {
    expect(parseResultRows('\n\nvalidate:sitemap-links 1.00 rc=0\n\n')).toEqual([]);
  });
});

describe('classifyFailures', () => {
  it('trims and drops empties', () => {
    const { blocking, quality } = classifyFailures([' audit:all/text-html-ratio ', '', '  ']);
    expect(quality).toEqual(['audit:all/text-html-ratio']);
    expect(blocking).toEqual([]);
  });
});
