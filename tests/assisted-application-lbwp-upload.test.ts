import { EventEmitter } from 'node:events';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ snapshot: null as object | null }));
vi.mock('../scripts/assisted-application/lib/portal/fields.mjs', async importOriginal => ({
  ...await importOriginal<object>(), extractFields: async () => state.snapshot,
}));
vi.mock('../scripts/assisted-application/lib/portal/plan.mjs', async importOriginal => ({
  ...await importOriginal<object>(), planPage: async () => ({ actions: [], missingRequired: [] }),
}));
vi.mock('../scripts/assisted-application/lib/portal/diagnostics.mjs', async importOriginal => ({
  ...await importOriginal<object>(),
  startPortalDiagnostics: () => ({ data: {}, currentAttempt: () => 1, installFetchObserver: async () => {},
    beginAttempt: async () => {}, beforeSubmit: async () => {}, finalClick: () => {}, challengeAfterClick: () => false, afterSubmit: async () => {}, finish: async () => {} }),
}));
import { submitViaPortal } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { applyActions, chooseChooserFiles, uploadReceipt } from '../scripts/assisted-application/lib/portal/fill.mjs';

const files = {
  cv: '/fixtures/cv.pdf', cover_letter: '',
  extra_1: '/fixtures/document-1.pdf', extra_2: '/fixtures/document-2.pdf', extra_3: '/fixtures/document-3.pdf',
};
const fields = [
  { id: 'cv', kind: 'file', label: 'Lebenslauf', required: true },
  { id: 'document', kind: 'file', label: 'Zusätzliches Dokument 1', required: true },
  { id: 'document-2', kind: 'file', label: 'Zusätzliches Dokument 2', required: false },
  { id: 'document-3', kind: 'file', label: 'Zusätzliches Dokument 3', required: false },
];
const actions = fields.map(({ id }, index) => ({ fieldId: id, action: 'upload', value: '', document: index === 0 ? 'cv' : `extra_${index}` }));
const open: JSDOM[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dom of open.splice(0)) dom.window.close();
  state.snapshot = null;
});

function fixture() {
  const dom = new JSDOM(`<form class="lbwp-form">${fields.map(({ id }) => `
    <div class="upload-field"><div class="default-container">
      <input type="file" name="uploader_${id}" data-aa-id="${id}">
      <input type="hidden" name="${id}" data-cfg-key="fixture::${id}">
      <div class="upload-state-container"><span class="progress-text"></span></div>
    </div></div>`).join('')}</form>`);
  open.push(dom);
  const { document } = dom.window;
  const events = new EventEmitter();
  const selection = new Map<string, () => void>();
  const widgetReads = new Map<string, () => void>();
  const finishAfterWait = new Set<() => void>();
  let clock = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const locator = (selector: string) => {
    const element = document.querySelector(selector) as HTMLInputElement;
    if (!element) return { count: async () => 0, allInnerTexts: async () => [] };
    const control = {
      first: () => control,
      evaluate: async <T>(read: (el: HTMLInputElement) => T) => {
        if (String(read).includes('.lbwp-form .upload-field')) widgetReads.get(element.dataset.aaId || '')?.();
        return read(element);
      },
      setInputFiles: async () => { selection.get(element.dataset.aaId || '')?.(); },
    };
    return control;
  };
  const page = Object.assign(events, {
    url: () => 'https://www.fachkraft.ch/bewerbung-handwerker/?job-id=21673-DEMO',
    locator,
    frames: () => [{ locator }],
    getByText: () => ({ first: () => ({ isVisible: async () => false }) }),
    waitForTimeout: async (ms: number) => {
      clock += ms;
      for (const finish of finishAfterWait) finish();
      finishAfterWait.clear();
    },
  });
  const slot = (id: string) => {
    const input = document.querySelector<HTMLInputElement>(`[data-aa-id="${id}"]`)!;
    const widget = input.closest('.upload-field')!;
    const hidden = widget.querySelector<HTMLInputElement>('input[type="hidden"]')!;
    const state = widget.querySelector('.upload-state-container')!;
    const complete = (reference: string, success: boolean) => {
      hidden.value = reference;
      widget.classList.toggle('file-uploaded', success);
      state.classList.remove('in-progress');
      state.querySelector('.progress-text')!.innerHTML = '<a class="resetUpload">Datei ersetzen</a>';
    };
    return { input, complete, state };
  };
  const httpOk = () => {
    const status = 200;
    const request = { method: () => 'POST', headers: () => ({ 'content-type': 'multipart/form-data; boundary=fixture' }) };
    events.emit('request', request);
    events.emit('response', { request: () => request, status: () => status });
    events.emit('requestfinished', request);
    return status;
  };
  return {
    slot, page, selection, widgetReads, finishAfterWait, httpOk,
    apply: (chosen = actions) => applyActions(page as any, fields, chosen, files, { pause: async () => {} }),
    receipt: (id: string, options: Parameters<typeof uploadReceipt>[3]) => uploadReceipt(page as any, locator(`[data-aa-id="${id}"]`) as any,
      [files[actions.find(({ fieldId }) => fieldId === id)!.document as keyof typeof files]], { ...options, timeoutMs: 0 }),
  };
}

