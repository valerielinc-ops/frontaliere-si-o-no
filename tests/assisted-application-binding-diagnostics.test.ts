import { describe, expect, it } from 'vitest';
import { bindingDiagnosticInputs, formPostingMatch, namesAnotherEmployer, portalCtaDiagnosticCounts, portalCtaSelectionMatchesOwnedEntry, portalStopDiagnosticsFrom, retainPortalNavigationDiagnostics, stopReportFrom } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { redactStopReport, sanitizePortalStopDiagnostics, stopIssue } from '../scripts/assisted-application/lib/portal/stop-report.mjs';

// Synthetic SuccessFactors session form of a city posting (public posting data, no candidate data).
const applyUrl = 'https://career2.successfactors.eu/career?company=EXAMPLE&career_job_req_id=52113&lang=de_DE&career_ns=job_application';
const postingUrl = 'https://jobs.example-city.test/job/Vermessungsassistentin/1376278557/';
const pageUrl = 'https://career2.successfactors.eu/portalcareer?_s.crb=synthetictoken&clientId=jobs2web';
const job = { title: 'Vermessungsassistent*in', company: 'Stadt Beispiel' };
const page = (heading: string, ...extra: string[]) => ['Stadt Beispiel', 'Abmelden', heading, 'Meine Bewerbungsunterlagen', 'Speichern', 'Bewerben', ...extra, pageUrl].join('\n');
const run = (heading: string, headings: string[], extra: Record<string, unknown> = {}, ...lines: string[]) => {
  const diagnostics: Record<string, any> = {};
  const verdict = formPostingMatch(page(heading, ...lines), job, {
    postingEntry: true, postingMatched: true, pageUrl, postingUrl, paidPostingUrl: postingUrl, pageHeadings: headings,
    pageHeading: '', formFieldLabels: [], applyUrl, postingRouteProof: { via: 'successfactors', applyUrl, postingUrl },
    diagnostics, ...extra,
  });
  return { verdict, diagnostics };
};

describe('binding diagnostics of a form mismatch', () => {
  it('records nothing when the form matches', () => {
    const { verdict, diagnostics } = run('Vermessungsassistent*in (52113)', ['Vermessungsassistent*in (52113)']);
    expect(verdict).toBe('match');
    expect(diagnostics).toEqual({});
  });

  it('names the requisition guard with the normalized inputs', () => {
    const { verdict, diagnostics } = run('Vermessungsassistent*in (52114)', ['Vermessungsassistent*in (52114)']);
    expect(verdict).toBe('mismatch');
    expect(diagnostics.guard).toBe('requisition_mismatch');
    expect(diagnostics.inputs.headings).toEqual(['Vermessungsassistent*in (52114)']);
    expect(diagnostics.inputs.expectedTitles).toEqual(['vermessungsassistent in']);
    expect(diagnostics.inputs.firstLines[0]).toBe('Stadt Beispiel');
  });

  it('names the heading guard and the headings that conflicted', () => {
    const { verdict, diagnostics } = run('Vermessungsassistent*in (52113)', ['Vermessungsassistent*in (52113)', 'Bewerbung bei Siemens AG']);
    expect(verdict).toBe('mismatch');
    expect(diagnostics.guard).toMatch(/heading_conflict|direct_match_employer_conflict|employer_text_conflict/);
    expect(diagnostics.inputs.conflictHeadings).toEqual(['Bewerbung bei Siemens AG']);
    expect(diagnostics.inputs.flags).toMatchObject({ headingConflict: true });
  });

  it('keeps the URL to its path and parameter names, never their values', () => {
    const { diagnostics } = run('Vermessungsassistent*in (52114)', ['Vermessungsassistent*in (52114)']);
    expect(diagnostics.inputs.url).toEqual({ host: 'career2.successfactors.eu', path: '/portalcareer', params: ['_s.crb', 'clientId'] });
    expect(JSON.stringify(diagnostics.inputs)).not.toContain('synthetictoken');
  });

  it('bounds the lines to 12 of 160 characters and survives values that do not exist yet', () => {
    const long = 'x'.repeat(400);
    const inputs = bindingDiagnosticInputs({
      headings: () => Array.from({ length: 40 }, () => long),
      firstLines: () => { throw new ReferenceError('not yet'); },
      pageUrl: () => 'not a url',
      flags: () => ({ bound: true, roleHeading: 'unknown' }),
    });
    expect(inputs.headings).toHaveLength(12);
    expect(inputs.headings[0]).toHaveLength(160);
    expect(inputs.firstLines).toEqual([]);
    expect(inputs.url).toBeNull();
    expect(inputs.flags).toEqual({ bound: true, roleHeading: 'unknown' });
  });

  it('does not change the verdict when no diagnostics object is given', () => {
    expect(formPostingMatch(page('Vermessungsassistent*in (52114)'), job, {
      postingEntry: true, postingMatched: true, pageUrl, postingUrl, paidPostingUrl: postingUrl,
      pageHeadings: ['Vermessungsassistent*in (52114)'], applyUrl, postingRouteProof: { via: 'successfactors', applyUrl, postingUrl },
    })).toBe('mismatch');
  });
});

