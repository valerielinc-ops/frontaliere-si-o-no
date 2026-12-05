import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { extractFieldsInPage } from '../scripts/assisted-application/lib/portal/fields.mjs';

const opened: JSDOM[] = [];
const native = (attributes = '') => `<label for="wie_gefunden">How did you hear about this vacancy?</label>
  <select id="wie_gefunden" style="display:none" ${attributes}><option value="">Choose</option><option value="web">Website</option></select>`;
const proxy = `<span id="wie_gefunden-button" class="ui-selectmenu-button" role="combobox" aria-owns="wie_gefunden-menu">Website</span>`;
const menu = '<ul id="wie_gefunden-menu" style="display:none"><li>Website</li></ul>';

function snapshot(html: string, channelType = '') {
  const dom = new JSDOM(html + menu, { url: 'https://careers.example/application' });
  opened.push(dom);
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get() { return this.textContent || ''; } });
  dom.window.Element.prototype.getBoundingClientRect = () => ({ width: 20, height: 20 } as DOMRect);
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('location', dom.window.location);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  const result = extractFieldsInPage({ channelType });
  const proxyNode = dom.window.document.getElementById('wie_gefunden-button')!;
  return { dom, field: result.fields.find((field: any) => field.id === proxyNode?.getAttribute('data-aa-id')), fields: result.fields };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dom of opened.splice(0)) dom.window.close();
});

describe('native submitted control form ownership', () => {
  it.each([
    ['native inside its form', `<form id="native-owner">${native()}<button>Continue</button></form><form id="proxy-owner">${proxy}<button>Apply</button></form>`],
    ['native external form attribute', `<form id="native-owner"><button>Continue</button></form><form id="proxy-owner">${native('form="native-owner"')}${proxy}<button>Apply</button></form>`],
    ['anonymous native form', `<form>${native()}<button>Continue</button></form><form id="proxy-owner">${proxy}<button>Apply</button></form>`],
    ['duplicate HTML form ids', `<form id="same-form">${native()}<button>Continue</button></form><form id="same-form">${proxy}<button>Apply</button></form>`],
  ])('uses the real SELECT owner rather than the proxy wrapper: %s', (_case, html) => {
    const { dom, field } = snapshot(html);
    const nativeOwner = (dom.window.document.getElementById('wie_gefunden') as HTMLSelectElement).form!;
    const proxyOwner = dom.window.document.getElementById('wie_gefunden-button')!.closest('form')!;
    expect(nativeOwner).not.toBe(proxyOwner);
    expect(nativeOwner.getAttribute('data-aa-id')).toMatch(/^f\d+$/);
    expect(field).toMatchObject({ widget: 'jquery-selectmenu', nativeSelectId: 'wie_gefunden', formId: nativeOwner.getAttribute('data-aa-id') });
    expect(field.formId).not.toBe(proxyOwner.getAttribute('data-aa-id'));
  });

  it('keeps an ownerless native SELECT unknown even when its proxy is inside a form', () => {
    const { field } = snapshot(`${native()}<form id="proxy-owner">${proxy}<button>Apply</button></form>`);
    expect(field).toMatchObject({ widget: 'jquery-selectmenu', nativeSelectId: 'wie_gefunden', formId: '' });
  });

  it('does not pick the first native id when another element carries the same id', () => {
    const { dom, field } = snapshot(`<form id="native-owner">${native()}<button>Continue</button></form>
      <div id="wie_gefunden"></div><form id="proxy-owner">${proxy}<button>Apply</button></form>`);
    expect(field).toBeDefined();
    expect(field.formId).not.toBe(dom.window.document.getElementById('native-owner')!.getAttribute('data-aa-id'));
    // A stricter producer may reject the widget relationship earlier. If it
    // still exposes a native source id, the owner must remain unknown.
    if (field.nativeSelectId) expect(field.formId).toBe('');
  });
});

