import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_MAX_RUNTIME_MS,
  AGENT_NAVIGATION_KEY,
  AGENT_ROUNDS,
  AGENT_SCHEMA,
  HINTS,
  agentNavigationEnabled,
  advanceName,
  agentSystemPrompt,
  agentUserText,
  compactSnapshot,
  completeWithAgent,
  guardAgentStep,
  isPreDispatchLocatorClickFailure,
  refusal,
  runAction,
  withoutSecrets,
  withAgentFieldProvenance,
} from '../scripts/assisted-application/lib/portal/agent.mjs';
import { isoDates, knownAnswer, knownValuesOf, planSystemPrompt } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { candidateForForm, isPotentialSuccessFactorsRouteCandidate, machineLabel } from '../scripts/assisted-application/lib/portal/portal.mjs';

const act = (action: Record<string, string>) => ({ ref: 'e5', action: 'click', value: '', document: 'none', question: '', answer: '', source: 'widget', ...action });
const turn = (status: string, actions: any[] = [], questions: any[] = []) => ({ status, reason: '', advanceRef: '', actions, questions });

describe('pre-dispatch locator click classification', () => {
  it('combines the action code and wait evidence from an error wrapper', () => {
    const waiting = Object.assign(new Error('Timeout 6000ms exceeded waiting for locator'), {
      code: 'locator.click: Timeout 6000ms exceeded',
    });
    expect(isPreDispatchLocatorClickFailure(waiting)).toBe(true);

    const dispatched = Object.assign(new Error('Timeout 6000ms exceeded waiting for locator'), {
      code: 'locator.click: click action done; waiting for navigation',
    });
    expect(isPreDispatchLocatorClickFailure(dispatched)).toBe(false);
  });
});