describe('public stop report', () => {
  const seen = { buttons: [{ text: 'Bewerben' }], fields: [], errors: [] };

  it('retains the last CTA diagnostics when reopening stops before another navigation report', () => {
    const previous = { ctaHop: 3, ctaPhase: 'entry_selection', ctaCandidateCount: 2 };
    const next = { ctaHop: 4, ctaPhase: 'after_click', ctaCandidateCount: 1 };

    expect(retainPortalNavigationDiagnostics(undefined, previous)).toBe(previous);
    expect(retainPortalNavigationDiagnostics(null, previous)).toBe(previous);
    expect(retainPortalNavigationDiagnostics(next, previous)).toBe(next);
  });

  it('partitions overlapping owned and employer-conflict CTAs without double subtraction', () => {
    const conflictedOwned = { id: 'route-bound-conflict' };
    const owned = { id: 'route-bound' };
    const ambiguous = { id: 'unknown' };

    expect(portalCtaDiagnosticCounts({
      controls: [conflictedOwned, owned, ambiguous],
      ownedEntries: [conflictedOwned, owned],
      conflictingEntries: new Set([conflictedOwned]),
    })).toEqual({ candidateCount: 3, ownedCount: 1, conflictCount: 1, ambiguousCount: 1 });
  });

  it('keeps an exact apply-route CTA with conflicting employer context out of the owned binding', () => {
    const selected = { href: applyUrl, vacancyContext: 'Bewerbung bei Siemens AG' };
    const conflicts = new Set([selected]);
    expect(namesAnotherEmployer(selected.vacancyContext, job)).toBe(true);

    const counts = portalCtaDiagnosticCounts({ controls: [selected], ownedEntries: [selected], conflictingEntries: conflicts });
    expect(counts).toEqual({ candidateCount: 1, ownedCount: 0, conflictCount: 1, ambiguousCount: 0 });
    expect(portalCtaSelectionMatchesOwnedEntry(selected, [selected], conflicts)).toBe(false);

    const diagnostics = portalStopDiagnosticsFrom({
      url: applyUrl,
      reason: 'application_stage_unknown',
      snapshot: { url: applyUrl, fields: [], buttons: [], links: [], errors: [] },
      evidence: { postingMatch: 'match' },
      applyUrl,
      postingUrl,
      applicationEntryUrl: applyUrl,
      sourceProtocol: 'successfactors',
      postingEntryProven: true,
      applicationEntryProven: true,
      cta: {
        ctaCandidateCount: counts.candidateCount,
        ctaOwnedCount: counts.ownedCount,
        ctaConflictCount: counts.conflictCount,
        ctaAmbiguousCount: counts.ambiguousCount,
        selectedActionEvaluated: true,
        selectedActionMatchesOwnedEntry: false,
      },
    });
    expect(diagnostics).toMatchObject({
      ctaBinding: 'ambiguous', ctaCandidateCount: 1, ctaOwnedCount: 0,
      ctaConflictCount: 1, ctaAmbiguousCount: 0, selectedActionMatchesOwnedEntry: false,
    });
  });

  it('keeps stale posting matches unknown when the current application route is not source-bound', () => {
    const unrelatedUrl = 'https://career2.successfactors.eu/portalcareer?section=profile';
    const snapshot = { url: unrelatedUrl, title: '', heading: '', text: '', fields: [], buttons: [], links: [], errors: [] };
    const diagnostics = portalStopDiagnosticsFrom({
      url: unrelatedUrl,
      reason: 'application_stage_unknown',
      snapshot,
      evidence: { postingMatch: 'match' },
      applyUrl,
      postingUrl,
      applicationEntryUrl: applyUrl,
      sourceProtocol: 'successfactors',
      postingEntryProven: true,
      applicationEntryProven: true,
      cta: { postClickObserved: true },
    });

    expect(diagnostics).toMatchObject({
      routeClass: 'other', postingOwnership: 'unknown', postClickTarget: 'unknown', postClickObserved: true,
    });
  });

  it('binds diagnostics to an exact selected apply route', () => {
    const snapshot = { url: applyUrl, title: '', heading: '', text: '', fields: [], buttons: [], links: [], errors: [] };
    const diagnostics = portalStopDiagnosticsFrom({
      url: applyUrl,
      reason: 'application_stage_unknown',
      snapshot,
      evidence: { postingMatch: 'match' },
      applyUrl,
      postingUrl,
      applicationEntryUrl: applyUrl,
      sourceProtocol: 'successfactors',
      postingEntryProven: true,
      applicationEntryProven: true,
      cta: { postClickObserved: true },
    });

    expect(diagnostics).toMatchObject({
      routeClass: 'application', postingOwnership: 'bound', postClickTarget: 'bound_application', postClickObserved: true,
    });
  });

  it('binds a proven non-Workday entry when its route differs from applyUrl', () => {
    const applicationEntryUrl = 'https://career2.successfactors.eu/portalcareer?session=synthetic';
    expect(applicationEntryUrl).not.toBe(applyUrl);
    const snapshot = { url: applicationEntryUrl, title: '', heading: '', text: '', fields: [], buttons: [], links: [], errors: [] };
    const diagnostics = portalStopDiagnosticsFrom({
      url: applicationEntryUrl,
      reason: 'application_stage_unknown',
      snapshot,
      evidence: { postingMatch: 'match' },
      applyUrl,
      postingUrl,
      applicationEntryUrl,
      sourceProtocol: 'successfactors',
      postingEntryProven: true,
      applicationEntryProven: true,
      cta: { postClickObserved: true },
    });

    expect(diagnostics).toMatchObject({
      routeClass: 'application', postingOwnership: 'bound', postClickTarget: 'bound_application', postClickObserved: true,
    });
  });

  it('carries only the stable guard name', () => {
    const report = stopReportFrom({ url: pageUrl, reason: 'posting_unbound', step: 4, seen, bindingGuard: 'heading_conflict' });
    expect(redactStopReport(report)).toMatchObject({ bindingGuard: 'heading_conflict' });
    expect(stopIssue(redactStopReport(report) as any).description).toContain('**Guardia del binding:** `heading_conflict`');
  });

  it('drops anything that is not a guard name, such as a page text', () => {
    for (const text of ['Vermessungsassistent*in (52113)', 'Heading Conflict', '', 'x']) {
      const report = stopReportFrom({ url: pageUrl, reason: 'posting_unbound', step: 4, seen, bindingGuard: text });
      expect(redactStopReport(report)).not.toHaveProperty('bindingGuard');
    }
  });

  it('persists only bounded, allowlisted portal diagnostics in the public stop issue', () => {
    const report = stopReportFrom({
      url: pageUrl,
      reason: 'application_stage_unknown',
      step: 2,
      seen,
      diagnostics: {
        pageClass: 'form',
        routeClass: 'application',
        postingOwnership: 'bound',
        ctaBinding: 'bound',
        ctaHop: 2,
        ctaPhase: 'after_click',
        postClickTarget: 'bound_application',
        applicationSurface: true,
        postingEntryProven: true,
        applicationEntryProven: true,
        finalClickAttempted: false,
        selectedActionMatchesOwnedEntry: true,
        postClickObserved: true,
        fieldCount: 70,
        buttonCount: 3,
        errorCount: 0,
        ctaCandidateCount: 2,
        ctaOwnedCount: 1,
        ctaConflictCount: 0,
        ctaAmbiguousCount: 1,
        url: 'https://secret.example/apply?candidate=private',
        title: 'Private posting title',
        postingId: 'private-id',
      },
    });
    const clean = redactStopReport(report);
    const issue = stopIssue(clean);
    const serialized = `${JSON.stringify(clean)}\n${issue.description}`;

    expect(clean.diagnostics).toMatchObject({
      pageClass: 'form', routeClass: 'application', postingOwnership: 'bound',
      ctaBinding: 'bound', ctaHop: 2, ctaPhase: 'after_click', postClickTarget: 'bound_application',
      applicationSurface: true, postingEntryProven: true, applicationEntryProven: true,
      finalClickAttempted: false, selectedActionMatchesOwnedEntry: true, postClickObserved: true,
      fieldCount: 30, buttonCount: 3, errorCount: 0,
      ctaCandidateCount: 2, ctaOwnedCount: 1, ctaConflictCount: 0, ctaAmbiguousCount: 1,
    });
    expect(issue.description).toContain('Diagnostica tecnica candidate-free');
    expect(serialized).not.toMatch(/secret\.example|candidate=private|Private posting title|private-id/);
    expect(serialized).not.toContain('url');
    expect(serialized).not.toContain('postingId');
  });

  it('keeps missing or malformed diagnostic booleans and counts absent', () => {
    expect(sanitizePortalStopDiagnostics({
      pageClass: 'not-an-enum',
      routeClass: 'APPLICATION',
      postingOwnership: null,
      ctaBinding: 'unknown',
      postClickTarget: 'unknown',
      applicationSurface: 'false',
      fieldCount: -1,
      buttonCount: '2',
      ctaConflictCount: '1',
    })).toEqual({
      pageClass: 'unknown',
      routeClass: 'unknown',
      postingOwnership: 'unknown',
      ctaBinding: 'unknown',
      ctaPhase: 'unknown',
      postClickTarget: 'unknown',
    });
  });
});