describe('LBWP upload receipt', () => {
  it('accepts fresh receipts in each selected widget even without an observed HTTP upload', async () => {
    const f = fixture();
    const cv = f.slot('cv');
    f.selection.set('cv', () => f.finishAfterWait.add(() => cv.complete('receipt-cv', true)));
    for (const { id } of fields.slice(1)) f.selection.set(id, () => f.slot(id).complete(`receipt-${id}`, true));

    const results = await f.apply();
    expect(results).toEqual(fields.map(({ id }) => ({ fieldId: id, ok: true, files: 1, uploadAccepted: true })));
    for (const result of results) {
      expect(f.slot(result.fieldId).input.files).toHaveLength(0);
      expect(await f.receipt(result.fieldId, { selection: result })).toBe(true);
    }
    expect(JSON.stringify(results)).not.toContain('receipt-');
  });

  it('cannot confirm a required CV from HTTP 200, a stale CV receipt, or a fresh receipt in another slot', async () => {
    const f = fixture();
    f.slot('cv').complete('old-cv', true);
    f.selection.set('cv', () => { f.httpOk(); f.slot('document').complete('other-slot', true); });
    const [result] = await f.apply(actions.slice(0, 1));
    expect(result).toEqual({ fieldId: 'cv', ok: false, error: 'upload_not_confirmed' });
    expect(await f.receipt('cv', { acceptedResponse: false })).toBe(false);
  });

  it.each([
    { fault: 'HTTP 200 without widget success', redraw: false },
    { fault: 'an unreadable widget after an HTTP 200 and a redraw', redraw: true },
  ])('hands off before the final-submit guard on $fault', async ({ redraw }) => {
    const f = fixture();
    const title = 'Montage Techniker';
    const url = f.page.url();
    const postingUrl = 'https://www.fachkraft.ch/stellen/montage-techniker-21673/';
    const postingText = 'fachkraft.ch GmbH. ' + title + '. Wir suchen eine erfahrene Fachperson für Montage, Wartung und Inbetriebnahme technischer Anlagen im Kanton Tessin. Jetzt bewerben.';
    const postingHtml = `
      <section class="ff-detail-page">
        <div class="ff-detail__job-internal-job-id"><strong>Referenz</strong><p>21673</p></div>
        <ul class="ff-sidebar__actions"><li><a href="${url}"><span>Jetzt bewerben!</span></a></li></ul>
      </section>`;
    const formSnapshot = {
      url, title, heading: title, text: `${title}. Bewerbung absenden.`, fields: [{ ...fields[0], inputType: 'file', formId: 'bewerbung', frame: 0 }],
      buttons: [{ id: 'submit', text: 'Absenden', formId: 'bewerbung', frame: 0 }], errors: [], captcha: false, passwordVisible: false,
    };
    state.snapshot = {
      url: postingUrl, title, heading: title, text: postingText, fields: [],
      buttons: [{ id: 'apply', text: 'Jetzt bewerben!', href: url }], links: [], errors: [], captcha: false, passwordVisible: false,
    };
    let activeUrl = postingUrl;
    const cv = f.slot('cv');
    const selected = vi.fn(() => {
      f.httpOk();
      if (redraw) cv.complete('receipt-cv', true);
    });
    f.selection.set('cv', selected);
    if (redraw) f.widgetReads.set('cv', () => {
      if (new Error().stack?.includes('at uploadReceipt')) {
        cv.complete('', false);
        throw new Error('upload control redrawn');
      }
    });
    const click = vi.fn(async () => {});
    const onBeforeSubmit = vi.fn(async () => {});
    const locate = f.page.locator;
    const page = Object.assign(f.page, {
      url: () => activeUrl,
      evaluate: async (fn: Function) => {
        if (String(fn).includes('navigator.userAgent')) return 'Chrome';
        if (String(fn).includes("querySelectorAll('h1,")) return [title];
        return String(fn).includes('document.body') ? state.snapshot?.text : false;
      },
      frames: () => [page],
      mainFrame: () => page,
      title: async () => title,
      goto: async (target: string) => {
        activeUrl = target;
        state.snapshot = target === url ? formSnapshot : state.snapshot;
        return { status: () => 200 };
      },
      content: async () => postingHtml,
      waitForLoadState: async () => {},
      getByRole: () => ({ count: async () => 0, filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not visible'); } }) }) }),
      screenshot: async () => Buffer.from('fixture'),
      locator: (selector: string) => selector === '[data-aa-id="submit"]' ? { first: () => ({ click }) } : locate(selector),
    });
    const browser = { newContext: async () => ({ route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} }), close: async () => {}, version: () => '151' };
    const result = await submitViaPortal({ applyUrl: url, postingUrl, channelType: 'employer_site', job: { title, company: 'fachkraft.ch GmbH' },
      language: 'de', candidate: { identity: {}, profile: {} }, files, codex: vi.fn(), launch: async () => browser, onBeforeSubmit });
    expect(selected).toHaveBeenCalledOnce();
    expect(cv.input.closest('.file-uploaded')).toBeNull();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'upload_failed' });
    expect(onBeforeSubmit).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('rejects a stale LBWP receipt after an unreadable initial widget even with an HTTP 200', async () => {
    const f = fixture();
    const old = f.slot('cv');
    old.complete('old-reference', true);
    const select = vi.fn(f.httpOk);
    f.selection.set('cv', select);
    f.widgetReads.set('cv', () => {
      f.widgetReads.delete('cv');
      throw new Error('upload control unavailable');
    });
    expect(await f.apply(actions.slice(0, 1))).toEqual([
      { fieldId: 'cv', ok: false, error: 'upload_widget_unreadable' },
    ]);
    expect(select).not.toHaveBeenCalled();
    // A later inspection sees the old success marker. An HTTP success
    // supplied to the receipt check must not authenticate that marker.
    expect(old.input.closest('.file-uploaded')).not.toBeNull();
    const status = f.httpOk();
    expect(await f.receipt('cv', { acceptedResponse: status >= 200 && status < 300 })).toBe(false);
  });

  it('cannot reuse another selection’s receipt, even if the currently displayed widget reports success', async () => {
    const f = fixture();
    const cv = f.slot('cv');
    f.selection.set('cv', () => cv.complete('new-reference', true));
    const [selection] = await f.apply(actions.slice(0, 1));
    expect(await f.receipt('cv', { selection })).toBe(true);
    f.slot('document').complete('new-reference', true);
    expect(await f.receipt('document', { selection })).toBe(false);
    cv.complete('replacement-reference', true);
    expect(await f.receipt('cv', { selection })).toBe(false);
    cv.input.closest('form')?.classList.remove('lbwp-form');
    expect(await f.receipt('cv', { selection })).toBe(false);
  });

  it('distinguishes an application rejection after HTTP 200 from a file selection error', async () => {
    const f = fixture();
    f.selection.set('cv', () => { f.httpOk(); f.slot('cv').complete('rejected-reference', false); });
    f.selection.set('document', () => { throw new Error('Local path /fixtures/document.pdf'); });
    expect(await f.apply(actions.slice(0, 2))).toEqual([
      { fieldId: 'cv', ok: false, error: 'upload_widget_rejected' },
      { fieldId: 'document', ok: false, error: 'upload_selection_failed' },
    ]);
  });

  it('uses the same application receipt for the native file chooser', async () => {
    const f = fixture();
    const input = f.page.locator('[data-aa-id="cv"]');
    const chooser = { element: () => input, setFiles: async () => f.slot('cv').complete('chooser-receipt', true) };
    expect(await chooseChooserFiles(f.page as any, chooser as any, files.cv)).toEqual({ accepted: true });
  });
});