describe('fallback DOM provenance', () => {
  const field = { label: 'Adresse 8 / 100 Zeichen', section: 'Persönliche Angaben', autocomplete: 'street-address' };
  const context = 'Bewerberdaten · Persönliche Angaben · residence';
  const candidate = { portalQuestionsAnswered: [{ question: field.label, context, section: field.section, autocomplete: field.autocomplete, answer: 'Via Esempio 12' }] };
  const question = { question: 'Indirizzo', applicationQuestion: field.label, context, type: 'text', options: [], why: '' };

  it('recognizes an answered Talentsoft question when the schema omitted DOM metadata', () => {
    const raw = turn('NEEDS_CANDIDATE', [], [question]);
    expect(guardAgentStep(raw, candidate).status).toBe('NEEDS_CANDIDATE');
    const restored = withAgentFieldProvenance(raw, [field]);
    expect(restored.questions[0]).toMatchObject({ section: field.section, autocomplete: field.autocomplete });
    expect(guardAgentStep(restored, candidate)).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('fills a saved answer through an action using DOM provenance', () => {
    const raw = turn('ACT', [act({ action: 'fill', question: field.label, context, value: 'invented', answer: 'invented', source: 'answers' })]);
    const guarded = guardAgentStep(withAgentFieldProvenance(raw, [field]), candidate);
    expect(guarded.actions[0]).toMatchObject({ value: 'Via Esempio 12', answer: 'Via Esempio 12' });
  });

  it('does not assign provenance to ambiguous labels or unrelated questions', () => {
    const raw = turn('NEEDS_CANDIDATE', [], [question]);
    expect(withAgentFieldProvenance(raw, [field, { ...field, section: 'Employer' }])).toEqual(raw);
    expect(withAgentFieldProvenance(raw, [{ label: 'Other address', section: field.section }])).toEqual(raw);
  });

  it('matches a changed character counter without erasing substantive numeric labels', () => {
    const raw = turn('NEEDS_CANDIDATE', [], [question]);
    expect(withAgentFieldProvenance(raw, [{ ...field, label: 'Adresse 30 / 100 Zeichen' }]).questions[0])
      .toMatchObject({ section: field.section });
    const numeric = turn('ACT', [act({ question: 'Experience 1 / 2' })]);
    expect(withAgentFieldProvenance(numeric, [{ label: 'Experience 2 / 2', section: 'Work' }])).toEqual(numeric);
  });
});

describe('portal agentic fallback (career-ops: snapshot with refs)', () => {
  it('uses a strict navigation contract with a bounded run budget and kill switch', () => {
    expect(AGENT_ROUNDS).toBe(40);
    expect(AGENT_MAX_RUNTIME_MS).toBe(20 * 60 * 1000);
    expect(AGENT_SCHEMA.properties.status.enum).toEqual([
      'ACT', 'REACHED_FORM', 'READY_TO_SUBMIT', 'ACCOUNT_STEP', 'NEEDS_CANDIDATE', 'PARKED',
    ]);
    expect(AGENT_SCHEMA.properties.actions.items.properties.action.enum).toEqual([
      'click', 'fill', 'type', 'select', 'press', 'upload', 'goto', 'back', 'switch_tab',
    ]);
    expect(agentNavigationEnabled({})).toBe(true);
    expect(agentNavigationEnabled({ [AGENT_NAVIGATION_KEY]: 'on' })).toBe(true);
    expect(agentNavigationEnabled({ [AGENT_NAVIGATION_KEY]: 'off' })).toBe(false);
    expect(guardAgentStep(turn('act', []), null).status).toBe('PARKED');
    expect(guardAgentStep(turn('READY_TO_SUBMIT', []), null).reason).toContain('missing_submit_ref');
  });

  it('allows visible hrefs but never constructs a search from title or requirement text', async () => {
    const navigated: string[] = [];
    const page: any = {
      url: () => 'https://careers.example.test/open-role',
      goto: async (href: string) => { navigated.push(href); },
    };
    const posting = { title: 'Payroll Specialist', requirementId: 'REQ-42' };
    const snapshot = '- link "Apply" [ref=e1]:\n  - /url: https://careers.example.test/apply?job=REQ-42';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/apply?job=REQ-42' }), {}, { snapshot, posting }))
      .resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/apply?job=REQ-42' }), {}, { snapshot, posting, allowApplicationEntry: true }))
      .resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });
    const finalLink = '- link "Submit application" [ref=e2]:\n  - /url: https://careers.example.test/submit?job=REQ-42';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/submit?job=REQ-42' }), {}, { snapshot: finalLink, posting }))
      .resolves.toMatchObject({ ok: false, error: 'final_submit_reserved' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/search?q=REQ-42' }), {}, { snapshot: '', posting }))
      .resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://career2.successfactors.eu/search?q=REQ-42' }), {}, {
      snapshot: '', posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/apply?job=REQ-42' }), {}, { snapshot: '', posting }))
      .resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/pay?query=Payroll%20Specialist' }), {}, { snapshot: '', posting }))
      .resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/search?q=Payroll%20Specialist%20extra' }), {}, { snapshot: '', posting }))
      .resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    const visibleSearch = '- link "Search Jobs" [ref=e9]:\n  - /url: https://careers.example.test/search?q=Payroll%20Specialist';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://careers.example.test/search?q=Payroll%20Specialist' }), {}, {
      snapshot: visibleSearch, posting,
    })).resolves.toMatchObject({ ok: true, navigation: true });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://attacker.example/apply?job=REQ-42' }), {}, { snapshot, posting }))
      .resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://ats.example/jobs/REQ-42' }), {}, {
      snapshot: '', posting: { ...posting, canonicalPostingUrl: 'https://ats.example/jobs/REQ-42' },
    })).resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });
    expect(agentUserText({
      url: page.url(), title: 'Payroll Specialist', snapshot, candidate: {}, hint: 'application_stage_unknown',
      ats: { provider: 'greenhouse', canonicalPostingUrl: 'https://ats.example/jobs/REQ-42' },
    })).not.toContain('https://ats.example/jobs/REQ-42');
    expect(navigated).toEqual([
      'https://careers.example.test/apply?job=REQ-42',
      'https://careers.example.test/search?q=Payroll%20Specialist',
    ]);
    expect(agentSystemPrompt('it')).not.toContain('same-host search URL');
    expect(agentSystemPrompt('it')).not.toContain('search this employer site using the exact requirement ID');
    expect(HINTS.posting_mismatch).not.toContain('search this employer site');
    expect(HINTS.application_stage_unknown).not.toContain('same-site job search');
    expect(agentUserText({
      url: page.url(), title: 'Payroll Specialist', snapshot, candidate: {}, hint: 'application_stage_unknown',
      ats: { provider: 'greenhouse', searchUrl: 'https://careers.example.test/search?q=REQ-42+Payroll+Specialist' },
    })).not.toContain('https://careers.example.test/search?q=REQ-42+Payroll+Specialist');
  });

  it('keeps a verified SuccessFactors vacancy out of generic search while preserving its Apply CTA', async () => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/123456';
    const applyUrl = 'https://jobs.skyguide.ch/talentcommunity/apply/123456';
    const posting = {
      postingUrl,
      applyUrl,
      selectedPostingRoutePairVerified: true,
      requirementId: '123456',
      title: 'Pilot',
    };
    const navigated: string[] = [];
    const page: any = {
      url: () => postingUrl,
      goto: async (href: string) => { navigated.push(href); },
    };
    const visibleSearch = '- link "Search Jobs" [ref=e1]:\n  - /url: https://jobs.skyguide.ch/de/Search?q=123456';

    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://jobs.skyguide.ch/search?q=123456' }), {}, {
      snapshot: '', posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://jobs.skyguide.ch/de/Search?q=123456' }), {}, {
      snapshot: visibleSearch, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const redirectedPage: any = { ...page, url: () => 'https://redirect.example.test/account' };
    await expect(runAction(redirectedPage, act({ ref: '', action: 'goto', value: 'https://jobs.skyguide.ch/search?q=123456' }), {}, {
      snapshot: visibleSearch, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(navigated).toEqual([]);

    for (const label of ['Sign in', 'Anmelden', 'Connexion', 'Accedi']) {
      const signInTarget = 'https://partner.example.test/careers/login';
      const signInSnapshot = `- link "${label}" [ref=e55]:\n  - /url: ${signInTarget}`;
      await expect(runAction(page, act({ ref: '', action: 'goto', value: signInTarget }), {}, {
        snapshot: signInSnapshot, posting,
      })).resolves.toMatchObject({ ok: true, navigation: true });
    }
    const neutralCareersLogin = 'https://partner.example.test/careers/login';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: neutralCareersLogin }), {}, {
      snapshot: `- link "Open account" [ref=e56]:\n  - /url: ${neutralCareersLogin}`, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });

    const applicationContinuation = 'https://partner.example.test/jobs/123456/apply';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: applicationContinuation }), {}, {
      snapshot: `- link "Continue" [ref=e57]:\n  - /url: ${applicationContinuation}`,
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    await expect(runAction(page, act({ ref: '', action: 'goto', value: applicationContinuation }), {}, {
      snapshot: `- link "Apply now" [ref=e58]:\n  - /url: ${applicationContinuation}`,
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });

    const recoveryPage: any = {
      ...page,
      url: () => 'https://jobs.skyguide.ch/search?q=123456',
    };
    await expect(runAction(recoveryPage, act({ ref: '', action: 'goto', value: postingUrl }), {}, {
      snapshot: '', posting: { ...posting, publicAlertOnly: true },
    })).resolves.toMatchObject({ ok: true, navigation: true });
    const searchSegmentPostingUrl = 'https://jobs.skyguide.ch/job/search/123456';
    const searchSegmentReturn = await runAction(recoveryPage, act({ ref: '', action: 'goto', value: searchSegmentPostingUrl }), {}, {
      snapshot: '', posting: {
        ...posting,
        postingUrl: searchSegmentPostingUrl,
        applyUrl,
        publicAlertOnly: true,
      },
    });
    expect(searchSegmentReturn).toMatchObject({ ok: true, navigation: true });
    expect(navigated).toContain(searchSegmentPostingUrl);
    const searchApplyUrl = 'https://jobs.skyguide.ch/search/apply/123456';
    const searchApplySnapshot = `- link "Apply now" [ref=e17]:\n  - /url: ${searchApplyUrl}`;
    await expect(runAction(recoveryPage, act({ ref: '', action: 'goto', value: searchApplyUrl }), {}, {
      snapshot: searchApplySnapshot,
      posting: { ...posting, applyUrl: searchApplyUrl },
      allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });
    const neutralCrossOriginSearch = '- link "Open results" [ref=e13]:\n  - /url: https://partner.example.test/search?q=Pilot%20123456';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?q=Pilot%20123456' }), {}, {
      snapshot: neutralCrossOriginSearch, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const beforeDiscoveryTargets = navigated.length;
    for (const path of ['jobs', 'careers']) {
      const target = `https://partner.example.test/${path}?q=Pilot%20123456`;
      const snapshot = `- link "Open results" [ref=e44]:\n  - /url: ${target}`;
      await expect(runAction(page, act({ ref: '', action: 'goto', value: target }), {}, { snapshot, posting }))
        .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    }
    expect(navigated).toHaveLength(beforeDiscoveryTargets);
    const unrelatedOriginDetail = '- link "Open posting" [ref=e12]:\n  - /url: https://partner.example.test/positions/123456';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://partner.example.test/positions/123456' }), {}, {
      snapshot: unrelatedOriginDetail, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const companyDirectory = '- link "Search company directory" [ref=e14]:\n  - /url: https://partner.example.test/search?type=company';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?type=company' }), {}, {
      snapshot: companyDirectory, posting,
    })).resolves.toMatchObject({ ok: true, navigation: true });
    const fieldset = {
      innerText: 'Company', textContent: 'Company', getAttribute: () => null,
      querySelector: (selector: string) => selector === 'legend' ? { textContent: 'Company' } : null,
    };
    const companySearchAnchor: any = {
      tagName: 'A', innerText: 'Search', textContent: 'Search', value: '', type: '', id: '',
      parentElement: fieldset, labels: [], ownerDocument: { getElementById: () => null },
      getAttribute: (name: string) => name === 'href' ? 'https://partner.example.test/search?type=company' : null,
      closest: (selector: string) => {
        if (selector.startsWith('button, a,')) return companySearchAnchor;
        if (selector.startsWith('fieldset,')) return fieldset;
        return null;
      },
      matches: () => false,
    };
    const companyFieldsetPage: any = {
      ...page,
      locator: () => ({ evaluate: async (read: (element: any) => unknown) => read(companySearchAnchor) }),
    };
    const fieldsetSearchSnapshot = '- link "Search" [ref=e36]:\n  - /url: https://partner.example.test/search?type=company';
    await expect(runAction(companyFieldsetPage, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?type=company' }), {}, {
      snapshot: fieldsetSearchSnapshot, posting,
    })).resolves.toMatchObject({ ok: true, navigation: true });
    const mixedFieldset: any = { ...fieldset, innerText: 'Company jobs', textContent: 'Company jobs' };
    const mixedSearchAnchor = { ...companySearchAnchor, parentElement: mixedFieldset,
      closest: (selector: string) => selector.startsWith('button, a,') ? mixedSearchAnchor
        : selector.startsWith('fieldset,') ? mixedFieldset : null };
    const mixedFieldsetPage: any = {
      ...page,
      locator: () => ({ evaluate: async (read: (element: any) => unknown) => read(mixedSearchAnchor) }),
    };
    await expect(runAction(mixedFieldsetPage, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?type=company' }), {}, {
      snapshot: fieldsetSearchSnapshot, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const linksBeforeDuplicates = navigated.length;
    const companyLink = '- link "Search company directory" [ref=e40]:\n  - /url: https://partner.example.test/search?type=company';
    const vacancyLink = '- link "Search Jobs" [ref=e41]:\n  - /url: https://partner.example.test/search?type=company';
    for (const snapshot of [`${companyLink}\n${vacancyLink}`, `${vacancyLink}\n${companyLink}`]) {
      await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?type=company' }), {}, {
        snapshot, posting,
      })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    }
    expect(navigated).toHaveLength(linksBeforeDuplicates);
    const mixedCompanySearch = '- link "Search company jobs" [ref=e15]:\n  - /url: https://partner.example.test/search?type=company';
    await expect(runAction(page, act({ ref: '', action: 'goto', value: 'https://partner.example.test/search?type=company' }), {}, {
      snapshot: mixedCompanySearch, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    for (const [label, target] of [
      ['Search History', 'https://partner.example.test/search/history'],
      ['Search Profile', 'https://partner.example.test/search/profile'],
    ]) {
      const snapshot = `- link "${label}" [ref=e16]:\n  - /url: ${target}`;
      await expect(runAction(page, act({ ref: '', action: 'goto', value: target }), {}, { snapshot, posting }))
        .resolves.toMatchObject({ ok: true, navigation: true });
    }
    await expect(runAction(recoveryPage, act({ ref: '', action: 'goto', value: 'https://jobs.skyguide.ch/job/other/654321' }), {}, {
      snapshot: '', posting,
    })).resolves.toMatchObject({ ok: false, error: 'goto_target_not_in_snapshot' });

    const clicked: string[] = [];
    const searchLinkPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search Jobs', button: true, tag: 'a', href: '/search?q=123456',
          leaves: true, submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked.push('search-link'); },
      }),
    };
    await expect(runAction(searchLinkPage, act({ ref: 'e1', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const searchForm = {
      action: applyUrl,
      id: 'application-form',
      innerText: 'Application form',
      getAttribute: () => null,
      querySelectorAll: () => [],
    };
    const searchSubmitter: any = {
      tagName: 'BUTTON',
      type: 'submit',
      value: '',
      formAction: 'https://jobs.skyguide.ch/search?q=123456',
      innerText: 'Search Jobs',
      textContent: 'Search Jobs',
      labels: [],
      ownerDocument: { getElementById: () => null },
      getAttribute: (name: string) => name === 'type' ? 'submit' : null,
      closest: (selector: string) => selector === 'button, a, [role="button"], [role="link"], input[type="submit"], input[type="button"], [onclick]'
        ? searchSubmitter
        : selector === 'form' ? searchForm : null,
      matches: () => false,
    };
    const searchFormPage: any = {
      ...page,
      locator: () => ({
        evaluate: async (read: (element: any) => unknown) => read(searchSubmitter),
        click: async () => { clicked.push('search-submit'); },
      }),
    };
    await expect(runAction(searchFormPage, act({ ref: 'e2', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const neutralExternalLinkPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Open results', button: true, tag: 'a', href: 'https://partner.example.test/search?q=Pilot%20123456',
          leaves: true, submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked.push('neutral-search-link'); },
      }),
    };
    await expect(runAction(neutralExternalLinkPage, act({ ref: 'e18', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const neutralExternalSubmitter: any = {
      ...searchSubmitter,
      formAction: 'https://partner.example.test/search?q=Pilot%20123456',
      innerText: 'Open results',
      textContent: 'Open results',
    };
    const neutralExternalFormPage: any = {
      ...page,
      locator: () => ({
        evaluate: async (read: (element: any) => unknown) => read(neutralExternalSubmitter),
        click: async () => { clicked.push('neutral-search-form'); },
      }),
    };
    await expect(runAction(neutralExternalFormPage, act({ ref: 'e19', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const localLookupDestination = 'https://partner.example.test/search?type=company';
    const lookupPage = (info: Record<string, unknown>) => ({
      ...page,
      url: () => applyUrl,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', button: true, tag: 'a', leaves: true, inForm: false, submits: false,
          formAction: '', ...info,
        }),
        click: async () => { clicked.push('owned-lookup'); },
      }),
    });
    await expect(runAction(lookupPage({ href: localLookupDestination, lookupContext: 'Search company' }) as any,
      act({ ref: 'e29', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    await expect(runAction(lookupPage({ href: localLookupDestination, lookupContext: 'Search company job openings' }) as any,
      act({ ref: 'e29', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const ownedSearchSubmitter = {
      ...neutralExternalSubmitter,
      formAction: localLookupDestination,
      innerText: 'Search',
      textContent: 'Search',
    };
    const ownedSearchFormPage: any = {
      ...page,
      url: () => applyUrl,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', lookupContext: 'Search address autocomplete', button: true, tag: 'button',
          href: '', leaves: false, submits: true, inForm: true, formAction: ownedSearchSubmitter.formAction,
        }),
        click: async () => { clicked.push('owned-search-submit'); },
      }),
    };
    await expect(runAction(ownedSearchFormPage, act({ ref: 'e30', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    const mixedSearchFormPage: any = {
      ...ownedSearchFormPage,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', lookupContext: 'Search address autocomplete jobs', button: true, tag: 'button',
          href: '', leaves: false, submits: true, inForm: true, formAction: ownedSearchSubmitter.formAction,
        }),
        click: async () => { clicked.push('mixed-search-submit'); },
      }),
    };
    await expect(runAction(mixedSearchFormPage, act({ ref: 'e31', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    let enterPressed = false;
    const searchComboPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search jobs', button: false, tag: 'input', inputType: 'search',
          editable: true, inList: true, inForm: true, submits: false, href: '',
          formAction: 'https://jobs.skyguide.ch/search?q=123456',
        }),
        press: async () => { enterPressed = true; },
      }),
    };
    await expect(runAction(searchComboPage, act({ ref: 'e6', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(enterPressed).toBe(false);
    const searchFormEnterPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Keyword', button: false, tag: 'input', inputType: 'text',
          editable: true, inList: true, inForm: true, submits: false,
          formAction: postingUrl, formContext: 'Keyword   Location   Search Jobs', lookupContext: 'Keyword Location Search Jobs',
        }),
        press: async () => { enterPressed = true; },
      }),
    };
    await expect(runAction(searchFormEnterPage, act({ ref: 'e9', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(enterPressed).toBe(false);
    const searchBoxPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search jobs', button: false, tag: 'input', inputType: 'search',
          editable: true, inList: false, inForm: false, submits: false, formAction: '',
        }),
        press: async () => { enterPressed = true; },
      }),
    };
    await expect(runAction(searchBoxPage, act({ ref: 'e10', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(enterPressed).toBe(false);
    let keywordEnterPressed = false;
    const keywordSearchBoxPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Keyword', button: false, tag: 'input', inputType: 'search', role: 'searchbox',
          editable: true, inList: true, inForm: false, submits: false,
          lookupContext: 'Search Jobs and locations',
        }),
        press: async () => { keywordEnterPressed = true; },
      }),
    };
    await expect(runAction(keywordSearchBoxPage, act({ ref: 'e14', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(keywordEnterPressed).toBe(false);
    const unrelatedSearchBoxPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Keyword', button: false, tag: 'input', inputType: 'search', role: 'searchbox',
          editable: true, inList: true, inForm: false, submits: false,
          lookupContext: 'Search Profile history',
        }),
        press: async () => { keywordEnterPressed = true; },
      }),
    };
    await expect(runAction(unrelatedSearchBoxPage, act({ ref: 'e15', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    expect(keywordEnterPressed).toBe(true);
    const unownedSearchInput = (placeholder: string) => ({
      ...page,
      url: () => applyUrl,
      locator: () => ({
        evaluate: async () => ({
          name: 'Keyword', placeholder, button: false, tag: 'input', inputType: 'search', role: 'searchbox',
          editable: true, inList: true, inForm: true, submits: false, formAction: '', lookupContext: placeholder,
        }),
        press: async () => { keywordEnterPressed = true; },
      }),
    });
    keywordEnterPressed = false;
    for (const placeholder of ['Search', 'Keyword']) {
      await expect(runAction(unownedSearchInput(placeholder), act({ ref: 'e32', action: 'press', value: 'Enter' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    }
    expect(keywordEnterPressed).toBe(false);
    const publicUnownedSearchInput = { ...unownedSearchInput('Keyword'), url: () => postingUrl };
    await expect(runAction(publicUnownedSearchInput, act({ ref: 'e35', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(keywordEnterPressed).toBe(false);
    expect(clicked).toEqual(['owned-lookup', 'owned-search-submit']);

    const alertPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Create an alert', button: true, tag: 'button', href: '',
          leaves: false, submits: true, inForm: true, formAction: 'https://jobs.skyguide.ch/job/pilot/123456',
        }),
        click: async () => { clicked.push('create-alert'); },
      }),
    };
    await expect(runAction(alertPage, act({ ref: 'e4', action: 'click' }), {}, {
      posting: { ...posting, publicAlertOnly: true },
    })).resolves.toMatchObject({ ok: false, error: 'public_alert_only' });
    const alertJsPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search Jobs', button: true, tag: 'button', href: '',
          leaves: false, submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked.push('js-search'); },
      }),
    };
    await expect(runAction(alertJsPage, act({ ref: 'e7', action: 'click' }), {}, {
      posting: { ...posting, publicAlertOnly: true },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toEqual(['owned-lookup', 'owned-search-submit']);
    const alertFieldActions: string[] = [];
    const alertFieldPage: any = {
      ...page,
      goBack: async () => {},
      locator: () => ({
        evaluate: async () => ({
          name: 'Select how often to receive an alert', button: false, tag: 'select', inputType: '',
          editable: true, inForm: true, submits: false, formAction: '',
        }),
        fill: async () => { alertFieldActions.push('fill'); },
        selectOption: async () => { alertFieldActions.push('select'); },
        press: async () => { alertFieldActions.push('press'); },
      }),
    };
    for (const action of [
      act({ ref: 'e5', action: 'fill', value: '7' }),
      act({ ref: 'e5', action: 'select', value: '7' }),
      act({ ref: 'e5', action: 'press', value: 'Enter' }),
    ]) {
      await expect(runAction(alertFieldPage, action, {}, { posting: { ...posting, publicAlertOnly: true } }))
        .resolves.toMatchObject({ ok: false, error: 'public_alert_only' });
    }
    await expect(runAction(alertFieldPage, act({ ref: '', action: 'back' }), {}, {
      posting: { ...posting, publicAlertOnly: true },
    })).resolves.toMatchObject({ ok: true, navigation: true });
    expect(alertFieldActions).toEqual([]);

    let applyClicked = false;
    const applyPage: any = {
      ...page,
      locator: () => ({
        evaluate: async () => ({
          name: 'Apply now', button: true, tag: 'a', href: applyUrl,
          leaves: true, submits: false, inForm: false, formAction: '',
        }),
        click: async () => { applyClicked = true; },
      }),
    };
    await expect(runAction(applyPage, act({ ref: 'e3', action: 'click' }), {}, {
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, applicationEntry: true });
    expect(applyClicked).toBe(true);
  });

  it('uses the associated form owner for external submit buttons and Enter controls', async () => {
    const applyUrl = 'https://jobs.skyguide.ch/talentcommunity/apply/123456';
    const searchUrl = 'https://partner.example.test/search?q=Pilot%20123456';
    const form = {
      id: 'search-form', action: applyUrl, innerText: 'Application form', textContent: 'Application form',
      querySelectorAll: () => [], getAttribute: () => null,
    };
    const makeControl = (tagName: string, type: string, overrides: Record<string, unknown> = {}) => {
      const control: any = {
        tagName, type, form, formAction: tagName === 'BUTTON' ? searchUrl : '', value: '', id: 'external-control',
        innerText: 'Continue', textContent: 'Continue', labels: [], ownerDocument: { getElementById: () => null },
        getAttribute: (name: string) => name === 'type' ? type : name === 'formaction' && tagName === 'BUTTON' ? searchUrl : null,
        closest: (selector: string) => selector.startsWith('button, a,') ? control : null,
        matches: () => false,
        ...overrides,
      };
      return control;
    };
    let buttonClicked = false;
    const externalButton = makeControl('BUTTON', 'submit');
    const buttonPage: any = {
      url: () => applyUrl,
      locator: () => ({
        evaluate: async (read: (element: any) => unknown) => read(externalButton),
        click: async () => { buttonClicked = true; },
      }),
    };
    const posting = {
      postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456', applyUrl,
      selectedPostingRoutePairVerified: true,
    };
    await expect(runAction(buttonPage, act({ ref: 'e50', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(buttonClicked).toBe(false);

    let inputPressed = false;
    const externalInput = makeControl('INPUT', 'text', {
      form: { ...form, action: searchUrl, innerText: 'Application form', textContent: 'Application form' },
      formAction: '', innerText: '', textContent: '',
      getAttribute: (name: string) => name === 'type' ? 'text' : null,
    });
    const inputPage: any = {
      ...buttonPage,
      locator: () => ({
        evaluate: async (read: (element: any) => unknown) => read(externalInput),
        press: async () => { inputPressed = true; },
      }),
    };
    await expect(runAction(inputPage, act({ ref: 'e51', action: 'press', value: 'Enter' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(inputPressed).toBe(false);
  });

  it.each(['Country', 'Title'])('allows Enter on an application-owned %s combobox', async (name) => {
    let pressed = false;
    const page: any = {
      url: () => 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      locator: () => ({
        evaluate: async () => ({
          name, button: false, tag: 'input', inputType: 'text', role: 'combobox',
          editable: true, inList: true, inForm: true, submits: false,
          formAction: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
          lookupContext: name, applicationForm: true, nonApplicationForm: false,
        }),
        press: async () => { pressed = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e52', action: 'press', value: 'Enter' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: true });
    expect(pressed).toBe(true);
  });

  it.each([
    'Search Jobs',
    'sEaRcH JoBs',
    'Search Jobs alerts',
    'Jobs suchen',
    'Stellenangebote suchen',
    'Finden Stellenangebote',
    'Finde Stellenangebote',
    'Rechercher les offres',
    'Trouver un emploi',
    'Cerca lavoro',
    'Trova lavoro',
    'Trovare lavoro',
    'Cerca annunci',
    'Buscar empleos',
    'Buscar trabajo',
    'Busca trabajo',
    'Encontrar trabajo',
    'Encontrar empleo',
    'Pesquisar vagas',
    'Procurar empregos',
    'Procurar trabalho',
    'Finde Jobs',
    'Encontre emprego',
  ])('blocks a destination-less localized search action on the verified SuccessFactors posting: %s', async (label) => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/123456';
    let clicked = false;
    const page: any = {
      url: () => postingUrl,
      locator: () => ({
        evaluate: async () => ({
          name: label, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e8', action: 'click' }), {}, {
      posting: {
        postingUrl,
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it.each([
    { name: 'Search', lookupContext: 'Job search tools' },
    { name: 'Job Search', lookupContext: '' },
    { name: 'Jobsuche', lookupContext: '' },
    { name: 'Stellensuche', lookupContext: '' },
    { name: 'Suchen', lookupContext: 'Stellenangebote und Filter' },
    { name: 'Recherche', lookupContext: "Recherche des offres d'emploi" },
    { name: 'Cerca', lookupContext: 'Cerca lavoro' },
    { name: 'Search', title: 'Search jobs', lookupContext: '' },
    { name: 'Search', labelName: 'Job Search', lookupContext: '' },
  ])('blocks localized or context-bound search controls: $name', async ({ name, title = '', labelName = '', lookupContext }) => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/123456';
    let clicked = false;
    const page: any = {
      url: () => postingUrl,
      locator: () => ({
        evaluate: async () => ({
          name, title, labelName, lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e12', action: 'click' }), {}, {
      posting: {
        postingUrl,
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it.each(['Search', 'Suche', 'Suchen', 'Recherche', 'Cerca', 'Search…', 'Suche:'])
    ('fails closed for an ambiguous bare search action in the verified vacancy flow: %s', async (name) => {
      let clicked = false;
      const page: any = {
        url: () => 'https://jobs.skyguide.ch/job/pilot/123456',
        locator: () => ({
          evaluate: async () => ({
            name, button: true, tag: 'button', href: '', leaves: false,
            submits: false, inForm: false, formAction: '', lookupContext: '', context: 'Address autocomplete', formContext: 'Address autocomplete',
          }),
          click: async () => { clicked = true; },
        }),
      };
      await expect(runAction(page, act({ ref: 'e16', action: 'click' }), {}, {
        posting: {
          postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
          applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
          selectedPostingRoutePairVerified: true,
        },
      })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      expect(clicked).toBe(false);
    });

  it('scopes bare Search on the public route while allowing application-form lookup controls', async () => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/123456';
    const applyUrl = 'https://jobs.skyguide.ch/talentcommunity/apply/123456';
    const posting = { postingUrl, applyUrl, selectedPostingRoutePairVerified: true };
    let clicked = 0;
    const makePage = (url: string, lookupContext = '', formContext = '') => ({
      url: () => url,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', lookupContext, formContext, context: formContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked += 1; },
      }),
    });
    await expect(runAction(makePage(applyUrl) as any, act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl, 'Address autocomplete and company lookup') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    await expect(runAction(makePage(applyUrl, 'Search', 'Address autocomplete and company lookup') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl, 'Company lookup and Job search') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl, 'Job filter options') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl, 'Search Jobs') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const explicitApplySearchPage: any = {
      ...makePage(applyUrl),
      locator: () => ({
        evaluate: async () => ({
          name: 'Search Jobs', button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked += 1; },
      }),
    };
    await expect(runAction(explicitApplySearchPage, act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl) as any, act({ ref: 'e21', action: 'click' }), {}, {
      posting: { ...posting, publicAlertOnly: true },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage('https://jobs.skyguide.ch/de/search?q=123456') as any,
      act({ ref: 'e21', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(1);
  });

  it.each([
    { name: 'Cerca', lookupContext: 'Cerca azienda' },
    { name: 'Cerca', lookupContext: 'Cerca aziende' },
    { name: 'Ricerca', lookupContext: 'Ricerca indirizzo' },
    { name: 'Ricerca', lookupContext: 'Ricerca indirizzi' },
    { name: 'Suche', lookupContext: 'Suche Unternehmen' },
    { name: 'Suche', lookupContext: 'Suche Firmen' },
    { name: 'Suche', lookupContext: 'Suche Adressen' },
    { name: 'Suche', lookupContext: 'Suche Anschriften' },
    { name: 'Search', lookupContext: 'Finden Sie eine Firma' },
    { name: 'Search', lookupContext: 'Firma finden' },
    { name: 'Recherche', lookupContext: 'Recherche adresse' },
    { name: 'Recherche', lookupContext: 'Recherche adresses' },
    { name: 'Recherche', lookupContext: 'Recherche entreprises' },
    { name: 'Chercher', lookupContext: 'Chercher adresses' },
    { name: 'Search', lookupContext: 'Trouver une entreprise' },
    { name: 'Buscar', lookupContext: 'Buscar empresa' },
    { name: 'Buscar', lookupContext: 'Buscar empresas' },
    { name: 'Buscar', lookupContext: 'Buscar direcciones' },
    { name: 'Search', lookupContext: 'Encontrar una empresa' },
    { name: 'Search', lookupContext: 'Trova un’azienda' },
    { name: 'Pesquisar', lookupContext: 'Pesquisar endereço' },
    { name: 'Pesquisar', lookupContext: 'Pesquisar endereços' },
    { name: 'Pesquisar', lookupContext: 'Pesquisar empresas' },
    { name: 'Cerca', lookupContext: 'Cerca città e CAP' },
  ])('allows a localized non-job lookup on the selected application form: $lookupContext', async ({ name, lookupContext }) => {
    let clicked = false;
    const page: any = {
      url: () => 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      locator: () => ({
        evaluate: async () => ({
          name, lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e24', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: true });
    expect(clicked).toBe(true);
  });

  it.each([
    { name: 'Cerca', lookupContext: 'Cerca offerte di lavoro' },
    { name: 'Suche', lookupContext: 'Suche Stellenangebote' },
    { name: 'Recherche', lookupContext: "Recherche des offres d'emploi" },
    { name: 'Chercher', lookupContext: 'Chercher un emploi' },
  ])('still blocks localized vacancy search from an application route: $lookupContext', async ({ name, lookupContext }) => {
    let clicked = false;
    const page: any = {
      url: () => 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      locator: () => ({
        evaluate: async () => ({
          name, lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e25', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it('derives non-job lookup ownership from the control group, not a separate form section', async () => {
    const posting = {
      postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
      applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      selectedPostingRoutePairVerified: true,
    };
    const makePage = (groupText: string, formText = 'Application form') => {
      const form = {
        id: 'application-form',
        action: posting.applyUrl,
        innerText: formText,
        textContent: formText,
        querySelectorAll: () => [],
        getAttribute: () => null,
      };
      const group = {
        innerText: groupText,
        textContent: groupText,
        getAttribute: () => null,
        querySelector: () => null,
      };
      const control: any = {
        tagName: 'BUTTON',
        type: 'button',
        value: '',
        id: 'lookup-control',
        innerText: 'Search',
        textContent: 'Search',
        parentElement: group,
        labels: [],
        ownerDocument: { getElementById: () => null },
        getAttribute: (name: string) => name === 'type' ? 'button' : null,
        closest: (selector: string) => {
          if (selector.startsWith('button, a,')) return control;
          if (selector === 'form') return form;
          if (selector.startsWith('fieldset,')) return group;
          return null;
        },
        matches: () => false,
      };
      let clicked = false;
      return {
        url: () => posting.applyUrl,
        locator: () => ({
          evaluate: async (read: (element: any) => unknown) => read(control),
          click: async () => { clicked = true; },
        }),
        wasClicked: () => clicked,
      };
    };

    const separateSection = makePage('Search', 'Application form · Address autocomplete and company lookup');
    await expect(runAction(separateSection as any, act({ ref: 'e27', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(separateSection.wasClicked()).toBe(false);

    const localLookupGroup = makePage('Search company lookup');
    await expect(runAction(localLookupGroup as any, act({ ref: 'e27', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    expect(localLookupGroup.wasClicked()).toBe(true);

    const mixedGroup = makePage('Search company lookup and job vacancies');
    await expect(runAction(mixedGroup as any, act({ ref: 'e27', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(mixedGroup.wasClicked()).toBe(false);
  });

  it('does not borrow lookup evidence from a sibling fieldset through a generic wrapper', async () => {
    const posting = {
      postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
      applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      selectedPostingRoutePairVerified: true,
    };
    const siblingFieldset = { innerText: 'Company lookup', textContent: 'Company lookup', getAttribute: () => null };
    let clicked = false;
    const wrapper = { innerText: 'Company lookup Search', textContent: 'Company lookup Search', children: [siblingFieldset] };
    const control: any = {
      tagName: 'BUTTON', type: 'button', value: '', id: 'detached-search',
      innerText: 'Search', textContent: 'Search', parentElement: wrapper,
      labels: [], ownerDocument: { getElementById: () => null }, getAttribute: () => null,
      closest: (selector: string) => selector.startsWith('button, a,') ? control : null,
      matches: () => false,
    };
    const page: any = {
      url: () => posting.applyUrl,
      locator: () => ({
        evaluate: async (read: (element: any) => unknown) => read(control),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e42', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it('does not let an aria-labeled wrapper own a sibling Search link, but accepts explicit lookup groups', async () => {
    const posting = {
      postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
      applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      selectedPostingRoutePairVerified: true,
    };
    const makePage = (ownerKind: 'aria-label-wrapper' | 'aria-labelledby-wrapper' | 'fieldset' | 'role-group') => {
      // Mirrors the review fixture: <div aria-label="Company lookup"><fieldset>…</fieldset><a href="/search">Search</a></div>.
      const fieldset = {
        innerText: 'Company Company name', textContent: 'Company Company name',
        getAttribute: () => null,
        querySelector: () => ({ textContent: 'Company' }),
      };
      const wrapper = {
        innerText: 'Company lookup Company Company name Search',
        textContent: 'Company lookup Company Company name Search',
        getAttribute: (name: string) => name === 'aria-label' && ownerKind === 'aria-label-wrapper'
          ? 'Company lookup'
          : name === 'aria-labelledby' && ownerKind === 'aria-labelledby-wrapper'
            ? 'company-lookup-heading' : null,
        querySelector: () => null,
      };
      const group = {
        innerText: 'Company lookup Search',
        textContent: 'Company lookup Search',
        getAttribute: (name: string) => name === 'role' ? 'group' : name === 'aria-label' ? 'Company lookup' : null,
        querySelector: () => null,
      };
      let clicked = false;
      const control: any = {
        tagName: 'A', type: '', value: '', id: 'company-search',
        innerText: 'Search', textContent: 'Search', parentElement: wrapper,
        labels: [], ownerDocument: { getElementById: () => ({ textContent: 'Company lookup' }) },
        getAttribute: (name: string) => name === 'href' ? '/search' : null,
        closest: (selector: string) => {
          if (selector.startsWith('button, a,')) return control;
          if (selector === 'form') return null;
          if (selector.startsWith('fieldset,')) {
            if (ownerKind === 'fieldset') return fieldset;
            if (ownerKind === 'role-group') return group;
            if (ownerKind === 'aria-label-wrapper' && selector.includes('[aria-label]')) return wrapper;
            if (ownerKind === 'aria-labelledby-wrapper' && selector.includes('[aria-labelledby]')) return wrapper;
          }
          return null;
        },
        matches: () => false,
      };
      return {
        page: {
          url: () => posting.applyUrl,
          locator: () => ({
            evaluate: async (read: (element: any) => unknown) => read(control),
            click: async () => { clicked = true; },
          }),
        },
        wasClicked: () => clicked,
      };
    };

    for (const ownerKind of ['aria-label-wrapper', 'aria-labelledby-wrapper'] as const) {
      const page = makePage(ownerKind);
      await expect(runAction(page.page as any, act({ ref: 'e43', action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      expect(page.wasClicked()).toBe(false);
    }

    for (const ownerKind of ['fieldset', 'role-group'] as const) {
      const page = makePage(ownerKind);
      await expect(runAction(page.page as any, act({ ref: 'e44', action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: true });
      expect(page.wasClicked()).toBe(true);
    }
  });

  it.each([
    'Search company careers',
    'Search company Karriere',
    'Search company carrière',
    'Search company carriera',
    'Search company carrera',
    'Search company carreira',
  ])('keeps localized career intent fail-closed despite nearby company context: %s', async (lookupContext) => {
    let clicked = false;
    const page: any = {
      url: () => 'https://redirect.example.test/account',
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e43', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it('keeps ambiguous SuccessFactors search targets blocked after redirect, with only local non-job lookup exempted', async () => {
    const posting = {
      postingUrl: 'https://jobs.skyguide.ch/job/pilot/654321',
      applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
      selectedPostingRoutePairVerified: false,
      selectedSuccessFactorsRouteCandidate: true,
    };
    let clicks = 0;
    const pageFor = (info: Record<string, unknown>) => ({
      url: () => 'https://redirect.example.test/account',
      locator: () => ({
        evaluate: async () => ({ button: true, tag: 'a', leaves: true, submits: false, inForm: false,
          formAction: '', ...info }),
        click: async () => { clicks += 1; },
      }),
    });
    const searchTarget = 'https://partner.example.test/search?q=Pilot%20123456';
    await expect(runAction(pageFor({ name: 'Continue', href: searchTarget }), act({ ref: 'e53', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(pageFor({ name: 'Search', href: 'https://partner.example.test/search?type=company',
      lookupContext: 'Search company directory' }), act({ ref: 'e54', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    expect(clicks).toBe(1);
  });

  it('keeps ambiguous SuccessFactors module routes fail-closed for search clicks and listing navigation', async () => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/5252';
    const applyUrls = [
      'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_application&career_job_req_id=5252&job=5253',
      'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_application&job=5252',
      'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_application&career_job_req_id=5252&career_job_req_id=5252',
    ];
    const listingUrl = 'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_listing&navBarLevel=JOB_SEARCH';
    const listingSnapshot = `- link "Continue" [ref=e91]:\n  - /url: ${listingUrl}`;

    for (const applyUrl of applyUrls) {
      const posting = {
        postingUrl,
        applyUrl,
        selectedPostingRoutePairVerified: false,
        selectedSuccessFactorsRouteCandidate: isPotentialSuccessFactorsRouteCandidate({ applyUrl, postingUrl }),
      };
      expect(posting.selectedSuccessFactorsRouteCandidate).toBe(true);

      const pageFor = (name: string) => {
        let clicks = 0;
        let navigated = '';
        const page: any = {
          url: () => applyUrl,
          goto: async (target: string) => { navigated = target; },
          locator: () => ({
            evaluate: async () => ({ name, button: true, tag: 'a', href: listingUrl,
              leaves: true, submits: false, inForm: false, formAction: '' }),
            click: async () => { clicks += 1; },
          }),
        };
        return { page, clicked: () => clicks, navigated: () => navigated };
      };
      const clickPage = pageFor('Search jobs');
      await expect(runAction(clickPage.page, act({ ref: 'e92', action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      const gotoPage = pageFor('Continue');
      await expect(runAction(gotoPage.page, act({ ref: '', action: 'goto', value: listingUrl }), {}, {
        snapshot: listingSnapshot, posting,
      })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      expect(clickPage.clicked()).toBe(0);
      expect(gotoPage.navigated()).toBe('');
    }
  });

  it('blocks neutral links to SuccessFactors career modules identified only by a job selector', async () => {
    const applyUrl = 'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_application&career_job_req_id=5252&job=5253';
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/5252';
    const targets = [
      'https://career55.sapsf.eu/career?job=5253',
      'https://career55.sapsf.eu/careers?jobid=5253',
    ];
    const posting = {
      postingUrl,
      applyUrl,
      selectedPostingRoutePairVerified: false,
      selectedSuccessFactorsRouteCandidate: isPotentialSuccessFactorsRouteCandidate({ applyUrl, postingUrl }),
    };
    expect(posting.selectedSuccessFactorsRouteCandidate).toBe(true);

    for (const target of targets) {
      let clicks = 0;
      const page: any = {
        url: () => applyUrl,
        locator: () => ({
          evaluate: async () => ({ name: 'Continue', button: true, tag: 'a', href: target,
            leaves: true, submits: false, inForm: false, formAction: '' }),
          click: async () => { clicks += 1; },
        }),
      };
      await expect(runAction(page, act({ ref: 'e93', action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false });
      expect(clicks).toBe(0);
    }
  });

  it('fails closed on ambiguous generic Search when the SuccessFactors route pair is unverified', async () => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/654321';
    const applyUrl = 'https://jobs.skyguide.ch/talentcommunity/apply/123456';
    let clicked = 0;
    const makePage = (url: string, lookupContext = '') => ({
      url: () => url,
      locator: () => ({
        evaluate: async () => ({
          name: 'Search', lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { clicked += 1; },
      }),
    });
    const posting = {
      postingUrl,
      applyUrl,
      selectedPostingRoutePairVerified: false,
      selectedSuccessFactorsRouteCandidate: true,
    };
    await expect(runAction(makePage(applyUrl) as any, act({ ref: 'e23', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    await expect(runAction(makePage(applyUrl, 'Address autocomplete and company lookup') as any,
      act({ ref: 'e23', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    await expect(runAction(makePage('https://jobs.skyguide.ch/search?q=123456') as any,
      act({ ref: 'e23', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const mismatchTarget = 'https://partner.example.test/search?q=Pilot%20123456';
    const mismatchLink = `- link "Continue" [ref=e33]:\n  - /url: ${mismatchTarget}`;
    let navigated = '';
    const mismatchGotoPage: any = { url: () => applyUrl, goto: async (target: string) => { navigated = target; } };
    await expect(runAction(mismatchGotoPage, act({ ref: '', action: 'goto', value: mismatchTarget }), {}, {
      snapshot: mismatchLink, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const mismatchPublicPage: any = { url: () => postingUrl, goto: async (target: string) => { navigated = target; } };
    await expect(runAction(mismatchPublicPage, act({ ref: '', action: 'goto', value: mismatchTarget }), {}, {
      snapshot: mismatchLink, posting,
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    const exactApplyContinue = `- link "Continue" [ref=e34]:\n  - /url: ${applyUrl}`;
    await expect(runAction(mismatchGotoPage, act({ ref: '', action: 'goto', value: applyUrl }), {}, {
      snapshot: exactApplyContinue, posting,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    for (const label of ['Apply now', 'Applica']) {
      const exactApplyCta = `- link "${label}" [ref=e35]:\n  - /url: ${applyUrl}`;
      await expect(runAction(mismatchGotoPage, act({ ref: '', action: 'goto', value: applyUrl }), {}, {
        snapshot: exactApplyCta, posting, allowApplicationEntry: true,
      })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });
    }
    let clickReads = 0;
    let appClicked = false;
    const mismatchClickPage: any = {
      url: () => applyUrl,
      locator: () => ({
        evaluate: async () => ++clickReads === 1 ? {
          name: 'Applica', button: true, tag: 'a', href: applyUrl, leaves: true,
          submits: false, inForm: false, formAction: '', editable: false, inList: false,
        } : true,
        click: async () => { appClicked = true; },
      }),
    };
    await expect(runAction(mismatchClickPage, act({ ref: 'e35', action: 'click' }), {}, {
      posting,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    expect(appClicked).toBe(false);
    clickReads = 0;
    await expect(runAction(mismatchClickPage, act({ ref: 'e35', action: 'click' }), {}, {
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, applicationEntry: true });
    expect(appClicked).toBe(true);
    expect(navigated).toBe(applyUrl);
    expect(clicked).toBe(1);
  });

  it('blocks SuccessFactors career listing namespaces while preserving the selected application route', async () => {
    const postingUrl = 'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_listing&career_job_req_id=5252';
    const applyUrl = 'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5252';
    const posting = { postingUrl, applyUrl, selectedPostingRoutePairVerified: true };
    const listingTargets = [
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_listing_summary&navBarLevel=JOB_SEARCH',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_listing',
      'https://career5.successfactors.eu/career?company=3397177P&Career_Ns=JOB_LISTING_SUMMARY',
      'https://career5.successfactors.eu/career?company=3397177P&navBarLevel=JOB_SEARCH',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&Career_Ns=job_listing',
      'https://career5.successfactors.eu/career?company=3397177P&navBarLevel=JOB_SEARCH&NavBarLevel=JOB_APPLICATION',
    ];
    const navigated: string[] = [];
    let clicks = 0;
    const gotoPage: any = { url: () => postingUrl, goto: async (url: string) => { navigated.push(url); } };
    for (const [index, target] of listingTargets.entries()) {
      const snapshot = `- link "Continue" [ref=e${index + 50}]:\n  - /url: ${target}`;
      await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: target }), {}, {
        snapshot, posting,
      })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      const clickPage: any = {
        url: () => postingUrl,
        locator: () => ({
          evaluate: async () => ({ name: 'Continue', button: true, tag: 'a', href: target,
            leaves: true, submits: false, inForm: false, formAction: '' }),
          click: async () => { clicks += 1; },
        }),
      };
      await expect(runAction(clickPage, act({ ref: `e${index + 50}`, action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    }
    expect(navigated).toEqual([]);
    expect(clicks).toBe(0);

    const exactApplicationSnapshot = `- link "Continue" [ref=e60]:\n  - /url: ${applyUrl}`;
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: applyUrl }), {}, {
      snapshot: exactApplicationSnapshot, posting,
    })).resolves.toMatchObject({ ok: true, navigation: true });
    const applicationCaseVariant = applyUrl.replace('career_ns=job_application', 'Career_Ns=JOB_APPLICATION');
    const applicationCaseSnapshot = `- link "Continue" [ref=e61]:\n  - /url: ${applicationCaseVariant}`;
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: applicationCaseVariant }), {}, {
      snapshot: applicationCaseSnapshot, posting,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    const ownedCaseVariant = `${applicationCaseVariant}&entry=posting-cta`;
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: ownedCaseVariant }), {}, {
      snapshot: `- link "Applica" [ref=e62]:\n  - /url: ${ownedCaseVariant}`,
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });
    let applicationClicks = 0;
    const applicationClickPage: any = {
      url: () => postingUrl,
      locator: () => ({
        evaluate: async () => ({ name: 'Continue', button: true, tag: 'a', href: applyUrl,
          leaves: true, submits: false, inForm: false, formAction: '' }),
        click: async () => { applicationClicks += 1; },
      }),
    };
    await expect(runAction(applicationClickPage, act({ ref: 'e63', action: 'click' }), {}, { posting }))
      .resolves.toMatchObject({ ok: true });
    expect(applicationClicks).toBe(1);
    const unboundApplicationTargets = [
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5253',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5252&career_job_req_id=5253',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=unknown',
    ];
    for (const [index, target] of unboundApplicationTargets.entries()) {
      const snapshot = `- link "Continue" [ref=e${index + 64}]:\n  - /url: ${target}`;
      await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: target }), {}, {
        snapshot, posting,
      })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
      const applicationTargetClickPage: any = {
        url: () => postingUrl,
        locator: () => ({
          evaluate: async () => ({ name: 'Continue', button: true, tag: 'a', href: target,
            leaves: true, submits: false, inForm: false, formAction: '' }),
          click: async () => { applicationClicks += 1; },
        }),
      };
      await expect(runAction(applicationTargetClickPage, act({ ref: `e${index + 64}`, action: 'click' }), {}, { posting }))
        .resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    }
    expect(applicationClicks).toBe(1);

    const ownedApplicationTarget = 'https://career5.successfactors.eu/career?career_ns=job_application&company=3397177P&career_job_req_id=5252&entry=posting-cta';
    const ownedApplicationSnapshot = `- link "Applica" [ref=e70]:\n  - /url: ${ownedApplicationTarget}`;
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: ownedApplicationTarget }), {}, {
      snapshot: ownedApplicationSnapshot, posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });
    const ownedApplicationClickPage: any = {
      url: () => postingUrl,
      locator: () => ({
        evaluate: async () => ({ name: 'Applica', button: true, tag: 'a', href: ownedApplicationTarget,
          leaves: true, submits: false, inForm: false, formAction: '' }),
        click: async () => { applicationClicks += 1; },
      }),
    };
    await expect(runAction(ownedApplicationClickPage, act({ ref: 'e70', action: 'click' }), {}, {
      posting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, applicationEntry: true });
    expect(applicationClicks).toBe(2);

    const mismatchedOwnedApplicationTargets = [
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5253&entry=posting-cta',
      'https://career5.successfactors.eu/career?company=DifferentTenant&career_ns=job_application&career_job_req_id=5252&entry=posting-cta',
      'https://career6.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5252&entry=posting-cta',
      'https://career5.successfactors.eu/career?company=3397177P&career_ns=job_application&career_job_req_id=5252&career_job_req_id=5252&entry=posting-cta',
    ];
    for (const [index, target] of mismatchedOwnedApplicationTargets.entries()) {
      await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: target }), {}, {
        snapshot: `- link "Applica" [ref=e${index + 72}]:\n  - /url: ${target}`,
        posting, allowApplicationEntry: true,
      })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    }

    const unverifiedPosting = { ...posting, selectedPostingRoutePairVerified: false,
      selectedSuccessFactorsRouteCandidate: true };
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: applyUrl }), {}, {
      snapshot: exactApplicationSnapshot, posting: unverifiedPosting,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: applyUrl }), {}, {
      snapshot: `- link "Applica" [ref=e71]:\n  - /url: ${applyUrl}`,
      posting: unverifiedPosting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: true, navigation: true, applicationEntry: true });

    const unparsedSelectedPosting = {
      ...unverifiedPosting,
      applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/5252',
      requirementId: '5252',
    };
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: ownedApplicationTarget }), {}, {
      snapshot: ownedApplicationSnapshot, posting: unparsedSelectedPosting, allowApplicationEntry: true,
    })).resolves.toMatchObject({ ok: false, error: 'application_entry_unavailable' });

    const nonSuccessFactorsTarget = 'https://partner.example.test/career?career_ns=job_listing_summary&navBarLevel=JOB_SEARCH';
    await expect(runAction(gotoPage, act({ ref: '', action: 'goto', value: nonSuccessFactorsTarget }), {}, {
      snapshot: `- link "Continue" [ref=e62]:\n  - /url: ${nonSuccessFactorsTarget}`, posting,
    })).resolves.toMatchObject({ ok: true, navigation: true });
    expect(navigated).toEqual([applyUrl, ownedCaseVariant, ownedApplicationTarget, applyUrl, nonSuccessFactorsTarget]);
  });

  it.each(['Research jobs', 'Finder jobs'])
    ('keeps search-word near-matches available on the verified posting: %s', async (name) => {
      let clicked = false;
      const page: any = {
        url: () => 'https://jobs.skyguide.ch/job/pilot/123456',
        locator: () => ({
          evaluate: async () => ({
            name, button: true, tag: 'button', href: '', leaves: false,
            submits: false, inForm: false, formAction: '', context: 'Applicant profile actions',
          }),
          click: async () => { clicked = true; },
        }),
      };
      await expect(runAction(page, act({ ref: 'e22', action: 'click' }), {}, {
        posting: {
          postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
          applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
          selectedPostingRoutePairVerified: true,
        },
      })).resolves.toMatchObject({ ok: true });
      expect(clicked).toBe(true);
    });

  it.each([
    { name: 'Search History', context: 'Candidate history panel' },
    { name: 'Search Profile', context: 'Candidate profile actions' },
  ])('keeps non-job search controls available: $name', async ({ name, context }) => {
    let clicked = false;
    const page: any = {
      url: () => 'https://jobs.skyguide.ch/job/pilot/123456',
      locator: () => ({
        evaluate: async () => ({
          name, context, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e13', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: true });
    expect(clicked).toBe(true);
  });

  it.each(['Search Jobs', 'Jobsuche', 'Cerca lavoro'])
    ('blocks a visible localized job-search link before cross-origin goto: %s', async (label) => {
      const target = 'https://partner.example.test/search';
      let navigated = '';
      const page: any = {
        url: () => 'https://jobs.skyguide.ch/job/pilot/123456',
        goto: async (href: string) => { navigated = href; },
      };
      const snapshot = `- link "${label}" [ref=e20]:\n  - /url: ${target}`;
      await expect(runAction(page, act({ ref: '', action: 'goto', value: target }), {}, {
        snapshot,
        posting: {
          postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
          applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
          selectedPostingRoutePairVerified: true,
        },
      })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
      expect(navigated).toBe('');
    });

  it.each([
    { label: 'Busca trabajo', target: 'https://partner.example.test/vacantes/123456' },
    { label: 'Finde Jobs', target: 'https://partner.example.test/positions/123456' },
    { label: 'Encontre emprego', target: 'https://partner.example.test/jobs/123456' },
  ])('blocks localized vacancy actions on non-search destinations after redirect: $label', async ({ label, target }) => {
    let clicked = false;
    const page: any = {
      url: () => 'https://redirect.example.test/account',
      locator: () => ({
        evaluate: async () => ({
          name: label, button: true, tag: 'a', href: target, leaves: true,
          submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e37', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it('keeps the verified search-action guard active after a redirect changes the current host', async () => {
    let clicked = false;
    const page: any = {
      url: () => 'https://redirect.example.test/account',
      locator: () => ({
        evaluate: async () => ({
          name: 'Search Jobs', button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: false, formAction: '',
        }),
        click: async () => { clicked = true; },
      }),
    };
    await expect(runAction(page, act({ ref: 'e8', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    })).resolves.toMatchObject({ ok: false, error: 'unbound_successfactors_search' });
    expect(clicked).toBe(false);
  });

  it.each([
    { name: 'Search', lookupContext: '', expected: 'unbound_successfactors_search', clicked: false },
    { name: 'Recherche', lookupContext: 'Recherche adresse autocomplete', expected: '', clicked: true },
    { name: 'Suche', lookupContext: 'Suche Unternehmen lookup', expected: '', clicked: true },
    { name: 'Cerca', lookupContext: 'Cerca offerte di lavoro', expected: 'unbound_successfactors_search', clicked: false },
  ])('keeps generic controls fail-closed across ambiguous redirects while honoring lookup ownership: $lookupContext', async ({ name, lookupContext, expected, clicked }) => {
    let wasClicked = false;
    const page: any = {
      url: () => 'https://redirect.example.test/account',
      locator: () => ({
        evaluate: async () => ({
          name, lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { wasClicked = true; },
      }),
    };
    const result = await runAction(page, act({ ref: 'e26', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    });
    if (expected) expect(result).toMatchObject({ ok: false, error: expected });
    else expect(result).toMatchObject({ ok: true });
    expect(wasClicked).toBe(clicked);
  });

  it.each([
    { name: 'Search', lookupContext: '', expected: 'unbound_successfactors_search', clicked: false },
    { name: 'Recherche', lookupContext: 'Recherche adresse autocomplete', expected: '', clicked: true },
    { name: 'Cerca', lookupContext: 'Cerca offerte di lavoro', expected: 'unbound_successfactors_search', clicked: false },
  ])('uses local ownership on a third-party search redirect: $lookupContext', async ({ name, lookupContext, expected, clicked }) => {
    let wasClicked = false;
    const page: any = {
      url: () => 'https://redirect.example.test/search?q=Pilot%20123456',
      locator: () => ({
        evaluate: async () => ({
          name, lookupContext, button: true, tag: 'button', href: '', leaves: false,
          submits: false, inForm: true, formAction: '',
        }),
        click: async () => { wasClicked = true; },
      }),
    };
    const result = await runAction(page, act({ ref: 'e34', action: 'click' }), {}, {
      posting: {
        postingUrl: 'https://jobs.skyguide.ch/job/pilot/123456',
        applyUrl: 'https://jobs.skyguide.ch/talentcommunity/apply/123456',
        selectedPostingRoutePairVerified: true,
      },
    });
    if (expected) expect(result).toMatchObject({ ok: false, error: expected });
    else expect(result).toMatchObject({ ok: true });
    expect(wasClicked).toBe(clicked);
  });

  it('applies alert-only restrictions per route and restores them after returning from the application', async () => {
    const postingUrl = 'https://jobs.skyguide.ch/job/pilot/123456';
    const applyUrl = 'https://jobs.skyguide.ch/talentcommunity/apply/123456';
    let currentUrl = postingUrl;
    let filled = '';
    const alertFieldActions: string[] = [];
    const page: any = {
      url: () => currentUrl,
      title: async () => currentUrl === postingUrl ? 'Pilot' : 'Application',
      content: async () => '',
      ariaSnapshot: async () => currentUrl === postingUrl
        ? '- link "Apply now" [ref=e1]\n- textbox "Alert frequency" [ref=e2]'
        : '- textbox "First name" [ref=e3]',
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      goBack: async () => { currentUrl = postingUrl; },
      locator: (selector: string) => selector === 'aria-ref=e1'
        ? {
          evaluate: async () => ({
            name: 'Apply now', button: true, tag: 'a', href: applyUrl,
            leaves: true, submits: false, inForm: false, formAction: '',
          }),
          click: async () => { currentUrl = applyUrl; },
        }
        : selector === 'aria-ref=e2'
          ? {
            evaluate: async () => ({
              name: 'Select how often to receive an alert', button: false, tag: 'select',
              editable: true, inForm: true, submits: false, formAction: '',
            }),
            fill: async () => { alertFieldActions.push('fill'); },
          }
          : {
          evaluate: async () => ({
            name: 'First name', button: false, tag: 'input', inputType: 'text',
            editable: true, inForm: true, submits: false, formAction: '',
          }),
          fill: async (value: string) => { filled = value; },
        },
    };
    let round = 0;
    const result = await completeWithAgent({
      page,
      hint: 'application_stage_unknown',
      candidate: null,
      candidateLocale: 'it',
      allowApplicationEntry: async (_targetPage: any, _action: any, info: any) => info?.href === applyUrl,
      posting: { postingUrl, applyUrl },
      publicAlertOnlyForPage: async () => currentUrl === postingUrl,
      codex: async () => {
        round += 1;
        if (round === 1) return turn('ACT', [act({ ref: 'e1', action: 'click', value: 'Apply now' })]);
        if (round === 2) return turn('ACT', [act({ ref: 'e3', action: 'fill', value: 'Synthetic' })]);
        if (round === 3) return turn('ACT', [act({ ref: '', action: 'back' })]);
        return turn('ACT', [act({ ref: 'e2', action: 'fill', value: '7' })]);
      },
    });

    expect(result.status).toBe('PARKED');
    expect(result.enteredApplicationEntry).toBe(true);
    expect(currentUrl).toBe(postingUrl);
    expect(filled).toBe('Synthetic');
    expect(alertFieldActions).toEqual([]);
    expect(result.evidence.rounds.flatMap((item: any) => item.actions))
      .toContainEqual(expect.objectContaining({ error: 'public_alert_only' }));
  });

  it.each([true, false])('waits for the popup to leave about:blank#resume (navigates: %s)', async (navigates) => {
    const listeners = new Map<string, Set<(value: any) => void>>();
    let popupUrl = 'about:blank#resume';
    const blankReads: string[] = [];
    const readPopup = (value: string) => {
      if (popupUrl === 'about:blank#resume') blankReads.push(value);
      return value;
    };
    const popup = {
      url: () => popupUrl,
      waitForURL: vi.fn(async (predicate: (url: URL) => boolean) => {
        expect(predicate(new URL(popupUrl))).toBe(false);
        const destination = new URL('https://careers.example.test/login');
        expect(predicate(destination)).toBe(true);
        if (navigates) popupUrl = destination.href;
      }),
      title: async () => readPopup('Sign in'),
      content: async () => '<h1>Sign in</h1>',
      ariaSnapshot: async () => readPopup('- heading "Sign in" [level=1] [ref=e2]'),
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
    };
    const pages: any[] = [];
    const context: any = {
      pages: () => pages,
      on: (event: string, listener: (value: any) => void) => {
        const set = listeners.get(event) || new Set();
        set.add(listener);
        listeners.set(event, set);
      },
      off: (event: string, listener: (value: any) => void) => listeners.get(event)?.delete(listener),
    };
    const opener = {
      url: () => 'https://careers.example.test/job/REQ-42',
      title: async () => 'Payroll Specialist',
      content: async () => '<h1>Payroll Specialist</h1>',
      ariaSnapshot: async () => '- button "Apply" [ref=e1]',
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      locator: () => ({
        evaluate: async () => ({ name: 'Apply', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
        click: async () => {
          pages.push(opener, popup);
          for (const listener of listeners.get('page') || []) listener(popup);
        },
      }),
    };
    pages.push(opener);
    const result = await completeWithAgent({
      page: opener as any, context, hint: 'application_stage_unknown', candidate: null, candidateLocale: 'it',
      allowApplicationEntry: true,
      codex: async ({ prompt }: any) => prompt.includes('Sign in')
        ? turn('ACCOUNT_STEP')
        : turn('ACT', [act({ ref: 'e1', action: 'click', value: 'Apply' })]),
    });
    expect(result).toMatchObject(navigates
      ? { status: 'ACCOUNT_STEP', calls: 2, enteredApplicationEntryUrl: 'https://careers.example.test/login' }
      : { status: 'PARKED', reason: 'PARKED: snapshot_unavailable', calls: 1, enteredApplicationEntryUrl: '' });
    expect(popup.waitForURL).toHaveBeenCalledOnce();
    expect(blankReads).toEqual([]);
    expect(result.page).toBe(popup);
    expect(result.evidence.rounds[0].actions[0]).toMatchObject({ action: 'click', ok: true });
  });

  it('does not rebind the paid posting after an application route diverts to another generic form', async () => {
    let currentUrl = 'https://careers.example.test/job/REQ-42';
    const page: any = {
      url: () => currentUrl,
      title: async () => currentUrl.includes('/spontaneous-application') ? 'Spontaneous application' : 'Payroll Specialist',
      content: async () => '<h1>Payroll Specialist</h1>',
      ariaSnapshot: async () => currentUrl.endsWith('/job/REQ-42')
        ? '- button "Apply" [ref=e1]'
        : currentUrl.includes('/apply?')
          ? '- button "Continue application" [ref=e2]'
          : '- heading "Spontaneous application" [level=1] [ref=e3]\n- textbox "Name" [ref=e4]',
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
      waitForURL: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      goto: async (url: string) => { currentUrl = url; },
      locator: () => ({
        evaluate: async (callback: Function) => callback === undefined ? {} : currentUrl.endsWith('/job/REQ-42')
          ? { name: 'Apply', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }
          : { name: 'Continue application', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false },
        click: async () => {
          currentUrl = currentUrl.endsWith('/job/REQ-42')
            ? 'https://careers.example.test/apply?job=REQ-42'
            : 'https://careers.example.test/spontaneous-application';
        },
      }),
    };
    let agentRounds = 0;
    const result = await completeWithAgent({
      page, hint: 'posting_mismatch', candidate: null, candidateLocale: 'it', allowApplicationEntry: true,
      codex: async () => {
        agentRounds += 1;
        if (agentRounds === 1) return turn('ACT', [act({ ref: 'e1', action: 'click', value: 'Apply' })]);
        if (agentRounds === 2) return turn('ACT', [act({ ref: 'e2', action: 'click', value: 'Continue application' })]);
        return turn('REACHED_FORM');
      },
    });

    expect(result.status).toBe('REACHED_FORM');
    expect(result.page.url()).toBe('https://careers.example.test/spontaneous-application');
    expect(result.enteredApplicationEntryUrl).toBe('https://careers.example.test/apply?job=REQ-42');
  });

  it('sends OTP and account-form submits to the existing account flow', async () => {
    const runReservedAction = async (info: Record<string, unknown>, action: Record<string, string>) => {
      const page: any = {
        url: () => 'https://careers.example.test/login',
        title: async () => 'Sign in',
        content: async () => '<h1>Sign in</h1>',
        ariaSnapshot: async () => '- textbox "Verification code" [ref=e1]',
        waitForTimeout: async () => {},
        isClosed: () => false,
        evaluate: async () => false,
        locator: () => ({
          evaluate: async () => info,
          fill: vi.fn(),
          click: vi.fn(),
        }),
      };
      return completeWithAgent({
        page, hint: 'application_stage_unknown', candidate: null, candidateLocale: 'it',
        codex: async () => turn('ACT', [act({ ref: 'e1', ...action })]),
      });
    };
    const otp = await runReservedAction(
      { name: 'Verification code', button: false, tag: 'input', inputType: 'password', editable: true, otp: true },
      { action: 'fill', value: '123456' },
    );
    expect(otp).toMatchObject({ status: 'ACCOUNT_STEP', reason: 'ACCOUNT_STEP: otp_handled_by_runner' });
    const login = await runReservedAction(
      { name: 'Continue', button: true, tag: 'button', inputType: '', editable: false, submits: true, authForm: true },
      { action: 'click', value: '' },
    );
    expect(login).toMatchObject({ status: 'ACCOUNT_STEP', reason: 'ACCOUNT_STEP: account_action_handled_by_runner' });
  });

  it('hands off saved sign-in screens reached on a later agent round before Codex clicks registration links', async () => {
    let currentUrl = 'https://careers.example.test/job/REQ-99';
    const page: any = {
      url: () => currentUrl,
      title: async () => (currentUrl.includes('/Login') ? 'Sign in' : 'Software Engineer'),
      content: async () => (currentUrl.includes('/Login') ? '<h1>Login</h1>' : '<h1>Software Engineer</h1>'),
      ariaSnapshot: async () => (currentUrl.includes('/Login')
        ? '- button "Create profile" [ref=e2]\n- button "Login" [ref=e3]'
        : '- button "Apply" [ref=e1]'),
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      locator: () => ({
        evaluate: async () => ({ name: 'Apply', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
        click: async () => { currentUrl = 'https://careers.example.test/Login?jobId=99'; },
      }),
    };
    const codex = vi.fn(async () => turn('ACT', [act({ ref: 'e1', action: 'click', value: 'Apply' })]));
    const stopForAccountSurface = vi.fn(async (targetPage: any) => targetPage.url().includes('/Login'));
    const result = await completeWithAgent({
      page,
      hint: 'posting_mismatch',
      candidate: null,
      candidateLocale: 'it',
      allowApplicationEntry: true,
      codex,
      stopForAccountSurface,
    });
    expect(result).toMatchObject({
      status: 'ACCOUNT_STEP',
      reason: 'ACCOUNT_STEP: account_action_handled_by_runner',
      calls: 1,
    });
    expect(codex).toHaveBeenCalledTimes(1);
    expect(stopForAccountSurface).toHaveBeenCalledTimes(1);
    expect(result.evidence.rounds).toHaveLength(2);
    expect(result.evidence.rounds[1]).toMatchObject({ round: 2, status: 'ACCOUNT_STEP', actions: [] });
  });

  it('parks after the same page signature is seen three times', async () => {
    const page: any = {
      url: () => 'https://careers.example.test/custom-step',
      title: async () => 'Application',
      content: async () => '<h1>Application</h1>',
      ariaSnapshot: async () => '- button "Expand options" [ref=e1]',
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      locator: () => ({
        evaluate: async () => ({ name: 'Expand options', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
        click: async () => {},
      }),
    };
    let calls = 0;
    const result = await completeWithAgent({
      page, hint: 'application_stage_unknown', candidate: null, candidateLocale: 'it',
      codex: async () => { calls += 1; return turn('ACT', [act({ ref: 'e1', action: 'click', value: 'Expand options' })]); },
    });
    expect(result).toMatchObject({ status: 'PARKED', reason: 'PARKED: loop', calls: 2 });
    expect(result.evidence.loop.visits).toBe(3);
  });

  it('hands off a non-multipart Workday HTTP 500 even when the selected filename is visible', async () => {
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const listeners = new Map<string, Set<(event: any) => void>>();
    const input: any = {
      tagName: 'INPUT',
      type: 'file',
      files: [],
      closest: () => null,
      getAttribute: () => null,
      matches: () => false,
    };
    const locator = {
      evaluate: async (read: (element: any) => unknown) => read(input),
      setInputFiles: async (files: string | string[]) => {
        const selected = Array.isArray(files) ? files : [files];
        input.files = selected.map((file) => ({ name: file.split('/').at(-1) }));
        const request = { method: () => 'POST', headers: () => ({ 'content-type': 'application/json' }) };
        for (const listener of listeners.get('request') || []) listener(request);
        for (const listener of listeners.get('response') || []) listener({ request: () => request, status: () => 500 });
        for (const listener of listeners.get('requestfinished') || []) listener(request);
      },
    };
    const page = {
      locator: (selector: string) => selector === '[role="alert"]:visible' ? { allInnerTexts: async () => [] } : locator,
      url: () => 'https://acme.wd1.myworkdayjobs.com/apply',
      on: (event: string, listener: (event: any) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)?.add(listener);
      },
      off: (event: string, listener: (event: any) => void) => { listeners.get(event)?.delete(listener); },
      getByText: () => ({ first: () => ({ isVisible: async () => true }) }),
      waitForTimeout: async (ms: number) => { clock += ms; },
    };
    try {
      const result = await runAction(page as any, act({ action: 'upload', document: 'cv' }), { cv: '/tmp/CV.pdf' });
      expect(result).toEqual({ ok: false, error: 'upload_not_confirmed' });
    } finally {
      now.mockRestore();
    }
  });

  // Giro di prova 2026-10-01 on JOIN: "Quando sei nato?" is a calendar of day buttons.
  it('never lets the model invent a birth date: the question goes to the candidate, with every move on it', () => {
    const empty = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const guarded = guardAgentStep(turn('ACT', [
      act({ ref: 'e45', action: 'select', value: '1985', question: 'Quando sei nato?', answer: '1985-01-01', source: 'rule' }),
      act({ ref: 'e46', action: 'click', question: 'Quando sei nato?', source: 'widget' }),
      act({ ref: 'e60', action: 'click', question: 'Accetto l’informativa privacy', source: 'consent' }),
    ]), empty);
    expect(guarded.status).toBe('NEEDS_CANDIDATE');
    expect(guarded.questions).toEqual([expect.objectContaining({ question: 'Quando sei nato?', type: 'date' })]);
    expect(guarded.actions.map((action: any) => action.ref)).toEqual(['e60']);

    // The candidate's answer, in another format, is used on the next run.
    const answered = { answers: { portal_quando_sei_nato: '12.05.1990' }, profile: {}, portalQuestionsAnswered: [{ question: 'Quando sei nato?', answer: '12.05.1990' }] };
    const run = guardAgentStep(turn('ACT', [act({ ref: 'e238', question: 'Quando sei nato?', answer: '1990-05-12', source: 'answers' })]), answered);
    expect(run).toMatchObject({ status: 'ACT', questions: [] });
    expect(run.actions).toHaveLength(1);
  });

  it('requires the candidate’s own answer for a language-intent question in a custom widget', async () => {
    const question = 'Would you be willing to learn German?';
    const candidate = {
      answers: {},
      profile: { languagesExplicitList: true, languages: [{ language: 'Italian', level: 'C1' }] },
      portalQuestionsAnswered: [],
    };
    const inferredFromProfile = guardAgentStep(turn('ACT', [act({
      ref: 'e7', action: 'select', value: 'No', question, answer: 'No', source: 'profile', evidence: 'Italian C1',
    })]), candidate);
    expect(inferredFromProfile).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question })],
    });

    const answered = {
      ...candidate,
      portalQuestionsAnswered: [{ question, answer: 'Yes' }],
    };
    const reused = guardAgentStep(turn('ACT', [act({
      ref: 'e7', action: 'select', value: 'Yes', question, answer: 'Yes', source: 'answers',
    })]), answered);
    expect(reused).toMatchObject({ status: 'ACT', questions: [] });
    expect(reused.actions).toHaveLength(1);

    const contextual = guardAgentStep(turn('ACT', [act({
      ref: 'e8', action: 'click', value: 'No', question: 'German', context: question, answer: 'No', source: 'profile', evidence: 'Italian C1',
    })]), answered);
    expect(contextual).toMatchObject({ status: 'ACT', questions: [] });
    expect(contextual.actions).toEqual([expect.objectContaining({ value: 'Yes', answer: 'Yes', source: 'answers' })]);

    let clicked = false;
    const locator = {
      evaluate: async () => ({ name: 'No', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
      click: async () => { clicked = true; },
    };
    const result = await runAction({ locator: () => locator } as any, contextual.actions[0]);
    expect(result).toEqual({ ok: false, error: 'answer_option_mismatch' });
    expect(clicked).toBe(false);

    const keyPress = guardAgentStep(turn('ACT', [act({
      ref: 'e9', action: 'press', value: 'Enter', question: 'German', context: question, answer: 'No', source: 'profile', evidence: 'Italian C1',
    })]), answered);
    expect(keyPress.actions).toEqual([expect.objectContaining({ value: 'Enter', answer: 'Yes', source: 'answers' })]);

    let pressed = false;
    const keyboardLocator = {
      evaluate: async () => ({ name: 'Yes', button: false, tag: 'div', inputType: '', editable: false, inList: true, submits: false, leaves: false }),
      press: async () => { pressed = true; },
    };
    const savedAnswerKeyPress = await runAction({ locator: () => keyboardLocator } as any, keyPress.actions[0]);
    expect(savedAnswerKeyPress).toEqual({ ok: true });
    expect(pressed).toBe(true);
  });

  it('uses Enter to select a saved No for a language-intent question', async () => {
    const question = 'Would you speak German?';
    const candidate = {
      answers: {}, profile: {}, portalQuestionsAnswered: [{ question, answer: 'No' }],
    };
    const step = guardAgentStep(turn('ACT', [act({
      ref: 'e24', action: 'press', value: 'Enter', question, answer: 'Yes', source: 'profile',
    })]), candidate);
    expect(step).toMatchObject({ status: 'ACT', questions: [] });
    expect(step.actions).toEqual([expect.objectContaining({ value: 'Enter', answer: 'No', source: 'answers' })]);

    let pressed = false;
    const locator = {
      evaluate: async () => ({ name: 'No', button: false, tag: 'div', inputType: '', editable: false, inList: true, submits: false, leaves: false }),
      press: async () => { pressed = true; },
    };
    const result = await runAction({ locator: () => locator } as any, step.actions[0]);
    expect(result).toEqual({ ok: true });
    expect(pressed).toBe(true);
  });

  it('uses an explicit CV language list to answer a current-ability question in a custom widget', () => {
    const candidate = {
      answers: {},
      profile: { languagesExplicitList: true, languages: [{ language: 'Italian', level: 'C1' }] },
      portalQuestionsAnswered: [],
    };
    const question = 'Do you speak German?';
    const guarded = guardAgentStep(turn('ACT', [act({
      ref: 'e10', action: 'select', value: 'Yes', question: 'German', context: question,
      answer: 'Yes', source: 'profile', evidence: 'Italian C1',
    })]), candidate);

    expect(guarded).toMatchObject({ status: 'ACT', questions: [] });
    expect(guarded.actions).toEqual([expect.objectContaining({
      value: 'No', answer: 'No', source: 'profile',
    })]);

    const alreadyKnown = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question, type: 'yes_no' }]), candidate);
    expect(alreadyKnown).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('requires candidate support for ordinary language-ability widgets', () => {
    const question = 'Do you speak German?';
    const ambiguous = {
      answers: {},
      profile: { languagesExplicitList: false, languages: [{ language: 'Italian', level: 'C1' }] },
      portalQuestionsAnswered: [],
    };
    const refused = guardAgentStep(turn('ACT', [act({
      ref: 'e11', action: 'click', value: 'Yes', question, answer: 'Yes', source: 'widget', evidence: 'Italian C1',
    })]), ambiguous);
    expect(refused).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question })],
    });

    const unrelatedEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e21', action: 'click', value: 'Yes', question, answer: 'Yes', source: 'profile', evidence: 'Berlin',
    })]), {
      answers: {}, profile: { residenceCity: 'Berlin' }, portalQuestionsAnswered: [],
    });
    expect(unrelatedEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question })],
    });

    const contextOnlyLanguage = guardAgentStep(turn('ACT', [act({
      ref: 'e22', action: 'click', value: 'Yes', question: 'Do you speak?', context: 'German',
      answer: 'Yes', source: 'profile', evidence: 'Berlin',
    })]), {
      answers: {}, profile: { residenceCity: 'Berlin' }, portalQuestionsAnswered: [],
    });
    expect(contextOnlyLanguage).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: 'Do you speak?' })],
    });

    const wrongLanguageLevelEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e23', action: 'select', value: 'C1', question: 'German C1?', answer: 'C1',
      source: 'profile', evidence: 'English C1',
    })]), {
      answers: {}, profile: { cvText: 'English C1' }, portalQuestionsAnswered: [],
    });
    expect(wrongLanguageLevelEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: 'German C1?' })],
    });

    const mixedLanguageEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e24', action: 'select', value: 'Yes', question: 'German C2?', answer: 'Yes',
      source: 'profile', evidence: 'German C1 / English C2',
    })]), {
      answers: {}, profile: { cvText: 'German C1 / English C2' }, portalQuestionsAnswered: [],
    });
    expect(mixedLanguageEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: 'German C2?' })],
    });

    const connectors = ['and', 'or', 'nor', 'und', 'oder', 'et', 'ou', 'e', 'o', 'y', 'en', 'of', 'och', 'og', 'si', 'și', 's\u0326i', 'sau', 'sowie', 'samt', 'plus', 'ni', 'né', 'noch', 'nem', '&', ';', ',', '/', '+', '-', '–', '—', 'as well as', 'along with', 'together with', 'in addition to', 'ainsi que', 'de même que', 'oltre a', 'così come', 'insieme a', 'así como', 'bem como'];
    for (const connector of connectors) {
      for (const language of ['Xhosa', 'xhosa']) {
        const questionWithUnknownLanguage = `Do you speak German ${connector} ${language} at C2?`;
        const unrecognizedLanguageEvidence = guardAgentStep(turn('ACT', [act({
          ref: 'e25', action: 'select', value: 'Yes', question: questionWithUnknownLanguage,
          answer: 'Yes', source: 'profile', evidence: 'German C2',
        })]), {
          answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
        });
        expect(unrecognizedLanguageEvidence).toMatchObject({
          status: 'NEEDS_CANDIDATE',
          actions: [],
          questions: [expect.objectContaining({ question: questionWithUnknownLanguage })],
        });
      }
    }

    const pairedGerman = 'Sprichst du sowohl Deutsch als auch xhosa auf C2?';
    const partialPairedEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e26', action: 'select', value: 'Yes', question: pairedGerman, answer: 'Yes',
      source: 'profile', evidence: 'Deutsch C2',
    })]), {
      answers: {}, profile: { cvText: 'Deutsch C2' }, portalQuestionsAnswered: [],
    });
    expect(partialPairedEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: pairedGerman })],
    });

    const neitherNor = 'Do you speak neither German nor xhosa at C2?';
    const partialNeitherNorEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e29', action: 'select', value: 'Yes', question: neitherNor, answer: 'Yes',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialNeitherNorEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: neitherNor })],
    });

    const pairedEnglish = 'Do you speak not only German but also xhosa at C2?';
    const partialEnglishPair = guardAgentStep(turn('ACT', [act({
      ref: 'e28', action: 'select', value: 'Yes', question: pairedEnglish, answer: 'Yes',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialEnglishPair).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: pairedEnglish })],
    });

    const reversedLanguageOrder = 'Parlez-vous xhosa et allemand au niveau C2 ?';
    const reversedPartialEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e27', action: 'select', value: 'Yes', question: reversedLanguageOrder, answer: 'Yes',
      source: 'profile', evidence: 'allemand C2',
    })]), {
      answers: {}, profile: { cvText: 'allemand C2' }, portalQuestionsAnswered: [],
    });
    expect(reversedPartialEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: reversedLanguageOrder })],
    });

    const emDashReverseOrder = 'Parlez-vous xhosa — allemand au niveau C2 ?';
    const partialEmDashEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e30', action: 'select', value: 'Yes', question: emDashReverseOrder, answer: 'Yes',
      source: 'profile', evidence: 'allemand C2',
    })]), {
      answers: {}, profile: { cvText: 'allemand C2' }, portalQuestionsAnswered: [],
    });
    expect(partialEmDashEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: emDashReverseOrder })],
    });

    const spokenOrWrittenItalian = 'Qual è il livello di italiano parlato o scritto?';
    const supportedModeEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e31', action: 'select', value: 'C2', question: spokenOrWrittenItalian, answer: 'C2',
      source: 'profile', evidence: 'Italian C2',
    })]), {
      answers: {}, profile: { cvText: 'Italian C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedModeEvidence).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const advancedUnknownLanguage = 'Do you speak German and advanced xhosa at C2?';
    const partialAdvancedEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e32', action: 'select', value: 'Yes', question: advancedUnknownLanguage, answer: 'Yes',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialAdvancedEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: advancedUnknownLanguage })],
    });

    const alsoUnknownLanguage = 'Do you speak German and also Xhosa at C2?';
    const partialAlsoEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e34', action: 'select', value: 'Yes', question: alsoUnknownLanguage, answer: 'Yes',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialAlsoEvidence).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: alsoUnknownLanguage })],
    });

    const proficiencyWithContext = 'What is your German level and your proficiency in Xhosa?';
    const partialProficiencyContext = guardAgentStep(turn('ACT', [act({
      ref: 'e35', action: 'select', value: 'C2', question: proficiencyWithContext, answer: 'C2',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialProficiencyContext).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: proficiencyWithContext })],
    });

    const shortLanguageCode = 'Do you speak German and zh at C2?';
    const partialShortLanguageCode = guardAgentStep(turn('ACT', [act({
      ref: 'e36', action: 'select', value: 'Yes', question: shortLanguageCode, answer: 'Yes',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialShortLanguageCode).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: shortLanguageCode })],
    });

    const ambiguousLanguageCode = 'Do you speak English and de at C2?';
    const partialAmbiguousLanguageCode = guardAgentStep(turn('ACT', [act({
      ref: 'e39', action: 'select', value: 'Yes', question: ambiguousLanguageCode, answer: 'Yes',
      source: 'profile', evidence: 'English C2',
    })]), {
      answers: {}, profile: { cvText: 'English C2' }, portalQuestionsAnswered: [],
    });
    expect(partialAmbiguousLanguageCode).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: ambiguousLanguageCode })],
    });

    const frenchDePreposition = 'Quel est votre niveau d’anglais et de compétence orale ?';
    const supportedFrenchDePreposition = guardAgentStep(turn('ACT', [act({
      ref: 'e40', action: 'select', value: 'C2', question: frenchDePreposition, answer: 'C2',
      source: 'profile', evidence: 'English C2',
    })]), {
      answers: {}, profile: { cvText: 'English C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedFrenchDePreposition).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const englishPronounIt = 'Can you speak English at C2 level and use it?';
    const supportedEnglishPronounIt = guardAgentStep(turn('ACT', [act({
      ref: 'e41', action: 'select', value: 'Yes', question: englishPronounIt, answer: 'Yes',
      source: 'profile', evidence: 'English C2',
    })]), {
      answers: {}, profile: { cvText: 'English C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedEnglishPronounIt).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'Yes' })], questions: [],
    });

    const englishPronounItWithLevel = 'Can you read English and write it at C2 level?';
    const supportedEnglishPronounItWithLevel = guardAgentStep(turn('ACT', [act({
      ref: 'e42', action: 'select', value: 'C2', question: englishPronounItWithLevel, answer: 'C2',
      source: 'profile', evidence: 'English C2',
    })]), {
      answers: {}, profile: { cvText: 'English C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedEnglishPronounItWithLevel).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const englishPronounItAfterDo = 'Can you read English and do it at C2 level?';
    const supportedEnglishPronounItAfterDo = guardAgentStep(turn('ACT', [act({
      ref: 'e43', action: 'select', value: 'C2', question: englishPronounItAfterDo, answer: 'C2',
      source: 'profile', evidence: 'English C2',
    })]), {
      answers: {}, profile: { cvText: 'English C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedEnglishPronounItAfterDo).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const atLeastUnknownLanguage = 'What is your German level and at least Xhosa?';
    const partialAtLeastUnknownLanguage = guardAgentStep(turn('ACT', [act({
      ref: 'e37', action: 'select', value: 'C2', question: atLeastUnknownLanguage, answer: 'C2',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(partialAtLeastUnknownLanguage).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: atLeastUnknownLanguage })],
    });

    const singleLanguageModifiers = 'What is your German level: conversational or professional?';
    const supportedModifierEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e33', action: 'select', value: 'C2', question: singleLanguageModifiers, answer: 'C2',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedModifierEvidence).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const atLeastSingleLanguage = 'What is your German level: C2 or at least B2?';
    const supportedAtLeastEvidence = guardAgentStep(turn('ACT', [act({
      ref: 'e38', action: 'select', value: 'C2', question: atLeastSingleLanguage, answer: 'C2',
      source: 'profile', evidence: 'German C2',
    })]), {
      answers: {}, profile: { cvText: 'German C2' }, portalQuestionsAnswered: [],
    });
    expect(supportedAtLeastEvidence).toMatchObject({
      status: 'ACT', actions: [expect.objectContaining({ value: 'C2' })], questions: [],
    });

    const listed = {
      answers: {},
      profile: { languagesExplicitList: true, languages: [{ language: 'German', level: 'C1' }] },
      portalQuestionsAnswered: [],
    };
    const corrected = guardAgentStep(turn('ACT', [act({
      ref: 'e11', action: 'click', value: 'No', question, answer: 'No', source: 'widget', evidence: 'Italian C1',
    })]), listed);
    expect(corrected).toMatchObject({ status: 'ACT', questions: [] });
    expect(corrected.actions).toEqual([expect.objectContaining({ value: 'Yes', answer: 'Yes', source: 'profile' })]);
  });

  it('allows localized widget navigation and asks before a questionless language answer click', async () => {
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const navigation = guardAgentStep(turn('ACT', [act({
      ref: 'e12', action: 'click', value: 'Afficher plus', question: '', context: 'German', answer: '', source: 'widget',
    })]), candidate);
    expect(navigation).toMatchObject({ status: 'ACT', questions: [] });
    const abilityNavigation = guardAgentStep(turn('ACT', [act({
      ref: 'e16', action: 'click', value: 'Open options', question: '', context: 'German proficiency', answer: '', source: 'widget',
    })]), candidate);
    expect(abilityNavigation).toMatchObject({ status: 'ACT', questions: [] });
    expect(refusal(abilityNavigation.actions[0], { name: 'Open options', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false })).toBe('');
    expect(refusal(act({
      action: 'click', value: 'Yes', context: 'Language answers', answer: 'Yes',
    }), { name: 'No', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('answer_option_mismatch');

    let navigationClicks = 0;
    const navigationLocator = {
      evaluate: async () => ({ name: 'Afficher plus', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
      click: async () => { navigationClicks += 1; },
    };
    await expect(runAction({ locator: () => navigationLocator } as any, navigation.actions[0])).resolves.toEqual({ ok: true, clickedName: 'Afficher plus' });
    expect(navigationClicks).toBe(1);

    for (const value of ['Add another language', 'Ajouter une langue', 'Sprache hinzufügen', 'Aggiungi un\'altra lingua']) {
      const addLanguage = guardAgentStep(turn('ACT', [act({
        ref: 'e17', action: 'click', value, question: '', context: 'Languages', answer: '', source: 'widget',
      })]), candidate);
      expect(addLanguage).toMatchObject({ status: 'ACT', questions: [] });
      expect(refusal(addLanguage.actions[0], { name: value, button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false })).toBe('');
    }
    const consentRequiredAdd = act({
      ref: 'e18', action: 'click', value: 'Add another language',
      question: 'Would you like to add another language?', context: 'Languages', answer: '', source: 'widget',
    });
    expect(guardAgentStep(turn('ACT', [consentRequiredAdd]), candidate)).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [],
      questions: [expect.objectContaining({ question: 'Would you like to add another language?' })],
    });
    expect(refusal(consentRequiredAdd, { name: 'Add another language', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('language_answer_requires_candidate');
    const contextualIntentAdd = act({
      ref: 'e19', action: 'click', value: 'Add another language',
      question: '', context: 'Would you like to add another language?', answer: '', source: 'widget',
    });
    expect(guardAgentStep(turn('ACT', [contextualIntentAdd]), candidate)).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [],
      questions: [expect.objectContaining({ question: 'Would you like to add another language?' })],
    });
    expect(refusal(contextualIntentAdd, { name: 'Add another language', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('language_answer_requires_candidate');
    const unrecognizedContextIntentAdd = act({
      ref: 'e20', action: 'click', value: 'Add another language',
      question: '', context: 'Can you add another language?', answer: '', source: 'widget',
    });
    expect(guardAgentStep(turn('ACT', [unrecognizedContextIntentAdd]), candidate)).toMatchObject({
      status: 'NEEDS_CANDIDATE', actions: [],
      questions: [expect.objectContaining({ question: 'Can you add another language?' })],
    });
    expect(refusal(unrecognizedContextIntentAdd, { name: 'Add another language', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('language_answer_requires_candidate');

    const durationQuestion = 'How long have you spoken German?';
    const durationAnswer = guardAgentStep(turn('ACT', [act({
      ref: 'e14', action: 'click', value: 'More than 3 years', question: durationQuestion,
      context: 'German proficiency', answer: 'More than 3 years', source: 'widget',
    })]), candidate);
    expect(durationAnswer).toMatchObject({ status: 'NEEDS_CANDIDATE', actions: [] });
    expect(refusal(act({
      action: 'click', value: 'More than 3 years', context: 'German language',
    }), { name: 'More than 3 years', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('language_answer_requires_candidate');
    expect(refusal(act({
      action: 'click', value: 'Yes', answer: 'Yes',
      question: 'What does the form ask about German, and how should it be answered?', context: 'German',
    }), { name: 'No', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }))
      .toBe('answer_option_mismatch');

    const fallbackQuestion = 'What does the form ask about German language, and how should it be answered?';
    const answeredCandidate = {
      answers: {}, profile: {},
      portalQuestionsAnswered: [{ question: fallbackQuestion, context: 'German language', answer: 'No' }],
    };
    const alreadyAnswered = guardAgentStep(turn('ACT', [act({
      ref: 'e15', action: 'click', value: 'Yes', question: fallbackQuestion,
      context: 'German language', answer: 'No', source: 'widget',
    })]), answeredCandidate);
    expect(alreadyAnswered).toMatchObject({ status: 'ACT', questions: [] });
    let mismatchedAnswerClicks = 0;
    const mismatchedAnswerLocator = {
      evaluate: async () => ({ name: 'Yes', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
      click: async () => { mismatchedAnswerClicks += 1; },
    };
    await expect(runAction({ locator: () => mismatchedAnswerLocator } as any, alreadyAnswered.actions[0]))
      .resolves.toEqual({ ok: false, error: 'answer_option_mismatch' });
    expect(mismatchedAnswerClicks).toBe(0);

    let answerClicks = 0;
    const answerLocator = {
      evaluate: async () => ({ name: 'Yes', button: true, tag: 'button', inputType: '', editable: false, inList: false, submits: false, leaves: false }),
      click: async () => { answerClicks += 1; },
    };
    const page = {
      url: () => 'https://jobs.example/apply',
      title: async () => 'Apply',
      ariaSnapshot: async () => '- button "Yes" [ref=e13]',
      locator: () => answerLocator,
      waitForTimeout: async () => {},
    };
    const result = await completeWithAgent({
      page: page as any,
      hint: 'no_form_controls',
      candidate,
      candidateLocale: 'en',
      codex: async () => turn('ACT', [act({
        action: 'click', ref: 'e13', value: 'Yes', question: '', context: 'German language', answer: '', source: 'widget',
      })]),
    });
    expect(result).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      questions: [expect.objectContaining({
        question: 'What does the form ask about German language, and how should it be answered?',
        context: 'German language',
      })],
    });
    expect(answerClicks).toBe(0);

    for (const context of ['Languages', 'German and English languages']) {
      const genericLanguageLabel = guardAgentStep(turn('ACT', [act({
        ref: 'e16', action: 'click', value: 'Yes', question: '', context, answer: '', source: 'widget',
      })]), candidate);
      expect(genericLanguageLabel).toMatchObject({
        status: 'NEEDS_CANDIDATE',
        questions: [expect.objectContaining({ context })],
        actions: [],
      });
    }
  });

  // Review of #10707: calling the answer a widget move must not get past the guard.
  it('runs a widget move on a sensitive question only when the page grounded it in the candidate data', () => {
    const empty = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const sneaky = guardAgentStep(turn('ACT', [act({ ref: 'e1', question: 'Geburtsdatum', answer: '', value: '', source: 'widget' })]), empty);
    expect(sneaky).toMatchObject({ status: 'NEEDS_CANDIDATE', actions: [] });

    // Grounded in an earlier turn of the same page: the day click on the next snapshot runs.
    const known = { answers: {}, profile: { dateOfBirth: '1990-05-12' }, portalQuestionsAnswered: [] };
    const grounded = new Set<string>();
    guardAgentStep(turn('ACT', [act({ ref: 'e45', action: 'select', value: '1990', question: 'Geburtsdatum', answer: '1990-05-12', source: 'profile' })]), known, grounded);
    const day = guardAgentStep(turn('ACT', [act({ ref: 'e238', question: 'Geburtsdatum', source: 'widget' })]), known, grounded);
    expect(day).toMatchObject({ status: 'ACT', questions: [] });
    expect(day.actions).toHaveLength(1);
  });

  it('grounds an age-threshold answer in the explicit date of birth', () => {
    const candidate = { answers: {}, profile: { dateOfBirth: '13.11.2001' }, portalQuestionsAnswered: [] };
    const question = 'Hai meno di 26 anni?';
    const grounded = guardAgentStep(turn('ACT', [act({ action: 'select', value: 'Sì', answer: 'Sì', question, source: 'profile' })]), candidate);
    expect(grounded).toMatchObject({ status: 'ACT', questions: [] });
    expect(grounded.actions).toHaveLength(1);

    const wrong = guardAgentStep(turn('ACT', [act({ action: 'select', value: 'No', answer: 'No', question, source: 'profile' })]), candidate);
    expect(wrong).toMatchObject({ status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question })] });
    const absent = guardAgentStep(turn('ACT', [act({ action: 'select', value: 'Sì', answer: 'Sì', question, source: 'profile' })]), { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(absent).toMatchObject({ status: 'NEEDS_CANDIDATE', questions: [expect.objectContaining({ question })] });
  });

  it('grounds a native-language choice from the CV language and contrasting language levels', () => {
    const candidate = {
      answers: {},
      profile: {
        cvLanguage: 'it',
        languages: [{ language: 'Inglese', level: 'Buona conoscenza' }, { language: 'Francese', level: 'Buona conoscenza' }],
      },
      portalQuestionsAnswered: [],
    };
    const question = 'Qual è il livello di italiano scritto?';
    const native = guardAgentStep(turn('ACT', [act({ action: 'select', value: 'Lingua madre', answer: 'Lingua madre', question, source: 'profile' })]), candidate);
    expect(native).toMatchObject({ status: 'ACT', questions: [] });
    expect(native.actions).toHaveLength(1);

    const invented = guardAgentStep(turn('ACT', [act({ action: 'select', value: 'Fluente', answer: 'Fluente', question, source: 'profile' })]), candidate);
    // A wrong non-native level is dropped rather than sent or turned into a
    // new candidate question: the CV-derived native fact is already known.
    expect(invented).toMatchObject({ status: 'PARKED', actions: [], questions: [] });
  });

  it('presses an unusual step button only when its name says next step', () => {
    expect(advanceName('Salva e prosegui')).toBe(true);
    expect(advanceName('Vai al passo successivo')).toBe(true);
    expect(advanceName('Nächste Seite')).toBe(true);
    // Review of #10707: a Cancel, a Back, a sign-in or a final action never.
    for (const name of ['Cancel', 'Indietro', 'Zurück', 'Accedi e continua', 'Invia e continua', 'Weiter zur Bewerbung absenden', 'OK', '']) {
      expect(advanceName(name)).toBe(false);
    }
  });

  it('ends the fallback, not the run, when Codex fails', async () => {
    const page = {
      url: () => 'https://jobs.example/apply',
      title: async () => 'Apply',
      ariaSnapshot: async () => '- button "Choose 12 May 1990" [ref=e1]',
      waitForTimeout: async () => {},
    };
    const result = await completeWithAgent({ page, hint: 'next_disabled', candidate: null, candidateLocale: 'it', codex: async () => { throw new Error('timeout'); } });
    expect(result).toMatchObject({ status: 'PARKED', calls: 1 });
    expect(result.reason).toContain('timeout');
  });

  it('never asks again what the candidate answered, even in other words', () => {
    const answered = { answers: {}, profile: {}, portalQuestionsAnswered: [{ question: 'Quando sei nato?', answer: '1990-05-12' }] };
    const asked = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'Qual è la tua data di nascita?', why: '', type: 'date', options: [] }]), answered);
    // Nothing new to ask: the owner looks instead of a loop of questions.
    expect(asked).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('does not reopen an address question whose wording and id changed', () => {
    const answered = {
      answers: {},
      profile: {},
      portalQuestionsAnswered: [{ question: 'Qual è la tua via e il numero civico?', answer: 'Via Test 1' }],
    };
    const asked = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'Qual è la via e il numero civico?', why: '', type: 'text', options: [] }]), answered);
    expect(asked).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('does not reopen a late address alias when only its saved portal answer key remains', () => {
    const answered = { answers: { portal_qual_e_la_tua_via_e_il_tuo_numero_civico: 'Via Test 1' }, profile: {}, portalQuestionsAnswered: [] };
    const asked = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'Qual è la via e il tuo numero civico?', why: '', type: 'text', options: [] }]), answered);
    expect(asked).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('uses deterministic residence facts instead of asking for a CAP or country again', () => {
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: {
        location: 'Salsomaggiore T. (PR)',
        address: { street: 'Via Test 12', postalCode: '', city: 'Salsomaggiore T. (PR)', country: '' },
      },
      language: 'it',
    });
    const guarded = guardAgentStep(turn('ACT', [
      act({ ref: 'e1', action: 'fill', value: '00000', question: 'Qual è il tuo CAP di residenza?', answer: '00000', source: 'rule' }),
      act({ ref: 'e2', action: 'select', value: 'Svizzera', question: 'Qual è la tua nazione di residenza?', answer: 'Svizzera', source: 'rule' }),
      act({ ref: 'e3', action: 'fill', value: '99', question: 'House number', answer: '99', source: 'model' }),
    ]), candidate);
    expect(guarded).toMatchObject({ status: 'ACT', questions: [] });
    expect(guarded.actions.map((action: any) => [action.value, action.source])).toEqual([
      ['43039', 'identity'],
      ['Italia', 'identity'],
      ['12', 'identity'],
    ]);

    const asked = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'Qual è il tuo CAP di residenza?', why: '', type: 'text', options: [] }]), candidate);
    expect(asked).toMatchObject({ status: 'PARKED', questions: [] });
  });

  it('carries the fieldset context into the fallback guard for a bare CAP', () => {
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: {
        location: 'Salsomaggiore T. (PR)',
        address: { street: 'Via Test 12', postalCode: '', city: 'Salsomaggiore T. (PR)', country: '' },
      },
      language: 'it',
    });
    const context = 'Dati anagrafici · Indirizzo · CAP · Nazione (di residenza)';
    const guarded = guardAgentStep(turn('ACT', [
      act({ ref: 'e1', action: 'fill', value: '00000', question: 'CAP', context, answer: '00000', source: 'model' }),
    ]), candidate);
    expect(guarded).toMatchObject({ status: 'ACT', questions: [] });
    expect(guarded.actions).toEqual([expect.objectContaining({ value: '43039', source: 'identity', context })]);
  });

  it('does not reuse the candidate CAP for a bare employer address', () => {
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { address: { street: 'Via Test 12', postalCode: '', city: 'Salsomaggiore T. (PR)', country: '' } },
      language: 'it',
    });
    const context = 'Esperienza professionale · Datore di lavoro · Indirizzo · CAP';
    const guarded = guardAgentStep(turn('ACT', [
      act({ ref: 'e1', action: 'fill', value: '43039', question: 'CAP', context, answer: '43039', source: 'model' }),
    ]), candidate);
    expect(guarded).toMatchObject({ status: 'NEEDS_CANDIDATE', actions: [], questions: [expect.objectContaining({ question: 'CAP', context })] });
  });

  it('does not let a saved employer CAP answer a residence question', () => {
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [{ question: 'CAP', context: 'Datore di lavoro · Indirizzo', answer: '9999' }] };
    const context = 'Dati anagrafici · Indirizzo · CAP · Nazione (di residenza)';
    const guarded = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'CAP', context, why: '', type: 'text', options: [] }]), candidate);
    expect(guarded).toMatchObject({ status: 'NEEDS_CANDIDATE', questions: [expect.objectContaining({ question: 'CAP', context })] });
  });

  it('does not let a legacy contextless CAP answer suppress a contextual question', () => {
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [{ question: 'CAP', answer: '9999' }] };
    const context = 'Dati anagrafici · Indirizzo · CAP · Nazione (di residenza)';
    const guarded = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'CAP', context, why: '', type: 'text', options: [] }]), candidate);
    expect(guarded).toMatchObject({ status: 'NEEDS_CANDIDATE', questions: [expect.objectContaining({ question: 'CAP', context })] });
  });

  it('keeps same-topic questions independent when their fieldset contexts differ', () => {
    const firstContext = 'Dati anagrafici · Persona';
    const secondContext = 'Dati anagrafici · Esperienza professionale';
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [{ question: 'Data di nascita', context: firstContext, answer: '12.05.1990' }] };
    const guarded = guardAgentStep(turn('NEEDS_CANDIDATE', [], [{ question: 'Data di nascita', context: secondContext, why: '', type: 'date', options: [] }]), candidate);
    expect(guarded).toMatchObject({ status: 'NEEDS_CANDIDATE', questions: [expect.objectContaining({ question: 'Data di nascita', context: secondContext })] });
  });

  it('does not carry sensitive grounding from one same-label context to another', () => {
    const firstContext = 'Dati anagrafici · Persona';
    const secondContext = 'Dati anagrafici · Esperienza professionale';
    const candidate = { answers: {}, profile: { dateOfBirth: '1990-05-12' }, portalQuestionsAnswered: [] };
    const guarded = guardAgentStep(turn('ACT', [
      act({ ref: 'e1', action: 'fill', question: 'Data di nascita', context: firstContext, value: '1990-05-12', answer: '1990-05-12', source: 'profile' }),
      act({ ref: 'e2', action: 'fill', question: 'Data di nascita', context: secondContext, value: '1900-01-01', answer: '1900-01-01', source: 'model' }),
    ]), candidate);
    expect(guarded).toMatchObject({ status: 'NEEDS_CANDIDATE', questions: [expect.objectContaining({ question: 'Data di nascita', context: secondContext })] });
    expect(guarded.actions).toEqual([expect.objectContaining({ ref: 'e1', context: firstContext })]);
  });

  it('uses one bounded context key across a refused long-context transition', () => {
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const longContext = `Dati anagrafici · ${'x'.repeat(240)}`;
    const first = guardAgentStep(turn('ACT', [
      act({ ref: 'e1', question: 'Data di nascita', context: longContext, value: '1900-01-01', answer: '1900-01-01', source: 'model' }),
    ]), candidate);
    expect(first.actions).toEqual([]);
    expect(first.questions).toEqual([expect.objectContaining({ context: longContext.slice(0, 240) })]);

    const second = guardAgentStep(turn('ACT', [
      act({ ref: 'e2', question: 'Data di nascita', context: first.questions[0].context, source: 'widget' }),
    ]), candidate);
    expect(second.actions).toEqual([]);
    expect(second.questions).toEqual([expect.objectContaining({ context: first.questions[0].context })]);
  });

  it('parks an empty act and drops malformed refs', () => {
    expect(guardAgentStep(turn('ACT', [act({ ref: 'button#send' })]), null)).toMatchObject({ status: 'PARKED', actions: [] });
    expect(guardAgentStep({ ...turn('REACHED_FORM'), advanceRef: 'e9' }, null).advanceRef).toBe('e9');
    expect(guardAgentStep({ ...turn('REACHED_FORM'), advanceRef: '>> css=button' }, null).advanceRef).toBe('');
  });

  it('reserves final sends, passwords and unsafe keys while allowing navigation', () => {
    const preferenceConfirmation = { name: 'Confirm selection', inForm: true, submits: true, nonApplicationForm: true };
    const applicationConfirmation = { name: 'Confirm application', inForm: true, submits: true, applicationForm: true };
    const button = { button: true, name: '', submits: false, leaves: false, inList: false, editable: false, tag: 'button', inputType: '' };
    expect(refusal({ action: 'click' }, { ...button, name: 'Invia candidatura' })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Bewerbung abschließen' })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Avanti', submits: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Apply', inForm: false })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Apply', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Postuler manuellement', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Jetzt bewerben', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Apply', inForm: true, submits: true })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, ...preferenceConfirmation })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, ...applicationConfirmation })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Create account', submits: true })).toBe('account_action_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Sign in', submits: true })).toBe('account_action_reserved');
    // Talentsoft/RHB uses a form submit for the intermediate attachment action;
    // it must be available before the runner presses the separate «Weiter».
    expect(refusal({ action: 'click' }, { ...button, name: 'Hinzufügen', submits: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Add application', submits: true })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, {
      ...button, name: 'Confirm selection', submits: true, context: 'Cookie preferences', chrome: true,
    })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Confirm and apply', submits: true, inForm: true })).toBe('final_submit_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Continua' })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Informativa', leaves: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Continua' }, { navigationEnabled: false })).toBe('navigation_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Informativa', leaves: true }, { navigationEnabled: false })).toBe('link_reserved');
    expect(refusal({ action: 'click' }, { ...button, name: 'Choose sabato 12 maggio 1990' })).toBe('');
    // A consent box that says "confirm" is ticked like any other: the names are checked on buttons only.
    expect(refusal({ action: 'click' }, { ...button, button: false, tag: 'input', inputType: 'checkbox', name: 'I confirm my data is complete' })).toBe('');
    expect(refusal({ action: 'fill' }, { ...button, button: false, tag: 'input', inputType: 'password', editable: true })).toBe('password_reserved');
    expect(refusal({ action: 'fill' }, { ...button, button: false, tag: 'input', inputType: 'password', name: 'OTP', otp: true, editable: true })).toBe('otp_reserved');
    expect(refusal({ action: 'fill' }, { ...button, button: false, tag: 'input', inputType: 'text', name: 'Verification code', otp: true, editable: true })).toBe('otp_reserved');
    // Enter submits a form from a text box: only inside a list or a combobox.
    expect(refusal({ action: 'press', value: 'Enter' }, { ...button, button: false, tag: 'input', editable: true })).toBe('key_refused');
    expect(refusal({ action: 'press', value: 'Enter' }, { ...button, button: false, tag: 'input', editable: true, inList: true })).toBe('');
    expect(refusal({ action: 'press', value: ' ' }, { ...button, button: false, tag: 'div', inList: true })).toBe('key_refused');
    expect(refusal({ action: 'fill' }, { ...button, button: false, tag: 'div' })).toBe('not_editable');
  });

  it('reads dates in the usual formats and matches them to the candidate data', () => {
    expect([...isoDates('nato il 12.5.1990, o 1990-05-12, o 12/05/1990')]).toEqual(['1990-05-12']);
    const known = knownValuesOf({ answers: { dob: '12.05.1990' }, profile: {}, portalQuestionsAnswered: [] });
    expect(knownAnswer(known, '1990-05-12')).toBe(true);
    expect(knownAnswer(known, '1990-05-13')).toBe(false);
    expect(knownAnswer(known, '')).toBe(false);
    expect(knownAnswer(null, 'anything')).toBe(true);
  });

  it('shares the planner rules, asks in the candidate’s language and uses a strict schema', () => {
    const prompt = agentSystemPrompt('de');
    expect(prompt).toContain('Never click a final send/submit control');
    expect(prompt).toContain('navigating from its posting through the portal and every application step');
    expect(prompt).toContain('date of birth');
    expect(prompt).toContain('in German');
    expect(planSystemPrompt('it')).toContain('date of birth');
    const strict = (schema: any): boolean => schema.type !== 'object'
      || (schema.additionalProperties === false && Object.keys(schema.properties).every((key) => (schema.required.includes(key) || key === 'context') && strict(schema.properties[key]))
        && Object.values(schema.properties).every((value: any) => value.type !== 'array' || strict(value.items)));
    expect(strict(AGENT_SCHEMA)).toBe(true);
    expect(AGENT_SCHEMA.properties.actions.items.required).toContain('context');
    expect(AGENT_SCHEMA.properties.questions.items.required).toContain('context');
    const legacy = guardAgentStep(turn('ACT', [act({ question: 'Data di nascita', source: 'model', answer: '1900-01-01', value: '1900-01-01' })]), { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(legacy.questions).toEqual([expect.objectContaining({ question: 'Data di nascita', context: '' })]);
    const text = agentUserText({ url: 'https://x', title: '', snapshot: '- button "OK" [ref=e1]', candidate: { identity: {} }, hint: 'next_disabled' });
    expect(JSON.parse(text.slice(0, text.indexOf('\n\nPage snapshot:'))).agentPage.hint).toMatch(/disabled/);
  });

  it('compacts the snapshot while preserving link targets and refs, with a bounded size', () => {
    const snapshot = ['- link "Home" [ref=e2]:', '  - /url: https://x', '  - img [ref=e3]', '- img "Logo" [ref=e4]', '- button "OK" [ref=e5]'].join('\n');
    expect(compactSnapshot(snapshot)).toBe(['- link "Home" [ref=e2]:', '  - /url: https://x', '- img "Logo" [ref=e4]', '- button "OK" [ref=e5]'].join('\n'));
    expect(compactSnapshot('x'.repeat(50), 10)).toBe(`${'x'.repeat(10)}\n… (snapshot truncated)`);
    // Cut at a line end: never an element without its ref.
    expect(compactSnapshot('- button "A" [ref=e1]\n- button "B" [ref=e2]', 30)).toBe('- button "A" [ref=e1]\n… (snapshot truncated)');
  });

  it('strikes a password the runner typed out of the snapshot the model gets', () => {
    const snapshot = '- textbox "Password" [ref=e7]: Xy12abcdefghAa7!\n- button "Submit final application" [ref=e9]';
    expect(withoutSecrets(snapshot, ['Xy12abcdefghAa7!', ''])).toBe('- textbox "Password" [ref=e7]: [password]\n- button "Submit final application" [ref=e9]');
    expect(withoutSecrets(snapshot)).toBe(snapshot);
  });

  it('tells generated names from questions', () => {
    expect(machineLabel('select-input-_r_p_')).toBe(true);
    expect(machineLabel('file:_r_3_:input')).toBe(true);
    expect(machineLabel('textarea_123 *')).toBe(true);
    expect(machineLabel('')).toBe(true);
    expect(machineLabel('Quando sei nato?')).toBe(false);
    expect(machineLabel('email-address')).toBe(false);
  });

  // The fallback reads the page through Playwright's own snapshot for models (as Playwright MCP does):
  // an upgrade that renames it must fail here, not silently turn the fallback off (dry run 36822777464:
  // 1.63 dropped the private call the first version used).
  it('finds the AI snapshot in the installed Playwright', () => {
    const require = createRequire(import.meta.url);
    // Not among the package's exports: the files themselves, by their path.
    const root = path.dirname(require.resolve('playwright-core/package.json'));
    const types = readFileSync(path.join(root, 'types/types.d.ts'), 'utf8');
    const legacy = path.join(root, 'lib/client/page.js');
    const publicMode = /ariaSnapshot\(options\?: \{[^}]*mode\?: "ai"/.test(types);
    const privateCall = existsSync(legacy) && readFileSync(legacy, 'utf8').includes('async _snapshotForAI(');
    expect(publicMode || privateCall).toBe(true);
  });
});

// Owner decisions of 2026-10-03 (P4, decision 9): on a permit or nationality question the agent's answer must name
// the candidate's own status or nationality as the catalogue words it.
describe('portal agentic fallback: the candidate’s Swiss status and nationality', () => {
  const candidate = (profile: Record<string, any>) => candidateForForm({ identity: { name: 'Giulia Verdi', email: 'c-abc@candidature.frontaliereticino.ch', phone: '' }, profile, language: 'de' });

  it('grounds a permit answer that names the status the candidate chose', () => {
    const question = 'Haben Sie eine Arbeitserlaubnis?';
    const grounded = guardAgentStep(turn('ACT', [act({ ref: 'e7', action: 'select', value: 'Ausweis G', question, answer: 'Ausweis G', source: 'profile' })]), candidate({ permitStatus: 'permit_g' }));
    expect(grounded).toMatchObject({ status: 'ACT', questions: [] });
    expect(grounded.actions).toHaveLength(1);
    const asked = guardAgentStep(turn('ACT', [act({ ref: 'e7', action: 'select', value: 'B', question, answer: 'B', source: 'profile' })]), candidate({ permitStatus: 'none' }));
    expect(asked).toMatchObject({ status: 'ACT', questions: [] });
    expect(asked.actions).toEqual([expect.objectContaining({ value: 'No', answer: 'No', source: 'rule' })]);
  });

  it('asks for confirmation when a permit appears only in the CV', () => {
    const question = 'Haben Sie eine Arbeitserlaubnis?';
    const guarded = guardAgentStep(turn('ACT', [act({
      ref: 'e7', action: 'select', value: 'Ausweis G', question, answer: 'Ausweis G', source: 'profile',
    })]), candidate({ workPermit: 'Permesso G' }));
    expect(guarded).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question })],
    });
  });

  it('maps a concrete permit to Yes before the agent selects a qualified boolean list', () => {
    const question = 'Do you hold a valid work permit for Switzerland?';
    const grounded = guardAgentStep(turn('ACT', [act({
      ref: 'e7', action: 'select', value: 'G Permit', question, answer: 'G Permit', source: 'profile',
    })]), candidate({ permitStatus: 'permit_g' }));
    expect(grounded).toMatchObject({ status: 'ACT', questions: [] });
    expect(grounded.actions).toEqual([expect.objectContaining({ value: 'Yes', answer: 'Yes', source: 'rule' })]);
  });

  it('grounds a nationality the candidate gave, in the form’s language', () => {
    const question = 'Welche Staatsangehörigkeit haben Sie?';
    const grounded = guardAgentStep(turn('ACT', [act({ ref: 'e8', action: 'select', value: 'Italien', question, answer: 'Italien', source: 'profile' })]), candidate({ nationality: 'italiana' }));
    expect(grounded).toMatchObject({ status: 'ACT', questions: [] });
    const other = guardAgentStep(turn('ACT', [act({ ref: 'e8', action: 'select', value: 'Deutschland', question, answer: 'Deutschland', source: 'profile' })]), candidate({ nationality: 'italiana' }));
    expect(other.status).toBe('NEEDS_CANDIDATE');
  });

  it('uploads into a single file input revealed inside an opened dialog when no native chooser fires', async () => {
    let dialogOpen = false;
    let uploadedFiles: string[] = [];
    const triggerLocator = {
      evaluate: async () => ({
        tag: 'button', name: 'Charger un CV', inputType: '', disabled: false,
        readOnly: false, inForm: true, leaves: false, button: true, value: '', href: '', options: [],
      }),
      click: async () => { dialogOpen = true; },
    };
    const dialogInputLocator = {
      count: async () => (dialogOpen ? 1 : 0),
      first: () => dialogInputLocator,
      evaluate: async (fn: any) => fn({
        multiple: false,
        value: uploadedFiles[0] ? 'C:\\fakepath\\CV.pdf' : '',
        files: uploadedFiles.map(() => ({ name: 'CV.pdf', size: 128 })),
        closest: () => ({ textContent: uploadedFiles[0] ? 'CV.pdf' : '' }),
      }),
      setInputFiles: async (files: string | string[]) => {
        uploadedFiles = Array.isArray(files) ? files : [files];
      },
      inputValue: async () => (uploadedFiles[0] ? 'C:\\fakepath\\CV.pdf' : ''),
    };
    const page = {
      url: () => 'https://career55.sapsf.eu/portalcareer',
      on: () => {},
      off: () => {},
      waitForEvent: async () => null,
      waitForTimeout: async () => {},
      getByText: () => ({ first: () => ({ isVisible: async () => true }) }),
      locator: (selector: string) => {
        if (selector.includes('input[type="file"]')) return dialogInputLocator;
        if (selector.startsWith('aria-ref=')) return triggerLocator;
        return { allInnerTexts: async () => [], count: async () => 0 };
      },
    };
    const result = await runAction(page as any, act({ ref: 'e76', action: 'upload', document: 'cv', question: 'CV' }), {
      cv: '/tmp/CV.pdf',
    });
    expect(result).toEqual({ ok: true, files: 1 });
    expect(uploadedFiles).toEqual(['/tmp/CV.pdf']);
  });

  it('waits boundedly after goto navigation when a destination SPA mounts refs asynchronously', async () => {
    let currentUrl = 'https://careers.example.test/en/jobs/jr100/role/';
    let postNavSnapshotReads = 0;
    const page: any = {
      url: () => currentUrl,
      title: async () => 'Role — Workday',
      content: async () => '<main></main>',
      ariaSnapshot: async () => {
        if (currentUrl.includes('/jobs/jr100/')) {
          return '- link "Apply Now" [ref=e1]:\n  - /url: https://tenant.wd3.myworkdayjobs.com/it-IT/site/job/City/Role_JR100/apply';
        }
        postNavSnapshotReads += 1;
        return postNavSnapshotReads < 3
          ? '- generic: Loading'
          : '- button "Compila manualmente" [ref=e2]';
      },
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      goto: async (url: string) => { currentUrl = url; },
    };
    let round = 0;
    const result = await completeWithAgent({
      page, hint: 'application_stage_unknown', candidate: null, candidateLocale: 'it', allowApplicationEntry: true,
      codex: async () => {
        round += 1;
        if (round === 1) {
          return turn('ACT', [act({
            ref: '',
            action: 'goto',
            value: 'https://tenant.wd3.myworkdayjobs.com/it-IT/site/job/City/Role_JR100/apply',
            source: 'widget',
          })]);
        }
        return turn('REACHED_FORM');
      },
    });
    expect(result).toMatchObject({ status: 'REACHED_FORM', calls: 2 });
    expect(postNavSnapshotReads).toBe(3);
  });

  it('allows navigational manual-apply controls outside forms and enforces entry guard on button-styled links', async () => {
    const button = { button: true, name: '', submits: false, leaves: false, inList: false, editable: false, tag: 'button', inputType: '' };
    expect(refusal({ action: 'click' }, { ...button, name: 'Compila manualmente', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Rellenar manualmente', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Solicitar manualmente', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Apply Manually', inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' }, { ...button, name: 'Apply Manually', inForm: true, submits: true }, { allowApplicationEntry: true })).toBe('final_submit_reserved');

    const snapshot = '- button "Apply Now" [ref=e61]:\n  - /url: https://tenant.wd3.myworkdayjobs.com/it-IT/site/job/City/Role_JR100/apply';
    const page: any = {
      url: () => 'https://careers.example.test/en/jobs/jr100/role/',
      goto: vi.fn(async () => {}),
    };
    await expect(runAction(page, act({
      ref: '',
      action: 'goto',
      value: 'https://tenant.wd3.myworkdayjobs.com/it-IT/site/job/City/Role_JR100/apply',
    }), {}, { snapshot, allowApplicationEntry: false })).resolves.toMatchObject({
      ok: false,
      error: 'application_entry_unavailable',
    });
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('treats the Concorsi candidatura online CTA as guarded entry navigation only', async () => {
    const label = 'candidatura online »';
    const button = { button: true, name: label, submits: false, leaves: false, inList: false, editable: false, tag: 'button', inputType: '' };
    const action = act({ ref: 'e1', action: 'click', value: label });

    expect(refusal(action, { ...button, inForm: false }, { allowApplicationEntry: true })).toBe('');
    expect(refusal(action, { ...button, inForm: false })).toBe('final_submit_reserved');
    expect(refusal(action, { ...button, inForm: true }, { allowApplicationEntry: true })).toBe('final_submit_reserved');
    expect(refusal(action, { ...button, name: 'candidatura', inForm: false }, { allowApplicationEntry: true }))
      .toBe('final_submit_reserved');
    expect(refusal(action, { ...button, name: 'invia candidatura', inForm: false }, { allowApplicationEntry: true }))
      .toBe('final_submit_reserved');

    let clicks = 0;
    let round = 0;
    const locator = {
      evaluate: async (operation: { name: string }) => operation.name === 'allowAgentApplicationEntryClickInPage'
        ? true
        : {
          name: label, button: true, tag: 'button', inputType: '', editable: false,
          inList: false, submits: false, leaves: false, inForm: false, formAction: '', href: '',
        },
      click: async () => { clicks += 1; },
    };
    const page: any = {
      url: () => 'https://www.concorsi.ti.ch/',
      title: async () => 'Concorsi pubblici',
      content: async () => '<main></main>',
      ariaSnapshot: async () => `- button "${label}" [ref=e1]`,
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
      locator: () => locator,
    };
    const result = await completeWithAgent({
      page,
      hint: 'application_stage_unknown',
      candidate: null,
      candidateLocale: 'it',
      allowApplicationEntry: true,
      maxRounds: 2,
      codex: async () => {
        round += 1;
        if (round === 1) return turn('ACT', [action]);
        return { ...turn('PARKED'), reason: 'test stopped after application entry' };
      },
    });

    expect(result.status).toBe('PARKED');
    expect(result.submitRef).toBeUndefined();
    expect(result.enteredApplicationEntry).toBe(true);
    expect(result.evidence.rounds[0].actions).toContainEqual(expect.objectContaining({ action: 'click', ok: true }));
    expect(clicks).toBe(1);
  });

  it('never turns a CAPTCHA verification challenge into a candidate question', async () => {
    const prompt = agentSystemPrompt('it', { navigationEnabled: true });
    expect(prompt).toMatch(/PARKED:\s*captcha/i);
    expect(prompt).toMatch(/Privacy Rights and Withdrawal Acknowledged/i);

    const step = guardAgentStep({
      status: 'NEEDS_CANDIDATE',
      reason: 'CAPTCHA image text required',
      advanceRef: '',
      actions: [],
      questions: [{
        question: 'Digita il testo mostrato nell’immagine',
        applicationQuestion: 'Type below image text',
        context: 'CAPTCHA',
        why: 'Il modulo richiede la verifica CAPTCHA',
        type: 'text',
        options: [],
      }],
    }, null, new Set());
    expect(step).toMatchObject({
      status: 'PARKED',
      reason: 'PARKED: captcha',
      captcha: true,
      questions: [],
    });

    const page: any = {
      url: () => 'https://delvi.zohorecruit.eu/jobs/Careers/96667000000495753/Warehouse-Operator?source=CareerSite',
      title: async () => 'Warehouse Operator',
      content: async () => '<form></form>',
      ariaSnapshot: async () => '- textbox "Type below image text" [ref=e12]',
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      isClosed: () => false,
      evaluate: async () => false,
    };
    const res = await completeWithAgent({
      page,
      hint: 'required_fields_unfilled',
      candidate: null,
      candidateLocale: 'it',
      codex: async () => turn('NEEDS_CANDIDATE', [], [{
        question: 'Digita il testo mostrato nell’immagine',
        applicationQuestion: 'Type below image text',
        context: 'CAPTCHA',
        type: 'text',
      }]),
    });
    expect(res).toMatchObject({ status: 'PARKED', reason: 'PARKED: captcha', captcha: true });
  });

  it('refuses education/experience years on Data di nascita* in guardAgentStep when dateOfBirth is empty', () => {
    const withoutDob = {
      answers: {},
      profile: {
        dateOfBirth: '',
        education: [{ school: 'School', start: '2005', end: '2008' }],
        experience: [{ role: 'Artisan', start: '2005-01-01', end: '2010-01-01' }],
      },
      portalQuestionsAnswered: [],
    };
    const refusedFull = guardAgentStep(turn('ACT', [act({
      ref: 'e12', action: 'fill', value: '2005', question: 'Data di nascita*', answer: '2005', source: 'profile',
    })]), withoutDob);
    expect(refusedFull).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: 'Data di nascita', applicationQuestion: 'Data di nascita*' })],
    });

    const refusedSpinPart = guardAgentStep(turn('ACT', [act({
      ref: 'e14', action: 'fill', value: '2005', question: 'Anno', context: 'Data di nascita*', answer: '2005', source: 'profile',
    })]), withoutDob);
    expect(refusedSpinPart).toMatchObject({
      status: 'NEEDS_CANDIDATE',
      actions: [],
      questions: [expect.objectContaining({ question: 'Anno', context: 'Data di nascita*' })],
    });

    const withDob = {
      ...withoutDob,
      profile: { ...withoutDob.profile, dateOfBirth: '1988-04-19' },
    };
    expect(guardAgentStep(turn('ACT', [act({
      ref: 'e12', action: 'fill', value: '1988-04-19', question: 'Data di nascita*', answer: '1988-04-19', source: 'profile',
    })]), withDob)).toMatchObject({
      status: 'ACT',
      questions: [],
      actions: [expect.objectContaining({ ref: 'e12', answer: '1988-04-19' })],
    });
    expect(guardAgentStep(turn('ACT', [act({
      ref: 'e14', action: 'fill', value: '1988', question: 'Anno', context: 'Data di nascita*', answer: '1988', source: 'profile',
    })]), withDob)).toMatchObject({
      status: 'ACT',
      questions: [],
      actions: [expect.objectContaining({ ref: 'e14', answer: '1988' })],
    });
  });

  it('allows German posting-entry CTAs (Auf den Job bewerben) outside forms when entry is bound, while reserving form submits for the runner', async () => {
    const { SUBMIT_RE } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    expect(SUBMIT_RE.test('Apply for this position')).toBe(true);

    const entryAction = act({ ref: 'e90', action: 'click', question: '', source: 'widget' });
    const entryInfo = { name: 'AUF DEN JOB BEWERBEN', button: true, tag: 'button', inputType: '', editable: false, inForm: false, inList: false, submits: false, leaves: false };
    expect(refusal(entryAction, entryInfo, { navigationEnabled: true, allowApplicationEntry: true })).toBe('');
    expect(refusal(entryAction, entryInfo, { navigationEnabled: true, allowApplicationEntry: false })).toBe('final_submit_reserved');

    const submitInfo = { name: 'Apply for this position', button: true, tag: 'button', inputType: '', editable: false, inForm: true, inList: false, submits: true, leaves: false };
    expect(refusal(entryAction, submitInfo, { navigationEnabled: true, allowApplicationEntry: false })).toBe('final_submit_reserved');
  });

  it('backtracks to the previous HTML page when navigation opens a PDF without an accessible tree', async () => {
    const careerUrl = 'https://www.ecam.swiss/lavora-con-noi/opportunita-dimpiego/';
    const pdfUrl = 'https://www.ecam.swiss/wp-content/uploads/2026/01/Concorso-generale-sito-ECAM-2026.pdf';
    let currentUrl = careerUrl;
    const goBack = vi.fn(async () => {
      currentUrl = careerUrl;
    });
    const page: any = {
      url: () => currentUrl,
      title: async () => 'Opportunità d’impiego',
      content: async () => currentUrl.endsWith('.pdf') ? '' : '<main><a href="https://dms.ecam.swiss/form">Apply</a></main>',
      ariaSnapshot: async () => {
        if (currentUrl.endsWith('.pdf')) return '';
        return '- link "Concorso" [ref=e10]\n- link "Inviate la vostra candidatura" [ref=e11]';
      },
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      isClosed: () => false,
      goBack,
      evaluate: async () => false,
      locator: (selector: string) => {
        const refInfo = {
          name: 'Concorso', button: false, tag: 'a', inputType: '',
          editable: false, inForm: false, inList: false, submits: false, leaves: false,
          href: pdfUrl,
        };
        const click = async () => {
          if (selector.includes('e10')) currentUrl = pdfUrl;
        };
        return {
          click,
          count: async () => 1,
          evaluate: async () => refInfo,
          first: () => ({ evaluate: async () => refInfo, click }),
        };
      },
    };
    let roundCalls = 0;
    const res = await completeWithAgent({
      page,
      hint: 'required_fields_unfilled',
      candidate: null,
      candidateLocale: 'it',
      navigationEnabled: true,
      allowApplicationEntry: true,
      maxRounds: 3,
      codex: async ({ prompt }: any) => {
        roundCalls += 1;
        if (roundCalls === 1) {
          return turn('ACT', [act({ ref: 'e10', action: 'click', question: 'Concorso', source: 'widget' })]);
        }
        expect(prompt).toMatch(/Clicked link opened a PDF document without a form/);
        return { status: 'PARKED', reason: 'PARKED: no_progress', advanceRef: '', actions: [], questions: [] };
      },
    });
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ status: 'PARKED', reason: 'PARKED: no_progress' });
  });
});