it('recognizes one applicant address block across native forms without a vendor hostname', () => {
  const input = (id: string, label: string, type = 'text') =>
    `<div><label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" required></div>`;
  const contact = input('given', 'First name') + input('family', 'Last name') + input('email', 'Email', 'email') + input('cv', 'CV', 'file');
  const address = (prefix: string) => input(prefix + 'a', 'Address') + input(prefix + 'c', 'City') + input(prefix + 'z', 'ZIP Code');
  for (const [html, expected] of [
    [`<form>${contact}${address('own')}</form>`, true],
    [`<form>${contact.replace('>CV<', '>Votre résumé<')}${address('own')}</form>`, true],
    [`<form>${contact}<fieldset><legend>Office Address</legend>${address('office')}</fieldset></form>`, false],
    [`<form>${contact}<h2>Office Address</h2>${address('office')}</form>`, false],
    [`<form>${contact}<fieldset><legend>Référence</legend>${address('ref')}</fieldset></form>`, false],
    [`<form>${contact}<fieldset><legend>Références</legend>${address('r'.repeat(300))}</fieldset></form>`, false],
    [`<form>${contact}</form><form>${address('separate')}</form>`, false],
    [`<form>${contact}<fieldset><legend>Previous employer</legend>${address('work')}</fieldset></form>`, false],
    [`<form>${contact}${address('first')}${address('second')}</form>`, false],
  ] as const) {
    const { fields } = snapshot(html);
    const controls = fields.filter((field: { label: string }) => /^(Address|City|ZIP Code)$/.test(field.label));
    if (expected || html.includes('Référence') || html.includes('Office Address')) expect(controls).toHaveLength(3);
    expect(controls.map((field: { addressContext?: { owners?: string[] } }) =>
      field.addressContext?.owners?.includes('Personal information') ?? false)).toEqual(controls.map(() => expected));
  }
});


it('recognizes the SuccessFactors server-required recruiter visibility group from its complete native catalogue', () => {
  const options = [
    'Any company recruiter worldwide',
    'Any company recruiter in my country/region of residence',
    'Only recruiters managing jobs I apply to',
  ];
  const form = (labels: string[]) => `<form>${labels.map((label, index) =>
    `<label><input type="radio" name="visibility" value="${index}">${label}</label>`).join('')}</form>`;
  const radio = (labels: string[], channel: string) =>
    snapshot(form(labels), channel).fields.find(field => field.kind === 'radio');
  expect(radio(options, 'successfactors')).toMatchObject({ label: 'Make My Profile Visible to', required: true });
  expect(radio(options.slice(1), 'successfactors')).toMatchObject({ required: false });
  expect(radio(options, 'employer_site')).toMatchObject({ required: false });
});

it('recognizes multilingual applicant forms with paired hidden-mirror uploads, split zip/city autocomplete, and offscreen honeypots', () => {
  const html = `<form id="lbwpForm">
    <div class="forms-item"><label for="given">Vorname *</label><input id="given" name="application_firstname" required></div>
    <div class="forms-item"><label for="family">Name *</label><input id="family" name="application_lastname" required></div>
    <div class="forms-item"><label for="addr">Strasse / Nr. *</label><input id="addr" name="application_address" required></div>
    <div class="forms-item zipcity-field">
      <label for="zip">PLZ / Ort *</label>
      <div class="default-container">
        <input id="zip" name="application_zipcity[zip]" autocomplete="postal-code" required>
        <input id="city" name="application_zipcity[city]" autocomplete="address-level2" required>
      </div>
    </div>
    <div class="forms-item"><label for="mail">E-Mail *</label><input id="mail" name="application_email" type="email" required></div>
    <div class="forms-item upload-field">
      <label for="application_cv">Lebenslauf</label>
      <div class="default-container"><div class="inner-container">
        <input type="file" name="uploader_application_cv">
        <input type="hidden" id="application_cv" name="application_cv">
      </div></div>
    </div>
    <input type="text" name="to_recept_honeypot" class="field_email_to" value="trap">
  </form>`;
  const dom = new JSDOM(html, { url: 'https://careers.example/apply' });
  opened.push(dom);
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get() { return this.textContent || ''; } });
  dom.window.Element.prototype.getBoundingClientRect = function () {
    if ((this as HTMLElement).classList?.contains('field_email_to')) {
      return { left: -5000, top: -500, right: -4800, bottom: -480, width: 200, height: 20 } as DOMRect;
    }
    return { left: 10, top: 10, right: 210, bottom: 34, width: 200, height: 24 } as DOMRect;
  };
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('location', dom.window.location);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  const result = extractFieldsInPage({ channelType: 'employer_site' });
  expect(result.fields.some((f: any) => f.name === 'to_recept_honeypot')).toBe(false);
  const byName = (name: string) => result.fields.find((f: any) => f.name === name);
  expect(byName('uploader_application_cv')?.label).toBe('Lebenslauf');
  expect(byName('application_zipcity[city]')?.label).toBe('Ort *');
  for (const name of ['application_address', 'application_zipcity[zip]', 'application_zipcity[city]']) {
    expect(byName(name)?.addressContext?.owners).toContain('Personal information');
  }
});
