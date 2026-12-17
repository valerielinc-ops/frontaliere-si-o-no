/**
 * The ways the runner can put a value into a plain control, in the order it tries them.
 *
 * Three families of control have more than one way, and the first of each is what applyActions (fill.mjs) has
 * always done: a text box (`fill`), a native select (`label`), a checkbox (`native`: setChoice and its own
 * fallbacks). The others are what the field memory (field-memory.mjs) switches to when a portal drops the value
 * the default way. A method chooses HOW the value goes in, never WHICH value or whether to send: the value and the
 * decision to send come from the plan and the guards, untouched. No candidate data is read or kept here.
 */

export const FIELD_METHODS = Object.freeze({
  text: Object.freeze(['fill', 'keyboard', 'fill-change']),
  select: Object.freeze(['label', 'value', 'index-change']),
  choice: Object.freeze(['native', 'label-click', 'change-event']),
});

/** What fill.mjs does when no method is asked for. */
export const DEFAULT_METHOD = Object.freeze({ text: 'fill', select: 'label', choice: 'native' });

/**
 * The family of a control that has alternative methods, '' for every other (dates, searches, widgets, uploads, radios,
 * passwords: their own paths in fill.mjs stay as they are).
 */
export function methodFamily(field) {
  if (!field || field.widget || field.search || field.selectLike) return '';
  if (field.kind === 'checkbox') return 'choice';
  if (field.kind === 'select') return 'select';
  if ((field.kind === 'text' || field.kind === 'textarea')
    && !['password', 'file', 'date'].includes(String(field.inputType || ''))) return 'text';
  return '';
}

const SELECT_ALL = () => (process.platform === 'darwin' ? 'Meta+A' : 'Control+A');

// The events a framework listens to when the value did not come from its own keyboard handlers.
const announce = (element) => {
  for (const type of ['input', 'change']) element.dispatchEvent(new Event(type, { bubbles: true }));
};

/**
 * Types the value by the given text method. The caller verifies what the page shows afterwards.
 * @param {import('playwright').Locator} locator
 */
export async function fillTextByMethod(locator, value, method, { timeout = 6000, typeDelay = 25 } = {}) {
  if (method === 'keyboard') {
    await locator.click({ timeout });
    await locator.press(SELECT_ALL());
    await locator.press('Backspace');
    await locator.pressSequentially(value, { delay: typeDelay });
  } else if (method === 'fill-change') {
    await locator.fill(value, { timeout });
    await locator.evaluate(announce);
  } else {
    await locator.fill(value, { timeout });
  }
  const typed = await locator.inputValue().catch(() => '');
  if (typed !== value) throw new Error('choice_not_registered');
}

/**
 * Selects the option of a native select by the given method; the label is the one fill.mjs resolved.
 * The caller's own check (choiceRegistered) says whether the portal kept it.
 */
export async function selectNativeByMethod(locator, field, label, method, { timeout = 6000 } = {}) {
  const options = Array.isArray(field?.options) ? field.options : [];
  const index = options.findIndex((option) => option?.label === label);
  if (method === 'value') {
    const option = options[index];
    if (!option || option.value === undefined || option.value === '') throw new Error('option_not_found');
    await locator.selectOption({ value: String(option.value) }, { timeout });
  } else if (method === 'index-change') {
    const position = await locator.evaluate((element, wanted) =>
      [...element.options].findIndex((option) => option.text.trim() === wanted), String(label).trim());
    if (position < 0) throw new Error('option_not_found');
    await locator.selectOption({ index: position }, { timeout });
    await locator.evaluate(announce);
  } else {
    await locator.selectOption({ label }, { timeout });
  }
}

/** Ticks or clears a checkbox by the given method; the caller reads isChecked afterwards. */
export async function setChoiceByMethod(locator, checked, method, { timeout = 6000 } = {}) {
  if (method === 'label-click') {
    const current = await locator.isChecked({ timeout: 2000 }).catch(() => !checked);
    if (current === checked) return;
    const clicked = await locator.evaluate((element) => {
      const label = element.labels?.[0] || element.closest('label');
      if (!label) return false;
      label.click();
      return true;
    });
    if (!clicked) throw new Error('choice_label_unavailable');
  } else if (method === 'change-event') {
    await locator.evaluate((element, wanted) => {
      if (element.checked !== wanted) element.click();
      if (element.checked !== wanted) {
        element.checked = wanted;
        for (const type of ['input', 'change']) element.dispatchEvent(new Event(type, { bubbles: true }));
      }
    }, checked, { timeout });
  } else {
    await locator.setChecked(checked, { timeout });
  }
}
