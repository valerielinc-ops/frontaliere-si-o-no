import { describe, expect, it, vi } from 'vitest';
import { clickSubmitButton, guardAgentStep, isPreDispatchLocatorClickFailure, AGENT_SCHEMA } from '../scripts/assisted-application/lib/portal/agent.mjs';
import { labelsAt, learnedButton, normalizeLabel, portalKnowledgeStore, PORTAL_KNOWLEDGE_COLLECTION } from '../scripts/assisted-application/lib/portal/knowledge.mjs';
import { anonymizePath, applicationEntryControls, clickButton, hasApplicationSurface, isStadtZurichPublicSearchButton, pageControls, requiredLeftEmpty, stadtZurichPublicPostingTarget, stopReportFrom } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { extractFieldsInPage } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { CONFIRM_RE, REFUSED_RE } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { candidateValues, redactStopReport, stopIssue } from '../scripts/assisted-application/lib/portal/stop-report.mjs';
import { createMemoryFirestore } from './helpers/memoryFirestore';

// Owner decision 2026-10-01: the runner corrects itself the way JOIN's «Conferma e applica» was fixed (#10725).
describe('portal runner self-correction', () => {
  it('recovers an external form-associated control through its unique exact role and owner', async () => {
    const locatorTimeout = new Error([
      'locator.click: Timeout 6000ms exceeded',
      'Call log:',
      '- waiting for locator [data-aa-id="f5"]',
      '- locator resolved to <button>',
    ].join('\n'));
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const exactClick = vi.fn().mockResolvedValue(undefined);
    const externalForm = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const ownerDialog = { getAttribute: (name: string) => name === 'data-aa-dialog-id' ? 'd1' : '' };
    const externalButton = {
      form: externalForm,
      closest: (selector: string) => selector.includes('[aria-modal') ? ownerDialog : null,
    };
    const exactButton = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      click: exactClick,
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(externalButton)),
    };
    const candidates = { count: vi.fn().mockResolvedValue(1), nth: vi.fn().mockReturnValue(exactButton) };
    const noLinks = { count: vi.fn().mockResolvedValue(0), nth: vi.fn() };
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply',
        fields: [],
        buttons: [{ id: 'f5', text: 'Weiter', formId: 'f2', dialog: true, dialogId: 'd1', disabled: false }],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn((role: string) => role === 'button' ? candidates : noLinks),
    };
    const page = {
      url: () => 'https://portal.example/apply',
      frames: () => [frame],
      mainFrame: () => frame,
    };

    await expect(clickButton(page as any, { id: 'f5', text: 'Weiter', formId: 'f2', dialog: true, dialogId: 'd1', frame: 0 }))
      .resolves.toBe('role');
    expect(staleClick).toHaveBeenCalledTimes(2);
    expect(frame.getByRole).toHaveBeenCalledWith('button', { name: 'Weiter', exact: true });
    expect(exactButton.evaluate).toHaveBeenCalledOnce();
    expect(exactClick).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('recovers a fieldless semantic-form action through its role-form owner', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const exactClick = vi.fn().mockResolvedValue(undefined);
    const semanticForm = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const semanticButton = {
      form: null,
      closest: (selector: string) => selector.includes('[role="form"]') ? semanticForm : null,
    };
    const exactButton = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      click: exactClick,
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(semanticButton)),
    };
    const candidates = { count: vi.fn().mockResolvedValue(1), nth: vi.fn().mockReturnValue(exactButton) };
    const noLinks = { count: vi.fn().mockResolvedValue(0), nth: vi.fn() };
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f5', text: 'Submit', formId: '', roleFormId: 'f2', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn((role: string) => role === 'button' ? candidates : noLinks),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame };

    await expect(clickButton(page as any, {
      id: 'f5', text: 'Submit', formId: '', roleFormId: 'f2', frame: 0,
    })).resolves.toBe('role');
    expect(staleClick).toHaveBeenCalledTimes(2);
    expect(exactButton.evaluate).toHaveBeenCalledOnce();
    expect(exactClick).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('recovers a scoped JavaScript action link when its snapshot omits the non-navigation href', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const exactClick = vi.fn().mockResolvedValue(undefined);
    const form = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const dialog = { getAttribute: (name: string) => name === 'data-aa-dialog-id' ? 'd1' : '' };
    const liveLink = {
      tagName: 'A',
      href: 'javascript:void(0)',
      form: null,
      closest: (selector: string) => selector === 'form' ? form : dialog,
    };
    const candidate = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(liveLink)),
      click: exactClick,
    };
    const candidates = { count: vi.fn().mockResolvedValue(1), nth: vi.fn().mockReturnValue(candidate) };
    const noButtons = { count: vi.fn().mockResolvedValue(0), nth: vi.fn() };
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f5', text: 'Weiter', href: '', formId: 'f2', dialog: true, dialogId: 'd1', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn((role: string) => role === 'link' ? candidates : noButtons),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame };

    await expect(clickButton(page as any, {
      id: 'f5', text: 'Weiter', href: '', formId: 'f2', dialog: true, dialogId: 'd1', frame: 0,
    })).resolves.toBe('role');
    expect(staleClick).toHaveBeenCalledTimes(2);
    expect(candidate.evaluate).toHaveBeenCalledOnce();
    expect(exactClick).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('retries only locator timeouts without evidence that a click action started', () => {
    expect(isPreDispatchLocatorClickFailure(new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]'))).toBe(true);
    expect(isPreDispatchLocatorClickFailure(new Error('locator.click: locator resolved to 0 elements'))).toBe(true);
    expect(isPreDispatchLocatorClickFailure(new Error([
      'locator.click: Timeout 6000ms exceeded',
      'Call log:',
      '- waiting for locator [data-aa-id="f5"]',
      '- locator resolved to <button>',
    ].join('\n')))).toBe(true);
    expect(isPreDispatchLocatorClickFailure(new Error([
      'locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]',
      'Call log:',
      '- locator resolved to <button>',
      '- performing click action',
      '- click action done',
      '- waiting for scheduled navigations to finish',
    ].join('\n')))).toBe(false);
  });

  it('does not search the whole frame when a refreshed control has no form or dialog scope', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const goto = vi.fn();
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f5', text: 'Weiter', href: '/next', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn(),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame, goto };

    await expect(clickButton(page as any, { id: 'f5', text: 'Weiter', href: '/next', frame: 0 }))
      .rejects.toMatchObject({ code: 'portal_control_click_unresolved' });
    expect(frame.getByRole).not.toHaveBeenCalled();
    expect(staleClick).toHaveBeenCalledTimes(2);
    expect(goto).not.toHaveBeenCalled();
  });

  it('does not navigate to an href when the refreshed control no longer matches', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const goto = vi.fn();
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f6', text: 'Fortfahren', href: '/next', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn(),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame, goto };

    await expect(clickButton(page as any, { id: 'f5', text: 'Weiter', href: '/next', frame: 0 }))
      .rejects.toMatchObject({ code: 'portal_control_click_unresolved' });
    expect(staleClick).toHaveBeenCalledOnce();
    expect(frame.getByRole).not.toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
  });

  it('does not role-retry a duplicate portal control or a click with an ambiguous dispatch outcome', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const ownerElement = {
      form: { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' },
      closest: () => null,
    };
    const first = { isVisible: vi.fn().mockResolvedValue(true), isEnabled: vi.fn().mockResolvedValue(true), click: vi.fn(), evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(ownerElement)) };
    const second = { isVisible: vi.fn().mockResolvedValue(true), isEnabled: vi.fn().mockResolvedValue(true), click: vi.fn(), evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(ownerElement)) };
    const candidates = { count: vi.fn().mockResolvedValue(2), nth: vi.fn((index: number) => index === 0 ? first : second) };
    const noLinks = { count: vi.fn().mockResolvedValue(0), nth: vi.fn() };
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f5', text: 'Weiter', formId: 'f2', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn((role: string) => role === 'button' ? candidates : noLinks),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame };
    await expect(clickButton(page as any, { id: 'f5', text: 'Weiter', formId: 'f2', frame: 0 }))
      .rejects.toMatchObject({ code: 'portal_control_click_unresolved' });
    expect(first.click).not.toHaveBeenCalled();
    expect(second.click).not.toHaveBeenCalled();

    const ambiguousClick = vi.fn().mockRejectedValue(new Error([
      'locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]',
      'Call log:',
      '- locator resolved to <button>',
      '- performing click action',
      '- click action done',
      '- waiting for scheduled navigations to finish',
    ].join('\n')));
    const ambiguousFrame = {
      ...frame,
      evaluate: vi.fn(),
      locator: vi.fn(() => ({ first: () => ({ click: ambiguousClick }) })),
      getByRole: vi.fn(),
    };
    const ambiguousPage = { ...page, frames: () => [ambiguousFrame], mainFrame: () => ambiguousFrame };
    await expect(clickButton(ambiguousPage as any, { id: 'f5', text: 'Weiter', frame: 0 }))
      .rejects.toThrow('waiting for scheduled navigations');
    expect(ambiguousFrame.evaluate).not.toHaveBeenCalled();
  });

  it('does not click a scoped link if its live href changed after the fresh snapshot', async () => {
    const locatorTimeout = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const staleClick = vi.fn().mockRejectedValue(locatorTimeout);
    const exactClick = vi.fn().mockResolvedValue(undefined);
    const form = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const dialog = { getAttribute: (name: string) => name === 'data-aa-dialog-id' ? 'd1' : '' };
    const liveLink = {
      tagName: 'A',
      href: 'https://portal.example/other',
      form: null,
      closest: (selector: string) => selector === 'form' ? form : dialog,
    };
    const candidate = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(liveLink)),
      click: exactClick,
    };
    const candidates = { count: vi.fn().mockResolvedValue(1), nth: vi.fn().mockReturnValue(candidate) };
    const noLinks = { count: vi.fn().mockResolvedValue(0), nth: vi.fn() };
    const frame = {
      url: () => 'https://portal.example/apply',
      evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
        url: 'https://portal.example/apply', fields: [],
        buttons: [{ id: 'f5', text: 'Weiter', href: 'https://portal.example/next', formId: 'f2', dialog: true, dialogId: 'd1', disabled: false }],
        links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
      }) : null),
      locator: vi.fn(() => ({ first: () => ({ click: staleClick }) })),
      getByRole: vi.fn((role: string) => role === 'button' ? candidates : noLinks),
    };
    const page = { url: () => 'https://portal.example/apply', frames: () => [frame], mainFrame: () => frame };

    await expect(clickButton(page as any, {
      id: 'f5', text: 'Weiter', href: 'https://portal.example/next', formId: 'f2', dialog: true, dialogId: 'd1', frame: 0,
    })).rejects.toMatchObject({ code: 'portal_control_click_unresolved' });
    expect(staleClick).toHaveBeenCalledTimes(2);
    expect(candidate.evaluate).toHaveBeenCalledOnce();
    expect(exactClick).not.toHaveBeenCalled();
  });

  it('dismisses a late-appearing cookie consent banner and retries an obstructed control click', async () => {
    let cookieVisible = true;
    const preDispatchBlocked = new Error(
      'locator.click: Timeout 6000ms exceeded.\nCall log:\n  - locator resolved to <a class="button">Create profile</a>\n  - <div id="onetrust-banner-sdk"> intercepts pointer events',
    );
    const snapshotButtons = () => ([
      { id: 'f7', text: 'Create profile', href: 'https://apply.example/ApplicationMethods?jobId=42', disabled: false, frame: 0 },
      ...(cookieVisible ? [
        { id: 'f9', text: 'Customise Cookies', cookieSurface: 'banner', chrome: true, disabled: false, frame: 0 },
        { id: 'f10', text: 'Decline optional cookies', cookieSurface: 'banner', disabled: false, frame: 0 },
        { id: 'f11', text: 'Accept optional cookies', cookieSurface: 'banner', disabled: false, frame: 0 },
      ] : []),
    ]);
    const createClick = vi.fn(async () => {
      if (cookieVisible) throw preDispatchBlocked;
    });
    const cookieRejectClick = vi.fn(async () => {
      cookieVisible = false;
    });
    const frame = {
      url: () => 'https://apply.example/CHCareers/Login?jobId=42',
      evaluate: vi.fn(async (fn: any) => {
        if (fn === extractFieldsInPage) {
          return {
            url: 'https://apply.example/CHCareers/Login?jobId=42',
            fields: [],
            buttons: snapshotButtons(),
            links: [],
            dialogs: [],
            captcha: false,
            passwordVisible: true,
            errors: [],
            text: 'Manage your cookie preferences',
          };
        }
        return false;
      }),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: selector === '[data-aa-id="f10"]' ? cookieRejectClick : createClick,
          evaluate: vi.fn().mockResolvedValue(undefined),
        }),
      })),
      getByRole: vi.fn(),
    };
    const page = {
      url: () => 'https://apply.example/CHCareers/Login?jobId=42',
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn().mockResolvedValue(undefined),
    };

    const result = await clickButton(page as any, {
      id: 'f7',
      text: 'Create profile',
      href: 'https://apply.example/ApplicationMethods?jobId=42',
      frame: 0,
    });

    expect(result).toBe('again');
    expect(cookieRejectClick).toHaveBeenCalledOnce();
    expect(createClick).toHaveBeenCalledTimes(2);
  });

  it('level 1: the agent may name the last page’s send button; the guard keeps only a real ref', () => {
    expect(Object.keys(AGENT_SCHEMA.properties)).toContain('submitRef');
    const turn = (submitRef: string) => ({ status: 'done', reason: '', advanceRef: '', submitRef, actions: [], questions: [] });
    expect(guardAgentStep(turn('e42'), null).submitRef).toBe('e42');
    expect(guardAgentStep(turn('button:has-text("Invia")'), null).submitRef).toBe('');
  });

  it('level 1: re-resolves an agent-named send button after SuccessFactors replaces its ref', async () => {
    const stale = { click: vi.fn().mockRejectedValue(new Error('locator.click: Timeout while waiting for locator')) };
    const form = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const dialog = { getAttribute: () => '' };
    const liveButton = { form, closest: () => dialog };
    const fresh = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      click: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read(liveButton)),
    };
    const candidates = { count: vi.fn().mockResolvedValue(1), nth: vi.fn().mockReturnValue(fresh) };
    const frame = { getByRole: vi.fn().mockReturnValue(candidates) };
    const page = { mainFrame: () => frame };

    await expect(clickSubmitButton(page as any, { locator: stale, name: 'Postuler', frame, formId: 'f2' })).resolves.toBe('role');
    expect(frame.getByRole).toHaveBeenCalledWith('button', { name: 'Postuler', exact: true });
    expect(fresh.click).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('level 1: does not retry a click whose dispatch outcome is ambiguous', async () => {
    let dispatches = 0;
    const dispatchedThenRejected = {
      click: vi.fn(async () => {
        dispatches += 1;
        throw new Error([
          'locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]',
          'Call log:',
          '- locator resolved to <button>',
          '- performing click action',
          '- click action done',
          '- waiting for scheduled navigations to finish',
        ].join('\n'));
      }),
    };
    const page = { getByRole: vi.fn() };

    await expect(clickSubmitButton(page as any, { locator: dispatchedThenRejected, name: 'Postuler' })).resolves.toBe('outcome');
    expect(dispatches).toBe(1);
    expect(page.getByRole).not.toHaveBeenCalled();
  });

  it('level 1: leaves a same-name control in another form untouched and returns the original miss', async () => {
    const originalMiss = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f5"]');
    const ownerMiss = new Error('locator.click: Timeout 6000ms exceeded waiting for locator [data-aa-id="f8"]');
    const nonOwnerForm = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f1' : '' };
    const ownerForm = { getAttribute: (name: string) => name === 'data-aa-id' ? 'f2' : '' };
    const noDialog = { getAttribute: () => '' };
    const nonOwner = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      click: vi.fn(),
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read({ form: nonOwnerForm, closest: () => noDialog })),
    };
    const owner = {
      isVisible: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      click: vi.fn().mockRejectedValue(ownerMiss),
      evaluate: vi.fn(async (read: (element: unknown) => unknown) => read({ form: ownerForm, closest: () => noDialog })),
    };
    const candidates = { count: vi.fn().mockResolvedValue(2), nth: vi.fn((index: number) => index === 0 ? nonOwner : owner) };
    const frame = { getByRole: vi.fn().mockReturnValue(candidates) };
    const page = { mainFrame: () => frame };

    await expect(clickSubmitButton(page as any, {
      locator: { click: vi.fn().mockRejectedValue(originalMiss) }, name: 'Postuler', frame, formId: 'f2',
    })).rejects.toBe(originalMiss);
    expect(nonOwner.click).not.toHaveBeenCalled();
    expect(owner.click).toHaveBeenCalledOnce();
  });

  it('level 2: remembers a portal’s buttons with their page after a confirmed submission and recognises them next time', async () => {
    const { db, read } = createMemoryFirestore();
    const store = portalKnowledgeStore({ db });
    expect(await store.load('join.com')).toEqual({ finalButtons: [], nextButtons: [] });
    const review = '/companies/*/*/apply/review';
    await store.learn('join.com', { finalButton: { path: review, label: 'Conferma e  applica' }, nextButtons: [{ path: '/companies/*/*/apply', label: 'Salva e prosegui' }] });
    await store.learn('JOIN.com', { finalButton: { path: review, label: 'Conferma e applica' } });
    const known = await store.load('join.com');
    expect(known).toEqual({ finalButtons: [{ path: review, label: 'conferma e applica' }], nextButtons: [{ path: '/companies/*/*/apply', label: 'salva e prosegui' }] });
    expect(read(`${PORTAL_KNOWLEDGE_COLLECTION}/join.com`)).toMatchObject({ confirmedSubmissions: 2 });
    // Exact label only, enabled only, on its own page only.
    const buttons = [{ id: 'b1', text: 'Conferma e applica filtro' }, { id: 'b2', text: ' Conferma e applica ', disabled: true }, { id: 'b3', text: 'Conferma e applica' }];
    expect(learnedButton(buttons, labelsAt(known.finalButtons, review))).toEqual({ id: 'b3', text: 'Conferma e applica' });
    expect(labelsAt(known.finalButtons, '/companies/*/*/apply')).toEqual([]);
    expect(normalizeLabel('  A   b ')).toBe('a b');
  });

  // Review of #10741: a label learned on the summary page is not a send button elsewhere on the host.
  it('level 2: a taught send button counts only on its page and never next to a step button', () => {
    // An unusual name (a usual one, «Conferma e applica» since #10725, is a send button anywhere).
    const known = { finalButtons: [{ path: '/jobs/*/review', label: 'abschliessen und übermitteln' }], nextButtons: [{ path: '/jobs/*/apply', label: 'salva e prosegui' }] };
    const send = { id: 's', text: 'Abschliessen und übermitteln' };
    const step = { id: 'n', text: 'Salva e prosegui' };
    expect(pageControls([send], known, 'https://portal.example/jobs/123/review')).toEqual({ submit: send, next: null });
    // Same label on an intermediate page: neither a send nor a step button, left to the page and the agent.
    expect(pageControls([send], known, 'https://portal.example/jobs/123/apply')).toEqual({ submit: null, next: null });
    expect(pageControls([send, step], known, 'https://portal.example/jobs/123/apply')).toEqual({ submit: null, next: step });
    // On its own page, next to a usual step button, still not a send button.
    const usualNext = { id: 'w', text: 'Weiter' };
    expect(pageControls([send, usualNext], known, 'https://portal.example/jobs/123/review')).toEqual({ submit: null, next: usualNext });
    // A usual send name keeps winning everywhere.
    const usualSend = { id: 'u', text: 'Bewerbung absenden' };
    expect(pageControls([usualSend, usualNext], known, 'https://portal.example/other')).toEqual({ submit: usualSend, next: usualNext });
  });

  it('does not mistake a public German image gallery for an application step', () => {
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Eine oder mehrere Dateien auswählen (optional) (optional).', required: false,
        formId: 'public-gallery', frame: 0,
      }],
      buttons: [
        { text: 'Menü', chrome: true },
        { text: 'Mein Konto', chrome: true },
        { text: 'Vorheriges', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Nächstes', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Öffne Bild in Grossansicht', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Seite drucken', formId: 'public-gallery', frame: 0, disabled: false },
      ],
    };

    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://www.stadt-zuerich.ch/bewerbungstipps/'))
      .toEqual({ submit: null, next: null });
    expect(hasApplicationSurface(snapshot)).toBe(false);
  });

  it('does not send a public Stadt Zürich job search to the agent as an application page', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [
        { id: 'keywords', kind: 'text', inputType: 'text', label: 'Suche nach Stichwörtern', required: false },
        { id: 'category-native', kind: 'select', label: 'Tätigkeitsbereich Keine Resultate gefunden für "100%"', required: false },
        { id: 'category-widget', kind: 'combobox', label: 'Tätigkeitsbereich', required: false },
        { id: 'management', kind: 'checkbox', label: 'nur Kaderstellen', required: false },
        { id: 'employment-native', kind: 'select', label: 'Anstellung Keine Resultate gefunden für "100%"', required: false },
        { id: 'employment-widget', kind: 'combobox', label: 'Anstellung', required: false },
        { id: 'department-native', kind: 'select', label: 'Dienstabteilung Keine Resultate gefunden für "100%"', required: false },
        { id: 'department-widget', kind: 'combobox', label: 'Dienstabteilung', required: false },
        { id: 'workload', kind: 'select', label: 'Pensum', required: false },
      ],
      buttons: [
        { text: 'Menü', chrome: true, disabled: false },
        { text: 'Mein Konto', chrome: true, disabled: false },
        { text: 'Zurücksetzen', disabled: false },
        { text: 'Suche', disabled: false },
        { text: 'Mehr anzeigen', disabled: false },
        { text: 'Seite drucken', disabled: false },
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(false);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, snapshot.url, { snapshot }))
      .toMatchObject({ submit: null, next: null });
  });

  it('recovers the unique Stadt Zürich detail link for the selected role', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [],
      buttons: [],
      links: [
        {
          text: 'Application Manager 80-100%',
          href: 'https://www.stadt-zuerich.ch/jobs/de/gsz-51726.html',
        },
      ],
    };

    expect(stadtZurichPublicPostingTarget(snapshot, 'Application Manager 80-100%'))
      .toBe('https://www.stadt-zuerich.ch/jobs/de/gsz-51726.html');
  });

  it('uses accessible labels when a Stadt Zürich control has no visible text', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [],
      buttons: [{ text: '', label: 'Suche' }],
      links: [{ text: '', labelledBy: 'Application Manager', href: 'https://www.stadt-zuerich.ch/jobs/de/gsz-51726.html' }],
    };

    expect(stadtZurichPublicPostingTarget(snapshot, 'Application Manager'))
      .toBe('https://www.stadt-zuerich.ch/jobs/de/gsz-51726.html');
    expect(isStadtZurichPublicSearchButton(snapshot.buttons[0])).toBe(true);
  });

  it('keeps same-path Stadt Zürich matches with different query strings unresolved', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [],
      buttons: [],
      links: [
        { text: 'Application Manager', href: 'https://www.stadt-zuerich.ch/jobs/de/role-123.html?job=1' },
        { text: 'Application Manager', href: 'https://www.stadt-zuerich.ch/jobs/de/role-123.html?job=2' },
      ],
    };

    expect(stadtZurichPublicPostingTarget(snapshot, 'Application Manager')).toBe('');
  });

  it('resolves a Stadt Zürich detail Apply control exposed only through aria-label', () => {
    const control = { text: '', label: '', ariaLabel: 'Bewerben' };
    const snapshot = {
      url: 'https://stadt-zuerich.ch/jobs/de/role-123.html',
      fields: [],
      buttons: [control],
    };
    const context = {
      postingUrl: 'https://stadt-zuerich.ch/jobs/de/role-123.html',
      allowSingleExternalApplicationEntry: true,
      publicPostingTarget: true,
    };

    expect(applicationEntryControls(snapshot, context)).toEqual([control]);
  });

  it('keeps a Stadt Zürich listing unresolved when two role links match', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [],
      buttons: [],
      links: [
        { text: 'Application Manager', href: 'https://www.stadt-zuerich.ch/jobs/de/gsz-51726.html' },
        { text: 'Application Manager', href: 'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/' },
      ],
    };

    expect(stadtZurichPublicPostingTarget(snapshot, 'Application Manager')).toBe('');
  });

  it('does not treat a public Job-Room posting shell as an application surface', () => {
    const snapshot = {
      url: 'https://www.job-room.ch/job-search/example/',
      fields: [],
      buttons: [
        { text: 'Pagina principale', chrome: true, disabled: false },
        { text: 'Tornare ai risultati della ricerca', disabled: false },
        { text: 'Informazioni sul posto', disabled: false },
        { text: 'Forme possibili di candidatura', disabled: false },
        { text: 'Precedente', disabled: false },
        { text: 'Prossimo', disabled: false },
        { text: 'Copiare il link', disabled: false },
        { text: 'Invia link', disabled: false },
        { text: 'Stampare', disabled: false },
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(false);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, snapshot.url, { snapshot }))
      .toMatchObject({ submit: null, next: null });
  });

  it.each([
    'Andare all’annuncio esterno',
    '• ANDARE ALL’ANNUNCIO ESTERNO',
    'Zum externen Stellenangebot',
    'Aller à l’offre externe',
    'Go to external job posting',
  ])('recognizes the sole Job-Room external application entry: %s', (label) => {
    const advertisementId = '11111111-2222-4333-8444-555555555555';
    const url = `https://www.job-room.ch/job-search/${advertisementId}/`;
    const external = { text: label, href: 'https://careers.example.test/jobs/example/', disabled: false };
    const snapshot = {
      url,
      fields: [],
      buttons: [
        { text: 'Tornare ai risultati della ricerca', disabled: false },
        { text: 'Informazioni sul posto', disabled: false },
        external,
        { text: 'Copiare il link', disabled: false },
        { text: 'Invia link', disabled: false },
        { text: 'Stampare', disabled: false },
      ],
    };
    const context = { applyUrl: url, postingUrl: url, jobRoomAdvertisementId: advertisementId, allowSingleExternalApplicationEntry: true };

    expect(applicationEntryControls(snapshot, context)).toEqual([external]);
    expect(hasApplicationSurface(snapshot)).toBe(false);
  });

  it('keeps Job-Room external navigation fail-closed outside its detail route or when ambiguous', () => {
    const advertisementId = '11111111-2222-4333-8444-555555555555';
    const url = `https://www.job-room.ch/job-search/${advertisementId}/`;
    const shell = {
      url,
      fields: [],
      buttons: [
        { text: 'Tornare ai risultati della ricerca', disabled: false },
        { text: 'Informazioni sul posto', disabled: false },
        { text: 'Andare all’annuncio esterno', href: 'https://careers.example.test/jobs/example/', disabled: false },
        { text: 'Copiare il link', disabled: false },
        { text: 'Invia link', disabled: false },
        { text: 'Stampare', disabled: false },
      ],
    };
    const context = { applyUrl: url, postingUrl: url, jobRoomAdvertisementId: advertisementId, allowSingleExternalApplicationEntry: true };

    expect(applicationEntryControls({ ...shell, url: 'https://careers.example.test/jobs/' }, context)).toEqual([]);
    expect(applicationEntryControls({ ...shell, buttons: [
      ...shell.buttons,
      { text: 'Andare all’annuncio esterno', href: 'https://other.example.test/jobs/example/', disabled: false },
    ] }, context)).toEqual([]);
    expect(applicationEntryControls({ ...shell, buttons: [
      ...shell.buttons,
      { text: 'Apply', href: 'https://other.example.test/jobs/other/', disabled: false },
    ] }, context)).toEqual([]);
    expect(applicationEntryControls({ ...shell, buttons: shell.buttons.map((button) => button.text === 'Andare all’annuncio esterno'
      ? { ...button, text: 'Non andare all’annuncio esterno' } : button) }, context)).toEqual([]);
  });

  it.each(['Bewerbung absenden', 'Weiter'])('keeps a fieldless detail-shaped application with a disabled %s control', (text) => {
    const snapshot = {
      fields: [],
      buttons: [
        { text: 'Tornare ai risultati della ricerca', disabled: false },
        { text: 'Informazioni sul posto', disabled: false },
        { text: 'Stampare', disabled: false },
        { text, disabled: true },
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(true);
    // Classification must preserve the application without clicking disabled controls.
    expect(pageControls(snapshot.buttons, {}, 'https://www.job-room.ch/job-search/example/'))
      .toEqual({ submit: null, next: null });
  });

  it.each(['nextButtons', 'finalButtons'])('keeps learned %s as application evidence on a fieldless detail shell', (kind) => {
    const url = 'https://www.job-room.ch/job-search/example/';
    const learnedControl = { id: 'application-control', text: 'Fertigstellen', disabled: false };
    const snapshot = {
      fields: [],
      buttons: [
        { text: 'Tornare ai risultati della ricerca', disabled: false },
        { text: 'Informazioni sul posto', disabled: false },
        { text: 'Stampare', disabled: false },
        learnedControl,
      ],
    };
    const known = { [kind]: [{ path: anonymizePath(url), label: learnedControl.text }] };

    expect(pageControls(snapshot.buttons, {}, url)).toEqual({ submit: null, next: null });
    expect(pageControls(snapshot.buttons, known, url)).toEqual(kind === 'nextButtons'
      ? { submit: null, next: learnedControl }
      : { submit: learnedControl, next: null });
    // Evidence learned on another page cannot authorize this control.
    expect(pageControls(snapshot.buttons, { [kind]: [{ path: '/other/', label: learnedControl.text }] }, url))
      .toEqual({ submit: null, next: null });
  });

  it('keeps a learned application control on a public search-shaped step', () => {
    const snapshot = {
      url: 'https://www.stadt-zuerich.ch/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs.html',
      fields: [
        { id: 'keywords', kind: 'text', inputType: 'text', label: 'Search for jobs', required: false },
        { id: 'category', kind: 'select', label: 'Job category', required: false },
        { id: 'employment', kind: 'combobox', label: 'Employment type', required: false },
      ],
      buttons: [
        { text: 'Search', disabled: false },
        { text: 'Load more', disabled: false },
        { id: 'application-next', text: 'Fertigstellen', disabled: false },
      ],
    };
    const known = {
      nextButtons: [],
      finalButtons: [{ path: anonymizePath(snapshot.url), label: 'Fertigstellen' }],
    };

    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, snapshot.url, { snapshot }))
      .toMatchObject({ submit: null, next: null });
    expect(pageControls(snapshot.buttons, known, snapshot.url, { snapshot }))
      .toMatchObject({ submit: snapshot.buttons[2], next: null });
  });

  it('does not treat a public page heading as ownership of its gallery pager', () => {
    const buttons = ['Vorheriges', 'Nächstes', 'Öffne Bild in Grossansicht', 'Seite drucken']
      .map(text => ({
        text,
        section: 'Bewerbungstipps',
        context: 'Bewerbungstipps · Öffentliche Inhalte',
        formId: 'public-gallery',
        frame: 0,
        disabled: false,
      }));
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Eine oder mehrere Dateien auswählen (optional) (optional).', required: false,
        formId: 'public-gallery', frame: 0,
      }],
      buttons,
    };

    expect(pageControls(buttons, { nextButtons: [], finalButtons: [] }, 'https://www.stadt-zuerich.ch/bewerbungstipps/', { snapshot }))
      .toEqual({ submit: null, next: null, stage: { kind: 'form' } });
    expect(hasApplicationSurface(snapshot)).toBe(false);
  });

  it('rejects a first or last gallery with only one paging direction', () => {
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Eine oder mehrere Dateien auswählen (optional).', required: false,
      }],
      buttons: [
        { text: 'Nächstes', disabled: false },
        { text: 'Öffne Bild in Grossansicht', disabled: false },
        { text: 'Seite drucken', disabled: false },
      ],
    };

    const controls = pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://www.stadt-zuerich.ch/bewerbungstipps/', { snapshot });
    expect(controls.submit).toBeNull();
    expect(controls.next).toBeNull();
    expect(hasApplicationSurface(snapshot)).toBe(false);
  });

  it('suppresses a submit-like gallery control as well as its pager', () => {
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Eine oder mehrere Dateien auswählen (optional).', required: false,
      }],
      buttons: [
        { text: 'Nächstes', disabled: false },
        { text: 'Submit', disabled: false },
        { text: 'Öffne Bild in Grossansicht', disabled: false },
        { text: 'Seite drucken', disabled: false },
      ],
    };

    const controls = pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://www.stadt-zuerich.ch/bewerbungstipps/', { snapshot });
    expect(controls.submit).toBeNull();
    expect(controls.next).toBeNull();
  });

  it('keeps a distinct application next control on a mixed gallery snapshot', () => {
    const next = { text: 'Next', formId: 'application', frame: 0, disabled: false };
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Select one or more files (optional).', required: false,
        formId: 'public-gallery', frame: 0,
      }],
      buttons: [
        { text: 'Previous', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Next', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Open image in full size', formId: 'public-gallery', frame: 0, disabled: false },
        { text: 'Print page', formId: 'public-gallery', frame: 0, disabled: false },
        next,
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(true);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://portal.example/apply/', { snapshot }).next)
      .toBe(next);
  });

  it('keeps an application next control with the gallery when frame and form are shared', () => {
    const next = { id: 'application-next', text: 'Next', formId: 'shared-surface', frame: 0, disabled: false };
    const snapshot = {
      fields: [{
        id: 'attachment', kind: 'file', inputType: 'file',
        label: 'Select one or more files (optional).', required: false,
        formId: 'shared-surface', frame: 0,
      }],
      buttons: [
        { id: 'gallery-previous', text: 'Previous', formId: 'shared-surface', frame: 0, disabled: false },
        { id: 'gallery-next', text: 'Next', formId: 'shared-surface', frame: 0, disabled: false },
        { id: 'gallery-view', text: 'Open image in full size', formId: 'shared-surface', frame: 0, disabled: false },
        { id: 'gallery-print', text: 'Print page', formId: 'shared-surface', frame: 0, disabled: false },
        next,
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(true);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://portal.example/apply/', { snapshot }).next)
      .toBe(next);
  });

  it('keeps a field-less application next widget on a gallery-shaped page', () => {
    const next = { text: 'Next application step', disabled: false };
    const snapshot = {
      fields: [],
      buttons: [
        { text: 'Vorheriges', disabled: false },
        next,
        { text: 'Öffne Bild in Grossansicht', disabled: false },
        { text: 'Seite drucken', disabled: false },
      ],
    };

    expect(hasApplicationSurface(snapshot)).toBe(true);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://portal.example/apply/', { snapshot }).next).toBe(next);
  });

  it('keeps a German next step when the control owns an application form', () => {
    const next = { text: 'Nächstes', formId: 'application', frame: 0, disabled: false };
    const snapshot = {
      fields: [{ id: 'cv', kind: 'file', inputType: 'file', label: 'Lebenslauf', formId: 'application', frame: 0, required: true }],
      buttons: [
        { text: 'Vorheriges', disabled: false },
        next,
        { text: 'Öffne Bild in Grossansicht', disabled: false },
        { text: 'Seite drucken', disabled: false },
      ],
    };

    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, 'https://portal.example/apply/', { snapshot }).next).toBe(next);
    expect(hasApplicationSurface(snapshot)).toBe(true);
  });

  it('level 3: the stop report names the page without the employer or the posting', () => {
    expect(anonymizePath('https://join.com/companies/acme-sagl/16772222/apply/review?step=3#x')).toBe('/companies/*/*/apply/review');
    expect(anonymizePath('https://acme.wd3.myworkdayjobs.com/de-DE/External/job/Lugano/Pflege_R12345/apply')).toBe('/de-DE/External/job/*/*/apply');
    expect(anonymizePath('not a url')).toBe('');
    const report = stopReportFrom({
      url: 'https://join.com/companies/acme/16772222/apply/review',
      reason: 'portal_needs_candidate',
      step: 10,
      seen: { buttons: [{ text: 'Indietro' }, { text: 'Conferma e applica' }, { text: 'Indietro' }], fields: [{ label: 'Note', kind: 'textarea', required: false, value: 'x' }], errors: [] },
      agent: [{ hint: 'no_form_controls', status: 'done', rounds: [] }],
    });
    expect(report).toEqual({
      host: 'join.com', path: '/companies/*/*/apply/review', reason: 'portal_needs_candidate', step: 10,
      buttons: ['Indietro', 'Conferma e applica'], fields: [{ label: 'Note', kind: 'textarea', required: false }], errors: [],
      agent: [{ hint: 'no_form_controls', status: 'done' }],
    });
  });

  it('level 3: strikes every value of the candidate out before the public issue', () => {
    const values = candidateValues([['Maria Rossi', 'maria.rossi@example.com', '1986-09-12'], ['c-abcdefghjk@candidature.example'], ['+41 79 123 45 67']]);
    const clean = redactStopReport({
      host: 'jobs.example', path: '/apply', reason: 'portal_needs_candidate', step: 3,
      buttons: ['Profilo di Maria', 'Invia'],
      fields: [{ label: 'Rossi, conferma la data 12.09.1986', kind: 'text', required: true }],
      errors: ['Indirizzo maria.rossi@example.com già usato', 'Chiama +41 79 123 45 67', 'Scrivi a altro@example.org'],
      recoveryReady: true,
    }, values);
    const text = JSON.stringify(clean);
    for (const value of ['Maria', 'Rossi', 'maria.rossi', '12.09.1986', '123 45 67', 'altro@example.org']) expect(text).not.toContain(value);
    expect(clean.buttons).toEqual(['Profilo di [dato del candidato]', 'Invia']);

    const issue = stopIssue(clean, 'https://github.com/o/r/actions/runs/1');
    expect(issue.title).toBe(`[portal-stop] [recovery-key:${issue.recoveryKey}] jobs.example: pagina non superata su /apply`);
    expect(issue.dedupKey).toBe(`[portal-stop] [recovery-key:${issue.recoveryKey}] `);
    const otherRoute = stopIssue({ ...clean, path: '/quick-apply' });
    const otherReason = stopIssue({ ...clean, reason: 'account' });
    expect(otherRoute.recoveryKey).not.toBe(issue.recoveryKey);
    expect(otherReason.recoveryKey).not.toBe(issue.recoveryKey);
    expect(otherRoute.dedupKey).not.toBe(issue.dedupKey);
    expect(otherReason.dedupKey).not.toBe(issue.dedupKey);
    expect(issue.description).toContain('`Invia`');
    expect(issue.description).toContain('onBeforeSubmit');
    expect(issue.description).not.toContain('Maria');
  });

  // P4: a birth date typed on the review page the Swiss way is struck in its ISO form too, and a written one in both.
  it('level 3: strikes a birth date in every form the portals and the CV write it', () => {
    expect(candidateValues([['12.09.1986']])).toEqual(expect.arrayContaining(['12.09.1986', '1986-09-12', '12/09/1986', '12-09-1986']));
    expect(candidateValues([['14. März 2010']])).toEqual(expect.arrayContaining(['2010-03-14', '14.03.2010']));
  });

  // JOIN run 36846326334: after «Conferma e applica» the portal said it did not send.
  it('reads a portal’s own refusal as a refusal, never as a confirmation', () => {
    for (const text of [
      'Non siamo riusciti a inviare la tua candidatura. Riprova.',
      'We couldn’t submit your application',
      "We couldn't send your application",
      'Ihre Bewerbung konnte nicht gesendet werden.',
      "Nous n'avons pas pu envoyer votre candidature.",
    ]) {
      expect(REFUSED_RE.test(text)).toBe(true);
      expect(CONFIRM_RE.test(text)).toBe(false);
    }
    expect(REFUSED_RE.test('Grazie per la tua candidatura, è stata inviata.')).toBe(false);
  });

  it('checks DOM presence on redacted required password inputs in requiredLeftEmpty without exposing secrets', async () => {
    const createMockPage = (domPasswordPresent: boolean) => {
      const frame = {
        url: () => 'https://portal.example/Application/New/1',
        evaluate: vi.fn(async (read: unknown) => read === extractFieldsInPage ? ({
          url: 'https://portal.example/Application/New/1',
          fields: [
            { id: 'f1', kind: 'text', inputType: 'text', label: 'First name', required: true, value: 'Luca', frame: 0 },
            { id: 'f2', kind: 'text', inputType: 'password', label: 'Passwort', required: true, value: '', frame: 0 },
          ],
          buttons: [{ id: 'f3', text: 'Submit', frame: 0 }],
          links: [],
          dialogs: [],
          captcha: false,
          passwordVisible: true,
          errors: [],
          text: '',
        }) : null),
        locator: vi.fn((selector: string) => ({
          first: () => ({
            evaluate: vi.fn(async (fn: (el: { value?: string }) => unknown) =>
              fn(selector.includes('f2') ? { value: domPasswordPresent ? 'redacted-secret' : '' } : {})),
          }),
        })),
      };
      return { url: () => 'https://portal.example/Application/New/1', frames: () => [frame], mainFrame: () => frame };
    };

    expect(await requiredLeftEmpty(createMockPage(true))).toBe(false);
    expect(await requiredLeftEmpty(createMockPage(false))).toBe(true);
  });
});
